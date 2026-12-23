"""Herramienta: sacar las imágenes que lleva dentro un PDF.

Por defecto se conservan los JPEG y JPEG 2000 que pueden abrirse por sí solos.
Las imágenes que precisan una máscara u otro recurso del PDF se reconstruyen
como PNG. Quien necesite un formato uniforme puede pedir PNG o JPG.

Un PDF de texto corriente trae docenas de fragmentos diminutos —viñetas, filetes
de las tablas, iconos— que no le interesan a nadie, así que se descartan las que
no llegan a un tamaño mínimo. El filtro usa las medidas que ya vienen en los
datos de la imagen, sin abrirla.
"""
import os
import re

import fitz  # PyMuPDF
from flask import Blueprint, jsonify

import config
from api import current_session, params
from api import limites
from api.imagenes_pdf import recorrer_imagenes
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('extraer_imagenes', __name__, url_prefix='/api/tools')

# Plazo de este trabajo, que ocurre **dentro** del proceso y no como programa
# aparte: sin él, el único freno era el plazo de gunicorn, que mata al worker
# entero y con él las peticiones que llevara en sus otros hilos.
PLAZO_EN_PROCESO = config.entorno_entero('RASTER_TIMEOUT_SECONDS', 180)

# Formatos de salida. "original" vuelca los bytes tal cual.
FORMATOS = {'original', 'PNG', 'JPEG'}

LADO_MINIMO, LADO_MAXIMO, LADO_POR_DEFECTO = 0, 2000, 100

# Un PDF puede llevar miles de imágenes; devolverlas todas haría inservible el
# ZIP y dejaría al servidor escribiendo archivos un buen rato.
MAXIMO_IMAGENES = 300

CALIDAD = 90
M = fitz.mupdf
TRANSPORTES = {'ASCII85Decode', 'ASCIIHexDecode', 'FlateDecode', 'LZWDecode', 'RunLengthDecode',
              'A85', 'AHx', 'Fl', 'LZW', 'RL'}


@bp.post('/extraer-imagenes')
@limites.con_plazo(PLAZO_EN_PROCESO, 'La extracción de imágenes')
def extraer_imagenes():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')
    formato = params.opcion(datos, 'formato', FORMATOS, 'original')
    lado_minimo = params.entero(datos, 'lado_minimo', LADO_POR_DEFECTO, LADO_MINIMO, LADO_MAXIMO)

    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)
    origen = storage.path_of(session_id, file_ids[0])

    try:
        documento = fitz.open(origen)
    except Exception as err:
        raise ApiError(f'No se ha podido abrir "{record.name}": {err}', 422) from err

    base = os.path.splitext(nombre_seguro(record.name))[0]
    with documento, storage.lote_salidas(session_id) as reservar:
        if not documento.is_pdf:
            raise ApiError(f'No se ha podido abrir "{record.name}" como PDF.', 422)
        if documento.needs_pass:
            raise ApiError(f'"{record.name}" está protegido con contraseña. Quítasela primero.', 422)
        registros = []
        for xref, ancho, alto, recursos in recorrer_imagenes(documento, lado_minimo, 'Extrayendo imágenes'):
            try:
                original = _original(documento, xref) if formato == 'original' else None
                extension, datos = original or _renderizar(documento, xref, ancho, alto, formato, recursos)
            except (ApiError, MemoryError):
                raise
            except Exception:  # Una imagen dañada no invalida todo el documento.
                continue
            destino, salida = reservar(f'{base}-imagen-{len(registros) + 1}.{extension}')
            with open(destino, 'wb') as fichero:
                fichero.write(datos)
            registros.append(storage.commit_output(session_id, salida))
            if len(registros) == MAXIMO_IMAGENES:
                break

        if not registros:
            raise ApiError('No se ha encontrado ninguna imagen de ese tamaño en el documento. '
                           'Prueba a bajar el tamaño mínimo.', 422)

        digitos = len(str(len(registros)))
        if digitos > 1:
            registros = [storage.rename(session_id, salida.id, f'{base}-imagen-{numero:0{digitos}d}{salida.ext}')
                         for numero, salida in enumerate(registros, start=1)]
        resultados = [salida.to_json() for salida in registros]

    return jsonify({'files': resultados}), 201


def _original(documento, xref: int) -> tuple[str, bytes] | None:
    if any(documento.xref_get_key(xref, clave)[1] not in ('null', '/None') for clave in ('SMask', 'Mask')):
        return None

    tipo, filtro = documento.xref_get_key(xref, 'Filter')
    if tipo == 'xref':
        filtro = documento.xref_object(int(filtro.split()[0]))
    nombres = re.findall(r'/([A-Za-z0-9]+)', filtro)
    if not nombres or any(t not in TRANSPORTES for t in nombres[:-1]):
        return None
    if nombres[-1] in ('DCTDecode', 'DCT'):
        extraida = documento.extract_image(xref)
        if extraida and extraida['image'].startswith(b'\xff\xd8'):
            return 'jpeg', extraida['image']
    if nombres[-1] == 'JPXDecode':
        datos = _jpx_sin_transporte(documento, xref, nombres[:-1])
        if datos.startswith(b'\x00\x00\x00\x0cjP  \r\n\x87\n'):
            return ('jpx' if datos[20:24].startswith(b'jpx') else 'jp2'), datos
        if datos.startswith(b'\xff\x4f'):
            return 'j2k', datos
    return None


def _jpx_sin_transporte(documento, xref: int, transportes: list[str]) -> bytes:
    bruto = documento.xref_stream_raw(xref)
    if not transportes:
        return bruto
    temporal = documento.get_new_xref()
    documento.update_object(temporal, '<<>>')
    try:
        documento.update_stream(temporal, bruto, compress=False)
        documento.xref_set_key(temporal, 'Filter', '[' + ' '.join('/' + filtro for filtro in transportes) + ']')
        tipo, parametros = documento.xref_get_key(xref, 'DecodeParms')
        if tipo != 'null':
            documento.xref_set_key(temporal, 'DecodeParms', parametros)
        return documento.xref_stream(temporal)
    finally:
        documento.update_stream(temporal, b'', compress=False)


def _renderizar(documento, xref: int, ancho: int, alto: int, formato: str, recursos) -> tuple[str, bytes]:
    limites.comprobar_lienzo(ancho, alto, 'La imagen')
    pdf = fitz._as_pdf_document(documento)
    espacios = M.pdf_dict_gets(recursos, 'ColorSpace')
    imagen = M.pdf_load_object(pdf, xref)
    color = M.pdf_dict_gets(imagen, 'ColorSpace')
    alias = M.pdf_dict_get(espacios, color) if M.pdf_is_name(color) else None
    pagina = documento.new_page(width=ancho, height=alto)
    try:
        # Renderizar sobre una página temporal aplica la máscara y Decode igual que al mostrar el PDF.
        if alias and not M.pdf_is_null(alias):
            M.pdf_dict_puts(imagen, 'ColorSpace', alias)
        pagina.insert_image(pagina.rect, xref=xref, keep_proportion=False)
        if not M.pdf_is_null(espacios):
            temporal = M.pdf_load_object(pdf, pagina.xref)
            M.pdf_dict_puts(M.pdf_dict_gets(temporal, 'Resources'), 'ColorSpace', espacios)
        pixmap = pagina.get_pixmap(alpha=formato != 'JPEG')
        if formato == 'JPEG':
            return 'jpg', pixmap.tobytes('jpeg', jpg_quality=CALIDAD)
        return 'png', pixmap.tobytes('png')
    finally:
        if alias and not M.pdf_is_null(alias):
            M.pdf_dict_puts(imagen, 'ColorSpace', color)
        documento.delete_page(-1)
