"""Conversión de EPUB y HTML a Markdown, con sus enlaces e ilustraciones.

Una página HTML se convierte como un libro de un solo capítulo. Android hace lo
mismo en `core/local/epub-a-markdown.ts`.
"""

import re
from copy import deepcopy
from base64 import b64decode
from binascii import Error as Base64Invalido
from dataclasses import dataclass, field
from urllib.parse import unquote
from xml.etree.ElementTree import ParseError, tostring
from zipfile import ZipFile

import tinyhtml5
import webencodings
from bs4 import BeautifulSoup, Comment, NavigableString, Tag
from defusedxml.ElementTree import fromstring
from defusedxml.common import DefusedXmlException
from markdownify import ATX, MarkdownConverter

from api.epub import tiene_drm
from api.estilos_listas import tipo_en_linea, tipos_de_lista
from api.imagenes_markdown import carga_imagen, formato_ilustracion, referencia_imagen
from api.pdf_estructura import bloque_codigo_markdown, enlace_markdown, _escapar_en_linea, _proteger_inicio
from api.svg_png import leer_svg, svg_a_png, svg_con_imagenes

_ESQUEMA = re.compile(r'^[a-z][a-z0-9+.-]*:', re.IGNORECASE)
_EXTERNO = re.compile(r'^(https?|mailto|tel|ftp):', re.IGNORECASE)
_IMAGEN_DATOS = re.compile(r'data:image/[a-z0-9.+-]+;base64,', re.IGNORECASE)
_PAGINA = 'pagina.html'
_CHARSET = re.compile(rb'<meta[^>]*?\bcharset\s*=\s*["\']?\s*([a-z0-9_:.-]+)', re.IGNORECASE)
_NOMBRE_XML = re.compile(r'(?:\{[^}]*\})?[A-Za-z_][\w.:-]*')
_INVALIDO = re.compile(r'[\x00-\x1f\x7f\\]')
_OMITIDAS = ['script', 'style', 'iframe', 'object', 'embed', 'template']
# Bloques que markdownify trata como texto corrido.
_BLOQUES = ['address', 'aside', 'center', 'details', 'dialog', 'fieldset', 'figure', 'footer', 'form', 'header', 'hgroup',
            'legend', 'main', 'nav', 'summary']
_CODIGO = ['pre', 'code', 'kbd', 'samp']
_NS_SVG = '{http://www.w3.org/2000/svg}'
_TIPOS_HTML = {'1': 'decimal', 'a': 'lower-alpha', 'A': 'upper-alpha', 'i': 'lower-roman', 'I': 'upper-roman'}
_ROMANOS = (
    ('', 'M', 'MM', 'MMM'),
    ('', 'C', 'CC', 'CCC', 'CD', 'D', 'DC', 'DCC', 'DCCC', 'CM'),
    ('', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'),
    ('', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'),
)


def _entero_html(valor):
    if valor is None or not re.fullmatch(r'\s*[+-]?[0-9]+\s*', valor):
        return None
    digitos = valor.strip().lstrip('+-').lstrip('0')
    if len(digitos) > 16:
        return None
    numero = int(digitos or '0') * (-1 if valor.lstrip().startswith('-') else 1)
    return numero if abs(numero) <= 9007199254740991 else None


def _tipo_ordinal(elemento, heredado: str | None, ordenada: bool, de_hoja=None) -> str | None:
    en_linea = tipo_en_linea(elemento)
    declarado = de_hoja if de_hoja and de_hoja[1] and not (en_linea and en_linea[1]) else en_linea or de_hoja
    if declarado:
        return declarado[0]
    return (_TIPOS_HTML.get(elemento.get('type')) if ordenada else None) or heredado


def _ordinal_epub(numero: int, tipo: str) -> str:
    if tipo.endswith('-alpha') and numero > 0:
        partes = []
        n = numero
        while n > 0:
            n, letra = divmod(n - 1, 26)
            partes.append(chr(65 + letra))
        letras = ''.join(reversed(partes))
        return letras.lower() if tipo == 'lower-alpha' else letras
    if tipo.endswith('-roman') and 1 <= numero <= 3999:
        letras = ''.join(orden[int(digito)] for orden, digito in zip(_ROMANOS, f'{numero:04}'))
        return letras.lower() if tipo == 'lower-roman' else letras
    if tipo == 'decimal-leading-zero' and abs(numero) < 10:
        return f'{numero:03}' if numero < 0 else f'{numero:02}'
    return str(numero)


def _lista_previa(lista: Tag) -> bool:
    for nodo in lista.previous_siblings:
        if isinstance(nodo, Comment) or isinstance(nodo, NavigableString) and not nodo.strip():
            continue
        return isinstance(nodo, Tag) and nodo.name in ('ol', 'ul')
    return False


def _texto_literal(elemento):
    texto = ''.join(str(nodo) if type(nodo) is NavigableString else '\n' if getattr(nodo, 'name', None) == 'br' else ''
                    for nodo in elemento.descendants)
    return texto.replace('\r\n', '\n').replace('\r', '\n')


def _decodificar(valor: str) -> str:
    try:
        return unquote(valor, errors='strict')
    except UnicodeError:
        return valor


def _ruta(href: str, origen: str, archivos) -> str | None:
    if _ESQUEMA.match(href) or href.startswith('//') or _INVALIDO.search(href):
        return None
    ruta = re.split(r'[?#]', href, maxsplit=1)[0]
    if not ruta:
        return origen if origen in archivos else None
    for candidato in (_decodificar(ruta), ruta):
        if _INVALIDO.search(candidato):
            continue
        base = '' if candidato.startswith('/') else origen.rpartition('/')[0]
        partes = []
        for elemento in f'{base}/{candidato}'.split('/'):
            if not elemento or elemento == '.':
                continue
            if elemento == '..':
                if not partes:
                    break
                partes.pop()
            else:
                partes.append(elemento)
        else:
            normal = '/'.join(partes)
            if normal in archivos:
                return normal
    return None


def _leer_cuerpo(paquete, ruta, leer_hoja=None):
    datos = paquete.read(ruta)
    sopa = BeautifulSoup(datos, 'html.parser', from_encoding='utf-8')
    cuerpo = sopa.body or sopa
    tipos = tipos_de_lista(sopa, ruta, leer_hoja) if leer_hoja and cuerpo.find(['ol', 'ul']) else {}
    for omitida in cuerpo.find_all(_OMITIDAS):
        omitida.decompose()
    for bloque in cuerpo.find_all(_BLOQUES):
        bloque.name = 'div'
    return sopa, cuerpo, datos, tipos


def _vectores_en_linea(cuerpo, datos):
    elementos = [n for n in cuerpo.find_all('svg') if not n.find_parent(['svg', *_CODIGO])]
    if not elementos:
        return []
    if isinstance(datos, bytes):
        try:
            documento = fromstring(datos)
        except (DefusedXmlException, ParseError):
            return []
    else:
        documento = datos
    raiz = documento.find('./{*}body')
    if raiz is None:
        raiz = documento
    pendientes = [raiz]
    vectores = []
    while pendientes:
        nodo = pendientes.pop()
        if not isinstance(nodo.tag, str):  # un comentario
            continue
        nombre = nodo.tag.rsplit('}', 1)[-1]
        if nombre == 'svg':
            if nodo.tag != _NS_SVG + 'svg':
                espacio = nodo.tag.removesuffix('svg')
                for hijo in nodo.iter():
                    prefijo, separador, local = hijo.tag.rpartition('}')
                    if prefijo + separador == espacio:
                        hijo.tag = _NS_SVG + local
            vectores.append(nodo)
        elif nombre not in (*_OMITIDAS, *_CODIGO):
            pendientes.extend(reversed(list(nodo)))
    return zip(elementos, vectores) if len(elementos) == len(vectores) else []


def _enfatizar(marca: str, texto: str) -> str:
    """Con los espacios fuera: «**negrita **» no es negrita en Markdown."""
    dentro = texto.strip()
    if not dentro:
        return texto
    inicio = texto.index(dentro)
    return f'{texto[:inicio]}{marca}{dentro}{marca}{texto[inicio + len(dentro):]}'


def _maqueta(tabla) -> bool:
    """Las tablas con que se componen los correos: sus celdas son bloques, no datos."""
    if tabla.get('role', '').strip().lower() in ('presentation', 'none') or tabla.find('table'):
        return True
    filas = [fila for fila in tabla.find_all('tr') if fila.find_parent('table') is tabla]
    return all(len(fila.find_all(['td', 'th'], recursive=False)) <= 1 for fila in filas)


def _anclas(elemento):
    return [clave for clave in (elemento.get('id'), elemento.get('name') if elemento.name == 'a' else None) if clave]


@dataclass
class _Capitulo:
    numero: int
    anclas: dict[str, int]
    solicitadas: set[int] = field(default_factory=set)

    def id(self, numero):
        return f'epub-dest-{self.numero}-{numero}'


def _datos_en_linea(base64: str) -> bytes:
    try:
        return b64decode(re.sub(r'\s+', '', _decodificar(base64)), validate=True)
    except (Base64Invalido, ValueError):
        return b''


class _Ilustraciones:
    def __init__(self, paquete: ZipFile, miembros: set[str], svg: set[str]):
        self.paquete = paquete
        self.miembros = miembros
        self.svg = svg
        self.referencias: dict[str, str | None] = {}
        self.definiciones: dict[str, str] = {}

    def referencia(self, src: str, origen: str) -> str | None:
        incrustada = _IMAGEN_DATOS.match(src)
        ruta = src if incrustada else _ruta(src, origen, self.miembros) if src else None
        if ruta is None:
            return None
        if ruta not in self.referencias:
            datos = _datos_en_linea(src[incrustada.end():]) if incrustada else self.paquete.read(ruta)
            formato = formato_ilustracion(datos)
            etiqueta = None
            if formato is not None:
                etiqueta = referencia_imagen(datos)
                if etiqueta not in self.definiciones:
                    self.definiciones[etiqueta] = f'[{etiqueta}]: {carga_imagen(datos, formato)}'
            elif ruta in self.svg or ruta.lower().endswith('.svg') or incrustada and 'svg' in incrustada[0].lower():
                vector = leer_svg(datos)
                if vector is not None:
                    etiqueta = self.referencia_svg(vector, ruta)
            self.referencias[ruta] = etiqueta
        return self.referencias[ruta]

    def referencia_svg(self, vector, origen):
        def resolver(src):
            ruta = _ruta(src, origen, self.miembros)
            if ruta is not None:
                datos = self.paquete.read(ruta)
                formato = formato_ilustracion(datos)
                if formato:
                    return carga_imagen(datos, formato)
            return None

        resuelto = svg_con_imagenes(vector, resolver)
        etiqueta = referencia_imagen(resuelto)
        if etiqueta not in self.definiciones:
            png = svg_a_png(resuelto)
            if png is None:
                return None
            self.definiciones[etiqueta] = f'[{etiqueta}]: {carga_imagen(png, "png")}'
        return etiqueta


class _ConversorEpub(MarkdownConverter):
    def __init__(self, ilustraciones: _Ilustraciones, ruta: str):
        # Un salto de renglón del código fuente es un espacio, no un salto del texto.
        super().__init__(heading_style=ATX, bullets='-', wrap=True, wrap_width=None)
        self.marcas = {}
        self.vectores = {}
        self.tipos_lista = {}
        self.ilustraciones = ilustraciones
        self.ruta = ruta

    def escape(self, text, parent_tags):
        return _escapar_en_linea(text) if text else ''

    def convert_p(self, elemento, texto, parent_tags):
        if '_inline' in parent_tags:
            return super().convert_p(elemento, texto, parent_tags)
        texto = _proteger_inicio(texto.strip(' \t\r\n'))
        return f'\n\n{texto}\n\n' if texto else ''

    def convert_hN(self, n, elemento, texto, parent_tags):
        return super().convert_hN(n, elemento, texto, parent_tags) if texto.strip() else ''

    def convert_blockquote(self, elemento, texto, parent_tags):
        return '\n' + super().convert_blockquote(elemento, texto, parent_tags) if texto.strip() else ''

    def process_text(self, elemento, parent_tags=None):
        texto = super().process_text(elemento, parent_tags)
        previo = elemento.previous_sibling
        return texto.lstrip(' ') if previo is not None and previo.name == 'br' and 'pre' not in (parent_tags or ()) else texto

    def convert_b(self, elemento, texto, parent_tags):
        return texto if '_noformat' in parent_tags else _enfatizar('**', texto)

    def convert_em(self, elemento, texto, parent_tags):
        return texto if '_noformat' in parent_tags else _enfatizar('*', texto)

    convert_strong, convert_i = convert_b, convert_em

    def convert_epub_anchor(self, elemento, texto, parent_tags):
        return self.marcas.get(id(elemento), '')

    def convert_a(self, elemento, texto, parent_tags):
        destino = elemento.get('href')
        return enlace_markdown(texto, destino) if destino and '_noformat' not in parent_tags else texto

    def convert_img(self, elemento, texto, parent_tags):
        return self._imagen(elemento, elemento.get('src', ''))

    def convert_image(self, elemento, texto, parent_tags):
        if elemento.find_parent('svg') is None:
            return texto
        return self._imagen(elemento, elemento.get('href') or elemento.get('xlink:href', ''))

    def _imagen(self, elemento, src):
        etiqueta = elemento.get('alt', elemento.get('aria-label'))
        alt = _escapar_en_linea(re.sub(r'\s+', ' ', etiqueta or '').strip())
        src = src.strip()
        referencia = self.ilustraciones.referencia(src, self.ruta)
        if referencia:
            return f'![{alt if etiqueta is not None else "Imagen"}][{referencia}]'
        return '!' + enlace_markdown(alt or 'Imagen', src) if re.match(r'^https?://', src, re.I) and not _INVALIDO.search(src) else alt

    def process_tag(self, nodo, parent_tags=None):
        if nodo.name == 'svg' and (referencia := self.vectores.get(id(nodo))):
            titulo = nodo.find('title', recursive=False)
            etiqueta = nodo.get('aria-label', titulo.get_text() if titulo is not None else 'Imagen')
            alt = _escapar_en_linea(re.sub(r'\s+', ' ', etiqueta).strip())
            return f'![{alt}][{referencia}]'
        if nodo.name == 'table' and not _maqueta(nodo):
            return self._tabla(nodo, parent_tags or set())
        if nodo.name == 'table':
            celdas = [celda for celda in nodo.find_all(['td', 'th', 'caption']) if celda.find_parent('table') is nodo]
            for celda in celdas:
                celda.name = 'div'
            bloques = [self.process_tag(celda, parent_tags).strip() for celda in celdas]
            return '\n\n' + '\n\n'.join(filter(None, bloques)) + '\n\n'
        if nodo.name in ('ul', 'ol'):
            return self._lista(nodo, parent_tags or set())
        if nodo.name == 'pre':
            codigo = nodo.find('code', recursive=False)
            clases = (codigo.get('class') if codigo is not None else None) or nodo.get('class', [])
            lenguaje = next((clase[9:] for clase in clases if re.fullmatch(r'language-[a-zA-Z0-9_+#.\-]+', clase)), '')
            literal = _texto_literal(nodo)
            if type(nodo.contents[0] if nodo.contents else None) is NavigableString:
                literal = literal.removeprefix('\n')
            return '\n\n' + bloque_codigo_markdown(literal, lenguaje) + '\n\n'
        return super().process_tag(nodo, parent_tags)

    def _tabla(self, tabla, parent_tags):
        filas = []
        for tr in tabla.find_all('tr'):
            fila = []
            for celda in tr.find_all(['td', 'th'], recursive=False):
                extra = min(int(celda['colspan']), 1000) - 1 if re.fullmatch('[1-9][0-9]*', celda.get('colspan', '')) else 0
                fila += [super().process_tag(celda, parent_tags), *[''] * extra]
            if fila:
                filas.append(fila)
        titulo = tabla.find('caption')
        partes = [self.process_tag(titulo, parent_tags).strip()] if titulo is not None else []
        if filas:
            ancho = max(map(len, filas))
            escritas = ['| ' + ' | '.join(fila + [''] * (ancho - len(fila))) + ' |' for fila in filas]
            partes.append('\n'.join([escritas[0], '| ' + ' | '.join(['---'] * ancho) + ' |', *escritas[1:]]))
        return '\n\n' + '\n\n'.join(filter(None, partes)) + '\n\n'

    def convert_td(self, elemento, texto, parent_tags):
        return re.sub(r'(?<!\\)\|', r'\\|', re.sub(r'\s*\n\s*', ' ', texto.strip()))

    convert_th = convert_td

    def convert_li(self, elemento, texto, parent_tags):
        return texto.strip()

    def _lista(self, nodo, parent_tags):
        items = nodo.find_all('li', recursive=False)
        ordenada = nodo.name == 'ol'
        estilo = _tipo_ordinal(nodo, 'decimal' if ordenada else None, ordenada, self.tipos_lista.get(id(nodo)))
        paso = -1 if nodo.has_attr('reversed') else 1
        numero = _entero_html(nodo.get('start'))
        if numero is None:
            numero = len(items) if paso < 0 else 1
        anterior = None
        delimitador = '.'
        partes = []
        for i, item in enumerate(items):
            valor = _entero_html(item.get('value'))
            if valor is not None:
                numero = valor
            tipo = _tipo_ordinal(item, estilo, ordenada, self.tipos_lista.get(id(item)))
            ordinal = _ordinal_epub(numero, tipo) if tipo is not None else None
            nativo = ordinal == str(numero) and 0 <= numero <= 999999999
            reinicio = anterior is not None and nativo and numero != anterior + 1
            cambia_lista = i > 0 and nativo != (anterior is not None)
            if reinicio:
                delimitador = ')' if delimitador == '.' else '.'
            if reinicio or cambia_lista:
                partes.append('')
            marca = f'{numero}{delimitador}' if nativo else '-'
            etiqueta = f'{ordinal}\\. ' if not nativo and ordinal is not None else ''
            anterior = numero if nativo else None
            numero += paso
            primera, *resto = (etiqueta + self.process_element(item, parent_tags=parent_tags | {nodo.name})).split('\n')
            sangria = ' ' * (len(marca) + 1)
            partes.extend([f'{marca} {primera}', *(sangria + linea if linea else '' for linea in resto)])
        if not partes:
            return ''
        # CommonMark puede unir dos listas consecutivas del mismo tipo.
        separador = '<!-- -->\n\n' if _lista_previa(nodo) else ''
        return '\n\n' + separador + '\n'.join(partes) + '\n\n'

    def convert_code(self, elemento, texto, parent_tags):
        literal = _texto_literal(elemento).replace('\n', ' ')
        if not literal.strip() or '_noformat' in parent_tags:
            return literal
        valla = '`' * (1 + max(map(len, re.findall(r'`+', literal)), default=0))
        espacio = ' ' if literal.startswith((' ', '`')) or literal.endswith((' ', '`')) else ''
        return f'{valla}{espacio}{literal}{espacio}{valla}'

    convert_kbd = convert_samp = convert_code

    def convert_s(self, elemento, texto, parent_tags):
        return _enfatizar('~~', texto)

    convert_del = convert_strike = convert_s


def _capitulos_markdown(paquete, spine, ilustraciones):
    def leer_hoja(enlace, origen):
        ruta = _ruta(enlace.strip(), origen, ilustraciones.miembros)
        return (ruta, paquete.read(ruta).decode('utf-8-sig', 'replace')) if ruta else None

    capitulos = {}
    vinculos = {}
    for ruta in dict.fromkeys(spine):
        _, cuerpo, *_ = _leer_cuerpo(paquete, ruta)
        anclas = {}
        for elemento in [cuerpo, *cuerpo.find_all(True)]:
            for clave in _anclas(elemento):
                anclas.setdefault(clave, len(anclas) + 1)
        capitulos[ruta] = _Capitulo(len(capitulos) + 1, anclas)
        vinculos[ruta] = {a['href'].strip() for a in cuerpo.find_all('a', href=True) if not _ESQUEMA.match(a['href'].strip())}

    internos = {}
    for origen, hrefs in vinculos.items():
        resueltos = {}
        for href in hrefs:
            ruta = _ruta(href, origen, capitulos)
            if ruta is None:
                continue
            capitulo = capitulos[ruta]
            fragmento = href.partition('#')[2]
            numero = capitulo.anclas.get(_decodificar(fragmento), capitulo.anclas.get(fragmento)) if fragmento else 0
            if numero is not None:
                capitulo.solicitadas.add(numero)
                resueltos[href] = '#' + capitulo.id(numero)
        internos[origen] = resueltos

    emitidas = set()
    for ruta in spine:
        sopa, cuerpo, datos, tipos = _leer_cuerpo(paquete, ruta, leer_hoja)
        capitulo = capitulos[ruta]
        conversor = _ConversorEpub(ilustraciones, ruta)
        conversor.tipos_lista = tipos
        for elemento, vector in _vectores_en_linea(cuerpo, getattr(paquete, 'arbol', datos)):
            referencia = ilustraciones.referencia_svg(vector, ruta)
            if referencia:
                conversor.vectores[id(elemento)] = referencia

        def emitir(numero):
            ancla = capitulo.id(numero)
            if numero not in capitulo.solicitadas or ancla in emitidas:
                return ''
            emitidas.add(ancla)
            return f'<a id="{ancla}"></a>'

        comienzo = emitir(0)
        for elemento in [cuerpo, *cuerpo.find_all(True)]:
            marcas = ''.join(emitir(capitulo.anclas[clave]) for clave in _anclas(elemento))
            if marcas:
                marcador = sopa.new_tag('epub-anchor')
                conversor.marcas[id(marcador)] = marcas
                svg = next((p for p in [elemento, *elemento.parents] if id(p) in conversor.vectores), None)
                codigo = elemento.find_parent(_CODIGO)
                if svg is not None:
                    svg.insert_before(marcador)
                elif codigo is not None:
                    codigo = codigo.find_parent('pre') or codigo
                    if codigo.name == 'pre':
                        conversor.marcas[id(marcador)] += '\n\n'
                    codigo.insert_before(marcador)
                elif elemento.name in ('thead', 'tbody', 'tfoot', 'tr'):
                    celda = elemento.find(['td', 'th'])
                    if celda is not None:
                        celda.insert(0, marcador)
                elif elemento.name in ('a', 'img', 'image', 'br', 'pre', 'code', 'kbd', 'samp', 'table', 'ol', 'ul', 'blockquote'):
                    if elemento.name in ('pre', 'ol', 'ul', 'blockquote'):
                        conversor.marcas[id(marcador)] += '\n\n'
                    elemento.insert_before(marcador)
                else:
                    elemento.insert(0, marcador)
            if elemento.name == 'a' and elemento.has_attr('href'):
                original = elemento['href'].strip()
                destino = original if _EXTERNO.match(original) and not _INVALIDO.search(original) else internos[ruta].get(original)
                if destino:
                    elemento['href'] = destino
                else:
                    del elemento['href']
        convertido = conversor.convert_soup(cuerpo).strip()
        if comienzo or convertido:
            yield '\n\n'.join(filter(None, (comienzo, convertido)))


def epub_a_markdown(ruta: str) -> str:
    with ZipFile(ruta) as paquete:
        if tiene_drm(paquete):
            raise ValueError('El libro está protegido con DRM. No se puede convertir.')
        archivos = set(paquete.namelist())
        container = fromstring(paquete.read('META-INF/container.xml'))
        rootfile = container.find('.//{*}rootfile')
        opf = _ruta(rootfile.get('full-path', ''), '', archivos) if rootfile is not None else None
        if not opf:
            raise ValueError('El EPUB no contiene su paquete.')
        libro = fromstring(paquete.read(opf))
        items = libro.findall('./{*}manifest/{*}item')
        manifest = {item.get('id'): item.get('href', '') for item in items}
        svg = {ruta for item in items if item.get('media-type') == 'image/svg+xml'
               and (ruta := _ruta(item.get('href', ''), opf, archivos)) is not None}
        spine = []
        for ref in libro.findall('./{*}spine/{*}itemref'):
            href = manifest.get(ref.get('idref'))
            resuelta = _ruta(href, opf, archivos) if href else None
            if not resuelta:
                raise ValueError('Falta un capítulo del EPUB.')
            spine.append(resuelta)
        if not spine:
            raise ValueError('No se han encontrado capítulos en el índice del EPUB.')
        metadatos = []
        for etiqueta, propiedad in [('Title', 'title'), ('Authors', 'creator'), ('Language', 'language'),
                                    ('Publisher', 'publisher'), ('Date', 'date'), ('Description', 'description'),
                                    ('Identifier', 'identifier')]:
            valores = [''.join(nodo.itertext()).strip() for nodo in libro.findall(f'./{{*}}metadata/{{*}}{propiedad}')]
            valores = list(filter(None, valores))
            if valores:
                valor = ', '.join(valores) if propiedad == 'creator' else valores[0]
                metadatos.append(f'**{etiqueta}:** {_escapar_en_linea(valor)}')
        ilustraciones = _Ilustraciones(paquete, archivos, svg)
        capitulos = list(_capitulos_markdown(paquete, spine, ilustraciones))
        definiciones = '\n'.join(ilustraciones.definiciones.values())
        return '\n\n'.join(filter(None, ('\n'.join(metadatos), *capitulos, definiciones)))


class _PaginaSuelta:
    """Un HTML visto como el paquete de un libro con un solo capítulo."""

    def __init__(self, html: str):
        # El mismo análisis de HTML5 que en Android: cierra los `<li>` y `<p>`
        # que la página deja abiertos.
        self.arbol = tinyhtml5.parse(html, namespace_html_elements=False)
        for nodo in self.arbol.iter():
            if isinstance(nodo.tag, str):
                for clave in [clave for clave in nodo.attrib if not _NOMBRE_XML.fullmatch(clave)]:
                    del nodo.attrib[clave]
        copia = deepcopy(self.arbol)
        for nodo in copia.iter():
            if isinstance(nodo.tag, str):
                nodo.tag = nodo.tag.rsplit('}', 1)[-1]
                for clave in list(nodo.attrib):
                    if clave.startswith('{'):
                        nodo.set(clave.replace('{http://www.w3.org/1999/xlink}', 'xlink:').rsplit('}', 1)[-1], nodo.attrib.pop(clave))
        self.datos = tostring(copia, encoding='utf-8', method='html')

    def read(self, ruta: str) -> bytes:
        return self.datos


def decodificar_html(crudo: bytes, por_defecto: str = 'cp1252') -> str:
    """UTF-8 si lo es; si no, lo que declare la página en su comienzo, y `por_defecto` a falta de eso."""
    for marca, codificacion in ((b'\xff\xfe', 'utf-16-le'), (b'\xfe\xff', 'utf-16-be')):
        if crudo.startswith(marca):
            return crudo[2:].decode(codificacion, 'replace')
    try:
        return crudo.decode('utf-8-sig')
    except UnicodeDecodeError:
        pass
    for declarada in _CHARSET.findall(crudo[:1024]):
        codificacion = webencodings.lookup(declarada.decode('ascii'))
        if codificacion and codificacion.name != 'x-user-defined':
            return codificacion.codec_info.decode(crudo, 'replace')[0]
    return crudo.decode(por_defecto, 'replace')


def html_a_markdown(html: str | bytes) -> str:
    pagina = _PaginaSuelta(decodificar_html(html) if isinstance(html, bytes) else html)
    ilustraciones = _Ilustraciones(pagina, {_PAGINA}, set())
    capitulos = list(_capitulos_markdown(pagina, [_PAGINA], ilustraciones))
    return '\n\n'.join(filter(None, (*capitulos, '\n'.join(ilustraciones.definiciones.values()))))
