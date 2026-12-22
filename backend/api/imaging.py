"""Operaciones de imagen compartidas por las herramientas.

Concentra las tres decisiones que se repiten al guardar: respetar la orientación
de la cámara, adaptar el modo de color al formato de destino y elegir las
opciones de guardado de cada formato.
"""
import os
from io import BytesIO
from mmap import ACCESS_READ, mmap

import numpy as np
from PIL import Image, ImageChops, ImageCms, ImageOps

from api import limites
from api.formatos import CON_CALIDAD, SIN_TRANSPARENCIA
from api.metadatos_tiff import Tiff
from errors import ApiError

# Pillow trae su propio tope contra las "bombas de descompresión", pero por
# defecto sólo **avisa** al pasar de 89 megapíxeles y no falla hasta el doble.
# Aquí se fija el mismo tope que para el rasterizado, y se falla.
Image.MAX_IMAGE_PIXELS = limites.MEGAPIXELES_MAXIMOS * 1_000_000

# Fondo para las imágenes con transparencia que van a un formato sin alfa.
FONDO = (255, 255, 255)

# Por debajo de esta calidad, en PNG compensa reducir la paleta de colores.
UMBRAL_PALETA = 60

# Ancho de la transición al recortar un fondo claro. Sin ella el borde del trazo
# quedaría dentado, como recortado con tijeras.
RAMPA_FONDO = 30


def abrir(ruta: str, nombre: str, *, orientar: bool = True, normalizar_color: bool = True) -> Image.Image:
    """Abre una imagen y aplica la orientación EXIF y el perfil de color."""
    imagen = None
    try:
        fuente = _fuente_tiff(ruta) if nombre.lower().endswith(('.tif', '.tiff')) else ruta
        imagen = Image.open(fuente)
        limites.comprobar_lienzo(imagen.width, imagen.height, f'«{nombre}»')
        imagen.load()
        # Sin esto, las fotos de móvil salen giradas al recomprimirlas. Se hace
        # sobre la misma imagen para no dejar abierto el archivo original y para
        # conservar su `.format`, que indica en qué formato venía.
        if orientar:
            ImageOps.exif_transpose(imagen, in_place=True)
        if normalizar_color:
            imagen = _a_srgb(_a_ocho_bits(imagen))
    except (ApiError, MemoryError):
        # El tope de tamaño y el quedarse sin memoria ya tienen su respuesta
        # (413): disfrazarlos de "no parece una imagen válida" mandaría a quien
        # lo lee a buscar el problema donde no está.
        if imagen is not None:
            imagen.close()
        raise
    except Exception as err:
        if imagen is not None:
            imagen.close()
        raise ApiError(f'No se ha podido leer "{nombre}": no parece una imagen válida.', 422) from err
    return imagen


def _a_ocho_bits(imagen: Image.Image) -> Image.Image:
    """Los grises de 16 bits o en coma flotante, en 8.

    Pillow no los escala al convertirlos: recorta, y una radiografía o un escaneo
    de 16 bits salía en blanco.
    """
    if not (imagen.mode in ('I', 'F') or imagen.mode.startswith('I;16')):
        return imagen
    valores = np.asarray(imagen, dtype=np.float64)
    if imagen.mode == 'F':
        # Lo corriente es de 0 a 1; algunos programas guardan de 0 a 255.
        escala = 255.0 if valores.size and np.nanmax(valores) <= 1 else 1.0
    else:
        escala = 255 / 65535
    ajustada = Image.fromarray(np.clip(np.nan_to_num(valores) * escala + .5, 0, 255).astype(np.uint8))
    ajustada.info.update(imagen.info)
    ajustada.info.pop('transparency', None)
    ajustada.format = imagen.format
    imagen.close()
    return ajustada


def _a_srgb(imagen: Image.Image) -> Image.Image:
    perfil = imagen.info.get('icc_profile')
    if not perfil:
        return imagen

    entrada = imagen
    if imagen.mode == 'LA':
        entrada = imagen.getchannel('L')
    elif imagen.mode in ('P', 'PA') or (imagen.mode == 'RGB' and imagen.has_transparency_data):
        entrada = imagen.convert('RGBA' if imagen.has_transparency_data else 'RGB')
    elif imagen.mode not in ('L', 'RGB', 'RGBA', 'CMYK', 'LAB'):
        return imagen

    modo = 'RGBA' if entrada.mode == 'RGBA' else 'RGB'
    # Un TIFF sin comprimir queda mapeado del archivo, de sólo lectura: escribir
    # encima tumbaba el proceso con una violación de segmento.
    en_sitio = entrada.mode == modo and not entrada.readonly
    salida = None
    try:
        convertida = ImageCms.profileToProfile(
            entrada, ImageCms.ImageCmsProfile(BytesIO(perfil)), ImageCms.createProfile('sRGB'),
            renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC, outputMode=modo, inPlace=en_sitio,
        )
        salida = entrada if en_sitio else convertida
    except (ImageCms.PyCMSError, ImportError):
        # La imagen sigue siendo utilizable si el perfil no se puede interpretar.
        return imagen
    finally:
        if entrada is not imagen and entrada is not salida:
            entrada.close()

    if salida is not imagen:
        if imagen.mode == 'LA':
            salida.putalpha(imagen.getchannel('A'))
        elif imagen.mode == 'L' and imagen.has_transparency_data:
            transparente = imagen.info['transparency']
            salida.putalpha(imagen.point([0 if valor == transparente else 255 for valor in range(256)]))
        salida.info.update(imagen.info)
        salida.format = imagen.format
        imagen.close()
    # Los píxeles ya están en sRGB. Un perfil de origen cambiaría el color otra vez.
    salida.info.pop('icc_profile', None)
    if salida.mode == 'RGBA':
        salida.info.pop('transparency', None)
    return salida


def _fuente_tiff(ruta):
    """Pillow interpreta el marcador BigTIFF sólo en orden little-endian."""
    if not isinstance(ruta, (str, bytes, os.PathLike)):
        return ruta
    with open(ruta, 'rb') as archivo:
        if archivo.read(4) != b'MM\x00+':
            return ruta
        with mmap(archivo.fileno(), 0, access=ACCESS_READ) as fuente, memoryview(fuente) as datos:
            tiff = Tiff(len(fuente), lambda pos, n: fuente[pos:pos+n])
            (_, fin, cabecera), (_, _, anexo) = tiff.vista_clasica()
            return BytesIO(b''.join((cabecera, datos[fin:], anexo)))


def redimensionar(imagen: Image.Image, lado_maximo: int) -> Image.Image:
    """Reduce la imagen para que su lado mayor no pase de `lado_maximo`."""
    if lado_maximo > 0 and max(imagen.size) > lado_maximo:
        imagen.thumbnail((lado_maximo, lado_maximo), Image.LANCZOS)
    return imagen


def quitar_fondo_claro(imagen: Image.Image, umbral: int) -> Image.Image:
    """Vuelve transparente lo que sea más claro que `umbral`.

    Pensado para fotos de una firma sobre papel: el papel desaparece y queda el
    trazo. La transición es suave para que el borde no salga dentado, y la
    máscara se multiplica por el alfa que la imagen ya tuviera, así un PNG
    recortado a mano no se estropea.
    """
    rgba = imagen.convert('RGBA')
    claro = max(0, umbral - RAMPA_FONDO)
    tabla = [255 if v <= claro else 0 if v >= umbral else round(255 * (umbral - v) / RAMPA_FONDO)
             for v in range(256)]
    mascara = rgba.convert('L').point(tabla)
    rgba.putalpha(ImageChops.multiply(rgba.getchannel('A'), mascara))
    return rgba


def recortar_transparente(imagen: Image.Image) -> Image.Image:
    """Quita el aire transparente de alrededor.

    Hace que el recuadro que se arrastra por la pantalla sea la firma y no el
    papel que la rodeaba.
    """
    rgba = imagen if imagen.mode == 'RGBA' else imagen.convert('RGBA')
    caja = rgba.getchannel('A').getbbox()
    return rgba.crop(caja) if caja else rgba


def guardar(imagen: Image.Image, destino, formato: str, calidad: int, *, ppp: int | None = None,
            metadatos: dict | None = None) -> None:
    """Escribe la imagen en el formato pedido con opciones sensatas.

    `destino` es una ruta o un archivo abierto: "Comprimir imagen" prueba varias
    calidades en memoria antes de escribir la buena.
    """
    preparada = adaptar_modo(imagen, formato)
    opciones: dict = {}

    if formato in CON_CALIDAD:
        opciones['quality'] = calidad
        opciones['optimize'] = True
        if formato == 'JPEG':
            opciones['progressive'] = True
        if formato == 'WEBP':
            opciones.pop('optimize', None)
            opciones['method'] = 4
    elif formato == 'PNG':
        opciones['optimize'] = True
        opciones['compress_level'] = 9
        if calidad < UMBRAL_PALETA and preparada.mode == 'RGB':
            # Reducir la paleta baja mucho el peso sin tocar el formato.
            colores = max(16, int(256 * calidad / UMBRAL_PALETA))
            preparada = preparada.quantize(colors=colores, method=Image.MEDIANCUT)
    elif formato == 'TIFF':
        opciones['compression'] = 'tiff_deflate'

    if ppp is not None and formato in {'JPEG', 'PNG', 'TIFF', 'BMP'}:
        opciones['dpi'] = (ppp, ppp)
    if metadatos:
        opciones.update(metadatos)

    try:
        preparada.save(destino, formato, **opciones)
    except OSError as err:
        raise ApiError(f'No se ha podido guardar la imagen: {err}', 422) from err


def adaptar_modo(imagen: Image.Image, formato: str) -> Image.Image:
    """Ajusta el modo de color a lo que el formato de destino admite.

    Con formato ``PDF`` devuelve siempre RGB sin transparencia, que es lo que
    necesita quien componga páginas a mano.
    """
    tiene_alfa = imagen.mode in ('RGBA', 'LA', 'PA') or 'transparency' in imagen.info

    if formato in SIN_TRANSPARENCIA:
        if tiene_alfa:
            # Sin esto, las zonas transparentes se volverían negras.
            fondo = Image.new('RGB', imagen.size, FONDO)
            conversion = imagen if imagen.mode == 'RGBA' else imagen.convert('RGBA')
            fondo.paste(conversion, mask=conversion.getchannel('A'))
            return fondo
        return imagen.convert('RGB') if imagen.mode != 'RGB' else imagen

    if imagen.mode in ('P', 'CMYK', 'LA', 'PA'):
        return imagen.convert('RGBA' if tiene_alfa else 'RGB')
    return imagen
