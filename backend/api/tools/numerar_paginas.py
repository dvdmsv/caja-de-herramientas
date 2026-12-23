"""Herramienta: numerar las páginas de un PDF.

El complemento natural de "Unir PDF" y "Organizar PDF": se junta el documento y
luego hace falta paginarlo.

El número se escribe en el contenido de la página para que se vea en cualquier
lector y al imprimir. La posición usa las coordenadas del rectángulo visible.
"""
import os
import re

import fitz  # PyMuPDF
from flask import Blueprint, jsonify

from api import current_session, params, progreso, vista_previa
from api.abrir_pdf import abrir
from api.texto_pdf import escribir_en_borde as _escribir
from api.tipografia import COLORES_TEXTO, FAMILIAS, TAMANO_MAXIMO, TAMANO_MINIMO, fuente
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('numerar_paginas', __name__, url_prefix='/api/tools')

# Dónde va el número: vertical y horizontal.
BORDES = {'arriba', 'abajo'}
ALINEACIONES = {'izquierda', 'centro', 'derecha'}

# Cómo se escribe. `{n}` es el número de la página y `{total}` cuántas hay.
FORMATOS = {
    'numero': '{n}',
    'de-total': '{n} de {total}',
    'pagina-de-total': 'Página {n} de {total}',
}

MILIMETRO = 72 / 25.4
MARGEN_MINIMO_MM, MARGEN_MAXIMO_MM, MARGEN_POR_DEFECTO_MM = 5, 30, 15


@bp.post('/numerar-paginas')
def numerar_paginas():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')

    ajustes = _leer_ajustes(datos)

    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)
    origen = storage.path_of(session_id, file_ids[0])

    base = os.path.splitext(nombre_seguro(record.name))[0]
    with storage.lote_salidas(session_id) as reservar:
        destino, salida = reservar(f'{base}-numerado.pdf')
        _numerar(origen, destino, record.name, ajustes)
        progreso.comprobar_cancelacion()
        resultado = storage.commit_output(session_id, salida).to_json()
    return jsonify({'files': [resultado]}), 201


@bp.post('/numerar-paginas/previsualizar')
def previsualizar():
    """Cómo va a quedar una página, sin escribir nada."""
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona un PDF.')
    ajustes = _leer_ajustes(datos)

    record = storage.record_of(session_id, file_ids[0])
    if record.ext != '.pdf':
        raise ApiError(f'"{record.name}" no es un PDF.', 400)

    with _abrir(storage.path_of(session_id, file_ids[0]), record.name) as documento:
        numero = _entero(datos, 'pagina', 1, 1, documento.page_count, 'La página no existe.')
        _validar_desde(record.name, documento.page_count, ajustes['desde'])
        texto = _texto_de_pagina(numero, documento.page_count, ajustes)
        if texto is not None:
            _escribir(documento[numero - 1], texto, ajustes)
        return vista_previa.responder(vista_previa.pagina_a_jpeg(documento, numero))


def _entero(datos, clave, defecto, minimo, maximo, mensaje=None):
    valor = datos.get(clave, defecto)
    if isinstance(valor, str) and re.fullmatch(r'[+-]?[0-9]+', valor.strip()):
        try:
            valor = int(valor)
        except ValueError:
            valor = None
    if type(valor) not in (int, float) or not minimo <= valor <= maximo or int(valor) != valor:
        raise ApiError(mensaje or f'El valor de "{clave}" no es válido.', 400)
    return int(valor)


def _leer_ajustes(datos: dict) -> dict:
    """Las opciones, validadas igual para la vista previa y para el resultado."""
    for clave in ('borde', 'alineacion', 'formato', 'color', 'fuente'):
        if clave in datos and not isinstance(datos[clave], str):
            raise ApiError(f'El valor de "{clave}" no es válido.', 400)
    return {
        'borde': params.opcion(datos, 'borde', BORDES, 'abajo'),
        'alineacion': params.opcion(datos, 'alineacion', ALINEACIONES, 'centro'),
        'plantilla': FORMATOS[params.opcion(datos, 'formato', FORMATOS, 'numero')],
        'tamano': _entero(datos, 'tamano', 10, TAMANO_MINIMO, TAMANO_MAXIMO),
        'color': COLORES_TEXTO[params.opcion(datos, 'color', COLORES_TEXTO, 'negro')],
        'fuente': fuente(params.opcion(datos, 'fuente', FAMILIAS, 'sans'), False, False),
        'margen': _entero(datos, 'margen', MARGEN_POR_DEFECTO_MM,
                          MARGEN_MINIMO_MM, MARGEN_MAXIMO_MM) * MILIMETRO,
        'desde': _entero(datos, 'desde', 1, 1, 100_000),
        'empezar_en': _entero(datos, 'empezar_en', 1, 1, 100_000),
    }


def _texto_de_pagina(indice: int, total_paginas: int, ajustes: dict) -> str | None:
    """Qué número le toca a esta página, o `None` si no se numera.

    Que devuelva `None` es información: así la vista previa de una página
    anterior a la primera numerada sale sin número, que es justo lo que hay que
    poder comprobar antes de ejecutar.
    """
    if indice < ajustes['desde']:
        return None
    # El total es el que verá el lector: cuántos números se han puesto.
    numeradas = total_paginas - ajustes['desde'] + 1
    total = numeradas + ajustes['empezar_en'] - 1
    numero = indice - ajustes['desde'] + ajustes['empezar_en']
    return ajustes['plantilla'].format(n=numero, total=total)


def _abrir(origen: str, nombre: str):
    try:
        documento = abrir(origen)
    except Exception as err:
        raise ApiError(f'No se ha podido abrir "{nombre}": {err}', 422) from err
    if documento.needs_pass:
        documento.close()
        raise ApiError(f'"{nombre}" está protegido con contraseña. Quítasela primero.', 422)
    if documento.page_count == 0:
        documento.close()
        raise ApiError(f'"{nombre}" no tiene páginas.', 422)
    return documento


def _validar_desde(nombre: str, total: int, desde: int) -> None:
    if desde > total:
        raise ApiError(f'"{nombre}" tiene {total} páginas y has pedido empezar a numerar en la {desde}.', 400)


def _numerar(origen: str, destino: str, nombre: str, ajustes: dict) -> None:
    with _abrir(origen, nombre) as documento:
        _validar_desde(nombre, documento.page_count, ajustes['desde'])

        for indice, pagina in progreso.contando(enumerate(documento, start=1),
                                                documento.page_count, 'Numerando páginas'):
            texto = _texto_de_pagina(indice, documento.page_count, ajustes)
            if texto is not None:
                _escribir(pagina, texto, ajustes)

        try:
            documento.save(destino, deflate=True, garbage=3)
        except Exception as err:
            raise ApiError(f'No se ha podido guardar "{nombre}": {err}', 422) from err
