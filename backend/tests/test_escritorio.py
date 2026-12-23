"""La aplicación de escritorio: el backend en 127.0.0.1 no puede hablar con
cualquiera, y el frontend lo sirve él mismo.

Un servidor local no es privado: lo alcanza cualquier web abierta en el
navegador del usuario y cualquier programa del equipo. Estos tests son la
garantía de que sin el token no se llega a nada, ni a la API ni a la página.
"""
import io
import os
import time
from pathlib import Path

import pytest

from tests.conftest import SESION

TOKEN = 'secreto-de-prueba'


@pytest.fixture
def cliente(entorno, tmp_path):
    frontend = tmp_path / 'frontend'
    (frontend / 'assets').mkdir(parents=True)
    (frontend / 'index.html').write_text('<app-root></app-root>')
    (frontend / 'pdf.worker.min.mjs').write_text('export {}')
    (frontend / 'main.js').write_text('console.log(1)')

    entorno(ESCRITORIO_TOKEN=TOKEN, ESCRITORIO_FRONTEND=str(frontend))
    import app as modulo
    aplicacion = modulo.create_app('web')
    yield aplicacion.test_client()


def con_token(cliente):
    cliente.set_cookie('escritorio', TOKEN, domain='localhost')
    return cliente


def test_sin_token_no_se_llega_a_la_api(cliente):
    assert cliente.get('/api/health').status_code == 403
    assert cliente.get('/api/session/uso', headers={'X-Session-Id': SESION}).status_code == 403


def test_sin_token_no_se_llega_a_la_pagina(cliente):
    assert cliente.get('/').status_code == 403


def test_un_token_equivocado_tampoco(cliente):
    cliente.set_cookie('escritorio', 'otro', domain='localhost')
    assert cliente.get('/api/health').status_code == 403
    assert cliente.get('/?t=otro').status_code == 403


def test_el_token_de_la_url_se_cambia_por_una_cookie(cliente):
    """Y se redirige a la URL limpia: el token no se queda en la barra, y los
    demás parámetros se conservan."""
    respuesta = cliente.get(f'/visor?t={TOKEN}&x=1')

    assert respuesta.status_code == 302
    assert respuesta.headers['Location'] == '/visor?x=1'
    cookie = respuesta.headers['Set-Cookie']
    assert f'escritorio={TOKEN}' in cookie
    assert 'HttpOnly' in cookie
    assert 'SameSite=Strict' in cookie

    assert cliente.get('/api/health').status_code == 200


def test_con_token_funciona_la_api(cliente):
    assert con_token(cliente).get('/api/health').status_code == 200


def test_otro_host_se_rechaza_aunque_traiga_el_token(cliente):
    """DNS rebinding: un dominio ajeno que resuelve a 127.0.0.1 sería, para el
    navegador, del mismo origen que su propia página."""
    cliente.application.config['ESCRITORIO_HOST'] = '127.0.0.1:5123'
    con_token(cliente)

    assert cliente.get('/api/health', headers={'Host': 'malo.example'}).status_code == 403
    cliente.set_cookie('escritorio', TOKEN, domain='127.0.0.1')
    assert cliente.get('/api/health', headers={'Host': '127.0.0.1:5123'}).status_code == 200


def test_sin_cors(cliente):
    """Con CORS abierto, cualquier web podría leer las respuestas."""
    respuesta = con_token(cliente).get('/api/health', headers={'Origin': 'https://malo.example'})
    assert 'Access-Control-Allow-Origin' not in respuesta.headers


def test_las_rutas_de_angular_devuelven_index(cliente):
    respuesta = con_token(cliente).get('/herramientas/unir-pdf')
    assert respuesta.status_code == 200
    assert b'app-root' in respuesta.data


def test_los_modulos_van_como_javascript(cliente):
    """Sin esto el worker de pdf.js llega con otro tipo y el navegador lo
    rechaza: es lo mismo que arregla `nginx.conf` para `.mjs`."""
    con_token(cliente)
    for ruta in ('/pdf.worker.min.mjs', '/main.js'):
        respuesta = cliente.get(ruta)
        assert respuesta.status_code == 200
        assert respuesta.mimetype == 'text/javascript'


def test_una_ruta_de_api_que_no_existe_no_devuelve_la_pagina(cliente):
    """Si cayera en el comodín, el frontend recibiría HTML donde espera JSON."""
    assert con_token(cliente).get('/api/no-existe').status_code == 404


def test_sin_token_es_el_servicio_web_de_siempre(entorno, monkeypatch):
    monkeypatch.delenv('ESCRITORIO_TOKEN', raising=False)
    entorno()
    import app as modulo
    cliente = modulo.create_app('web').test_client()

    assert cliente.get('/api/health').status_code == 200
    assert cliente.get('/').status_code == 404


@pytest.fixture(autouse=True)
def sin_rutas_explicitas(monkeypatch):
    """La CI de Windows pone `RUTA_SOFFICE`: aquí se prueba lo que pasa sin ella."""
    for nombre in list(os.environ):
        if nombre.startswith('RUTA_'):
            monkeypatch.delenv(nombre)


def test_programas_de_python_en_el_paquete(monkeypatch):
    """PyInstaller no trae los scripts de consola: se llama al propio backend."""
    import sys

    from api import conversion

    monkeypatch.setattr(sys, 'frozen', True, raising=False)
    monkeypatch.setattr(sys, 'executable', r'C:\app\backend.exe')

    assert conversion.resolver(['ocrmypdf', '-l', 'spa', 'a.pdf', 'b.pdf']) == [
        r'C:\app\backend.exe', '--programa', 'ocrmypdf', '-l', 'spa', 'a.pdf', 'b.pdf']
    assert conversion.resolver(['pdf-a-word', 'a.pdf', 'a.docx']) == [
        r'C:\app\backend.exe', '--programa', 'pdf-a-word', 'a.pdf', 'a.docx']
    assert conversion.resolver(['soffice', '--headless']) == ['soffice', '--headless']


def test_fuera_del_paquete_la_orden_no_cambia(monkeypatch):
    """Es lo que garantiza que el escritorio no le cuesta nada a la web."""
    import sys

    from api import conversion

    monkeypatch.delattr(sys, 'frozen', raising=False)
    monkeypatch.setattr(os, 'name', 'posix')
    for orden in (['ocrmypdf', 'a'], ['pdf2docx', 'convert'], ['gs', '-q'], ['soffice']):
        assert conversion.resolver(orden) == orden
    orden = conversion.resolver(['pdf-a-word', 'a.pdf', 'a.docx'])
    assert orden[0] == sys.executable
    # Con `os.path`: `pathlib` mira `os.name`, que esta prueba acaba de cambiar.
    assert os.path.isfile(orden[1]) and os.path.basename(orden[1]) == 'escritorio.py'
    assert orden[2:] == ['--programa', 'pdf-a-word', 'a.pdf', 'a.docx']


def test_ghostscript_se_llama_distinto_en_windows(monkeypatch):
    import sys

    from api import conversion

    monkeypatch.delattr(sys, 'frozen', raising=False)
    monkeypatch.setattr(os, 'name', 'nt')
    assert conversion.resolver(['gs', '-q']) == ['gswin64c', '-q']


@pytest.mark.parametrize('nombre,codigo,esperado', [
    ('nt', 0xE06D7363, True),
    ('posix', -11, True),
    ('posix', 1, False),
    ('posix', 0xC0000005, False),
    ('nt', 0xC0000005, True),
    ('nt', 0xC0000017, True),
    ('nt', 1, False),
])
def test_un_fallo_nativo_se_reconoce_en_las_dos_plataformas(monkeypatch, nombre, codigo, esperado):
    """En Windows un proceso que revienta no sale con código negativo sino con
    el de la excepción nativa; los dos tienen que acabar en el mismo 413."""
    from api import conversion

    monkeypatch.setattr(os, 'name', nombre)
    assert conversion.murio_por_fallo(codigo) is esperado


def test_una_ruta_explicita_gana(monkeypatch):
    """LibreOffice no puede ir en el PATH: trae su propio `python.exe`."""
    from api import conversion

    monkeypatch.setenv('RUTA_SOFFICE', r'C:\LibreOffice\program\soffice.exe')
    assert conversion.resolver(['soffice', '--headless']) == [
        r'C:\LibreOffice\program\soffice.exe', '--headless']


def test_el_vendor_dice_donde_esta_cada_programa(monkeypatch, tmp_path):
    """Lo que Tauri no tiene que saber: el backend se configura solo."""
    import escritorio

    # Puestas y quitadas con monkeypatch para que las restaure al acabar: si
    # no, `usar_vendor` las dejaría puestas para el resto de la batería.
    for nombre in ('TESSDATA_PREFIX', 'WEASYPRINT_DLL_DIRECTORIES', 'FONTCONFIG_FILE',
                   'RUTA_SOFFICE', 'RUTA_GS', 'PATH_PROGRAMAS'):
        monkeypatch.setenv(nombre, '-')
        monkeypatch.delenv(nombre)
    monkeypatch.setenv('PATH', 'sistema')
    vendor = str(tmp_path)

    escritorio.usar_vendor(vendor)

    assert os.environ['PATH'] == 'sistema', \
        'Tesseract trae sus propias DLL de GTK y taparían las de WeasyPrint'
    assert os.environ['PATH_PROGRAMAS'].split(os.pathsep) == [
        os.path.join(vendor, 'tesseract'), os.path.join(vendor, 'gs', 'bin')]
    assert os.environ['RUTA_GS'] == os.path.join(vendor, 'gs', 'bin', 'gswin64c.exe')
    assert os.environ['RUTA_SOFFICE'].endswith(os.path.join('libreoffice', 'program', 'soffice.exe'))
    assert os.environ['TESSDATA_PREFIX'] == os.path.join(vendor, 'tesseract', 'tessdata')
    # Fontconfig busca su configuración solo, junto a su DLL: una variable
    # puesta desde Python no le llega en Windows (ver `usar_vendor`).
    assert 'FONTCONFIG_FILE' not in os.environ


def test_los_programas_reciben_su_path_y_el_backend_no(monkeypatch):
    from api import conversion

    monkeypatch.setenv('PATH', 'sistema')
    monkeypatch.delenv('PATH_PROGRAMAS', raising=False)
    assert conversion.entorno_de_programas() is None, 'la web no cambia'

    monkeypatch.setenv('PATH_PROGRAMAS', 'tesseract')
    entorno = conversion.entorno_de_programas()
    assert entorno['PATH'] == os.pathsep.join(['tesseract', 'sistema'])
    assert os.environ['PATH'] == 'sistema'


def test_al_arrancar_se_borran_las_sesiones_anteriores_y_nada_mas(entorno):
    """Lo que quede es de una ventana ya cerrada. Pero `UPLOAD_ROOT` se puede
    cambiar, y lo que no tenga forma de sesión no lo ha creado la aplicación."""
    config, modulo_storage = entorno()
    import escritorio
    from flask import Flask

    raiz = modulo_storage.storage.root
    anterior = os.path.join(raiz, 'b' * 32)
    ajeno = os.path.join(raiz, 'mis-documentos')
    os.makedirs(anterior)
    os.makedirs(ajeno)

    aplicacion = Flask(__name__)
    aplicacion.config['PLAZO_AL_CERRAR'] = True
    assert escritorio.preparar_sesiones_anteriores(aplicacion) == 1
    assert not os.path.exists(anterior)
    assert os.path.isdir(ajeno)


def test_recupera_una_sesion_vigente_en_una_sola_ventana_y_conserva_los_archivos(cliente):
    import escritorio
    from storage import storage
    from tests.conftest import subida

    ruta = '/api/escritorio/sesiones-anteriores'
    assert cliente.get(ruta).status_code == 403
    con_token(cliente)
    assert cliente.post('/api/escritorio/plazo', json={'plazo': 'horas_2'}).status_code == 200
    expirada, solo_archivos, primera, segunda, ocupada = ('b' * 32, 'c' * 32, 'd' * 32, 'e' * 32, 'f' * 32)
    for sesion in (SESION, expirada):
        alta = cliente.put('/api/session/trabajos/' + '1' * 32, headers={'X-Session-Id': sesion},
                           json={'herramienta': 'PDF a imagen'})
        assert alta.status_code == 204
    original = storage.save_upload(SESION, subida(b'original'))
    storage.save_upload(solo_archivos, subida(b'sin trabajo'))
    antigua = time.time() - 3 * 3600
    os.utime(storage.session_dir(expirada, create=False), (antigua, antigua))
    assert escritorio.preparar_sesiones_anteriores(cliente.application) == 2
    assert not Path(storage.session_dir(expirada, create=False)).exists()
    assert not Path(storage.session_dir(solo_archivos, create=False)).exists()

    actividad = os.path.getmtime(storage.session_dir(SESION, create=False))
    respuesta = cliente.get(ruta, headers={'X-Session-Id': primera})
    [anterior] = respuesta.json['sesiones']
    assert anterior['id'] == SESION and anterior['trabajos'] == 1
    assert respuesta.headers['Cache-Control'] == 'no-store'
    assert os.path.getmtime(storage.session_dir(SESION, create=False)) == actividad
    destino = f'{ruta}/{SESION}/abrir'
    ajeno = storage.save_upload(ocupada, subida(b'en la otra ventana'))
    assert cliente.post(destino, headers={'X-Session-Id': ocupada}).status_code == 409
    assert cliente.post(destino, headers={'X-Session-Id': primera}).json == {'id': SESION}
    assert cliente.post(destino, headers={'X-Session-Id': primera}).json == {'id': SESION}
    assert cliente.post(destino, headers={'X-Session-Id': segunda}).status_code == 404
    assert cliente.get(ruta, headers={'X-Session-Id': segunda}).json == {'sesiones': []}
    # El identificador se adopta en el cliente y el espacio de la otra ventana queda aparte.
    historial = cliente.get('/api/session/trabajos', headers={'X-Session-Id': SESION}).json
    assert historial['trabajos'][0]['herramienta'] == 'PDF a imagen'
    assert Path(storage.path_of(SESION, original.id)).read_bytes() == b'original'
    assert Path(storage.path_of(ocupada, ajeno.id)).read_bytes() == b'en la otra ventana'


def test_en_la_aplicacion_los_mensajes_no_hablan_de_servidor(monkeypatch):
    """Sin memoria, en la aplicación la solución es cerrar programas, no subir
    el tope de un servidor que no existe."""
    import sys

    import flask

    import config
    from api import conversion
    from errors import ApiError

    monkeypatch.setattr(config, 'ESCRITORIO_TOKEN', 'x')
    with flask.Flask(__name__).app_context():
        with pytest.raises(ApiError) as fallo:
            conversion.ejecutar(
                [sys.executable, '-c', 'import faulthandler; faulthandler._read_null()'],
                10, 'programa', 'no disponible', 'La conversión')

    assert fallo.value.status == 413
    assert 'servidor' not in fallo.value.message
    assert 'cierra otros programas' in fallo.value.message


def test_espacio_y_liberar_solo_existen_en_la_aplicacion(entorno, monkeypatch):
    """En la web, cuánto ocupan las sesiones de los demás no es asunto de nadie."""
    monkeypatch.delenv('ESCRITORIO_TOKEN', raising=False)
    entorno()
    import app as modulo
    cliente = modulo.create_app('web').test_client()

    assert cliente.get('/api/escritorio/espacio').status_code == 404
    assert cliente.post('/api/escritorio/liberar').status_code in (404, 405)
    assert cliente.post('/api/escritorio/plazo', json={'plazo': 'dia_1'}).status_code in (404, 405)


def test_liberar_no_toca_la_propia_ni_las_activas(cliente, monkeypatch, tmp_path):
    """Con varias ventanas, la de al lado puede estar a mitad de algo."""
    import time

    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path / 'datos'))

    from storage import storage

    def sesion(nombre, hace_segundos):
        ruta = os.path.join(storage.root, nombre)
        os.makedirs(ruta)
        with open(os.path.join(ruta, 'a.bin'), 'wb') as archivo:
            archivo.write(b'x' * 1000)
        visto = time.time() - hace_segundos
        os.utime(ruta, (visto, visto))
        return ruta

    propia = sesion('a' * 32, 3600)
    activa = sesion('c' * 32, 10)
    vieja = sesion('d' * 32, 3600)
    con_token(cliente)

    antes = cliente.get('/api/escritorio/espacio').get_json()
    assert antes == {'ocupado': 3000, 'sesiones': 3, 'actualizacion': 0}

    despues = cliente.post('/api/escritorio/liberar', headers={'X-Session-Id': 'a' * 32}).get_json()
    assert despues == {'liberado': 1000, 'ocupado': 2000, 'sesiones': 2, 'actualizacion': 0}
    assert os.path.isdir(propia) and os.path.isdir(activa) and not os.path.exists(vieja)


def test_espacio_cuenta_lo_que_deje_una_actualizacion(cliente, monkeypatch, tmp_path):
    """La aplicación la borra al arrancar; si algo se queda, tiene que verse."""
    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path / 'datos'))
    resto = tmp_path / 'datos' / 'merge-pdf' / 'actualizacion' / '0.2.5-1234' / 'nuevos'
    resto.mkdir(parents=True)
    (resto / 'a.bin').write_bytes(b'x' * 500)
    con_token(cliente)

    assert cliente.get('/api/escritorio/espacio').get_json()['actualizacion'] == 500


def test_el_plazo_de_serie_es_al_cerrar_la_aplicacion(cliente):
    """Sin hora que dar: lo que los borra es volver a abrirla. Los 7 días son la red."""
    from storage import storage

    datos = con_token(cliente).get('/api/session/uso', headers={'X-Session-Id': SESION}).get_json()
    assert datos['al_cerrar'] is True
    assert datos['plazo'] == storage.ttl_seconds == 7 * 24 * 3600


def test_el_plazo_elegido_llega_al_arrancar_y_uno_raro_es_el_de_serie(entorno, monkeypatch):
    import escritorio
    from flask import Flask

    entorno(ESCRITORIO_TOKEN=TOKEN)
    from storage import storage
    for nombre, segundos, al_cerrar in (('horas_2', 7200, False), ('dia_1', 86400, False),
                                        ('otro', 7 * 24 * 3600, True)):
        monkeypatch.setenv('ESCRITORIO_PLAZO', nombre)
        aplicacion = Flask(__name__)
        escritorio.registrar_rutas(aplicacion)
        assert storage.ttl_seconds == segundos, nombre
        assert aplicacion.config['PLAZO_AL_CERRAR'] is al_cerrar


def test_los_plazos_son_los_mismos_en_el_backend_en_rust_y_en_la_pagina():
    """Los minutos sólo los sabe el backend, pero los nombres viajan: Rust sólo
    guarda los que conoce y la página los ofrece. Si uno se desalinea, el ajuste
    se pierde en silencio al recortarlo."""
    import re
    from pathlib import Path

    import escritorio

    raiz = Path(__file__).resolve().parents[2]
    elegibles = set(escritorio.PLAZOS) - {escritorio.PLAZO_DE_SERIE}
    rust = (raiz / 'escritorio/src-tauri/src/ajustes.rs').read_text(encoding='utf-8')
    pagina = (raiz / 'frontend/src/app/core/ajustes-escritorio.ts').read_text(encoding='utf-8')
    en_rust = re.search(r'pub const PLAZOS: \[&str; \d+\] = \[([^\]]*)\]', rust).group(1)
    en_pagina = re.search(r"export type Plazo = ([^;]*);", pagina).group(1)
    assert set(re.findall(r'"(\w+)"', en_rust)) == elegibles
    assert set(re.findall(r"'(\w+)'", en_pagina)) == elegibles


def test_cambiar_el_plazo_se_nota_al_momento(cliente):
    """Sin reiniciar: la hora de borrado que se enseña es la del plazo nuevo."""
    con_token(cliente)
    cabeceras = {'X-Session-Id': SESION}
    cliente.post('/api/files', headers=cabeceras, data={'files': (io.BytesIO(b'hola'), 'a.txt')},
                 content_type='multipart/form-data')
    antes = cliente.get('/api/session/uso', headers=cabeceras).get_json()

    respuesta = cliente.post('/api/escritorio/plazo', json={'plazo': 'horas_2'})
    assert respuesta.get_json() == {'plazo': 'horas_2'}
    despues = cliente.get('/api/session/uso', headers=cabeceras).get_json()
    assert despues['al_cerrar'] is False and despues['plazo'] == 7200
    assert despues['caduca'] == pytest.approx(antes['caduca'] - (7 * 24 - 2) * 3600, abs=5)

    assert cliente.post('/api/escritorio/plazo', json={'plazo': '5 minutos'}).status_code == 400
    assert cliente.post('/api/escritorio/plazo', json={}).status_code == 400


def test_lo_que_lanza_ocrmypdf_no_hereda_entrada_ni_salida():
    """WinError 6 al lanzar Ghostscript desde ocrmypdf empaquetado: con entrada
    y salida nulas explícitas no hay descriptores heredados que duplicar."""
    import subprocess

    import escritorio

    assert escritorio.sin_heredar({'stderr': subprocess.PIPE}) == {
        'stdin': subprocess.DEVNULL, 'stdout': subprocess.DEVNULL, 'stderr': subprocess.PIPE}
    # Lo que ya se dice no se toca.
    assert escritorio.sin_heredar({'stdout': subprocess.PIPE})['stdout'] == subprocess.PIPE
    assert escritorio.sin_heredar({'stdin': None})['stdin'] == subprocess.DEVNULL


def test_waitress_deja_que_sea_flask_quien_rechace_lo_demasiado_grande():
    """Con el mismo tope, waitress corta la conexión y la página sólo ve un error de red."""
    import escritorio

    assert escritorio.tope_de_waitress(100 * 1024 ** 2) > 100 * 1024 ** 2 * 3
    assert escritorio.tope_de_waitress(8 * 1024 ** 3) == 32 * 1024 ** 3


# --- El reparto: el puerto se abre antes de cargar las herramientas ---------

def _app_que_dice(nombre, ruta):
    from flask import Flask

    app = Flask(nombre)
    app.add_url_rule(ruta, nombre, lambda **_: nombre)
    return app


def test_el_reparto_manda_las_herramientas_a_su_aplicacion_y_lo_demas_a_web():
    """Como nginx en la web: sólo `/api/tools/` va a las herramientas."""
    from werkzeug.test import Client

    import escritorio

    reparto = escritorio.Reparto(_app_que_dice('web', '/<path:_r>'))
    reparto.cargar(lambda: _app_que_dice('herramientas', '/api/tools/<path:_r>'), None)
    cliente = Client(reparto)

    assert cliente.get('/api/tools/unir-pdf').text == 'herramientas'
    assert cliente.get('/api/session/uso').text == 'web'
    assert cliente.get('/api/toolsx').text == 'web'
    assert cliente.get('/visor').text == 'web'


def test_una_herramienta_pedida_antes_de_tiempo_espera_a_que_carguen():
    import threading

    from werkzeug.test import Client

    import escritorio

    reparto = escritorio.Reparto(_app_que_dice('web', '/<path:_r>'))
    soltar = threading.Event()

    def crear():
        soltar.wait(5)
        return _app_que_dice('herramientas', '/api/tools/<path:_r>')

    threading.Thread(target=reparto.cargar, args=(crear, None), daemon=True).start()
    cliente = Client(reparto)
    respuestas = []
    peticion = threading.Thread(target=lambda: respuestas.append(cliente.get('/api/tools/x').text))
    peticion.start()

    # Mientras cargan, lo demás contesta y la herramienta sigue esperando.
    assert cliente.get('/visor').text == 'web'
    peticion.join(0.2)
    assert respuestas == []

    soltar.set()
    peticion.join(5)
    assert respuestas == ['herramientas']


def test_las_herramientas_heredan_el_host_que_se_exige():
    import escritorio

    web = _app_que_dice('web', '/')
    web.config['ESCRITORIO_HOST'] = '127.0.0.1:1234'
    reparto = escritorio.Reparto(web)
    reparto.cargar(lambda: _app_que_dice('herramientas', '/api/tools/x'), None)

    assert reparto.herramientas.config['ESCRITORIO_HOST'] == '127.0.0.1:1234'


def test_si_las_herramientas_no_cargan_se_dice_y_sigue_haciendo_falta_el_token(entorno):
    """Un DLL que falta en el paquete: antes el backend no arrancaba y se veía
    en la pantalla de arranque; ahora arranca, y cada herramienta dice dónde
    mirar. Y ese mensaje no lo recibe quien no trae el token."""
    from werkzeug.test import Client

    import escritorio

    entorno(ESCRITORIO_TOKEN=TOKEN)

    def crear():
        raise ImportError('DLL load failed while importing _mupdf')

    reparto = escritorio.Reparto(_app_que_dice('web', '/<path:_r>'))
    reparto.cargar(crear, escritorio.crear_sin_herramientas)
    cliente = Client(reparto)

    assert cliente.post('/api/tools/unir-pdf', json={}).status_code == 403

    cliente.set_cookie('escritorio', TOKEN, domain='localhost')
    respuesta = cliente.post('/api/tools/unir-pdf', json={})
    assert respuesta.status_code == 500
    assert 'backend.log' in respuesta.json['error']
    assert cliente.get('/visor').text == 'web'


def test_con_las_aplicaciones_de_verdad_el_token_se_exige_en_las_dos(entorno, tmp_path):
    from werkzeug.test import Client

    import escritorio

    frontend = tmp_path / 'frontend'
    frontend.mkdir()
    (frontend / 'index.html').write_text('<app-root></app-root>')
    entorno(ESCRITORIO_TOKEN=TOKEN, ESCRITORIO_FRONTEND=str(frontend))
    import app as modulo

    reparto = escritorio.Reparto(modulo.create_app('web'))
    reparto.cargar(lambda: modulo.create_app('pesados'), escritorio.crear_sin_herramientas)
    cliente = Client(reparto)
    cabeceras = {'X-Session-Id': SESION}

    assert cliente.post('/api/tools/unir-pdf', json={'file_ids': []}, headers=cabeceras).status_code == 403
    assert cliente.get('/api/escritorio/espacio').status_code == 403

    cliente.set_cookie('escritorio', TOKEN, domain='localhost')
    # Llega a la herramienta, que se queja de lo que le falta, no de quién es.
    respuesta = cliente.post('/api/tools/unir-pdf', json={'file_ids': []}, headers=cabeceras)
    assert respuesta.status_code == 400
    assert cliente.get('/api/escritorio/espacio').status_code == 200
    # «Espacio» es de `web`: en la de las herramientas no está.
    assert '/api/escritorio/espacio' not in {r.rule for r in reparto.herramientas.url_map.iter_rules()}


# --- El puerto: el mismo en cada arranque ------------------------------------

def test_el_puerto_es_el_mismo_para_un_usuario_y_otro_para_otro():
    """Lo que la página guarda en el navegador va por origen, puerto incluido:
    con uno distinto en cada arranque, se perdía al cerrar."""
    import escritorio

    puerto = escritorio.puerto_preferido('w11')
    assert puerto == escritorio.puerto_preferido('W11')
    assert puerto != escritorio.puerto_preferido('otra')
    # Fuera del rango dinámico de Windows, donde chocaría con las salientes.
    assert escritorio.PRIMER_PUERTO <= puerto < 49152


def test_el_socket_se_abre_en_el_puerto_pedido():
    import escritorio

    libre = escritorio.abrir_socket(0)
    numero = libre.getsockname()[1]
    libre.close()

    conector = escritorio.abrir_socket(numero)
    try:
        assert conector.getsockname() == ('127.0.0.1', numero)
    finally:
        conector.close()


def test_con_el_puerto_ocupado_se_abre_otro_y_no_se_comparte():
    """En Windows, con `SO_REUSEADDR` el segundo se abriría encima del primero y
    se repartirían las conexiones: el ocupado tiene que dar error y caer a otro."""
    import socket

    import escritorio

    ocupado = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    ocupado.bind(('127.0.0.1', 0))
    ocupado.listen()
    numero = ocupado.getsockname()[1]
    try:
        conector = escritorio.abrir_socket(numero)
        try:
            assert conector.getsockname()[1] != numero
        finally:
            conector.close()
    finally:
        ocupado.close()


def test_waitress_sirve_con_el_socket_ya_abierto():
    """Y no lo vuelve a abrir: el puerto que dice es el del socket.

    waitress sólo lo instala la aplicación (`requirements-escritorio.txt`): en
    la CI de Linux se salta, y la de Windows lo pasa."""
    create_server = pytest.importorskip('waitress').create_server

    import escritorio

    conector = escritorio.abrir_socket(0)
    numero = conector.getsockname()[1]
    servidor = create_server(lambda entorno, empezar: [], sockets=[conector], threads=1)
    try:
        assert int(servidor.effective_port) == numero
    finally:
        servidor.close()


def test_las_familias_genericas_de_windows_son_las_del_contenedor():
    """Sin alias, fontconfig daba a cualquier familia que no tuviera la primera
    letra de la carpeta, Charis SIL: un HTML en sans-serif o Arial salía con
    remates en la aplicación de Windows."""
    import re
    from pathlib import Path
    script = Path(__file__).resolve().parents[2] / 'escritorio/scripts/traer-dependencias.ps1'
    alias = dict(re.findall(r'<alias binding="strong">\s*<family>([^<]+)</family>\s*'
                            r'<prefer><family>([^<]+)</family></prefer>', script.read_text(encoding='utf-8')))
    assert alias['sans-serif'] == alias['Arial'] == alias['Helvetica'] == 'DejaVu Sans'
    assert alias['serif'] == alias['Times New Roman'] == 'DejaVu Serif'
    assert alias['monospace'] == alias['Courier New'] == 'DejaVu Sans Mono'
