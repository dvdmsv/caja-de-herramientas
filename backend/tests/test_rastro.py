"""El informe de un fallo dice dónde ha pasado, y nada de la persona ni de su archivo."""
import json
import re

import pytest

from tests.conftest import SESION, subida

CABECERAS = {'X-Session-Id': SESION}
NOMBRE = 'NOMINA-JUAN-12345678Z.pdf'
SECRETO = 'clave-de-juan'
PRIVADO = re.compile(r'NOMINA|JUAN|12345678|clave-de|uploads|/home|/tmp|' + SESION, re.I)


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('pesados').test_client()


def _pdf(datos: bytes = b'%PDF-1.7\nroto') -> str:
    from storage import storage
    return storage.save_upload(SESION, subida(datos, NOMBRE)).id


def _causa(respuesta):
    causa = respuesta.get_json().get('causa')
    assert not PRIVADO.search(json.dumps(causa)), causa
    return causa


@pytest.mark.parametrize('mensaje', [
    f'cannot open /tmp/uploads/{NOMBRE}: {SECRETO}',
    # Uno que imita un punto del código: no se lee el texto, así que da igual.
    f'File "/home/juan/{NOMBRE}", line 3, in api/tools/{SECRETO}:12 juan',
])
@pytest.mark.parametrize('clase', [RuntimeError, OSError, KeyError])
def test_un_error_no_controlado_da_el_punto_y_no_el_mensaje(cliente, monkeypatch, clase, mensaje):
    from api.tools import comprimir_pdf

    def romper(*_a, **_k):
        raise clase(mensaje)

    monkeypatch.setattr(comprimir_pdf.storage, 'record_of', romper)
    monkeypatch.setattr(comprimir_pdf.storage, 'path_of', romper)
    respuesta = cliente.post('/api/tools/comprimir-pdf', headers=CABECERAS,
                             json={'file_ids': [_pdf()], 'contrasena': SECRETO})
    assert respuesta.status_code == 500
    causa = _causa(respuesta)
    assert causa['tipo'] == clase.__name__
    assert any(p.startswith('api/tools/comprimir_pdf:') for p in causa['puntos'])


@pytest.mark.parametrize('ruta', ['aplanar-pdf', 'comprimir-pdf', 'numerar-paginas'])
def test_un_pdf_que_la_biblioteca_no_lee_lleva_causa(cliente, ruta):
    respuesta = cliente.post(f'/api/tools/{ruta}', headers=CABECERAS, json={'file_ids': [_pdf()]})
    assert respuesta.status_code == 422
    causa = _causa(respuesta)
    assert causa['puntos'], causa


def test_lo_que_arregla_quien_lo_usa_no_lleva_causa(cliente):
    import fitz
    documento = fitz.open()
    documento.new_page()
    cifrado = documento.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw=SECRETO, owner_pw=SECRETO)
    for ruta, cuerpo in (('comprimir-pdf', {'file_ids': []}), ('comprimir-pdf', {'file_ids': [_pdf(cifrado)]}),
                         ('proteger-pdf', {'file_ids': [_pdf(cifrado)], 'modo': 'desproteger', 'contrasena': 'otra'}),
                         ('unir-pdf', {'file_ids': ['0' * 32]})):
        respuesta = cliente.post(f'/api/tools/{ruta}', headers=CABECERAS, json=cuerpo)
        assert respuesta.status_code >= 400
        assert _causa(respuesta) is None, (ruta, respuesta.get_json())


def test_un_programa_externo_cuenta_cual_y_su_codigo(cliente, monkeypatch):
    import subprocess

    from api import conversion
    from storage import storage
    monkeypatch.setattr(conversion, 'ejecutar', lambda orden, *_a, **_k: subprocess.CompletedProcess(
        orden, 77, '', f'error en {NOMBRE}'))
    ident = storage.save_upload(SESION, subida(b'hola', 'NOMINA-JUAN-12345678Z.txt')).id
    respuesta = cliente.post('/api/tools/documento-a-pdf', headers=CABECERAS, json={'file_ids': [ident]})
    assert respuesta.status_code == 422
    assert _causa(respuesta) == {'tipo': 'soffice.codigo77', 'puntos': []}


def test_las_rutas_se_quedan_en_el_modulo():
    from api import rastro

    assert rastro._modulo(rastro.RAIZ + '/api/tools/unir_pdf.py') == 'api/tools/unir_pdf'
    assert rastro._modulo('/x/venv/lib/site-packages/pikepdf/_core.py') == 'pikepdf/_core'
    assert rastro._modulo(r'C:\Users\Juan\AppData\Local\app\lib\suelto.py') == 'suelto'
    assert rastro._modulo(r'api\tools\unir_pdf.py') == 'api/tools/unir_pdf'
    assert rastro._modulo('<string>') is None
