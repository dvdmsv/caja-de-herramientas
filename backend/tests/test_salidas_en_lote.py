from pathlib import Path

import pytest

from tests.conftest import SESION, subida


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app

    return create_app('todo').test_client()


def png():
    referencia = Path(__file__).resolve().parents[2] / 'docs/paridad/imagen-300-ppp.png'
    return referencia.read_bytes()


def estado_de_sesion(storage):
    carpeta = Path(storage.session_dir(SESION))
    archivos = {archivo.name: archivo.read_bytes() for archivo in carpeta.iterdir() if archivo.is_file()}
    return archivos, storage.tamano_sesion(SESION)


@pytest.mark.parametrize(('herramienta', 'extension', 'sufijo'), [
    ('convertir-imagen', 'png', '.jpg'),
    ('comprimir-imagen', 'png', '-comprimida.png'),
    ('efecto-escaner', 'png', '-escaneado.png'),
    ('html-a-pdf', 'html', '.pdf'),
    ('markdown-a-pdf', 'md', '.pdf'),
])
def test_un_error_en_el_segundo_archivo_conserva_la_sesion(cliente, herramienta, extension, sufijo):
    from storage import storage

    if extension == 'png':
        bueno = png()
        malo = bueno[:32]
    else:
        bueno = b'<h1>Informe de prueba</h1>' if extension == 'html' else b'# Informe de prueba'
        malo = b'  \n'

    primero = storage.save_upload(SESION, subida(bueno, f'primero.{extension}'))
    segundo = storage.save_upload(SESION, subida(malo, f'incompleto.{extension}'))
    anterior = estado_de_sesion(storage)
    ruta = f'/api/tools/{herramienta}'
    cabeceras = {'X-Session-Id': SESION}

    fallo = cliente.post(ruta, headers=cabeceras, json={'file_ids': [primero.id, segundo.id]})
    assert fallo.status_code == 422, fallo.json
    assert segundo.name in fallo.json['error']
    assert estado_de_sesion(storage) == anterior

    reemplazo = storage.save_upload(SESION, subida(bueno, f'segundo.{extension}'))
    reintento = cliente.post(ruta, headers=cabeceras, json={'file_ids': [primero.id, reemplazo.id]})
    assert reintento.status_code == 201, reintento.json
    assert [archivo['name'] for archivo in reintento.json['files']] == [f'primero{sufijo}', f'segundo{sufijo}']


@pytest.mark.parametrize('herramienta', ['convertir-imagen', 'a-markdown'])
def test_cancelar_durante_la_publicacion_restaura_la_sesion(cliente, monkeypatch, herramienta):
    from api import progreso
    from storage import storage

    trabajo = 'b' * 32
    cabeceras = {'X-Session-Id': SESION, 'X-Trabajo-Id': trabajo}
    entrada = subida(png(), 'foto.png') if herramienta == 'convertir-imagen' else subida(b'Texto de prueba', 'nota.txt')
    registro = storage.save_upload(SESION, entrada)
    ruta = f'/api/tools/{herramienta}'
    peticion = {'file_ids': [registro.id]}
    guardado_anterior = cliente.post(ruta, headers=cabeceras, json=peticion)
    assert guardado_anterior.status_code == 201, guardado_anterior.json
    anterior = estado_de_sesion(storage)
    confirmar = storage.commit_output

    def confirmar_y_cancelar(sesion, salida):
        guardado = confirmar(sesion, salida)
        progreso.marcar_cancelacion(sesion, trabajo)
        return guardado

    monkeypatch.setattr(storage, 'commit_output', confirmar_y_cancelar)
    respuesta = cliente.post(ruta, headers=cabeceras, json=peticion)

    assert respuesta.status_code == 409, respuesta.json
    assert estado_de_sesion(storage) == anterior


@pytest.mark.parametrize(('herramienta', 'publicadas'), [
    ('a-markdown', ['acta.txt', 'correo.md']),
    ('crear-certificado', ['certificado.p12', 'certificado.crt']),
])
def test_un_fallo_al_confirmar_la_segunda_salida_retira_todo(cliente, monkeypatch, herramienta, publicadas):
    from email.message import EmailMessage

    from errors import ApiError
    from storage import storage

    if herramienta == 'a-markdown':
        correo = EmailMessage()
        correo['Subject'] = 'Acta de reunión'
        correo.set_content('Contenido del acta.')
        correo.add_attachment(b'Adjunto de prueba', 'application', 'octet-stream', filename='acta.txt')
        entrada = storage.save_upload(SESION, subida(correo.as_bytes(), 'correo.eml'))
        datos = {'file_ids': [entrada.id]}
    else:
        from api.tools import crear_certificado

        monkeypatch.setattr(crear_certificado, '_generar', lambda *_: (b'Paquete de prueba', b'Certificado de prueba'))
        datos = {'nombre': 'Prueba', 'contrasena': 'prueba-local', 'bits': '2048'}

    cabeceras = {'X-Session-Id': SESION}
    anterior = estado_de_sesion(storage)
    confirmar = storage.commit_output
    intentos = []

    def confirmar_hasta_el_fallo(sesion, salida):
        intentos.append(salida.name)
        if len(intentos) == 2:
            raise ApiError('El segundo resultado no cabe.', 413)
        return confirmar(sesion, salida)

    with monkeypatch.context() as cambios:
        cambios.setattr(storage, 'commit_output', confirmar_hasta_el_fallo)
        fallo = cliente.post(f'/api/tools/{herramienta}', headers=cabeceras, json=datos)

    assert fallo.status_code == 413, fallo.json
    assert intentos == publicadas
    assert estado_de_sesion(storage) == anterior

    reintento = cliente.post(f'/api/tools/{herramienta}', headers=cabeceras, json=datos)
    assert reintento.status_code == 201, reintento.json
    assert [archivo['name'] for archivo in reintento.json['files']] == (
        ['correo.md', 'acta.txt'] if herramienta == 'a-markdown' else publicadas)
