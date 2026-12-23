"""Herramienta: pasar un libro electrónico EPUB a PDF, para imprimirlo o leerlo
donde no hay lector de EPUB.

**Lo hace MuPDF, el mismo motor de PyMuPDF**, que abre EPUB de serie: maqueta el
libro con su propia hoja de estilos, incrusta sus imágenes y trae su índice. Así
no entra ninguna dependencia nueva, y es rápido: medido, las 748 páginas del
Quijote de Project Gutenberg en menos de tres segundos. Las letras genéricas del
libro («serif») las pone MuPDF con Charis SIL, que lleva dentro.

Un EPUB no tiene páginas: el texto fluye y se corta donde toque según el tamaño
de la hoja y de la letra. Por eso esas dos cosas son las opciones, con valores
de serie pensados para que funcione de un clic: A5, que es el tamaño de un libro,
y la letra que marca el propio EPUB.
"""
import io
import os
import re
import zipfile

import fitz  # PyMuPDF
from flask import Blueprint, jsonify

import config
from api import current_session, limites, params, progreso
from api.epub import tiene_drm
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('epub_a_pdf', __name__, url_prefix='/api/tools')

PLAZO_EN_PROCESO = config.entorno_entero('RASTER_TIMEOUT_SECONDS', 180)

# Ancho y alto en puntos, y la letra base que le va a cada tamaño: un lector de
# 6″ con la letra de un A4 serían cuatro palabras por renglón.
PAGINAS = {
    'a5': (fitz.paper_rect('a5').width, fitz.paper_rect('a5').height, 10.5),
    'a4': (fitz.paper_rect('a4').width, fitz.paper_rect('a4').height, 11.5),
    # 90 × 122 mm, la pantalla de un lector de 6″.
    'lector': (90 / 25.4 * 72, 122 / 25.4 * 72, 9.5),
}

LETRAS = {'pequena': 0.85, 'normal': 1.0, 'grande': 1.2}

# Se convierte por tramos para poder contar por dónde va y cancelar un libro
# largo. Al unir los tramos, cada uno trae su copia de las fuentes: por eso se
# guarda con `garbage=4`, que junta los objetos repetidos (medido, sin eso el
# Quijote pasaba de 7,5 a 8,7 MB).
TRAMO = 40


@bp.post('/epub-a-pdf')
@limites.con_plazo(PLAZO_EN_PROCESO, 'La conversión del libro')
def epub_a_pdf():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un libro EPUB.')
    ancho, alto, letra = PAGINAS[params.opcion(datos, 'pagina', PAGINAS, 'a5')]
    letra *= LETRAS[params.opcion(datos, 'letra', LETRAS, 'normal')]

    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.epub':
        raise ApiError(f'"{record.name}" no es un libro EPUB.', 400)
    ruta = storage.path_of(session_id, file_ids[0])
    # Un EPUB es un ZIP: antes de dárselo a MuPDF, que no reviente al abrirlo.
    limites.comprobar_descomprimido(ruta, record.name)

    libro = _abrir(ruta, record.name)
    with libro:
        libro.layout(width=ancho, height=alto, fontsize=letra)
        total = libro.page_count
        if total == 0:
            raise ApiError(f'"{record.name}" no tiene nada que convertir.', 422)
        indice = libro.get_toc()
        metadatos = libro.metadata or {}

        pdf = fitz.open()
        tramos = range(0, total, TRAMO)
        for inicio in progreso.contando(tramos, len(tramos), 'Maquetando el libro'):
            fin = min(total, inicio + TRAMO) - 1
            with fitz.open('pdf', libro.convert_to_pdf(inicio, fin)) as trozo:
                pdf.insert_pdf(trozo)
        _escribir_enlaces(libro, pdf)

    with pdf:
        # El índice del libro, como marcadores del PDF: es lo que deja saltar a
        # un capítulo en el visor.
        if indice:
            pdf.set_toc(indice)
        pdf.set_metadata({clave: metadatos.get(clave, '') for clave in ('title', 'author', 'subject')
                          if metadatos.get(clave)})
        base = os.path.splitext(nombre_seguro(record.name))[0]
        destino, salida = storage.reserve_output(session_id, f'{base}.pdf')
        # Un solo signo raro trae detrás una fuente entera de varios megas.
        with progreso.estimando('Guardando el PDF', 3):
            pdf.subset_fonts()
            pdf.save(destino, garbage=4, deflate=True)
    return jsonify({'files': [storage.commit_output(session_id, salida).to_json()]}), 201


def _escribir_enlaces(libro: fitz.Document, pdf: fitz.Document) -> None:
    """Los enlaces del libro, que `convert_to_pdf` deja sólo como texto subrayado."""
    for numero in range(libro.page_count):
        for enlace in libro[numero].get_links():
            destino = {'from': enlace['from']}
            if enlace['kind'] == fitz.LINK_GOTO and 0 <= enlace.get('page', -1) < pdf.page_count:
                destino |= {'kind': fitz.LINK_GOTO, 'page': enlace['page'], 'to': enlace.get('to') or fitz.Point(0, 0)}
            elif enlace['kind'] == fitz.LINK_URI and re.match(r'(https?|mailto|tel):', enlace.get('uri', ''), re.IGNORECASE):
                destino |= {'kind': fitz.LINK_URI, 'uri': enlace['uri']}
            else:
                continue
            pdf[numero].insert_link(destino)


def _abrir(ruta: str, nombre: str) -> fitz.Document:
    if _con_drm(ruta):
        raise ApiError(f'"{nombre}" está protegido con DRM: sólo lo puede abrir el programa con el que '
                       'se compró, y convertirlo no es posible.', 422)
    try:
        corregido = _con_fondos_legibles(ruta)
        return fitz.open(stream=corregido, filetype='epub') if corregido else fitz.open(ruta, filetype='epub')
    except Exception as err:
        raise ApiError(f'No se ha podido abrir "{nombre}": el EPUB está dañado ({err}).', 422) from err


_FONDO = re.compile(r'(?<![\w-])background\s*:\s*([^;}"]+)', re.IGNORECASE)


def _con_fondos_legibles(ruta: str) -> bytes | None:
    """El libro con `background: color` escrito como `background-color`.

    Este MuPDF sólo entiende lo segundo: un recuadro oscuro con la letra blanca
    salía en blanco sobre blanco. Devuelve `None` si no hay nada que cambiar.
    """
    import tinycss2
    from tinycss2.color3 import parse_color

    def fondo(coincidencia) -> str:
        valor = coincidencia[1]
        for token in tinycss2.parse_component_value_list(valor):
            if token.type in ('hash', 'ident', 'function') and token.type != 'error' and parse_color(token):
                importante = ' !important' if '!important' in valor.replace(' ', '').lower() else ''
                return f'background-color: {token.serialize()}{importante}'
        return coincidencia[0]

    cambios = {}
    with zipfile.ZipFile(ruta) as libro:
        for info in libro.infolist():
            if not re.search(r'\.(css|x?html?)$', info.filename, re.IGNORECASE):
                continue
            original = libro.read(info)
            try:
                texto = original.decode('utf-8')
            except UnicodeDecodeError:
                continue
            nuevo = _FONDO.sub(fondo, texto) if info.filename.lower().endswith('.css') else re.sub(
                r'<style\b[^>]*>.*?</style>|\sstyle\s*=\s*"[^"]*"', lambda parte: _FONDO.sub(fondo, parte[0]), texto,
                flags=re.IGNORECASE | re.DOTALL)
            if nuevo != texto:
                cambios[info.filename] = nuevo.encode('utf-8')
        if not cambios:
            return None
        salida = io.BytesIO()
        with zipfile.ZipFile(salida, 'w') as copia:
            for info in libro.infolist():
                copia.writestr(info, cambios.get(info.filename) or libro.read(info))
    return salida.getvalue()


def _con_drm(ruta: str) -> bool:
    """Si el libro lleva el contenido cifrado (Adobe, Kindle, Kobo…).

    Sin mirarlo, MuPDF abre el libro sin quejarse y saca páginas de basura. La
    señal es `META-INF/encryption.xml` con algún algoritmo que no sea el
    ofuscado de fuentes, que es legal y muy común.
    """
    try:
        with zipfile.ZipFile(ruta) as zipf:
            return tiene_drm(zipf)
    except (zipfile.BadZipFile, OSError):
        return False  # que lo diga `fitz.open`, que explica mejor qué le pasa
