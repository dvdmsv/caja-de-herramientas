"""Errores de API con una forma de respuesta homogénea para todas las herramientas."""
import errno
import os

from flask import current_app, jsonify
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge

import config


class ApiError(Exception):
    """Error esperado: se traduce a una respuesta JSON con su código.

    `causa` (`api/rastro.py`) es para cuando lo que ha fallado no es cosa de quien
    lo usa: con ella, el aviso ofrece ver un informe que puede enviar.
    """

    def __init__(self, message: str, status: int = 400, causa: dict | None = None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.causa = causa


# Las bibliotecas que leen los archivos. Lo que dicen al fallar está en inglés y
# a veces lleva la ruta del servidor, con el id de la sesión.
_BIBLIOTECAS = ('pymupdf', 'fitz', 'mupdf', 'pikepdf', 'pyhanko', 'PIL')


def _sin_detalle_interno(err: ApiError) -> str:
    """El mensaje sin lo que haya añadido una biblioteca o una ruta del servidor.

    Las herramientas terminan sus mensajes con `: {err}`, que sirve cuando el
    detalle lo escribe esta aplicación. El de las bibliotecas va al registro.
    """
    causa = err.__cause__
    detalle = str(causa) if causa is not None else ''
    if not detalle or detalle not in err.message:
        return err.message
    ajena = type(causa).__module__.split('.')[0] in _BIBLIOTECAS
    if not ajena and os.path.abspath(config.UPLOAD_ROOT) not in detalle:
        return err.message
    current_app.logger.warning('%s', err.message)
    # `dividir_pdf` y `epub_a_pdf` ya dicen qué pasa y lo ponen entre paréntesis.
    if f' ({detalle})' in err.message:
        return err.message.replace(f' ({detalle})', '')
    mensaje = err.message.replace(f': {detalle}', '').rstrip('.')
    dano = ': puede estar dañado' if ' abrir ' in mensaje or ' leer ' in mensaje else ''
    return f'{mensaje}{dano}.'


def _causa(err: ApiError) -> dict | None:
    """Lo que hay que contar en un informe, o `None` si no hay nada que arreglar aquí.

    No lo hay cuando el error lo ha escrito la herramienta por algo que puede
    resolver quien la usa (el formato, la contraseña, el tamaño, la cola).
    """
    from api import rastro

    if err.causa is not None:
        return err.causa
    origen = err.__cause__ or err.__context__
    if origen is not None and err.status in (422, 500) and 'Password' not in type(origen).__name__ \
            and type(origen).__module__.split('.')[0] in _BIBLIOTECAS:
        return rastro.de(origen)
    return rastro.de(err) if err.status == 500 else None


def _respuesta(mensaje: str, estado: int, causa: dict | None = None):
    return jsonify({'error': mensaje, **({'causa': causa} if causa else {})}), estado


def register_error_handlers(app):
    from api import rastro

    @app.errorhandler(ApiError)
    def _handle_api_error(err: ApiError):
        return _respuesta(_sin_detalle_interno(err), err.status, _causa(err))

    @app.errorhandler(RequestEntityTooLarge)
    def _handle_too_large(_err):
        limite_mb = app.config['MAX_CONTENT_LENGTH'] // (1024 * 1024)
        return jsonify({'error': f'Los archivos superan el límite de {limite_mb} MB.'}), 413

    @app.errorhandler(MemoryError)
    def _handle_memoria(_err):
        # Quedarse sin memoria no es un fallo del servidor: es que este archivo
        # no cabe aquí. Sin este manejador salía como un 500 genérico y el
        # usuario no sabía que el problema tenía solución (un archivo más
        # pequeño, menos resolución).
        app.logger.warning('Trabajo sin memoria suficiente; se responde 413.')
        return jsonify({'error': 'El archivo es demasiado grande o complejo para '
                                 f'procesarlo en {config.DONDE}. Prueba con uno más '
                                 'pequeño o con menos resolución.'}), 413

    @app.errorhandler(OSError)
    def _handle_os(err: OSError):
        # Disco lleno, cuota agotada o archivo más grande de lo permitido: son
        # límites, no averías. El resto de errores del sistema sí son 500.
        if err.errno in (errno.EFBIG, errno.ENOSPC, errno.EDQUOT):
            app.logger.warning('Límite de almacenamiento alcanzado: %s', err)
            return jsonify({'error': 'El resultado no cabe en el espacio disponible. '
                                     'Prueba con un archivo más pequeño.'}), 413
        app.logger.exception('Error del sistema: %s', err)
        return _respuesta('Error interno del servidor.', 500, rastro.de(err))

    @app.errorhandler(HTTPException)
    def _handle_http(err: HTTPException):
        return jsonify({'error': err.description}), err.code

    @app.errorhandler(Exception)
    def _handle_unexpected(err: Exception):
        # Las bibliotecas nativas no lanzan `MemoryError`: MuPDF dice «realloc
        # (… bytes) failed» y cada una tiene su frase. Eso no es una avería del
        # servidor, es un archivo que no cabe, y merece un 413 que se entiende.
        from api.limites import es_falta_de_memoria

        if es_falta_de_memoria(err):
            app.logger.warning('Trabajo sin memoria suficiente (%s); se responde 413.', err)
            return jsonify({'error': 'El archivo es demasiado grande o complejo para '
                                     f'procesarlo en {config.DONDE}. Prueba con menos '
                                     'resolución o con un documento más pequeño.'}), 413

        # Un PDF que no se deja abrir es del archivo, no del servidor, aunque la
        # herramienta no lo haya previsto. Por el nombre: `web` no carga PyMuPDF.
        if type(err).__name__ == 'FileDataError':
            app.logger.warning('PDF que no se puede abrir: %s', err)
            return _respuesta('No se ha podido abrir el PDF: puede estar dañado.', 422, rastro.de(err))

        app.logger.exception('Error no controlado: %s', err)
        return _respuesta('Error interno del servidor.', 500, rastro.de(err))
