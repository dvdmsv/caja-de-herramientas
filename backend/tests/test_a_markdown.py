"""«Documento a Markdown»: la vista previa que la página enseña para copiar sin
descargar. Una por documento, en el orden de la lista, y con un tope para todas
juntas: los archivos están para descargarlos, no para pasear megas por el JSON.
"""
import json
import re
import zipfile
from pathlib import Path

import pytest

from tests.conftest import SESION


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('todo').test_client()


def convertir(cliente, documentos: dict[str, str], **opciones) -> dict:
    from storage import storage
    from tests.conftest import subida

    ids = [storage.save_upload(SESION, subida(texto.encode(), nombre)).id for nombre, texto in documentos.items()]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION},
                             json={'file_ids': ids, **opciones})
    assert respuesta.status_code == 201, respuesta.get_json()
    return respuesta.get_json()


DOCUMENTOS = {'uno.txt': 'Primero de todos', 'dos.txt': 'El segundo documento', 'tres.txt': 'Y el tercero'}


def test_documento_a_markdown_reconstruye_parrafos_y_quita_numeros_de_pagina(cliente):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/margenes-referencia.pdf'
    registro = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name))
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [registro.id]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert texto.count('El equipo revisó los datos de este informe y publicó los resultados completos.') == 3
    assert texto.count('Informe interno 2026') == texto.count('Equipo editorial') == 1
    assert 'Página 1 de 3' not in texto
    assert texto.index('Conclusiones') < texto.index('Equipo editorial')


def test_documento_a_markdown_lee_columnas_y_respeta_tablas_sin_borde(cliente):
    from storage import storage
    from tests.conftest import subida

    carpeta = Path(__file__).resolve().parents[2] / 'docs/paridad'
    nombres = ['word-bloques-columnas.pdf', 'word-tabla-sin-bordes.pdf']
    entradas = [storage.save_upload(SESION, subida((carpeta / nombre).read_bytes(), nombre)).id for nombre in nombres]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': entradas})
    assert respuesta.status_code == 201
    [columnas, tabla] = [vista['texto'] for vista in respuesta.json['vistas_previas']]
    paginas = columnas.split('# Informe de seguimiento con dos bloques a doble columna. Página ')[1:]
    assert len(paginas) == 2
    for pagina in paginas:
        assert pagina.index('El responsable deja constancia') < pagina.index('Calendario previsto')
        assert pagina.index('Una copia firmada') < pagina.index('Esta nota se aplica')
        assert pagina.index('Al terminar se incorpora') < pagina.index('Registro de las comprobaciones')
        assert len(pagina.split()) == 202  # Incluye el número de la página en el encabezado.
    assert '| 08002 | Conector industrial | 3 | (35,50) |' in tabla
    assert '| Concepto | Importe |\n| --- | ---: |\n| Repuestos | 1.234,56 |' in tabla


def test_documento_a_markdown_reune_continuaciones_y_conserva_tablas_independientes(cliente):
    import re
    from storage import storage
    from tests.conftest import subida

    carpeta = Path(__file__).resolve().parents[2] / 'docs/paridad'
    nombres = ['tablas-calc-referencia.pdf', 'tablas-limites-pagina.pdf']
    archivos = [storage.save_upload(SESION, subida((carpeta / nombre).read_bytes(), nombre)).id for nombre in nombres]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': archivos})
    assert respuesta.status_code == 201
    calc, limites = [vista['texto'] for vista in respuesta.json['vistas_previas']]
    tablas = [bloque for bloque in calc.split('\n\n') if bloque.startswith('|')]
    assert [len(tabla.splitlines()) - 1 for tabla in tablas] == [6, 6, 6, 6, 6, 58]
    assert tablas[-1].count('**Referencia**') == 1
    assert re.findall(r'L-\d{3}', tablas[-1]) == [f'L-{i:03d}' for i in range(7, 59)]
    separadas = [bloque for bloque in limites.split('\n\n') if bloque.startswith('|')]
    assert [len(tabla.splitlines()) - 1 for tabla in separadas] == [13, 10, 4]
    assert '| A-010 | 10,50 |' in separadas[0]
    assert all(tabla.startswith('| Inventario por centro |  |') for tabla in separadas[1:])
    assert '| **Clave** | **Valor** |' in separadas[1]
    assert '| **Artículo** | **Precio** |' in separadas[2]


def test_documento_a_markdown_conserva_formatos_de_celda_y_alinea_importes(cliente):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/tablas-formato-referencia.pdf'
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [archivo]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert '| Referencia | Detalle | Importe |\n| --- | --- | ---: |' in texto
    assert r'| A \| B | **Revision** *urgente* | $ 1 234,56 |' in texto
    assert r'| B-002 | ``R`\|7`` | (35,50) |' in texto
    assert '| C-003 | ***Combinado*** | -2,50 |' in texto
    assert '| **T-004** | **Total** | **1 196,56** |' in texto


def test_documento_a_markdown_conserva_titulos_y_respeta_rotulos_y_listas(cliente):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/encabezados-referencia.pdf'
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [archivo]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert [linea for linea in texto.splitlines() if linea.startswith('#')] == [
        '# Manual de gestión documental',
        '## 1. Entrada de expedientes',
        '### 1.1. Criterios de revisión',
        '## 2. Custodia de documentos',
        '### 2.1. Criterios de revisión',
    ]
    assert texto.count('**Control interno:**') == 2
    assert texto.count('\n1. Revisar la referencia del expediente.') == 2
    assert texto.count(r'\# marca literal del manual') == 2


def test_documento_a_markdown_reconstruye_listas_casillas_y_salto_de_portada(cliente):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/listas-referencia.pdf'
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [archivo]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert '\n\n<div style="page-break-after: always"></div>\n\n## Lista para envío' in texto
    assert '\n'.join([
        '1. Preparar el expediente con todos los justificantes.', '   - Guardar una copia descargable',
        '   - Revisar que la copia sea legible', '2. Cerrar la revisión', '',
        '- [x] Anexos recibidos', '- [ ] Firma pendiente', '- [x] Registrar el número de referencia',
        '- [ ] Archivar el documento definitivo',
    ]) in texto


@pytest.mark.parametrize(('nombre', 'esperados'), [
    ('word-enlaces-referencia.pdf', [
        '[**anexo** *técnico*](https://example.com/anexo?exp=AR-004&vista=detalle)',
        '[Escribe al equipo](mailto:equipo@example.com?subject=Revisi%C3%B3n) o [llama a central](tel:+34910000000).',
        '[archivo histórico](ftp://example.com/archivo)',
        '| AR-004 | [Ficha del expediente](https://example.com/expedientes/AR-004) |',
    ]),
    ('enlaces-margenes-referencia.pdf', [
        '# [Documentación externa](https://example.com/doc%281%29%7Cx?label=&amp;copy;)',
        '[Soporte técnico](mailto:soporte@example.com)', '\nEtiqueta visible\n',
    ]),
])
def test_documento_a_markdown_conserva_los_destinos_externos_del_pdf(cliente, nombre, esperados):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad' / nombre
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [archivo]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert all(texto.count(esperado) == 1 for esperado in esperados)
    assert 'javascript:' not in texto


def test_documento_a_markdown_conserva_saltos_y_reutiliza_las_anclas(cliente):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/enlaces-internos-referencia.pdf'
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [archivo]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert '[Ver sección especial](#pdf-dest-1-1)' in texto
    assert '<a id="pdf-dest-1-1"></a>\n\n## Sección especial' in texto
    assert '[Abrir el apéndice](#pdf-dest-2-1)' in texto
    assert '[Otra referencia al apéndice](#pdf-dest-2-1)' in texto
    assert texto.count('<a id="pdf-dest-2-1"></a>') == 1
    assert '<a id="pdf-dest-2-1"></a>\n\n# Apéndice de consulta' in texto
    assert '[Volver a la sección especial](#pdf-dest-1-1)' in texto
    assert '[Volver al inicio](#pdf-dest-1-2)' in texto


def test_documento_a_markdown_unido_mantiene_los_saltos_en_cada_pdf(cliente):
    from storage import storage
    from tests.conftest import subida

    datos = (Path(__file__).resolve().parents[2] / 'docs/paridad/enlaces-internos-referencia.pdf').read_bytes()
    ids = [storage.save_upload(SESION, subida(datos, nombre)).id for nombre in ['primero.pdf', 'segundo.pdf']]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': ids, 'unir': True})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    for i in [1, 2]:
        assert f'[Ver sección especial](#pdf-doc-{i}-pdf-dest-1-1)' in texto
        assert f'<a id="pdf-doc-{i}-pdf-dest-1-1"></a>\n\n## Sección especial' in texto
    assert '](#pdf-dest-' not in texto


def test_documento_a_markdown_reconstruye_el_indice_y_los_enlaces_de_un_epub(cliente):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-enlaces-referencia.epub'
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [archivo]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert '**Title:** Manual de campo\n**Authors:** Ana Pérez\n**Language:** es' in texto
    assert texto.index('# Consulta inicial') < texto.index('# Apéndice práctico')
    assert '<a id="epub-dest-2-0"></a>\n\n# Apéndice práctico' in texto
    assert '<a id="epub-dest-2-1"></a>Segundo bloque de lectura.' in texto
    assert '[Ir al apartado del apéndice](#epub-dest-2-1), [abrir el capítulo](#epub-dest-2-0) o [leer la nota](#epub-dest-1-2).' in texto
    assert '[Volver al apartado original](#epub-dest-1-1) y [escribir al equipo](mailto:equipo@example.com).' in texto
    assert '| <a id="epub-dest-1-3"></a>A-7 | <a id="epub-dest-1-4"></a>[Revisar ficha](#epub-dest-2-1) |' in texto
    assert '[Volver a la fila](#epub-dest-1-3) o [ir a la celda](#epub-dest-1-4).' in texto
    assert '\nDestino inexistente' in texto and '\nAcción descartada\n' in texto
    assert 'javascript:' not in texto and 'Metadato duplicado' not in texto
    otro = storage.save_upload(SESION, subida(muestra.read_bytes(), 'segundo.epub')).id
    unido = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION},
                         json={'file_ids': [archivo, otro], 'unir': True})
    assert unido.status_code == 201
    lote = unido.json['vistas_previas'][0]['texto']
    for i in [1, 2]:
        assert f'[ir a la celda](#epub-doc-{i}-epub-dest-1-4)' in lote
        assert f'<a id="epub-doc-{i}-epub-dest-1-4"></a>' in lote


def test_documento_a_markdown_conserva_los_cinco_saltos_de_un_pdf_tras_pasar_por_epub(cliente):
    import re
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/enlaces-internos-referencia.pdf'
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    cabeceras = {'X-Session-Id': SESION}
    libro = cliente.post('/api/tools/pdf-a-epub', headers=cabeceras, json={'file_ids': [archivo], 'portada': False})
    assert libro.status_code == 201
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [libro.json['files'][0]['id']]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert re.findall(r'\]\(#(epub-dest-\d+-\d+)\)', texto) == [
        'epub-dest-1-2', 'epub-dest-2-1', 'epub-dest-2-1', 'epub-dest-1-2', 'epub-dest-1-1',
    ]
    assert len(re.findall(r'<a id="epub-dest-\d+-\d+"></a>', texto)) == 3


def test_documento_a_markdown_conserva_listas_citas_y_codigo_del_epub_unido(cliente):
    import fitz
    from markdown_it import MarkdownIt
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-estructura-referencia.epub'
    ids = [storage.save_upload(SESION, subida(muestra.read_bytes(), nombre)).id for nombre in ['uno.epub', 'dos.epub']]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': ids, 'unir': True})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    lector = MarkdownIt('commonmark', {'html': True}).enable('strikethrough')
    tokens = lector.parse(texto)
    assert [(t.attrGet('start'), t.level) for t in tokens if t.type == 'ordered_list_open'] == [
        (9, 0), (4, 4), (14, 0), (3, 0), (2, 0), (28, 0), (4000, 0), (2, 0), (7, 0), (0, 0),
    ] * 2
    ejemplo = '  valor = "<literal>"\n\n\n```\n[aquí](#epub-dest-1-2)\n<a id="epub-dest-1-2"></a>\n'
    assert [(t.info, t.level, t.content) for t in tokens if t.type == 'fence'] == [('text', 2, ejemplo)] * 2
    html = lector.render(texto)
    assert '<code>`x` &amp; y</code>' in html
    assert '<s>una corrección</s>' in html
    assert '<li>-1. Posición negativa.</li>' in html
    assert ('<ul>\n<li>ix. Primer romano.</li>\n<li>iv. Reinicio romano.</li>\n'
            '<li>ab. Cambio a minúsculas.</li>\n<li>xxvii. Vuelta al romano.</li>') in html
    assert 'AA. Doble letra.' in html
    assert '<li>AZ. Reinicio alfabético.</li>' in html
    assert '<li>MMMCMXCIX. Romano mayor.</li>' in html
    assert '<li>-01. Negativo con cero.</li>\n<li>00. Cero con relleno.</li>\n<li>01. Positivo con cero.</li>' in html
    for i in [1, 2]:
        assert f'<a id="epub-doc-{i}-epub-dest-1-2"></a>' in html
        assert f'<a href="#epub-doc-{i}-epub-dest-1-2">Volver al ejemplo</a>' in html
        assert f'Y. <a id="epub-doc-{i}-epub-dest-1-3"></a>Primera letra.' in html
        assert f'<a href="#epub-doc-{i}-epub-dest-1-3">Ir a la letra Y</a>' in html

    pdf = cliente.post('/api/tools/markdown-a-pdf', headers={'X-Session-Id': SESION},
                       json={'file_ids': [respuesta.json['files'][0]['id']]})
    assert pdf.status_code == 201
    with fitz.open(storage.path_of(SESION, pdf.json['files'][0]['id'])) as impreso:
        contenido = '\n'.join(pagina.get_text() for pagina in impreso)
    assert contenido.count('AA. Doble letra.') == 2
    assert contenido.count('xxvii. Vuelta al romano.') == 2


def test_documento_a_markdown_incrusta_una_vez_cada_ilustracion_del_epub(cliente):
    from base64 import b64decode, b64encode
    from io import BytesIO
    from zipfile import ZipFile

    import fitz
    from bs4 import BeautifulSoup
    from PIL import Image
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-ilustraciones-referencia.epub'
    with ZipFile(muestra) as epub:
        png = b64encode(epub.read('OPS/Imagenes/esquema azul')).decode('ascii')
    ids = [storage.save_upload(SESION, subida(muestra.read_bytes(), nombre)).id for nombre in ['uno.epub', 'dos.epub']]
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': ids, 'unir': True})
    assert respuesta.status_code == 201
    md = respuesta.json['files'][0]['id']
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert texto.count(']: data:image/') == 7
    assert texto.count(png) == 1
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras, json={'file_ids': [md]})
    assert vista.status_code == 200
    documento = BeautifulSoup(vista.json['html'], 'html.parser')
    imagenes = documento.find_all('img', src='data:image/png;base64,' + png)
    assert [img['alt'] for img in imagenes] == ['Esquema [azul]', 'Copia del esquema'] * 2
    compuesta = documento.find('img', alt='Miniatura & marco')
    with Image.open(BytesIO(b64decode(compuesta['src'].split(',', 1)[1]))) as imagen:
        assert imagen.size == (24, 18)
        assert imagen.getpixel((1, 1)) == pytest.approx((209, 79, 36, 255), abs=1)
        assert imagen.getpixel((2, 8))[3] == 0
        assert imagen.getpixel((8, 8))[3] > 0
    assert documento.find('a', href='about:srcdoc#epub-doc-2-epub-dest-1-1').text == 'Ir al esquema'
    ancla = documento.find('a', id='epub-doc-1-epub-dest-1-2')
    assert ancla.find_next_sibling('img') == compuesta
    vectores = documento.find_all('img', alt=['Vector con texto alternativo', 'Copia del vector'])
    assert len(vectores) == 4
    assert len({vector['src'] for vector in vectores}) == 1
    with Image.open(BytesIO(b64decode(vectores[0]['src'].split(',', 1)[1]))) as vector:
        assert vector.size == (28, 16)
        assert vector.getpixel((0, 0))[3] == 0
        assert vector.getpixel((5, 8))[2] > vector.getpixel((5, 8))[1]
        assert vector.getpixel((22, 8))[1] > vector.getpixel((22, 8))[2]
        assert vector.getpixel((2, 12)) == (20, 200, 30, 255)
    alternativo = documento.find('img', alt='Vector con recurso naranja')
    with Image.open(BytesIO(b64decode(alternativo['src'].split(',', 1)[1]))) as vector:
        assert vector.getpixel((2, 12)) == (250, 90, 8, 255)
    assert documento.find('img', alt='Archivo fuera del libro') is None
    pdf = cliente.post('/api/tools/markdown-a-pdf', headers=cabeceras, json={'file_ids': [md]})
    assert pdf.status_code == 201
    with fitz.open(storage.path_of(SESION, pdf.json['files'][0]['id'])) as generado:
        assert sum(len(pagina.get_image_info()) for pagina in generado) == 18


def test_documento_a_markdown_mantiene_hipervinculos_y_marcadores_de_word(cliente):
    from bs4 import BeautifulSoup
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-word-enlaces-referencia.docx'
    ids = [storage.save_upload(SESION, subida(muestra.read_bytes(), nombre)).id for nombre in ['uno.docx', 'dos.docx']]
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': ids, 'unir': True})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert '[**manual** (edición 2)](https://example.com/manual%28edicion%202%29?version=2#capitulo)' in texto
    assert '[campo al plano](https://example.com/plano)' in texto
    assert '[Otro documento](guias/otra.docx)' in texto
    assert '[Plano por sección](https://example.com/plano#nueva)' in texto
    assert 'Referencia sin destino y referencia de catálogo.' in texto
    for i in [1, 2]:
        principal = f'docx-doc-{i}-docx-dest-1-1'
        fila = f'docx-doc-{i}-docx-dest-1-2'
        assert f'[Campo al apéndice](#{principal})' in texto
        assert f'[saltar a la fila](#{fila})' in texto
        assert f'Destino del apéndice.\n\n<a id="{principal}"></a>Destino del apéndice.' in texto
        assert f'| <a id="{fila}"></a>B-17 | [A \\| B](mailto:equipo@example.com) y [**volver al apéndice**](#{principal}) |' in texto
    md = respuesta.json['files'][0]['id']
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras, json={'file_ids': [md]})
    assert vista.status_code == 200
    html = BeautifulSoup(vista.json['html'], 'html.parser')
    fila = html.find('a', id='docx-doc-1-docx-dest-1-2').find_parent('tr')
    assert [celda.get_text() for celda in fila.find_all('td')] == ['B-17', 'A | B y volver al apéndice']
    salto = html.find('a', href='about:srcdoc#docx-doc-1-docx-dest-1-2')
    assert salto['target'] == '_self' and salto.get_text() == 'saltar a la fila'


def test_documento_a_markdown_conserva_listas_multinivel_y_reinicios_de_word(cliente):
    from markdown_it import MarkdownIt
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/word-listas-referencia.docx'
    archivo = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': [archivo]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    lector = MarkdownIt('commonmark', {'html': True})
    tokens = lector.parse(texto)
    assert [(t.attrGet('start'), t.level) for t in tokens if t.type == 'ordered_list_open'] == [
        (9, 0), (31, 0), (None, 0), (None, 0),
    ]
    html = lector.render(texto)
    assert '<ul>\n<li>Preparar el equipo.</li>\n</ul>' in html
    assert '9.c) Tarea heredada del estilo.' in html
    assert '10.b) Subapartado reiniciado.' in html
    assert '<h2>30. Encabezado numerado</h2>' in html
    assert '31 / iv. Numeración romana sustituida.' in html
    assert '31 / v. Segunda romana de la instancia.' in html
    assert 'III. Primera sección romana.' in html
    assert '3.8. Inciso legal.' in html
    assert '4.9. Inciso que continúa.' in html
    assert '<p>Párrafo que cancela la numeración heredada.</p>' in html
    assert '<p>Formato explícito sin marcador.</p>' in html
    assert 'AA. Primera letra doble.' in html
    assert 'BB. Segunda letra doble.' in html
    assert '_pdfLista_' not in texto


def test_documento_a_markdown_conserva_imagenes_de_word_y_reutiliza_la_carga_del_epub(cliente):
    from base64 import b64decode, b64encode
    from io import BytesIO
    from zipfile import ZipFile

    import fitz
    from bs4 import BeautifulSoup
    from PIL import Image
    from storage import storage
    from tests.conftest import subida

    corpus = Path(__file__).resolve().parents[2] / 'docs/paridad'
    word = corpus / 'word-ilustraciones-referencia.docx'
    libro = corpus / 'libro-ilustraciones-referencia.epub'
    with ZipFile(libro) as epub:
        png = b64encode(epub.read('OPS/Imagenes/esquema azul')).decode('ascii')
    word_id = storage.save_upload(SESION, subida(word.read_bytes(), word.name)).id
    epub_id = storage.save_upload(SESION, subida(libro.read_bytes(), libro.name)).id
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [word_id]})
    assert respuesta.status_code == 201
    md = respuesta.json['files'][0]['id']
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert texto.count(']: data:image/') == 3
    assert texto.count(png) == 1
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras, json={'file_ids': [md]})
    assert vista.status_code == 200
    html = BeautifulSoup(vista.json['html'], 'html.parser')
    imagenes = html.find_all('img', src='data:image/png;base64,' + png)
    assert [img['alt'] for img in imagenes] == ['Plano [azul] & detalle', 'Copia del plano']
    assert imagenes[1].find_parent('td').get_text(strip=True) == 'Pie dentro de la tabla.'
    assert html.find('img', alt='Foto de ejemplo').parent['href'] == 'https://example.com/lamina'
    vector = html.find('img', alt='Diagrama SVG')
    with Image.open(BytesIO(b64decode(vector['src'].split(',', 1)[1]))) as imagen:
        assert imagen.size == (28, 16)
        assert imagen.getpixel((0, 0))[3] == 0
        assert imagen.getpixel((12, 8))[3] == 255
    assert html.find(string='Imagen de un servidor externo') is not None
    assert html.find('img', alt='Imagen de un servidor externo') is None
    pdf = cliente.post('/api/tools/markdown-a-pdf', headers=cabeceras, json={'file_ids': [md]})
    assert pdf.status_code == 201
    with fitz.open(storage.path_of(SESION, pdf.json['files'][0]['id'])) as impreso:
        assert sum(len(pagina.get_image_info()) for pagina in impreso) == 4
    lote = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [word_id, epub_id], 'unir': True})
    assert lote.status_code == 201
    assert lote.json['vistas_previas'][0]['texto'].count(png) == 1
    assert lote.json['vistas_previas'][0]['texto'].count(']: data:image/') == 9


def test_con_varios_documentos_una_vista_por_cada_uno_en_orden(cliente):
    datos = convertir(cliente, DOCUMENTOS)

    vistas = datos['vistas_previas']
    assert [vista['nombre'] for vista in vistas] == list(DOCUMENTOS)
    assert [vista['texto'] for vista in vistas] == list(DOCUMENTOS.values())
    assert vistas[1]['palabras'] == 3 and vistas[1]['caracteres'] == len('El segundo documento')
    assert [f['name'] for f in datos['files']] == ['uno.md', 'dos.md', 'tres.md']


def test_al_unir_una_sola_vista_igual_que_el_archivo(cliente):
    from storage import storage

    datos = convertir(cliente, DOCUMENTOS, unir=True)

    [vista] = datos['vistas_previas']
    assert vista['nombre'] == 'documentos.md'
    assert vista['texto'].startswith('# uno.txt\n\nPrimero de todos\n\n# dos.txt')
    with open(storage.path_of(SESION, datos['files'][0]['id']), encoding='utf-8') as fh:
        # El archivo acaba en salto de línea, como todo archivo de texto.
        assert fh.read() == vista['texto'] + '\n'


def test_el_tope_es_de_todas_juntas_y_lo_que_no_cabe_va_sin_texto(cliente, monkeypatch):
    """Con sus cuentas, para que la página diga que es demasiado largo."""
    from api.tools import a_markdown

    monkeypatch.setattr(a_markdown, 'MAXIMO_VISTA_PREVIA', len('Primero de todos') + len('Y el tercero'))
    vistas = convertir(cliente, DOCUMENTOS)['vistas_previas']

    # El segundo ya no cabe; el tercero, más corto, sí.
    assert [vista['texto'] is not None for vista in vistas] == [True, False, True]
    assert vistas[1]['caracteres'] == len('El segundo documento')


def test_dice_cuanto_pesaba_el_original_y_cuanto_el_markdown(cliente):
    """Para «de 2,3 MB a 14 KB»: el `.md` pesa lo mismo que en la lista de resultados."""
    datos = convertir(cliente, DOCUMENTOS)
    for vista, (_, texto), archivo in zip(datos['vistas_previas'], DOCUMENTOS.items(), datos['files']):
        assert vista['original'] == len(texto.encode())
        assert vista['markdown'] == archivo['size']

    [unida] = convertir(cliente, DOCUMENTOS, unir=True)['vistas_previas']
    assert unida['original'] == sum(len(texto.encode()) for texto in DOCUMENTOS.values())

def test_documento_a_markdown_conserva_las_notas_de_cada_diapositiva(cliente):
    import re
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'frontend/tests/local/fixtures/markdown/orden.pptx'
    registro = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name))
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION},
                             json={'file_ids': [registro.id]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    tercera, primera, segunda = re.split(r'<!-- Slide number: \d+ -->', texto)[1:]
    assert re.search(r'Tercera\s+### Notes:\nGuion de apertura para el equipo\.\n\nRevisar el total y pasar a preguntas\.', tercera)
    assert re.search(r'Primera\s+### Notes:\nRecordatorio de la primera diapositiva\.', primera)
    assert segunda.strip().splitlines() == ['# Segunda', '', 'Contenido Segunda']
    assert 'Numeración de la página de notas' not in texto


def test_documento_a_markdown_conserva_ilustraciones_de_powerpoint_y_sus_enlaces(cliente):
    from base64 import b64decode, b64encode
    from io import BytesIO
    from zipfile import ZipFile

    import fitz
    from bs4 import BeautifulSoup
    from PIL import Image
    from storage import storage
    from tests.conftest import subida

    corpus = Path(__file__).resolve().parents[2] / 'docs/paridad'
    pptx = corpus / 'powerpoint-ilustraciones-referencia.pptx'
    word = corpus / 'word-ilustraciones-referencia.docx'
    epub = corpus / 'libro-ilustraciones-referencia.epub'
    with ZipFile(word) as archivo:
        png = b64encode(archivo.read('word/media/image1.png')).decode('ascii')
    pptx_id, word_id, epub_id = [storage.save_upload(SESION, subida(f.read_bytes(), f.name)).id
                                 for f in (pptx, word, epub)]
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [pptx_id]})
    assert respuesta.status_code == 201
    md = respuesta.json['files'][0]['id']
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert texto.count(']: data:image/') == 3
    assert texto.index('Plano \\[azul\\] &amp; entrada') < texto.index('Fotografía enlazada')
    assert texto.index('Detalle de la entrada') < texto.index('Plano repetido en un grupo')
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras, json={'file_ids': [md]})
    assert vista.status_code == 200
    html = BeautifulSoup(vista.json['html'], 'html.parser')
    assert [img['alt'] for img in html.find_all('img', src='data:image/png;base64,' + png)] == [
        'Plano [azul] & entrada', 'Plano repetido en un grupo']
    assert html.find('img', alt='Fotografía enlazada').parent['href'] == 'https://example.com/estudio%28a%29?dato=A%20B&seccion=1'
    vector = html.find('img', alt='Señal vectorial')
    with Image.open(BytesIO(b64decode(vector['src'].split(',', 1)[1]))) as imagen:
        assert imagen.size == (28, 16)
        assert imagen.getpixel((0, 0))[3] == 0
    assert html.find(string='Imagen facilitada por un servidor externo') is not None
    pdf = cliente.post('/api/tools/markdown-a-pdf', headers=cabeceras, json={'file_ids': [md]})
    assert pdf.status_code == 201
    with fitz.open(storage.path_of(SESION, pdf.json['files'][0]['id'])) as impreso:
        assert sum(len(pagina.get_image_info()) for pagina in impreso) == 4
    lote = cliente.post('/api/tools/a-markdown', headers=cabeceras,
                        json={'file_ids': [pptx_id, word_id, epub_id], 'unir': True})
    assert lote.status_code == 201
    assert lote.json['vistas_previas'][0]['texto'].count(png) == 1
    assert lote.json['vistas_previas'][0]['texto'].count(']: data:image/') == 9


def test_documento_a_markdown_extrae_los_datos_de_los_graficos_de_powerpoint(cliente):
    import fitz
    from bs4 import BeautifulSoup
    from storage import storage
    from tests.conftest import subida

    archivo = Path(__file__).resolve().parents[2] / 'docs/paridad/powerpoint-graficos-referencia.pptx'
    registro = storage.save_upload(SESION, subida(archivo.read_bytes(), archivo.name))
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [registro.id]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert texto.index('| Grupo Z | -1 | 0 | 5 |') < texto.index('### Notes:')
    md = respuesta.json['files'][0]['id']
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras, json={'file_ids': [md]})
    assert vista.status_code == 200
    html = BeautifulSoup(vista.json['html'], 'html.parser')
    assert [n.get_text() for n in html.select('h3')][:3] == [
        'Chart: Balance de ventas [mensual]', 'Chart: Ensayos XY', 'Chart: Tamaño de grupos']
    filas = [[[celda.get_text() for celda in fila.select('th, td')] for fila in tabla.select('tr')]
             for tabla in html.select('table')]
    assert filas == [
        [['Category', '2025 | real', '2026'], ['Zona Norte / Café | Local', '10.5', '0'],
         ['Zona Norte / Almacén', '', '12'], ['Zona Sur / Taller', '-3.25', '4']],
        [['Observación'], ['Fin del gráfico de ventas.']],
        [['Series', 'X', 'Y'], ['Turno A', '0.5', '-2'], ['Turno A', '4', '9.125'], ['Turno B', '0.5', '6']],
        [['Series', 'X', 'Y', 'Size'], ['Grupo Z', '3.125', '8', '24'], ['Grupo Z', '-1', '0', '5']],
    ]
    pdf = cliente.post('/api/tools/markdown-a-pdf', headers=cabeceras, json={'file_ids': [md]})
    assert pdf.status_code == 201
    with fitz.open(storage.path_of(SESION, pdf.json['files'][0]['id'])) as impreso:
        contenido = ' '.join(pagina.get_text() for pagina in impreso)
    for valor in ('Café | Local', '-3.25', 'Turno B', '9.125', 'Grupo Z', '3.125'):
        assert valor in contenido


def test_graficos_combinados_de_powerpoint_respetan_orden_y_categorias():
    from zipfile import ZipFile

    from lxml.etree import fromstring

    from api.graficos_powerpoint import grafico_powerpoint

    archivo = Path(__file__).resolve().parents[2] / 'docs/paridad/powerpoint-graficos-referencia.pptx'
    with ZipFile(archivo) as paquete:
        grafico = fromstring(paquete.read('ppt/charts/chart1.xml'))
    ns = {'c': 'http://schemas.openxmlformats.org/drawingml/2006/chart'}
    barra = grafico.find('.//c:barChart', ns)
    linea = grafico.find('.//c:lineChart', ns)
    assert barra.find('c:axId', ns).get('val') != linea.find('c:axId', ns).get('val')
    barra.find('c:ser/c:order', ns).set('val', '1')
    linea.find('c:ser/c:order', ns).set('val', '0')
    ordenado = grafico_powerpoint(grafico)
    assert '| Category | 2026 | 2025 \\| real |' in ordenado
    assert '| Zona Norte / Café \\| Local | 0 | 10.5 |' in ordenado

    hoja = linea.find('c:ser/c:cat/c:multiLvlStrRef/c:multiLvlStrCache/c:lvl/c:pt[@idx="2"]/c:v', ns)
    assert hoja.text == 'Taller'
    hoja.text = 'Muelle'
    separado = grafico_powerpoint(grafico)
    assert '| Category | 2025 \\| real |\n| --- | --- |' in separado
    assert '| Zona Sur / Taller | -3.25 |' in separado
    assert '| Category | 2026 |\n| --- | --- |' in separado
    assert '| Zona Sur / Muelle | 4 |' in separado


def test_documento_a_markdown_lee_chartex_desde_la_cache_y_el_libro_adjunto(cliente):
    from io import BytesIO
    from zipfile import ZIP_DEFLATED, ZipFile

    from bs4 import BeautifulSoup
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/powerpoint-chartex-referencia.pptx'
    cabeceras = {'X-Session-Id': SESION}

    def convertir_chart(datos):
        registro = storage.save_upload(SESION, subida(datos, muestra.name))
        respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [registro.id]})
        assert respuesta.status_code == 201
        return respuesta.json

    resultado = convertir_chart(muestra.read_bytes())
    texto = resultado['vistas_previas'][0]['texto']
    assert texto.index('Chart: Previsión por regiones') < texto.index('Fin de los gráficos.') < texto.index('### Notes:')
    assert 'Aviso de compatibilidad' not in texto
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras,
                         json={'file_ids': [resultado['files'][0]['id']]})
    assert vista.status_code == 200
    html = BeautifulSoup(vista.json['html'], 'html.parser')
    assert [n.get_text() for n in html.select('h3')] == ['Chart: Saldo acumulado', 'Chart: Previsión por regiones', 'Notes:']
    filas = [[[celda.get_text() for celda in fila.select('th, td')] for fila in tabla.select('tr')]
             for tabla in html.select('table')]
    assert filas == [
        [['Category', 'Value'], ['Saldo inicial', '24'], ['Ventas | Norte', '12'], ['Gastos', '-5'], ['Ajustes', '0']],
        [['Category', 'Value'], ['Región A / Costa | Este', '100'], ['Región A / Interior', ''], ['Región B / Norte', '-3']],
    ]

    variante = BytesIO()
    with ZipFile(muestra) as paquete, ZipFile(variante, 'w', compression=ZIP_DEFLATED) as salida:
        for nombre in paquete.namelist():
            datos = paquete.read(nombre)
            if nombre == 'ppt/charts/_rels/chartEx1.xml.rels':
                datos = datos.replace(b'Target="../embeddings/datos.xlsx"',
                                     b'TargetMode="External" Target="https://example.com/datos.xlsx"')
            salida.writestr(nombre, datos)
    texto = convertir_chart(variante.getvalue())['vistas_previas'][0]['texto']
    assert '[unsupported chart]' in texto
    assert 'Saldo inicial | 24' not in texto
    assert '| Región A / Costa \\| Este | 100 |' in texto


def test_documento_a_markdown_conserva_el_encuadre_de_cada_imagen_word(cliente):
    from base64 import b64decode
    from io import BytesIO

    import fitz
    from bs4 import BeautifulSoup
    from PIL import Image
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/word-encuadres-referencia.docx'
    registro = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name))
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [registro.id]})
    assert respuesta.status_code == 201
    assert respuesta.json['vistas_previas'][0]['texto'].count(']: data:image/png;base64,') == 5
    md = respuesta.json['files'][0]['id']
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras, json={'file_ids': [md]})
    assert vista.status_code == 200
    html = BeautifulSoup(vista.json['html'], 'html.parser')
    girada = html.find('img', alt='Derecha girada [90°] & recortada')
    copia = html.find('img', alt='El mismo encuadre en una celda')
    assert copia['src'] == girada['src'] and copia.find_parent('td') is not None

    def comprobar(alt, tamano, muestras):
        img = html.find('img', alt=alt)
        with Image.open(BytesIO(b64decode(img['src'].split(',', 1)[1]))) as imagen:
            assert imagen.size == tamano
            imagen = imagen.convert('RGBA')
            for punto, color in muestras:
                assert imagen.getpixel(punto) == color

    comprobar('Plano original', (80, 60), [((10, 8), (220, 32, 32, 255))])
    comprobar('Derecha girada [90°] & recortada', (60, 40), [((10, 10), (34, 79, 211, 255)), ((50, 10), (32, 184, 60, 255))])
    comprobar('Plano reflejado', (80, 60), [((10, 8), (32, 184, 60, 255))])
    comprobar('Plano en diagonal', (78, 78), [((0, 0), (0, 0, 0, 0)), ((19, 19), (220, 32, 32, 255))])
    comprobar('Plano con margen transparente', (100, 60), [((10, 8), (0, 0, 0, 0)), ((25, 8), (220, 32, 32, 255))])
    pdf = cliente.post('/api/tools/markdown-a-pdf', headers=cabeceras, json={'file_ids': [md]})
    assert pdf.status_code == 201
    with fitz.open(storage.path_of(SESION, pdf.json['files'][0]['id'])) as impreso:
        assert sum(len(pagina.get_image_info()) for pagina in impreso) == 6


def test_documento_a_markdown_conserva_vml_y_elige_la_imagen_compatible(cliente):
    from base64 import b64decode
    from io import BytesIO

    import fitz
    from bs4 import BeautifulSoup
    from PIL import Image
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/word-vml-referencia.docx'
    registro = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name))
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/a-markdown', headers=cabeceras, json={'file_ids': [registro.id]})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    assert texto.count(']: data:image/png;base64,') == 4
    assert 'Compatibilidad descartada' not in texto
    assert 'Imagen BMP de la rama moderna' not in texto
    md = respuesta.json['files'][0]['id']
    vista = cliente.post('/api/tools/visor-markdown/previsualizar', headers=cabeceras, json={'file_ids': [md]})
    assert vista.status_code == 200
    html = BeautifulSoup(vista.json['html'], 'html.parser')
    imagenes = html.find_all('img')
    assert [img['alt'] for img in imagenes] == ['Plano VML girado [90°]', 'Encuadre VML en una celda',
                                               'Plano VML reflejado', 'Elección DrawingML', 'Plano VML alternativo']
    assert imagenes[0]['src'] == imagenes[1]['src'] and imagenes[1].find_parent('td') is not None
    for img, tamano, color in [(imagenes[0], (60, 40), (34, 79, 211)), (imagenes[2], (80, 60), (32, 184, 60)),
                                (imagenes[3], (40, 60), (32, 184, 60)), (imagenes[4], (40, 60), (220, 32, 32))]:
        with Image.open(BytesIO(b64decode(img['src'].split(',', 1)[1]))) as imagen:
            assert imagen.size == tamano
            assert imagen.getpixel((10, 10))[:3] == color
    pdf = cliente.post('/api/tools/markdown-a-pdf', headers=cabeceras, json={'file_ids': [md]})
    assert pdf.status_code == 201
    with fitz.open(storage.path_of(SESION, pdf.json['files'][0]['id'])) as impreso:
        assert sum(len(pagina.get_image_info()) for pagina in impreso) == 5


def test_las_listas_de_un_epub_siguen_la_cascada_de_sus_hojas_de_estilo(cliente):
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-listas-css-referencia.epub'
    ids = [storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name)).id]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': ids})
    assert respuesta.status_code == 201
    texto = respuesta.json['vistas_previas'][0]['texto']
    elementos = [linea.strip() for linea in texto.split('\n') if re.match(r'\s*(?:-|\d+[.)]) ', linea)]
    assert elementos == [
        '- A\\. Abrir el registro 17',
        '- B\\. Contar los bultos',
        '- C\\. Firmar el acta',
        '1. Zona norte',
        '- i\\. Muelle uno',
        '- ii\\. Muelle dos',
        '2. Zona sur',
        '- Z\\. Plazo de aviso',
        '- AA\\. Plazo de cierre',
        '- 01\\. Lectura 39',
        '- 02\\. Recuento',
        '- i\\. Entrada',
        '- ii\\. Salida',
        '- A\\. Llave',
        '- B\\. Candado',
        '1. Primera',
        '2. Segunda',
        '- a\\. Viñeta con letra',
        '- I\\. Uno romano',
        '- II\\. Dos romano',
        '1. Uno decimal',
        '- I\\. Romano',
        '2. Decimal',
    ]


@pytest.mark.parametrize('doctype, ilustrado', [
    ('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">', True),
    ('<!DOCTYPE svg [<!ENTITY color "red">]>', False),
])
def test_un_svg_con_el_doctype_del_estandar_se_conserva(cliente, tmp_path, doctype, ilustrado):
    from api.epub_markdown import epub_a_markdown

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-ilustraciones-referencia.epub'
    variante = tmp_path / 'libro.epub'
    with zipfile.ZipFile(muestra) as origen, zipfile.ZipFile(variante, 'w') as destino:
        for info in origen.infolist():
            datos = origen.read(info)
            if info.filename.endswith('/vector'):
                datos = datos.replace(b'<svg', doctype.encode() + b'<svg', 1)
            destino.writestr(info, datos)
    assert (epub_a_markdown(str(variante)) == epub_a_markdown(str(muestra))) is ilustrado


def test_una_pagina_html_da_el_markdown_esperado_en_los_dos_motores():
    from api.epub_markdown import html_a_markdown

    paridad = Path(__file__).resolve().parents[2] / 'docs/paridad'
    pagina = (paridad / 'html-a-markdown-referencia.html').read_bytes()
    assert html_a_markdown(pagina) + '\n' == (paridad / 'html-a-markdown-esperado.md').read_text(encoding='utf-8')


@pytest.mark.parametrize('crudo', [
    '<meta charset="iso-8859-1"><p>Señal cañón</p>'.encode('latin-1'),
    '<p>Señal cañón</p>'.encode('cp1252'),
    '\ufeff<p>Señal cañón</p>'.encode(),
    '\ufeff<p>Señal cañón</p>'.encode('utf-16-le'),
])
def test_el_html_se_lee_con_su_juego_de_caracteres(crudo):
    from api.epub_markdown import html_a_markdown

    assert html_a_markdown(crudo) == 'Señal cañón'


HOJAS = Path(__file__).resolve().parents[2] / 'docs/paridad/hojas'
HOJAS_ESPERADAS = json.loads((HOJAS / 'esperado.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('nombre', HOJAS_ESPERADAS)
def test_los_textos_y_las_hojas_dan_lo_mismo_que_en_android(cliente, nombre):
    """`tests/local/markdown-regresion.test.ts` compara los mismos archivos con el mismo resultado."""
    from storage import storage
    from tests.conftest import subida

    ids = [storage.save_upload(SESION, subida((HOJAS / nombre).read_bytes(), nombre)).id]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': ids})
    assert respuesta.status_code == 201, respuesta.json
    assert respuesta.json['vistas_previas'][0]['texto'].split('\n') == HOJAS_ESPERADAS[nombre]


PDF_ESPERADOS = json.loads((HOJAS.parent / 'pdf-a-markdown-esperado.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('nombre', PDF_ESPERADOS)
def test_los_pdf_dan_el_mismo_markdown_que_en_android(nombre):
    """`tests/local/markdown-regresion.test.ts` compara los mismos PDF con el mismo resultado."""
    from api.pdf_estructura import pdf_a_markdown

    texto = pdf_a_markdown(str(HOJAS.parent / nombre), conservar_enlaces=True)
    assert texto.strip().split('\n') == PDF_ESPERADOS[nombre]


@pytest.mark.parametrize('nombre', ['word-formato-referencia.docx', 'word-titulos-espanol-referencia.docx',
                                    'powerpoint-formato-referencia.pptx'])
def test_word_y_powerpoint_dan_el_mismo_formato_que_en_android(cliente, nombre):
    """Trozos partidos, énfasis, celdas combinadas y signos de Markdown; Android compara el mismo `.md`."""
    from storage import storage
    from tests.conftest import subida

    ids = [storage.save_upload(SESION, subida((HOJAS.parent / nombre).read_bytes(), nombre)).id]
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION}, json={'file_ids': ids})
    assert respuesta.status_code == 201, respuesta.json
    esperado = (HOJAS.parent / f'{nombre}.md').read_text(encoding='utf-8').strip()
    assert respuesta.json['vistas_previas'][0]['texto'] == esperado
