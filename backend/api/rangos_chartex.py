"""Lee referencias locales de un libro adjunto a un gráfico ChartEx."""

import re
from datetime import date, datetime, time, timedelta
from io import BytesIO

from openpyxl import load_workbook
from openpyxl.utils.cell import range_boundaries
from openpyxl.utils.datetime import to_excel

from api.limites import comprobar_descomprimido

_RANGO_LOCAL = re.compile(r"^(?:'((?:[^']|'')+)'|([^'!\[\]]+))!(\$?[a-z]{1,3}\$?[1-9][0-9]{0,6}"
                          r"(?::\$?[a-z]{1,3}\$?[1-9][0-9]{0,6})?)$", re.I | re.ASCII)


class RangosChartEx:
    def __init__(self, contenido):
        archivo = BytesIO(contenido)
        comprobar_descomprimido(archivo, 'gráfico.xlsx')
        archivo.seek(0)
        self.libro = load_workbook(archivo, data_only=True, keep_links=False)
        self.nombres = {nombre.lower(): dato.attr_text for nombre, dato in self.libro.defined_names.items()}

    def __call__(self, formula, direccion=None):
        referencia = formula.strip().removeprefix('=')
        rango = _RANGO_LOCAL.fullmatch(self.nombres.get(referencia.lower(), referencia))
        if not rango:
            return []
        nombre = rango[1].replace("''", "'") if rango[1] else rango[2]
        hoja = next((h for h in self.libro.worksheets if h.title.lower() == nombre.lower()), None)
        if hoja is None:
            return []
        izquierda, arriba, derecha, abajo = range_boundaries(rango[3].upper())
        if derecha < izquierda or abajo < arriba or derecha > 16384 or abajo > 1048576:
            return []
        por_filas = direccion == 'row' or direccion != 'col' and arriba == abajo and izquierda != derecha
        niveles = {}
        for (fila, col), celda in hoja._cells.items():
            valor = celda.value
            if valor is None or not arriba <= fila <= abajo or not izquierda <= col <= derecha:
                continue
            if isinstance(valor, (date, datetime, time, timedelta)):
                valor = to_excel(valor, self.libro.epoch)
            texto = str(valor).lower() if isinstance(valor, bool) else str(valor)
            columna, indice = (fila - arriba, col - izquierda) if por_filas else (col - izquierda, fila - arriba)
            niveles.setdefault(columna, {})[indice] = texto
        return [niveles[nivel] for nivel in sorted(niveles)]
