"""Coherencia entre las celdas y la cuadrícula de las tablas de pdf2docx."""
import os
from copy import copy
from pathlib import Path
from shutil import copyfileobj
from tempfile import NamedTemporaryFile
from zipfile import ZipFile

from lxml import etree


_W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
_DOCUMENTO = 'word/document.xml'


def _limites_fila(fila, columnas):
    if any(fila.find(f'{_W}trPr/{_W}{propiedad}') is not None
           for propiedad in ('gridBefore', 'gridAfter')):
        return {}
    columna = posicion = 0
    limites = {}
    for celda in fila.iterchildren(_W + 'tc'):
        ancho = celda.find(f'{_W}tcPr/{_W}tcW')
        extension = celda.find(f'{_W}tcPr/{_W}gridSpan')
        fusion = celda.find(f'{_W}tcPr/{_W}vMerge')
        # La continuación vertical puede conservar el ancho de la cuadrícula inicial.
        if fusion is not None and fusion.get(_W + 'val') != 'restart':
            return {}
        if ancho is None or ancho.get(_W + 'type') != 'dxa':
            return {}
        valor = ancho.get(_W + 'w', '')
        salto = extension.get(_W + 'val', '') if extension is not None else '1'
        if not valor.isdecimal() or not salto.isdecimal() or int(valor) < 1 or int(salto) < 1:
            return {}
        columna += int(salto)
        posicion += int(valor)
        limites[columna] = posicion
    return limites if columna == columnas else {}


def _ajustar_rejilla(tabla):
    modo = tabla.find(f'{_W}tblPr/{_W}tblLayout')
    if modo is None or modo.get(_W + 'type') != 'fixed':
        return False
    columnas = tabla.findall(f'{_W}tblGrid/{_W}gridCol')
    if len(columnas) < 2:
        return False
    limites = {0: 0}
    for fila in tabla.iterchildren(_W + 'tr'):
        for columna, posicion in _limites_fila(fila, len(columnas)).items():
            anterior = limites.setdefault(columna, posicion)
            # Cada celda redondea su ancho al twip más próximo.
            if abs(anterior - posicion) > columna:
                return False
    if len(limites) != len(columnas) + 1:
        return False
    anchos = [limites[i + 1] - limites[i] for i in range(len(columnas))]
    if min(anchos) < 1 or all(col.get(_W + 'w') == str(ancho) for col, ancho in zip(columnas, anchos)):
        return False
    for col, ancho in zip(columnas, anchos):
        col.set(_W + 'w', str(ancho))
    return True


def ajustar_rejillas_docx(ruta):
    """Escribe los anchos declarados por las celdas cuando definen toda la cuadrícula."""
    temporal = None
    try:
        with ZipFile(ruta) as original:
            with original.open(_DOCUMENTO) as xml:
                documento = etree.parse(xml, etree.XMLParser(resolve_entities=False))
            cambios = sum(_ajustar_rejilla(tabla) for tabla in documento.iter(_W + 'tbl'))
            if not cambios:
                return
            with NamedTemporaryFile(dir=Path(ruta).parent, suffix='.tmp', delete=False) as salida:
                temporal = Path(salida.name)
                with ZipFile(salida, 'w') as corregido:
                    corregido.comment = original.comment
                    for entrada in original.infolist():
                        with corregido.open(copy(entrada), 'w') as destino:
                            if entrada.filename == _DOCUMENTO:
                                documento.write(destino, encoding='UTF-8', xml_declaration=True, standalone=True)
                            else:
                                with original.open(entrada) as datos:
                                    copyfileobj(datos, destino)
        os.replace(temporal, ruta)
    finally:
        if temporal is not None:
            temporal.unlink(missing_ok=True)
