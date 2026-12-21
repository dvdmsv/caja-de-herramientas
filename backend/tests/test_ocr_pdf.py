from io import BytesIO

import fitz
import pikepdf

from tests.conftest import SESION, subida


def test_rehacer_aisla_un_formulario_que_tambien_se_dibuja_visible(entorno, monkeypatch):
    from ocrmypdf._graft import strip_invisible_text

    entorno()
    from api.tools import ocr_pdf
    from app import create_app
    from storage import storage

    with pikepdf.Pdf.new() as pdf:
        fuente = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font,
            Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
        forma = pdf.make_stream(b'BT /F 12 Tf 25 40 Td (FORMULARIO COMPARTIDO) Tj ET')
        forma.Type = pikepdf.Name.XObject
        forma.Subtype = pikepdf.Name.Form
        forma.BBox = pikepdf.Array([0, 0, 200, 150])
        forma.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F=fuente))
        recursos = pdf.make_indirect(pikepdf.Dictionary(XObject=pikepdf.Dictionary(Compartido=forma)))
        primera = pdf.add_blank_page()
        primera.Resources = recursos
        primera.Contents = pdf.make_stream(b'q 3 Tr /Compartido Do Q\nq 1 0 0 1 0 40 cm /Compartido Do Q')
        segunda = pdf.add_blank_page()
        segunda.Resources = recursos
        segunda.Contents = pdf.make_stream(b'/Compartido Do')
        archivo = BytesIO()
        pdf.save(archivo)

    def reconocer(opciones, origen, destino, *_args, **_kwargs):
        assert '--redo-ocr' in opciones
        assert opciones[opciones.index('--output-type') + 1] == 'pdf'
        with pikepdf.Pdf.open(origen) as pdf:
            for pagina in pdf.pages:
                strip_invisible_text(pdf, pagina)
            pdf.save(destino)

    monkeypatch.setattr(ocr_pdf.ocrmypdf, 'ejecutar', reconocer)
    entrada = storage.save_upload(SESION, subida(archivo.getvalue(), 'compartido.pdf'))
    cliente = create_app('todo').test_client()
    respuesta = cliente.post('/api/tools/ocr-pdf', headers={'X-Session-Id': SESION},
                            json={'file_ids': [entrada.id], 'rehacer': True})
    assert respuesta.status_code == 201, respuesta.json
    ruta = storage.path_of(SESION, respuesta.json['files'][0]['id'])
    with fitz.open(ruta) as pdf:
        for pagina in pdf:
            trazas = [(traza['type'], ''.join(chr(caracter[0]) for caracter in traza['chars']))
                      for traza in pagina.get_texttrace()]
            assert trazas == [(0, 'FORMULARIO COMPARTIDO')]
