"""Reescritura de metadatos de imagen sin tocar la codificación de los píxeles."""
import struct
import zlib

from api.metadatos_tiff import PHOTOSHOP, TiffError, recursos_photoshop as _recursos_photoshop
from errors import ApiError

PNG = b'\x89PNG\r\n\x1a\n'
ICO = b'\0\0\1\0'


def recursos_photoshop(datos: bytes):
    try:
        yield from _recursos_photoshop(datos, inicio=len(PHOTOSHOP))
    except TiffError as error:
        raise ApiError(str(error), 422) from error


def quitar_iptc_jpeg(datos: bytes) -> bytes:
    recursos = [contenido for recurso, contenido in recursos_photoshop(datos) if recurso != 0x0404]
    return PHOTOSHOP + b''.join(recursos) if recursos else b''


RECURSO_IPTC = 0x0404


def _otro_segmento_jpeg(marcador: int, contenido: bytes) -> str | None:
    """Cómo se llama un bloque que no es la imagen ni ninguno de los que ya se enseñan."""
    if marcador == 0xE0:
        return None if contenido.startswith(b'JFIF\0') else 'miniatura'
    if marcador == 0xE1:
        return None if contenido.startswith((b'Exif\0', b'http://ns.adobe.com/')) else 'bloque APP1'
    if marcador == 0xE2:
        if contenido.startswith(b'ICC_PROFILE\0'):
            return None  # Sin el perfil cambian los colores.
        return 'imágenes añadidas' if contenido.startswith(b'MPF\0') else 'bloque APP2'
    if marcador == 0xEB:
        return 'procedencia (C2PA)'
    if marcador == 0xED and contenido.startswith(PHOTOSHOP):
        return 'datos de Photoshop' if any(id_recurso != RECURSO_IPTC
                                           for id_recurso, _ in recursos_photoshop(contenido)) else None
    # Sin el de Adobe (APP14) se interpretan mal los colores.
    return f'bloque APP{marcador - 0xE0}' if 0xE0 <= marcador <= 0xEF and marcador != 0xEE else None


def otros_bloques_jpeg(datos: bytes) -> list[tuple[int, int, str]]:
    """Los bloques que no se ven en ninguna otra parte, y lo que va tras la imagen.

    Detrás de la foto guardan los móviles el vídeo de una «foto en movimiento» o
    imágenes completas con su propio EXIF, ubicación incluida.
    """
    if not datos.startswith(b'\xff\xd8'):
        return []
    bloques = []
    i = 2
    while True:
        i = datos.find(b'\xff', i)
        if i == -1 or i + 1 >= len(datos):
            return bloques  # Sin final: está cortado y no hay nada detrás.
        marcador = datos[i + 1]
        if marcador == 0xFF:
            i += 1
        elif marcador == 0 or 0xD0 <= marcador <= 0xD8 or marcador == 1:
            i += 2  # Datos comprimidos y marcas de reinicio, sin longitud.
        elif marcador == 0xD9:
            # Algunas cámaras rellenan con ceros: eso no es un dato.
            if datos[i + 2:].strip(b'\0\xff'):
                bloques.append((i + 2, len(datos), 'datos tras la imagen'))
            return bloques
        else:
            fin = i + 2 + int.from_bytes(datos[i + 2:i + 4], 'big')
            if fin < i + 4 or fin > len(datos):
                return bloques
            if nombre := _otro_segmento_jpeg(marcador, datos[i + 4:fin]):
                bloques.append((i, fin, nombre))
            i = fin


def sin_otros_bloques_jpeg(datos: bytes) -> bytes:
    """Los quita. Del de Photoshop se queda el IPTC, que se elige aparte."""
    salida, cursor = bytearray(), 0
    for inicio, fin, _ in otros_bloques_jpeg(datos):
        salida += datos[cursor:inicio]
        cursor = fin
        if datos[inicio:inicio + 2] == b'\xff\xed' and datos.startswith(PHOTOSHOP, inicio + 4):
            iptc = b''.join(c for r, c in recursos_photoshop(datos[inicio + 4:fin]) if r == RECURSO_IPTC)
            if iptc:
                contenido = PHOTOSHOP + iptc
                salida += b'\xff\xed' + struct.pack('>H', len(contenido) + 2) + contenido
    return bytes(salida + datos[cursor:])


def bloques_gif(datos: bytes):
    """Localiza comentarios y XMP, incluso entre fotogramas."""
    if len(datos) < 13 or datos[:6] not in (b'GIF87a', b'GIF89a'):
        raise ApiError('El GIF está dañado.', 422)

    def tabla_color(indicador):
        return 3 * (2 << (indicador & 7)) if indicador & 128 else 0

    posicion = 13 + tabla_color(datos[10])
    while posicion < len(datos):
        inicio = posicion
        tipo = datos[posicion]
        posicion += 1
        clave = None
        if tipo == 0x3B:  # Terminador de la animación.
            return
        if tipo == 0x21 and posicion < len(datos):
            etiqueta = datos[posicion]
            posicion += 1
            if etiqueta == 0xFE:
                clave = 'comentario'
            elif etiqueta == 0xFF and datos.startswith(b'\x0bXMP DataXMP', posicion):
                clave = 'xmp'
        elif tipo == 0x2C and posicion + 9 <= len(datos):
            posicion += 10 + tabla_color(datos[posicion + 8])  # Descriptor, paleta y tamaño LZW.
        else:
            raise ApiError('El GIF está dañado.', 422)

        while posicion < len(datos):
            tamano = datos[posicion]
            posicion += 1 + tamano
            if tamano == 0:
                break
        else:
            raise ApiError('El GIF está truncado.', 422)
        if clave:
            yield inicio, posicion, clave
    raise ApiError('El GIF está truncado.', 422)


def entradas_ico(datos: bytes):
    if len(datos) < 6 or not datos.startswith(ICO):
        raise ApiError('El icono está dañado.', 422)
    cuenta, = struct.unpack_from('<H', datos, 4)
    limite = 6 + 16 * cuenta
    if not 1 <= cuenta <= 256 or limite > len(datos):
        raise ApiError('El directorio del icono no es válido.', 422)
    entradas = []
    for entrada in range(6, limite, 16):
        tamano, offset = struct.unpack_from('<II', datos, entrada + 8)
        if not tamano or offset < limite or offset + tamano > len(datos):
            raise ApiError('Una variante del icono está truncada.', 422)
        entradas.append((entrada, offset, tamano))
    for offset, tamano in sorted({(offset, tamano) for _, offset, tamano in entradas}):
        if offset < limite:
            raise ApiError('Las variantes del icono se solapan.', 422)
        limite = offset + tamano
    return entradas


def reescribir_ico(datos: bytes, editar_png) -> bytes:
    entradas = entradas_ico(datos)
    salida = bytearray(datos[:6 + 16 * len(entradas)])
    escritas = {}
    for entrada, offset, tamano in entradas:
        referencia = offset, tamano
        if referencia not in escritas:
            imagen = datos[offset:offset + tamano]
            if imagen.startswith(PNG):
                imagen = editar_png(imagen)
            escritas[referencia] = len(imagen), len(salida)
            salida.extend(imagen)
        struct.pack_into('<II', salida, entrada + 8, *escritas[referencia])
    return bytes(salida)


CLAVES_TEXTO_PNG = {
    b'Raw profile type exif': 'exif', b'Raw profile type APP1': 'exif',
    b'XML:com.adobe.xmp': 'xmp', b'Raw profile type xmp': 'xmp',
    b'Raw profile type iptc': 'iptc',
    b'Comment': 'comentario', b'comment': 'comentario', b'Description': 'comentario',
    # El perfil de color no cuenta nada de nadie y sin él cambia la imagen.
    b'Raw profile type icc': None, b'Raw profile type icm': None,
}


def _clave_png(datos: bytes, tipo: bytes, inicio: int, fin: int) -> tuple[str | None, bytes]:
    """A qué dato pertenece un bloque y el nombre que lleva escrito."""
    if tipo == b'eXIf':
        return 'exif', b''
    if tipo == b'tIME':
        return 'textos-png', b'tIME'
    if tipo not in (b'tEXt', b'zTXt', b'iTXt'):
        return None, b''
    separador = datos.find(b'\0', inicio, min(fin, inicio + 80))
    nombre = datos[inicio:separador] if separador != -1 else tipo
    # Lo que no se reconoce también es texto que viaja con la imagen: el autor,
    # el programa o las instrucciones con las que se generó.
    return CLAVES_TEXTO_PNG.get(nombre, 'textos-png'), nombre


def textos_png(datos: bytes) -> list[str]:
    """Los nombres de los textos sueltos y la fecha de guardado que lleve el PNG."""
    nombres = []
    posicion = len(PNG)
    while posicion + 12 <= len(datos):
        tamano, tipo = struct.unpack_from('>I4s', datos, posicion)
        clave, nombre = _clave_png(datos, tipo, posicion + 8, posicion + 8 + tamano)
        if clave == 'textos-png':
            nombres.append('fecha de guardado' if tipo == b'tIME' else nombre.decode('latin-1'))
        posicion += tamano + 12
    return list(dict.fromkeys(nombres))


def reescribir_png(datos: bytes, borrar: set[str], exif: bytes | None, reemplazar_exif: bool) -> bytes:
    """Copia IDAT, fotogramas y color tal como llegaron y cambia los bloques seleccionados."""
    if not datos.startswith(PNG):
        raise ApiError('El PNG está dañado.', 422)
    fuente = memoryview(datos)
    salida = bytearray(PNG)
    posicion = len(PNG)
    while posicion + 12 <= len(datos):
        tamano, tipo = struct.unpack_from('>I4s', datos, posicion)
        inicio = posicion + 8
        fin = inicio + tamano
        if fin + 4 > len(datos):
            break
        clave, _ = _clave_png(datos, tipo, inicio, fin)
        if clave not in borrar and not (clave == 'exif' and reemplazar_exif):
            salida.extend(fuente[posicion:fin + 4])
        if tipo == b'IHDR' and reemplazar_exif and exif:
            contenido = b'eXIf' + exif[6:]  # PNG contiene datos TIFF sin el prefijo del segmento JPEG.
            salida.extend(struct.pack('>I', len(contenido) - 4))
            salida.extend(contenido)
            salida.extend(struct.pack('>I', zlib.crc32(contenido)))
        if tipo == b'IEND':
            return bytes(salida)
        posicion = fin + 4
    raise ApiError('El PNG está truncado.', 422)


def reescribir_webp(datos: bytes, reemplazar_exif: bool, exif: bytes | None,
                    borrar_xmp: bool, ancho: int, alto: int, alfa: bool) -> bytes:
    if len(datos) < 12 or datos[:4] != b'RIFF' or datos[8:12] != b'WEBP':
        raise ApiError('El WebP está dañado.', 422)
    longitud, = struct.unpack_from('<I', datos, 4)
    fin = longitud + 8
    if not 12 <= fin <= len(datos):
        raise ApiError('El WebP está truncado.', 422)

    def bloque(tipo: bytes, contenido: bytes) -> bytes:
        return tipo + struct.pack('<I', len(contenido)) + contenido + (b'\0' if len(contenido) & 1 else b'')

    bloques = []
    fuente = memoryview(datos)
    posicion = 12
    cabecera = None
    tiene_exif = tiene_xmp = False
    while posicion < fin:
        if posicion + 8 > fin:
            raise ApiError('Falta la cabecera de un bloque WebP.', 422)
        tipo, tamano = struct.unpack_from('<4sI', datos, posicion)
        siguiente = posicion + 8 + tamano + (tamano & 1)
        if siguiente > fin:
            raise ApiError('Un bloque del WebP está truncado.', 422)
        if tipo == b'VP8X':
            if posicion != 12 or tamano != 10:
                raise ApiError('La cabecera extendida WebP no es válida.', 422)
            cabecera = bytearray(datos[posicion + 8:siguiente])
        elif not ((tipo == b'EXIF' and reemplazar_exif) or (tipo == b'XMP ' and borrar_xmp)):
            bloques.append(fuente[posicion:siguiente])
            tiene_exif |= tipo == b'EXIF'
            tiene_xmp |= tipo == b'XMP '
        posicion = siguiente

    if reemplazar_exif and exif:
        # La carga EXIF de WebP se escribe como TIFF, con independencia del prefijo de entrada.
        bloques.append(bloque(b'EXIF', exif[6:]))
        tiene_exif = True
    if cabecera is None and (tiene_exif or tiene_xmp):
        cabecera = bytearray([0x10 if alfa else 0, 0, 0, 0])
        cabecera.extend((ancho - 1).to_bytes(3, 'little'))
        cabecera.extend((alto - 1).to_bytes(3, 'little'))
    if cabecera is not None:
        cabecera[0] = (cabecera[0] & ~0x0C) | (0x08 if tiene_exif else 0) | (0x04 if tiene_xmp else 0)
        bloques.insert(0, bloque(b'VP8X', bytes(cabecera)))
    return b'RIFF' + struct.pack('<I', 4 + sum(map(len, bloques))) + b'WEBP' + b''.join(bloques)
