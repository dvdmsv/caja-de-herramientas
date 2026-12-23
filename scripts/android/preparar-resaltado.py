#!/usr/bin/env python3
"""Empaqueta el Pygments del backend para que Pyodide lo lea sin red."""

import importlib.metadata
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


BACKEND = Path(__file__).resolve().parents[2] / 'backend'
VERSION = re.search(r'^Pygments==(\S+)$', (BACKEND / 'requirements.txt').read_text(), re.M)[1]


def empaquetar(archivo: ZipFile, nombre: str, datos: bytes) -> None:
    # La misma versión produce el mismo recurso aunque se construya otro día.
    archivo.writestr(ZipInfo(nombre), datos, compress_type=ZIP_DEFLATED)


def desde_instalacion(archivo: ZipFile) -> bool:
    try:
        paquete = importlib.metadata.distribution('Pygments')
    except importlib.metadata.PackageNotFoundError:
        return False
    if paquete.version != VERSION or not paquete.files:
        return False
    for entrada in sorted(paquete.files):
        if entrada.parts[0] == 'pygments' and '__pycache__' not in entrada.parts:
            empaquetar(archivo, entrada.as_posix(), paquete.locate_file(entrada).read_bytes())
        elif entrada.name == 'LICENSE':
            empaquetar(archivo, 'LICENSE', paquete.locate_file(entrada).read_bytes())
    return True


def desde_wheel(archivo: ZipFile) -> None:
    with TemporaryDirectory(prefix='caja-pygments-') as descarga:
        subprocess.run(
            [sys.executable, '-m', 'pip', 'download', '--disable-pip-version-check',
             '--no-deps', '--no-cache-dir', '--only-binary=:all:', '--dest', descarga,
             f'Pygments=={VERSION}'],
            check=True,
        )
        with ZipFile(next(Path(descarga).glob('*.whl'))) as wheel:
            for entrada in sorted(wheel.namelist()):
                if entrada.startswith('pygments/') and not entrada.endswith('/'):
                    empaquetar(archivo, entrada, wheel.read(entrada))
                elif entrada.endswith('/LICENSE'):
                    empaquetar(archivo, 'LICENSE', wheel.read(entrada))


def generar(destino: Path) -> None:
    destino.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.resaltado-', dir=destino.parent) as temporal:
        generado = Path(temporal) / destino.name
        with ZipFile(generado, 'w') as archivo:
            if not desde_instalacion(archivo):
                desde_wheel(archivo)
            empaquetar(archivo, 'resaltado_markdown.py', (BACKEND / 'api/resaltado_markdown.py').read_bytes())
            empaquetar(archivo, 'VERSION', VERSION.encode())
            if 'LICENSE' not in archivo.namelist():
                raise RuntimeError('No se encuentra la licencia de Pygments.')
        generado.replace(destino)


if __name__ == '__main__':
    generar(Path(sys.argv[1]))
