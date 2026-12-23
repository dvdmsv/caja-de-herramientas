"""Arranque de la aplicación de escritorio (Windows).

Es otro modo de arrancar el mismo backend, no otro backend: registra todo en un
proceso (`SERVICIO=todo`), como `python app.py`, y además sirve el Angular
compilado para que la ventana de Tauri lo cargue del mismo origen. Así las rutas
relativas `/api/...` del frontend siguen valiendo tal cual y no hace falta CORS.

Quien lo lanza es el envoltorio de Tauri (`escritorio/src-tauri`), que le pasa
el token y lee por la salida estándar la línea ``LISTO <puerto>``. También se
puede lanzar a mano para desarrollar: sin token, se inventa uno y escribe la URL
completa.

**Lo que cambia respecto a la web, y por qué:**

- **Un servidor en 127.0.0.1 no es privado.** Cualquier página abierta en el
  navegador del usuario puede mandarle peticiones, y cualquier programa del
  equipo también. Por eso todo exige el token (`proteger`), que llega una vez en
  la URL y desde ahí va en una cookie `SameSite=Strict`, y por eso se rechaza
  cualquier `Host` que no sea el nuestro: sin eso, una web con un dominio que
  resuelva a 127.0.0.1 (*DNS rebinding*) hablaría con el backend como si fuera
  del mismo origen.
- **waitress y no gunicorn**, que no funciona en Windows. Con un solo usuario no
  hace falta el reparto en procesos desechables de producción: lo que protegía
  a unos usuarios de otros aquí no tiene a quién proteger.
- **`--programa`**: el paquete de PyInstaller no trae los scripts de consola de
  ocrmypdf y pdf2docx, así que `api/conversion.py` llama a este mismo ejecutable
  para arrancarlos (ver `conversion.resolver`).
- **El puerto se abre antes de cargar las herramientas** (`Reparto`). Lo que
  dura la pantalla de arranque es lo que tarda en salir `LISTO`, y cargarlo todo
  antes —PyMuPDF, WeasyPrint, numpy, pyHanko…— era casi todo ese tiempo: medido
  en Linux, 0,15 s la parte `web` frente a 1,6–2,7 s todo, y en Windows en frío
  bastante más, porque el antivirus revisa cada DLL al cargarla. Así la página se
  descarga y arranca mientras las herramientas cargan detrás.
- **El puerto es siempre el mismo para cada usuario** (`puerto_preferido`). Lo
  que la página guarda en el navegador va por origen, puerto incluido: con uno
  aleatorio en cada arranque, «Usadas hace poco», la memoria del visor, el tema
  y las favoritas se perdían al cerrar. En la VM había 22 orígenes distintos.
"""
import getpass
import hmac
import importlib
import logging
import mimetypes
import multiprocessing
import os
import secrets
import socket
import sys
import threading
import time
import zlib

COOKIE = 'escritorio'
PARAMETRO = 't'


def carpeta_de_datos() -> str:
    """Dónde viven las subidas: `%LOCALAPPDATA%` en Windows, que es del usuario
    y no se sincroniza con OneDrive como sí haría la carpeta de Documentos."""
    base = os.environ.get('LOCALAPPDATA') or os.path.expanduser('~/.local/share')
    return os.path.join(base, 'merge-pdf')


def carpeta_del_frontend() -> str:
    """El Angular compilado: dentro del paquete, o el `dist` al desarrollar."""
    if os.environ.get('ESCRITORIO_FRONTEND'):
        return os.environ['ESCRITORIO_FRONTEND']
    if getattr(sys, 'frozen', False):
        return os.path.join(sys._MEIPASS, 'frontend')
    return os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        '..', 'frontend', 'dist', 'merge-pdf', 'browser')


def carpeta_vendor() -> str | None:
    """Los programas externos que van en el instalador (`traer-dependencias.ps1`).

    Instalado, queda al lado de la carpeta del backend:
    `resources/backend/merge-pdf-backend.exe` y `resources/vendor/`. Fuera del
    paquete no hay vendor salvo que se diga con `ESCRITORIO_VENDOR`, y entonces
    se usan los programas del sistema, como en `python app.py`.
    """
    if os.environ.get('ESCRITORIO_VENDOR'):
        return os.path.abspath(os.environ['ESCRITORIO_VENDOR'])
    if getattr(sys, 'frozen', False):
        junto = os.path.join(os.path.dirname(sys.executable), '..', 'vendor')
        if os.path.isdir(junto):
            return os.path.abspath(junto)
    return None


def usar_vendor(vendor: str) -> None:
    """Le dice a cada programa externo dónde está lo suyo.

    - **Tesseract y Ghostscript no van en el PATH del backend.** Tesseract trae
      sus propias copias de las bibliotecas de GTK (libgobject, libharfbuzz,
      libcairo…), y WeasyPrint busca las suyas por nombre en el PATH: con la
      carpeta de Tesseract delante cargaba su libgobject, que fuera de esa
      carpeta no encuentra sus dependencias, y el backend no arrancaba. Van en
      `PATH_PROGRAMAS`, que `conversion.ejecutar` antepone sólo en el entorno de
      los programas que lanza: ocrmypdf los busca por nombre.
    - Ghostscript, cuando se llama directamente, con su ruta (`RUTA_GS`).
    - LibreOffice tampoco va en el PATH, ni en el de los hijos: su carpeta
      `program` trae un `python.exe` propio. Se usa `RUTA_SOFFICE`.
    - WeasyPrint lee `WEASYPRINT_DLL_DIRECTORIES` al importarse.
    - **Fontconfig no se configura aquí**: su `fonts.conf` va en
      `vendor/gtk/etc/fonts/`, donde lo busca solo (`traer-dependencias.ps1`).
      Una `FONTCONFIG_FILE` puesta desde aquí no le llega: su DLL es de msvcrt
      y Python de ucrt, y cada CRT tiene su copia del entorno. Estuvo así, y
      «Markdown a PDF» salía con las letras de Windows.

    Con `setdefault`: quien lance el backend puede señalar otra cosa a propósito.
    """
    tesseract = os.path.join(vendor, 'tesseract')
    gs = os.path.join(vendor, 'gs', 'bin')
    os.environ.setdefault('PATH_PROGRAMAS', os.pathsep.join([tesseract, gs]))
    os.environ.setdefault('RUTA_GS', os.path.join(gs, 'gswin64c.exe'))
    os.environ.setdefault('TESSDATA_PREFIX', os.path.join(tesseract, 'tessdata'))
    os.environ.setdefault('RUTA_SOFFICE',
                          os.path.join(vendor, 'libreoffice', 'program', 'soffice.exe'))
    os.environ.setdefault('WEASYPRINT_DLL_DIRECTORIES', os.path.join(vendor, 'gtk', 'bin'))


# Las que abre WeasyPrint (weasyprint/text/ffi.py), en orden de dependencia.
DLLS_DE_WEASYPRINT = ('libgobject-2.0-0.dll', 'libharfbuzz-0.dll', 'libfontconfig-1.dll',
                      'libpango-1.0-0.dll', 'libpangoft2-1.0-0.dll',
                      'libharfbuzz-subset-0.dll')
_precargadas = []  # que no las libere el recolector


def precargar_gtk(carpeta: str) -> None:
    """Carga las DLL de Pango por su ruta antes de que WeasyPrint las pida.

    WeasyPrint las abre **por nombre** con cffi, y en el paquete de PyInstaller
    eso falla (0x7e): su arranque cambia el orden de búsqueda de DLL de Windows,
    y la carpeta que WeasyPrint añade con `add_dll_directory` sólo cuenta si la
    carga lo pide expresamente, y la de cffi no lo hace. Cargándolas aquí por su
    ruta, con `LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR`, sus dependencias se buscan
    primero en su propia carpeta; y cuando WeasyPrint las pida por nombre,
    Windows le da las que ya están cargadas.

    Eso último importa también por otra razón: el paquete de Python trae su
    propio `libffi-8.dll`, con el mismo nombre que el de MSYS2 que usa gobject.
    """
    import ctypes

    buscar_en_su_carpeta = 0x00000100 | 0x00001000  # DLL_LOAD_DIR | DEFAULT_DIRS
    for nombre in DLLS_DE_WEASYPRINT:
        ruta = os.path.join(carpeta, nombre)
        if os.path.isfile(ruta):
            _precargadas.append(ctypes.WinDLL(ruta, winmode=buscar_en_su_carpeta))


def proteger(app, token: str) -> None:
    """Que sólo la ventana de la aplicación pueda hablar con el backend.

    El `Host` permitido lo pone `main()` en `ESCRITORIO_HOST` cuando ya sabe el
    puerto; sin él (en los tests) no se comprueba.
    """
    from flask import abort, redirect, request

    @app.before_request
    def exigir_el_token():
        esperado = app.config.get('ESCRITORIO_HOST')
        if esperado and request.host != esperado:
            abort(403)

        # La primera carga trae el token en la URL: se cambia por la cookie y se
        # redirige a la URL limpia, para que no quede en el historial ni en lo
        # que el usuario copie de la barra.
        en_url = request.args.get(PARAMETRO, '')
        if en_url and hmac.compare_digest(en_url, token):
            argumentos = request.args.to_dict(flat=False)
            argumentos.pop(PARAMETRO)
            from urllib.parse import urlencode
            limpia = request.path + ('?' + urlencode(argumentos, doseq=True) if argumentos else '')
            respuesta = redirect(limpia)
            respuesta.set_cookie(COOKIE, token, httponly=True, samesite='Strict')
            return respuesta

        if not hmac.compare_digest(request.cookies.get(COOKIE, ''), token):
            abort(403)


# Cuándo se borran los archivos de trabajo, en minutos sin subir ni generar
# nada (Ajustes → Espacio). La aplicación sólo dice el nombre (`ESCRITORIO_PLAZO`
# al arrancar, `/api/escritorio/plazo` al cambiarlo): los minutos se saben aquí.
#
# «Al cerrar» borra las sesiones al volver a abrir. Los 7 días son sólo una
# red para una aplicación que se queda abierta semanas. Los plazos por
# inactividad conservan también los trabajos al reiniciar, hasta su caducidad.
PLAZOS = {'al_cerrar': 7 * 24 * 60, 'horas_2': 2 * 60, 'dia_1': 24 * 60}
PLAZO_DE_SERIE = 'al_cerrar'


def aplicar_plazo(app, nombre: str | None) -> str:
    """Pone el plazo en marcha **ya**: el recolector y `caducidad()` leen
    `ttl_seconds` en cada pasada. Un nombre que no existe es el de serie."""
    from storage import storage

    if nombre not in PLAZOS:
        nombre = PLAZO_DE_SERIE
    storage.ttl_seconds = PLAZOS[nombre] * 60
    # Para el panel de uso (`api/files.py`): con «al cerrar» no hay hora que dar.
    app.config['PLAZO_AL_CERRAR'] = nombre == 'al_cerrar'
    return nombre


def registrar_rutas(app) -> None:
    """Lo que sólo tiene sentido en la aplicación: la sección «Espacio» de Ajustes.

    Se registra únicamente en modo escritorio (`app.py`, con `ESCRITORIO_TOKEN`),
    detrás de `proteger`: en la web, cuánto ocupan las sesiones de los demás no
    es asunto de nadie, y el plazo es el mismo para todos.
    """
    from flask import jsonify, request

    from api import current_session
    from api.historial_trabajos import resumen_de_trabajos
    from errors import ApiError
    from storage import storage, validate_session_id

    aplicar_plazo(app, os.environ.get('ESCRITORIO_PLAZO'))
    anteriores = app.extensions['sesiones_anteriores'] = {}
    abiertas = {}
    acceso_a_anteriores = threading.Lock()

    def caducidad_anterior(id_):
        if id_ not in anteriores:
            return None
        caduca = storage.caducidad(id_)
        if caduca is None or caduca <= time.time():
            anteriores.pop(id_, None)
            return None
        return caduca

    @app.get('/api/escritorio/sesiones-anteriores')
    def sesiones_anteriores():
        with acceso_a_anteriores:
            sesiones = [{**anteriores[id_], 'id': id_, 'caduca': caduca}
                        for id_ in list(anteriores) if (caduca := caducidad_anterior(id_)) is not None]
        respuesta = jsonify({'sesiones': sorted(sesiones, key=lambda sesion: sesion['inicio'], reverse=True)})
        respuesta.headers['Cache-Control'] = 'no-store'
        return respuesta

    @app.post('/api/escritorio/sesiones-anteriores/<identificador>/abrir')
    def abrir_sesion_anterior(identificador):
        id_ = validate_session_id(identificador)
        actual = current_session()
        with acceso_a_anteriores:
            # Un reintento de la misma ventana tras perder la respuesta obtiene la misma sesión.
            if abiertas.get(id_) != actual:
                if caducidad_anterior(id_) is None:
                    raise ApiError('La sesión anterior ha caducado o ya se abrió en otra ventana.', 404)
                if id_ == actual or storage.tamano_sesion(actual) or resumen_de_trabajos(actual):
                    raise ApiError('Abre una ventana nueva para recuperar la sesión sin mezclarla con la actual.', 409)
                del anteriores[id_]
                abiertas[id_] = actual
            elif (caduca := storage.caducidad(id_)) is None or caduca <= time.time():
                raise ApiError('La sesión anterior ha caducado.', 404)
            respuesta = jsonify({'id': id_})
            respuesta.headers['Cache-Control'] = 'no-store'
            return respuesta

    @app.post('/api/escritorio/plazo')
    def plazo():
        """Cambia cuándo se borran los archivos de trabajo, sin reiniciar.
        Lo guarda para la próxima vez la aplicación (`ajustes.rs`)."""
        nombre = (request.get_json(silent=True) or {}).get('plazo')
        if nombre not in PLAZOS:
            raise ApiError('Ese plazo no existe.', 400)
        return jsonify({'plazo': aplicar_plazo(app, nombre)})

    def resumen() -> dict:
        ocupado, sesiones = storage.resumen()
        return {'ocupado': ocupado, 'sesiones': sesiones, 'actualizacion': tamano_de_la_actualizacion()}

    @app.get('/api/escritorio/espacio')
    def espacio():
        return jsonify(resumen())

    @app.post('/api/escritorio/liberar')
    def liberar():
        """Borra los archivos de trabajo que no están en uso.

        No toca los de la ventana que lo pide ni los de cualquier ventana con
        actividad en los últimos minutos (`SESION_PROTEGIDA_SEGUNDOS`): con
        varias ventanas abiertas, la de al lado puede estar a mitad de algo.
        """
        propia = request.headers.get('X-Session-Id')
        propia = validate_session_id(propia) if propia else None
        liberado = storage.liberar_espacio(float('inf'), excepto=propia)
        return jsonify({'liberado': liberado, **resumen()})


def tamano_de_la_actualizacion() -> int:
    """Lo que ocupa lo que haya dejado una actualización por paquete
    (`escritorio/src-tauri/src/parche.rs`). La aplicación lo borra al arrancar,
    así que casi siempre es cero; si no lo es, que se vea en «Espacio»."""
    total = 0
    for carpeta, _, archivos in os.walk(os.path.join(carpeta_de_datos(), 'actualizacion')):
        for nombre in archivos:
            try:
                total += os.path.getsize(os.path.join(carpeta, nombre))
            except OSError:
                pass
    return total


def servir_frontend(app, carpeta: str) -> None:
    """Lo mismo que hace `frontend/nginx.conf`: el archivo si existe y, si no,
    `index.html`, que es quien resuelve las rutas de Angular."""
    from flask import abort, send_from_directory

    # Windows saca los tipos del registro, y ahí `.js` puede estar como
    # `text/plain` según lo que haya instalado; el navegador rechaza entonces
    # los módulos. Y `.mjs` —el worker de pdf.js— ni siquiera suele estar.
    mimetypes.add_type('text/javascript', '.js')
    mimetypes.add_type('text/javascript', '.mjs')
    mimetypes.add_type('text/css', '.css')
    mimetypes.add_type('font/woff2', '.woff2')

    carpeta = os.path.abspath(carpeta)

    @app.get('/', defaults={'ruta': ''})
    @app.get('/<path:ruta>')
    def frontend(ruta: str):
        if ruta.startswith('api/'):
            abort(404)
        if ruta and os.path.isfile(os.path.join(carpeta, ruta)):
            return send_from_directory(carpeta, ruta)
        return send_from_directory(carpeta, 'index.html')


class Reparto:
    """Lo que en la web hace nginx, dentro del proceso: `/api/tools/` va a la
    aplicación de las herramientas y lo demás a la de `web`.

    La de `web` existe desde el principio y la de las herramientas la crea
    `cargar` en otro hilo, ya con el puerto abierto. Una petición a
    `/api/tools/` que llegue antes espera a que termine, sin plazo: la carga
    acaba o falla, y un plazo sólo convertiría un equipo lento en un error. El
    inicio no llama a `/api/tools/`, así que lo normal es que no espere nadie.
    """

    PREFIJO = '/api/tools/'

    def __init__(self, web):
        self.web = web
        self.herramientas = None
        self.lista = threading.Event()

    def cargar(self, crear, crear_sin_herramientas) -> None:
        """Si la carga falla, las herramientas contestan con un error que dice
        dónde mirar, y el resto de la aplicación sigue funcionando."""
        inicio = time.perf_counter()
        try:
            herramientas = crear()
        except Exception:
            logging.getLogger(__name__).exception('No se han podido cargar las herramientas.')
            herramientas = crear_sin_herramientas()
        else:
            logging.getLogger(__name__).info(
                'Herramientas cargadas en %.1f s.', time.perf_counter() - inicio)
        # Con el puerto ya abierto, el `Host` que hay que exigir ya se sabe.
        herramientas.config['ESCRITORIO_HOST'] = self.web.config.get('ESCRITORIO_HOST')
        self.herramientas = herramientas
        self.lista.set()

    def __call__(self, entorno, empezar):
        if not entorno.get('PATH_INFO', '').startswith(self.PREFIJO):
            return self.web(entorno, empezar)
        self.lista.wait()
        return self.herramientas(entorno, empezar)


def crear_herramientas():
    """La aplicación de las herramientas, con lo que necesitan antes de cargarse."""
    if os.name == 'nt' and carpeta_vendor():
        precargar_gtk(os.environ['WEASYPRINT_DLL_DIRECTORIES'])
    from app import create_app
    return create_app('pesados')


def crear_sin_herramientas():
    """Lo que contesta `/api/tools/` si no han podido cargarse: con el mismo
    token y el mismo `Host` exigidos, y el error con la forma de siempre."""
    from flask import Flask

    from errors import ApiError, register_error_handlers

    app = Flask(__name__)
    proteger(app, os.environ['ESCRITORIO_TOKEN'])
    register_error_handlers(app)

    @app.route('/api/tools/<path:_ruta>', methods=['GET', 'POST'])
    def sin_herramientas(_ruta):
        raise ApiError('Las herramientas no han podido cargarse. El detalle está en '
                       f'el registro, {os.path.join(carpeta_de_datos(), "backend.log")}.', 500)

    return app


def sin_heredar(argumentos: dict) -> dict:
    """Los argumentos de un `Popen` con entrada y salida nulas si no se dicen.

    Cuando ocrmypdf lanza Ghostscript sólo le redirige la salida de errores, y
    para las otras dos `subprocess` pide al sistema las de este proceso y las
    duplica. En Windows, desde el backend empaquetado, eso fallaba a veces con
    «controlador no válido» (WinError 6) y PDF/A u OCR se caían: visto en la CI y
    en una VM limpia, y no siempre. Con una nula explícita no hay nada que
    duplicar. La salida de errores sí se hereda: es donde queda el diagnóstico.
    """
    import subprocess

    for flujo in ('stdin', 'stdout'):
        if argumentos.get(flujo) is None:
            argumentos[flujo] = subprocess.DEVNULL
    return argumentos


def _popen_sin_heredar() -> None:
    """Aplica `sin_heredar` a todo lo que se lance desde este proceso."""
    import subprocess

    original = subprocess.Popen.__init__

    def __init__(self, args, *resto, **argumentos):
        # Sólo cuando se llama con palabras clave, que es como lo hacen ocrmypdf
        # y pdf2docx: con posicionales, `stdin` podría venir ya en `resto`.
        if not resto:
            sin_heredar(argumentos)
        original(self, args, *resto, **argumentos)

    subprocess.Popen.__init__ = __init__


def lanzar_programa(nombre: str, argumentos: list[str]) -> None:
    """Arranca ocrmypdf o pdf2docx como si fuera su script de consola."""
    from api.conversion import PROGRAMAS_DE_PYTHON

    _popen_sin_heredar()
    modulo, funcion = PROGRAMAS_DE_PYTHON[nombre].split(':')
    sys.argv = [nombre, *argumentos]
    resultado = getattr(importlib.import_module(modulo), funcion)()
    sys.exit(resultado)


def preparar_entorno() -> tuple[str, bool]:
    """Los ajustes de escritorio, antes de que nada importe `config`.

    Con `setdefault`: quien lance el backend puede seguir cambiándolos por
    entorno, y los valores por defecto de la web no se tocan.
    """
    datos = carpeta_de_datos()
    # `web` y no `todo`: las herramientas las carga `Reparto` después de abrir
    # el puerto. Y nunca `pesados` en el entorno, aunque sea el papel con el que
    # se cargan: `config.nucleos_por_trabajo` lo lee de aquí, y con él el OCR
    # usaría una parte de los núcleos en vez de todos.
    os.environ['SERVICIO'] = 'web'
    vendor = carpeta_vendor()
    if vendor:
        usar_vendor(vendor)
    os.environ.setdefault('UPLOAD_ROOT', os.path.join(datos, 'uploads'))
    # Los topes de la web reparten un servidor entre muchos; aquí el disco y la
    # memoria son del propio usuario, y un PDF escaneado de 400 MB es normal.
    os.environ.setdefault('MAX_CONTENT_LENGTH_MB', '2048')
    os.environ.setdefault('SESSION_QUOTA_MB', '20480')
    # El plazo de los archivos de trabajo no va aquí: lo elige Ajustes → Espacio
    # y lo pone `registrar_rutas` (`PLAZOS`).
    token = os.environ.get('ESCRITORIO_TOKEN', '').strip()
    if token:
        return token, False
    token = secrets.token_urlsafe(32)
    os.environ['ESCRITORIO_TOKEN'] = token
    return token, True


def preparar_sesiones_anteriores(app) -> int:
    """Ofrece los trabajos vigentes de ventanas cerradas si el plazo es de inactividad."""
    from api.historial_trabajos import resumen_de_trabajos
    from storage import ID_RE, storage

    anteriores = None if app.config['PLAZO_AL_CERRAR'] else app.extensions['sesiones_anteriores']
    borradas = 0
    try:
        with os.scandir(storage.root) as entradas:
            sesiones = [entrada.name for entrada in entradas
                        if ID_RE.fullmatch(entrada.name) and entrada.is_dir(follow_symlinks=False)]
    except FileNotFoundError:
        return 0
    for sesion in sesiones:
        if anteriores is not None:
            caduca = storage.caducidad(sesion)
            if caduca is not None and caduca > time.time() and (trabajos := resumen_de_trabajos(sesion)):
                anteriores[sesion] = trabajos
                continue
        storage.clear_session(sesion)
        borradas += 1
    return borradas


def tope_de_waitress(tope_de_flask: int) -> int:
    """Lo más que acepta waitress, **muy por encima** del tope de Flask.

    Si waitress tiene el mismo tope, corta la conexión al pasarse y la página
    sólo ve un error de red («Failed to fetch»), sin saber por qué. Con margen,
    la petición llega a Flask, que la rechaza con su 413 y el mensaje de
    `errors.py` («Los archivos superan el límite de…»). Visto en la VM al bajar
    el tope desde «Avanzado» en Ajustes. El margen cuesta, como mucho, disco
    temporal del propio equipo: waitress guarda el cuerpo antes de pasarlo.
    """
    return max(4 * tope_de_flask, 16 * 1024 ** 3)


# Fuera de 49152–65535, que es el rango dinámico de Windows: ahí el puerto
# chocaría con las conexiones salientes de cualquier programa.
PRIMER_PUERTO = 30000
PUERTOS = 10000


def puerto_preferido(usuario: str | None = None) -> int:
    """El puerto de este usuario: el mismo en cada arranque.

    Con `crc32` y no con `hash()`, que cambia de un proceso a otro. Sale del
    usuario para que dos personas con sesión abierta en el mismo equipo no se
    disputen uno.
    """
    if usuario is None:
        try:
            usuario = getpass.getuser()
        except Exception:
            usuario = ''
    return PRIMER_PUERTO + zlib.crc32(usuario.lower().encode('utf-8')) % PUERTOS


def abrir_socket(puerto: int) -> socket.socket:
    """El socket del servidor en 127.0.0.1, en `puerto` o, si está ocupado, en
    otro cualquiera.

    Se abre aquí y no en waitress porque waitress pone siempre `SO_REUSEADDR`
    (`wasyncore.set_reuse_addr`), y en Windows eso **deja abrir un puerto que ya
    tiene otro programa**: los dos se repartirían las conexiones sin un error.
    Por eso en Windows va con `SO_EXCLUSIVEADDRUSE`. Si el puerto está ocupado,
    ese arranque empieza con la página en blanco —otro origen— y lo guardado
    vuelve en el siguiente.
    """
    def en(numero: int) -> socket.socket:
        conector = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            if os.name == 'nt':
                conector.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            conector.bind(('127.0.0.1', numero))
        except OSError:
            conector.close()
            raise
        return conector

    try:
        return en(puerto)
    except OSError as error:
        logging.getLogger(__name__).warning(
            'El puerto %s está ocupado (%s); se usa otro, y la página no recordará '
            'lo de otras veces hasta el próximo arranque.', puerto, error)
        return en(0)


def main(argv: list[str]) -> None:
    # Lo primero de todo: ocrmypdf reparte las páginas en procesos, y en un
    # ejecutable congelado cada uno arranca este mismo `main`. Sin esto, cada
    # proceso hijo volvería a arrancar el servidor entero.
    multiprocessing.freeze_support()

    if len(argv) >= 2 and argv[1] == '--programa':
        lanzar_programa(argv[2], argv[3:])
        return

    inicio = time.perf_counter()
    token, inventado = preparar_entorno()

    from waitress import create_server

    from app import app

    preparar_sesiones_anteriores(app)
    reparto = Reparto(app)
    servidor = create_server(reparto, sockets=[abrir_socket(puerto_preferido())], threads=6,
                             max_request_body_size=tope_de_waitress(app.config['MAX_CONTENT_LENGTH']))
    # Con `sockets`, waitress lo da como texto.
    puerto = int(servidor.effective_port)
    app.config['ESCRITORIO_HOST'] = f'127.0.0.1:{puerto}'
    threading.Thread(target=reparto.cargar, args=(crear_herramientas, crear_sin_herramientas),
                     name='carga-de-herramientas', daemon=True).start()

    # Es lo que espera Tauri para abrir la ventana. Si no se vacía el búfer,
    # la línea puede quedarse dentro hasta que se escriba otra cosa.
    print(f'LISTO {puerto}', flush=True)
    logging.getLogger(__name__).info('Puerto abierto en %.1f s.', time.perf_counter() - inicio)
    # La URL con el token sólo cuando lo lanza una persona a mano. Si viene de
    # Tauri no se escribe: el registro acaba en un archivo del disco.
    if inventado:
        logging.getLogger(__name__).info(
            'Abre http://127.0.0.1:%s/?%s=%s', puerto, PARAMETRO, token)
    servidor.run()


if __name__ == '__main__':
    main(sys.argv)
