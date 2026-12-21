"""Conserva los destinos internos durante la conversión de pdf2docx."""
import sys
from dataclasses import dataclass
from unittest.mock import patch

from docx.document import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt
from pdf2docx import Converter
from pdf2docx.common import docx
from pdf2docx.common.share import RectType
from pdf2docx.page.Page import Page
from pdf2docx.page.RawPageFitz import RawPageFitz
from pdf2docx.text.Line import Line

from api.pdf_estructura import enlaces_de_pagina


@dataclass(frozen=True)
class Salto:
    nombre: str


def _insertar_marcador(parrafo, posicion: int, nombre: str, numero: int) -> None:
    inicio = OxmlElement('w:bookmarkStart')
    final = OxmlElement('w:bookmarkEnd')
    inicio.set(qn('w:name'), nombre)
    inicio.set(qn('w:id'), str(numero))
    final.set(qn('w:id'), str(numero))
    parrafo.insert(posicion, inicio)
    parrafo.insert(posicion + 1, final)


def _primer_parrafo(cuerpo, desde: int):
    for elemento in list(cuerpo)[desde:]:
        for parrafo in elemento.iter(qn('w:p')):
            if parrafo.find(f'{qn("w:pPr")}/{qn("w:sectPr")}') is None:
                return parrafo
    return None


def _coordenadas(punto, matriz):
    x, y = punto
    a, b, c, d, e, f = matriz

    def eje(coef_x, coef_y, traslacion):
        if (coef_x and x is None) or (coef_y and y is None):
            return None
        return coef_x * (x or 0) + coef_y * (y or 0) + traslacion

    return eje(a, c, e), eje(b, d, f)


def _distancia(punto, caja):
    return sum(max(caja[i] - v, 0, v - caja[i + 2]) for i, v in enumerate(punto) if v is not None)


def convertir(origen: str, destino: str) -> None:
    # Los adaptadores de pdf2docx sólo viven en el proceso de conversión.
    extraer_enlaces = RawPageFitz._preprocess_hyperlinks
    escribir_pagina = Page.make_docx
    escribir_linea = Line.make_docx
    escribir_enlace = docx.add_hyperlink
    guardar_docx = Document.save
    destinos = {}
    marcadores: set[str] = set()
    saltos = []
    lineas = []
    recoger_lineas = False
    conversor = Converter(origen)

    def enlaces(raw):
        encontrados = extraer_enlaces(raw)
        for caja, uri in enlaces_de_pagina(conversor.fitz_doc, raw.page_engine, destinos):
            if uri.startswith('#'):
                encontrados.append({'type': RectType.HYPERLINK.value, 'bbox': tuple(caja),
                                    'uri': Salto(uri[1:].replace('-', '_'))})
        return encontrados

    def linea(linea_pdf, parrafo):
        posicion = len(parrafo._p)
        escribir_linea(linea_pdf, parrafo)
        if recoger_lineas and len(parrafo._p) > posicion:
            lineas.append((linea_pdf.bbox, parrafo._p, parrafo._p[posicion]))

    def pagina(pagina_pdf, documento):
        nonlocal recoger_lineas
        cuerpo = documento.element.body
        desde = len(cuerpo) - 1  # El último elemento contiene la sección actual.
        destinos_pagina = destinos.get(pagina_pdf.id, {})
        lineas.clear()
        recoger_lineas = bool(destinos_pagina)
        escribir_pagina(pagina_pdf, documento)
        if not destinos_pagina:
            return
        primero = _primer_parrafo(cuerpo, desde)
        if primero is None:
            vacio = documento.add_paragraph()
            vacio.paragraph_format.line_spacing = Pt(1)
            primero = vacio._p
        rotacion = conversor.fitz_doc[pagina_pdf.id].rotation_matrix
        for posicion, nombre in destinos_pagina.items():
            punto = _coordenadas(posicion, rotacion)
            parrafo = primero
            indice = int(parrafo.pPr is not None)
            if lineas and punto != (None, None):
                _, parrafo, primer_tramo = min(lineas, key=lambda candidato: _distancia(punto, candidato[0]))
                indice = parrafo.index(primer_tramo)
            nombre = nombre.replace('-', '_')
            _insertar_marcador(parrafo, indice, nombre, len(marcadores) + 1)
            marcadores.add(nombre)

    def hipervinculo(parrafo, uri, texto):
        if not isinstance(uri, Salto):
            return escribir_enlace(parrafo, uri, texto)
        enlace = OxmlElement('w:hyperlink')
        enlace.set(qn('w:anchor'), uri.nombre)
        tramo = parrafo.add_run(texto)
        tramo._r.addprevious(enlace)
        enlace.append(tramo._r)
        saltos.append((enlace, uri.nombre))
        return tramo

    def guardar(documento, ruta):
        for enlace, nombre in saltos:
            if nombre not in marcadores:
                for tramo in list(enlace):
                    enlace.addprevious(tramo)
                enlace.getparent().remove(enlace)
        guardar_docx(documento, ruta)

    try:
        with (patch.object(RawPageFitz, '_preprocess_hyperlinks', enlaces),
              patch.object(Page, 'make_docx', pagina),
              patch.object(Line, 'make_docx', linea),
              patch.object(docx, 'add_hyperlink', hipervinculo),
              patch.object(Document, 'save', guardar)):
            conversor.convert(destino)
    finally:
        conversor.close()


def main() -> None:
    convertir(*sys.argv[1:])
