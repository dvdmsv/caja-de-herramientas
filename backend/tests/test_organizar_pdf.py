from pathlib import Path

import fitz
import pikepdf as p
import pytest

from tests.conftest import SESION, subida


MUESTRA = Path(__file__).parents[2] / 'docs/paridad/organizar-referencia.pdf'


@pytest.fixture
def cliente_y_archivo(entorno):
    entorno()
    from app import create_app
    from storage import storage
    cliente = create_app('todo').test_client()
    archivo = storage.save_upload(SESION, subida(MUESTRA.read_bytes(), MUESTRA.name))
    return cliente, archivo


def pedir(cliente_y_archivo, paginas):
    cliente, archivo = cliente_y_archivo
    return cliente.post('/api/tools/organizar-pdf', headers={'X-Session-Id': SESION},
                        json={'file_ids': [archivo.id], 'paginas': paginas})


@pytest.mark.parametrize('repetir', [False, True])
def test_organizar_conserva_formulario_y_destinos_y_gira_cada_salida(cliente_y_archivo, repetir):
    from storage import storage

    orden = [(3, 180), (1, 0), (1, 90), (3, 0), (5, 0)] if repetir else [(3, 90), (1, 0), (5, 0)]
    peticion = [{'numero': n, **({'rotacion': giro} if giro else {})} for n, giro in orden]
    r = pedir(cliente_y_archivo, peticion)
    assert r.status_code == 201
    ruta = storage.path_of(SESION, r.json['files'][0]['id'])
    with fitz.open(ruta) as doc:
        assert [p.rotation for p in doc] == ([270, 0, 90, 90, 0] if repetir else [180, 0, 0])
        assert [p.get_text().splitlines()[0] for p in doc] == [f'Hoja {n}' for n, _ in orden]
        for pagina in doc:
            widgets = [(w.field_name, w.field_value) for w in pagina.widgets()]
            numero = orden[pagina.number][0]
            esperados = {3: [('grupo.activo', 'Valor retenido')], 1: [('portada', 'Original')]}
            assert widgets == esperados.get(numero, [])

    with p.open(ruta) as doc:
        paginas = list(doc.pages)
        assert len({pg.objgen for pg in paginas}) == len(orden)
        portada, grupo = doc.Root.AcroForm.Fields
        activo, = grupo.Kids
        assert str(activo.T) == 'activo' and list(doc.Root.AcroForm.CO) == [activo]
        if repetir:
            for campo, indices in [(activo, (0, 3)), (portada, (1, 2))]:
                assert [hijo.P.objgen for hijo in campo.Kids] == [paginas[n].objgen for n in indices]
                assert len({hijo.objgen for hijo in campo.Kids}) == 2
                for n, hijo in zip(indices, campo.Kids):
                    assert hijo in paginas[n].Annots

        nombres = p.NameTree(doc.Root.Names.Dests)
        assert set(nombres) == {'activo'}
        assert list(nombres['activo']) == [paginas[0].obj, p.Name.XYZ, 75, 250, 1.5]
        for n in ([0, 3] if repetir else [0]):
            enlace, = [a for a in paginas[n].Annots if a.Subtype == p.Name.Link]
            assert list(enlace.Dest) == [paginas[1].obj, p.Name.Fit]
        for n in ([1, 2] if repetir else [1]):
            enlaces = [a.A for a in paginas[n].Annots if a.Subtype == p.Name.Link]
            assert [a.S for a in enlaces] == [p.Name.GoTo, p.Name.URI, p.Name.GoToR, p.Name.Named]
            assert str(enlaces[0].D) == 'activo' and str(enlaces[2].F) == 'otro.pdf'
        indice = doc.Root.Outlines.First
        assert str(indice.Title) == 'Grupo plegado' and indice.Count == -1 and indice.F == 3
        assert '/A' not in indice and '/Dest' not in indice
        assert str(indice.First.A.D) == 'activo'
        assert indice.Next.Next.A.S == p.Name.URI and '/Next' not in indice.Next.Next


@pytest.mark.parametrize('paginas', [[], [None], [{'numero': 1, 'rotacion': []}], [{'numero': 1, 'rotacion': False}], [{'numero': 6}]])
def test_organizar_devuelve_400_para_una_lista_invalida(cliente_y_archivo, paginas):
    assert pedir(cliente_y_archivo, paginas).status_code == 400
