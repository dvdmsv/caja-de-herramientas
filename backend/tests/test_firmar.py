"""Vista previa y composición de una rúbrica sobre imágenes."""
import io
from pathlib import Path

import fitz
import pytest
from PIL import Image

from tests.conftest import SESION, subida

MUESTRAS = Path(__file__).resolve().parents[2] / 'docs/paridad'
CABECERAS = {'X-Session-Id': SESION}


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('todo').test_client()


def subir(contenido, nombre):
    from storage import storage
    return storage.save_upload(SESION, subida(contenido, nombre)).id


def peticion(cliente, accion, **datos):
    return cliente.post(f'/api/tools/firmar{accion}', headers=CABECERAS, json=datos)


def test_firma_tiff_preserva_el_alfa_y_recorta_la_estampa_en_el_borde(cliente):
    from storage import storage

    fondo = subir((MUESTRAS / 'firma-fondo-referencia.tiff').read_bytes(), 'fondo.TIF')
    firma = subir((MUESTRAS / 'firma-trazo-referencia.tiff').read_bytes(), 'firma.tiff')
    previo = storage.tamano_sesion(SESION)
    respuesta = peticion(cliente, '/previsualizar', file_ids=[fondo])
    assert respuesta.status_code == 200 and respuesta.mimetype == 'image/png'
    with Image.open(io.BytesIO(respuesta.data)) as imagen:
        assert imagen.size == (160, 100)
        assert imagen.getpixel((150, 90)) == (0, 128, 254, 128)

    respuesta = peticion(cliente, '/preparar', firma_id=firma, quitar_fondo=True, umbral=240)
    assert respuesta.status_code == 200
    with Image.open(io.BytesIO(respuesta.data)) as imagen:
        assert imagen.size == (60, 20)
        assert [imagen.getpixel((x, 10))[3] for x in (10, 30, 50)] == [255, 255, 212]
    assert storage.tamano_sesion(SESION) == previo

    respuesta = peticion(cliente, '', file_ids=[fondo], firma_id=firma, x=0, y=.5, ancho=.5, rotacion=90)
    assert respuesta.status_code == 201, respuesta.get_json()
    [archivo] = respuesta.get_json()['files']
    assert archivo['name'] == 'fondo-firmado.tif'
    with Image.open(storage.path_of(SESION, archivo['id'])) as imagen:
        assert imagen.format == 'TIFF' and imagen.size == (160, 100)
        assert imagen.getpixel((4, 20)) == (0, 0, 0, 255)
        assert imagen.getpixel((4, 50)) == (0, 0, 255, 255)
        assert imagen.getpixel((150, 90)) == (0, 128, 254, 128)


def test_fondo_y_archivo_firmado_comparten_la_orientacion_exif(cliente):
    from storage import storage

    fondo = Image.new('RGB', (160, 80), 'white')
    fondo.paste((255, 0, 0), (0, 0, 80, 80))
    memoria = io.BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    fondo.save(memoria, 'JPEG', quality=95, exif=exif)
    original = subir(memoria.getvalue(), 'foto.jpeg')
    firma = subir((MUESTRAS / 'firma-trazo-referencia.tiff').read_bytes(), 'firma.tiff')
    respuesta = peticion(cliente, '/previsualizar', file_ids=[original])
    assert respuesta.status_code == 200
    with Image.open(io.BytesIO(respuesta.data)) as imagen:
        assert imagen.size == (80, 160)
        assert imagen.getpixel((40, 30)) == pytest.approx((255, 0, 0, 255), abs=4)
    respuesta = peticion(cliente, '', file_ids=[original], firma_id=firma)
    assert respuesta.status_code == 201
    [archivo] = respuesta.get_json()['files']
    assert archivo['name'] == 'foto-firmado.jpeg'
    with Image.open(storage.path_of(SESION, archivo['id'])) as imagen:
        assert imagen.size == (80, 160)
        assert imagen.getpixel((40, 30)) == pytest.approx((255, 0, 0), abs=4)
        assert imagen.getexif().get(274) is None


@pytest.mark.parametrize(('giro', 'esperada'), [(0, (6324, 6324)), (37, (6322, 6322)), (90, (6324, 6324))])
def test_limite_de_estampa_mide_la_caja_rotada(giro, esperada):
    from api.tools.firmar import _caja_rotada, _dimensiones_estampa

    assert _caja_rotada(*_dimensiones_estampa(8333, 8333, giro), giro) == esperada
    assert _caja_rotada(*_dimensiones_estampa(40_000, 30, 0), 0) == (16_384, 12)


@pytest.mark.parametrize(('giro', 'unidad'), [(0, 1), (90, 1), (180, 2.5), (270, 2.5)])
def test_firma_respeta_la_posicion_visible_en_un_pdf_recortado(cliente, giro, unidad):
    from storage import storage

    with fitz.open() as documento:
        pagina = documento.new_page(width=280, height=180)
        pagina.set_cropbox(fitz.Rect(20, 25, 250, 160))
        pagina.set_rotation(giro)
        documento.xref_set_key(pagina.xref, 'UserUnit', str(unidad))
        original = subir(documento.tobytes(), 'recortado.pdf')

    memoria = io.BytesIO()
    with Image.new('RGB', (32, 18), 'red') as trazo:
        trazo.paste((0, 0, 255), (16, 0, 32, 18))
        trazo.save(memoria, 'PNG')
    firma = subir(memoria.getvalue(), 'firma.png')

    respuesta = peticion(cliente, '', file_ids=[original], firma_id=firma,
                         x=.32, y=.59, ancho=.37, quitar_fondo=False)
    assert respuesta.status_code == 201, respuesta.get_json()
    [archivo] = respuesta.get_json()['files']
    with fitz.open(storage.path_of(SESION, archivo['id'])) as documento:
        pixeles = documento[0].get_pixmap()
        with Image.frombytes('RGB', (pixeles.width, pixeles.height), pixeles.samples) as imagen:
            x0, y0, x1, y1 = imagen.getchannel('G').point(lambda verde: 255 if verde < 128 else 0).getbbox()
            centro_x, centro_y = (x0 + x1) / 2, (y0 + y1) / 2
            assert (centro_x, centro_y) == pytest.approx((imagen.width * .32, imagen.height * .59), abs=1)
            assert x1 - x0 == pytest.approx(imagen.width * .37, abs=2)
            assert imagen.getpixel(((3 * x0 + x1) // 4, int(centro_y))) == (255, 0, 0)
            assert imagen.getpixel(((x0 + 3 * x1) // 4, int(centro_y))) == (0, 0, 255)


def _color(color, ancho=40, alto=20) -> str:
    memoria = io.BytesIO()
    Image.new('RGB', (ancho, alto), color).save(memoria, 'PNG')
    return subir(memoria.getvalue(), f'{color}.png')


def _pdf(paginas=3, giro=0) -> str:
    with fitz.open() as documento:
        for _ in range(paginas):
            pagina = documento.new_page(width=280, height=180)
            pagina.set_cropbox(fitz.Rect(20, 25, 250, 160))
            pagina.set_rotation(giro)
        return subir(documento.tobytes(), 'contrato.pdf')


def _paginas(respuesta) -> list[Image.Image]:
    from storage import storage
    assert respuesta.status_code == 201, respuesta.get_json()
    [archivo] = respuesta.get_json()['files']
    with fitz.open(storage.path_of(SESION, archivo['id'])) as documento:
        return [Image.frombytes('RGB', (p.width, p.height), p.samples) for p in (pagina.get_pixmap() for pagina in documento)]


def _en(imagen, x, y):
    return imagen.getpixel((int(imagen.width * x), int(imagen.height * y)))


ROJO, AZUL, BLANCO = (255, 0, 0), (0, 0, 255), (255, 255, 255)


@pytest.mark.parametrize('giro', [0, 90, 180, 270])
def test_dos_firmas_cada_una_en_su_sitio(cliente, giro):
    firmas = [{'firma_id': _color('red'), 'x': .25, 'y': .3, 'ancho': .2, 'pagina': 2, 'quitar_fondo': False},
              {'firma_id': _color('blue'), 'x': .75, 'y': .7, 'ancho': .2, 'pagina': 2, 'quitar_fondo': False}]
    primera, segunda, tercera = _paginas(peticion(cliente, '', file_ids=[_pdf(giro=giro)], firmas=firmas))
    assert (_en(segunda, .25, .3), _en(segunda, .75, .7)) == (ROJO, AZUL)
    for otra in (primera, tercera):
        assert otra.getextrema() == ((255, 255),) * 3


def test_una_firma_en_todas_las_paginas_y_otra_solo_en_la_ultima(cliente):
    firmas = [{'firma_id': _color('red'), 'x': .25, 'y': .5, 'ancho': .2, 'todas': True, 'quitar_fondo': False},
              {'firma_id': _color('blue'), 'x': .75, 'y': .5, 'ancho': .2, 'pagina': 3, 'quitar_fondo': False}]
    paginas = _paginas(peticion(cliente, '', file_ids=[_pdf()], firmas=firmas))
    assert [_en(pagina, .25, .5) for pagina in paginas] == [ROJO] * 3
    assert [_en(pagina, .75, .5) for pagina in paginas] == [BLANCO, BLANCO, AZUL]


def test_la_misma_imagen_dos_veces_con_su_propio_fondo(cliente):
    """El amarillo claro es fondo para una y tinta para la otra."""
    firma = _color('red')
    clara = _color('#ffffe0')
    una = _paginas(peticion(cliente, '', file_ids=[_pdf(1)], firmas=[
        {'firma_id': firma, 'x': .25, 'y': .5, 'ancho': .2}, {'firma_id': firma, 'x': .75, 'y': .5, 'ancho': .2}]))[0]
    assert (_en(una, .25, .5), _en(una, .75, .5)) == (ROJO, ROJO)

    documento = _pdf(1)
    clara_entera = {'firma_id': clara, 'x': .25, 'y': .5, 'ancho': .2, 'quitar_fondo': False}
    una = _paginas(peticion(cliente, '', file_ids=[documento], firmas=[clara_entera]))[0]
    assert _en(una, .25, .5) == (255, 255, 224)
    respuesta = peticion(cliente, '', file_ids=[documento], firmas=[clara_entera, {**clara_entera, 'quitar_fondo': True}])
    assert respuesta.status_code == 422


def test_dos_firmas_sobre_una_imagen_la_segunda_encima(cliente):
    from storage import storage
    fondo = _color('white', 200, 100)
    respuesta = peticion(cliente, '', file_ids=[fondo], firmas=[
        {'firma_id': _color('red'), 'x': .3, 'y': .5, 'ancho': .4, 'quitar_fondo': False},
        {'firma_id': _color('blue'), 'x': .5, 'y': .5, 'ancho': .2, 'quitar_fondo': False}])
    [archivo] = respuesta.get_json()['files']
    with Image.open(storage.path_of(SESION, archivo['id'])).convert('RGB') as imagen:
        assert (_en(imagen, .2, .5), _en(imagen, .45, .5), _en(imagen, .8, .5)) == (ROJO, AZUL, BLANCO)


def test_una_firma_en_la_lista_da_lo_mismo_que_suelta(cliente):
    documento, opciones = _pdf(), dict(firma_id=_color('red'), x=.4, y=.6, ancho=.3, rotacion=30, pagina=2, quitar_fondo=False)
    suelta = _paginas(peticion(cliente, '', file_ids=[documento], **opciones))
    en_lista = _paginas(peticion(cliente, '', file_ids=[documento], firmas=[opciones]))
    assert [p.tobytes() for p in suelta] == [p.tobytes() for p in en_lista]


def test_lo_que_no_vale_se_rechaza_sin_dejar_archivos(cliente):
    from storage import storage
    documento, firma = _pdf(2), _color('red')
    buena = {'firma_id': firma}
    ocupado = storage.tamano_sesion(SESION)
    for firmas in ([], [buena] * 3, 'a', None, {}, [buena, 'a'], [buena, {}], [buena, {'firma_id': 5}],
                   [buena, {'firma_id': documento}], [buena, {'firma_id': firma, 'pagina': 3}],
                   [buena, {'firma_id': firma, 'x': 'a'}], [buena, {'firma_id': firma, 'todas': 1}]):
        respuesta = peticion(cliente, '', file_ids=[documento], firmas=firmas)
        assert respuesta.status_code == 400, (firmas, respuesta.get_json())
    assert storage.tamano_sesion(SESION) == ocupado
