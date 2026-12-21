"""Herramienta: pasar un documento a Markdown, pensado para dárselo a un LLM.

Cada formato tiene su conversor, que conserva la estructura —títulos, listas y
tablas— en vez de escupir un chorro de texto plano. Word y PowerPoint parten de
los de markitdown (Microsoft); los demás son propios, y Android los tiene iguales.
"""
import os
import re

from flask import Blueprint, jsonify
from markdown_it import MarkdownIt

import config
from api import correo, current_session, params, pdf_estructura, progreso
from api.epub_markdown import epub_a_markdown, html_a_markdown
from api.hojas_markdown import libro_a_markdown, texto_a_markdown
from api import limites
from errors import ApiError
from storage import storage, nombre_seguro

_LECTOR_MARKDOWN = MarkdownIt('commonmark', {'html': True})
_ILUSTRACION = re.compile(r'^\[((?:md|epub)-img-[0-9a-f]{64})\]: data:image/(?:png|jpeg|gif|webp);base64,')

bp = Blueprint('a_markdown', __name__, url_prefix='/api/tools')

# Plazo de este trabajo, que ocurre **dentro** del proceso y no como programa
# aparte: sin él, el único freno era el plazo de gunicorn, que mata al worker
# entero y con él las peticiones que llevara en sus otros hilos.
PLAZO_EN_PROCESO = config.entorno_entero('MARKDOWN_TIMEOUT_SECONDS', 120)

SALIDA_UNIDA = 'documentos.md'

# Lo más que se manda de vista previa en la respuesta, **sumando todos los
# documentos**: los archivos están para descargarlos, no para pasear megas de
# texto por el JSON. Los que ya no quepan van sin texto, sólo con sus cuentas.
MAXIMO_VISTA_PREVIA = 1024 * 1024


@bp.post('/a-markdown')
@limites.con_plazo(PLAZO_EN_PROCESO, 'La extracción del texto')
def a_markdown():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona al menos un documento.')
    unir = params.booleano(datos, 'unir', False)

    convertidos = []
    correos = []
    for file_id in progreso.contando(file_ids, len(file_ids),
                                       'Extrayendo el contenido'):
        record = storage.record_of(session_id, file_id)
        ruta = storage.path_of(session_id, file_id)
        limites.comprobar_descomprimido(ruta, record.name)
        if record.ext in correo.EXTENSIONES:
            mensaje = correo.leer(ruta, record.name)
            correos.append(mensaje)
            convertidos.append((record, correo.a_markdown(mensaje)))
        else:
            convertidos.append((record, _convertir(ruta, record.name)))

    # (nombre que se enseña, archivo que se guarda, texto, bytes de lo que entró)
    if unir and len(convertidos) > 1:
        textos = [(SALIDA_UNIDA, SALIDA_UNIDA, _unidos(convertidos), sum(record.size for record, _ in convertidos))]
    else:
        textos = [(record.name, f'{_base(record.name)}.md', markdown, record.size) for record, markdown in convertidos]
    with storage.lote_salidas(session_id) as reservar:
        adjuntos = [guardado for mensaje in correos
                    for guardado in correo.guardar_adjuntos(session_id, mensaje, reservar=reservar)]
        salidas = [_guardar(session_id, archivo, texto, reservar) for _, archivo, texto, _ in textos]
        vistas = _vistas_previas([(nombre, texto, original, salida.size)
                                 for (nombre, _, texto, original), salida in zip(textos, salidas)])
        respuesta = jsonify({'files': [salida.to_json() for salida in salidas + adjuntos],
                             'vistas_previas': vistas})
        progreso.comprobar_cancelacion()
        return respuesta, 201


def _unidos(convertidos) -> str:
    """Todos en uno, cada documento bajo su propio título: quien lo lea, humano o
    modelo, sabe dónde empieza y acaba cada uno. «Copiar todos» de la página
    hace lo mismo (`markdownUnido`, `pages/tools/a-markdown/vistas.ts`): si se
    cambia uno, el otro también."""
    unidos = []
    ilustraciones = set()
    for i, (record, markdown) in enumerate(convertidos, start=1):
        extension = record.name.rsplit('.', 1)[-1].lower()
        ilustrado = extension in ('epub', 'docx', 'pptx', 'html', 'htm', 'eml', 'msg')
        if len(convertidos) > 1 and (ilustrado or extension == 'pdf'):
            markdown = _distinguir_destinos(markdown, i, ilustraciones if ilustrado else None)
        unidos.append(f'# {record.name}\n\n{markdown}')
    return '\n\n'.join(unidos)


def _distinguir_destinos(markdown: str, numero: int, ilustraciones: set[str] | None = None) -> str:
    def nombrar(coincidencia):
        ancla = coincidencia[2] or coincidencia[4]
        prefijo = ancla.split('-', 1)[0]
        return f'{coincidencia[1] or coincidencia[3]}{prefijo}-doc-{numero}-{ancla}'

    if not re.search(r'(?:pdf|epub|docx)-dest-|^\[(?:md|epub)-img-', markdown, re.MULTILINE):
        return markdown
    bloques = iter(t.map for t in _LECTOR_MARKDOWN.parse(markdown) if t.type in ('fence', 'code_block'))
    bloque = next(bloques, None)
    lineas = []
    for indice, linea in enumerate(markdown.split('\n')):
        while bloque is not None and indice >= bloque[1]:
            bloque = next(bloques, None)
        if bloque is None or indice < bloque[0]:
            imagen = _ILUSTRACION.match(linea) if ilustraciones is not None else None
            if imagen:
                etiqueta = imagen[1]
                if etiqueta in ilustraciones:
                    continue
                ilustraciones.add(etiqueta)
            linea = re.sub(r'(<a id=")((?:pdf|epub|docx)-dest-\d+-\d+)(?="></a>)|(\]\(#)((?:pdf|epub|docx)-dest-\d+-\d+)(?=\))',
                           nombrar, linea)
        lineas.append(linea)
    return '\n'.join(lineas).rstrip()


def _vistas_previas(textos: list[tuple[str, str, int, int]]) -> list[dict]:
    """Lo que la página enseña para copiar sin descargar, uno por documento y en
    el orden de la lista. Con texto mientras quepan en `MAXIMO_VISTA_PREVIA`
    entre todos; los demás, sólo con sus cuentas.

    `original` y `markdown` son bytes, para decir cuánto adelgaza: lo que se
    subió y el `.md` tal como se descarga, que es el mismo número que enseña la
    lista de resultados."""
    vistas, quedan = [], MAXIMO_VISTA_PREVIA
    for nombre, texto, original, markdown in textos:
        cabe = len(texto) <= quedan
        quedan -= len(texto) if cabe else 0
        vistas.append({'nombre': nombre, 'texto': texto if cabe else None,
                       'caracteres': len(texto), 'palabras': len(texto.split()),
                       'original': original, 'markdown': markdown})
    return vistas


def _convertir(ruta: str, nombre: str) -> str:
    try:
        if os.path.splitext(ruta)[1].lower() == '.pdf':
            # Los PDF van por PyMuPDF, que ve tamaños, negritas y posiciones:
            # markitdown los lee como texto corrido (ver api/pdf_estructura.py).
            texto = pdf_estructura.pdf_a_markdown(ruta, conservar_enlaces=True)
        elif os.path.splitext(ruta)[1].lower() == '.epub':
            texto = epub_a_markdown(ruta)
        elif os.path.splitext(ruta)[1].lower() in ('.html', '.htm'):
            with open(ruta, 'rb') as fh:
                texto = html_a_markdown(fh.read())
        elif os.path.splitext(ruta)[1].lower() == '.docx':
            from api.docx_markdown import docx_a_markdown

            texto = docx_a_markdown(ruta)
        elif os.path.splitext(ruta)[1].lower() == '.pptx':
            from api.pptx_markdown import pptx_a_markdown

            texto = pptx_a_markdown(ruta)
        elif os.path.splitext(ruta)[1].lower() in ('.xls', '.xlsx'):
            texto = libro_a_markdown(ruta)
        else:
            with open(ruta, 'rb') as fh:
                texto = texto_a_markdown(fh.read(), os.path.splitext(ruta)[1].lower().lstrip('.'))
    except Exception as err:
        raise ApiError(f'No se ha podido leer "{nombre}": {err}', 422) from err

    texto = texto.strip()
    if not texto:
        raise ApiError(
            f'"{nombre}" no tiene texto que extraer. Si es un PDF escaneado haría falta '
            'reconocimiento óptico de caracteres (OCR), que esta herramienta no hace.', 422)
    return texto


def _guardar(session_id: str, nombre: str, texto: str, reservar):
    destino, salida = reservar(nombre)
    # Sin traducir los saltos: en Windows serían CRLF y en Web y Android, LF.
    with open(destino, 'w', encoding='utf-8', newline='') as fichero:
        fichero.write(texto + '\n')
    return storage.commit_output(session_id, salida)


def _base(nombre: str) -> str:
    return os.path.splitext(nombre_seguro(nombre))[0]
