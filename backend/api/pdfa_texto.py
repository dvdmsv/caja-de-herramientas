"""Capa de texto invisible sobre las páginas que pdfwrite deja sin texto."""
from math import atan2, degrees

import fitz

from api import progreso
from errors import ApiError


def restaurar_texto(original: str, convertido: str, salida: str) -> bool:
    with fitz.open(original) as origen, fitz.open(convertido) as destino:
        if origen.page_count != destino.page_count:
            raise ApiError('La conversión ha cambiado el número de páginas.', 422)
        cambiado = False
        fuente = fitz.Font('helv')  # TextWriter la incrusta y recurre a fuentes Unicode para glifos ausentes.
        for numero, pagina in enumerate(destino):
            progreso.comprobar_cancelacion()
            if pagina.get_text().strip():
                continue
            antes = origen[numero]
            lector = antes.get_text('dict', flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)
            matriz = antes.rotation_matrix * pagina.derotation_matrix
            area = pagina.rect * pagina.derotation_matrix
            for bloque in lector['blocks']:
                for linea in bloque['lines']:
                    vector = fitz.Point(linea['dir']) * matriz - fitz.Point(0, 0) * matriz
                    angulo = fitz.Matrix(degrees(atan2(-vector.y, vector.x)))
                    for tramo in linea['spans']:
                        if not tramo['text'].strip():
                            continue
                        punto = fitz.Point(tramo['origin']) * matriz
                        escritor = fitz.TextWriter(area)
                        escritor.append(punto, tramo['text'], font=fuente, fontsize=tramo['size'])
                        escritor.write_text(pagina, render_mode=3, morph=(punto, angulo))
                        cambiado = True
        if cambiado:
            destino.save(salida, deflate=True, garbage=3)
        return cambiado
