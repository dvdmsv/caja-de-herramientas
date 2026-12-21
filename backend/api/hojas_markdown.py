"""Texto llano, datos y hojas de cálculo a Markdown.

Android tiene el mismo conversor en `core/local/hojas-markdown.ts`. Los dos
enseñan cada celda como se ve en la hoja: el porcentaje con su signo, la fecha
como fecha y un entero sin decimales inventados.
"""
from __future__ import annotations

import datetime
import re
from collections.abc import Iterable, Iterator
from decimal import ROUND_HALF_UP, Decimal

from api.pdf_estructura import _escapar_en_linea, bloque_codigo_markdown

_SEPARADORES = ';\t,|'
_CODIFICACION_XML = re.compile(rb'^\s*<\?xml[^>]*\bencoding\s*=\s*["\']([\w.:-]+)["\']')
_LITERAL = re.compile(r'"([^"]*)"|\\(.)|_(.)|\*.|\[\$([^\]-]*)[^\]]*\]|\[[^\]]*\]')
_CIFRAS = re.compile(r'[#0?][#0?,]*(?:\.[#0?]*)?|\.[#0?]+')
_LETRAS_CON_SENTIDO = re.compile(r'[A-Za-z/@]')


def leer_texto(crudo: bytes) -> str:
    """UTF-8 o UTF-16 con su marca, lo que declare un XML y, si no, Windows-1252."""
    for marca, codificacion in ((b'\xff\xfe', 'utf-16-le'), (b'\xfe\xff', 'utf-16-be')):
        if crudo.startswith(marca):
            return crudo[2:].decode(codificacion, 'replace')
    try:
        return crudo.decode('utf-8-sig')
    except UnicodeDecodeError:
        pass
    declarada = _CODIFICACION_XML.match(crudo)
    if declarada:
        try:
            return crudo.decode(declarada[1].decode('ascii'), 'replace')
        except LookupError:
            pass
    return crudo.decode('cp1252', 'replace')


def texto_a_markdown(crudo: bytes, extension: str) -> str:
    texto = leer_texto(crudo).replace('\r\n', '\n')
    if extension == 'csv':
        return tabla(leer_csv(texto))
    if extension in ('json', 'xml') and texto.strip():
        # Suelto, el XML desaparecería al leer el Markdown: serían etiquetas.
        return bloque_codigo_markdown(texto.strip() + '\n', extension)
    return texto


def leer_csv(texto: str) -> list[list[str]]:
    primera = next(_registros(texto, ''), [''])[0]
    separador = max(_SEPARADORES, key=lambda c: (primera.count(c), -_SEPARADORES.index(c)))
    return list(_registros(texto, separador))


def _registros(texto: str, separador: str) -> Iterator[list[str]]:
    """Las filas de un CSV. Sin separador, cada una entera y sin lo que va entre comillas."""
    fila, campo, entre_comillas, i = [], [], False, 0
    while i < len(texto):
        c = texto[i]
        if entre_comillas:
            if c == '"' and texto[i + 1:i + 2] == '"':
                campo.append('"')
                i += 1
            elif c == '"':
                entre_comillas = False
            elif separador:
                campo.append(c)
        elif c == '"' and not ''.join(campo).strip() or c == '"' and not separador:
            campo, entre_comillas = campo if not separador else [], True
        elif separador and c == separador:
            fila.append(''.join(campo))
            campo = []
        elif c == '\n':
            yield [*fila, ''.join(campo)]
            fila, campo = [], []
        else:
            campo.append(c)
        i += 1
    if fila or campo:
        yield [*fila, ''.join(campo)]


def tabla(filas: Iterable[Iterable[str]]) -> str:
    """La tabla sin filas ni columnas vacías en los bordes, con la primera fila de cabecera."""
    limpias = [[re.sub(r'\s*\n\s*', ' ', celda.strip()) for celda in fila] for fila in filas]
    limpias = [fila for fila in limpias if any(fila)]
    if not limpias:
        return ''
    ancho = max(i + 1 for fila in limpias for i, celda in enumerate(fila) if celda)
    inicio = min(next(i for i, celda in enumerate(fila) if celda) for fila in limpias)
    escritas = ['| ' + ' | '.join(map(_escapar_en_linea, (fila + [''] * ancho)[inicio:ancho])) + ' |' for fila in limpias]
    return '\n'.join([escritas[0], '| ' + ' | '.join(['---'] * (ancho - inicio)) + ' |', *escritas[1:]])


def libro_a_markdown(ruta: str) -> str:
    hojas = _hojas_xls(ruta) if ruta.lower().endswith('.xls') else _hojas_xlsx(ruta)
    partes = [(nombre, tabla(filas)) for nombre, filas in hojas]
    return '\n\n'.join(f'## {_escapar_en_linea(nombre)}\n\n{contenido}' for nombre, contenido in partes if contenido)


def _hojas_xlsx(ruta: str):
    import openpyxl

    libro = openpyxl.load_workbook(ruta, read_only=True, data_only=True)
    try:
        for hoja in libro.worksheets:
            yield hoja.title, [[mostrar(celda.value, getattr(celda, 'number_format', None) or 'General') for celda in fila]
                               for fila in hoja.iter_rows()]
    finally:
        libro.close()


def _hojas_xls(ruta: str):
    import xlrd

    with xlrd.open_workbook(ruta, formatting_info=True) as libro:
        for hoja in libro.sheets():
            filas = []
            for numero in range(hoja.nrows):
                fila = []
                for celda in hoja.row(numero):
                    valor = celda.value
                    formato = libro.format_map[libro.xf_list[celda.xf_index].format_key].format_str
                    if celda.ctype == xlrd.XL_CELL_DATE and re.search(r'\[(?:hh?|mm?|ss?)\]', formato, re.IGNORECASE):
                        valor = datetime.timedelta(days=celda.value)
                    elif celda.ctype == xlrd.XL_CELL_DATE:
                        valor = xlrd.xldate_as_datetime(celda.value, libro.datemode)
                        valor = valor.time() if celda.value < 1 else valor
                    elif celda.ctype == xlrd.XL_CELL_BOOLEAN:
                        valor = bool(celda.value)
                    elif celda.ctype == xlrd.XL_CELL_ERROR:
                        valor = xlrd.error_text_from_code.get(celda.value, '')
                    fila.append(mostrar(valor, formato))
                filas.append(fila)
            yield hoja.name, filas


def mostrar(valor, formato: str = 'General') -> str:
    if valor is None:
        return ''
    if isinstance(valor, bool):
        return 'TRUE' if valor else 'FALSE'
    if isinstance(valor, datetime.datetime):
        valor += datetime.timedelta(microseconds=500_000)
        hora = _hora(valor.hour, valor.minute, valor.second)
        return f'{valor:%Y-%m-%d}' + (f' {hora}' if hora != '00:00' else '')
    if isinstance(valor, datetime.time):
        return _hora(valor.hour, valor.minute, valor.second)
    if isinstance(valor, datetime.timedelta):
        segundos = round(valor.total_seconds())
        return _hora(segundos // 3600, segundos // 60 % 60, segundos % 60)
    if isinstance(valor, datetime.date):
        return f'{valor:%Y-%m-%d}'
    if isinstance(valor, (int, float)):
        return _numero(valor, formato)
    return str(valor)


def _hora(horas: int, minutos: int, segundos: int) -> str:
    return f'{horas:02}:{minutos:02}' + (f':{segundos:02}' if segundos else '')


def _general(valor) -> str:
    """El número con los quince dígitos que guarda una hoja, sin exponente ni ceros de más."""
    texto = format(Decimal(f'{valor:.15g}'), 'f')
    return texto.rstrip('0').rstrip('.') if '.' in texto else texto


def _numero(valor, formato: str) -> str:
    # Las secciones de un formato son positivos, negativos y cero.
    secciones = re.findall(r'(?:"[^"]*"|\\.|[^;])+', formato) or ['General']
    if valor < 0 and len(secciones) > 1:
        seccion, signo, valor = secciones[1], '', -valor
    else:
        seccion = secciones[2] if valor == 0 and len(secciones) > 2 else secciones[0]
        signo, valor = ('-', -valor) if valor < 0 else ('', valor)

    literales: list[str] = []

    def guardar(coincidencia) -> str:
        entrecomillado, escapado, hueco, moneda = coincidencia.groups()
        literales.append(entrecomillado or escapado or (' ' if hueco else '') or moneda or '')
        return '\x00'

    plantilla = _LITERAL.sub(guardar, seccion)
    cifras = _CIFRAS.findall(plantilla)
    if len(cifras) != 1 or _LETRAS_CON_SENTIDO.search(plantilla):
        return signo + _general(valor)
    patron = cifras[0]
    entera, _, decimal = patron.partition('.')
    miles = entera.rstrip(',')
    cantidad = Decimal(f'{valor:.15g}') * 100 ** plantilla.count('%') / 1000 ** (len(entera) - len(miles))
    cantidad = cantidad.quantize(Decimal(1).scaleb(-len(decimal)), rounding=ROUND_HALF_UP)
    texto = format(cantidad, ',f' if ',' in miles else 'f')
    if decimal:
        fijos = decimal.rfind('0') + 1
        parte_entera, parte_decimal = texto.split('.')
        parte_decimal = parte_decimal[:fijos] + parte_decimal[fijos:].rstrip('0')
        texto = parte_entera + ('.' + parte_decimal if parte_decimal else '')
    minimo = miles.count('0')
    if not minimo:  # «#» y «?» no pintan un cero solo
        texto = re.sub(r'^0(?=\.|$)', '', texto)
    if ',' not in miles:
        texto = texto.zfill(minimo + len(texto) - len(texto.split('.')[0]))
    if not re.search('[1-9]', texto):
        signo = ''
    completo = plantilla.replace(patron, texto, 1)
    for literal in literales:
        completo = completo.replace('\x00', literal, 1)
    return (signo + completo).strip()
