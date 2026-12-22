"""Datos personales que no están en ninguna página: metadatos e índice."""
import fitz
import pikepdf

from errors import ApiError

BORRADO = '[borrado]'
CAMPOS = ('title', 'author', 'subject', 'keywords', 'creator', 'producer')


def _sin_datos(texto: str, buscar) -> str:
    partes, desde = [], 0
    for inicio, fin, _ in buscar(texto):
        partes += [texto[desde:inicio], BORRADO]
        desde = fin
    return ''.join((*partes, texto[desde:]))


def _marcadores(documento, buscar):
    for xref in documento.get_outline_xrefs():
        tipo, titulo = documento.xref_get_key(xref, 'Title')
        if tipo == 'string' and buscar(titulo):
            yield xref, titulo


def _metadatos(documento, buscar) -> dict[str, str]:
    actuales = documento.metadata or {}
    return {clave: actuales[clave] for clave in CAMPOS if actuales.get(clave) and buscar(actuales[clave])}


def donde(documento, buscar) -> list[str]:
    """En qué sitios fuera de las páginas aparece algo de lo que se busca."""
    lugares = []
    if _metadatos(documento, buscar) or buscar(documento.get_xml_metadata()):
        lugares.append('metadatos')
    if next(_marcadores(documento, buscar), None):
        lugares.append('índice')
    return lugares


def borrar(documento, buscar) -> None:
    if cambios := _metadatos(documento, buscar):
        documento.set_metadata({clave: _sin_datos(texto, buscar) for clave, texto in cambios.items()})
    if buscar(documento.get_xml_metadata()):
        # Es XML y repite lo de arriba: recortarlo a trozos puede dejarlo roto.
        documento.del_xml_metadata()
    for xref, titulo in list(_marcadores(documento, buscar)):
        documento.xref_set_key(xref, 'Title', fitz.get_pdf_str(_sin_datos(titulo, buscar)))
    if donde(documento, buscar):
        raise ApiError('No se han podido borrar los datos del título o del índice. No se ha guardado la copia.', 422)


def sin_revisar(ruta: str) -> dict:
    """Lo que lleva el PDF y aquí no se mira: los archivos adjuntos, por su nombre,
    y cuántas firmas digitales tiene. El certificado de una firma lleva el nombre
    y muchas veces el DNI de quien firmó, aunque no se vea en ninguna página.

    Con pikepdf y no con PyMuPDF: 1.25.5 estropea las tildes de los nombres y
    falla si la tabla de objetos tiene un hueco, que es lo normal tras firmar.
    """
    with pikepdf.open(ruta) as pdf:
        adjuntos = [_nombre_de_adjunto(archivo.obj, clave) for clave, archivo in pdf.attachments.items()]
        for pagina in pdf.pages:
            for anotacion in pagina.obj.get('/Annots') or []:
                if isinstance(anotacion, pikepdf.Dictionary) and anotacion.get('/Subtype') == '/FileAttachment':
                    adjuntos.append(_nombre_de_adjunto(anotacion.get('/FS'), 'archivo sin nombre'))
        # Por sus objetos y no por sus campos: una firma puede no estar en ninguna
        # página. Los sellos de tiempo no dicen quién firmó.
        firmas = sum(1 for objeto in pdf.objects
                     if isinstance(objeto, pikepdf.Dictionary) and isinstance(objeto.get('/ByteRange'), pikepdf.Array)
                     and objeto.get('/SubFilter') != '/ETSI.RFC3161')
    return {'adjuntos': list(dict.fromkeys(adjuntos)), 'firmas': firmas}


def _nombre_de_adjunto(archivo, reserva: str) -> str:
    if isinstance(archivo, pikepdf.Dictionary):
        for clave in ('/UF', '/F'):
            if isinstance(archivo.get(clave), pikepdf.String):
                return str(archivo[clave]) or reserva
    return reserva
