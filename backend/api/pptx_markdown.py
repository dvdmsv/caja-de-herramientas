"""Conserva las ilustraciones y los datos de los gráficos de PowerPoint."""

import re
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from defusedxml.ElementTree import fromstring
from defusedxml.common import DefusedXmlException
from markitdown.converters import PptxConverter
from openpyxl.utils.exceptions import InvalidFileException
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.opc.constants import CONTENT_TYPE, RELATIONSHIP_TYPE
from pptx.oxml.ns import qn

from api.enfasis_markdown import CURSIVA, NEGRITA, unir_trozos
from api.graficos_powerpoint import ESPACIO_CHARTEX, grafico_powerpoint
from api.imagenes_markdown import ImagenesOffice
from api.pdf_estructura import enlace_markdown, escapar_en_linea, _proteger_inicio
from api.rangos_chartex import RangosChartEx

_ESQUEMA = re.compile(r'^([a-z][a-z0-9+.-]*):', re.I)
_CONTROL = re.compile(r'[\x00-\x1f\x7f]')
_ESQUEMAS = {'http', 'https', 'mailto', 'tel', 'ftp', 'file'}
_MC = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'
_CHARTEX = '{' + ESPACIO_CHARTEX + '}'
_REFERENCIA_CHARTEX = f'{qn("a:graphic")}/{qn("a:graphicData")}/{_CHARTEX}chart'


def _parte_interna(parte, id_relacion, tipo):
    relacion = parte.rels.get(id_relacion) if id_relacion else None
    if relacion is not None and not relacion.is_external and relacion.reltype.rsplit('/', 1)[-1].lower() == tipo:
        return relacion.target_part
    return None


def _libro_adjunto(parte, id_relacion):
    libro = _parte_interna(parte, id_relacion, 'package')
    if libro is None or libro.content_type not in (CONTENT_TYPE.SML_SHEET, 'application/vnd.ms-excel.sheet.macroEnabled.12'):
        return None
    try:
        return RangosChartEx(libro.blob)
    except (BadZipFile, InvalidFileException, KeyError, OSError, ValueError):
        return None


def _preparar_alternativas(formas):
    # python-pptx sólo enumera formas de primer nivel. Seleccionamos la rama de ChartEx en memoria.
    for alternativa in formas._spTree.findall(_MC + 'AlternateContent'):
        compatible = next((opcion for opcion in alternativa.findall(_MC + 'Choice')
                           if next(opcion.iter(_CHARTEX + 'chart'), None) is not None), None)
        if compatible is not None:
            for forma in list(compatible):
                alternativa.addprevious(forma)
            formas._spTree.remove(alternativa)


def _es_verdad(valor):
    return valor is not None and valor.lower() not in ('0', 'false', 'off')


def _parrafo_markdown(parrafo):
    trozos = []
    for nodo in parrafo._p:
        if nodo.tag == qn('a:br'):
            trozos.append(('  \n', 0))
        elif nodo.tag in (qn('a:r'), qn('a:fld')):
            formato = nodo.find(qn('a:rPr')) if nodo.tag == qn('a:r') else None
            marca = 0 if formato is None else (NEGRITA * _es_verdad(formato.get('b')) | CURSIVA * _es_verdad(formato.get('i')))
            trozos.append((escapar_en_linea(nodo.findtext(qn('a:t')) or ''), marca))
    return _proteger_inicio(unir_trozos(trozos).strip())


def _texto_del_marco(marco):
    return '\n\n'.join(filter(None, map(_parrafo_markdown, marco.paragraphs)))


def _posicion(forma):
    return tuple(valor if valor is not None else -float('inf') for valor in (forma.top, forma.left))


class _PresentacionMarkdown(PptxConverter):
    def __init__(self):
        super().__init__()
        self.imagenes = ImagenesOffice()

    def _convert_picture_to_markdown(self, shape, **kwargs):
        # MarkItDown ordena las formas y llama aquí con el texto alternativo de cada aparición.
        propiedades = shape._element._nvXxPr.cNvPr
        alt = next((texto for campo in ('descr', 'title', 'name')
                    if (texto := propiedades.get(campo, '').strip())), '')
        datos, tipo, _ = self._get_image_info(shape)
        etiqueta = self.imagenes.identificar_datos(datos, tipo) if datos is not None else None
        ilustracion = self.imagenes.ilustracion(alt, etiqueta)
        enlace = propiedades.hlinkClick
        relacion = shape.part.rels.get(enlace.rId) if enlace is not None and enlace.rId else None
        if relacion is not None and relacion.is_external and relacion.reltype == RELATIONSHIP_TYPE.HYPERLINK:
            destino = relacion.target_ref.strip()
            esquema = _ESQUEMA.match(destino)
            if destino and not _CONTROL.search(destino) and (not esquema or esquema[1].lower() in _ESQUEMAS):
                ilustracion = enlace_markdown(ilustracion, destino)
        return f'\n\n{ilustracion}\n\n' if ilustracion else ''

    def _convert_table_to_markdown(self, tabla, **kwargs):
        # A mano y no por HTML: allí una barra dentro de una celda partía la fila.
        filas = [[' '.join(_texto_del_marco(celda.text_frame).split()) for celda in fila.cells] for fila in tabla.rows]
        if not filas:
            return ''
        filas.insert(1, ['---'] * len(filas[0]))
        return '\n\n' + '\n'.join('| ' + ' | '.join(fila) + ' |' for fila in filas) + '\n\n'

    def _convert_chart_to_markdown(self, chart):
        return '\n\n' + grafico_powerpoint(chart._element) + '\n\n'

    def _chart_ex(self, forma, referencia):
        parte = _parte_interna(forma.part, referencia.get(qn('r:id')), 'chartex')
        if parte is None:
            return '\n\n[unsupported chart]\n\n'
        try:
            contenido = fromstring(parte.blob, forbid_dtd=True)
        except (ParseError, DefusedXmlException):
            return '\n\n[unsupported chart]\n\n'
        return '\n\n' + grafico_powerpoint(contenido, lambda id_relacion: _libro_adjunto(parte, id_relacion)) + '\n\n'

    def formas_markdown(self, formas, titulo):
        _preparar_alternativas(formas)
        for forma in sorted(formas, key=_posicion):
            referencia = forma.element.find(_REFERENCIA_CHARTEX)
            if referencia is not None:
                yield self._chart_ex(forma, referencia)
            elif self._is_picture(forma):
                yield self._convert_picture_to_markdown(forma)
            elif self._is_table(forma):
                yield self._convert_table_to_markdown(forma.table)
            elif forma.has_chart:
                yield self._convert_chart_to_markdown(forma.chart)
            elif forma.has_text_frame:
                # Un párrafo por línea en blanco: seguidos, Markdown los junta en uno.
                texto = _texto_del_marco(forma.text_frame)
                if texto and forma == titulo:
                    texto = '# ' + ' '.join(texto.split())
                if texto:
                    yield f'\n\n{texto}\n\n'
            elif forma.shape_type == MSO_SHAPE_TYPE.GROUP:
                yield from self.formas_markdown(forma.shapes, titulo)


def pptx_a_markdown(ruta: str) -> str:
    # Se conservan los conversores de tablas e imágenes de MarkItDown. El recorrido
    # de formas incluye los gráficos ChartEx que MarkItDown omite.
    convertidor = _PresentacionMarkdown()
    presentacion = Presentation(ruta)
    bloques = []
    for numero, diapositiva in enumerate(presentacion.slides, 1):
        contenido = ''.join(convertidor.formas_markdown(diapositiva.shapes, diapositiva.shapes.title)).strip()
        contenido = re.sub(r'\n{3,}', '\n\n', contenido)
        bloques.append(f'<!-- Slide number: {numero} -->\n{contenido}'.rstrip())
        if diapositiva.has_notes_slide:
            marco = diapositiva.notes_slide.notes_text_frame
            notas = _texto_del_marco(marco) if marco is not None else ''
            if notas:
                bloques.append('### Notes:\n' + notas)
    return '\n\n'.join(filter(None, (*bloques, convertidor.imagenes.definiciones())))
