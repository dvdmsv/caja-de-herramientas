"""Abrir un PDF de forma que PyMuPDF pueda volver a guardarlo.

PyMuPDF 1.25.5 lee sin quejarse un PDF cuya tabla de objetos tiene huecos
—números sin entrada, ni libres ni usados—, pero no lo guarda: «cannot find
object in xref (N 0 R)». Y no es raro: los deja pyHanko al firmar un PDF hecho
con PyMuPDF, o sea «Firmar con certificado», y cualquier cambio posterior del
documento firmado fallaba en el último paso.

Aquí se le añade una actualización que define esos números como `null`, que es
lo que ya valían según la norma (ISO 32000-1, 7.3.10). Sólo en memoria: el
archivo subido no se toca. No se reconstruye con qpdf, como hace «Aplanar»,
porque eso cambia los números de objeto, y el visor se refiere por ellos a las
anotaciones que ya traía el documento.
"""
import re

import fitz


def abrir(ruta: str) -> fitz.Document:
    documento = fitz.open(ruta)
    if not documento.is_pdf:
        return documento
    huecos = _huecos(documento)
    if not huecos:
        return documento
    with open(ruta, 'rb') as archivo:
        datos = archivo.read()
    completo = _completar(documento, datos, huecos)
    if completo is None:
        return documento
    documento.close()
    return fitz.open(stream=completo, filetype='pdf')


def _huecos(documento) -> list[int]:
    huecos = []
    for numero in range(1, documento.xref_length()):
        try:
            documento.xref_object(numero)
        except Exception as error:  # Un RuntimeError o un FzErrorFormat, según la versión.
            if 'cannot find object in xref' in str(error):
                huecos.append(numero)
    return huecos


def _completar(documento, datos: bytes, huecos: list[int]) -> bytes | None:
    anteriores = re.findall(rb'startxref\s+(\d+)', datos[-4096:])
    if not anteriores:
        return None
    partes, tabla, posicion = [b'\n'], [b'xref\n'], len(datos) + 1
    for numero in huecos:
        objeto = b'%d 0 obj\nnull\nendobj\n' % numero
        partes.append(objeto)
        tabla.append(b'%d 1\n%010d 00000 n \n' % (numero, posicion))
        posicion += len(objeto)
    claves = []
    for clave in ('Root', 'Info', 'ID', 'Encrypt'):
        tipo, valor = documento.xref_get_key(-1, clave)
        if tipo != 'null':
            claves.append(f'/{clave} {valor}')
    pie = f'trailer\n<< /Size {documento.xref_length()} {" ".join(claves)} /Prev {anteriores[-1].decode()} >>\n'
    return b''.join([datos, *partes, *tabla, pie.encode('latin-1'), b'startxref\n%d\n%%%%EOF\n' % posicion])
