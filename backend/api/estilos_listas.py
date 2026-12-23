"""Numeración de listas que un EPUB declara en sus hojas de estilo.

Sólo lee `list-style-type`, en propio o dentro de `list-style`, y con selectores
de etiqueta, clase, identificador y atributo. Android aplica la misma cascada en
`core/local/estilos-listas.ts`, donde no hay DOM ni motor de CSS: lo que aquí se
admita de más daría un resultado distinto en el teléfono.
"""
from __future__ import annotations

import re
from collections.abc import Callable, Iterator

import tinycss2
from bs4 import Tag

TIPOS_CSS = {nombre: nombre for nombre in (
    'decimal', 'decimal-leading-zero', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman')}
TIPOS_CSS.update({'lower-latin': 'lower-alpha', 'upper-latin': 'upper-alpha'})

_NOMBRE = r'-?[A-Za-z_\u0080-\uffff][\w\u0080-\uffff-]*'
_ATRIBUTO = r'\[\s*' + _NOMBRE + r'\s*(?:[~|^$*]?=\s*(?:"[^"\\]*"|\'[^\'\\]*\'|[\w-]+)\s*)?\]'
_SIMPLE = re.compile(rf'(?P<etiqueta>\*|{_NOMBRE})|(?P<id>#{_NOMBRE})|(?P<clase>\.{_NOMBRE}|{_ATRIBUTO})')
_SELECTOR = re.compile(rf'(?:(?:\*|{_NOMBRE})?(?:[#.]{_NOMBRE}|{_ATRIBUTO})*(?:\s*[>+~]\s*|\s+|$))+')
_MEDIO = re.compile(r'^(?:only\s+)?(?:all|screen)$', re.IGNORECASE)

Declaracion = tuple[str, bool]
Leer = Callable[[str, str], tuple[str, str] | None]


def _tipo(declaraciones) -> Declaracion | None:
    elegida = None
    for parte in declaraciones:
        if parte.type != 'declaration' or parte.lower_name not in ('list-style-type', 'list-style'):
            continue
        tipo = next((TIPOS_CSS[t.lower_value] for t in parte.value if t.type == 'ident' and t.lower_value in TIPOS_CSS), None)
        if tipo and (elegida is None or parte.important or not elegida[1]):
            elegida = tipo, bool(parte.important)
    return elegida


def tipo_en_linea(elemento: Tag) -> Declaracion | None:
    estilo = elemento.get('style')
    return _tipo(tinycss2.parse_blocks_contents(estilo)) if estilo else None


def _medio_de_pantalla(medios: str) -> bool:
    return not medios.strip() or any(_MEDIO.match(medio.strip()) for medio in medios.split(','))


def _reglas(css: str, origen: str, leer: Leer, vistas: frozenset[str]) -> Iterator[tuple[str, Declaracion]]:
    yield from _recorrer(tinycss2.parse_stylesheet(css, skip_comments=True, skip_whitespace=True), origen, leer, vistas)


def _recorrer(reglas, origen: str, leer: Leer, vistas: frozenset[str]) -> Iterator[tuple[str, Declaracion]]:
    for regla in reglas:
        if regla.type == 'qualified-rule':
            tipo = _tipo(tinycss2.parse_blocks_contents(regla.content))
            if tipo:
                yield tinycss2.serialize(t for t in regla.prelude if t.type != 'comment'), tipo
        elif regla.type == 'at-rule' and regla.lower_at_keyword == 'media' and regla.content:
            if _medio_de_pantalla(tinycss2.serialize(regla.prelude)):
                yield from _recorrer(tinycss2.parse_rule_list(regla.content, skip_comments=True, skip_whitespace=True),
                                     origen, leer, vistas)
        elif regla.type == 'at-rule' and regla.lower_at_keyword == 'import' and regla.content is None:
            tokens = [t for t in regla.prelude if t.type not in ('whitespace', 'comment')]
            enlace = tokens[0] if tokens else None
            if enlace is not None and enlace.type == 'function' and enlace.lower_name == 'url':
                enlace = next((t for t in enlace.arguments if t.type == 'string'), None)
            if enlace is None or enlace.type not in ('url', 'string') or not _medio_de_pantalla(tinycss2.serialize(tokens[1:])):
                continue
            hoja = leer(enlace.value, origen)
            if hoja and hoja[0] not in vistas:
                yield from _reglas(hoja[1], hoja[0], leer, vistas | {hoja[0]})


def _especificidad(selector: str) -> tuple[int, int, int]:
    cuentas = {'id': 0, 'clase': 0, 'etiqueta': 0}
    for simple in _SIMPLE.finditer(selector):
        if simple[0] != '*':
            cuentas[simple.lastgroup] += 1
    return cuentas['id'], cuentas['clase'], cuentas['etiqueta']


def tipos_de_lista(documento: Tag, ruta: str, leer: Leer) -> dict[int, Declaracion]:
    """El tipo que las hojas del capítulo dan a cada `ol`, `ul` y `li`, por `id()` del elemento."""
    ganadoras: dict[int, tuple] = {}
    orden = 0
    for nodo in documento.find_all(['style', 'link']):
        if not _medio_de_pantalla(nodo.get('media', '')):
            continue
        if nodo.name == 'style':
            reglas = _reglas(nodo.get_text(), ruta, leer, frozenset())
        else:
            rel = nodo.get('rel') or []
            rel = [parte.lower() for parte in (rel.split() if isinstance(rel, str) else rel)]
            hoja = leer(nodo.get('href', ''), ruta) if 'stylesheet' in rel and 'alternate' not in rel else None
            if hoja is None:
                continue
            reglas = _reglas(hoja[1], hoja[0], leer, frozenset((hoja[0],)))
        for lista, (tipo, importante) in reglas:
            orden += 1
            selectores = [selector.strip() for selector in lista.split(',')]
            if not all(selector and _SELECTOR.fullmatch(selector) for selector in selectores):
                continue
            for selector in selectores:
                clave = (importante, _especificidad(selector), orden)
                for elemento in documento.select(selector):
                    if elemento.name in ('ol', 'ul', 'li') and (id(elemento) not in ganadoras or clave >= ganadoras[id(elemento)][0]):
                        ganadoras[id(elemento)] = clave, tipo
    return {elemento: (tipo, clave[0]) for elemento, (clave, tipo) in ganadoras.items()}
