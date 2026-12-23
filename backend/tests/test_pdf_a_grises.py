from io import BytesIO
from pathlib import Path
from shutil import which

import fitz
import pikepdf as p
import pytest

from tests.conftest import SESION, subida


MUESTRA = Path(__file__).parents[2] / 'docs/paridad/grises-referencia.pdf'


@pytest.fixture
def lote(entorno):
    entorno()
    from app import create_app
    from storage import storage

    cliente = create_app('todo').test_client()

    def aplicar(*pdfs):
        entradas = [storage.save_upload(SESION, subida(datos, nombre)) for nombre, datos in pdfs]
        peticion = {'file_ids': [e.id for e in entradas]}
        respuesta = cliente.post('/api/tools/pdf-a-grises', headers={'X-Session-Id': SESION}, json=peticion)
        return respuesta, storage

    return aplicar


def comprobar_conversion(origen, salida):
    def enlace(destino):
        return {k: v for k, v in destino.items() if k != 'xref'}

    def marcadores(documento):
        return [(nivel, titulo, pagina, enlace(destino))
                for nivel, titulo, pagina, destino in documento.get_toc(simple=False)]

    def gris(pagina):
        pixeles = pagina.get_pixmap(colorspace=fitz.csRGB).samples
        return pixeles[0::3] == pixeles[1::3] == pixeles[2::3]

    with fitz.open(origen) as antes, fitz.open(salida) as despues:
        assert len(antes) == len(despues) == 5
        assert marcadores(antes) == marcadores(despues)
        for i, (a, b) in enumerate(zip(antes, despues), 1):
            assert (b.rect, b.cropbox, b.rotation) == (a.rect, a.cropbox, a.rotation)
            assert f'Hoja {i}' in b.get_text()
            assert [(w.field_name, w.field_value) for w in b.widgets()] == [
                (w.field_name, w.field_value) for w in a.widgets()]
            assert [enlace(e) for e in a.get_links()] == [enlace(e) for e in b.get_links()]
            assert not gris(a) and gris(b)
        portada = despues[0]
        campo, = portada.widgets()
        campo.field_value = 'CAMPO MODIFICADO'
        campo.update()
        editado = despues.tobytes()

    with fitz.open(stream=editado) as documento:
        portada = documento[0]
        campo, = portada.widgets()
        assert campo.field_value == 'CAMPO MODIFICADO'
        assert 'CAMPO MODIFICADO' in portada.get_text()
        assert gris(portada)

    with p.open(origen) as referencia, p.open(salida) as convertido:
        primera = convertido.pages[0]
        assert primera.StructParents == 0
        assert convertido.Root.StructTreeRoot.K[0].Pg.objgen == primera.objgen
        etiqueta, = [op.operands[1] for op in p.parse_content_stream(primera) if str(op.operator) == 'BDC']
        props = primera.Resources.Properties[str(etiqueta)] if isinstance(etiqueta, p.Name) else etiqueta
        assert props.MCID == 0
        assert convertido.pages[3].UserUnit == referencia.pages[3].UserUnit
        antes = referencia.pages[0].Annots[0]
        despues = primera.Annots[0]
        assert str(convertido.Root.AcroForm.DA).endswith('0.32070000 g')
        assert str(despues.DA).endswith(' g') and len(despues.MK.BG) == len(despues.MK.BC) == 1
        assert set(despues.AP.keys()) == {'/N', '/R'}
        for estado in ('/N', '/R'):
            assert list(despues.AP[estado].BBox) == list(antes.AP[estado].BBox)
            assert despues.AP[estado].get('/Matrix') == antes.AP[estado].get('/Matrix')
            assert despues.AP[estado].read_bytes() != antes.AP[estado].read_bytes()
        assert set(convertido.pages[1].Annots[0].AP.N.keys()) == {'/Yes', '/Off'}


@pytest.mark.skipif(not which('gs'), reason='Requiere el binario de Ghostscript')
def test_grises_conserva_la_estructura_y_convierte_el_dibujo(lote):
    respuesta, storage = lote((MUESTRA.name, MUESTRA.read_bytes()))
    assert respuesta.status_code == 201, respuesta.json
    salida, = respuesta.json['files']
    assert salida['name'] == 'grises-referencia-grises.pdf'
    comprobar_conversion(MUESTRA, storage.path_of(SESION, salida['id']))


def test_grises_valida_el_lote_antes_de_convertir(lote, monkeypatch):
    from api.tools import pdf_a_grises as herramienta

    def inesperado(*_):
        pytest.fail('Se ejecutó Ghostscript antes de validar todo el lote')

    monkeypatch.setattr(herramienta, '_convertir', inesperado)
    cifrado = BytesIO()
    with p.open(MUESTRA) as documento:
        documento.save(cifrado, encryption=p.Encryption(owner='propietaria', user='lectora'))
    respuesta, _ = lote((MUESTRA.name, MUESTRA.read_bytes()), ('protegido.pdf', cifrado.getvalue()))
    assert respuesta.status_code == 422 and 'protegido.pdf' in str(respuesta.json)


def test_grises_descarta_todo_el_lote_si_falla_una_conversion(lote, monkeypatch):
    from api.tools import pdf_a_grises as herramienta
    from errors import ApiError

    contenido = MUESTRA.read_bytes()
    intentos = []

    def convertir(origen, salida):
        intentos.append(origen)
        Path(salida).write_bytes(contenido)
        if len(intentos) == 2:
            raise ApiError('No se ha podido pasar el PDF a grises.', 422)

    monkeypatch.setattr(herramienta, '_convertir', convertir)
    respuesta, storage = lote((MUESTRA.name, contenido), ('otra.pdf', contenido))
    assert respuesta.status_code == 422 and len(intentos) == 2
    assert len(list(Path(storage.session_dir(SESION)).glob('*.pdf'))) == 2
