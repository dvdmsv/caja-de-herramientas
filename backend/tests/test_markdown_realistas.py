"""PDF como los que alguien convertiría de verdad. Android pasa las mismas muestras
en `frontend/tests/local/markdown-realistas.test.ts`."""

from pathlib import Path

import fitz
import pytest

from api import pdf_estructura

MUESTRAS = Path(__file__).resolve().parents[2] / 'docs' / 'paridad'


def _markdown(nombre):
    return pdf_estructura.pdf_a_markdown(str(MUESTRAS / f'markdown-{nombre}-referencia.pdf'), conservar_enlaces=True)


@pytest.mark.parametrize('nombre, trozos', [
    # Las viñetas de Word son caracteres privados de Symbol.
    ('contrato', ['1. Duración de un año.', '- Agua\n- Comunidad', '- Sólo la ordinaria',
                  '<p align="right">En Valladolid, a 3 de enero de 2027</p>']),
    # Los navegadores escriben la marca de la lista aparte de su texto.
    ('listas', ['1. Uno\n   - a. Primero\n   - b. Segundo\n2. Dos', '<p align="center">Figura 1</p>']),
    # Un renglón justificado llega partido por sus huecos.
    ('justificado', ['Ut enim ad minim veniam, quis nostrud exercitation ullamco']),
    ('tarjetas', ['| Ventas | Clientes | Devoluciones |', '| **1.240** | **87** | **3** |']),
])
def test_conserva_la_estructura(nombre, trozos):
    texto = _markdown(nombre)
    for trozo in trozos:
        assert trozo in texto
    assert not any('\uf020' <= letra <= '\uf0ff' for letra in texto)


def test_el_segundo_nivel_de_word_es_una_o_de_courier(tmp_path):
    ruta = str(tmp_path / 'word.pdf')
    documento = fitz.open()
    pagina = documento.new_page()
    pagina.insert_text((72, 100), 'Un párrafo normal de este documento, con su texto corrido.', fontname='helv')
    pagina.insert_text((90, 130), 'o', fontname='cour')
    pagina.insert_text((108, 130), 'Segundo nivel', fontname='helv')
    documento.save(ruta)
    assert '- Segundo nivel' in pdf_estructura.pdf_a_markdown(ruta)


def test_el_texto_del_ocr_no_es_codigo():
    span = {'font': 'GlyphLessFont', 'flags': 12, 'size': 10, 'bbox': (0, 0, 9, 9), 'origin': (0, 9)}
    assert not pdf_estructura._tramo(span, 'hola').mono
    assert pdf_estructura._tramo({**span, 'font': 'Courier'}, 'hola').mono
