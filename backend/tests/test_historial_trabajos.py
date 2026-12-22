import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

import pytest

from tests.conftest import RAIZ, SESION, subida

ID = 'b' * 32
HISTORIAL = '/api/session/trabajos'
CABECERAS = {'X-Session-Id': SESION}


def test_recupera_salidas_confirmadas_desde_otro_servicio_y_actualiza_los_nombres(entorno):
    entorno()
    from app import create_app

    web = create_app('web').test_client()
    motor = create_app('ligeros').test_client()
    ruta = f'{HISTORIAL}/{ID}'
    assert web.put(ruta, headers=CABECERAS, json={'herramienta': 'Generar códigos QR'}).status_code == 204
    partes = []
    for subtrabajo in ('f' * 32, 'c' * 32):
        cabeceras = {**CABECERAS, 'X-Seguimiento-Id': ID, 'X-Trabajo-Id': subtrabajo}
        salida = motor.post('/api/tools/generar-qr', headers=cabeceras, json={'texto': 'Prueba'})
        assert salida.status_code == 201
        partes.extend(salida.get_json()['files'])

    otro_web = create_app('web').test_client()
    historial = otro_web.get(HISTORIAL, headers=CABECERAS)
    assert historial.headers['Cache-Control'] == 'no-store'
    assert historial.get_json()['trabajos'][0]['archivos'] == partes
    assert historial.get_json()['trabajos'][0]['estado'] == 'en-curso'
    assert otro_web.get(HISTORIAL, headers={'X-Session-Id': 'd' * 32}).get_json() == {'trabajos': []}
    assert web.patch(ruta, headers=CABECERAS, json={'estado': 'parcial'}).status_code == 204

    archivo = '/api/files/' + partes[0]['id']
    assert web.patch(archivo, headers=CABECERAS, json={'name': 'cambio.png'}).status_code == 200
    trabajo = otro_web.get(HISTORIAL, headers=CABECERAS).get_json()['trabajos'][0]
    assert trabajo['estado'] == 'parcial'
    assert [a['name'] for a in trabajo['archivos']] == ['cambio.png', 'codigo-qr.png']
    assert web.delete(archivo, headers=CABECERAS).status_code == 204
    assert otro_web.get(HISTORIAL, headers=CABECERAS).get_json()['trabajos'][0]['archivos'] == partes[1:]
    assert web.delete(ruta, headers=CABECERAS).status_code == 204
    assert otro_web.get(HISTORIAL, headers=CABECERAS).get_json() == {'trabajos': []}
    assert web.get('/api/files/' + partes[1]['id'] + '/download', headers=CABECERAS).status_code == 200


def test_el_historial_caduca_con_la_sesion_y_consultarlo_no_renueva_el_plazo(entorno):
    entorno(SESSION_TTL_MINUTES=2)
    from app import create_app
    from storage import storage

    cliente = create_app('web').test_client()
    ruta = f'{HISTORIAL}/{ID}'
    assert cliente.put(ruta, headers=CABECERAS, json={'herramienta': 'Dividir PDF'}).status_code == 204
    carpeta = storage.session_dir(SESION, create=False)
    anterior = time.time() - 180
    os.utime(carpeta, (anterior, anterior))
    assert cliente.get(HISTORIAL, headers=CABECERAS).get_json()['trabajos']
    assert os.path.getmtime(carpeta) == anterior
    assert storage.purge_expired() >= 1
    assert cliente.get(HISTORIAL, headers=CABECERAS).get_json() == {'trabajos': []}
    assert cliente.patch(ruta, headers=CABECERAS, json={'estado': 'completado'}).status_code == 204
    assert not os.path.exists(carpeta)


def test_recupera_los_ids_de_origen_aunque_la_interfaz_no_termine_el_trabajo(entorno):
    entorno()
    from app import create_app

    web = create_app('web').test_client()
    motor = create_app().test_client()
    ruta = f'{HISTORIAL}/{ID}'
    muestra = Path(RAIZ).parent / 'docs' / 'paridad' / 'dividir-referencia.pdf'
    subida_pdf = web.post('/api/files', headers=CABECERAS,
                          data={'files': subida(muestra.read_bytes(), muestra.name)})
    documento = subida_pdf.json['files'][0]['id']
    assert web.put(ruta, headers=CABECERAS, json={'herramienta': 'Dividir PDF'}).status_code == 204
    respuesta = motor.post('/api/tools/dividir-pdf', headers={**CABECERAS, 'X-Seguimiento-Id': ID},
                           json={'file_ids': [documento], 'modo': 'por-pagina', 'paginas': '1,3'})
    salidas = [archivo['id'] for archivo in respuesta.json['files']]
    assert len(salidas) == 2
    trabajo = web.get(HISTORIAL, headers=CABECERAS).json['trabajos'][0]
    assert trabajo['estado'] == 'en-curso'
    assert trabajo['origenes'] == [{'archivos': salidas, 'documentos': [documento]}]
    assert web.delete(f'/api/files/{salidas[0]}', headers=CABECERAS).status_code == 204
    trabajo = web.get(HISTORIAL, headers=CABECERAS).json['trabajos'][0]
    assert trabajo['origenes'] == [{'archivos': salidas[1:], 'documentos': [documento]}]


def _preparar_lote(entorno):
    entorno()
    import fitz
    from app import create_app
    from storage import storage

    web = create_app('web').test_client()
    motor = create_app('pesados')
    with fitz.open() as pdf:
        pdf.new_page(width=120, height=180).insert_text((15, 20), 'Resultado de prueba')
        contenido = pdf.tobytes()
    entradas = [storage.save_upload(SESION, subida(contenido, nombre + '.pdf')).id for nombre in ('primero', 'segundo')]
    plan = {'slug': 'pdf-a-imagen', 'opciones': {'formato': 'PNG'}, 'pendientes': entradas}
    respuesta = web.put(f'{HISTORIAL}/{ID}', headers=CABECERAS,
                        json={'herramienta': 'PDF a imagen', 'reanudacion': plan})
    assert respuesta.status_code == 204, respuesta.json
    return web, motor, storage, entradas


def _ejecutar(motor, entrada, intento='d', formato='PNG'):
    cabeceras = {**CABECERAS, 'X-Seguimiento-Id': ID, 'X-Entrada-Lote': entrada, 'X-Trabajo-Id': intento * 32}
    return motor.test_client().post('/api/tools/pdf-a-imagen', headers=cabeceras,
                                    json={'file_ids': [entrada], 'formato': formato})


def test_reanuda_un_lote_con_una_peticion_anterior_aun_activa(entorno, monkeypatch):
    from api.tools import pdf_a_imagen

    web, motor, storage, entradas = _preparar_lote(entorno)
    primera, segunda = entradas
    originales = [Path(storage.path_of(SESION, entrada)).read_bytes() for entrada in entradas]
    assert _ejecutar(motor, primera, formato='JPEG').status_code == 400
    primera_salida = _ejecutar(motor, primera).json['files'][0]
    listo, seguir = Event(), Event()
    guardar = pdf_a_imagen._guardar_pagina

    def esperar_nueva_vista(*args):
        listo.set()
        assert seguir.wait(10)
        return guardar(*args)

    monkeypatch.setattr(pdf_a_imagen, '_guardar_pagina', esperar_nueva_vista)
    with ThreadPoolExecutor(max_workers=1) as ejecutor:
        anterior = ejecutor.submit(_ejecutar, motor, segunda, 'e')
        try:
            assert listo.wait(10)
            trabajo = web.get(HISTORIAL, headers=CABECERAS).json['trabajos'][0]
            assert trabajo['reanudacion']['pendientes'] == [segunda]
            assert trabajo['archivos'] == [primera_salida]
            assert _ejecutar(motor, segunda, 'f').status_code == 423
            assert web.delete(f'{HISTORIAL}/{ID}', headers=CABECERAS).status_code == 423
        finally:
            seguir.set()
        segunda_salida = anterior.result(timeout=10).json['files'][0]

    usado = storage.tamano_sesion(SESION)
    repetida = _ejecutar(motor, segunda, 'f')
    assert repetida.status_code == 201
    assert repetida.json['files'] == [segunda_salida]
    assert storage.tamano_sesion(SESION) == usado
    trabajo = web.get(HISTORIAL, headers=CABECERAS).json['trabajos'][0]
    assert trabajo['estado'] == 'completado' and 'reanudacion' not in trabajo
    assert trabajo['archivos'] == [primera_salida, segunda_salida]
    assert trabajo['origenes'] == [
        {'archivos': [primera_salida['id']], 'documentos': [primera]},
        {'archivos': [segunda_salida['id']], 'documentos': [segunda]},
    ]
    assert [Path(storage.path_of(SESION, entrada)).read_bytes() for entrada in entradas] == originales


def test_reintenta_despues_de_morir_el_proceso_entre_la_escritura_y_la_confirmacion(entorno):
    web, motor, storage, (primera, segunda) = _preparar_lote(entorno)
    primera_salida = _ejecutar(motor, primera).json['files'][0]
    carpeta = Path(storage.session_dir(SESION))
    antes = {archivo.name for archivo in carpeta.iterdir() if archivo.is_file()}
    script = '''
import os, sys
from api import historial_trabajos
from app import create_app

def morir(respuesta, paso):
    os._exit(79)

historial_trabajos._confirmar_entrada = morir
sesion, lote, entrada = sys.argv[1:]
cabeceras = {'X-Session-Id': sesion, 'X-Seguimiento-Id': lote, 'X-Entrada-Lote': entrada}
create_app('pesados').test_client().post('/api/tools/pdf-a-imagen', headers=cabeceras,
                                        json={'file_ids': [entrada], 'formato': 'PNG'})
'''
    proceso = subprocess.run([sys.executable, '-c', script, SESION, ID, segunda], cwd=RAIZ, timeout=30)
    assert proceso.returncode == 79
    abandonados = {archivo.name for archivo in carpeta.iterdir() if archivo.is_file()} - antes
    assert len(abandonados) == 2  # binario y metadatos de un resultado todavía sin constancia en el lote
    trabajo = web.get(HISTORIAL, headers=CABECERAS).json['trabajos'][0]
    assert trabajo['reanudacion']['pendientes'] == [segunda]
    assert trabajo['archivos'] == [primera_salida]

    nueva = _ejecutar(motor, segunda, 'f')
    assert nueva.status_code == 201, nueva.json
    assert not any((carpeta / nombre).exists() for nombre in abandonados)
    trabajo = web.get(HISTORIAL, headers=CABECERAS).json['trabajos'][0]
    assert trabajo['estado'] == 'completado'
    assert trabajo['archivos'] == [primera_salida, *nueva.json['files']]


@pytest.mark.skipif(os.name == 'nt', reason='Windows no deja borrar el documento que un trabajo tiene '
                    'abierto: el vaciado avisa y se reintenta (test_storage.py)')
def test_vaciar_la_sesion_durante_una_entrada_no_recrea_archivos_ni_historial(entorno, monkeypatch):
    from api.tools import pdf_a_imagen

    web, motor, storage, (primera, _) = _preparar_lote(entorno)
    escrito, seguir = Event(), Event()
    guardar = pdf_a_imagen._guardar_pagina

    def esperar_al_vaciado(*args):
        guardar(*args)
        escrito.set()
        assert seguir.wait(10)

    monkeypatch.setattr(pdf_a_imagen, '_guardar_pagina', esperar_al_vaciado)
    with ThreadPoolExecutor(max_workers=1) as ejecutor:
        anterior = ejecutor.submit(_ejecutar, motor, primera)
        try:
            assert escrito.wait(10)
            assert web.delete('/api/session', headers=CABECERAS).status_code == 204
        finally:
            seguir.set()
        assert anterior.result(timeout=10).status_code == 409
    assert web.get(HISTORIAL, headers=CABECERAS).json == {'trabajos': []}
    assert not Path(storage.session_dir(SESION, create=False)).exists()
