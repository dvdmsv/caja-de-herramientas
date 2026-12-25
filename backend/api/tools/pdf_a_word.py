"""Herramienta: convertir un PDF en un documento de Word editable.

Lo hace pdf2docx, que reconstruye párrafos, tablas e imágenes leyendo el PDF con
PyMuPDF. La maquetación sale aproximada —un PDF no guarda párrafos, sino
posiciones de letras sobre la página—, pero el resultado se puede editar, que es
justo lo que no daba "Documento a Markdown".

Se convierte en un proceso aparte: así opencv y numpy no se quedan ocupando
memoria en el servidor entre conversiones.
"""
import os
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager

import fitz  # PyMuPDF
from flask import Blueprint, current_app, jsonify

import config
from api import conversion, current_session, params, progreso, rastro
from api.abrir_pdf import abrir
from api.docx_tablas import ajustar_rejillas_docx
from api.pdf_estructura import enderezar
from errors import ApiError
from storage import storage, cambiar_extension

bp = Blueprint('pdf_a_word', __name__, url_prefix='/api/tools')

# Sin tope de páginas: pdf2docx corre como proceso aparte con `timeout`, así que
# un documento desmedido se corta solo y devuelve la memoria entera. Poner además
# un número de páginas sería adivinar.
#
# Por debajo del plazo de gunicorn, para contestar con un error entendible en vez
# de que nos corten la respuesta. Si se sube, hay que subir `GUNICORN_TIMEOUT`.
TIEMPO_LIMITE = config.entorno_entero('PDF_TO_WORD_TIMEOUT_SECONDS', 240)


# Lo que se le dice a quien espera que va a tardar, por página del lote.
# pdf2docx reconstruye la maquetación con OpenCV, que es lo más caro que hace
# esta aplicación por página. Pendiente de medirlo en el contenedor con un
# documento de referencia; mientras, la barra va deliberadamente por detrás.
SEGUNDOS_POR_PAGINA = 1.5


@bp.post('/pdf-a-word')
def pdf_a_word():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona al menos un PDF.')

    # Se abre y se cuenta todo antes de convertir nada: si un PDF no sirve,
    # mejor decirlo antes de tener medio lote hecho.
    entradas = []
    paginas = 0
    for file_id in file_ids:
        record = storage.record_of(session_id, file_id)
        if record.ext != '.pdf':
            raise ApiError(f'"{record.name}" no es un PDF.', 400)
        origen = storage.path_of(session_id, file_id)
        paginas += _paginas(origen, record.name)
        entradas.append((record, origen))

    resultados = []
    # Se cuenta por tiempo y no por archivos: lo que manda es el número de
    # páginas del lote, que ya está sumado ahí arriba y antes se tiraba.
    with (progreso.estimando('Reconstruyendo el documento', paginas * SEGUNDOS_POR_PAGINA),
          storage.lote_salidas(session_id) as reservar):
        for record, origen in entradas:
            destino, salida = reservar(cambiar_extension(record.name, '.docx'))
            _convertir(origen, destino, record.name)
            resultados.append(storage.commit_output(session_id, salida).to_json())

    return jsonify({'files': resultados}), 201


def _paginas(ruta: str, nombre: str) -> int:
    """Número de páginas, comprobando de paso que el PDF se puede leer."""
    try:
        with fitz.open(ruta) as documento:
            if not documento.is_pdf:
                raise ApiError(f'El archivo "{nombre}" no contiene un PDF válido.', 422)
            if documento.needs_pass:
                raise ApiError(f'"{nombre}" está protegido con contraseña. Quítasela primero.', 422)
            total = documento.page_count
    except ApiError:
        raise
    except Exception as err:
        raise ApiError(f'No se ha podido abrir "{nombre}": {err}', 422) from err

    if total == 0:
        raise ApiError(f'"{nombre}" no tiene páginas.', 422)
    return total


@contextmanager
def _derecho(origen: str) -> Iterator[str]:
    """El PDF con sus páginas giradas ya derechas: pdf2docx pierde el texto que ve tumbado."""
    with abrir(origen) as documento:
        giradas = [pagina for pagina in documento if pagina.rotation]
        if not giradas:
            yield origen
            return
        for pagina in giradas:
            enderezar(pagina)
        with tempfile.TemporaryDirectory() as carpeta:
            derecho = os.path.join(carpeta, 'derecho.pdf')
            documento.save(derecho)
            yield derecho


def _convertir(origen: str, destino: str, nombre: str) -> None:
    with _derecho(origen) as entrada:
        _ejecutar(entrada, destino, nombre)


def _ejecutar(origen: str, destino: str, nombre: str) -> None:
    motor = ['pdf2docx', 'convert'] if os.environ.get('RUTA_PDF2DOCX', '').strip() else ['pdf-a-word']
    resultado = conversion.ejecutar(
        [*motor, origen, destino], TIEMPO_LIMITE, 'pdf2docx',
        'La conversión a Word no está disponible en este servidor.')

    if resultado.returncode == 0 and os.path.isfile(destino):
        ajustar_rejillas_docx(destino)
        return

    # El detalle de pdf2docx va al registro, no a la pantalla del usuario.
    current_app.logger.warning('pdf2docx salió con %s: %s', resultado.returncode,
                               (resultado.stderr or '').strip()[:500])
    raise ApiError(f'No se ha podido convertir "{nombre}" a Word: puede estar dañado o tener '
                   'una estructura que la conversión no sabe reconstruir.', 422,
                   rastro.de_programa('pdf2docx', resultado.returncode))
