"""Un archivo dañado se explica sin enseñar la ruta del servidor ni el inglés de la biblioteca."""
import pytest

from tests.conftest import SESION, subida

CABECERAS = {'X-Session-Id': SESION}


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('pesados').test_client()


@pytest.mark.parametrize('ruta', [
    'comprimir-pdf', 'dividir-pdf', 'pdf-a-word', 'leer-codigo/inspeccionar', 'marca-de-agua', 'extraer-imagenes',
    'proteger-pdf', 'pdf-a-imagen', 'pdf-a-grises', 'pdf-a-epub', 'numerar-paginas', 'aplanar-pdf',
    'ocr-pdf', 'pdf-a-pdfa', 'organizar-pdf', 'anonimizar-pdf/inspeccionar', 'comparar-pdf', 'limpiar-metadatos', 'anonimizar-pdf',
    'unir-pdf', 'extraer-tablas', 'a-markdown', 'visor/guardar'])
def test_un_pdf_roto_no_ensena_la_ruta(cliente, ruta):
    from storage import storage

    ids = [storage.save_upload(SESION, subida(b'%PDF-1.7\nroto', 'roto.pdf')).id for _ in range(2)]
    respuesta = cliente.post(f'/api/tools/{ruta}', headers=CABECERAS, json={
        'file_ids': ids if ruta in ('unir-pdf', 'comparar-pdf') else ids[:1], 'contrasena': 'x', **{
            'dividir-pdf': {'modo': 'unico'}, 'marca-de-agua': {'modo': 'texto'},
            'proteger-pdf': {'modo': 'proteger'}}.get(ruta, {}),
        'texto': 'x', 'rangos': '1', 'tipos': ['dni'], 'paginas': [{'pagina': 1}], 'orden': [{'pagina': 1, 'rotacion': 0}]})
    assert respuesta.status_code == 422, respuesta.get_json()
    texto = str(respuesta.get_json())
    for interno in ('Failed', '/uploads', SESION, ids[0], 'xref', 'cannot'):
        assert interno not in texto


def test_el_detalle_que_escribe_la_aplicacion_se_conserva(cliente):
    from flask import current_app
    from errors import ApiError, _sin_detalle_interno

    with cliente.application.app_context():
        assert current_app
        try:
            try:
                raise ValueError('el archivo no trae remitente')
            except ValueError as err:
                raise ApiError(f'No se ha podido leer el correo: {err}', 422) from err
        except ApiError as err:
            assert _sin_detalle_interno(err) == 'No se ha podido leer el correo: el archivo no trae remitente'
