"""Revisiones incrementales de referencia compartidas con Android."""
from pathlib import Path

import pytest

from tests.conftest import SESION, subida

MUESTRAS = Path(__file__).resolve().parents[2] / 'docs/paridad/revisiones-firma'


@pytest.mark.parametrize(('caso', 'cobertura', 'cambios'), [
    ('original', 'todo', 'nada'),
    ('formulario', 'revision', 'campos de formulario rellenados'),
    ('sello', 'revision', 'datos de validación'),
    ('dss', 'revision', 'datos de validación'),
    ('contenido', 'revision', 'cambios en el contenido'),
    ('anotacion', 'revision', 'cambios en el contenido'),
    ('varias', 'revision', 'cambios en el contenido'),
    ('revertida', 'revision', 'cambios en el contenido'),
    ('formulario-revertido', 'revision', 'campos de formulario rellenados'),
    ('dss-ampliado', 'revision', 'datos de validación'),
    ('xref-flujo', 'revision', 'cambios en el contenido'),
])
def test_informe_de_revisiones_firmadas(entorno, caso, cobertura, cambios):
    entorno()
    from app import create_app
    from storage import storage

    muestra = MUESTRAS / f'revision-{caso}.pdf'
    registro = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name))
    respuesta = create_app('todo').test_client().post('/api/tools/comprobar-firmas/inspeccionar',
        headers={'X-Session-Id': SESION}, json={'file_ids': [registro.id]})
    assert respuesta.status_code == 200
    firmas = respuesta.get_json()['informes'][0]['firmas']
    assert firmas[0]['intacta'] is True
    assert firmas[0]['cobertura'] == cobertura
    assert firmas[0]['cambios'] == cambios
    if caso == 'sello':
        assert firmas[1]['tipo'] == 'sello_tiempo' and firmas[1]['cobertura'] == 'todo'
