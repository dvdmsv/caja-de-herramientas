"""Contrato DOCX de la referencia y limpieza de resultados del lote."""
from importlib.util import find_spec
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

import pytest

from tests.conftest import SESION, subida

MUESTRA = Path(__file__).resolve().parents[2] / 'docs/paridad/word-referencia.pdf'
NS = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
W = '{' + NS['w'] + '}'


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('pesados').test_client()


@pytest.fixture
def motor_pdf2docx(monkeypatch):
    if find_spec('pdf2docx') is None:
        pytest.skip('pdf2docx no está instalado')
    monkeypatch.delenv('RUTA_PDF2DOCX', raising=False)


def test_pdf_a_word_conserva_secciones_celdas_y_pagina_de_imagen(cliente, motor_pdf2docx):
    from storage import storage

    original = storage.save_upload(SESION, subida(MUESTRA.read_bytes(), 'word.pdf'))
    columnas = storage.save_upload(SESION, subida(
        MUESTRA.with_name('word-columnas-referencia.pdf').read_bytes(), 'columnas.pdf'))
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION},
                             json={'file_ids': [original.id, columnas.id]})
    assert respuesta.status_code == 201, respuesta.get_json()
    archivo, archivo_columnas = respuesta.get_json()['files']
    assert archivo['name'] == 'word.docx'
    assert archivo_columnas['name'] == 'columnas.docx'
    with ZipFile(storage.path_of(SESION, archivo['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))
    assert [(n.get(W + 'w'), n.get(W + 'h')) for n in documento.findall('.//w:pgSz', NS)] == [
        ('8400', '12000'), ('12000', '7200'), ('6400', '4600'),
    ]
    assert any(n.get(W + 'val') == '2' for n in documento.findall('.//w:gridSpan', NS))
    assert len(documento.findall('.//w:drawing', NS)) == 1
    assert any('Este párrafo contiene una frase que sigue' in ''.join(n.itertext())
               for n in documento.findall('.//w:p', NS))
    with ZipFile(storage.path_of(SESION, archivo_columnas['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))
    assert any(n.get(W + 'num') == '2' for n in documento.findall('.//w:cols', NS))
    texto = ''.join(n.text or '' for n in documento.findall('.//w:t', NS))
    assert texto.index('izquierdo.') < texto.index('Segunda columna: recomendaciones')


def test_pdf_a_word_reconstruye_celdas_sin_borde_y_conceptos_tabulados(cliente, motor_pdf2docx):
    from storage import storage

    ruta = MUESTRA.with_name('word-tabla-sin-bordes.pdf')
    entrada = storage.save_upload(SESION, subida(ruta.read_bytes(), 'suministros.pdf'))
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION}, json={'file_ids': [entrada.id]})
    assert respuesta.status_code == 201, respuesta.json
    [archivo] = respuesta.json['files']
    with ZipFile(storage.path_of(SESION, archivo['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))

    def texto(nodo):
        return ''.join(t.text or '' for t in nodo.findall('.//w:t', NS)).strip()

    [tabla] = documento.findall('.//w:tbl', NS)
    assert [[texto(celda) for celda in fila.findall('w:tc', NS)] for fila in tabla.findall('w:tr', NS)] == [
        ['Referencia', 'Artículo', 'Unidades', 'Importe'],
        ['08001', 'Material de reposición', '12', '1.234,56'],
        ['08002', 'Conector industrial', '3', '(35,50)'],
        ['08030', 'Tornillería', '20', '45,75'],
        ['08042', 'Cable de alimentación', '1', '9,95'],
    ]
    tabulados = [p for p in documento.findall('.//w:p', NS) if p.find('.//w:r/w:tab', NS) is not None]
    assert [' '.join(texto(p).split()) for p in tabulados] == [
        'Concepto Importe', 'Repuestos 1.234,56', 'Ajustes (35,50)', 'Transporte 45,75', 'Total 1.244,81',
    ]


def test_pdf_a_word_conserva_los_destinos_externos_en_parrafos_y_tablas(cliente, motor_pdf2docx):
    from storage import storage

    ruta = MUESTRA.with_name('word-enlaces-referencia.pdf')
    entrada = storage.save_upload(SESION, subida(ruta.read_bytes(), 'enlaces.pdf'))
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION}, json={'file_ids': [entrada.id]})
    assert respuesta.status_code == 201, respuesta.json
    [archivo] = respuesta.json['files']
    with ZipFile(storage.path_of(SESION, archivo['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))
        relaciones = ElementTree.fromstring(paquete.read('word/_rels/document.xml.rels'))
    destinos = {n.get('Id'): n.get('Target') for n in relaciones if n.get('TargetMode') == 'External'}
    id_relacion = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
    rotulos = {}
    for enlace in documento.findall('.//w:hyperlink', NS):
        if enlace.get(id_relacion) is None:
            continue
        uri = destinos[enlace.get(id_relacion)]
        texto = ''.join(n.text or '' for n in enlace.findall('.//w:t', NS))
        rotulos[uri] = rotulos.get(uri, '') + texto
    assert rotulos == {
        'https://example.com/anexo?exp=AR-004&vista=detalle': 'anexo técnico',
        'mailto:equipo@example.com?subject=Revisi%C3%B3n': 'Escribe al equipo',
        'tel:+34910000000': 'llama a central',
        'ftp://example.com/archivo': 'archivo histórico',
        'https://example.com/expedientes/AR-004': 'Ficha del expediente',
    }
    [enlace_en_tabla] = documento.findall('.//w:tbl//w:hyperlink', NS)
    assert destinos[enlace_en_tabla.get(id_relacion)] == 'https://example.com/expedientes/AR-004'


def test_pdf_a_word_conserva_saltos_a_la_misma_pagina_a_otra_y_a_un_destino_con_nombre(cliente, motor_pdf2docx):
    from storage import storage

    ruta = MUESTRA.with_name('word-saltos-internos-referencia.pdf')
    entrada = storage.save_upload(SESION, subida(ruta.read_bytes(), ruta.name))
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION}, json={'file_ids': [entrada.id]})
    assert respuesta.status_code == 201, respuesta.json
    [archivo] = respuesta.json['files']
    with ZipFile(storage.path_of(SESION, archivo['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))

    marcas = {}
    for parrafo in documento.findall('.//w:p', NS):
        hijos = list(parrafo)
        for i, nodo in enumerate(hijos):
            if nodo.tag != W + 'bookmarkStart':
                continue
            assert hijos[i + 1].tag == W + 'bookmarkEnd'
            assert hijos[i + 1].get(W + 'id') == nodo.get(W + 'id')
            marcas[nodo.get(W + 'name')] = (nodo.get(W + 'id'), ''.join(hijos[i + 2].itertext()).strip())
    assert len({numero for numero, _ in marcas.values()}) == len(marcas) == 3

    id_relacion = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
    saltos = {}
    for enlace in documento.findall('.//w:hyperlink[@w:anchor]', NS):
        assert enlace.get(id_relacion) is None
        texto = ''.join(enlace.itertext()).strip()
        destino = marcas[enlace.get(W + 'anchor')][1]
        saltos[texto] = destino
    assert saltos == {
        've al apéndice': 'Apéndice de la guía',
        'Volver a la guía': 'Guía de consulta con enlaces',
        'Ir al detalle': 'Detalle de la revisión del expediente.',
        'Volver por nombre': 'Guía de consulta con enlaces',
    }


def test_pdf_a_word_conserva_bloques_de_columnas_independientes(cliente, motor_pdf2docx):
    from storage import storage

    ruta = MUESTRA.with_name('word-bloques-columnas.pdf')
    entrada = storage.save_upload(SESION, subida(ruta.read_bytes(), 'bloques.pdf'))
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION}, json={'file_ids': [entrada.id]})
    assert respuesta.status_code == 201, respuesta.json
    [archivo] = respuesta.json['files']
    with ZipFile(storage.path_of(SESION, archivo['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))

    saltos = [n.get(W + 'val') for n in documento.findall('.//w:type', NS)]
    assert saltos.count('nextColumn') == 4
    texto = ' '.join(n.text or '' for n in documento.findall('.//w:t', NS))
    paginas = texto.split('Informe de seguimiento con dos bloques a doble columna. Página ')[1:]
    assert len(paginas) == 2
    for pagina in paginas:
        assert pagina.index('El responsable deja constancia') < pagina.index('Calendario previsto')
        assert pagina.index('Una copia firmada') < pagina.index('Esta nota se aplica a los dos equipos')
        assert pagina.index('Al terminar se incorpora el resumen') < pagina.index('Registro de las comprobaciones')
        assert pagina.index('El acta queda disponible') < pagina.index('Esta conclusión resume el alcance')


def test_pdf_a_word_mantiene_la_continuacion_de_una_tabla_impresa_desde_calc(cliente, motor_pdf2docx):
    from storage import storage

    ruta = MUESTRA.with_name('tablas-calc-referencia.pdf')
    entrada = storage.save_upload(SESION, subida(ruta.read_bytes(), 'calc.pdf'))
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION}, json={'file_ids': [entrada.id]})
    assert respuesta.status_code == 201, respuesta.json
    [archivo] = respuesta.json['files']
    with ZipFile(storage.path_of(SESION, archivo['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))

    def texto(nodo):
        return ''.join(t.text or '' for t in nodo.findall('.//w:t', NS)).strip()

    assert len(documento.findall('.//w:sectPr', NS)) == 7
    tablas = documento.findall('.//w:tbl', NS)
    filas_por_tabla = [[fila.findall('w:tc', NS) for fila in tabla.findall('w:tr', NS)] for tabla in tablas]
    assert [len(filas) for filas in filas_por_tabla] == [6, 6, 6, 6, 6, 39, 21]
    for tabla, filas in zip(tablas, filas_por_tabla):
        assert [texto(celda) for celda in filas[0]] == ['Inventario mensual']
        assert [texto(celda) for celda in filas[1]] == ['Referencia', 'Descripción', 'Unidades', 'Importe']
        assert all(fila[-1].find('.//w:jc', NS).get(W + 'val') == 'right' for fila in filas[1:])
        anchos = [int(col.get(W + 'w')) for col in tabla.findall('w:tblGrid/w:gridCol', NS)]
        anchos_celdas = [int(celda.find('w:tcPr/w:tcW', NS).get(W + 'w')) for celda in filas[1]]
        assert anchos == anchos_celdas
        assert len(set(anchos)) == 4
        assert int(filas[0][0].find('w:tcPr/w:gridSpan', NS).get(W + 'val')) == len(anchos)
    assert filas_por_tabla[5][3][1].find('.//w:br', NS) is not None
    referencias = [texto(fila[0]) for filas in filas_por_tabla[5:] for fila in filas]
    assert [valor for valor in referencias if valor.startswith('L-')] == [f'L-{i:03d}' for i in range(7, 59)]


def test_pdf_a_word_descarta_el_lote_si_falla_la_segunda_conversion(cliente, monkeypatch):
    from api.tools import pdf_a_word
    from errors import ApiError
    from storage import storage

    entradas = [storage.save_upload(SESION, subida(MUESTRA.read_bytes(), f'{n}.pdf')) for n in range(2)]
    cuota = storage.tamano_sesion(SESION)

    def convertir(origen, destino, nombre):
        Path(destino).write_bytes(b'archivo de prueba')
        if nombre == '1.pdf':
            raise ApiError('No se pudo convertir.', 422)

    monkeypatch.setattr(pdf_a_word, '_convertir', convertir)
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION},
                             json={'file_ids': [entrada.id for entrada in entradas]})
    assert respuesta.status_code == 422
    assert storage.tamano_sesion(SESION) == cuota


@pytest.mark.parametrize('muestra', ['girada.pdf', 'apaisada-rotate.pdf'])
def test_una_pagina_girada_conserva_su_texto_y_su_tabla(cliente, motor_pdf2docx, muestra):
    from storage import storage

    original = storage.save_upload(SESION, subida((MUESTRA.parent / 'tablas' / muestra).read_bytes(), muestra))
    respuesta = cliente.post('/api/tools/pdf-a-word', headers={'X-Session-Id': SESION}, json={'file_ids': [original.id]})
    assert respuesta.status_code == 201, respuesta.get_json()
    with ZipFile(storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])) as paquete:
        documento = ElementTree.fromstring(paquete.read('word/document.xml'))
    texto = ''.join(nodo.text or '' for nodo in documento.iter(W + 't'))
    assert 'Texto final 39.' in texto and 'R-007' in texto
    assert [len(tabla.findall('w:tr', NS)) for tabla in documento.iter(W + 'tbl')][0] == 8
