"""Resaltado de Markdown compartido por Flask y el motor local de Android."""

from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name
from pygments.util import ClassNotFound


_TEMAS = {'claro': 'friendly', 'oscuro': 'monokai'}


def resaltar(codigo: str, lenguaje: str, _atributos='') -> str:
    if not lenguaje:
        return ''
    try:
        lexer = get_lexer_by_name(lenguaje, stripnl=False, ensurenl=False)
    except ClassNotFound:
        return ''
    return highlight(codigo, lexer, HtmlFormatter(nowrap=True))


def estilos(tema: str = 'claro') -> str:
    return HtmlFormatter(style=_TEMAS[tema]).get_style_defs('.resaltado')


def bloques(codigos: list, tema: str) -> tuple[list[str], str]:
    return [resaltar(codigo, lenguaje) for codigo, lenguaje in codigos], estilos(tema)
