"""Herramienta: estampar una firma sobre un PDF o una imagen.

La firma es una imagen cualquiera (una foto del trazo sobre papel, un PNG
recortado o lo que dibuje el usuario en el navegador) y se coloca donde se
quiera, con su tamaño y su giro.

En los PDF la firma se inserta como imagen sobre la página: el documento
conserva su texto, sus fuentes y sus marcadores, porque no se rasteriza nada.
"""
import io
import math
import os
from contextlib import closing
from dataclasses import dataclass

import fitz  # PyMuPDF
from PIL import Image
from flask import Blueprint, jsonify, send_file

from api import current_session, imaging, limites, params, vista_previa
from api.abrir_pdf import abrir
from api.formatos import salidas_disponibles
from api.pdf_geometria import matriz_pagina
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('firmar', __name__, url_prefix='/api/tools')

# Anchura de la firma en fracción del ancho de la página.
ANCHO_MINIMO, ANCHO_MAXIMO, ANCHO_POR_DEFECTO = 0.05, 1.0, 0.25

# Umbral a partir del cual un píxel se considera fondo. Por debajo de 200 se
# empezaría a comer el trazo de un bolígrafo azul flojo.
UMBRAL_MINIMO, UMBRAL_MAXIMO, UMBRAL_POR_DEFECTO = 200, 255, 240

ROTACION_MAXIMA = 180.0

# Resolución a la que se rasteriza la firma dentro del PDF, para que el trazo no
# se vea pixelado al ampliar el documento.
PPP_FIRMA = 300
LADO_MAXIMO_ESTAMPA = 16_384

CALIDAD_IMAGEN = 95

FALTA_LA_FIRMA = 'Falta la firma: súbela o dibújala antes de continuar.'

# Dos por decisión de producto, no por coste: se preparan de una en una.
MAXIMO_FIRMAS = 2


@dataclass(frozen=True)
class Colocada:
    """Una firma y dónde va. La posición es el centro, no la esquina: así el
    giro cae donde el navegador lo pinta, que rota sobre el centro."""
    datos: dict
    x: float
    y: float
    ancho: float
    rotacion: float
    pagina: int
    todas: bool


@bp.post('/firmar/previsualizar')
def previsualizar():
    """Prepara el fondo con la orientación que tendrá la imagen firmada."""
    session_id = current_session()
    file_id = params.ids(params.cuerpo(), minimo=1, mensaje='Selecciona una imagen.')[0]
    record = storage.record_of(session_id, file_id)
    if record.ext == '.pdf':
        raise ApiError('Selecciona una imagen.', 400)
    with imaging.abrir(storage.path_of(session_id, file_id), record.name) as imagen:
        with imagen.convert('RGBA') as fondo:
            imaging.redimensionar(fondo, vista_previa.ANCHO_VISTA)
            return _responder_png(fondo)


@bp.post('/firmar/preparar')
def preparar():
    """Devuelve la firma ya procesada, para que el navegador enseñe lo mismo
    que se va a estampar.

    Que este trabajo lo haga el servidor y no el navegador evita tener el
    recorte del fondo implementado dos veces, en Python y en TypeScript, con el
    riesgo de que dejen de coincidir.
    """
    session_id = current_session()
    with firma_preparada(session_id, params.cuerpo()) as firma:
        return _responder_png(firma)


def _responder_png(imagen):
    buffer = io.BytesIO()
    imagen.save(buffer, 'PNG', optimize=True)
    buffer.seek(0)
    return send_file(buffer, mimetype='image/png')


@bp.post('/firmar')
def firmar():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona el documento que quieres firmar.')

    colocadas = _leer_firmas(session_id, datos)

    record = storage.record_of(session_id, file_ids[0])
    origen = storage.path_of(session_id, file_ids[0])
    base = os.path.splitext(nombre_seguro(record.name))[0]

    with storage.lote_salidas(session_id) as reservar:
        if record.ext == '.pdf':
            destino, salida = reservar(f'{base}-firmado.pdf')
            _firmar_pdf(origen, destino, session_id, colocadas)
        else:
            formato, extension = _formato_de_salida(record.ext)
            destino, salida = reservar(f'{base}-firmado{extension}')
            _firmar_imagen(origen, destino, record.name, session_id, colocadas, formato)
        resultado = storage.commit_output(session_id, salida).to_json()
    return jsonify({'files': [resultado]}), 201


def _leer_firmas(session_id: str, datos: dict) -> list[Colocada]:
    """Las firmas de la petición, comprobadas antes de empezar a estampar.

    Van en `firmas`; sin esa lista, la única va suelta en el cuerpo, que es como
    la mandaban las versiones que sólo admitían una.
    """
    firmas = datos.get('firmas', [datos])
    if not isinstance(firmas, list) or not all(isinstance(firma, dict) for firma in firmas):
        raise ApiError('La lista de firmas no es válida.', 400)
    if not firmas:
        raise ApiError(FALTA_LA_FIRMA, 400)
    if len(firmas) > MAXIMO_FIRMAS:
        raise ApiError(f'Se pueden poner {MAXIMO_FIRMAS} firmas como máximo.', 400)
    colocadas = [Colocada(
        datos=firma,
        x=params.decimal(firma, 'x', 0.5, 0.0, 1.0),
        y=params.decimal(firma, 'y', 0.8, 0.0, 1.0),
        ancho=params.decimal(firma, 'ancho', ANCHO_POR_DEFECTO, ANCHO_MINIMO, ANCHO_MAXIMO),
        rotacion=params.decimal(firma, 'rotacion', 0.0, -ROTACION_MAXIMA, ROTACION_MAXIMA),
        pagina=params.entero(firma, 'pagina', 1, 1, 100_000),
        todas=params.booleano(firma, 'todas', False),
    ) for firma in firmas]
    for firma in firmas:
        _registro_de_firma(session_id, firma.get('firma_id'))
    return colocadas


def _registro_de_firma(session_id: str, firma_id):
    if not isinstance(firma_id, str) or not firma_id:
        raise ApiError(FALTA_LA_FIRMA, 400)
    record = storage.record_of(session_id, firma_id)
    if record.ext == '.pdf':
        raise ApiError('La firma tiene que ser una imagen, no un PDF.', 400)
    return record


def firma_preparada(session_id: str, datos: dict, clave: str = 'firma_id',
                    obligatoria: bool = True) -> Image.Image | None:
    """Abre la firma, le quita el fondo si se pide y la recorta.

    Es pública porque "Firmar con certificado" reutiliza el mismo trazo dentro
    de su sello, con otro nombre de parámetro (`trazo_id`) y sin ser obligatorio.
    """
    firma_id = datos.get(clave)
    if not obligatoria and (not isinstance(firma_id, str) or not firma_id):
        return None
    record = _registro_de_firma(session_id, firma_id)

    quitar_fondo = params.booleano(datos, 'quitar_fondo', True)
    umbral = params.entero(datos, 'umbral', UMBRAL_POR_DEFECTO, UMBRAL_MINIMO, UMBRAL_MAXIMO)

    with imaging.abrir(storage.path_of(session_id, firma_id), record.name) as imagen:
        preparada = imaging.quitar_fondo_claro(imagen, umbral) if quitar_fondo else imagen
        recortada = imaging.recortar_transparente(preparada)

    if recortada.width < 2 or recortada.height < 2 or not recortada.getchannel('A').getbbox():
        raise ApiError(
            'Al quitar el fondo no ha quedado nada de la firma. Prueba a bajar el umbral.', 422)
    return recortada


def _firmar_pdf(origen: str, destino: str, session_id: str, colocadas: list[Colocada]) -> None:
    try:
        documento = abrir(origen)
    except Exception as err:
        raise ApiError(f'No se ha podido abrir el PDF: {err}', 422) from err

    with documento:
        if not documento.is_pdf:
            raise ApiError('El archivo no contiene un PDF válido.', 422)
        if documento.needs_pass:
            raise ApiError('El PDF está protegido con contraseña.', 422)
        if documento.page_count == 0:
            raise ApiError('El PDF no tiene páginas.', 422)
        for colocada in colocadas:
            if not colocada.todas and colocada.pagina > documento.page_count:
                raise ApiError(f'El PDF tiene {documento.page_count} páginas y has pedido la '
                               f'{colocada.pagina}.', 400)

        for colocada in colocadas:
            # De una en una: una foto de 40 MP son 160 MB, y no hace falta tener dos.
            # Con `closing`, porque el `with` de Pillow sólo cierra el archivo.
            with closing(firma_preparada(session_id, colocada.datos)) as firma:
                _estampar_en_pdf(documento, firma, colocada)

        documento.save(destino, deflate=True, garbage=3)


def _estampar_en_pdf(documento, firma: Image.Image, colocada: Colocada) -> None:
    primera = 0 if colocada.todas else colocada.pagina - 1
    indices = range(documento.page_count) if colocada.todas else (primera,)

    # La firma se rasteriza una sola vez, con el tamaño que le toca en la
    # primera página, y las demás reutilizan el mismo recurso del PDF.
    referencia = documento[primera].rect.width * colocada.ancho
    estampa, ancho_relativo, alto_relativo = _estampa(firma, referencia, colocada.rotacion)
    xref = 0

    for indice in indices:
        pagina = documento[indice]
        caja = pagina.rect
        # Al girar, la caja que ocupa la firma crece; el trazo mantiene su
        # tamaño. Es lo mismo que hace el `rotate()` del navegador, y sin
        # esto la firma girada saldría más pequeña de lo que se veía.
        medio_ancho = colocada.ancho * caja.width * ancho_relativo / 2
        medio_alto = colocada.ancho * caja.width * alto_relativo / 2
        centro_x, centro_y = caja.x0 + colocada.x * caja.width, caja.y0 + colocada.y * caja.height
        rect = fitz.Rect(centro_x - medio_ancho, centro_y - medio_alto,
                         centro_x + medio_ancho, centro_y + medio_alto)
        # La matriz de MuPDF convierte desde el espacio visible teniendo
        # en cuenta CropBox, UserUnit y Rotate. insert_image vuelve a
        # invertir Page.transformation_matrix antes de insertar la imagen.
        rect = rect * (~matriz_pagina(pagina) * pagina.transformation_matrix)
        xref = pagina.insert_image(rect, xref=xref, stream=None if xref else estampa,
                                   rotate=pagina.rotation, overlay=True)


def _firmar_imagen(origen: str, destino: str, nombre: str, session_id: str,
                   colocadas: list[Colocada], formato: str) -> None:
    with closing(imaging.abrir(origen, nombre)) as documento:
        lienzo = documento.convert('RGBA')

    for colocada in colocadas:
        with closing(firma_preparada(session_id, colocada.datos)) as firma:
            ancho_px = max(1, round(colocada.ancho * lienzo.width))
            alto_px = max(1, round(ancho_px * firma.height / firma.width))
            escalada = firma.resize((ancho_px, alto_px), Image.LANCZOS)
        estampa = _rotar(escalada, colocada.rotacion)
        if estampa is not escalada:
            escalada.close()

        # Pillow recorta el área al pegarla, incluso si la estampa sale del borde.
        lienzo.alpha_composite(estampa, dest=(round(colocada.x * lienzo.width - estampa.width / 2),
                                             round(colocada.y * lienzo.height - estampa.height / 2)))
        estampa.close()
    imaging.guardar(lienzo, destino, formato, CALIDAD_IMAGEN)


def _estampa(firma: Image.Image, ancho_pt: float, rotacion: float) -> tuple[bytes, float, float]:
    """Rasteriza y gira la firma.

    Devuelve el PNG y cuánto mide su caja —ya girada— en relación al ancho que
    se pidió, para que quien la coloque sepa cuánto ocupa de verdad.
    """
    proporcion = firma.height / firma.width
    ancho_ideal = max(1, round(ancho_pt * (PPP_FIRMA / 72)))
    alto_ideal = max(1, round(ancho_ideal * proporcion))
    ancho_px, alto_px = _dimensiones_estampa(ancho_ideal, alto_ideal, rotacion)
    girada = escalada = firma.resize((ancho_px, alto_px), Image.LANCZOS)
    if rotacion:
        try:
            girada = _rotar(escalada, rotacion)
        finally:
            escalada.close()
    try:
        with io.BytesIO() as buffer:
            girada.save(buffer, 'PNG', optimize=True)
            return buffer.getvalue(), girada.width / ancho_px, girada.height / ancho_px
    finally:
        girada.close()


def _caja_rotada(ancho: int, alto: int, rotacion: float) -> tuple[int, int]:
    """Calcula la expansión de Image.rotate antes de reservar el lienzo."""
    giro = -rotacion % 360
    if giro in (90, 270):
        return alto, ancho
    if giro in (0, 180):
        return ancho, alto
    angulo = -math.radians(giro)
    coseno, seno = round(math.cos(angulo), 15), round(math.sin(angulo), 15)
    cx, cy = ancho / 2, alto / 2
    dx = coseno * -cx + seno * -cy + cx
    dy = -seno * -cx + coseno * -cy + cy
    esquinas = ((0, 0), (ancho, 0), (ancho, alto), (0, alto))
    xs = [coseno * x + seno * y + dx for x, y in esquinas]
    ys = [-seno * x + coseno * y + dy for x, y in esquinas]
    return math.ceil(max(xs)) - math.floor(min(xs)), math.ceil(max(ys)) - math.floor(min(ys))


def _dimensiones_estampa(ancho_ideal: int, alto_ideal: int, giro: float) -> tuple[int, int]:
    def cabe(ancho, alto):
        w, h = _caja_rotada(ancho, alto, giro)
        return max(w, h) <= LADO_MAXIMO_ESTAMPA and w * h <= limites.MEGAPIXELES_MAXIMOS * 1_000_000

    if cabe(ancho_ideal, alto_ideal):
        return ancho_ideal, alto_ideal
    lado = max(ancho_ideal, alto_ideal)
    inferior, superior = 1, min(lado, LADO_MAXIMO_ESTAMPA * 2)
    resultado = (1, 1)
    while inferior <= superior:
        medio = (inferior + superior) // 2
        escala = medio / lado
        candidato = max(1, round(ancho_ideal * escala)), max(1, round(alto_ideal * escala))
        if cabe(*candidato):
            resultado = candidato
            inferior = medio + 1
        else:
            superior = medio - 1
    return resultado


def _rotar(imagen: Image.Image, rotacion: float) -> Image.Image:
    """Gira en el mismo sentido que el `rotate()` de CSS, que es el horario."""
    if not rotacion:
        return imagen
    return imagen.rotate(-rotacion, resample=Image.BICUBIC, expand=True)


def _formato_de_salida(extension: str) -> tuple[str, str]:
    """Con qué formato se guarda una imagen firmada.

    Se conserva el de entrada siempre que sea uno de los que la aplicación sabe
    escribir bien; si no (un GIF, por ejemplo), se pasa a PNG, que admite el
    alfa y no pierde calidad.
    """
    escribibles = {f['id'] for f in salidas_disponibles()} - {'PDF'}
    formato = Image.EXTENSION.get(extension.lower())
    if formato in escribibles:
        return formato, extension.lower()
    return 'PNG', '.png'
