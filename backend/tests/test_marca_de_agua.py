"""Mosaico de logo en una muestra con tres rectángulos de página distintos."""

import math
from pathlib import Path

import fitz
import numpy as np
import pytest
from PIL import Image

from tests.conftest import SESION, subida


@pytest.fixture
def datos(entorno):
    entorno()
    from app import create_app
    from storage import storage

    cliente = create_app('todo').test_client()
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad'
    pdf = 'marca-paginas-referencia.pdf'
    logo = 'marca-referencia.png'
    identificadores = [storage.save_upload(SESION, subida((ruta / nombre).read_bytes(), nombre)).id
                       for nombre in (pdf, logo)]
    opciones = dict(file_ids=identificadores[:1], imagen_id=identificadores[1], modo='imagen', mosaico=True,
                    giro=30, ancho=0.4, opacidad=70)
    return cliente, {'X-Session-Id': SESION}, opciones


def test_el_mosaico_respeta_angulo_opacidad_y_rectangulo_visible(datos):
    from storage import storage

    cliente, cabeceras, opciones = datos
    respuesta = cliente.post('/api/tools/marca-de-agua', headers=cabeceras, json=opciones)
    assert respuesta.status_code == 201, respuesta.json
    ruta = storage.path_of(SESION, respuesta.json['files'][0]['id'])
    referencias = set()
    with fitz.open(ruta) as documento:
        for numero, pagina in enumerate(documento, start=1):
            assert f'Página de referencia {numero}' in pagina.get_text()
            ancho, alto = pagina.rect.width, pagina.rect.height
            imagenes = pagina.get_image_info(xrefs=True)
            assert len(imagenes) == 12
            referencias.update(imagen['xref'] for imagen in imagenes)
            caja = fitz.Rect(imagenes[0]['bbox']) * pagina.rotation_matrix
            assert (caja.x0 + caja.x1) / 2 == pytest.approx(ancho / 6, abs=0.01)
            assert (caja.y0 + caja.y1) / 2 == pytest.approx(alto / 8, abs=0.01)
            crece_x = math.cos(math.pi / 6) + math.sin(math.pi / 6) / 2
            crece_y = math.sin(math.pi / 6) + math.cos(math.pi / 6) / 2
            anchura = min(ancho * 0.4, ancho * 0.9 / (3 * crece_x), alto * 0.9 / (4 * crece_y))
            assert caja.width == pytest.approx(anchura * crece_x, abs=0.01)
            assert caja.height == pytest.approx(anchura * crece_y, abs=0.01)
            pix = pagina.get_pixmap()
            imagen = np.frombuffer(pix.samples, dtype=np.uint8).reshape((pix.height, pix.width, 3))
            celda = imagen[:int(alto / 4), :int(ancho / 3)].astype(np.int16)
            rojos, _ = np.where(celda[:, :, 0] - celda[:, :, 1] > 60)
            azules, _ = np.where(celda[:, :, 2] - celda[:, :, 0] > 80)
            assert len(rojos) > 30 and len(azules) > 30
            assert azules.mean() > rojos.mean() + 5
        assert [pagina.rotation for pagina in documento] == [0, 0, 90]
    assert len(referencias) == 1


def test_la_vista_previa_de_la_tercera_pagina_usa_su_propia_proporcion(datos):
    import io

    cliente, cabeceras, opciones = datos
    respuesta = cliente.post('/api/tools/marca-de-agua/previsualizar', headers=cabeceras, json={**opciones, 'pagina': 3})
    assert respuesta.status_code == 200
    with Image.open(io.BytesIO(respuesta.data)) as imagen:
        assert imagen.width == 700
        assert imagen.height == pytest.approx(700 * (308 / 556), abs=1)
        matriz = np.asarray(imagen, dtype=np.int16)
        celda = matriz[:imagen.height // 4, :imagen.width // 3]
        rojos, _ = np.where(celda[:, :, 0] - celda[:, :, 1] > 60)
        azules, _ = np.where(celda[:, :, 2] - celda[:, :, 0] > 80)
        assert len(rojos) > 30 and len(azules) > 30
        assert azules.mean() > rojos.mean() + 5


def test_el_texto_conserva_el_sentido_de_giro_en_la_pagina_girada(datos):
    from storage import storage

    cliente, cabeceras, opciones = datos
    respuesta = cliente.post('/api/tools/marca-de-agua', headers=cabeceras,
                             json={**opciones, 'modo': 'texto', 'mosaico': False, 'texto': 'Marca de prueba'})
    assert respuesta.status_code == 201, respuesta.json
    ruta = storage.path_of(SESION, respuesta.json['files'][0]['id'])
    with fitz.open(ruta) as documento:
        for pagina in documento:
            linea, = [l for b in pagina.get_text('dict')['blocks'] for l in b.get('lines', ())
                      if 'Marca de prueba' in ''.join(s['text'] for s in l['spans'])]
            x, y = linea['dir']
            rotacion = pagina.rotation_matrix
            assert x * rotacion.a + y * rotacion.c == pytest.approx(math.sqrt(3) / 2, abs=0.01)
            assert x * rotacion.b + y * rotacion.d == pytest.approx(-0.5, abs=0.01)


def test_conserva_texto_unicode_y_la_vista_previa_coincide_con_el_pdf(datos):
    from api.vista_previa import pagina_a_jpeg
    from storage import storage

    cliente, cabeceras, opciones = datos
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/marca-capas-referencia.pdf'
    original = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    ruta = '/api/tools/marca-de-agua'
    for texto, esperado, mosaico in [('Año 2026 — revisión Ø € “sí” ™', 'Año 2026 — revisión Ø € “sí” ™', False),
                                      ('Cafe\u0301 Ω Я 汉 한 ✓', 'Café Ω Я 汉 한 ✓', True)]:
        peticion = {**opciones, 'file_ids': [original], 'modo': 'texto', 'texto': texto,
                    'tamano': 24, 'giro': 0, 'mosaico': mosaico, 'pagina': 4}
        respuesta = cliente.post(ruta, headers=cabeceras, json=peticion)
        previa = cliente.post(ruta + '/previsualizar', headers=cabeceras, json=peticion)
        assert respuesta.status_code == 201 and previa.status_code == 200, respuesta.json
        salida = storage.path_of(SESION, respuesta.json['files'][0]['id'])
        assert Path(salida).stat().st_size < 200_000
        with fitz.open(salida) as documento:
            assert [pagina.rotation for pagina in documento] == [0, 90, 180, 270]
            for i, pagina in enumerate(documento, 1):
                escrito = pagina.get_text()
                assert f'Origen {i}' in escrito
                assert escrito.count(esperado) == (12 if mosaico else 1)
            assert previa.data == pagina_a_jpeg(documento, 4)


def test_respeta_la_capa_y_rechaza_glifos_ausentes_y_permisos_cifrados(datos):
    from storage import storage

    cliente, cabeceras, opciones = datos
    artefactos = Path(__file__).resolve().parents[2] / 'docs/paridad'
    documentos = ['marca-capas-referencia.pdf', 'proteger-permisos-referencia.pdf']
    normal, cifrado = [storage.save_upload(SESION, subida((artefactos / nombre).read_bytes(), nombre)).id
                       for nombre in documentos]
    ruta = '/api/tools/marca-de-agua'
    for encima in (True, False):
        respuesta = cliente.post(ruta, headers=cabeceras,
                                 json={**opciones, 'file_ids': [normal], 'mosaico': False,
                                       'opacidad': 100, 'giro': 0, 'encima': encima})
        assert respuesta.status_code == 201, respuesta.json
        with fitz.open(storage.path_of(SESION, respuesta.json['files'][0]['id'])) as documento:
            for pagina in documento:
                pix = pagina.get_pixmap()
                punto = pix.pixel(pix.width // 2 - 20, pix.height // 2)
                assert (punto != (25, 165, 51)) == encima

    for sufijo in ('', '/previsualizar'):
        for id_archivo, texto, estado, mensaje in [(normal, '🚀', 400, 'U+1F680'),
                                                   (normal, '\u0301', 400, 'ancho visible'),
                                                   (normal, 'W' * 120, 400, 'no cabe'),
                                                   (cifrado, 'Marca', 422, 'permisos cifrados')]:
            respuesta = cliente.post(ruta + sufijo, headers=cabeceras,
                                     json={**opciones, 'file_ids': [id_archivo], 'modo': 'texto', 'texto': texto})
            assert respuesta.status_code == estado and mensaje in respuesta.json['error']
