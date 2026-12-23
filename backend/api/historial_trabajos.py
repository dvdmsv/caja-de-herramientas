"""Seguimiento recuperable dentro del espacio temporal de una sesión."""
import errno
import json
import math
import os
import shutil
import tempfile
import time
from contextlib import contextmanager, nullcontext
from dataclasses import asdict
from pathlib import Path

from flask import Blueprint, current_app, g, jsonify, request

from api import current_session, params
from errors import ApiError
from storage import FileRecord, ID_RE, new_id, observar_reserva, storage

bp = Blueprint('historial_trabajos', __name__, url_prefix='/api/session/trabajos')
CABECERA = 'X-Seguimiento-Id'
CABECERA_ENTRADA = 'X-Entrada-Lote'
FINALES = {'completado', 'parcial', 'fallido', 'cancelado'}
OPCIONES_REANUDABLES = {
    'comprimir-pdf': {'nivel', 'web', 'objetivo_mb'},
    'epub-a-pdf': {'pagina', 'letra'},
    'extraer-imagenes': {'formato', 'lado_minimo'},
    'marca-de-agua': {'modo', 'opacidad', 'giro', 'mosaico', 'encima', 'texto', 'fuente', 'color',
                      'negrita', 'tamano', 'imagen_id', 'ancho'},
    'numerar-paginas': {'borde', 'alineacion', 'formato', 'fuente', 'color', 'tamano', 'margen', 'desde', 'empezar_en'},
    'ocr-pdf': {'idioma', 'rehacer'},
    'pdf-a-imagen': {'resolucion', 'formato', 'calidad'},
}


def _carpeta(sesion: str) -> Path:
    return Path(storage.session_dir(sesion, create=False)) / '.historial-trabajos'


def _trabajo(sesion: str, identificador: str) -> Path:
    if not ID_RE.fullmatch(identificador):
        raise ApiError('Identificador de seguimiento no válido.', 400)
    return _carpeta(sesion) / identificador


def _leer(ruta: Path):
    try:
        return json.loads(ruta.read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def _publicar(ruta: Path, datos: dict) -> None:
    temporal = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', dir=ruta.parent, suffix='.tmp',
                                         encoding='utf-8', delete=False) as fichero:
            temporal = Path(fichero.name)
            json.dump(datos, fichero)
        os.replace(temporal, ruta)
    finally:
        if temporal is not None:
            temporal.unlink(missing_ok=True)


def _opcion_admitida(valor) -> bool:
    return (isinstance(valor, str) and len(valor) <= 2048
            or isinstance(valor, (bool, int))
            or isinstance(valor, float) and math.isfinite(valor))


def _plan(datos) -> dict:
    if isinstance(datos, dict):
        slug, opciones, pendientes = (datos.get(clave) for clave in ('slug', 'opciones', 'pendientes'))
        if (isinstance(slug, str) and slug in OPCIONES_REANUDABLES
                and isinstance(opciones, dict) and opciones.keys() <= OPCIONES_REANUDABLES[slug]
                and all(map(_opcion_admitida, opciones.values())) and isinstance(pendientes, list)
                and 2 <= len(pendientes) <= 500 and all(_identificador(id_) for id_ in pendientes)
                and len(set(pendientes)) == len(pendientes)):
            return {'slug': slug, 'opciones': opciones, 'pendientes': pendientes}
    raise ApiError('El lote no se puede conservar para reanudar.', 400)


def _identificador(valor) -> bool:
    return isinstance(valor, str) and ID_RE.fullmatch(valor) is not None


@contextmanager
def _exclusivo(sesion: str, seguimiento: str):
    # Los nombres son estables y acotados. El fichero de bloqueo queda fuera de las
    # sesiones para que un vaciado pueda retirar sus datos durante un trabajo activo.
    carpeta = Path(storage.root) / '.bloqueos-lotes'
    carpeta.mkdir(exist_ok=True)
    numero = int(sesion[:3], 16) ^ int(seguimiento[:3], 16)
    with (carpeta / f'{numero:03x}').open('a+b') as fichero:
        try:
            if os.name == 'nt':
                import msvcrt

                fichero.seek(0)
                msvcrt.locking(fichero.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(fichero, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise
            raise ApiError('El servidor todavía está procesando un archivo de este lote.', 423) from None
        yield


def _archivos(sesion: str, ids) -> list[dict]:
    archivos = []
    for identificador in ids:
        try:
            archivos.append(storage.record_of(sesion, identificador).to_json())
        except ApiError as error:
            if error.status != 404:
                raise
    return archivos


def _descriptores(sesion: str):
    for entrada in _carpeta(sesion).glob('*/estado.json'):
        descriptor = _leer(entrada)
        if descriptor:
            yield entrada, descriptor


def resumen_de_trabajos(sesion: str) -> dict | None:
    descriptores = [descriptor for _, descriptor in _descriptores(sesion)]
    if not descriptores:
        return None
    ultimo = max(descriptores, key=lambda trabajo: trabajo['inicio'])
    return {'herramienta': ultimo['herramienta'], 'inicio': ultimo['inicio'], 'trabajos': len(descriptores)}


def _confirmados(descriptor: dict) -> set[str]:
    return {identificador for parte in descriptor.get('entradas', {}).values() for identificador in parte['archivos']}


def _retirar_reservas(sesion: str, carpeta: Path, confirmados: set[str], memoria=()) -> None:
    # El registro precede a la escritura. Un proceso nuevo también puede limpiar
    # lo que dejó un motor que murió antes de publicar su respuesta.
    for ruta in carpeta.glob('*.json'):
        datos = _leer(ruta)
        if datos and datos['id'] not in confirmados:
            storage.descartar(sesion, FileRecord(**datos))
        ruta.unlink(missing_ok=True)
    for registro in memoria:
        if registro.id not in confirmados:
            storage.descartar(sesion, registro)
    for temporal in carpeta.glob('*.tmp'):
        temporal.unlink(missing_ok=True)


def tomar_entrada():
    entrada = request.headers.get(CABECERA_ENTRADA)
    if entrada is None:
        return None
    seguimiento = request.headers.get(CABECERA)
    slug = request.path.removeprefix('/api/tools/')
    if (request.method != 'POST' or not request.path.startswith('/api/tools/') or slug not in OPCIONES_REANUDABLES
            or not _identificador(entrada) or not _identificador(seguimiento)):
        raise ApiError('La entrada de este lote no es válida.', 400)
    cuerpo = params.cuerpo()
    if cuerpo.get('file_ids') != [entrada]:
        raise ApiError('La entrada de este lote no es válida.', 400)
    sesion = current_session()
    ruta = _trabajo(sesion, seguimiento)
    if not (ruta / 'estado.json').is_file():
        raise ApiError('El lote ya no está disponible.', 409)
    bloqueo = _exclusivo(sesion, seguimiento)
    bloqueo.__enter__()
    g.bloqueo_de_lote = bloqueo
    descriptor = _leer(ruta / 'estado.json')
    if not descriptor or descriptor.get('slug_lote') != slug:
        raise ApiError('El lote ya no está disponible.', 409)
    carpeta = ruta / 'reservas'
    _retirar_reservas(sesion, carpeta, _confirmados(descriptor))
    anterior = descriptor.get('entradas', {}).get(entrada)
    if anterior is not None:
        return jsonify({**anterior['datos'], 'files': _archivos(sesion, anterior['archivos'])}), 201
    plan = descriptor.get('reanudacion')
    if descriptor['estado'] != 'en-curso' or not plan or entrada not in plan['pendientes']:
        raise ApiError('El archivo ya no está pendiente en este lote.', 409)
    opciones = {clave: valor for clave, valor in cuerpo.items() if clave != 'file_ids'}
    guardadas = plan['opciones']
    if opciones.keys() != guardadas.keys() or any(type(valor) is not type(guardadas[clave]) or valor != guardadas[clave]
                                                 for clave, valor in opciones.items()):
        raise ApiError('Las opciones no coinciden con las guardadas para el lote.', 400)
    carpeta.mkdir(exist_ok=True)
    reservas = []

    def registrar(registro):
        _publicar(carpeta / f'{registro.id}.json', asdict(registro))
        reservas.append(registro)

    g.entrada_de_lote = sesion, ruta, entrada, carpeta, reservas
    g.observador_de_lote = observar_reserva.set(registrar)
    return None


def _confirmar_entrada(respuesta, paso):
    sesion, ruta, entrada, _, reservas = paso
    descriptor = _leer(ruta / 'estado.json')
    if not descriptor:
        raise ApiError('El espacio de trabajo se ha vaciado.', 409)
    datos = respuesta.get_json(silent=True) if respuesta.is_json else None
    archivos = datos.get('files') if isinstance(datos, dict) else None
    ids = {registro.id for registro in reservas}
    if not isinstance(archivos, list) or not all(isinstance(a, dict) and _identificador(a.get('id'))
                                                and a['id'] in ids for a in archivos):
        raise ApiError('No se han podido confirmar las salidas del lote.', 500)
    plan = descriptor['reanudacion']
    plan['pendientes'].remove(entrada)
    if not plan['pendientes']:
        descriptor.pop('reanudacion')
        descriptor['estado'] = 'completado'
    descriptor.setdefault('entradas', {})[entrada] = {
        'orden': time.time_ns(), 'archivos': [a['id'] for a in archivos], 'documentos': [entrada],
        'datos': {clave: datos[clave] for clave in ('resumen', 'objetivo') if clave in datos},
    }
    try:
        _publicar(ruta / 'estado.json', descriptor)
    except FileNotFoundError:
        raise ApiError('El espacio de trabajo se ha vaciado.', 409) from None
    except OSError:
        current_app.logger.exception('No se pudo confirmar la entrada del lote.')
        raise ApiError('No se han podido confirmar las salidas del lote.', 507) from None
    return respuesta


def soltar_entrada(_error=None):
    bloqueo = g.pop('bloqueo_de_lote', None)
    if bloqueo is None:
        return
    try:
        paso = g.pop('entrada_de_lote', None)
        if paso is not None:
            observar_reserva.reset(g.pop('observador_de_lote'))
            sesion, ruta, _, carpeta, reservas = paso
            descriptor = _leer(ruta / 'estado.json') or {}
            _retirar_reservas(sesion, carpeta, _confirmados(descriptor), reservas)
    except OSError:
        current_app.logger.exception('No se pudieron retirar las reservas de un lote.')
    finally:
        bloqueo.__exit__(None, None, None)


@bp.put('/<identificador>')
def iniciar(identificador: str):
    sesion = current_session()
    ruta = _trabajo(sesion, identificador)
    datos = params.cuerpo()
    herramienta = datos.get('herramienta')
    if not isinstance(herramienta, str) or not herramienta.strip() or len(herramienta) > 120:
        raise ApiError('Nombre de herramienta no válido.', 400)
    reanudacion = _plan(datos['reanudacion']) if 'reanudacion' in datos else None
    descriptor = ruta / 'estado.json'
    with _exclusivo(sesion, identificador) if reanudacion else nullcontext():
        if not descriptor.is_file():
            if reanudacion:
                for entrada in reanudacion['pendientes']:
                    storage.record_of(sesion, entrada)
            ruta.mkdir(parents=True, exist_ok=True)
            estado = {'id': identificador, 'herramienta': herramienta, 'inicio': int(time.time() * 1000),
                      'estado': 'en-curso'}
            if reanudacion:
                estado.update(slug_lote=reanudacion['slug'], reanudacion=reanudacion)
            _publicar(descriptor, estado)
            storage.touch_session(sesion)
    return '', 204


@bp.patch('/<identificador>')
def terminar(identificador: str):
    sesion = current_session()
    carpeta = _trabajo(sesion, identificador)
    ruta = carpeta / 'estado.json'
    estado = params.cuerpo().get('estado')
    if not isinstance(estado, str) or estado not in FINALES:
        raise ApiError('Estado de seguimiento no válido.', 400)
    anterior = _leer(ruta)
    with _exclusivo(sesion, identificador) if anterior and 'slug_lote' in anterior else nullcontext():
        descriptor = _leer(ruta)
        if descriptor and descriptor['estado'] == 'en-curso':
            if 'slug_lote' in descriptor:
                _retirar_reservas(sesion, carpeta / 'reservas', _confirmados(descriptor))
            descriptor.pop('reanudacion', None)
            try:
                _publicar(ruta, {**descriptor, 'estado': estado})
            except FileNotFoundError:
                pass  # se vació la sesión mientras terminaba
    return '', 204


@bp.delete('/<identificador>')
def quitar(identificador: str):
    # Las salidas quedan en el espacio de trabajo hasta que se borren o caduquen.
    sesion = current_session()
    ruta = _trabajo(sesion, identificador)
    descriptor = _leer(ruta / 'estado.json')
    with _exclusivo(sesion, identificador) if descriptor and 'slug_lote' in descriptor else nullcontext():
        if descriptor and 'slug_lote' in descriptor:
            vigente = _leer(ruta / 'estado.json') or {}
            _retirar_reservas(sesion, ruta / 'reservas', _confirmados(vigente))
        try:
            shutil.rmtree(ruta)
        except FileNotFoundError:
            pass
    return '', 204


def conservar_salidas(respuesta):
    """Publica sólo las salidas confirmadas que la petición iba a devolver."""
    if request.headers.get(CABECERA_ENTRADA) is not None:
        paso = getattr(g, 'entrada_de_lote', None)
        if paso is not None:
            _, ruta, *_ = paso
            try:
                if respuesta.status_code < 300:
                    return _confirmar_entrada(respuesta, paso)
                if not (ruta / 'estado.json').is_file():
                    raise ApiError('El espacio de trabajo se ha vaciado.', 409)
            except ApiError as error:
                resultado = jsonify({'error': error.message})
                resultado.status_code = error.status
                return resultado
        return respuesta
    seguimiento = request.headers.get(CABECERA, '')
    if (respuesta.status_code >= 300 or not ID_RE.fullmatch(seguimiento) or request.method != 'POST'
            or not (request.path.startswith('/api/tools/') or request.path == '/api/files')):
        return respuesta
    datos = respuesta.get_json(silent=True) if respuesta.is_json else None
    archivos = datos.get('files') if isinstance(datos, dict) else None
    if not isinstance(archivos, list):
        return respuesta
    ids = [archivo['id'] for archivo in archivos if isinstance(archivo, dict)
           and isinstance(archivo.get('id'), str) and ID_RE.fullmatch(archivo['id'])]
    if ids:
        sesion = current_session()
        ruta = _trabajo(sesion, seguimiento)
        if (ruta / 'estado.json').is_file():
            parte = request.headers.get('X-Trabajo-Id', '')
            parte = parte if ID_RE.fullmatch(parte) else new_id()
            registro = {'orden': time.time_ns(), 'archivos': ids}
            documentos = getattr(g, 'documentos_de_la_herramienta', [])
            if documentos and all(map(_identificador, documentos)):
                registro['documentos'] = list(dict.fromkeys(documentos))
            try:
                _publicar(ruta / f'{parte}.json', registro)
            except OSError:
                current_app.logger.warning('No se pudo conservar el seguimiento de una operación.', exc_info=True)
    return respuesta


@bp.get('')
def disponibles():
    sesion = current_session()
    trabajos = []
    for entrada, descriptor in _descriptores(sesion):
        partes = [_leer(ruta) for ruta in entrada.parent.glob('*.json') if ID_RE.fullmatch(ruta.stem)]
        partes.extend(descriptor.pop('entradas', {}).values())
        descriptor.pop('slug_lote', None)
        ordenadas = sorted(filter(None, partes), key=lambda parte: parte['orden'])
        ids = dict.fromkeys(identificador for parte in ordenadas for identificador in parte['archivos'])
        archivos = _archivos(sesion, ids)
        vigentes = {archivo['id'] for archivo in archivos}
        origenes = []
        for parte in ordenadas:
            if not parte.get('documentos'):
                continue
            salidas = [identificador for identificador in parte['archivos'] if identificador in vigentes]
            if salidas:
                origenes.append({'archivos': salidas, 'documentos': parte['documentos']})
        trabajo = {**descriptor, 'archivos': archivos, 'tuvoArchivos': bool(ids)}
        if origenes:
            trabajo['origenes'] = origenes
        trabajos.append(trabajo)
    respuesta = jsonify({'trabajos': sorted(trabajos, key=lambda trabajo: trabajo['inicio'], reverse=True)})
    respuesta.headers['Cache-Control'] = 'no-store'
    return respuesta
