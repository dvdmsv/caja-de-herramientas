"""Lee las tablas de datos que PowerPoint guardó dentro de sus gráficos."""

import re
from dataclasses import dataclass
from itertools import chain

from api.pdf_estructura import _escapar_en_linea

ESPACIO_CHARTEX = 'http://schemas.microsoft.com/office/drawing/2014/chartex'
_DIMENSIONES_CHARTEX = {'val': 'Value', 'x': 'X', 'y': 'Y', 'size': 'Size', 'colorVal': 'Color value',
                       'colorStr': 'Color', 'entityId': 'Entity'}


def _nombre(nodo):
    return nodo.tag.rsplit('}', 1)[-1] if isinstance(nodo.tag, str) else ''


def _hijo(nodo, nombre):
    return next((hijo for hijo in nodo if _nombre(hijo) == nombre), None) if nodo is not None else None


def _entero_sin_signo(valor):
    return int(valor) if re.fullmatch(r'[0-9]{1,10}', valor) and int(valor) <= 0xffffffff else None


def _orden_serie(serie):
    orden = _hijo(serie, 'order')
    valor = _entero_sin_signo(orden.get('val', '')) if orden is not None else None
    return valor if valor is not None else float('inf')


def _puntos(cache, valor_directo=False):
    valores = {}
    for punto in cache:
        if _nombre(punto) != 'pt':
            continue
        indice = _entero_sin_signo(punto.get('idx', ''))
        valor = punto if valor_directo else _hijo(punto, 'v')
        if indice is not None and valor is not None:
            valores[indice] = valor.text or ''
    return valores


def _niveles(origen):
    if origen is None:
        return []
    for datos in origen:
        tipo = _nombre(datos)
        if tipo in ('numLit', 'strLit'):
            return [_puntos(datos)]
        if tipo in ('numRef', 'strRef'):
            cache = _hijo(datos, 'numCache' if tipo == 'numRef' else 'strCache')
            return [_puntos(cache)] if cache is not None else []
        if tipo == 'multiLvlStrRef':
            cache = _hijo(datos, 'multiLvlStrCache')
            return [_puntos(lvl) for lvl in cache if _nombre(lvl) == 'lvl'] if cache is not None else []
    return []


def _primera_etiqueta(origen):
    dato = _hijo(origen, 'txData')
    literal = _hijo(dato if dato is not None else origen, 'v')
    if literal is not None:
        return literal.text or ''
    niveles = _niveles(origen)
    datos = niveles[0] if niveles else {}
    return datos[min(datos)] if datos else ''


def _valores(serie, clave):
    niveles = _niveles(_hijo(serie, clave))
    return niveles[0] if niveles else {}


def _indices(columnas):
    return sorted({indice for columna in columnas for indice in columna})


def _etiquetas_categorias(categorias, indices):
    padres = list(reversed(categorias[1:]))
    hojas = categorias[0] if categorias else {}
    etiquetas = [''] * len(padres)
    for indice in indices:
        for nivel, padre in enumerate(padres):
            if indice in padre:
                etiquetas[nivel] = padre[indice]
        yield ' / '.join(filter(None, (*etiquetas, hojas.get(indice, ''))))


def _filas_categoricas(categorias, series):
    series = sorted(series, key=_orden_serie)
    valores = [_valores(s, 'val') for s in series]
    indices = _indices(categorias + valores)
    yield ['Category', *(_primera_etiqueta(_hijo(s, 'tx')) for s in series)]
    for indice, categoria in zip(indices, _etiquetas_categorias(categorias, indices)):
        yield [categoria, *(columna.get(indice, '') for columna in valores)]


def _filas_coordenadas(series, burbujas):
    yield ['Series', 'X', 'Y', 'Size'] if burbujas else ['Series', 'X', 'Y']
    claves = ('xVal', 'yVal', 'bubbleSize') if burbujas else ('xVal', 'yVal')
    for serie in series:
        valores = [_valores(serie, clave) for clave in claves]
        etiqueta = _primera_etiqueta(_hijo(serie, 'tx'))
        for indice in _indices(valores):
            yield [etiqueta, *(columna.get(indice, '') for columna in valores)]


def _tabla(filas):
    def linea(fila):
        celdas = (_escapar_en_linea(re.sub(r'\r\n?|\n', ' ', celda).replace('&', '&amp;')) for celda in fila)
        return '| ' + ' | '.join(celdas) + ' |'

    cabecera = next(filas)
    return '\n'.join((linea(cabecera), linea(['---'] * len(cabecera)), *(linea(fila) for fila in filas)))


@dataclass
class _GrupoCategorico:
    categorias: list[dict[int, str]]
    series: list


def _tablas_del_grafico(area):
    tablas = []
    grupos = {}
    for posicion, diagrama in enumerate(area):
        series = sorted((n for n in diagrama if _nombre(n) == 'ser'), key=_orden_serie)
        if not series:
            continue
        tipo = _nombre(diagrama)
        if tipo in ('scatterChart', 'bubbleChart'):
            tablas.append(_tabla(_filas_coordenadas(series, tipo == 'bubbleChart')))
            continue
        niveles_por_serie = [_niveles(_hijo(s, 'cat')) for s in series]
        comunes = next((niveles for niveles in niveles_por_serie if any(niveles)), [])
        for serie, propios in zip(series, niveles_por_serie):
            categorias = propios if any(propios) else comunes
            clave = tuple(tuple(sorted(nivel.items())) for nivel in categorias) if categorias else posicion
            grupo = grupos.get(clave)
            if grupo is None:
                grupo = _GrupoCategorico(categorias, [])
                grupos[clave] = grupo
                tablas.append(grupo)
            grupo.series.append(serie)
    return [_tabla(_filas_categoricas(tabla.categorias, tabla.series)) if isinstance(tabla, _GrupoCategorico) else tabla
            for tabla in tablas]


def _etiqueta_grafico(origen):
    enriquecido = _hijo(origen, 'rich')
    etiqueta = (' '.join(''.join(n.text or '' for n in p.iter() if _nombre(n) == 't')
                         for p in enriquecido if _nombre(p) == 'p')
                if enriquecido is not None else _primera_etiqueta(origen))
    return _escapar_en_linea(' '.join(etiqueta.split()).replace('&', '&amp;'))


def _filas_chartex(data, leer_rango):
    categorias = []
    columnas = []
    for dimension in data:
        if _nombre(dimension) not in ('strDim', 'numDim'):
            continue
        tipo = dimension.get('type')
        cache = [n for n in dimension if _nombre(n) == 'lvl']
        formula = _hijo(dimension, 'f')
        if formula is None:
            formula = _hijo(dimension, 'nf')
        if cache:
            niveles = [_puntos(n, valor_directo=True) for n in cache]
        elif formula is not None and formula.text and leer_rango:
            niveles = leer_rango(formula.text, formula.get('dir'))
            if tipo == 'cat':
                niveles.reverse()
        else:
            niveles = []
        nombre = _DIMENSIONES_CHARTEX.get(tipo)
        for indice, valores in enumerate(niveles):
            if tipo == 'cat':
                categorias.append(valores)
            elif nombre:
                etiqueta = cache[indice].get('name', '').strip() if cache else ''
                columnas.append((etiqueta or (f'{nombre} {indice + 1}' if len(niveles) > 1 else nombre), valores))
    indices = _indices(categorias + [valores for _, valores in columnas])
    if not indices or not columnas:
        return
    yield ['Category' if categorias else 'Index', *(etiqueta for etiqueta, _ in columnas)]
    for indice, etiqueta in zip(indices, _etiquetas_categorias(categorias, indices)):
        yield [etiqueta if categorias else str(indice + 1), *(valores.get(indice, '') for _, valores in columnas)]


def _tablas_chartex(espacio, area, libro_adjunto):
    datos = _hijo(espacio, 'chartData')
    region = _hijo(area, 'plotAreaRegion')
    if datos is None or region is None:
        return []
    por_id = {_entero_sin_signo(n.get('id', '')): n for n in datos if _nombre(n) == 'data'}
    adjunto = _hijo(datos, 'externalData')
    id_adjunto = next((v for k, v in adjunto.attrib.items() if k.endswith('}id')), None) if adjunto is not None else None
    lector = None
    cargado = False

    def leer_rango(formula, direccion):
        nonlocal lector, cargado
        if not cargado:
            lector = libro_adjunto(id_adjunto) if libro_adjunto and id_adjunto else None
            cargado = True
        return lector(formula, direccion) if lector else []

    tablas = []
    for serie in region:
        if _nombre(serie) != 'series':
            continue
        ref = _hijo(serie, 'dataId')
        indice = _entero_sin_signo(ref.get('val', '')) if ref is not None else None
        data = por_id.get(indice) if indice is not None else None
        if data is None:
            continue
        filas = _filas_chartex(data, leer_rango)
        cabecera = next(filas, None)
        if cabecera is not None:
            tabla = _tabla(chain((cabecera,), filas))
            titulo = _etiqueta_grafico(_hijo(serie, 'tx'))
            tablas.append(f'#### {titulo}\n\n{tabla}' if titulo else tabla)
    return tablas


def grafico_powerpoint(chart_space, libro_adjunto=None):
    grafico = _hijo(chart_space, 'chart')
    area = _hijo(grafico, 'plotArea')
    if area is None:
        return '[unsupported chart]'
    texto = _etiqueta_grafico(_hijo(_hijo(grafico, 'title'), 'tx'))
    tablas = (_tablas_chartex(chart_space, area, libro_adjunto) if chart_space.tag == '{' + ESPACIO_CHARTEX + '}chartSpace'
              else _tablas_del_grafico(area))
    if not tablas:
        return '[unsupported chart]'
    return '\n\n'.join([f'### Chart: {texto}' if texto else '### Chart', *tablas])
