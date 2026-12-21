#!/usr/bin/env python3
"""Compara dos salidas del mismo caso de PDF, aunque usen motores distintos.

    backend/.venv/bin/python scripts/comparar-pdf-estructural.py flask.pdf android.pdf

Examina texto, giros, enlaces, índice y formularios. Devuelve 1 cuando
encuentra diferencias y 2 cuando no puede inspeccionar los PDF.
"""
import argparse
import difflib
import json
import sys
from decimal import Decimal
from pathlib import Path

import fitz
import pikepdf


def destino(enlace):
    claves = ('kind', 'page', 'to', 'zoom', 'view', 'dest', 'nameddest', 'file', 'uri')
    resultado = {clave: enlace[clave] for clave in claves if clave in enlace}
    punto = resultado.get('to')
    if isinstance(punto, fitz.Point):
        resultado['to'] = [round(coordenada, 2) for coordenada in punto]
    return resultado


def registrar_campos(campos, nombres, registrados, visitados, prefijo=''):
    for campo in campos:
        referencia = campo.objgen
        if campo.is_indirect and referencia in visitados:
            continue
        if campo.is_indirect:
            visitados.add(referencia)
        nombre = str(campo.get('/T', ''))
        completo = f'{prefijo}.{nombre}' if prefijo and nombre else nombre or prefijo
        if nombre:
            registrados.append(completo)
            if campo.is_indirect:
                nombres[referencia] = completo
        registrar_campos(campo.get('/Kids', ()), nombres, registrados, visitados, completo)


def destinos_nombrados(pdf):
    paginas = {pagina.objgen: n for n, pagina in enumerate(pdf.pages, start=1)}
    arbol = pdf.Root.get('/Names', {}).get('/Dests')
    destinos = dict(pikepdf.NameTree(arbol).items()) if arbol is not None else {}
    for nombre, destino in pdf.Root.get('/Dests', {}).items():
        destinos.setdefault(str(nombre)[1:], destino)
    resultado = {}
    for nombre, destino in destinos.items():
        if isinstance(destino, pikepdf.Dictionary):
            destino = destino.get('/D')
        if isinstance(destino, pikepdf.Array) and destino:
            pagina, *vista = destino
            pagina = paginas.get(pagina.objgen) if isinstance(pagina, pikepdf.Dictionary) else pagina
            resultado[nombre] = [pagina, [float(v) if isinstance(v, Decimal) else
                                          v if isinstance(v, int) or v is None else str(v) for v in vista]]
    return resultado


def inventario(ruta):
    with fitz.open(ruta) as documento, pikepdf.open(ruta) as pdf:
        paginas = []
        for pagina in documento:
            paginas.append({
                'texto': ' '.join(pagina.get_text().split()),
                'giro': pagina.rotation,
                'enlaces': [destino(enlace) for enlace in pagina.get_links()],
                'campos': [(campo.field_name, campo.field_value) for campo in pagina.widgets()],
            })

        indice = []
        for nivel, titulo, pagina, enlace in documento.get_toc(simple=False):
            indice.append({
                'nivel': nivel,
                'titulo': titulo,
                'pagina': pagina,
                'destino': destino(enlace),
                'plegado': enlace.get('collapse', False),
                'negrita': enlace.get('bold', False),
                'cursiva': enlace.get('italic', False),
                'color': [round(canal, 3) for canal in enlace.get('color', (0, 0, 0))],
            })

        formulario = pdf.Root.get('/AcroForm', {})
        nombres = {}
        registrados = []
        registrar_campos(formulario.get('/Fields', ()), nombres, registrados, set())
        calculo = [nombres.get(campo.objgen) for campo in formulario.get('/CO', ())]
        destinos = destinos_nombrados(pdf)

    return {'paginas': paginas, 'indice': indice, 'destinos_nombrados': destinos,
            'campos_registrados': sorted(registrados), 'calculo': calculo}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('referencia', type=Path)
    parser.add_argument('candidata', type=Path)
    argumentos = parser.parse_args()
    try:
        referencia = inventario(argumentos.referencia)
        candidata = inventario(argumentos.candidata)
    except (OSError, RuntimeError, ValueError, pikepdf.PdfError) as error:
        print(f'No se pudo inspeccionar el PDF: {error}', file=sys.stderr)
        return 2
    if referencia != candidata:
        lineas = [json.dumps(datos, ensure_ascii=False, indent=2, sort_keys=True).splitlines(keepends=True)
                  for datos in (referencia, candidata)]
        sys.stdout.writelines(difflib.unified_diff(*lineas, str(argumentos.referencia), str(argumentos.candidata), lineterm='\n'))
        return 1
    print(f'Estructura coincidente en {len(referencia["paginas"])} páginas.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
