"""Rasteriza los SVG estáticos del libro sin resolver recursos externos."""

import math
import re
from base64 import b64encode
from xml.etree.ElementTree import Element, ParseError, tostring

import fitz
from defusedxml.ElementTree import fromstring
from defusedxml.common import DefusedXmlException

from api.limites import MEGAPIXELES_MAXIMOS

_NS = '{http://www.w3.org/2000/svg}'
_XLINK = '{http://www.w3.org/1999/xlink}href'
_OMITIDAS = {'script', 'foreignObject', 'iframe', 'object', 'embed', 'animate', 'animateMotion', 'animateTransform', 'set', 'discard'}
_FRAGMENTO = re.compile(r'#[\w.:-]+', re.ASCII)
_RASTER = re.compile(r'data:image/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+=*', re.IGNORECASE)
_ESCALA = {'px': 1, 'pt': 96 / 72, 'pc': 16, 'mm': 96 / 25.4, 'cm': 96 / 2.54, 'in': 96}
_DOCTYPE_SIMPLE = re.compile(rb'<!DOCTYPE\s[^\[\]<>]*>', re.IGNORECASE)


def leer_svg(datos: bytes) -> Element | None:
    # Illustrator e Inkscape escriben el DOCTYPE del estándar. Sin declaraciones propias no aporta nada.
    datos = _DOCTYPE_SIMPLE.sub(b'', datos, count=1)
    try:
        raiz = fromstring(datos, forbid_dtd=True)
    except (DefusedXmlException, ParseError):
        return None
    return raiz if raiz.tag == _NS + 'svg' else None


def svg_con_imagenes(svg: Element, obtener_imagen) -> bytes:
    for nodo in svg.iter(_NS + 'image'):
        atributo = 'href' if 'href' in nodo.attrib else _XLINK
        origen = nodo.get(atributo, '').strip()
        carga = obtener_imagen(origen) if origen else None
        if carga:
            nodo.set(atributo, carga)
            nodo.attrib.pop(_XLINK if atributo == 'href' else 'href', None)
    return tostring(svg, encoding='utf-8')


def _css_local(valor: str) -> bool:
    if '\\' in valor or '@' in valor:
        return False
    return all(_FRAGMENTO.fullmatch(re.sub(r'^([\'\"])(.*)\1$', r'\2', enlace.strip()))
               for enlace in re.findall(r'\burl\s*\(([^)]*)\)', valor, re.IGNORECASE))


def _enlace_local(nodo: Element, enlace: str) -> bool:
    return bool(_FRAGMENTO.fullmatch(enlace) or nodo.tag == _NS + 'image' and _RASTER.fullmatch(enlace))


def _dimension(valor: str) -> float | None:
    medida = re.fullmatch(r'\s*([0-9]*\.?[0-9]+)(px|pt|pc|mm|cm|in)?\s*', valor, re.IGNORECASE)
    if not medida:
        return None
    numero = float(medida[1]) * _ESCALA[(medida[2] or 'px').lower()]
    return numero if math.isfinite(numero) and numero > 0 else None


def _dimensiones(svg) -> tuple[int, int]:
    ancho = _dimension(svg.get('width', ''))
    alto = _dimension(svg.get('height', ''))
    try:
        caja = [float(numero) for numero in re.split(r'[\s,]+', svg.get('viewBox', '').strip())]
    except ValueError:
        caja = []
    if len(caja) == 4 and all(map(math.isfinite, caja)) and caja[2] > 0 and caja[3] > 0:
        if ancho is None:
            ancho = caja[2] if alto is None else alto * caja[2] / caja[3]
        if alto is None:
            alto = ancho * caja[3] / caja[2]
    return max(1, math.floor((ancho or 300) + .5)), max(1, math.floor((alto or 150) + .5))


def svg_a_png(datos: bytes) -> bytes | None:
    try:
        svg = leer_svg(datos)
        if svg is None:
            return None
        ancho, alto = _dimensiones(svg)
        if ancho * alto > MEGAPIXELES_MAXIMOS * 1_000_000:
            return None
        svg.set('width', str(ancho))
        svg.set('height', str(alto))
        pendientes = [svg]
        while pendientes:
            nodo = pendientes.pop()
            for hijo in list(nodo):
                nombre = hijo.tag.removeprefix(_NS)
                href = hijo.get('href', hijo.get(_XLINK, '')).strip()
                if (not hijo.tag.startswith(_NS) or nombre in _OMITIDAS
                        or nombre == 'style' and not _css_local(''.join(hijo.itertext()))
                        or nombre == 'image' and not _enlace_local(hijo, href)):
                    nodo.remove(hijo)
                else:
                    pendientes.append(hijo)
            for clave, valor in list(nodo.attrib.items()):
                atributo = clave.rsplit('}', 1)[-1]
                enlace = valor.strip()
                if atributo == 'href' and _enlace_local(nodo, enlace):
                    continue
                if atributo.lower().startswith('on') or atributo in {'base', 'href', 'src'} or not _css_local(valor):
                    del nodo.attrib[clave]

        # WeasyPrint interpreta también degradados y estilos SVG. MuPDF rasteriza su PDF en memoria.
        from weasyprint import HTML, URLFetcher

        fuente = b64encode(tostring(svg, encoding='utf-8')).decode('ascii')
        html = (f'<style>@page{{size:{ancho}px {alto}px;margin:0}}body{{margin:0}}'
                f'img{{display:block;width:{ancho}px;height:{alto}px}}</style>'
                f'<img src="data:image/svg+xml;base64,{fuente}">')
        pdf = HTML(string=html, url_fetcher=URLFetcher(allowed_protocols={'data'})).write_pdf(zoom=4 / 3)
        with fitz.open(filetype='pdf', stream=pdf) as documento:
            return documento[0].get_pixmap(alpha=True).tobytes('png')
    except (DefusedXmlException, ParseError, RuntimeError, ValueError, OverflowError):
        return None
