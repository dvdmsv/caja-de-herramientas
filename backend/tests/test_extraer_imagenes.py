"""Conservar los formatos y el alfa de las imágenes alojadas en un PDF."""

import hashlib
from pathlib import Path

import pytest
from PIL import Image

from tests.conftest import SESION, subida


@pytest.mark.parametrize('formato,extensiones', [
    ('original', ['jpeg', 'png', 'png', 'jp2']),
    ('PNG', ['png'] * 4),
    ('JPEG', ['jpg'] * 4),
])
def test_extrae_el_corpus_compartido_con_android(entorno, formato, extensiones):
    entorno()
    from app import create_app
    from storage import storage

    cliente = create_app('pesados').test_client()
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/imagenes-pdf-referencia.pdf'
    id_archivo = storage.save_upload(SESION, subida(ruta.read_bytes(), 'imagenes.pdf')).id
    respuesta = cliente.post('/api/tools/extraer-imagenes', headers={'X-Session-Id': SESION},
                             json={'file_ids': [id_archivo], 'formato': formato})
    assert respuesta.status_code == 201, respuesta.json
    resultados = respuesta.json['files']
    assert [r['name'] for r in resultados] == [f'imagenes-imagen-{i}.{e}' for i, e in enumerate(extensiones, 1)]
    rutas = [Path(storage.path_of(SESION, r['id'])) for r in resultados]
    if formato == 'original':
        assert hashlib.sha256(rutas[0].read_bytes()).hexdigest() == '13a31a8795b5e633bbf8560815c934c0718c89b4ed727cd54c65f0540a931109'
        assert hashlib.sha256(rutas[3].read_bytes()).hexdigest() == 'c13df13227fbd2ce492e04f385f07cd3e122ea703a660eb33c9377119c488846'

    for ruta, medidas in zip(rutas, [(125, 110), (120, 100), (112, 108), (108, 106)]):
        with Image.open(ruta) as imagen:
            assert imagen.size == medidas
    with Image.open(rutas[1]) as imagen:
        if formato == 'JPEG':
            assert all(v >= 250 for v in imagen.getpixel((10, 25))[:3])
        else:
            assert [imagen.getpixel((x, 25))[3] for x in [10, 55, 100]] == [0, 128, 255]
    with Image.open(rutas[2]) as imagen:
        assert imagen.getpixel((25, 35))[0] >= 250
        assert imagen.getpixel((80, 35))[0] <= 5


@pytest.mark.parametrize('formato,extension', [('original', 'png'), ('PNG', 'png'), ('JPEG', 'jpg')])
def test_extrae_jbig2_mascaras_y_paletas_en_el_orden_de_los_recursos(entorno, formato, extension):
    entorno()
    from app import create_app
    from storage import storage

    cliente = create_app('pesados').test_client()
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/imagenes-mascaras-referencia.pdf'
    entrada = storage.save_upload(SESION, subida(muestra.read_bytes(), 'mascaras.pdf')).id
    respuesta = cliente.post('/api/tools/extraer-imagenes', headers={'X-Session-Id': SESION},
                             json={'file_ids': [entrada], 'formato': formato})
    assert respuesta.status_code == 201, respuesta.json
    resultados = respuesta.json['files']
    assert [r['name'] for r in resultados] == [f'mascaras-imagen-{i}.{extension}' for i in range(1, 8)]

    medidas = [(128, 104), (128, 104), (140, 117), (132, 105), (122, 102), (136, 109), (135, 113)]
    colores = [(0, 0, 0, 254), (200, 30, 50, 255), (28, 132, 233, 255), (255, 255, 255, 255),
               (0, 0, 0, 0), (225, 107, 30, 255), (91, 91, 91, 255)]
    for i, (resultado, tamano, color) in enumerate(zip(resultados, medidas, colores)):
        with Image.open(storage.path_of(SESION, resultado['id'])) as imagen:
            assert imagen.size == tamano
            esperado = color if extension == 'png' else (color[:3] if color[3] else (255, 255, 255))
            assert imagen.getpixel((10, 20)) == pytest.approx(esperado, abs=0 if extension == 'png' else 2)
            if i in (0, 1):
                assert imagen.getpixel((118, 20)) == ((0, 0, 0, 0) if extension == 'png' else (255, 255, 255))
            if i == 3:
                assert imagen.getpixel((70, 20))[:3] == (0, 0, 0)
            if i == 4:
                assert imagen.getpixel((110, 20)) == pytest.approx((10, 178, 40, 255) if extension == 'png'
                                                                 else (10, 178, 39), abs=1)
