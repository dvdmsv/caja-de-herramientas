"""Herramienta: reducir el peso de un PDF.

Casi todo el peso de un PDF suele estar en sus imágenes, así que el trabajo real
es recomprimirlas. Además se limpia la estructura del documento: objetos
huérfanos, flujos sin comprimir y fuentes duplicadas.

Se puede pedir por nivel o **por tamaño**: «que no pase de 2 MB», que es lo que
dicen las sedes electrónicas. Con un tamaño, se busca la compresión más suave
que lo cumple —para no estropear las fotos más de lo necesario— en vez de ir
probando niveles a mano.
"""
import io
import os
import shutil
import tempfile

import fitz  # PyMuPDF
import pikepdf
from PIL import Image
from flask import Blueprint, jsonify

import config
from api import current_session, params, progreso
from api.abrir_pdf import abrir
from api import limites
from api.imagenes_pdf import hay_imagenes_ilegibles, recorrer_imagenes
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('comprimir_pdf', __name__, url_prefix='/api/tools')
M = fitz.mupdf

# Plazo de este trabajo, que ocurre **dentro** del proceso y no como programa
# aparte: sin él, el único freno era el plazo de gunicorn, que mata al worker
# entero y con él las peticiones que llevara en sus otros hilos.
PLAZO_EN_PROCESO = config.entorno_entero('RASTER_TIMEOUT_SECONDS', 180)

# Calidad JPEG y lado mayor admitido para las imágenes de dentro del PDF.
#
# `ninguno` no toca las imágenes: limpiar la estructura casi no baja nada en un
# PDF normal, porque el peso está en las imágenes. Existe para quien sólo quiere
# optimizar el archivo para la web sin degradar sus fotos.
NIVELES = {
    'ninguno': None,
    'suave': {'calidad': 85, 'lado_maximo': 2200},
    'media': {'calidad': 70, 'lado_maximo': 1600},
    'fuerte': {'calidad': 45, 'lado_maximo': 1100},
}

# Los pasos que se prueban cuando se pide un tamaño, de más suave a más fuerte.
# El primero no toca las imágenes: a veces basta con limpiar la estructura.
# Los extremos van más allá de "fuerte" a propósito: quien pide un tamaño
# prefiere unas fotos peores a un archivo que la sede le rechaza.
ESCALERA = [
    None,
    {'calidad': 85, 'lado_maximo': 2200},
    {'calidad': 75, 'lado_maximo': 1800},
    {'calidad': 65, 'lado_maximo': 1500},
    {'calidad': 55, 'lado_maximo': 1200},
    {'calidad': 45, 'lado_maximo': 1000},
    {'calidad': 35, 'lado_maximo': 800},
    {'calidad': 25, 'lado_maximo': 600},
]

# Tope del tamaño que se puede pedir, en MB. Sólo para cortar un número absurdo.
OBJETIVO_MAXIMO_MB = 1000

# Recomprimir una imagen ya pequeña casi nunca compensa y sí degrada.
MINIMO_BYTES = 20 * 1024
MINIMO_LADO = 80


@bp.post('/comprimir-pdf')
@limites.con_plazo(PLAZO_EN_PROCESO, 'La compresión')
def comprimir_pdf():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')
    nivel = params.opcion(datos, 'nivel', NIVELES, 'media')
    # Linearizar: reordena el archivo para que un visor pueda enseñar la primera
    # página sin haberlo descargado entero. No cambia lo que se ve.
    para_web = params.booleano(datos, 'web', False)
    # Tamaño máximo en MB; 0 es comprimir por nivel.
    objetivo_mb = params.decimal(datos, 'objetivo_mb', 0.0, float('-inf'), float('inf'))
    if not 0 <= objetivo_mb <= OBJETIVO_MAXIMO_MB:
        raise ApiError('El tamaño objetivo no es válido.', 400)

    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)
    origen = storage.path_of(session_id, file_ids[0])

    base = os.path.splitext(nombre_seguro(record.name))[0]
    tamano_original = os.path.getsize(origen)
    objetivo = int(objetivo_mb * 1024 * 1024) if objetivo_mb > 0 else None
    with storage.lote_salidas(session_id) as reservar:
        destino, salida = reservar(f'{base}-comprimido.pdf')
        if objetivo is not None:
            _buscar_tamano(origen, para_web, destino=destino, objetivo=objetivo)
        else:
            _comprimir(origen, destino, NIVELES[nivel], para_web)
            # La tabla de lectura progresiva puede requerir espacio adicional.
            if not para_web and os.path.getsize(destino) >= tamano_original:
                shutil.copyfile(origen, destino)
        resultado = storage.commit_output(session_id, salida)

    respuesta = {
        'files': [resultado.to_json()],
        'resumen': {'antes': tamano_original, 'despues': resultado.size},
    }
    if objetivo is not None:
        respuesta['objetivo'] = {'bytes': objetivo, 'logrado': resultado.size <= objetivo}
    return jsonify(respuesta), 201


@bp.post('/comprimir-pdf/minimo')
@limites.con_plazo(PLAZO_EN_PROCESO, 'El cálculo del mínimo')
def minimo():
    """Mide el menor PDF que se puede entregar con los ajustes solicitados."""
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')
    para_web = params.booleano(datos, 'web', False)
    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)
    origen = storage.path_of(session_id, file_ids[0])
    return jsonify({'minimo': _buscar_tamano(origen, para_web), 'original': os.path.getsize(origen)})


def _abrir_pdf(origen: str) -> fitz.Document:
    try:
        documento = abrir(origen)
    except Exception as err:
        raise ApiError(f'No se ha podido abrir el PDF: {err}', 422) from err

    if not documento.is_pdf:
        documento.close()
        raise ApiError('El archivo no se ha podido abrir como PDF.', 422)
    if documento.needs_pass:
        documento.close()
        raise ApiError('El PDF está protegido con contraseña.', 422)
    if not documento.page_count:
        documento.close()
        raise ApiError('El PDF no tiene páginas.', 422)
    return documento


def _comprimir(origen: str, destino: str, ajustes: dict | None, para_web: bool,
               etapa: str = 'Recomprimiendo imágenes', *, limpiar: bool | None = None) -> None:
    """Una pasada de compresión con unos ajustes, del original a `destino`."""
    with _abrir_pdf(origen) as documento:
        if limpiar is None:
            limpiar = not hay_imagenes_ilegibles(documento)
        if ajustes:
            _recomprimir_imagenes(documento, etapa=etapa, **ajustes)
        # Limpiar la estructura y escribirlo entero no es despreciable en un
        # PDF grande, y no se puede contar: se dice al menos qué está pasando.
        progreso.fase('Guardando el documento', cancelable=False)
        # `no_new_id`: conservar el /ID del original en vez de inventar uno. El
        # que inventa MuPDF son 16 bytes al azar que unas veces escribe en
        # hexadecimal y otras como texto con escapes, así que el mismo documento
        # comprimido dos veces pesaba uno o dos bytes distinto. Y eso rompía la
        # promesa de `/minimo`: quien pedía justo el mínimo podía quedarse sin
        # él por un byte. Medido: el mismo PDF dio 68380 y 68381.
        cifrado = documento.xref_get_key(-1, 'Encrypt')[0] != 'null'
        opciones = dict(garbage=4, deflate=True, deflate_images=True, deflate_fonts=True,
                        clean=limpiar, no_new_id=True, encryption=fitz.PDF_ENCRYPT_KEEP)
        if para_web:
            # qpdf escribe las tablas de acceso progresivo tras la compresión
            # y conserva la clave y los permisos si el documento está cifrado.
            with tempfile.TemporaryDirectory() as temporal:
                intermedio = os.path.join(temporal, 'comprimido.pdf')
                documento.save(intermedio, **opciones)
                with pikepdf.open(intermedio) as comprimido:
                    comprimido.save(destino, linearize=True, encryption=cifrado, deterministic_id=not cifrado)
        else:
            documento.save(destino, **opciones)


def _buscar_tamano(origen: str, para_web: bool, *, destino: str | None = None,
                   objetivo: int | None = None) -> int:
    """Busca la primera pasada que cabe o el menor resultado medido."""
    original = os.path.getsize(origen)
    if not para_web and objetivo is not None and original <= objetivo:
        _abrir_pdf(origen).close()
        if destino is not None:
            shutil.copyfile(origen, destino)
        return original

    with tempfile.TemporaryDirectory() as temporal:
        intento = os.path.join(temporal, 'intento.pdf')
        mejor = os.path.join(temporal, 'mejor.pdf')
        menor = None if para_web else original
        # Una vez por trabajo: con JPEG 2000 hay que descodificarlas todas.
        with _abrir_pdf(origen) as documento:
            limpiar = not hay_imagenes_ilegibles(documento)
        # La longitud de un JPEG puede subir entre pasos consecutivos.
        for paso, ajustes in enumerate(ESCALERA, start=1):
            progreso.comprobar_cancelacion()
            _comprimir(origen, intento, ajustes, para_web,
                       etapa=f'Intento {paso} de {len(ESCALERA)}: recomprimiendo imágenes', limpiar=limpiar)
            peso = os.path.getsize(intento)
            if menor is None or peso < menor:
                menor = peso
                if destino is not None:
                    os.replace(intento, mejor)
            if objetivo is not None and peso <= objetivo:
                break

        if destino is not None:
            shutil.copyfile(mejor if os.path.isfile(mejor) else origen, destino)
        assert menor is not None
        return menor


def _recomprimir_imagenes(documento, calidad: int, lado_maximo: int,
                          etapa: str = 'Recomprimiendo imágenes') -> None:
    """Sustituye imágenes opacas por JPEG y conserva los recursos de sus máscaras."""
    mascaras = set()
    for xref in range(1, documento.xref_length()):
        progreso.comprobar_cancelacion()
        for clave in ('Mask', 'SMask'):
            tipo, valor = documento.xref_get_key(xref, clave)
            if tipo == 'xref':
                mascaras.add(int(valor.split()[0]))

    pdf = fitz._as_pdf_document(documento)
    for xref, ancho, alto, _ in recorrer_imagenes(documento, MINIMO_LADO, etapa):
        progreso.comprobar_cancelacion()
        if xref in mascaras or _tiene_mascara(documento, xref):
            continue
        try:
            nueva = _a_jpeg(documento, pdf, xref, ancho, alto, calidad, lado_maximo)
        # Los errores de MuPDF no son `RuntimeError`: sin nombrarlos, una sola imagen
        # dañada o con un color que no conoce tumbaba la compresión con un 500.
        except (OSError, ValueError, RuntimeError, M.FzErrorBase, Image.DecompressionBombError) as err:
            if limites.es_falta_de_memoria(err):
                raise
            continue  # Una imagen ilegible se conserva como venía.

        if nueva is not None:
            jpeg, w, h, color = nueva
            documento.update_stream(xref, jpeg, compress=False)
            metadatos = dict(Width=str(w), Height=str(h), ColorSpace=color, BitsPerComponent='8',
                             Filter='/DCTDecode', Decode='null', DecodeParms='null')
            for clave, valor in metadatos.items():
                documento.xref_set_key(xref, clave, valor)


def _tiene_mascara(documento, xref: int) -> bool:
    return (any(documento.xref_get_key(xref, clave)[1] not in ('null', '/None') for clave in ('Mask', 'SMask'))
            or documento.xref_get_key(xref, 'ImageMask') == ('bool', 'true')
            or documento.xref_get_key(xref, 'SMaskInData')[1] not in ('null', '0'))


def _a_jpeg(documento, pdf, xref, ancho, alto, calidad, lado_maximo) -> tuple[bytes, int, int, str] | None:
    """Rellena un raster del tamaño final y aplica /Decode antes de escribir el JPEG."""
    maximo_pixeles = limites.MEGAPIXELES_MAXIMOS * 1_000_000
    grande = ancho * alto > maximo_pixeles
    filtro = documento.xref_get_key(xref, 'Filter')[1]
    es_jpeg = filtro in ('/DCTDecode', '/DCT')
    escala = min(1, lado_maximo / max(ancho, alto))
    if grande:
        if not es_jpeg and filtro not in ('/FlateDecode', '/Fl'):
            return None
        divisor = 8 if escala <= 1 / 8 else 4 if escala <= 1 / 4 else 2 if escala <= 1 / 2 else 1
        if ((ancho + divisor - 1) // divisor) * ((alto + divisor - 1) // divisor) > maximo_pixeles:
            return None
    anterior = documento.xref_stream_raw(xref)
    if not anterior or len(anterior) < MINIMO_BYTES:
        return None
    if grande and es_jpeg:
        with Image.open(io.BytesIO(anterior)) as cabecera:
            if cabecera.format != 'JPEG' or cabecera.size != (ancho, alto):
                return None

    imagen = M.pdf_load_image(pdf, M.pdf_new_indirect(pdf, xref, 0))
    try:
        if imagen.m_internal.mask is not None:
            return None
        gris = documento.xref_get_key(xref, 'ColorSpace')[1] == '/DeviceGray'
        w, h = max(1, int(ancho * escala + 0.5)), max(1, int(alto * escala + 0.5))
        muestras, _, _ = M.fz_get_pixmap_from_image(imagen, M.FzIrect(0, 0, ancho, alto), M.FzMatrix(w, 0, 0, h, 0, 0))
        if (muestras.w(), muestras.h()) != (w, h):
            muestras = M.fz_scale_pixmap(muestras, 0, 0, w, h, M.FzIrect(0, 0, w, h))
        pix = fitz.Pixmap(muestras)
        if pix.colorspace is None:
            return None
        espacio = fitz.csGRAY if gris else fitz.csRGB
        # Conservar las intensidades ya descodificadas en imágenes DeviceGray y
        # DeviceRGB. Dibujarlas sobre otro raster puede cambiar su gama.
        if pix.colorspace.name != espacio.name:
            pix = fitz.Pixmap(espacio, pix)
        modo = 'L' if gris else 'RGB'
        if pix.alpha:
            modo += 'A'
        with Image.frombytes(modo, (w, h), pix.samples) as reducida:
            if pix.alpha:
                if reducida.getchannel('A').getextrema() != (255, 255):
                    return None
                reducida = reducida.convert('L' if gris else 'RGB')
            destino = io.BytesIO()
            reducida.save(destino, 'JPEG', quality=calidad, optimize=True, progressive=True)
        if destino.tell() < len(anterior):
            return destino.getvalue(), w, h, '/DeviceGray' if gris else '/DeviceRGB'
        return None
    finally:
        if grande:
            M.fz_empty_store()
