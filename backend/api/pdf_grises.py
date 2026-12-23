"""Reintegra el dibujo convertido por Ghostscript en la estructura del original."""
import re
from dataclasses import dataclass
from math import isfinite
from numbers import Number

import fitz
import pikepdf as pdf

from api import progreso
from api.pdf_geometria import matriz_pagina
from errors import ApiError

_NUMERO = r'[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)'
_COLOR_DA = re.compile(rf'(?<!\S)({_NUMERO}(?:\s+{_NUMERO}){{2,3}})\s+(rg|RG|k|K)(?=\s|$)')


@dataclass
class Apariencia:
    flujo: pdf.Object
    recursos: pdf.Object | None
    caja: fitz.Rect

    @property
    def escala(self) -> float:
        return min(1, 14400 / max(self.caja.width, self.caja.height))

    @property
    def pagina(self) -> tuple[float, float]:
        return max(8, self.caja.width * self.escala), max(8, self.caja.height * self.escala)


def _anotaciones(paginas):
    for pagina in paginas:
        progreso.comprobar_cancelacion()
        for anotacion in pagina.obj.get('/Annots', ()):
            if isinstance(anotacion, pdf.Dictionary):
                yield pagina, anotacion


def _apariencias(documento: pdf.Pdf) -> list[Apariencia]:
    distintas = {}
    for pagina, anotacion in _anotaciones(documento.pages):
        apariencias = anotacion.get('/AP')
        if not isinstance(apariencias, pdf.Dictionary):
            continue
        for tipo in ('/N', '/R', '/D'):
            normal = apariencias.get(tipo)
            flujos = normal.values() if isinstance(normal, pdf.Dictionary) else (normal,)
            for flujo in flujos:
                if not isinstance(flujo, pdf.Stream) or flujo.objgen in distintas:
                    continue
                caja = flujo.get('/BBox')
                if (not isinstance(caja, pdf.Array) or len(caja) != 4
                        or any(not isinstance(n, Number) or not isfinite(n) for n in caja)):
                    continue
                rect = fitz.Rect(*caja).normalize()
                if not rect.is_empty:
                    distintas[flujo.objgen] = Apariencia(flujo, flujo.get('/Resources', pagina.resources), rect)
    return list(distintas.values())


def _numeros(valores) -> str:
    return ' '.join(f'{v:.10f}' for v in valores)


def preparar_grises(origen: str, intermedio: str) -> bool:
    """Añade páginas auxiliares para convertir cada estado de apariencia sin aplanarlo."""
    with pdf.open(origen) as documento:
        apariencias = _apariencias(documento)
        if not apariencias:
            return False
        for apariencia in apariencias:
            progreso.comprobar_cancelacion()
            caja, escala = apariencia.caja, apariencia.escala
            flujo = documento.make_stream(apariencia.flujo.read_bytes(), Type=pdf.Name.XObject,
                                          Subtype=pdf.Name.Form, BBox=pdf.Array(caja))
            if apariencia.recursos is not None:
                flujo.Resources = apariencia.recursos
            if '/Group' in apariencia.flujo:
                flujo.Group = apariencia.flujo.Group
            pagina = documento.add_blank_page(page_size=apariencia.pagina)
            pagina.Resources = pdf.Dictionary(XObject=pdf.Dictionary(A=flujo))
            matriz = _numeros((escala, 0, 0, escala, -caja.x0 * escala, -caja.y0 * escala))
            pagina.Contents = documento.make_stream(f'q {matriz} cm /A Do Q\n'.encode('ascii'))
        documento.save(intermedio)
        return True


def _copiar_dibujo(destino, origen, pagina, objeto, matriz, es_apariencia=False):
    contenidos = pagina.obj.get('/Contents')
    flujos = contenidos if isinstance(contenidos, pdf.Array) else (contenidos,)
    instrucciones = '\nq '.encode() + _numeros(matriz).encode('ascii') + b' cm\n'
    instrucciones += b'\n'.join(f.read_bytes() for f in flujos if isinstance(f, pdf.Stream)) + b'\nQ\n'
    if es_apariencia:
        objeto.write(instrucciones)
    else:
        objeto.Contents = destino.make_stream(instrucciones)
    objeto.Resources = destino.copy_foreign(origen.make_indirect(pagina.resources))
    grupo = pagina.obj.get('/Group')
    if grupo is not None:
        objeto.Group = destino.copy_foreign(origen.make_indirect(grupo))
    elif '/Group' in objeto:
        del objeto['/Group']


def _gris(valores):
    rgb = [min(1.0, max(0.0, float(v))) for v in valores]
    if len(rgb) == 4:
        rgb = [1 - min(1, c + rgb[3]) for c in rgb[:3]]
    return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]


def _tinta(diccionario, claves):
    for clave in claves:
        valor = diccionario.get(clave)
        if isinstance(valor, pdf.Array) and len(valor) in (3, 4) and all(isinstance(v, Number) for v in valor):
            diccionario[clave] = pdf.Array([round(_gris(valor), 8)])


def _apariencia_predeterminada(diccionario):
    da = diccionario.get('/DA')
    if not isinstance(da, pdf.String):
        return

    def convertir(coincidencia):
        componentes, operador = coincidencia.groups()
        valores = componentes.split()
        if len(valores) != (3 if operador.lower() == 'rg' else 4):
            return coincidencia[0]
        return f'{_gris(valores):.8f} {"g" if operador.islower() else "G"}'

    original = str(da)
    gris = _COLOR_DA.sub(convertir, original)
    if gris != original:
        diccionario.DA = pdf.String(gris)


def _convertir_tintas(documento):
    for _, anotacion in _anotaciones(documento.pages):
        _tinta(anotacion, ('/C', '/IC'))
        aspecto = anotacion.get('/MK')
        if isinstance(aspecto, pdf.Dictionary):
            _tinta(aspecto, ('/BC', '/BG'))
        _apariencia_predeterminada(anotacion)

    formulario = documento.Root.get('/AcroForm')
    if isinstance(formulario, pdf.Dictionary):
        visitados = set()
        por_leer = [formulario, *formulario.get('/Fields', ())]
        while por_leer:
            campo = por_leer.pop()
            if not isinstance(campo, pdf.Dictionary) or (campo.is_indirect and campo.objgen in visitados):
                continue
            if campo.is_indirect:
                visitados.add(campo.objgen)
            _apariencia_predeterminada(campo)
            por_leer.extend(campo.get('/Kids', ()))


def reintegrar_grises(origen: str, convertido: str, salida: str) -> None:
    with (pdf.open(origen) as destino, pdf.open(convertido) as gris,
          fitz.open(origen) as geometria, fitz.open(convertido) as geometria_gris):
        apariencias = _apariencias(destino)
        total = len(destino.pages)
        if len(gris.pages) != total + len(apariencias):
            raise ApiError('El motor cambió el número de páginas durante la conversión.', 422)
        for n, pagina in enumerate(destino.pages):
            progreso.comprobar_cancelacion()
            original, procesada = geometria[n], geometria_gris[n]
            if not _misma_medida(procesada, (original.rect.width, original.rect.height)):
                raise ApiError('El motor cambió las dimensiones de una página.', 422)
            matriz = matriz_pagina(procesada) * ~matriz_pagina(original)
            _copiar_dibujo(destino, gris, gris.pages[n], pagina.obj, matriz)
            if '/Thumb' in pagina.obj:
                del pagina.obj['/Thumb']
        for n, apariencia in enumerate(apariencias, total):
            progreso.comprobar_cancelacion()
            procesada = geometria_gris[n]
            if not _misma_medida(procesada, apariencia.pagina):
                raise ApiError('El motor cambió las dimensiones de una anotación.', 422)
            caja, escala = apariencia.caja, apariencia.escala
            visual = fitz.Matrix(escala, 0, 0, -escala, -caja.x0 * escala, apariencia.pagina[1] + caja.y0 * escala)
            _copiar_dibujo(destino, gris, gris.pages[n], apariencia.flujo,
                           matriz_pagina(procesada) * ~visual, es_apariencia=True)
        _convertir_tintas(destino)
        destino.save(salida)


def _misma_medida(pagina, medidas):
    return max(abs(pagina.rect.width - medidas[0]), abs(pagina.rect.height - medidas[1])) <= 0.1
