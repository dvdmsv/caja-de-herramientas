"""Estampa texto seleccionable o un logo usando las coordenadas visibles de cada página."""
import io
import math
import os
from unicodedata import normalize

import fitz  # PyMuPDF
from flask import Blueprint, jsonify

from api import current_session, imaging, params, progreso, vista_previa
from api.abrir_pdf import abrir
from api.pdf_geometria import matriz_pagina
from api.tipografia import COLORES_TEXTO, FAMILIAS, TAMANO_MAXIMO, TAMANO_MINIMO, fuente, limpiar
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('marca_de_agua', __name__, url_prefix='/api/tools')
M = fitz.mupdf

MODOS = {'texto', 'imagen'}

OPACIDAD_MINIMA, OPACIDAD_MAXIMA, OPACIDAD_POR_DEFECTO = 5, 100, 25
GIRO_MAXIMO = 180.0
MAXIMO_CARACTERES = 120

# Ancho de la imagen en fracción del ancho de la página.
ANCHO_MINIMO, ANCHO_MAXIMO, ANCHO_POR_DEFECTO = 0.05, 1.0, 0.4

# Cuántas veces se repite la marca a lo ancho cuando va en mosaico.
COLUMNAS_MOSAICO, FILAS_MOSAICO = 3, 4

# Cuánto de su celda llena cada copia del mosaico. El hueco que queda es lo que
# evita que se toquen entre ellas.
APROVECHAMIENTO = 0.9
# Cuerpo y margen del formulario que contiene el texto vectorial.
CUERPO_MODELO = 32
ALTURA_MAYUSCULAS = 0.7
ALTO_TEXTO_EN_CELDA = 1.2
AUTENTICADO_COMO_PROPIETARIO = 4

@bp.post('/marca-de-agua')
def marca_de_agua():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')

    ajustes = _leer_ajustes(session_id, datos)

    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)
    origen = storage.path_of(session_id, file_ids[0])

    modo, marca = ajustes['modo'], ajustes['marca']
    opacidad, giro = ajustes['opacidad'], ajustes['giro']
    mosaico, encima = ajustes['mosaico'], ajustes['encima']

    base = os.path.splitext(nombre_seguro(record.name))[0]
    with storage.lote_salidas(session_id) as reservar:
        destino, salida = reservar(f'{base}-con-marca.pdf')
        _estampar(origen, destino, record.name, marca, modo, opacidad, giro, mosaico, encima)
        salida = storage.commit_output(session_id, salida)
    return jsonify({'files': [salida.to_json()]}), 201


@bp.post('/marca-de-agua/previsualizar')
def previsualizar():
    """Cómo va a quedar una página, sin escribir nada."""
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')
    ajustes = _leer_ajustes(session_id, datos)

    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)

    with _abrir(storage.path_of(session_id, file_ids[0]), record.name) as documento:
        numero = vista_previa.pagina_pedida(datos, documento.page_count)
        _aplicar(documento, ajustes['marca'], ajustes['modo'], ajustes['opacidad'],
                 ajustes['giro'], ajustes['mosaico'], ajustes['encima'], solo=numero)
        return vista_previa.responder(vista_previa.pagina_a_jpeg(documento, numero))


def _leer_ajustes(session_id: str, datos: dict) -> dict:
    """Las opciones, validadas igual para la vista previa y para el resultado."""
    modo = params.opcion(datos, 'modo', MODOS, 'texto')
    opacidad = params.entero(datos, 'opacidad', OPACIDAD_POR_DEFECTO,
                             OPACIDAD_MINIMA, OPACIDAD_MAXIMA) / 100
    return {
        'modo': modo,
        'opacidad': opacidad,
        'giro': params.decimal(datos, 'giro', 45.0, -GIRO_MAXIMO, GIRO_MAXIMO),
        'mosaico': params.booleano(datos, 'mosaico', False),
        # Debajo del contenido se lee mejor el documento; encima se ve mejor la marca.
        'encima': params.booleano(datos, 'encima', True),
        'marca': _leer_texto(datos) if modo == 'texto'
                 else _leer_imagen(session_id, datos),
    }


def _leer_texto(datos: dict) -> dict:
    texto = normalize('NFC', limpiar(str(datos.get('texto') or '')).replace('\n', ' ').strip())
    if not texto:
        raise ApiError('Escribe el texto de la marca de agua.', 400)
    if len(texto) > MAXIMO_CARACTERES:
        raise ApiError(f'El texto de la marca no puede pasar de {MAXIMO_CARACTERES} caracteres.', 400)

    return {
        'texto': texto,
        'tamano': params.entero(datos, 'tamano', 48, TAMANO_MINIMO, TAMANO_MAXIMO),
        'color': COLORES_TEXTO[params.opcion(datos, 'color', COLORES_TEXTO, 'negro')],
        'fuente': fuente(params.opcion(datos, 'fuente', FAMILIAS, 'sans'),
                         params.booleano(datos, 'negrita', True), False),
    }


def _leer_imagen(session_id: str, datos: dict) -> dict:
    """La imagen se sube aparte, como la firma: no es uno de los `file_ids`."""
    imagen_id = datos.get('imagen_id')
    if not isinstance(imagen_id, str) or not imagen_id:
        raise ApiError('Falta la imagen de la marca de agua: súbela antes de continuar.', 400)

    record = storage.record_of(session_id, imagen_id)
    with imaging.abrir(storage.path_of(session_id, imagen_id), record.name) as imagen:
        capa = imagen.convert('RGBA')

    ancho = params.decimal(datos, 'ancho', ANCHO_POR_DEFECTO, ANCHO_MINIMO, ANCHO_MAXIMO)
    return {'imagen': capa, 'ancho': ancho}


def _abrir(origen: str, nombre: str):
    try:
        documento = abrir(origen)
    except Exception as err:
        raise ApiError(f'No se ha podido abrir "{nombre}": {err}', 422) from err
    if not documento.is_pdf:
        documento.close()
        raise ApiError(f'No se ha podido abrir "{nombre}" como PDF.', 422)
    if documento.needs_pass:
        documento.close()
        raise ApiError(f'"{nombre}" está protegido con contraseña. Quítasela primero.', 422)
    cifrado = documento.xref_get_key(-1, 'Encrypt')[0] != 'null'
    if cifrado and not documento.authenticate('') & AUTENTICADO_COMO_PROPIETARIO:
        documento.close()
        raise ApiError(f'"{nombre}" tiene permisos cifrados. Retíralos primero en Proteger PDF.', 422)
    if documento.page_count == 0:
        documento.close()
        raise ApiError(f'"{nombre}" no tiene páginas.', 422)
    return documento


def _aplicar(documento, marca, modo, opacidad, giro, mosaico, encima, solo=None) -> None:
    pdf = fitz._as_pdf_document(documento)
    texto = modo == 'texto'
    if texto:
        fuentes, comandos, ancho, alto, unidad = _modelo_texto(pdf, marca)
        proporcion = ALTO_TEXTO_EN_CELDA
    else:
        imagen = marca['imagen']
        objetos = M.pdf_new_dict(pdf, 1)
        M.pdf_dict_puts(objetos, 'Marca', _modelo_imagen(pdf, imagen))
        comandos = '/Marca Do\n'
        ancho, alto = imagen.size
        unidad, proporcion = 1, alto / ancho

    estado = M.pdf_new_dict(pdf, 2)
    M.pdf_dict_puts(estado, 'ca', M.pdf_new_real(opacidad))
    M.pdf_dict_puts(estado, 'CA', M.pdf_new_real(opacidad))
    estados = M.pdf_new_dict(pdf, 1)
    M.pdf_dict_puts(estados, 'GS', estado)
    recursos = M.pdf_new_dict(pdf, 2)
    M.pdf_dict_puts(recursos, 'ExtGState', estados)
    if texto:
        M.pdf_dict_puts(recursos, 'Font', fuentes)
    else:
        M.pdf_dict_puts(recursos, 'XObject', objetos)
    recursos = M.pdf_add_object(pdf, recursos)

    radianes = math.radians(-giro if texto else giro)
    coseno, seno = math.cos(radianes), math.sin(radianes)
    crecimiento_x = unidad * abs(coseno) + proporcion * abs(seno)
    crecimiento_y = unidad * abs(seno) + proporcion * abs(coseno)
    posiciones = _posiciones(mosaico)
    columnas, filas = (COLUMNAS_MOSAICO, FILAS_MOSAICO) if mosaico else (1, 1)
    indices = range(documento.page_count) if solo is None else range(solo - 1, solo)
    for indice in progreso.contando(indices, len(indices), 'Estampando páginas'):
        pagina = documento[indice]
        caja = pagina.rect
        medida = marca['tamano'] if texto else marca['ancho'] * caja.width
        if mosaico or texto:
            medida = min(medida, caja.width * APROVECHAMIENTO / (columnas * crecimiento_x),
                         caja.height * APROVECHAMIENTO / (filas * crecimiento_y))
            if texto and medida < TAMANO_MINIMO:
                accion = 'Acorta el texto o desactiva el mosaico.' if mosaico else 'Acorta el texto.'
                raise ApiError(f'La marca de texto no cabe en la página {indice + 1}. {accion}', 400)
        escala = medida / (CUERPO_MODELO if texto else 1)
        w, h = (ancho * escala, alto * escala) if texto else (medida, medida * proporcion)
        escala_x = escala if texto else w
        escala_y = escala if texto else h
        instrucciones = []
        for x, y in posiciones:
            cx, cy = caja.x0 + x * caja.width, caja.y0 + y * caja.height
            instrucciones.append(
                f'q /GS gs {_numeros(coseno, seno, -seno, coseno, cx, cy)} cm '
                f'{_numeros(escala_x, 0, 0, -escala_y, -w / 2, h / 2)} cm\n{comandos}Q\n')
        _estampar_pagina(pdf, pagina, recursos, ''.join(instrucciones), encima)


def _modelo_texto(pdf, marca):
    # La fuente seleccionada conserva sus métricas. Droid Sans Fallback también
    # está incluido en MuPDF WASM y cubre los glifos que faltan en las Base 14.
    principal = fitz.Font(marca['fuente'])
    alterna = None
    grupos = []
    avance = 0.0
    for caracter in marca['texto']:
        unicode = ord(caracter)
        tipografia = principal
        glifo = principal.has_glyph(unicode)
        if not glifo:
            if alterna is None:
                alterna = fitz.Font('cjk')
            tipografia = alterna
            glifo = alterna.has_glyph(unicode)
        if not glifo:
            raise ApiError(f'La marca de agua contiene un carácter sin glifo disponible (U+{unicode:04X}).', 400)
        if not grupos or grupos[-1][0] is not tipografia:
            grupos.append((tipografia, []))
        grupos[-1][1].append(f'{glifo:04x}')
        avance += M.fz_advance_glyph(tipografia.this, glifo, 0)
    if avance <= 0:
        raise ApiError('Escribe al menos un carácter con ancho visible para la marca de agua.', 400)

    ancho, alto = (avance + 2) * CUERPO_MODELO, 3 * CUERPO_MODELO
    with fitz.open() as modelo:
        hoja = modelo.new_page(width=ancho, height=alto)
        auxiliar = fitz._as_pdf_document(modelo)
        pagina = M.pdf_load_object(auxiliar, hoja.xref)
        fuentes = M.pdf_new_dict(auxiliar, 2)
        nombres = {}
        operaciones = [f'BT {_numeros(*marca["color"])} rg 1 0 0 1 '
                       f'{_numeros(CUERPO_MODELO, alto / 2 - CUERPO_MODELO * ALTURA_MAYUSCULAS / 2)} Tm\n']
        for tipografia, glifos in grupos:
            if id(tipografia) not in nombres:
                nombre = f'F{len(nombres)}'
                nombres[id(tipografia)] = nombre
                M.pdf_dict_puts(fuentes, nombre, M.pdf_add_cid_font(auxiliar, tipografia.this))
            operaciones.append(f'/{nombres[id(tipografia)]} {CUERPO_MODELO} Tf <{"".join(glifos)}> Tj\n')
        operaciones.append('ET\n')
        datos = M.fz_new_buffer_from_copied_data(''.join(operaciones).encode('ascii'))
        M.pdf_dict_puts(pagina, 'Contents', M.pdf_add_stream(auxiliar, datos, M.PdfObj(), 0))
        M.pdf_dict_puts(M.pdf_dict_gets(pagina, 'Resources'), 'Font', fuentes)
        # Reduce sólo las fuentes de la marca. Las del PDF de entrada pueden
        # pertenecer a formularios editables y deben conservar sus glifos.
        modelo.subset_fonts()
        fuentes = M.pdf_graft_object(pdf, M.pdf_dict_gets(M.pdf_dict_gets(pagina, 'Resources'), 'Font'))
        return fuentes, hoja.read_contents().decode('ascii'), ancho, alto, avance


def _modelo_imagen(pdf, imagen):
    buzon = io.BytesIO()
    imagen.save(buzon, 'PNG', optimize=True)
    with fitz.open() as modelo:
        pagina = modelo.new_page(width=imagen.width, height=imagen.height)
        xref = pagina.insert_image(pagina.rect, stream=buzon.getvalue())
        auxiliar = fitz._as_pdf_document(modelo)
        return M.pdf_graft_object(pdf, M.pdf_new_indirect(auxiliar, xref, 0))


def _estampar_pagina(pdf, pagina, recursos, instrucciones, encima):
    caja = pagina.rect
    formulario = M.pdf_new_xobject(pdf, M.FzRect(*caja), M.FzMatrix(), recursos,
                                   M.fz_new_buffer_from_copied_data(instrucciones.encode('ascii')))
    hoja = M.pdf_page_from_fz_page(pagina.this)
    propios = M.pdf_page_resources(hoja)
    propios = M.pdf_deep_copy_obj(propios) if M.pdf_is_dict(propios) else M.pdf_new_dict(pdf, 1)
    objetos = M.pdf_dict_gets(propios, 'XObject')
    objetos = M.pdf_copy_dict(objetos) if M.pdf_is_dict(objetos) else M.pdf_new_dict(pdf, 1)
    nombre = 'CajaEstampa'
    while not M.pdf_is_null(M.pdf_dict_gets(objetos, nombre)):
        nombre += '_'
    M.pdf_dict_puts(objetos, nombre, formulario)
    M.pdf_dict_puts(propios, 'XObject', objetos)
    M.pdf_dict_puts(hoja.obj(), 'Resources', propios)
    # La CTM incluye CropBox, Rotate y UserUnit. El recorte de una capa anterior
    # no debe afectar a la marca añadida por delante.
    contenido = f'q {_numeros(*~matriz_pagina(pagina))} cm /{nombre} Do Q\n'.encode('ascii')
    if encima:
        pagina.wrap_contents()
        fitz.TOOLS._insert_contents(pagina, b'q\n', overlay=False)
        contenido = b'\nQ\n' + contenido
    fitz.TOOLS._insert_contents(pagina, contenido, overlay=encima)


def _numeros(*valores):
    return ' '.join(f'{valor:.7f}' for valor in valores)


def _estampar(origen, destino, nombre, marca, modo, opacidad, giro, mosaico, encima) -> None:
    with _abrir(origen, nombre) as documento:
        _aplicar(documento, marca, modo, opacidad, giro, mosaico, encima)
        try:
            documento.save(destino, deflate=True, garbage=3)
        except Exception as err:
            raise ApiError(f'No se ha podido guardar "{nombre}": {err}', 422) from err


def _posiciones(mosaico: bool) -> list[tuple[float, float]]:
    if not mosaico:
        return [(0.5, 0.5)]
    return [((columna + 0.5) / COLUMNAS_MOSAICO, (fila + 0.5) / FILAS_MOSAICO)
            for fila in range(FILAS_MOSAICO)
            for columna in range(COLUMNAS_MOSAICO)]
