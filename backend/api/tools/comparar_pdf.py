"""Herramienta: comparar dos PDF y decir en qué se diferencian.

La respuesta es un PDF: primero el resumen y lo que cambia en el texto, y
después las páginas afectadas **con lo cambiado recuadrado**. Las dos cosas
hacen falta y ninguna sobra: el texto dice qué frase se ha tocado, y la imagen
enseña la firma nueva o el logotipo cambiado, que no mueven una sola letra.

La lógica de comparar vive en `api/comparacion.py`, sin archivos ni Flask, para
poder probarla con listas e imágenes hechas a mano. Aquí sólo se rasteriza, se
compone el informe y se maqueta.
"""
import base64
import io
import os
from collections import Counter

import fitz  # PyMuPDF
from PIL import Image, ImageDraw
from flask import Blueprint, jsonify

import config
from api import comparacion, current_session, limites, params, pdf_estructura, progreso
from api.tools import markdown_a_pdf
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('comparar_pdf', __name__, url_prefix='/api/tools')

# Comparar es rasterizar las dos veces y maquetar un PDF al final, así que se le
# da más margen que a un trabajo de una pasada.
PLAZO_EN_PROCESO = config.entorno_entero('COMPARE_TIMEOUT_SECONDS', 180)

# Suficiente para leer lo recuadrado sin que el informe pese como un escáner.
PPP = 110
LADO_HUELLA = 32
MATRIZ_RASTER = fitz.Matrix(PPP / 72, PPP / 72)

# Topes del informe. Comparar dos libros enteros no es lo que hace falta aquí, y
# más vale decirlo que tardar dos minutos en escupir 300 páginas.
MAXIMO_PAGINAS = 100
MAXIMO_IMAGENES = 25
MAXIMO_DIFERENCIAS = 120

# Cuánto tiene que cambiar un píxel para contar, y el margen del recuadro.
UMBRAL = 40
MARGEN = 4

TINTA = (214, 45, 45)


@bp.post('/comparar-pdf')
@limites.con_plazo(PLAZO_EN_PROCESO, 'La comparación')
def comparar_pdf():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=2, mensaje='Elige los dos PDF que quieres comparar.')
    if len(file_ids) != 2:
        raise ApiError('Se comparan dos documentos: elige exactamente dos PDF.', 400)
    con_imagenes = params.booleano(datos, 'imagenes', True)

    registros, rutas = [], []
    for file_id in file_ids:
        record = storage.record_of(session_id, file_id)
        if record.ext != '.pdf':
            raise ApiError(f'"{record.name}" no es un PDF.', 400)
        registros.append(record)
        rutas.append(storage.path_of(session_id, file_id))

    with _abrir(rutas[0], registros[0].name) as antes, _abrir(rutas[1], registros[1].name) as despues:
        if max(antes.page_count, despues.page_count) > MAXIMO_PAGINAS:
            raise ApiError(f'Se comparan documentos de hasta {MAXIMO_PAGINAS} páginas. '
                           'Parte el documento o compara sólo el tramo que te interese.', 413)

        progreso.iniciar('Identificando páginas', total=antes.page_count + despues.page_count)
        parejas = comparacion.alinear(*_huellas_documentos(antes, despues))
        parejas, imagenes = _mirar_paginas(antes, despues, parejas, con_imagenes)

    progreso.fase('Comparando el texto', cancelable=False)
    diferencias = comparacion.diferencias_de_texto(pdf_estructura.pdf_a_markdown(rutas[0]),
                                                   pdf_estructura.pdf_a_markdown(rutas[1]))
    cuentas = _cuentas(parejas)
    identicos = not diferencias and cuentas[comparacion.CAMBIADA] == 0 \
        and cuentas[comparacion.ANADIDA] == 0 and cuentas[comparacion.QUITADA] == 0

    progreso.fase('Maquetando el informe', cancelable=False)
    texto = _informe(registros, parejas, cuentas, diferencias, imagenes, identicos, con_imagenes)
    pdf = markdown_a_pdf.generar(texto, 'la comparación', saltos=False)

    nombres = [os.path.splitext(nombre_seguro(record.name))[0][:40] for record in registros]
    destino, salida = storage.reserve_output(session_id, f'{nombres[0]}-vs-{nombres[1]}.pdf')
    with open(destino, 'wb') as fichero:
        fichero.write(pdf)

    return jsonify({
        'files': [storage.commit_output(session_id, salida).to_json()],
        'comparacion': {
            'identicos': identicos,
            'iguales': cuentas[comparacion.IGUAL],
            'cambiadas': cuentas[comparacion.CAMBIADA],
            'anadidas': cuentas[comparacion.ANADIDA],
            'quitadas': cuentas[comparacion.QUITADA],
            'diferencias': len(diferencias),
        },
    }), 201


def _abrir(ruta: str, nombre: str):
    try:
        documento = fitz.open(ruta)
    except Exception as err:
        raise ApiError(f'No se ha podido abrir "{nombre}": {err}', 422) from err
    if documento.needs_pass:
        documento.close()
        raise ApiError(f'"{nombre}" está protegido con contraseña. Quítasela primero.', 422)
    return documento


def _huellas_documentos(antes, despues) -> list[list[str]]:
    textos = []
    for documento in (antes, despues):
        huellas = []
        for pagina in documento:
            progreso.comprobar_cancelacion()
            huellas.append(comparacion.huella(pagina.get_text()))
        textos.append(huellas)

    cuenta_a, cuenta_b = map(Counter, textos)
    repetidos = {texto for texto in cuenta_a.keys() & cuenta_b.keys()
                 if cuenta_a[texto] > 1 or cuenta_b[texto] > 1}
    for documento, huellas in zip((antes, despues), textos):
        for numero, texto in enumerate(huellas):
            progreso.comprobar_cancelacion()
            if not texto or texto in repetidos:
                # El texto vacío y las cabeceras repetidas no distinguen los escaneos.
                huellas[numero] = _huella_visual(documento[numero]) + (f'\0{texto}' if texto else '')
            progreso.paso()
    return textos


def _huella_visual(pagina) -> str:
    escala = LADO_HUELLA / max(pagina.rect.width, pagina.rect.height)
    miniatura = pagina.get_pixmap(matrix=fitz.Matrix(escala, escala), colorspace=fitz.csRGB)
    rgb = bytes(48 + (v >> 5) for v in miniatura.samples).decode('ascii')
    return f'\0{miniatura.width:02d}{miniatura.height:02d}{rgb}'


def _mirar_paginas(antes, despues, parejas: list, con_imagenes: bool) -> tuple[list, dict]:
    """Compara los píxeles de cada pareja y compone las páginas del informe.

    Devuelve las parejas ya corregidas —una página con el mismo texto pero otro
    logotipo pasa a contar como cambiada— y, por pareja, la imagen que la enseña.
    """
    corregidas, imagenes = [], {}

    for indice, pareja in progreso.contando(enumerate(parejas), len(parejas),
                                            'Comparando páginas'):
        zonas: list = []
        if pareja.a is not None and pareja.b is not None:
            pagina_a, pagina_b = antes[pareja.a], despues[pareja.b]
            zonas = _comparar_pixeles(pagina_a, pagina_b)
            # El texto puede ser el mismo y la página no serlo: una firma, un
            # sello o un logotipo cambiado no tocan una letra.
            estado = comparacion.CAMBIADA if zonas else pareja.estado
            pareja = comparacion.Pareja(estado, pareja.a, pareja.b)
            if con_imagenes and zonas and len(imagenes) < MAXIMO_IMAGENES:
                with _rasterizar(pagina_b) as imagen:
                    _recuadrar(imagen, zonas)
                    imagenes[indice] = _a_data_uri(imagen)
        elif con_imagenes and len(imagenes) < MAXIMO_IMAGENES:
            documento, numero = (despues, pareja.b) if pareja.a is None else (antes, pareja.a)
            with _rasterizar(documento[numero]) as imagen:
                imagenes[indice] = _a_data_uri(imagen)

        corregidas.append(pareja)
    return corregidas, imagenes


def _caja_raster(pagina) -> fitz.IRect:
    caja = (pagina.rect * MATRIZ_RASTER).irect
    if caja.width <= 0 or caja.height <= 0:
        raise ApiError('No se puede rasterizar una página vacía.', 422)
    limites.comprobar_lienzo(caja.width, caja.height, 'La página')
    return caja


def _franja(lista, caja, fila, fin, a_puntos) -> Image.Image:
    # Conserva el antialiasing en las filas pegadas a un corte.
    clip = fitz.Rect(caja.x0, caja.y0 + max(0, fila - 2),
                     caja.x1, caja.y0 + min(caja.height, fin + 2)) * a_puntos
    pixmap = lista.get_pixmap(matrix=MATRIZ_RASTER, clip=clip)
    inicio = (fila + caja.y0 - pixmap.y) * pixmap.stride
    return Image.frombytes('RGB', (caja.width, fin - fila), pixmap.samples_mv[inicio:])


def _comparar_pixeles(a, b) -> list:
    caja_a, caja_b = _caja_raster(a), _caja_raster(b)
    ancho, alto = caja_b.width, caja_b.height
    if (abs(a.rect.width - b.rect.width) > .01 or abs(a.rect.height - b.rect.height) > .01
            or caja_a.width != ancho or caja_a.height != alto):
        return [(0, 0, ancho, alto)]

    lista_a, lista_b = a.get_displaylist(), b.get_displaylist()
    a_puntos = ~MATRIZ_RASTER
    filas = max(1, 1_000_000 // ancho)

    def franjas():
        for fila in range(0, alto, filas):
            progreso.comprobar_cancelacion()
            fin = min(alto, fila + filas)
            yield _franja(lista_a, caja_a, fila, fin, a_puntos), _franja(lista_b, caja_b, fila, fin, a_puntos)

    return comparacion.zonas_cambiadas_por_franjas(franjas(), umbral=UMBRAL)


def _rasterizar(pagina) -> Image.Image:
    _caja_raster(pagina)
    pixmap = pagina.get_pixmap(dpi=PPP)
    return Image.frombytes('RGB', (pixmap.width, pixmap.height), pixmap.samples_mv)


def _recuadrar(imagen: Image.Image, zonas: list) -> None:
    """La página con lo cambiado dentro de un recuadro, sin tapar lo que hay."""
    lapiz = ImageDraw.Draw(imagen, 'RGBA')
    ancho, alto = imagen.size
    for x0, y0, x1, y1 in zonas:
        caja = (max(0, x0 - MARGEN), max(0, y0 - MARGEN),
                min(ancho - 1, x1 + MARGEN), min(alto - 1, y1 + MARGEN))
        lapiz.rectangle(caja, outline=(*TINTA, 255), width=2, fill=(*TINTA, 30))


def _a_data_uri(imagen: Image.Image) -> str:
    """La imagen incrustada en el propio Markdown.

    Es la única forma que tiene el informe de llevar las páginas dentro: el
    maquetador sólo admite `data:`, justo para que un documento no pueda pedirle
    archivos al servidor.
    """
    memoria = io.BytesIO()
    imagen.save(memoria, 'JPEG', quality=72, optimize=True, progressive=True)
    return 'data:image/jpeg;base64,' + base64.b64encode(memoria.getvalue()).decode('ascii')


def _cuentas(parejas: list) -> dict:
    cuentas = {comparacion.IGUAL: 0, comparacion.CAMBIADA: 0,
               comparacion.ANADIDA: 0, comparacion.QUITADA: 0}
    for pareja in parejas:
        cuentas[pareja.estado] += 1
    return cuentas


def _informe(registros, parejas, cuentas, diferencias, imagenes, identicos, con_imagenes) -> str:
    """El Markdown del informe, que "Markdown a PDF" convierte en el documento."""
    antes, despues = registros
    lineas = [
        '# Comparación de dos documentos',
        '',
        '| | Documento | Páginas |',
        '|---|---|---|',
        f'| Antes | {_plano(antes.name)} | {_paginas_de(parejas, "a")} |',
        f'| Después | {_plano(despues.name)} | {_paginas_de(parejas, "b")} |',
        '',
    ]

    if identicos:
        lineas += ['**Los dos documentos dicen lo mismo y se ven igual.** No hay ninguna '
                   'diferencia que enseñar.', '']
        return '\n'.join(lineas)

    lineas += [f'**{_resumen(cuentas)}**', '']

    if diferencias:
        lineas += ['## Lo que cambia en el texto', '']
        for diferencia in diferencias[:MAXIMO_DIFERENCIAS]:
            lineas.append(_linea_de_diferencia(diferencia))
        if len(diferencias) > MAXIMO_DIFERENCIAS:
            lineas.append(f'- …y {len(diferencias) - MAXIMO_DIFERENCIAS} cambios más.')
        lineas.append('')
    else:
        lineas += ['## Lo que cambia en el texto', '',
                   'Nada: el texto es el mismo en los dos documentos. Lo que cambia se ve, '
                   'pero no se lee.', '']

    paginas = [(indice, pareja) for indice, pareja in enumerate(parejas)
               if pareja.estado != comparacion.IGUAL]
    if paginas:
        lineas += ['## Página a página', '']
        lineas.extend(f'- {_titulo_de_pagina(pareja)}' for _, pareja in paginas)
        lineas.append('')
        lineas += [f'Se incluyen imágenes de {len(imagenes)} páginas.' if con_imagenes
                   else 'Informe sin imágenes.', '']
        for indice, pareja in paginas:
            if (imagen := imagenes.get(indice)):
                # Deja sitio para el título y el pie dentro del área de impresión A4.
                ilustracion = f'<p><img src="{imagen}" alt="Página" style="max-height:225mm"></p>'
                lineas += ['<div style="page-break-after: always"></div>', '',
                           f'### {_titulo_de_pagina(pareja)}', '', ilustracion, '', _pie_de_pagina(pareja), '']

    return '\n'.join(lineas)


def _paginas_de(parejas, lado: str) -> int:
    return sum(1 for pareja in parejas if getattr(pareja, lado) is not None)


def _resumen(cuentas: dict) -> str:
    partes = []
    for cuenta, singular, plural in (
            (cuentas[comparacion.IGUAL], 'página igual', 'páginas iguales'),
            (cuentas[comparacion.CAMBIADA], 'cambiada', 'cambiadas'),
            (cuentas[comparacion.ANADIDA], 'añadida', 'añadidas'),
            (cuentas[comparacion.QUITADA], 'quitada', 'quitadas')):
        if cuenta:
            partes.append(f'{cuenta} {singular if cuenta == 1 else plural}')
    if not partes:
        return 'No hay páginas que comparar.'
    if len(partes) == 1:
        return partes[0] + '.'
    return ', '.join(partes[:-1]) + f' y {partes[-1]}.'


def _linea_de_diferencia(diferencia) -> str:
    if diferencia.tipo == comparacion.ANADIDO:
        return f'- **Añadido:** {_plano(diferencia.despues)}'
    if diferencia.tipo == comparacion.QUITADO:
        return f'- **Quitado:** ~~{_plano(diferencia.antes)}~~'
    return (f'- **Cambiado:** ~~{_plano(diferencia.antes)}~~ → '
            f'{_plano(diferencia.despues)}')


def _titulo_de_pagina(pareja) -> str:
    if pareja.estado == comparacion.ANADIDA:
        return f'Página {pareja.b + 1} · añadida'
    if pareja.estado == comparacion.QUITADA:
        return f'Página {pareja.a + 1} · quitada'
    return f'Página {pareja.b + 1} · cambiada'


def _pie_de_pagina(pareja) -> str:
    if pareja.estado == comparacion.ANADIDA:
        return '_Esta página no estaba en el documento de antes._'
    if pareja.estado == comparacion.QUITADA:
        return '_Esta página estaba en el documento de antes y ya no está._'
    return (f'_Lo recuadrado es lo que cambia respecto a la página {pareja.a + 1} '
            'del documento de antes._')


def _plano(texto: str) -> str:
    """Texto de un documento metido dentro del informe, sin que lo maquete.

    Viene del Markdown del original, así que trae almohadillas, asteriscos y
    barras verticales que romperían la lista o la tabla del informe.
    """
    limpio = ' '.join(texto.split())
    for caracter in ('\\', '`', '*', '_', '[', ']', '#', '|', '~', '<', '>'):
        limpio = limpio.replace(caracter, '\\' + caracter)
    return limpio
