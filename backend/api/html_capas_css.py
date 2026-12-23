"""Orden de las capas !important para la maquetación de HTML en WeasyPrint."""
from uuid import uuid4
from xml.etree.ElementTree import SubElement

import tinycss2
from weasyprint.css import find_style_attributes

from api.svg_estilos_html import imprime_css, leer_css_data


def _tokens(tokens):
    return [token for token in tokens if token.type not in ('whitespace', 'comment')]


def _ruta(tokens):
    nombre = _tokens(tokens)
    if not nombre or len(nombre) % 2 == 0:
        return None
    if not all(token.type == 'ident' if i % 2 == 0 else token.type == 'literal' and token.value == '.'
               for i, token in enumerate(nombre)):
        return None
    return tuple(token.value for token in nombre[::2])


def _nombres_capas(tokens):
    inicio = 0
    for i, token in enumerate(tokens):
        if token.type == 'literal' and token.value == ',':
            yield _ruta(tokens[inicio:i])
            inicio = i + 1
    yield _ruta(tokens[inicio:])


def _importar(documento, regla, importadas):
    tokens = _tokens(regla.prelude)
    if not tokens:
        return
    origen, *resto = tokens
    if origen.type == 'function' and origen.lower_name == 'url':
        argumentos = _tokens(origen.arguments)
        if len(argumentos) != 1:
            return
        origen = argumentos[0]
    if origen.type not in ('string', 'url') or origen.value in importadas:
        return
    capa = None
    if resto and resto[0].type == 'ident' and resto[0].lower_value == 'layer':
        capa = ''
        resto = resto[1:]
    elif resto and resto[0].type == 'function' and resto[0].lower_name == 'layer':
        capa = tinycss2.serialize(resto[0].arguments)
        resto = resto[1:]
    if not imprime_css(resto):
        return
    reglas = leer_css_data(documento, origen.value)
    reglas = list(_expandir(documento, reglas, importadas | {origen.value}))
    if capa is not None:
        # La importación reserva su capa aunque la hoja esté vacía.
        reglas = tinycss2.parse_rule_list(f'@layer {capa} {{{tinycss2.serialize(reglas)}}}')
    return reglas


def _expandir(documento, reglas, importadas=frozenset()):
    admite_importaciones = True
    for regla in reglas:
        if regla.type == 'at-rule' and regla.lower_at_keyword == 'charset':
            continue
        if regla.type == 'at-rule' and regla.lower_at_keyword == 'import':
            if admite_importaciones and regla.content is None:
                yield from _importar(documento, regla, importadas) or ()
            continue
        if not (regla.type == 'at-rule' and regla.lower_at_keyword == 'layer' and regla.content is None):
            admite_importaciones = False
        yield regla


def _hojas(documento):
    for nodo in documento.wrapper_element.query_all('style', 'link'):
        elemento = nodo.etree_element
        if elemento.tag not in ('style', 'link') or 'disabled' in elemento.attrib:
            continue
        if not imprime_css(tinycss2.parse_component_value_list(elemento.get('media', ''))):
            continue
        if elemento.get('type', 'text/css').split(';', 1)[0].strip().lower() != 'text/css':
            continue
        if elemento.tag == 'style':
            reglas = tinycss2.parse_stylesheet(elemento.text or '', skip_comments=True, skip_whitespace=True)
        else:
            relacion = elemento.get('rel', '').lower().split()
            if 'stylesheet' not in relacion or 'alternate' in relacion:
                continue
            reglas = leer_css_data(documento, elemento.get('href', ''))
        if reglas:
            yield elemento, list(_expandir(documento, reglas))


class _OrdenCapas:
    def __init__(self):
        self.niveles = {(): {}}
        self.reubicadas = {}
        self.numero_anonimo = 0

    def registrar(self, padre, nombre):
        for parte in nombre:
            hija = (*padre, parte)
            self.niveles[padre].setdefault(parte, hija)
            self.niveles.setdefault(hija, {})
            padre = hija
        return padre

    def repartir(self, reglas, nivel=()):
        for regla in reglas:
            if regla.type == 'qualified-rule':
                partes = tinycss2.parse_blocks_contents(regla.content)
                importantes = [parte for parte in partes if parte.type == 'declaration' and parte.important]
                if importantes:
                    selector = tinycss2.serialize(regla.prelude)
                    self.reubicadas.setdefault(nivel, []).append(f'{selector}{{{tinycss2.serialize(importantes)}}}')
                    normales = [parte for parte in partes if parte not in importantes]
                    regla.content = tinycss2.parse_component_value_list(tinycss2.serialize(
                        [parte for parte in normales if parte.type != 'error']))
            elif regla.type == 'at-rule' and regla.lower_at_keyword == 'layer':
                if regla.content is None:
                    for ruta in _nombres_capas(regla.prelude):
                        if ruta:
                            self.registrar(nivel, ruta)
                else:
                    ruta = _ruta(regla.prelude)
                    if not ruta and _tokens(regla.prelude):
                        continue
                    if not ruta:
                        self.numero_anonimo += 1
                        ruta = (self.numero_anonimo,)
                    hija = self.registrar(nivel, ruta)
                    regla.content = self._repartir_contenido(regla, hija)
            elif regla.type == 'at-rule' and regla.lower_at_keyword == 'media' and regla.content:
                if imprime_css(regla.prelude):
                    regla.content = self._repartir_contenido(regla, nivel)

    def _repartir_contenido(self, regla, nivel):
        hijas = tinycss2.parse_rule_list(regla.content, skip_comments=True, skip_whitespace=True)
        self.repartir(hijas, nivel)
        return tinycss2.parse_component_value_list(tinycss2.serialize([hija for hija in hijas if hija.type != 'error']))

    def orden_normal(self, padre=()):
        for hija in self.niveles[padre].values():
            yield from self.orden_normal(hija)
        yield padre


def _insertar_pistas(documento, cabeza, marca):
    elementos = {}
    for especificidad, elemento, declaraciones, _base in find_style_attributes(
            documento.etree_element, presentational_hints=True, base_url=documento.base_url):
        if especificidad != (0, 0, 0) or elemento.tag.startswith('{'):
            continue
        pistas = [d for d in declaraciones if d.type == 'declaration' and not d.name.startswith('-weasy-')]
        if pistas:
            elementos.setdefault(elemento, []).extend(pistas)
    if elementos:
        grupos = {}
        for elemento, pistas in elementos.items():
            css = tinycss2.serialize(pistas)
            numero = grupos.setdefault(css, len(grupos))
            elemento.set(marca, str(numero))
        reglas = ''.join(f'[{marca}="{numero}"]{{{css}}}' for css, numero in grupos.items())
        hoja = SubElement(cabeza, 'style')
        hoja.text = f'@layer {marca}{{{reglas}}}'
        cabeza.remove(hoja)
        cabeza.insert(0, hoja)


def normalizar_capas_de_impresion(documento):
    """Conserva las pistas HTML y el orden invertido de !important en las capas."""
    hojas = list(_hojas(documento))
    orden = _OrdenCapas()
    for _, reglas in hojas:
        orden.repartir(reglas)
    cabeza = documento.etree_element.find('head')
    if len(orden.niveles) == 1 or cabeza is None:
        return False
    marca = f'caja-pistas-{uuid4().hex}'
    _insertar_pistas(documento, cabeza, marca)
    if not any(nivel for nivel in orden.reubicadas):
        return True
    for elemento, reglas in hojas:
        if elemento.tag == 'link':
            elemento.tag = 'style'
            elemento.attrib.pop('href', None)
            elemento.attrib.pop('rel', None)
        elemento.text = tinycss2.serialize([regla for regla in reglas if regla.type != 'error'])
    prefijo = f'{marca}-importante'
    css = []
    for posicion, nivel in enumerate(reversed(list(orden.orden_normal()))):
        if nivel in orden.reubicadas:
            reglas = ''.join(orden.reubicadas[nivel])
            css.append(f'@layer {prefijo}-{posicion}{{{reglas}}}')
    SubElement(cabeza, 'style').text = '\n'.join(css)
    return True
