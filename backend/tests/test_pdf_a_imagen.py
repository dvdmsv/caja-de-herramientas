"""Exportación raster con el giro, el recorte y la resolución de impresión."""
from pathlib import Path

import fitz
import pytest
from PIL import Image

from tests.conftest import SESION, subida

MUESTRA = Path(__file__).resolve().parents[2] / 'docs/paridad/raster-girado-referencia.pdf'
SESION_HTTP = {'X-Session-Id': SESION}


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('pesados').test_client()


@pytest.mark.parametrize(('resolucion', 'ppp', 'dimensiones'), [
    ('pantalla', 96, (50, 71)), ('normal', 150, (78, 111)), ('alta', 300, (155, 222)),
])
@pytest.mark.parametrize(('formato', 'extension'), [
    ('JPEG', 'jpg'), ('PNG', 'png'), ('TIFF', 'tiff'), ('BMP', 'bmp'),
    ('WEBP', 'webp'), ('AVIF', 'avif'),
])
def test_exporta_el_recorte_girado_con_dimensiones_y_ppp(cliente, resolucion, ppp, dimensiones,
                                                       formato, extension):
    from storage import storage

    disponibles = cliente.get('/api/tools/pdf-a-imagen/formatos').get_json()['formatos']
    if formato not in {f['id'] for f in disponibles}:
        pytest.skip(f'El codificador {formato} no está instalado')
    original = storage.save_upload(SESION, subida(MUESTRA.read_bytes(), 'raster.pdf'))
    respuesta = cliente.post('/api/tools/pdf-a-imagen', headers=SESION_HTTP, json={
        'file_ids': [original.id], 'resolucion': resolucion, 'formato': formato,
        'calidad': 20 if formato == 'PNG' else 90,
    })
    assert respuesta.status_code == 201, respuesta.get_json()
    [archivo] = respuesta.get_json()['files']
    assert archivo['name'] == f'raster-pagina-1.{extension}'
    with Image.open(storage.path_of(SESION, archivo['id'])) as imagen:
        assert imagen.size == dimensiones
        assert imagen.format == formato
        if formato in {'JPEG', 'PNG', 'TIFF', 'BMP'}:
            assert imagen.info['dpi'] == pytest.approx((ppp, ppp), abs=0.03)
        assert imagen.mode == 'RGB'
        ancho, alto = dimensiones
        assert imagen.getpixel((ancho // 2, alto // 5)) == pytest.approx((255, 0, 0), abs=12)
        assert imagen.getpixel((ancho // 2, alto * 4 // 5)) == pytest.approx((255, 255, 255), abs=12)


def test_el_tope_usa_las_dimensiones_reales_y_recupera_el_espacio_del_lote(cliente, monkeypatch):
    from api import limites
    from storage import storage

    monkeypatch.setattr(limites, 'MEGAPIXELES_MAXIMOS', 20)
    with fitz.open() as documento:
        documento.new_page(width=72, height=72)
        documento.new_page(width=1073.3, height=1073.3)
        original = storage.save_upload(SESION, subida(documento.tobytes(), 'limite.pdf'))
    cuota = storage.tamano_sesion(SESION)
    respuesta = cliente.post('/api/tools/pdf-a-imagen', headers=SESION_HTTP, json={
        'file_ids': [original.id], 'resolucion': 'alta', 'formato': 'PNG',
    })
    assert respuesta.status_code == 413
    assert '4473×4473' in respuesta.get_json()['error']
    assert storage.tamano_sesion(SESION) == cuota
