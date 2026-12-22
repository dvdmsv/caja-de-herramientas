"""Herramienta: tachar de un PDF los datos personales que encajen con un patrón.

Tachar a mano una por una las apariciones de un DNI en un contrato de treinta
páginas es exactamente el trabajo que nadie termina bien: se escapa la del pie de
la página 17. Aquí se marcan los tipos de dato y se aplica al documento entero.

**Lo que hace es una redacción de verdad, no un rectángulo encima.** Es la misma
pareja que usa el visor (`add_redact_annot` + `apply_redactions`): el texto
desaparece del archivo, no se puede copiar ni buscar ni recuperar quitando el
recuadro. Por eso no tiene vuelta atrás y la página lo avisa antes.

Los patrones y su validación están en `api/patrones.py`, fuera de aquí, porque
son lo único de esto que se puede probar con cadenas escritas a mano. Y por eso
mismo los comparte con el visor, que llama a `/inspeccionar` para pre-marcar las
coincidencias y dejar que las revises antes de guardar: reescribir las
expresiones en TypeScript sería garantizar que las dos versiones se separan.

Lo que **no** hace: mirar dentro de los archivos adjuntos ni en el certificado de
una firma, que son otro sitio donde puede quedar un nombre. La inspección dice
cuáles lleva el documento (`sin_revisar`) y la página lo avisa.
"""
import os
from bisect import bisect_left
from dataclasses import dataclass
from math import atan2, degrees

import fitz  # PyMuPDF
from flask import Blueprint, jsonify

import config
from api import current_session, datos_del_documento, limites, params, patrones, progreso
from api.abrir_pdf import abrir
from api.alternativas_pdf import (aplicar_estructura, editar_alternativas,
                                  preparar_estructura, retirar_recursos_sustituidos)
from api.anotaciones_tachadas import textos_encima
from api.pdf_geometria import matriz_visible
from api.tachados_pdf import aplicar_tachados, aplicar_tachados_oblicuos
from api.texto_tachado_pdf import Renglon, alinear, anclas_de_renglon, capas
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('anonimizar_pdf', __name__, url_prefix='/api/tools')

# Este trabajo ocurre **dentro** del proceso, no como programa aparte, así que
# necesita su propio plazo: sin él el único freno sería el de gunicorn.
PLAZO_EN_PROCESO = config.entorno_entero('RASTER_TIMEOUT_SECONDS', 180)

# Lo que queda a la vista donde estaba el dato. Los mismos dos que ofrece el
# visor al tachar, y por la misma razón: más colores no ayudan a nadie.
COLORES = {'negro': (0, 0, 0), 'blanco': (1, 1, 1)}

# Tope de coincidencias en un documento. **No es un límite de producto**: un
# contrato de trescientas páginas con un DNI en cada una es uso corriente, y
# medido da unas 24 coincidencias por página. Con el tope en 2000 esto fallaba a
# partir de unas 84 páginas, que es justo el caso para el que se hizo la
# herramienta. Lo que acota de verdad el trabajo es el plazo y el `RLIMIT_CPU`;
# esto es sólo la red contra una expresión que case con todo.
#
# Tiene que ir a la par con `MAXIMO_MARCAS` del visor: si el visor admitiera
# menos, marcar funcionaría y **guardar** fallaría con otro 413. Hay un test que
# lo cruza.
MAXIMO_ZONAS = 50_000

# Cuánto texto se puede probar de una vez en el constructor de expresiones. Son
# unos ejemplos escritos a mano, no un documento.
MAXIMO_PRUEBA = 5000

# Cuántos ejemplos del documento se enseñan: los suficientes para ver si la
# expresión coge lo que debe, y no una lista que haya que leer.
MAXIMO_EJEMPLOS = 10


@dataclass
class _Zona:
    rect: fitz.Rect
    tipo: str
    oblicua: tuple[fitz.Quad, float] | None


@bp.post('/anonimizar-pdf/inspeccionar')
@limites.con_plazo(limites.PLAZO_AUXILIAR, 'La búsqueda')
def inspeccionar():
    """Qué se encontraría, sin tocar el archivo.

    Devuelve el recuento por tipo —que es lo que se enseña antes de un borrado
    irreversible— y, para el visor, dónde está cada cosa.
    """
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')
    tipos, propio = _leer_ajustes(datos)

    ruta, _ = _documento(session_id, file_ids[0])
    ejemplos: list[str] = []
    with fitz.open(ruta) as documento:
        _comprobar_abierto(documento)
        zonas, sin_capa = _zonas(documento, tipos, propio, ejemplos if propio is not None else None)
        fuera = datos_del_documento.donde(documento, _buscador(tipos, propio))
        # Cada zona va con su tipo, no sólo con su rectángulo: el visor las
        # pinta como marcas suyas y en el panel lateral hay que poder leer
        # «DNI» en vez de un rectángulo sin nombre.
        paginas = []
        for numero, lista in sorted(zonas.items()):
            pagina = documento[numero - 1]
            paginas.append({'pagina': numero, 'marcas': [_marca_visible(pagina, zona) for zona in lista]})

    recuento: dict = {}
    for lista in zonas.values():
        for zona in lista:
            recuento[zona.tipo] = recuento.get(zona.tipo, 0) + 1

    return jsonify({
        'paginas_sin_capa': sin_capa,
        'total': sum(recuento.values()),
        'recuento': [{'tipo': tipo, 'cuantas': cuantas} for tipo, cuantas in recuento.items()],
        'paginas': paginas,
        # Título, autor e índice no tienen un sitio en la página que marcar.
        'fuera_de_pagina': fuera,
        'sin_revisar': datos_del_documento.sin_revisar(ruta),
        # Lo que casa con la expresión propia, para el constructor: «casaría con
        # EXP-2026-0001, EXP-2025-0042…». El visor no lo usa.
        'ejemplos': ejemplos,
    })


@bp.post('/anonimizar-pdf/probar')
@limites.con_plazo(limites.PLAZO_AUXILIAR, 'La prueba')
def probar():
    """Prueba la expresión propia contra unos ejemplos escritos a mano.

    La prueba la hace el `re` de Python y no el navegador por la misma razón por
    la que el constructor no valida nada: es el motor que luego tacha, y sus
    reglas no son las de JavaScript. Se busca línea a línea, como en el
    documento se busca renglón a renglón.
    """
    datos = params.cuerpo()
    texto = datos.get('texto') or ''
    patron = (datos.get('patron') or '')
    if not isinstance(texto, str) or not isinstance(patron, str):
        raise ApiError('La prueba no es válida.', 400)
    if len(texto) > MAXIMO_PRUEBA:
        raise ApiError(f'El texto de prueba no puede pasar de {MAXIMO_PRUEBA} caracteres.', 400)
    if not patron.strip():
        raise ApiError('Escribe una expresión para probarla.', 400)
    try:
        propio = patrones.compilar(patron.strip())
    except ValueError as err:
        raise ApiError(str(err), 400) from err

    lineas = [patrones.trozos_de_linea(linea, propio) for linea in texto.split('\n')]
    total = sum(1 for linea in lineas for trozo in linea if trozo['coincide'])
    return jsonify({'total': total, 'lineas': lineas})


@bp.post('/anonimizar-pdf')
@limites.con_plazo(PLAZO_EN_PROCESO, 'El tachado')
def anonimizar_pdf():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')
    tipos, propio = _leer_ajustes(datos)
    color = COLORES[params.opcion(datos, 'color', COLORES, 'negro')]

    ruta, record = _documento(session_id, file_ids[0])
    with abrir(ruta) as documento, storage.lote_salidas(session_id) as reservar:
        _comprobar_abierto(documento)
        datos_por_pagina: dict[int, set[str]] = {}
        zonas, sin_capa = _zonas(documento, tipos, propio, datos_por_pagina=datos_por_pagina)
        buscar = _buscador(tipos, propio)
        if not zonas and not datos_del_documento.donde(documento, buscar):
            raise ApiError('No se ha encontrado ninguno de los datos que has marcado. '
                           'El documento se queda como estaba.', 422)

        seleccion_documento = set().union(*datos_por_pagina.values())
        estructura = preparar_estructura(documento, lambda texto: patrones.recortar_alternativa(
            texto, tipos, propio, seleccion_documento))
        for numero, pagina in progreso.contando(enumerate(documento, start=1),
                                                documento.page_count, 'Tachando'):
            if numero not in zonas:
                continue
            marcas = zonas[numero]
            aplicar_tachados(pagina, [(zona.rect, color) for zona in marcas if zona.oblicua is None])
            aplicar_tachados_oblicuos(pagina, [(*zona.oblicua, color) for zona in marcas if zona.oblicua is not None])
            seleccion = datos_por_pagina[numero]
            editar_alternativas(pagina, lambda texto: patrones.recortar_alternativa(texto, tipos, propio, seleccion))

        aplicar_estructura(estructura)
        for numero, seleccion in datos_por_pagina.items():
            _comprobar_tachado(documento[numero - 1], tipos, propio, seleccion)
        datos_del_documento.borrar(documento, buscar)
        retirar_recursos_sustituidos(documento)

        base = os.path.splitext(nombre_seguro(record.name))[0]
        destino, salida = reservar(f'{base}-anonimizado.pdf')
        documento.save(destino, deflate=True, garbage=3, encryption=fitz.PDF_ENCRYPT_KEEP)
        archivo = storage.commit_output(session_id, salida).to_json()

    return jsonify({'files': [archivo],
                    'paginas_sin_capa': sin_capa, 'tachadas': sum(len(lista) for lista in zonas.values())}), 201


def _leer_ajustes(datos: dict) -> tuple[set, object]:
    """Qué hay que buscar. Compartido por la inspección y la ejecución.

    Va junto a propósito: si cada una leyera lo suyo, el recuento que se enseña
    y lo que luego se tacha dejarían de coincidir en cuanto alguien tocase un
    valor por defecto.
    """
    crudos = datos.get('tipos', [])
    if not isinstance(crudos, list) or not all(isinstance(t, str) for t in crudos):
        raise ApiError('La lista de tipos de dato no es válida.', 400)

    desconocidos = [t for t in crudos if t not in patrones.PATRONES]
    if desconocidos:
        admitidos = ', '.join(patrones.PATRONES)
        raise ApiError(f'Tipo de dato no válido: "{desconocidos[0]}". '
                       f'Admitidos: {admitidos}.', 400)

    texto = datos.get('patron') or ''
    if not isinstance(texto, str):
        raise ApiError('La expresión no es válida.', 400)
    texto = texto.strip()

    propio = None
    if texto:
        try:
            propio = patrones.compilar(texto)
        except ValueError as err:
            raise ApiError(str(err), 400) from err

    if not crudos and propio is None:
        raise ApiError('Marca al menos un tipo de dato, o escribe una expresión propia.', 400)

    return set(crudos), propio


def _buscador(tipos, propio):
    return lambda texto: patrones.coincidencias(texto, tipos, propio)


def _encima(pagina, tipos, propio, ejemplos=None):
    """Los datos de campos, notas y enlaces. La zona es la anotación entera."""
    for rect, renglones in textos_encima(pagina):
        vistos = set()  # El valor de un campo y su etiqueta pueden repetir el dato.
        for texto in renglones:
            linea = Renglon(texto, [tuple(rect)] * len(texto), (1, 0), (rect.x0, rect.y0))
            for inicio, fin, tipo in _hallar(linea, tipos, propio, ejemplos):
                if (tipo, texto[inicio:fin]) not in vistos:
                    vistos.add((tipo, texto[inicio:fin]))
                    yield _zona_de_coincidencia(linea, inicio, fin, tipo), texto[inicio:fin]


def _documento(session_id: str, file_id: str):
    record = storage.record_of(session_id, file_id)
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)
    return storage.path_of(session_id, file_id), record


def _comprobar_abierto(documento) -> None:
    if not documento.is_pdf:
        raise ApiError('El archivo no es un PDF válido.', 422)
    if documento.needs_pass:
        raise ApiError('El PDF está protegido con contraseña. Quítasela primero.', 422)
    if documento.page_count == 0:
        raise ApiError('El PDF no tiene páginas.', 422)


def _tramo_alternativo(semantico, anclas, inicio, fin, tramo):
    primera = bisect_left(anclas, (inicio,))
    ultima = bisect_left(anclas, (fin,))
    # Los caracteres ordinarios comparten las mismas cajas en ambas capas.
    # Una sustitución representa el tramo dibujado entre los bordes comunes.
    con_caja = sum(caja is not None for caja in semantico.cajas[inicio:fin])
    if ultima - primera == con_caja:
        return None
    desde = anclas[primera - 1][1] + 1 if primera else tramo[0]
    hasta = anclas[ultima][1] if ultima < len(anclas) else tramo[1]
    return (desde, hasta) if desde < hasta else None


def _hallar(linea, tipos, propio, ejemplos):
    if ejemplos is not None and len(ejemplos) < MAXIMO_EJEMPLOS:
        for inicio, fin, _ in patrones.coincidencias(linea.texto, set(), propio):
            hallado = linea.texto[inicio:fin]
            if hallado not in ejemplos:
                ejemplos.append(hallado)
                if len(ejemplos) == MAXIMO_EJEMPLOS:
                    break
    return patrones.coincidencias(linea.texto, tipos, propio)


def _buscar_pagina(semanticas, literales, tipos, propio, ejemplos):
    if literales is None:
        for linea in semanticas:
            for inicio, fin, tipo in _hallar(linea, tipos, propio, ejemplos):
                zona = _zona_de_coincidencia(linea, inicio, fin, tipo)
                if zona is not None:
                    yield zona, linea.texto[inicio:fin]
        return
    pares, hasta = alinear(semanticas, literales)
    iguales = set()
    vistos = {}
    hallazgos = {}
    intervalos = {}

    def buscar_literal(indice):
        if indice not in hallazgos:
            linea = literales[indice]
            local = _hallar(linea, tipos, propio, ejemplos)
            por_dato = {}
            for inicio, fin, tipo in local:
                por_dato.setdefault((tipo, linea.texto[inicio:fin]), []).append((inicio, fin))
            hallazgos[indice] = local
            intervalos[indice] = por_dato
        return hallazgos[indice]

    for i, linea in enumerate(semanticas):
        par = pares[i]
        contraparte = literales[par[0]] if par is not None else None
        alterado = contraparte is not None and contraparte.texto != linea.texto
        if par is not None and not alterado:
            iguales.add(par[0])
        anclas = anclas_de_renglon(linea, contraparte) if alterado else []
        for inicio, fin, tipo in _hallar(linea, tipos, propio, ejemplos):
            dato = linea.texto[inicio:fin]
            tramo = (_tramo_alternativo(linea, anclas, inicio, fin, (par[1], hasta[i]))
                     if alterado else None)
            elegida, principio, limite = linea, inicio, fin
            if tramo is not None:
                desde, final = tramo
                buscar_literal(par[0])
                mismas = intervalos[par[0]].get((tipo, dato), ())
                indice = bisect_left(mismas, (desde,))
                # El glifo literal da la posición precisa cuando la etiqueta
                # repite el dato con un prefijo o sufijo accesible diferente.
                if indice < len(mismas) and mismas[indice][1] <= final:
                    continue
                elegida, principio, limite = contraparte, desde, final
            zona = _zona_de_coincidencia(elegida, principio, limite, tipo)
            if zona is not None:
                if alterado:
                    vistos.setdefault(par[0], set()).add((*zona.rect, tipo, dato))
                yield zona, dato
            elif alterado:
                raise ApiError('El PDF contiene texto alternativo que no se puede situar para tacharlo.', 422)
    for i, linea in enumerate(literales):
        if i in iguales:
            continue
        marcadas = vistos.get(i, ())
        for inicio, fin, tipo in buscar_literal(i):
            zona = _zona_de_coincidencia(linea, inicio, fin, tipo)
            dato = linea.texto[inicio:fin]
            if zona is not None and (*zona.rect, tipo, dato) not in marcadas:
                yield zona, dato


def _comprobar_tachado(pagina, tipos, propio, datos):
    if next(_encima(pagina, tipos, propio), None):
        raise ApiError('Queda un dato en un campo o una nota del PDF. No se ha guardado la copia.', 422)
    semanticas, literales = capas(pagina)
    for linea in (*semanticas, *(literales or ())):
        if any(linea.texto[inicio:fin] in datos
               for inicio, fin, _ in patrones.coincidencias(linea.texto, tipos, propio)):
            raise ApiError('El tachado dejó texto recuperable en el PDF. No se ha guardado la copia.', 422)


def _caja_de_coincidencia(cajas, direccion):
    rect = fitz.Rect()
    for caja in cajas:
        if caja is not None:
            rect |= fitz.Rect(caja)
    if rect.is_empty:
        return None
    # Los glifos consecutivos comparten borde. Un margen subpunto evita que
    # el redondeo de PDF convierta ese borde en una intersección.
    if abs(direccion[1]) < 0.0001:
        margen = min(0.05, rect.width / 4)
        rect.x0 += margen
        rect.x1 -= margen
    elif abs(direccion[0]) < 0.0001:
        margen = min(0.05, rect.height / 4)
        rect.y0 += margen
        rect.y1 -= margen
    return rect


def _zona_de_coincidencia(linea, inicio, fin, tipo):
    if linea.cuadros is None:
        rect = _caja_de_coincidencia(linea.cajas[inicio:fin], linea.direccion)
        return _Zona(rect, tipo, None) if rect is not None else None
    angulo = degrees(atan2(linea.direccion[1], linea.direccion[0]))
    giro = fitz.Matrix(-angulo)
    cajas = [(cuadro * giro).rect for cuadro in linea.cuadros[inicio:fin] if cuadro is not None]
    rect = _caja_de_coincidencia(cajas, (1, 0))
    if rect is None:
        return None
    cuadro = rect.quad * ~giro
    return _Zona(cuadro.rect, tipo, (cuadro, angulo))


def _zonas(documento, tipos: set, propio, ejemplos: list | None = None,
           datos_por_pagina: dict[int, set[str]] | None = None) -> tuple[dict, list[int]]:
    """Localiza las coincidencias por renglón y página (numeradas desde 1)."""
    encontradas: dict = {}
    sin_capa = []
    con_texto = False
    total = 0

    for numero, pagina in enumerate(documento, start=1):
        lineas, literales = capas(pagina)
        if lineas or literales:
            con_texto = True
        elif pagina.get_image_info():
            sin_capa.append(numero)
        encima = list(_encima(pagina, tipos, propio, ejemplos))
        con_texto = con_texto or bool(encima)
        for zona, dato in (*_buscar_pagina(lineas, literales, tipos, propio, ejemplos), *encima):
            total += 1
            if total > MAXIMO_ZONAS:
                _pasarse(total, propio)
            encontradas.setdefault(numero, []).append(zona)
            if datos_por_pagina is not None:
                datos_por_pagina.setdefault(numero, set()).add(dato)

    if not con_texto:
        raise ApiError(
            'Este PDF no tiene texto: es un escaneado, y lo que parecen letras son '
            'una imagen. Pásalo antes por "PDF con OCR" y vuelve aquí.', 422)

    return encontradas, sin_capa


def _pasarse(total: int, propio) -> None:
    """Se han encontrado tantas que esto ya no es anonimizar un documento.

    El mensaje cambia según haya expresión propia o no. Decirle «tu expresión
    casa con demasiadas cosas» a quien sólo marcó «DNI» lo manda a buscar el
    problema donde no está.
    """
    if propio is not None:
        raise ApiError(
            f'Tu expresión casa con más de {MAXIMO_ZONAS} trozos del documento. '
            'Afínala y vuelve a probar: la cuenta de arriba te dice cuántos va '
            'encontrando.', 413)
    raise ApiError(
        f'Este documento tiene más de {MAXIMO_ZONAS} datos personales, que es más '
        'de lo que cabe tratar de una vez. Pártelo con "Dividir PDF" y anonimiza '
        'cada parte.', 413)


def _proporciones(pagina, zona) -> list:
    """El camino de vuelta: de rectángulo del archivo a proporciones de 0 a 1.

    Es el inverso exacto de `_rectangulos` del visor, y tiene que serlo: lo que
    devuelve esto lo pinta el visor como una marca más. `get_text` mide en el
    espacio sin girar y `page.rect` es la página **ya girada**, así que hay que
    llevar el rectángulo al espacio que se ve antes de
    dividir. Sin eso, en un PDF con `/Rotate` las marcas salen en otro sitio.
    """
    rect = fitz.Rect(zona[:4]) * matriz_visible(pagina)
    rect.normalize()
    caja = pagina.rect
    return [(rect.x0 - caja.x0) / caja.width, (rect.y0 - caja.y0) / caja.height,
            (rect.x1 - caja.x0) / caja.width, (rect.y1 - caja.y0) / caja.height]


def _marca_visible(pagina, zona) -> dict:
    rect = _proporciones(pagina, zona.rect)
    if zona.oblicua is None:
        return {'tipo': zona.tipo, 'rect': rect}
    cuadro = zona.oblicua[0] * matriz_visible(pagina)
    caja = pagina.rect
    puntos = [(punto - caja.tl) for punto in cuadro]
    return {'tipo': zona.tipo, 'rect': [max(0., min(1., v)) for v in rect],
            'cuadro': [v for punto in puntos for v in (punto.x / caja.width, punto.y / caja.height)]}
