from pathlib import Path

import fitz
from PIL import Image, ImageChops
import pytest

from tests.conftest import SESION, subida


MUESTRA = Path(__file__).parents[2] / 'docs/paridad/numerar-referencia.pdf'
RUTA = '/api/tools/numerar-paginas'


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('todo').test_client()


def pedir(cliente, archivo, opciones, sufijo=''):
    return cliente.post(RUTA + sufijo, headers={'X-Session-Id': SESION},
                        json={'file_ids': [archivo.id], **opciones})


def raster(pagina):
    pix = pagina.get_pixmap()
    return Image.frombytes('RGB', (pix.width, pix.height), pix.samples)


def test_numeracion_respeta_el_area_visible_y_la_vista_previa(cliente):
    from api.vista_previa import pagina_a_jpeg
    from storage import storage

    archivo = storage.save_upload(SESION, subida(MUESTRA.read_bytes(), MUESTRA.name))
    opciones = dict(desde=2, empezar_en=7, formato='pagina-de-total', borde='arriba',
                    alineacion='derecha', tamano=17, margen=5, fuente='serif', color='azul')
    respuesta = pedir(cliente, archivo, opciones)
    assert respuesta.status_code == 201
    salida = respuesta.json['files'][0]
    assert salida['name'] == 'numerar-referencia-numerado.pdf'

    with fitz.open(MUESTRA) as origen, fitz.open(storage.path_of(SESION, salida['id'])) as final:
        assert len(final) == len(origen) == 5
        assert final.get_toc() == origen.get_toc()
        assert [{k: v for k, v in link.items() if k != 'xref'} for link in final[0].get_links()] == [
            {k: v for k, v in link.items() if k != 'xref'} for link in origen[0].get_links()]
        assert [a.info['content'] for a in final[0].annots()] == ['Nota del original']
        for i, (a, b) in enumerate(zip(origen, final)):
            assert (b.rect, b.cropbox, b.rotation) == (a.rect, a.cropbox, a.rotation)
            texto = b.get_text().splitlines()
            diferencia = ImageChops.difference(raster(a), raster(b)).getbbox()
            if not i:
                assert texto == ['Hoja 1'] and diferencia is None
                continue
            assert texto == [f'Hoja {i + 1}', f'Página {i + 6} de 10']
            assert diferencia is not None
            _, arriba, derecha, abajo = diferencia
            assert 17 <= arriba <= 21 and 32 <= abajo <= 37
            assert 13 <= b.rect.width - derecha <= 16
        for numero in (1, 4, 5):
            vista = pedir(cliente, archivo, {**opciones, 'pagina': numero}, '/previsualizar')
            assert vista.status_code == 200 and vista.data == pagina_a_jpeg(final, numero)


def test_rechaza_pagina_baja_y_ajustes_fuera_de_rango_en_ambos_recorridos(cliente):
    from storage import storage

    with fitz.open() as pdf:
        pdf.new_page(width=200, height=18)
        archivo = storage.save_upload(SESION, subida(pdf.tobytes(), 'etiqueta.pdf'))
    carpeta = Path(storage.session_dir(SESION))
    anteriores = set(carpeta.iterdir())
    for opciones, mensaje in [({'tamano': 0}, 'no es válido'), ({'desde': 2}, 'empezar a numerar'),
                              ({'margen': 5, 'tamano': 17, 'borde': 'arriba'}, 'no cabe')]:
        for ruta in ('', '/previsualizar'):
            respuesta = pedir(cliente, archivo, opciones, ruta)
            assert respuesta.status_code == 400 and mensaje in respuesta.json['error']
    respuesta = pedir(cliente, archivo, {'pagina': 2}, '/previsualizar')
    assert respuesta.status_code == 400 and respuesta.json['error'] == 'La página no existe.'
    assert set(carpeta.iterdir()) == anteriores
