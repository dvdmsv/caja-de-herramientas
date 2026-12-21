"""Aplica la cascada de impresión del HTML al SVG que WeasyPrint dibuja por separado."""
import cssselect2
import tinycss2
from weasyprint.css import media_queries
from weasyprint.urls import URLFetchingError, fetch

NS_SVG = 'http://www.w3.org/2000/svg'
HEREDADAS = frozenset((
    'color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
    'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
    'stroke-dashoffset', 'clip-rule', 'visibility', 'font-family', 'font-size',
    'font-style', 'font-weight', 'text-anchor', 'dominant-baseline', 'letter-spacing',
    'marker-start', 'marker-mid', 'marker-end',
))
PINTURA = HEREDADAS | frozenset((
    'display', 'opacity', 'clip-path', 'mask', 'filter', 'stop-color', 'stop-opacity',
    'paint-order', 'transform', 'transform-origin', 'vector-effect',
))


def imprime_css(tokens):
    return media_queries.evaluate_media_query(media_queries.parse_media_query(tokens) or (), 'print')


def _declaraciones(contenido):
    return [(parte.lower_name, tinycss2.serialize(parte.value).strip(), parte.important)
            for parte in tinycss2.parse_blocks_contents(contenido)
            if parte.type == 'declaration' and parte.lower_name in PINTURA]


def leer_css_data(documento, enlace):
    if not enlace.lower().startswith('data:text/css'):
        return []
    try:
        with fetch(documento.url_fetcher, enlace) as respuesta:
            if respuesta.content_type == 'text/css':
                reglas, _ = tinycss2.parse_stylesheet_bytes(
                    respuesta.read(), protocol_encoding=respuesta.charset,
                    skip_comments=True, skip_whitespace=True)
                return reglas
    except URLFetchingError:
        pass
    return []


def _reglas(documento, reglas, importadas):
    admite_importaciones = True
    for regla in reglas:
        if regla.type == 'qualified-rule':
            admite_importaciones = False
            yield regla
        elif regla.type == 'at-rule':
            nombre = regla.lower_at_keyword
            if nombre == 'charset':
                continue
            if nombre == 'import' and admite_importaciones and regla.content is None:
                tokens = [t for t in regla.prelude if t.type not in ('whitespace', 'comment')]
                if not tokens:
                    continue
                origen = tokens[0]
                if origen.type == 'function' and origen.lower_name == 'url':
                    origen = next((t for t in origen.arguments if t.type not in ('whitespace', 'comment')), origen)
                if origen.type not in ('url', 'string') or origen.value in importadas:
                    continue
                # El preámbulo original conserva las separaciones entre los tipos de medio.
                medios = regla.prelude[regla.prelude.index(tokens[0]) + 1:]
                if imprime_css(medios):
                    yield from _reglas(documento, leer_css_data(documento, origen.value), importadas | {origen.value})
            else:
                admite_importaciones = False
                if nombre == 'media' and regla.content and imprime_css(regla.prelude):
                    yield from _reglas(documento, tinycss2.parse_rule_list(
                        regla.content, skip_comments=True, skip_whitespace=True), importadas)


def _selector(documento):
    reglas_svg = cssselect2.Matcher()
    for nodo in documento.wrapper_element.query_all('style', 'link'):
        if not imprime_css(tinycss2.parse_component_value_list(nodo.etree_element.get('media', ''))):
            continue
        elemento = nodo.etree_element
        if nodo.local_name == 'style' and elemento.get('type', 'text/css').split(';', 1)[0].strip() == 'text/css':
            reglas = tinycss2.parse_stylesheet(elemento.text or '', skip_comments=True, skip_whitespace=True)
        elif nodo.local_name == 'link' and 'stylesheet' in elemento.get('rel', '').lower().split():
            if 'alternate' in elemento.get('rel', '').lower().split() or 'disabled' in elemento.attrib:
                continue
            reglas = leer_css_data(documento, elemento.get('href', ''))
        else:
            continue
        for regla in _reglas(documento, reglas, set()):
            declaraciones = _declaraciones(regla.content)
            if not declaraciones:
                continue
            try:
                selectores = cssselect2.compile_selector_list(regla.prelude)
            except cssselect2.SelectorError:
                continue
            for selector in selectores:
                if selector.pseudo_element is None:
                    reglas_svg.add_selector(selector, declaraciones)
    return reglas_svg


def _declaradas(nodo, selector):
    valores = {}
    for _especificidad, _orden, _pseudo, declaraciones in selector.match(nodo):
        for propiedad, valor, importante in declaraciones:
            if importante or not valores.get(propiedad, ('', False))[1]:
                valores[propiedad] = (valor, importante)
    return valores


def _en_linea(elemento):
    valores = {}
    for propiedad, valor, importante in _declaraciones(elemento.get('style', '')):
        if importante or not valores.get(propiedad, ('', False))[1]:
            valores[propiedad] = (valor, importante)
    return valores


def _herencia_html(nodo, selector, declaradas):
    faltan = HEREDADAS - declaradas.keys() - nodo.etree_element.attrib.keys()
    valores = {}
    for padre in reversed(nodo.ancestors):
        if not faltan:
            break
        candidatas = _declaradas(padre, selector)
        for propiedad, (valor, importante) in _en_linea(padre.etree_element).items():
            if importante or not candidatas.get(propiedad, ('', False))[1]:
                candidatas[propiedad] = (valor, importante)
        for propiedad in faltan & candidatas.keys():
            valor, _ = candidatas[propiedad]
            if valor not in ('inherit', 'unset', 'revert', 'revert-layer'):
                valores[propiedad] = (valor, False)
        faltan -= valores.keys()
    return valores


def aplicar_estilos_svg(documento):
    dibujables = [n for n in documento.wrapper_element.iter_subtree() if n.namespace_url == NS_SVG]
    if not dibujables:
        return
    selector = _selector(documento)
    cambios = []
    for nodo in dibujables:
        elemento = nodo.etree_element
        candidatas = _declaradas(nodo, selector)
        originales = _en_linea(elemento)
        if nodo.local_name == 'svg' and nodo.parent and nodo.parent.namespace_url != NS_SVG:
            candidatas.update(_herencia_html(nodo, selector, candidatas | originales))
        estilo = [f'{propiedad}:{valor}{" !important" if importante else ""}'
                  for propiedad, (valor, importante) in candidatas.items()
                  if propiedad not in originales or importante and not originales[propiedad][1]]
        if estilo:
            actual = elemento.get('style', '').rstrip()
            cambios.append((elemento, (actual + ';' if actual and not actual.endswith(';') else actual) + ';'.join(estilo)))
    # Los selectores con [style] deben evaluarse sobre el documento original.
    for elemento, estilo in cambios:
        elemento.set('style', estilo)
