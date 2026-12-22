"""Abrir una imagen: lo que Pillow no resuelve por su cuenta."""
import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from api import imaging

RAMPA = np.linspace(0, 1, 64)[None, :].repeat(16, axis=0)


@pytest.mark.parametrize('extension, valores', [
    ('png', (RAMPA * 65535).astype(np.uint16)),
    ('tif', (RAMPA * 65535).astype(np.uint16)),
    ('tif', RAMPA.astype(np.float32)),
    ('tif', (RAMPA * 255).astype(np.float32)),
])
def test_un_gris_de_16_bits_o_en_coma_flotante_no_sale_en_blanco(tmp_path, extension, valores):
    """Pillow los recorta en vez de escalarlos: una radiografía salía en blanco."""
    ruta = tmp_path / f'radiografia.{extension}'
    Image.fromarray(valores).save(ruta)

    with imaging.abrir(str(ruta), ruta.name) as imagen:
        obtenido = np.asarray(imaging.adaptar_modo(imagen, 'JPEG').convert('L')).astype(int)

    assert np.abs(obtenido - RAMPA * 255).max() <= 1


def test_un_gris_de_8_bits_se_queda_como_estaba(tmp_path):
    ruta = tmp_path / 'gris.png'
    Image.fromarray((RAMPA * 255).astype(np.uint8)).save(ruta)

    with imaging.abrir(str(ruta), ruta.name) as imagen:
        assert imagen.mode == 'L' and imagen.format == 'PNG'


CORPUS = Path(__file__).resolve().parents[2] / 'docs/paridad/imagenes'


@pytest.mark.parametrize('nombre, colores', json.loads((CORPUS / 'esperado.json').read_text(encoding='utf-8')).items())
def test_los_colores_del_corpus_compartido_con_android(nombre, colores):
    """Sobre blanco y en sRGB. Android comprueba los mismos en `offline.spec.ts`."""
    with imaging.abrir(str(CORPUS / nombre), nombre) as imagen:
        plana = imaging.adaptar_modo(imagen, 'JPEG')
        obtenidos = [plana.getpixel(punto) for punto in ((30, 20), (90, 20), (30, 60), (90, 60))]

    assert np.abs(np.array(obtenidos) - np.array(colores)).max() <= 3


def test_un_tiff_rgba_sin_comprimir_con_perfil_no_tumba_el_proceso(tmp_path):
    """En otro proceso, porque el fallo era una violación de segmento."""
    import subprocess
    import sys
    from pathlib import Path

    from PIL import Image, ImageCms

    ruta = tmp_path / 'perfil.tiff'
    perfil = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    Image.new('RGBA', (64, 48), (200, 40, 30, 128)).save(ruta, icc_profile=perfil)
    guion = ('import sys; from api import imaging; i = imaging.abrir(sys.argv[1], "perfil.tiff"); '
             'print(i.mode, i.size, i.getpixel((5, 5))[3])')
    proceso = subprocess.run([sys.executable, '-c', guion, str(ruta)], capture_output=True, text=True,
                             cwd=Path(__file__).resolve().parents[1], timeout=60)
    assert proceso.returncode == 0, proceso.stderr
    assert proceso.stdout.split() == ['RGBA', '(64,', '48)', '128']
