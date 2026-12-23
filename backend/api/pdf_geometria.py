"""Coordenadas visuales de una página PDF."""
from contextlib import contextmanager

import fitz


def matriz_pagina(pagina: fitz.Page) -> fitz.Matrix:
    # La CTM de MuPDF incluye CropBox, UserUnit y Rotate. La propiedad
    # Page.transformation_matrix de PyMuPDF omite parte de la geometría al girar.
    motor = fitz.mupdf
    area, ctm = motor.FzRect(), motor.FzMatrix()
    motor.pdf_page_transform(motor.pdf_page_from_fz_page(pagina.this), area, ctm)
    return fitz.Matrix(ctm)


@contextmanager
def sin_unidad(pagina: fitz.Page):
    """Quita `UserUnit` mientras se escribe en la página y presta su valor.

    PyMuPDF mide la página ya ampliada, pero escribe sin contar con ello: con una
    unidad de 2, un texto o la barra de un tachado caían al doble de distancia.
    Dentro del bloque las medidas de la página son las de siempre divididas por
    lo que se presta, y los cuerpos y grosores hay que dividirlos también.
    """
    documento = pagina.parent
    tipo, valor = documento.xref_get_key(pagina.xref, 'UserUnit')
    unidad = float(valor) if tipo in ('int', 'float', 'real') else 1.0
    if unidad == 1 or unidad <= 0:
        yield 1.0
        return
    documento.xref_set_key(pagina.xref, 'UserUnit', 'null')
    try:
        yield unidad
    finally:
        documento.xref_set_key(pagina.xref, 'UserUnit', valor)


def matriz_visible(pagina: fitz.Page) -> fitz.Matrix:
    """Convierte coordenadas de extracción de texto al espacio visible."""
    ancho, alto = pagina.rect.width, pagina.rect.height
    giros = {
        90: (0, 1, -1, 0, ancho, 0),
        180: (-1, 0, 0, -1, ancho, alto),
        270: (0, -1, 1, 0, 0, alto),
    }
    return fitz.Matrix(*giros.get(pagina.rotation, (1, 0, 0, 1, 0, 0)))
