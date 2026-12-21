"""Aísla las llamadas invisibles a Form XObject antes de rehacer OCR."""

import pikepdf

from api import progreso


def separar_formas_invisibles(origen: str, destino: str) -> bool:
    """Da a OCRmyPDF un Form propio cuando puede quitarle su texto invisible.

    OCRmyPDF modifica el Form por referencia. Una llamada con `Tr 3` puede
    compartir ese objeto con una llamada visible en la misma página u otra.
    """
    cambiado = False
    with pikepdf.Pdf.open(origen) as pdf:
        for pagina in pdf.pages:
            progreso.comprobar_cancelacion()
            edicion = _separar(pdf, pagina, pagina.resources, 0, set())
            if edicion is not None:
                contenido, recursos = edicion
                pagina.Contents = pdf.make_stream(contenido)
                pagina.Resources = recursos
                cambiado = True
        if cambiado:
            progreso.comprobar_cancelacion()
            pdf.save(destino)
    return cambiado


def _separar(pdf, contenido, recursos, modo, activos):
    originales = recursos.get('/XObject')
    if not isinstance(originales, pikepdf.Dictionary):
        return None

    instrucciones = pikepdf.parse_content_stream(contenido)
    pila = []
    sustituciones = {}
    propios = None
    for indice, instruccion in enumerate(instrucciones):
        if indice % 2048 == 0:
            progreso.comprobar_cancelacion()
        operador = str(instruccion.operator)
        if operador == 'q':
            pila.append(modo)
        elif operador == 'Q' and pila:
            modo = pila.pop()
        elif operador == 'Tr' and instruccion.operands:
            modo = int(instruccion.operands[0])
        elif operador == 'Do' and instruccion.operands:
            nombre = str(instruccion.operands[0])
            clave = nombre, modo
            if clave not in sustituciones:
                forma = originales.get(nombre)
                copia = _separar_forma(pdf, forma, recursos, modo, activos)
                if copia is None:
                    sustituciones[clave] = None
                else:
                    if propios is None:
                        propios = pikepdf.Dictionary(originales)
                    nuevo = '/CajaOcr' + str(copia.objgen[0])
                    while nuevo in propios:
                        nuevo += '_'
                    propios[nuevo] = copia
                    sustituciones[clave] = pikepdf.Name(nuevo)
            reemplazo = sustituciones[clave]
            if reemplazo is not None:
                instrucciones[indice] = pikepdf.ContentStreamInstruction([reemplazo], instruccion.operator)

    if propios is None:
        return None
    nuevos = pikepdf.Dictionary(recursos)
    nuevos.XObject = propios
    return pikepdf.unparse_content_stream(instrucciones), nuevos


def _separar_forma(pdf, forma, heredados, modo, activos):
    if (not isinstance(forma, pikepdf.Stream) or forma.get('/Subtype') != pikepdf.Name.Form
            or forma.objgen in activos):
        return None
    recursos = forma.get('/Resources', heredados)
    if not isinstance(recursos, pikepdf.Dictionary):
        return None
    activos.add(forma.objgen)
    try:
        anidada = _separar(pdf, forma, recursos, modo, activos)
    finally:
        activos.remove(forma.objgen)
    if modo != 3 and anidada is None:
        return None
    contenido, recursos = anidada if anidada is not None else (forma.read_bytes(), recursos)
    copia = pdf.make_stream(contenido)
    for clave, valor in forma.items():
        if clave not in ('/Length', '/Filter', '/DecodeParms', '/Resources'):
            copia[clave] = valor
    copia.Resources = recursos
    return copia
