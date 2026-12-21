"""Convierte Word conservando numeración, marcadores e imágenes del documento."""

import re
from contextlib import closing
from urllib.parse import unquote

import mammoth
from bs4 import BeautifulSoup, NavigableString
from markitdown import DocumentConverterResult
from markitdown.converters import HtmlConverter
from markitdown.converters._markdownify import _CustomMarkdownify
from markitdown.converter_utils.docx.pre_process import pre_process_docx

from api.geometria_imagen_office import marcar_imagenes_word, transformar_ilustracion_office
from api.imagenes_markdown import ImagenesOffice
from api.pdf_estructura import enlace_markdown
from api.listas_word import preparar_listas_docx, renderizar_lista

_ESQUEMA = re.compile(r'^([a-z][a-z0-9+.-]*):', re.I)
_CONTROL = re.compile(r'[\x00-\x1f\x7f]')
_ESQUEMAS = {'http', 'https', 'mailto', 'tel', 'ftp', 'file'}


class _ImagenesWord(ImagenesOffice):
    def __init__(self):
        super().__init__()
        self.marcas = {}
        self.variantes = {}

    def preparar(self, origen, entrada):
        return marcar_imagenes_word(origen, entrada, self.marcas)

    def identificar(self, imagen):
        descripcion, geometria = self.marcas.get(imagen.alt_text, (None, None))
        atributos = {'alt': descripcion} if descripcion is not None else {}
        try:
            with imagen.open() as archivo:
                datos = archivo.read()
        except (KeyError, OSError, ValueError):
            return atributos
        etiqueta = self.identificar_datos(datos, imagen.content_type)
        if etiqueta and geometria:
            clave = etiqueta, geometria
            if clave not in self.variantes:
                png = transformar_ilustracion_office(self.recursos[etiqueta][1], geometria)
                variante = self.identificar_datos(png, 'image/png') if png else None
                self.variantes[clave] = variante or etiqueta
            etiqueta = self.variantes[clave]
        if etiqueta:
            atributos['src'] = etiqueta
        return atributos


class _MarkdownWord(_CustomMarkdownify):
    def __init__(self, marcadores, listas, imagenes, **opciones):
        super().__init__(**opciones)
        self.marcadores = marcadores
        self.emitidos = set()
        self.listas = listas
        self.imagenes = imagenes

    def process_tag(self, nodo, parent_tags=None):
        if nodo.name == 'docx-lista':
            items = [(self.listas[id(parrafo)], self.process_element(parrafo, parent_tags=parent_tags))
                     for parrafo in nodo.find_all('p', recursive=False)]
            return '\n\n' + renderizar_lista(items) + '\n\n'
        return super().process_tag(nodo, parent_tags)

    def convert_a(self, elemento, texto, parent_tags=None, **opciones):
        if elemento.find_parent('pre') is not None:
            return texto
        destino = elemento.get('href', '').strip()
        if not destino:
            ancla = self.marcadores.get(elemento.get('id'))
            if ancla is None or ancla in self.emitidos:
                return texto
            self.emitidos.add(ancla)
            return f'<a id="{ancla}"></a>' + texto
        if destino.startswith('#'):
            nombre = destino[1:]
            ancla = self.marcadores.get(nombre) or self.marcadores.get(unquote(nombre))
            return enlace_markdown(texto, '#' + ancla) if ancla else texto
        esquema = _ESQUEMA.match(destino)
        if _CONTROL.search(destino) or esquema and esquema[1].lower() not in _ESQUEMAS:
            return texto
        return enlace_markdown(texto, destino)

    def convert_img(self, elemento, texto, parent_tags=None, **opciones):
        return self.imagenes.ilustracion(elemento.get('alt', ''), elemento.get('src'))

    def convert_td(self, elemento, texto, parent_tags):
        return super().convert_td(elemento, re.sub(r'(?<!\\)\|', r'\\|', texto), parent_tags)

    def convert_th(self, elemento, texto, parent_tags):
        return super().convert_th(elemento, re.sub(r'(?<!\\)\|', r'\\|', texto), parent_tags)


def _agrupar_listas(sopa, marcas):
    listas = {}
    padres = {}
    for ancla in sopa.find_all('a', id=True):
        marca = marcas.get(ancla['id'])
        if marca is None:
            continue
        bloque = ancla.find_parent(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
        if bloque is not None and bloque.name == 'p':
            listas[id(bloque)] = marca
            padres[id(bloque.parent)] = bloque.parent
        elif bloque is not None and marca.etiqueta:
            ancla.insert_before(NavigableString(marca.etiqueta + ' '))
        ancla.decompose()
    for padre in padres.values():
        grupo = None
        for nodo in list(padre.children):
            if id(nodo) in listas:
                if grupo is None:
                    grupo = sopa.new_tag('docx-lista')
                    nodo.insert_before(grupo)
                grupo.append(nodo)
            elif not isinstance(nodo, NavigableString) or nodo.strip():
                grupo = None
    return listas


class _HtmlWord(HtmlConverter):
    def __init__(self, marcas, imagenes):
        super().__init__()
        self.marcas = marcas
        self.imagenes = imagenes

    def convert_string(self, html_content, **opciones):
        sopa = BeautifulSoup(html_content, 'html.parser')
        for elemento in sopa(['script', 'style']):
            elemento.decompose()
        listas = _agrupar_listas(sopa, self.marcas) if self.marcas else {}
        nombres = dict.fromkeys(a['id'] for a in sopa.find_all('a', id=True) if not a.has_attr('href'))
        usados = set()
        for ancla in sopa.find_all('a', href=True):
            href = ancla['href'].strip()
            if href.startswith('#'):
                nombre = href[1:]
                usados.add(nombre if nombre in nombres else unquote(nombre))
        marcadores = {nombre: f'docx-dest-1-{i}' for i, nombre in enumerate(nombres, 1) if nombre in usados}
        try:
            texto = _MarkdownWord(marcadores, listas, self.imagenes, **opciones).convert_soup(sopa.body or sopa)
        except RecursionError:
            return super().convert_string(html_content, **opciones)
        return DocumentConverterResult(markdown=texto.strip())


def docx_a_markdown(ruta: str) -> str:
    # Conserva el preprocesado DOCX de MarkItDown, incluido el de las ecuaciones.
    imagenes = _ImagenesWord()
    with open(ruta, 'rb') as archivo:
        preparado, marcas = preparar_listas_docx(archivo, imagenes.preparar)
        try:
            with closing(pre_process_docx(preparado)) as docx:
                estilo = mammoth.read_embedded_style_map(docx)
                docx.seek(0)
                html = mammoth.convert_to_html(
                    docx, include_embedded_style_map=False, external_file_access=False,
                    style_map='\n'.join(parte for parte in (estilo, 'u => u') if parte),
                    convert_image=mammoth.images.img_element(imagenes.identificar),
                ).value
                texto = _HtmlWord(marcas, imagenes).convert_string(html).markdown
                return '\n\n'.join(filter(None, (texto, imagenes.definiciones())))
        finally:
            if preparado is not archivo:
                preparado.close()
