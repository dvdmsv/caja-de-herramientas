"""Escribir en un PDF cuyas páginas comparten recursos no pierde ni cambia imágenes.

Muchos programas (WeasyPrint, entre ellos) guardan un solo `/Resources` para
todo el documento. Si una herramienta lo copia por encima, el diccionario de
imágenes queda colgado de varios sitios y MuPDF, al guardar con `garbage`,
renumera sus referencias una vez por cada uno: unas hojas se quedan en blanco y
otras enseñan la imagen de al lado, sin ningún error.
"""
import io

import fitz
import pikepdf
import pytest

from tests.conftest import SESION, subida

COLORES = [(40, 10, 200), (120, 10, 200), (200, 10, 200)]


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('todo').test_client()


def documento_compartido():
    """Tres hojas con una imagen distinta cada una y un único `/Resources`."""
    with pikepdf.new() as pdf:
        objetos = pikepdf.Dictionary()
        for i, color in enumerate(COLORES):
            imagen = pikepdf.Stream(pdf, bytes(color) * 64)
            for clave, valor in {'/Type': pikepdf.Name.XObject, '/Subtype': pikepdf.Name.Image,
                                 '/Width': 8, '/Height': 8, '/BitsPerComponent': 8,
                                 '/ColorSpace': pikepdf.Name.DeviceRGB}.items():
                imagen[clave] = valor
            objetos[f'/Im{i}'] = pdf.make_indirect(imagen)
        letra = pdf.make_indirect(pikepdf.Dictionary(
            Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica,
            Encoding=pikepdf.Name.WinAnsiEncoding))
        propiedades = pikepdf.Dictionary({
            f'/P{i}': pikepdf.Dictionary(ActualText=pikepdf.String('Correo ana@example.com')) for i in range(3)})
        recursos = pdf.make_indirect(pikepdf.Dictionary(
            XObject=objetos, Font=pikepdf.Dictionary(F0=letra), Properties=propiedades))
        for i in range(3):
            contenido = (f'q 200 0 0 200 100 400 cm /Im{i} Do Q /Span /P{i} BDC BT /F0 12 Tf 60 700 Td '
                         f'(Correo ana@example.com) Tj ET EMC')
            pdf.pages.append(pikepdf.Page(pdf.make_indirect(pikepdf.Dictionary(
                Type=pikepdf.Name.Page, MediaBox=[0, 0, 595, 842], Resources=recursos,
                Contents=pdf.make_stream(contenido.encode())))))
        salida = io.BytesIO()
        pdf.save(salida)
        return salida.getvalue()


def centros(documento):
    return [pagina.get_pixmap().pixel(200, 342) for pagina in documento]


CASOS = {
    'numerar-paginas': {},
    'marca-de-tiempo': {'modo': 'visible', 'fecha': '2026-10-08T16:30:45+02:00'},
    'marca-de-agua': {'texto': 'COPIA', 'encima': False},
    'anonimizar-pdf': {'tipos': ['correo']},
}


@pytest.mark.parametrize('ruta', CASOS)
def test_las_imagenes_siguen_en_su_hoja(cliente, ruta):
    from storage import storage

    datos = documento_compartido()
    with fitz.open('pdf', datos) as original:
        assert centros(original) == COLORES
    archivo = storage.save_upload(SESION, subida(datos, 'memoria.pdf'))
    respuesta = cliente.post(f'/api/tools/{ruta}', headers={'X-Session-Id': SESION},
                             json={'file_ids': [archivo.id], **CASOS[ruta]})
    assert respuesta.status_code == 201, respuesta.json
    with fitz.open(storage.path_of(SESION, respuesta.json['files'][0]['id'])) as final:
        assert centros(final) == COLORES


def test_numerar_no_escribe_en_los_recursos_compartidos(cliente):
    """La hoja que no se numera conserva los suyos, sin la letra del número."""
    from storage import storage

    archivo = storage.save_upload(SESION, subida(documento_compartido(), 'memoria.pdf'))
    respuesta = cliente.post('/api/tools/numerar-paginas', headers={'X-Session-Id': SESION},
                             json={'file_ids': [archivo.id], 'desde': 2})
    with fitz.open(storage.path_of(SESION, respuesta.json['files'][0]['id'])) as final:
        assert centros(final) == COLORES
        letras = [{letra[4] for letra in pagina.get_fonts()} for pagina in final]
        assert letras == [{'F0'}, {'F0', 'CajaTexto'}, {'F0', 'CajaTexto'}]
