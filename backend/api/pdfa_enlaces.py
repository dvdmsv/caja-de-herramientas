"""Conservar enlaces locales y URI al reescribir un PDF para archivado."""
from functools import cache
from math import isfinite
from numbers import Number

import fitz
import pikepdf as pdf

from api import progreso
from api.pdf_geometria import matriz_pagina
from errors import ApiError

MODOS = {'/Fit': 0, '/FitB': 0, '/FitH': 1, '/FitBH': 1, '/FitV': 1, '/FitBV': 1,
         '/FitR': 4, '/XYZ': 3}
OCULTO_O_NO_VISIBLE = 1 | 2 | 32


def _destino(origen, valor):
    if isinstance(valor, (pdf.String, pdf.Name)):
        raiz = origen.Root
        moderno = raiz.get('/Names', pdf.Dictionary()).get('/Dests')
        antiguo = raiz.get('/Dests', pdf.Dictionary())
        if isinstance(valor, pdf.Name):
            legado = antiguo.get(str(valor))
            if legado is not None:
                valor = legado
            elif moderno is not None:
                valor = pdf.NameTree(moderno).get(str(valor)[1:])
        else:
            nombre = str(valor)
            valor = pdf.NameTree(moderno).get(nombre) if moderno is not None else None
            if valor is None and nombre:
                valor = antiguo.get('/' + nombre)
    if isinstance(valor, pdf.Dictionary):
        valor = valor.get('/D')
    return valor if isinstance(valor, pdf.Array) and len(valor) >= 2 else None


def _numero(valor):
    return isinstance(valor, Number) and isfinite(valor)


def _dimensiones(modo, valores, matriz):
    a, b, c, d, e, f = matriz
    cambia_ejes = a == 0

    def aplicar(n, factor, desplazamiento):
        return None if n is None else float(n) * factor + desplazamiento

    if modo == '/XYZ':
        x, y, zoom = valores
        return (modo, aplicar(y, c, e) if cambia_ejes else aplicar(x, a, e),
                aplicar(x, b, f) if cambia_ejes else aplicar(y, d, f), zoom)
    if modo == '/FitR':
        return (modo, *fitz.Rect(*valores).transform(matriz))
    if modo.endswith('H'):
        x, = valores
        return (modo[:-1] + 'V', aplicar(x, c, e)) if cambia_ejes else (modo, aplicar(x, d, f))
    if modo.endswith('V'):
        x, = valores
        return (modo[:-1] + 'H', aplicar(x, b, f)) if cambia_ejes else (modo, aplicar(x, a, e))
    return (modo,)


def restaurar_enlaces(original: str, convertido: str, salida: str) -> bool:
    with (pdf.open(original) as origen, pdf.open(convertido) as destino,
          fitz.open(original) as fuente, fitz.open(convertido) as resultado):
        if len(origen.pages) != len(destino.pages):
            raise ApiError('La conversión ha cambiado el número de páginas.', 422)
        paginas = {pagina.objgen: n for n, pagina in enumerate(origen.pages)}

        @cache
        def transformar(n):
            return matriz_pagina(fuente[n]) * ~matriz_pagina(resultado[n])

        cambiado = False
        for n, pagina in enumerate(origen.pages):
            progreso.comprobar_cancelacion()
            enlaces = []
            for enlace in pagina.obj.get('/Annots', ()):
                if not isinstance(enlace, pdf.Dictionary) or enlace.get('/Subtype') != pdf.Name.Link:
                    continue
                banderas = enlace.get('/F', 0)
                if _numero(banderas) and int(banderas) & OCULTO_O_NO_VISIBLE:
                    continue
                rect = enlace.get('/Rect', ())
                if not isinstance(rect, pdf.Array) or len(rect) != 4 or not all(_numero(v) for v in rect):
                    continue
                nuevo = pdf.Dictionary(Type=pdf.Name.Annot, Subtype=pdf.Name.Link, F=4,
                                       Border=pdf.Array([0, 0, 0]),
                                       Rect=pdf.Array(fitz.Rect(*rect).normalize().transform(transformar(n))))
                accion = enlace.get('/A', pdf.Dictionary())
                if not isinstance(accion, pdf.Dictionary):
                    continue
                tipo = accion.get('/S')
                if tipo == pdf.Name.URI and isinstance(accion.get('/URI'), pdf.String) and str(accion.URI):
                    nuevo.A = pdf.Dictionary(S=pdf.Name.URI, URI=pdf.String(bytes(accion.URI)))
                elif tipo is None or tipo == pdf.Name.GoTo:
                    valor = _destino(origen, accion.get('/D') if tipo else enlace.get('/Dest'))
                    if valor is None or not isinstance(valor[0], pdf.Dictionary):
                        continue
                    numero = paginas.get(valor[0].objgen)
                    modo, *coordenadas = list(valor)[1:]
                    if (numero is None or MODOS.get(str(modo)) != len(coordenadas)
                            or any(not _numero(v) and (v is not None or modo == pdf.Name.FitR) for v in coordenadas)):
                        continue
                    vista, *posicion = _dimensiones(str(modo), coordenadas, transformar(numero))
                    nuevo.Dest = pdf.Array([destino.pages[numero].obj, pdf.Name(vista), *posicion])
                else:
                    continue
                enlaces.append(destino.make_indirect(nuevo))
            if enlaces:
                final = destino.pages[n].obj
                otros = [a for a in final.get('/Annots', ())
                         if isinstance(a, pdf.Dictionary) and a.get('/Subtype') != pdf.Name.Link]
                final.Annots = pdf.Array([*otros, *enlaces])
                cambiado = True
        if cambiado:
            destino.save(salida)
        return cambiado
