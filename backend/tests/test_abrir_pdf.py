"""Los PDF con huecos en la tabla de objetos, que PyMuPDF 1.25.5 lee y no guarda.

Los deja pyHanko al firmar un PDF hecho con PyMuPDF, así que es el caso de quien
firma aquí un documento y luego lo numera, lo comprime o lo tacha.
"""
from io import BytesIO
from pathlib import Path

import fitz
import pytest

from tests.conftest import SESION, subida

FIRMADO = Path(__file__).resolve().parents[2] / 'docs/paridad/anonimizar-sin-revisar-referencia.pdf'


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('todo').test_client()


def con_huecos(datos: bytes, contrasena: str | None = None) -> bytes:
    """Añade una actualización que declara más objetos de los que define."""
    with fitz.open(stream=datos, filetype='pdf') as documento:
        if contrasena:
            assert documento.authenticate(contrasena)
        claves = ' '.join(f'/{clave} {documento.xref_get_key(-1, clave)[1]}' for clave in ('Root', 'ID', 'Encrypt')
                          if documento.xref_get_key(-1, clave)[0] != 'null')
        numero = documento.xref_length()
    anterior = datos.rsplit(b'startxref', 1)[1].split()[0].decode()
    objeto = b'\n%d 0 obj\nnull\nendobj\n' % (numero + 3)
    tabla = len(datos) + len(objeto)
    return (datos + objeto + b'xref\n%d 1\n%010d 00000 n \n' % (numero + 3, len(datos) + 1)
            + f'trailer\n<< /Size {numero + 4} {claves} /Prev {anterior} >>\n'.encode() + b'startxref\n%d\n%%%%EOF\n' % tabla)


@pytest.mark.parametrize(('herramienta', 'opciones'), [
    ('organizar-pdf', {'paginas': [{'numero': 1, 'rotacion': 90}]}),
    ('dividir-pdf', {'modo': 'unico', 'paginas': '1'}),
    ('comprimir-pdf', {}),
    ('anonimizar-pdf', {'tipos': ['dni']}),
    ('limpiar-metadatos', {'a_fondo': True}),
    ('marca-de-agua', {'texto': 'BORRADOR'}),
    ('numerar-paginas', {}),
    ('proteger-pdf', {'password': 'abc123'}),
    ('visor/guardar', {'textos': [{'pagina': 1, 'x': .2, 'y': .8, 'texto': 'Escrito', 'fuente': 'sans',
                                   'tamano': 12, 'color': 'negro'}]}),
    ('aplanar-pdf', {'firmados': True}),
])
def test_un_pdf_firmado_se_puede_volver_a_guardar(cliente, herramienta, opciones):
    from storage import storage

    archivo = storage.save_upload(SESION, subida(FIRMADO.read_bytes(), 'firmado.pdf')).id
    respuesta = cliente.post(f'/api/tools/{herramienta}', headers={'X-Session-Id': SESION},
                             json={'file_ids': [archivo], **opciones})
    assert respuesta.status_code == 201, respuesta.json
    salida = storage.path_of(SESION, respuesta.json['files'][0]['id'])
    with fitz.open(salida) as pdf:
        assert not pdf.needs_pass or pdf.authenticate('abc123')
        assert 'Conservar este texto' in pdf[0].get_text()
    assert Path(storage.path_of(SESION, archivo)).read_bytes() == FIRMADO.read_bytes()


def test_se_conservan_los_numeros_de_objeto():
    """El visor quita las anotaciones que ya traía el PDF por su número."""
    from api.abrir_pdf import abrir

    def anotaciones(documento):
        pagina = documento[0]
        return [(anotacion.xref, anotacion.type[1]) for anotacion in pagina.annots()]

    with fitz.open(FIRMADO) as original, abrir(str(FIRMADO)) as abierto:
        with pytest.raises(Exception, match='cannot find object in xref'):
            original.tobytes()
        assert abierto.tobytes()
        assert anotaciones(abierto) == anotaciones(original) != []


def test_un_pdf_cifrado_con_huecos_conserva_su_contrasena(tmp_path):
    from api.abrir_pdf import abrir

    with fitz.open() as documento:
        documento.new_page().insert_text((72, 72), 'Texto cifrado')
        datos = documento.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw='clave', user_pw='clave')
    ruta = tmp_path / 'cifrado.pdf'
    ruta.write_bytes(con_huecos(datos, 'clave'))
    with fitz.open(ruta) as original:
        assert original.authenticate('clave')
        with pytest.raises(Exception, match='cannot find object in xref'):
            original.tobytes(encryption=fitz.PDF_ENCRYPT_KEEP)
    with abrir(str(ruta)) as documento:
        assert documento.needs_pass and documento.authenticate('clave')
        guardado = documento.tobytes(garbage=3, encryption=fitz.PDF_ENCRYPT_KEEP)
    with fitz.open(stream=BytesIO(guardado), filetype='pdf') as final:
        assert final.needs_pass and final.authenticate('clave')
        assert 'Texto cifrado' in final[0].get_text()


def test_un_pdf_firmado_se_puede_firmar_a_mano(cliente):
    from PIL import Image

    from storage import storage

    trazo = BytesIO()
    Image.new('RGBA', (60, 20), 'navy').save(trazo, 'PNG')
    documento = storage.save_upload(SESION, subida(FIRMADO.read_bytes(), 'firmado.pdf')).id
    firma = storage.save_upload(SESION, subida(trazo.getvalue(), 'trazo.png')).id
    respuesta = cliente.post('/api/tools/firmar', headers={'X-Session-Id': SESION}, json={
        'file_ids': [documento], 'firma_id': firma, 'pagina': 1, 'x': .3, 'y': .5, 'ancho': .3})
    assert respuesta.status_code == 201, respuesta.json
