"""Lo que enseña el indicador de la barra: cuánto ocupa la sesión y cuándo se borra.

La caducidad tiene que ser la misma que aplica el recolector —si no, la pantalla
prometería una hora y el servidor borraría a otra— y consultarla no puede
alargarla: mirar el indicador no es usar la aplicación.
"""
import errno
import io
import os
import time
import zipfile

import pytest

from tests.conftest import SESION, subida


@pytest.fixture
def cliente(entorno):
    entorno(SESSION_TTL_MINUTES=120, MAX_IMAGE_MEGAPIXELS=37)
    import app as modulo
    return modulo.create_app('web').test_client()


def uso(cliente) -> dict:
    respuesta = cliente.get('/api/session/uso', headers={'X-Session-Id': SESION})
    assert respuesta.status_code == 200
    return respuesta.get_json()


def subir(cliente, contenido=b'hola'):
    respuesta = cliente.post('/api/files', headers={'X-Session-Id': SESION},
                             data={'files': (io.BytesIO(contenido), 'nota.txt')},
                             content_type='multipart/form-data')
    assert respuesta.status_code in (200, 201), respuesta.get_json()


def test_sin_archivos_no_hay_nada_que_caduque(cliente):
    datos = uso(cliente)
    assert datos['usado'] == 0
    assert datos['tope'] > 0
    assert datos['caduca'] is None


def test_informa_el_limite_de_la_peticion_que_aplica_flask(cliente):
    cliente.application.config['MAX_CONTENT_LENGTH'] = 1024 * 1024
    assert uso(cliente)['peticion_maxima'] == 1024 * 1024
    assert uso(cliente)['imagen_maxima'] == 37_000_000
    respuesta = cliente.post('/api/files', headers={'X-Session-Id': SESION},
                             data={'files': (io.BytesIO(b'a' * 1024 * 1024), 'nota.txt')},
                             content_type='multipart/form-data')
    assert respuesta.status_code == 413
    assert respuesta.get_json()['error'] == 'Los archivos superan el límite de 1 MB.'
    assert uso(cliente)['usado'] == 0


def test_dice_el_plazo_para_que_el_texto_no_lo_diga_de_memoria(cliente):
    """En la web, 2 horas y con hora de borrado: `al_cerrar` es cosa de la aplicación."""
    datos = uso(cliente)
    assert datos['plazo'] == 7200
    assert datos['al_cerrar'] is False


def test_al_subir_caduca_en_dos_horas(cliente):
    antes = time.time()
    subir(cliente)

    datos = uso(cliente)

    assert datos['usado'] >= 4
    assert antes + 120 * 60 - 5 <= datos['caduca'] <= time.time() + 120 * 60 + 5


def test_mirar_el_uso_no_alarga_la_sesion(cliente):
    from storage import storage

    subir(cliente)
    carpeta = storage.session_dir(SESION, create=False)
    hace_una_hora = time.time() - 3600
    os.utime(carpeta, (hace_una_hora, hace_una_hora))

    primera = uso(cliente)['caduca']
    segunda = uso(cliente)['caduca']

    assert primera == segunda == pytest.approx(hace_una_hora + 120 * 60)
    # Y es la misma cuenta que usa el recolector para borrar.
    assert primera == pytest.approx(os.path.getmtime(carpeta) + storage.ttl_seconds)


def test_keepalive_solo_renueva_una_sesion_que_sigue_vigente(cliente):
    from storage import storage

    carpeta = storage.session_dir(SESION, create=False)
    headers = {'X-Session-Id': SESION}
    assert cliente.post('/api/session/keepalive', headers=headers).status_code == 410
    assert not os.path.exists(carpeta)

    subir(cliente)
    ahora = time.time()
    actividad = ahora - 7140
    os.utime(carpeta, (actividad, actividad))
    assert cliente.post('/api/session/keepalive', headers=headers).status_code == 204
    assert os.path.getmtime(carpeta) >= ahora - 1

    vencida = ahora - 7210
    os.utime(carpeta, (vencida, vencida))
    assert cliente.post('/api/session/keepalive', headers=headers).status_code == 410
    assert os.path.getmtime(carpeta) == pytest.approx(vencida)
    assert storage.purge_expired() >= 1
    assert not os.path.exists(carpeta)


def test_vaciar_deja_la_sesion_a_cero(cliente):
    subir(cliente)
    respuesta = cliente.delete('/api/session', headers={'X-Session-Id': SESION})
    assert respuesta.status_code == 204

    datos = uso(cliente)
    assert datos['usado'] == 0
    assert datos['caduca'] is None


def test_zip_fallido_no_ocupa_cuota_y_se_puede_reintentar(cliente, monkeypatch):
    from storage import storage

    nombres = ['informe.txt', 'informe-2.txt', 'INFORME.TXT']
    ids = [storage.save_upload(SESION, subida(str(i).encode(), nombre)).id
           for i, nombre in enumerate(nombres)]
    headers = {'X-Session-Id': SESION}
    datos = {'file_ids': ids, 'name': 'resultados'}
    antes = uso(cliente)['usado']
    escribir = zipfile.ZipFile.write

    def sin_espacio(paquete, ruta, arcname):
        if paquete.namelist():
            raise OSError(errno.ENOSPC, 'Sin espacio')
        escribir(paquete, ruta, arcname)

    with monkeypatch.context() as cambios:
        cambios.setattr(zipfile.ZipFile, 'write', sin_espacio)
        respuesta = cliente.post('/api/files/zip', headers=headers, json=datos)
    assert respuesta.status_code == 413
    assert uso(cliente)['usado'] == antes

    respuesta = cliente.post('/api/files/zip', headers=headers, json=datos)
    assert respuesta.status_code == 201
    archivo = respuesta.get_json()['files'][0]
    assert archivo['name'] == 'resultados.zip'
    with cliente.get(f"/api/files/{archivo['id']}/download", headers=headers) as descarga:
        assert descarga.mimetype == 'application/zip'
        with zipfile.ZipFile(io.BytesIO(descarga.data)) as paquete:
            assert paquete.namelist() == ['informe.txt', 'informe-2.txt', 'INFORME-3.TXT']
            assert [paquete.read(nombre) for nombre in paquete.namelist()] == [b'0', b'1', b'2']
