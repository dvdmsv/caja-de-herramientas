"""Comprobar firmas sobre un corpus que también pasa el motor de Android.

Son PDF firmados con certificados inventados: varios algoritmos, varias firmas,
certificación, sellos de tiempo, campos bloqueados y toda clase de cambios
después de firmar. Android comprueba los mismos en `InspeccionCorpusTest.java`.
"""
import json
from pathlib import Path

import pytest

CORPUS = Path(__file__).resolve().parents[2] / 'docs/paridad/firmas'
ESPERADO = json.loads((CORPUS / 'esperado.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('nombre', ESPERADO)
def test_se_dice_lo_que_paso_con_cada_firma(entorno, nombre):
    entorno()
    from api.tools.comprobar_firmas import _firmas_de

    firmas = _firmas_de(str(CORPUS / nombre), nombre)

    obtenido = [{**{clave: firma[clave] for clave in esperada if clave not in ('con_error', 'sellada')},
                 'con_error': firma['error'] is not None, 'sellada': firma['sello_tiempo'] is not None}
                for firma, esperada in zip(firmas, ESPERADO[nombre], strict=True)]
    assert obtenido == ESPERADO[nombre]


def test_lo_que_mas_importa_no_depende_del_archivo_de_esperados():
    """Si alguien regenera `esperado.json` con un fallo dentro, esto lo dice."""
    def cambios(nombre):
        return [firma['cambios'] for firma in ESPERADO[nombre]]

    # Que firme una segunda persona, o rellenar lo que no está bloqueado, no es alterar el documento.
    assert cambios('dos-firmas.pdf') == cambios('casilla-vacia-firmada.pdf') == ['campos de formulario rellenados', 'nada']
    assert cambios('bloqueo-incluye.pdf') == ['campos de formulario rellenados']
    # Tocar un campo bloqueado, una página o una nota, sí.
    for nombre in ('bloqueo-incluido', 'contenido', 'anota', 'pagina-nueva', 'gira'):
        assert cambios(f'{nombre}.pdf') == ['cambios en el contenido'], nombre
    # Y un byte cambiado en lo firmado o en el certificado se nota.
    assert [ESPERADO[f'manipulada-{que}.pdf'][0]['intacta'] for que in ('contenido', 'firma')] == [False, False]
