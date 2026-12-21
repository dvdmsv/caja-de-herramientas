"""Referencias a imágenes autocontenidas en documentos Markdown."""

from base64 import b64encode
from hashlib import sha256
import re


def formato_ilustracion(datos: bytes) -> str | None:
    if datos.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'png'
    if datos.startswith(b'\xff\xd8\xff'):
        return 'jpeg'
    if datos.startswith((b'GIF87a', b'GIF89a')):
        return 'gif'
    if datos.startswith(b'RIFF') and datos[8:12] == b'WEBP':
        return 'webp'
    return None


def referencia_imagen(datos: bytes) -> str:
    return f'md-img-{sha256(datos).hexdigest()}'


def carga_imagen(datos: bytes, formato: str) -> str:
    return f'data:image/{formato};base64,{b64encode(datos).decode("ascii")}'


class ImagenesOffice:
    def __init__(self):
        self.recursos: dict[str, tuple[str, bytes]] = {}
        self.usadas: set[str] = set()

    def identificar_datos(self, datos: bytes, tipo: str) -> str | None:
        formato = formato_ilustracion(datos)
        if formato is None and tipo != 'image/svg+xml':
            return None
        etiqueta = referencia_imagen(datos)
        if etiqueta not in self.recursos:
            if formato is None:
                from api.svg_png import svg_a_png

                datos = svg_a_png(datos)
                formato = 'png'
                if datos is None:
                    return None
            self.recursos[etiqueta] = (formato, datos)
        return etiqueta

    def ilustracion(self, descripcion: str, etiqueta: str | None) -> str:
        from api.pdf_estructura import _escapar_en_linea

        alt = _escapar_en_linea(re.sub(r'\s+', ' ', descripcion).strip().replace('&', '&amp;'))
        if etiqueta not in self.recursos:
            return alt
        self.usadas.add(etiqueta)
        return f'![{alt or "Imagen"}][{etiqueta}]'

    def definiciones(self) -> str:
        return '\n'.join(f'[{etiqueta}]: {carga_imagen(datos, formato)}'
                         for etiqueta, (formato, datos) in self.recursos.items() if etiqueta in self.usadas)
