"""Lo que va encima de la página: campos de formulario, notas, sellos y enlaces.

Un tachado sólo borra el contenido de la página. El valor de un campo o el texto
de una nota viven aparte y se dibujan por encima, así que la barra negra quedaba
debajo y el dato seguía dentro.
"""
import re
from urllib.parse import unquote

import fitz

from api.pdf_geometria import matriz_pagina, matriz_visible

# Van siempre con otra anotación, o son marcas pendientes que se conservan.
_AJENAS = {fitz.PDF_ANNOT_POPUP, fitz.PDF_ANNOT_REDACT, fitz.PDF_ANNOT_WIDGET, fitz.PDF_ANNOT_LINK}
# Enseñan algo aunque no lleven texto: una firma a mano, una foto, un archivo.
_CON_IMAGEN = {fitz.PDF_ANNOT_STAMP, fitz.PDF_ANNOT_INK, fitz.PDF_ANNOT_FREE_TEXT,
               fitz.PDF_ANNOT_FILE_ATTACHMENT}
_NIVELES = 32


def _sin_etiquetas(rico: str) -> str:
    return re.sub(r'<[^>]*>', ' ', rico)


def _dibujado(anotacion) -> str:
    try:
        return anotacion.get_text('text')
    except Exception:
        return ''  # Sin apariencia propia no hay nada dibujado que leer.


def _textos_de_nota(documento, anotacion) -> list[str]:
    info = anotacion.info
    tipo, rico = documento.xref_get_key(anotacion.xref, 'RC')
    return [info.get('content', ''), info.get('subject', ''), _dibujado(anotacion),
            _sin_etiquetas(rico) if tipo == 'string' else '']


def _familia(documento, xref: int) -> list[int]:
    """El objeto de un campo y los que lo forman con él, desde el de arriba."""
    raiz, vistos = xref, {xref}
    for _ in range(_NIVELES):
        tipo, valor = documento.xref_get_key(raiz, 'Parent')
        if tipo != 'xref' or (padre := int(valor.split()[0])) in vistos:
            break
        vistos.add(padre)
        # Un nodo con hijos que tienen nombre propio agrupa campos distintos.
        if documento.xref_get_key(raiz, 'T')[0] != 'null':
            break
        raiz = padre
    salida, pendientes = [], [raiz]
    while pendientes:
        actual = pendientes.pop()
        if actual in salida:
            continue
        salida.append(actual)
        tipo, hijos = documento.xref_get_key(actual, 'Kids')
        if tipo == 'array':
            pendientes.extend(int(n) for n in re.findall(r'(\d+) \d+ R', hijos))
    return salida


def _textos_de_campo(documento, campo) -> list[str]:
    textos = [_dibujado(campo._annot)]
    for xref in _familia(documento, campo.xref):
        for clave in ('V', 'DV', 'RV', 'TU', 'Opt'):
            tipo, valor = documento.xref_get_key(xref, clave)
            if tipo == 'string':
                textos.append(_sin_etiquetas(valor) if clave == 'RV' else valor)
            elif tipo == 'array':
                textos.extend(_cadenas(documento, xref, clave, valor))
    return textos


def _cadenas(documento, xref: int, clave: str, valor: str) -> list[str]:
    salida = []
    for i in range(min(valor.count('(') + valor.count('<'), 500)):
        for camino in (f'{clave}[{i}]', f'{clave}[{i}][1]'):
            try:
                tipo, texto = documento.xref_get_key(xref, camino)
            except Exception:
                return salida
            if tipo == 'string':
                salida.append(texto)
    return salida


def _enlaces(pagina) -> list[tuple[fitz.Rect, int, str]]:
    """Los enlaces a direcciones, en las mismas coordenadas que el texto.

    Se leen del PDF y no de `get_links`, que tras un tachado sigue enseñando los
    que ya se han ido.
    """
    documento = pagina.parent
    a_texto = matriz_pagina(pagina) * ~matriz_visible(pagina)
    salida = []
    for xref, tipo, _ in pagina.annot_xrefs():
        if tipo != fitz.PDF_ANNOT_LINK:
            continue
        clase, uri = documento.xref_get_key(xref, 'A/URI')
        caja = re.findall(r'-?\d*\.?\d+', documento.xref_get_key(xref, 'Rect')[1])
        if clase == 'string' and len(caja) == 4:
            rect = fitz.Rect(*map(float, caja)).normalize() * a_texto
            salida.append((rect, xref, uri))
    return salida


def textos_encima(pagina) -> list[tuple[fitz.Rect, list[str]]]:
    """Cada campo, nota o enlace con dónde está y los renglones que guarda."""
    documento = pagina.parent
    hallados = []
    for anotacion in pagina.annots():
        if anotacion.type[0] not in _AJENAS:
            hallados.append((anotacion.rect, _textos_de_nota(documento, anotacion)))
    for campo in pagina.widgets():
        hallados.append((campo.rect, _textos_de_campo(documento, campo)))
    hallados.extend((rect, [unquote(uri)]) for rect, _, uri in _enlaces(pagina))

    salida = []
    for rect, textos in hallados:
        # El valor y lo que se dibuja suelen decir lo mismo: cuenta una vez.
        renglones = dict.fromkeys(' '.join(r.split()) for texto in textos for r in re.split(r'[\r\n]+', texto))
        renglones.pop('', None)
        if renglones and not rect.is_empty:
            salida.append((rect, list(renglones)))
    return salida


def _vaciar_campo(documento, xref: int) -> None:
    """Deja el campo en su sitio y sin nada escrito, en todas las páginas."""
    for actual in _familia(documento, xref):
        boton = documento.xref_get_key(actual, 'FT')[1] == '/Btn'
        for clave in ('V', 'DV', 'RV', 'TU', 'Opt', 'I'):
            if documento.xref_get_key(actual, clave)[0] != 'null':
                documento.xref_set_key(actual, clave, 'null')
        if actual == xref or not boton:
            for clave in ('AP', 'MK'):
                if documento.xref_get_key(actual, clave)[0] != 'null':
                    documento.xref_set_key(actual, clave, 'null')
        if documento.xref_get_key(actual, 'AS')[0] != 'null':
            documento.xref_set_key(actual, 'AS', '/Off')


def _tocan(rect, zonas) -> bool:
    for zona in zonas:
        comun = fitz.Rect(rect) & zona
        if comun.width > 0.5 and comun.height > 0.5:
            return True
    return False


def tachar_encima(pagina, zonas) -> None:
    """Vacía los campos y quita las notas y enlaces que toque alguna zona."""
    zonas = [fitz.Rect(zona) for zona in zonas]
    documento = pagina.parent
    sobran = [a.xref for a in pagina.annots()
              if a.type[0] not in _AJENAS and _tocan(a.rect, zonas)
              and (a.type[0] in _CON_IMAGEN or any(t.strip() for t in _textos_de_nota(documento, a)))]
    for xref in sobran:
        try:
            anotacion = pagina.load_annot(xref)
        except ValueError:
            continue  # Se fue con otra: borrar una nota borra también sus respuestas.
        pagina.delete_annot(anotacion)
    campos = [campo.xref for campo in pagina.widgets() if _tocan(campo.rect, zonas)]
    for xref in campos:
        _vaciar_campo(documento, xref)
    if campos and documento.xref_get_key(documento.pdf_catalog(), 'AcroForm/XFA')[0] != 'null':
        # La copia XFA repite los valores y Acrobat la prefiere al formulario.
        documento.xref_set_key(documento.pdf_catalog(), 'AcroForm/XFA', 'null')
    for rect, xref, _ in _enlaces(pagina):
        if _tocan(rect, zonas):
            pagina.delete_link({'xref': xref})
