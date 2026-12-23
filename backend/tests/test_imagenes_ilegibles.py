"""MuPDF quita sin avisar las imágenes que no sabe leer si se guarda con `clean`."""
import fitz
import pikepdf
import pytest

from tests.conftest import pdf_con_imagen_ilegible, subida

SESION = 'e' * 32


@pytest.fixture
def cliente(entorno):
    from app import create_app
    return create_app('pesados').test_client()


def dibujadas(ruta) -> int:
    with pikepdf.open(ruta) as pdf:
        return sum(str(orden.operator) == 'Do' for pagina in pdf.pages for orden in pikepdf.parse_content_stream(pagina))


def pasar(cliente, slug, datos, **opciones) -> str:
    from storage import storage
    identificador = storage.save_upload(SESION, subida(datos, 'ilegible.pdf')).id
    respuesta = cliente.post(f'/api/tools/{slug}', headers={'X-Session-Id': SESION},
                             json={'file_ids': [identificador], **opciones})
    assert respuesta.status_code == 201, respuesta.get_json()
    return storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])


@pytest.mark.parametrize('como', ['danada', 'color-desconocido'])
@pytest.mark.parametrize('slug, opciones', [
    ('comprimir-pdf', {'nivel': 'ninguno'}),
    ('comprimir-pdf', {'nivel': 'ninguno', 'web': True}),
    ('comprimir-pdf', {'nivel': 'fuerte'}),
    ('comprimir-pdf', {'objetivo_mb': 0.01}),
    ('aplanar-pdf', {}),
    ('limpiar-metadatos', {'a_fondo': True}),
])
def test_la_imagen_que_mupdf_no_lee_sigue_en_su_pagina(cliente, como, slug, opciones):
    assert dibujadas(pasar(cliente, slug, pdf_con_imagen_ilegible(como), **opciones)) == 2


def test_la_limpieza_a_fondo_aplica_los_tachados_y_quita_las_miniaturas(cliente):
    with fitz.open(stream=pdf_con_imagen_ilegible('danada'), filetype='pdf') as documento:
        pagina = documento[0]
        pagina.add_redact_annot(pagina.search_for('bien')[0])
        miniatura = documento.get_new_xref()
        documento.update_object(miniatura, '<</Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8>>')
        documento.update_stream(miniatura, b'\0', new=True)
        documento.xref_set_key(pagina.xref, 'Thumb', f'{miniatura} 0 R')
        datos = documento.tobytes()
    with fitz.open(pasar(cliente, 'limpiar-metadatos', datos, a_fondo=True)) as limpio:
        texto = limpio[0].get_text()
        assert 'La primera foto' in texto and 'bien' not in texto
        assert not list(limpio[0].annots())
        assert limpio.xref_get_key(limpio[0].xref, 'Thumb')[0] == 'null'
