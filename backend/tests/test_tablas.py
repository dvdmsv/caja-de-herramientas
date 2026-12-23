"""Sacar tablas a Excel y a CSV.

Dos mitades. La de arriba es `api/tablas.py` a solas: qué celda se convierte en
número y cuál no, que es la decisión que puede estropear una hoja sin que se
note hasta que alguien ha trabajado sobre ella. La de abajo dibuja una factura
con rejilla y comprueba que lo que sale es lo que ponía, y que el recuadro con un
párrafo dentro —que también es una rejilla— no se cuela como tabla.
"""
import json
from pathlib import Path

import fitz
import pytest

from tests.conftest import SESION, subida


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


FACTURA = [
    ['Concepto', 'Uds', 'Precio', 'Importe'],
    ['Horas de desarrollo', '12', '45,00', '540,00'],
    ['Licencia anual', '1', '1.200,00', '1.200,00'],
    ['Descuento', '1', '(120,00)', '(120,00)'],
    ['Total', '', '', '1.620,00'],
]


def factura(con_recuadro=True, filas=FACTURA):
    """Un PDF con una tabla dibujada y, si se pide, un recuadro que no lo es."""
    archivo = fitz.open()
    pagina = archivo.new_page()
    anchos, alto, y0 = [150, 50, 90, 90], 24, 100
    for i, fila in enumerate(filas):
        x = 60
        for j, celda in enumerate(fila):
            rect = fitz.Rect(x, y0 + i * alto, x + anchos[j], y0 + (i + 1) * alto)
            pagina.draw_rect(rect, color=(0, 0, 0), width=0.7)
            pagina.insert_text((x + 4, y0 + i * alto + 16), celda, fontsize=9)
            x += anchos[j]
    if con_recuadro:
        pagina.draw_rect(fitz.Rect(60, 260, 400, 320), color=(0, 0, 0), width=0.7)
        pagina.insert_text((66, 280), 'Aviso: esto es un recuadro, no una tabla.', fontsize=9)
    datos = archivo.tobytes()
    archivo.close()
    return datos


def subir(datos, nombre='factura.pdf'):
    from storage import storage
    return storage.save_upload(SESION, subida(datos, nombre)).id


def extraer(cliente, datos, **opciones):
    return cliente.post('/api/tools/extraer-tablas', headers={'X-Session-Id': SESION},
                        json={'file_ids': [subir(datos)], **opciones})


def leer(respuesta, indice=0):
    from storage import storage
    return storage.path_of(SESION, respuesta.get_json()['files'][indice]['id'])


def test_extrae_renglones_que_cruzan_columnas_y_celdas_combinadas_en_dos_paginas(cliente):
    import json
    from openpyxl import load_workbook

    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/tablas-celdas-referencia.pdf'
    datos = ruta.read_bytes()
    inspeccion = cliente.post('/api/tools/extraer-tablas/inspeccionar', headers={'X-Session-Id': SESION},
                              json={'file_ids': [subir(datos)]})
    assert inspeccion.json == {'total': 2, 'tablas': [
        {'pagina': pagina, 'filas': 3, 'columnas': 3} for pagina in (1, 2)
    ]}
    salida = extraer(cliente, datos, formato='json')
    assert salida.status_code == 201, salida.json
    assert json.loads(Path(leer(salida)).read_text(encoding='utf-8'))['tablas'] == [
        {'pagina': 1, 'indice': 1, 'filas': [['Pedido y total', '', 'Centro'],
                                           ['A001', 1234.56, 'Grupo Norte'], ['A002', -35.5, '']]},
        {'pagina': 2, 'indice': 2, 'filas': [['Pedido y total', '', 'Centro'],
                                           ['A003', 1234.56, 'Grupo Sur'], ['A004', -35.5, '']]},
    ]
    salida = extraer(cliente, datos, formato='xlsx')
    assert salida.status_code == 201, salida.json
    libro = load_workbook(leer(salida))
    try:
        assert libro.sheetnames == ['Página 1', 'Página 2']
        assert (libro['Página 1']['B2'].data_type, libro['Página 1']['B2'].value) == ('n', 1234.56)
        assert libro['Página 2']['C2'].value == 'Grupo Sur'
    finally:
        libro.close()


def test_extrae_las_tablas_compartidas_y_escribe_las_celdas_literalmente(cliente):
    import json
    from openpyxl import load_workbook

    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/tablas-referencia.pdf'
    respuesta = extraer(cliente, ruta.read_bytes(), formato='json')
    assert respuesta.status_code == 201, respuesta.json
    salida = json.loads(Path(leer(respuesta)).read_text(encoding='utf-8'))
    assert salida['tablas'] == [
        {'pagina': 1, 'indice': 1, 'filas': [['Código', 'Importe'], ['08001', 1234.56]]},
        {'pagina': 1, 'indice': 2, 'filas': [['Producto', 'Descuento'], ['=1+2', -35.5]]},
        {'pagina': 2, 'indice': 3, 'filas': [['Artículo', 'Porcentaje'], ['Partida Z', '45 %']]},
    ]
    respuesta = extraer(cliente, ruta.read_bytes(), formato='xlsx')
    assert respuesta.status_code == 201, respuesta.json
    libro = load_workbook(leer(respuesta))
    try:
        assert libro.sheetnames == ['Página 1 · 1', 'Página 1 · 2', 'Página 2']
        celda = libro['Página 1 · 2']['A2']
        assert (celda.value, celda.data_type) == ('=1+2', 's')
    finally:
        libro.close()


def test_conserva_importes_que_superan_la_precision_de_excel(cliente):
    import json
    from openpyxl import load_workbook

    corpus = Path(__file__).resolve().parents[2] / 'docs/paridad'
    pdf = (corpus / 'tablas-precision-referencia.pdf').read_bytes()
    esperado = json.loads((corpus / 'tablas-precision-esperado.json').read_text(encoding='utf-8'))
    respuesta = extraer(cliente, pdf, formato='json')
    assert respuesta.status_code == 201, respuesta.json
    assert json.loads(Path(leer(respuesta)).read_text(encoding='utf-8')) == esperado

    respuesta = extraer(cliente, pdf, formato='xlsx')
    assert respuesta.status_code == 201, respuesta.json
    libro = load_workbook(leer(respuesta))
    try:
        assert libro.sheetnames == ['Página 1']
        celdas = libro.active.iter_rows(min_col=2, max_col=2)
        assert [(celda.value, celda.data_type) for celda, in celdas] == [
            (valor, 's' if isinstance(valor, str) else 'n') for _, valor in esperado['tablas'][0]['filas']
        ]
    finally:
        libro.close()


# --- qué es un número y qué es texto -------------------------------------

@pytest.mark.parametrize('texto, valor', [
    ('1.234,56', 1234.56),
    ('12,50', 12.5),
    ('-1.000', -1000.0),
    ('+3,5', 3.5),
    ('1.234,56 €', 1234.56),
    ('€ 12', 12.0),
    ('(120,00)', -120.0),       # el negativo de toda la vida en un balance
    ('1.000.000.000.000.000,00', 1e15),
])
def test_un_importe_se_convierte_en_numero(texto, valor):
    from api.tablas import a_numero

    assert a_numero(texto) == pytest.approx(valor)


@pytest.mark.parametrize('texto', [
    '08001',        # un código postal convertido a 8001 ya no es un código postal
    '2026',
    '12345678',
    '45%',
    '1.234,56 %',   # convertirlo pierde el tanto por ciento; a 0,45, la cifra
    '(1.234,56',    # un paréntesis suelto es un error de lectura, no un negativo
    '0,1234567890123456',
    '0,' + '0' * 308 + '1',
    '€ 1' + '0' * 308,
    'Total',
    '',
    None,
])
def test_lo_que_puede_ser_otra_cosa_se_queda_como_texto(texto):
    from api.tablas import a_numero

    assert a_numero(texto) is None


def test_el_csv_lleva_bom_y_punto_y_coma():
    """Con comas y sin BOM, un Excel en español abre la hoja en una columna y
    con los acentos rotos, que es como se consigue que nadie vuelva a usarlo."""
    from api.tablas import a_csv

    salida = a_csv([['Año', 'Importe'], ['2026', '1.234,56']])

    assert salida.startswith(b'\xef\xbb\xbf')
    assert salida.decode('utf-8-sig').splitlines()[0] == 'Año;Importe'


def test_las_celdas_con_salto_de_linea_se_juntan():
    """El salto dentro de una celda es de la maquetación del PDF, no del dato."""
    from api.tablas import a_csv

    salida = a_csv([['Concepto\nmuy largo', '1']]).decode('utf-8-sig')

    assert salida.splitlines()[0] == 'Concepto muy largo;1'


def test_dos_hojas_no_pueden_llamarse_igual(tmp_path):
    from openpyxl import load_workbook

    from api.tablas import a_xlsx

    destino = str(tmp_path / 'libro.xlsx')
    a_xlsx([('Página 1', [['a']]), ('Página 1', [['b']]), ('Página 1', [['c']])], destino)

    assert load_workbook(destino).sheetnames == ['Página 1', 'Página 1 (2)', 'Página 1 (3)']


def test_un_nombre_de_hoja_no_puede_llevar_lo_que_excel_prohibe(tmp_path):
    from openpyxl import load_workbook

    from api.tablas import a_xlsx

    destino = str(tmp_path / 'libro.xlsx')
    a_xlsx([('Ventas/2026: [enero]', [['a']])], destino)

    assert load_workbook(destino).sheetnames == ['Ventas 2026   enero']


# --- la herramienta, leyendo lo que escribe ------------------------------

def test_la_factura_sale_con_sus_importes_como_numeros(cliente):
    from openpyxl import load_workbook

    respuesta = extraer(cliente, factura(), formato='xlsx')

    assert respuesta.status_code == 201
    libro = load_workbook(leer(respuesta))
    assert libro.sheetnames == ['Página 1']
    filas = list(libro['Página 1'].iter_rows(values_only=True))
    assert filas[0] == ('Concepto', 'Uds', 'Precio', 'Importe')
    assert filas[1][3] == pytest.approx(540.0)
    assert filas[3][3] == pytest.approx(-120.0)    # (120,00)
    assert filas[1][1] == '12'                     # unidades: un entero pelado, texto


def test_un_recuadro_con_un_parrafo_no_es_una_tabla(cliente):
    """`find_tables` marca cualquier rejilla, y en un PDF hay rejillas por todas
    partes. Entregar una tabla inventada es peor que no entregar ninguna."""
    respuesta = cliente.post('/api/tools/extraer-tablas/inspeccionar',
                             headers={'X-Session-Id': SESION},
                             json={'file_ids': [subir(factura())]})

    assert respuesta.get_json()['total'] == 1


def test_un_pdf_sin_tablas_lo_dice_en_vez_de_devolver_un_libro_vacio(cliente):
    archivo = fitz.open()
    archivo.new_page().insert_text((72, 100), 'Sólo texto corrido.', fontsize=12)
    datos = archivo.tobytes()
    archivo.close()

    respuesta = extraer(cliente, datos)

    assert respuesta.status_code == 422
    assert 'espacios' in respuesta.get_json()['error']


def test_en_csv_sale_un_archivo_por_tabla(cliente):
    respuesta = extraer(cliente, factura(), formato='csv')

    archivos = respuesta.get_json()['files']
    assert [a['name'] for a in archivos] == ['factura-pagina-1-tabla-1.csv']
    texto = open(leer(respuesta), 'rb').read().decode('utf-8-sig')
    assert texto.splitlines()[0] == 'Concepto;Uds;Precio;Importe'


def test_la_inspeccion_no_escribe_nada(cliente):
    respuesta = cliente.post('/api/tools/extraer-tablas/inspeccionar',
                             headers={'X-Session-Id': SESION},
                             json={'file_ids': [subir(factura())]})

    cuerpo = respuesta.get_json()
    assert cuerpo['tablas'] == [{'pagina': 1, 'filas': 5, 'columnas': 4}]


@pytest.mark.parametrize('formato', ['docx', None, ['xlsx'], {'formato': 'xlsx'}])
def test_extraer_tablas_rechaza_formatos_invalidos_y_la_inspeccion_los_ignora(cliente, formato):
    opciones = {'file_ids': [subir(factura())], 'formato': formato}
    cabeceras = {'X-Session-Id': SESION}
    ruta = '/api/tools/extraer-tablas'
    respuesta = cliente.post(ruta, headers=cabeceras, json=opciones)
    assert respuesta.status_code == 400
    assert respuesta.json['error'] == 'Opción no válida para "formato". Admitidas: csv, json, markdown, xlsx.'
    assert cliente.post(ruta + '/inspeccionar', headers=cabeceras, json=opciones).json['total'] == 1


@pytest.mark.parametrize(('file_ids', 'estado'), [(None, 400), ([], 400), ([1], 400), (['inválido'], 400), (['f'*32], 404)])
def test_las_dos_rutas_validan_los_identificadores(cliente, file_ids, estado):
    for subruta in ('', '/inspeccionar'):
        respuesta = cliente.post('/api/tools/extraer-tablas' + subruta, headers={'X-Session-Id': SESION},
                                 json={'file_ids': file_ids})
        assert respuesta.status_code == estado, respuesta.json


def test_extraer_tablas_usa_el_primer_pdf_de_la_lista(cliente):
    opciones = {'file_ids': [subir(factura()), 'f'*32], 'formato': 'json'}
    ruta = '/api/tools/extraer-tablas'
    cabeceras = {'X-Session-Id': SESION}
    assert cliente.post(ruta + '/inspeccionar', headers=cabeceras, json=opciones).json['total'] == 1
    assert cliente.post(ruta, headers=cabeceras, json=opciones).status_code == 201


@pytest.mark.parametrize('subruta', ['', '/inspeccionar'])
def test_un_pdf_danado_es_un_error_de_documento(cliente, subruta):
    respuesta = cliente.post('/api/tools/extraer-tablas' + subruta, headers={'X-Session-Id': SESION},
                             json={'file_ids': [subir(b'%PDF-1.7\ntruncado\n%%EOF\n')]})
    assert respuesta.status_code == 422, respuesta.json
    assert respuesta.json['error'] == 'No se ha podido abrir el PDF. Puede estar dañado.'


def test_extraer_tablas_distingue_pdf_protegido_vacio_y_recuento_excesivo(cliente):
    import io

    import pikepdf

    memoria = io.BytesIO()
    with pikepdf.Pdf.new() as pdf:
        pdf.save(memoria)
    with fitz.open(stream=factura(), filetype='pdf') as original, fitz.open() as muchas:
        for _ in range(301):
            muchas.insert_pdf(original, links=False, annots=False, widgets=False, final=0)
        exceso = muchas.tobytes(deflate=True)
        protegido = original.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw='propietaria', user_pw='lectora')

    ruta = '/api/tools/extraer-tablas/inspeccionar'
    for datos, estado, mensaje in [(protegido, 422, 'contraseña'), (memoria.getvalue(), 422, 'no tiene páginas'),
                                   (exceso, 413, 'más de 300 tablas')]:
        respuesta = cliente.post(ruta, headers={'X-Session-Id': SESION}, json={'file_ids': [subir(datos)]})
        assert respuesta.status_code == estado, respuesta.json
        assert mensaje in respuesta.json['error']


def test_lo_que_no_es_un_pdf_se_rechaza(cliente):
    from storage import storage

    ident = storage.save_upload(SESION, subida(b'a;b\n1;2\n', 'datos.csv')).id
    respuesta = cliente.post('/api/tools/extraer-tablas', headers={'X-Session-Id': SESION},
                             json={'file_ids': [ident]})

    assert respuesta.status_code == 400
    assert 'no es un PDF' in respuesta.get_json()['error']


@pytest.mark.parametrize('formato, extension', [('json', '.json'), ('markdown', '.md')])
def test_exportaciones_reunen_tablas_y_paginas(cliente, formato, extension):
    import json
    from pathlib import Path

    with fitz.open(stream=factura(), filetype='pdf') as original:
        with fitz.open(stream=factura(), filetype='pdf') as segunda:
            original.insert_pdf(segunda)
        respuesta = extraer(cliente, original.tobytes(), formato=formato)
    assert respuesta.status_code == 201
    archivos = respuesta.get_json()['files']
    assert len(archivos) == 1
    assert archivos[0]['name'].endswith(extension)
    texto = Path(leer(respuesta)).read_text(encoding='utf-8')
    if formato == 'json':
        tablas = json.loads(texto)['tablas']
        assert [(t['pagina'], t['indice']) for t in tablas] == [(1, 1), (2, 2)]
        assert tablas[0]['filas'][1] == ['Horas de desarrollo', '12', 45.0, 540.0]
    else:
        assert '## Tabla 1 · Página 1' in texto
        assert '## Tabla 2 · Página 2' in texto
        assert '| Concepto | Uds | Precio | Importe |' in texto


def test_json_preserva_codigos_unicode_y_celdas_vacias():
    import json
    from api.tablas import a_json

    tablas = json.loads(a_json([(3, [['Código', 'Importe'], ['08001', '1.234,56'],
                                    ['Año', None], ['2026', '45 %']])]))['tablas']
    assert tablas == [{'pagina': 3, 'indice': 1, 'filas': [
        ['Código', 'Importe'], ['08001', 1234.56], ['Año', ''], ['2026', '45 %']]}]


def test_markdown_escapa_texto_y_completa_filas():
    from api.tablas import a_markdown
    from markdown_it import MarkdownIt

    texto = a_markdown([(1, [['A|B', '<img>'], ['**negrita**'], [None, 'línea\nsiguiente']])]).decode()
    html = MarkdownIt().enable('table').render(texto)
    assert '<th>A|B</th>' in html
    assert '&lt;img&gt;' in html
    assert '<td>**negrita**</td>' in html
    assert '<strong>' not in html and '<img>' not in html
    assert '<td>línea siguiente</td>' in html


def test_json_se_descarga_renombra_empaqueta_y_borra(entorno):
    import json
    import zipfile
    import io
    from pathlib import Path
    from app import create_app
    from storage import storage

    entorno()
    cliente = create_app().test_client()
    respuesta = extraer(cliente, factura(), formato='json')
    archivo = respuesta.get_json()['files'][0]
    cabeceras = {'X-Session-Id': SESION}
    # send_file mantiene abierto el archivo hasta cerrar la respuesta. En
    # Windows ese descriptor impediría borrarlo al final de la prueba.
    with cliente.get(f"/api/files/{archivo['id']}/download", headers=cabeceras) as descarga:
        assert 'tablas' in json.loads(descarga.data)
    registro = storage.record_of(SESION, archivo['id'])
    assert registro.stored_name != f"{archivo['id']}.json"
    renombrado = cliente.patch(f"/api/files/{archivo['id']}", headers=cabeceras,
                               json={'name': 'Mis tablas'}).get_json()
    assert renombrado['name'] == 'Mis tablas.json'
    paquete = cliente.post('/api/files/zip', headers=cabeceras,
                            json={'file_ids': [archivo['id']], 'name': 'tablas.zip'}).get_json()
    with cliente.get(f"/api/files/{paquete['files'][0]['id']}/download", headers=cabeceras) as descarga_zip:
        with zipfile.ZipFile(io.BytesIO(descarga_zip.data)) as zip:
            assert 'tablas' in json.loads(zip.read('Mis tablas.json'))
    ruta = Path(storage.path_of(SESION, archivo['id']))
    assert cliente.delete(f"/api/files/{archivo['id']}", headers=cabeceras).status_code in {200, 204}
    assert not ruta.exists()


def test_extrae_el_inventario_exportado_por_calc_con_cabeceras_repetidas(cliente):
    import json

    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/tablas-calc-referencia.pdf'
    respuesta = extraer(cliente, ruta.read_bytes(), formato='json')
    assert respuesta.status_code == 201, respuesta.json
    tablas = json.loads(Path(leer(respuesta)).read_bytes())['tablas']
    assert [(t['pagina'], t['indice'], len(t['filas'])) for t in tablas] == [
        (1, 1, 6), (2, 2, 6), (3, 3, 6), (4, 4, 6), (5, 5, 6), (6, 6, 39), (7, 7, 21),
    ]
    inventario = [
        ['Inventario mensual', '', '', ''], ['Referencia', 'Descripción', 'Unidades', 'Importe'],
        ['08001', 'Material de reposición', '12', 1234.56],
        ['08002', 'Conector industrial resistente al agua', '3', -35.5],
        ['08003', 'Tornillería', '20', 45.75], ['Total', '', '', 1244.81],
    ]
    assert all(t['filas'] == inventario for t in tablas[:5])
    assert tablas[5]['filas'][:6] == inventario
    assert tablas[6]['filas'][:2] == inventario[:2]
    assert tablas[5]['filas'][6:] + tablas[6]['filas'][2:] == [
        [f'L-{n:03}', f'Artículo de la serie {n:03}', '3', 19.95] for n in range(7, 59)
    ]


MUESTRAS = Path(__file__).resolve().parents[2] / 'docs/paridad/tablas'
ESPERADAS = json.loads((MUESTRAS / 'esperado.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('nombre', ESPERADAS)
def test_las_tablas_de_cada_estilo_salen_igual_que_en_android(cliente, nombre):
    """`tests/local/tablas-regresion.test.ts` compara los mismos PDF con el mismo resultado."""
    from storage import storage

    respuesta = cliente.post('/api/tools/extraer-tablas', headers={'X-Session-Id': SESION},
                             json={'file_ids': [subir((MUESTRAS / nombre).read_bytes(), nombre)], 'formato': 'json'})
    if 'error' in ESPERADAS[nombre]:
        assert respuesta.status_code == 422
        return
    assert respuesta.status_code == 201, respuesta.json
    salida = Path(storage.path_of(SESION, respuesta.json['files'][0]['id']))
    assert json.loads(salida.read_text(encoding='utf-8')) == ESPERADAS[nombre]
