from pathlib import Path

import fitz

from tests.conftest import SESION, subida


def test_el_lote_no_deja_pdf_si_libreoffice_omite_un_documento(entorno, monkeypatch):
    entorno()
    from api.tools import documento_a_pdf as herramienta
    from app import create_app
    from storage import storage

    cliente = create_app('todo').test_client()
    cabeceras = {'X-Session-Id': SESION}
    nombres = ['primero.txt', 'segundo.txt']
    entradas = [storage.save_upload(SESION, subida(nombre.encode(), nombre)) for nombre in nombres]
    peticion = {'file_ids': [entrada.id for entrada in entradas]}
    carpeta = Path(storage.session_dir(SESION))
    anteriores = set(carpeta.iterdir())

    def crear_pdf(ruta, destino):
        with fitz.open() as pdf:
            pdf.new_page()
            pdf.save(Path(destino) / f'{Path(ruta).stem}.pdf')

    def convertir_primero(origenes, destino):
        crear_pdf(origenes[0], destino)

    def convertir_lote(origenes, destino):
        for ruta in origenes:
            crear_pdf(ruta, destino)

    with monkeypatch.context() as cambios:
        cambios.setattr(herramienta, '_convertir', convertir_primero)
        respuesta = cliente.post('/api/tools/documento-a-pdf', headers=cabeceras, json=peticion)

    assert respuesta.status_code == 422
    assert 'segundo.txt' in respuesta.get_json()['error']
    assert set(carpeta.iterdir()) == anteriores
    assert [Path(storage.path_of(SESION, entrada.id)).read_text(encoding='utf-8') for entrada in entradas] == nombres

    monkeypatch.setattr(herramienta, '_convertir', convertir_lote)
    respuesta = cliente.post('/api/tools/documento-a-pdf', headers=cabeceras, json=peticion)
    assert respuesta.status_code == 201
    assert [archivo['name'] for archivo in respuesta.get_json()['files']] == ['primero.pdf', 'segundo.pdf']
