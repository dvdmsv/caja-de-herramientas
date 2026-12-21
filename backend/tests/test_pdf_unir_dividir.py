"""Unir y dividir sin perder lo que el PDF lleva dentro.

Un PDF no son sólo páginas: tiene índice, enlaces internos y, si es un
formulario, campos rellenables. Copiar las páginas sueltas los pierde, y se
pierde en silencio: el archivo se abre igual y sólo se nota cuando alguien busca
el índice o pulsa un enlace.

Medido con pypdf 4.3.1, que es lo que se usaba antes: al **unir** conservaba
todo, pero al **dividir** dejaba el documento sin índice y con el enlace interno
apuntando a la página equivocada.
"""
from pathlib import Path

import fitz
import pikepdf
import pytest

from tests.conftest import SESION


def documento_completo(ruta, titulo='Doc'):
    """Un PDF de tres páginas con índice, un enlace interno y un campo."""
    d = fitz.open()
    for i in range(3):
        pagina = d.new_page()
        pagina.insert_text((72, 100), f'{titulo} · página {i + 1}', fontsize=14)
    # De la página 1 a la 3.
    d[0].insert_link({'kind': fitz.LINK_GOTO, 'from': fitz.Rect(72, 150, 250, 170), 'page': 2})
    campo = fitz.Widget()
    campo.field_name = f'nombre_{titulo}'
    campo.field_type = fitz.PDF_WIDGET_TYPE_TEXT
    campo.rect = fitz.Rect(72, 200, 300, 225)
    campo.field_value = 'valor'
    d[1].add_widget(campo)
    d.set_toc([[1, f'{titulo}: inicio', 1], [2, f'{titulo}: detalle', 3]])
    d.save(str(ruta), deflate=True)
    d.close()
    return str(ruta)


def inventario(ruta):
    with fitz.open(ruta) as d:
        return {
            'paginas': d.page_count,
            'indice': d.get_toc(),
            'enlaces': [(p.number + 1, l.get('page')) for p in d
                        for l in p.get_links() if l['kind'] == fitz.LINK_GOTO],
            'campos': sorted(w.field_name for p in d for w in p.widgets()),
        }


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


def subir(ruta):
    """Mete el archivo en la sesión como si lo hubiera subido el navegador."""
    from storage import storage

    from tests.conftest import subida
    with open(ruta, 'rb') as fh:
        return storage.save_upload(SESION, subida(fh.read(), ruta.split('/')[-1])).id


def test_unir_conserva_indice_enlaces_y_formularios(cliente, tmp_path):
    uno = documento_completo(tmp_path / 'uno.pdf', 'Uno')
    dos = documento_completo(tmp_path / 'dos.pdf', 'Dos')
    ids = [subir(uno), subir(dos)]

    respuesta = cliente.post('/api/tools/unir-pdf', headers={'X-Session-Id': SESION},
                             json={'file_ids': ids})
    assert respuesta.status_code == 201

    from storage import storage
    salida = storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])
    datos = inventario(salida)

    assert datos['paginas'] == 6
    # El índice del segundo documento se desplaza detrás del primero.
    assert datos['indice'] == [[1, 'Uno: inicio', 1], [2, 'Uno: detalle', 3],
                               [1, 'Dos: inicio', 4], [2, 'Dos: detalle', 6]]
    # Cada enlace sigue apuntando a su propia página 3, ya desplazada.
    assert datos['enlaces'] == [(1, 2), (4, 5)]
    assert datos['campos'] == ['nombre_Dos', 'nombre_Uno']


def test_unir_conserva_los_grupos_fuentes_y_orden_de_calculo(cliente):
    from storage import storage

    carpeta = Path(__file__).parents[2] / 'docs/paridad'
    ids = [subir(str(carpeta / f'unir-formulario-{n}.pdf')) for n in (1, 2)]
    respuesta = cliente.post('/api/tools/unir-pdf', headers={'X-Session-Id': SESION}, json={'file_ids': ids})
    assert respuesta.status_code == 201
    ruta = storage.path_of(SESION, respuesta.json['files'][0]['id'])
    with pikepdf.open(ruta) as doc:
        form = doc.Root.AcroForm
        portada, grupo, otra_portada, otro_grupo = form.Fields
        assert [str(c.T) for c in form.Fields] == ['portada', 'grupo', 'portada_2', 'grupo_2']
        assert list(form.CO) == [*grupo.Kids, *otro_grupo.Kids]
        assert form.SigFlags == 3 and form.NeedAppearances
        assert str(form.DR.Font['/F Uno'].BaseFont) == '/Helvetica'
        assert str(form.DR.Font['/F Uno_2'].BaseFont) == '/Courier'
        assert str(portada.DA) == '/F#20Uno 10 Tf 0 g'
        assert str(otra_portada.DA) == '/F#20Uno_2 10 Tf 0 g' and otra_portada.Q == 2
        assert str(otro_grupo.Kids[0].DA) == '/F#20Uno_2 12 Tf 0 g'
        for campo, pagina in zip(form.CO, [2, 3, 7, 8]):
            assert campo.objgen == doc.pages[pagina].Annots[0].objgen
            assert campo.P.objgen == doc.pages[pagina].objgen
        enlace = doc.pages[5].Annots[2]
        destinos = pikepdf.NameTree(doc.Root.Names.Dests)
        assert destinos[str(enlace.A.Next[0].D)].D[0].objgen == doc.pages[8].objgen
        assert destinos[str(enlace.AA.U.D)].D[0].objgen == doc.pages[7].objgen
        assert enlace.A.Next[1].N == pikepdf.Name.NextPage
    with fitz.open(ruta) as doc:
        pagina = doc[7]
        segundo, = pagina.widgets()
        segundo.field_value = 'Editado sólo en el segundo PDF'
        segundo.update()
        escrito = doc.tobytes()
    with fitz.open(stream=escrito) as doc:
        assert next(doc[2].widgets()).field_value == 'PDF 1, hoja 3'
        assert next(doc[7].widgets()).field_value == 'Editado sólo en el segundo PDF'


def test_dividir_conserva_indice_y_enlace(cliente, tmp_path):
    """Es lo que se perdía: sin índice y con el enlace a la página 0."""
    origen = documento_completo(tmp_path / 'origen.pdf', 'Uno')
    file_id = subir(origen)

    respuesta = cliente.post('/api/tools/dividir-pdf', headers={'X-Session-Id': SESION},
                             json={'file_ids': [file_id], 'modo': 'unico', 'paginas': '1,3'})
    assert respuesta.status_code == 201

    from storage import storage
    salida = storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])
    datos = inventario(salida)

    assert datos['paginas'] == 2
    assert datos['indice'] == [[1, 'Uno: inicio', 1], [2, 'Uno: detalle', 2]]
    # La página 3 del original es ahora la 2: el destino se reajusta.
    assert datos['enlaces'] == [(1, 1)]


def test_dividir_por_pagina_no_arrastra_el_recorte_anterior(cliente, tmp_path):
    """Cada archivo sale del original, no del recorte de antes."""
    origen = documento_completo(tmp_path / 'origen.pdf')
    file_id = subir(origen)

    respuesta = cliente.post('/api/tools/dividir-pdf', headers={'X-Session-Id': SESION},
                             json={'file_ids': [file_id], 'modo': 'por-pagina', 'paginas': '1-3'})
    assert respuesta.status_code == 201
    from storage import storage
    salidas = respuesta.get_json()['files']
    assert len(salidas) == 3
    for salida in salidas:
        assert inventario(storage.path_of(SESION, salida['id']))['paginas'] == 1


def test_el_campo_de_formulario_viaja_con_su_pagina(cliente, tmp_path):
    origen = documento_completo(tmp_path / 'origen.pdf', 'Form')
    file_id = subir(origen)

    respuesta = cliente.post('/api/tools/dividir-pdf', headers={'X-Session-Id': SESION},
                             json={'file_ids': [file_id], 'modo': 'unico', 'paginas': '2'})
    from storage import storage
    salida = storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])
    assert inventario(salida)['campos'] == ['nombre_Form']


@pytest.mark.parametrize('modo, cantidades', [('unico', [2]), ('por-pagina', [1, 1])])
def test_dividir_conserva_los_permisos_cifrados_en_cada_salida(cliente, modo, cantidades):
    from storage import storage

    ruta = Path(__file__).parents[2] / 'docs/paridad/proteger-permisos-referencia.pdf'
    with pikepdf.open(ruta) as original:
        permisos = original.encryption.P
    respuesta = cliente.post('/api/tools/dividir-pdf', headers={'X-Session-Id': SESION},
                             json={'file_ids': [subir(str(ruta))], 'modo': modo, 'paginas': '٣\u00a0١'})
    assert respuesta.status_code == 201
    salidas = respuesta.json['files']
    assert len(salidas) == len(cantidades)
    for salida, cantidad in zip(salidas, cantidades):
        destino = storage.path_of(SESION, salida['id'])
        with pikepdf.open(destino, password='permiso-de-prueba') as doc:
            assert doc.is_encrypted and doc.owner_password_matched
            assert doc.encryption.P == permisos
            assert len(doc.pages) == cantidad


def test_un_pdf_protegido_se_rechaza_diciendo_cual(cliente, tmp_path):
    protegido = tmp_path / 'protegido.pdf'
    d = fitz.open()
    d.new_page().insert_text((72, 100), 'secreto')
    d.save(str(protegido), encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw='x', user_pw='x')
    d.close()
    normal = documento_completo(tmp_path / 'normal.pdf')

    ids = [subir(normal), subir(str(protegido))]
    respuesta = cliente.post('/api/tools/unir-pdf', headers={'X-Session-Id': SESION},
                             json={'file_ids': ids})

    assert respuesta.status_code == 422
    assert 'protegido.pdf' in respuesta.get_json()['error']


def test_unir_pide_retirar_los_permisos_cifrados_antes_de_combinar(cliente):
    from storage import storage

    carpeta = Path(__file__).parents[2] / 'docs/paridad'
    ids = [subir(str(carpeta / nombre)) for nombre in ('unir-formulario-1.pdf', 'proteger-permisos-referencia.pdf')]
    respuesta = cliente.post('/api/tools/unir-pdf', headers={'X-Session-Id': SESION}, json={'file_ids': ids})
    assert respuesta.status_code == 422
    assert 'proteger-permisos-referencia.pdf' in respuesta.json['error']
    assert 'permisos cifrados' in respuesta.json['error']
    assert len(list(Path(storage.session_dir(SESION)).glob('*.pdf'))) == 2
