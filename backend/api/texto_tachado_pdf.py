"""Capas de texto y posiciones de los caracteres que usa el tachado."""

from bisect import bisect_left
from dataclasses import dataclass
from functools import cached_property
from math import atan2, degrees

import fitz

from errors import ApiError


@dataclass
class Renglon:
    texto: str
    cajas: list
    direccion: tuple[float, float]
    origen: tuple[float, float]
    cuadros: list[fitz.Quad | None] | None = None


_FLAGS_TEXTO = fitz.TEXTFLAGS_RAWDICT & ~(fitz.TEXT_PRESERVE_IMAGES | fitz.TEXT_PRESERVE_LIGATURES)


class _Avance:
    """Avisa de cuándo la escritura vuelve atrás dentro de un mismo renglón.

    El extractor junta dos textos impresos en el mismo sitio con tamaños
    distintos, y dos DNI seguidos sin separar no se reconocen como ninguno.
    """

    def __init__(self, direccion):
        self.x, self.y = direccion
        self.anterior = None

    def retrocede(self, origen, caja) -> bool:
        posicion = origen[0] * self.x + origen[1] * self.y
        # De derecha a izquierda se retrocede una letra cada vez: no cuenta.
        salto = self.anterior is not None and self.anterior[0] - posicion > 2 * self.anterior[1]
        self.anterior = posicion, min(caja[2] - caja[0], caja[3] - caja[1]) + max(caja[2] - caja[0], caja[3] - caja[1])
        return salto


def _es_oblicua(x, y):
    return abs(x) >= 0.0001 and abs(y) >= 0.0001


def _renglones(texto, literal=False):
    for bloque in texto.this:
        if bloque.m_internal.type != fitz.mupdf.FZ_STEXT_BLOCK_TEXT:
            continue
        for renglon in bloque:
            direccion = renglon.m_internal.dir
            partes, cajas = [], []
            cuadros = [] if _es_oblicua(direccion.x, direccion.y) else None
            origen = None
            espacio = False
            avance = _Avance((direccion.x, direccion.y))
            for paso in renglon:
                letra = paso.m_internal
                caracter = chr(letra.c)
                quad = letra.quad
                # PyMuPDF 1.25 agrega la alternativa con avance cero incluso
                # con IGNORE_ACTUALTEXT. La extracción semántica la lee aparte.
                if literal and quad.ul.x == quad.ur.x and quad.ul.y == quad.ur.y:
                    continue
                if caracter.isspace():
                    espacio = bool(partes)
                    continue
                caja = tuple(fitz.Rect(fitz.mupdf.ll_fz_rect_from_quad(quad)))
                if avance.retrocede((letra.origin.x, letra.origin.y), caja) or espacio:
                    partes.append(' ')
                    cajas.append(None)
                    if cuadros is not None:
                        cuadros.append(None)
                    espacio = False
                if origen is None:
                    origen = (letra.origin.x, letra.origin.y)
                partes.append(caracter)
                cajas.append(caja)
                if cuadros is not None:
                    cuadros.append(fitz.Quad(*(fitz.Point(p.x, p.y) for p in (quad.ul, quad.ur, quad.ll, quad.lr))))
            if partes:
                yield Renglon(''.join(partes), cajas, (direccion.x, direccion.y), origen, cuadros)


def _clave_renglon(linea):
    return tuple(round(valor, 3) for valor in (*linea.origen, *linea.direccion))


def anclas_de_renglon(semantico, literal):
    """Empareja caracteres que conservan valor y posición entre las dos capas."""
    posiciones = {(c, caja): i for i, (c, caja) in enumerate(zip(literal.texto, literal.cajas))
                  if caja is not None}
    anclas = []
    for i, (c, caja) in enumerate(zip(semantico.texto, semantico.cajas)):
        if caja is None:
            continue
        otro = posiciones.get((c, caja))
        if otro is not None and (not anclas or otro > anclas[-1][1]):
            anclas.append((i, otro))
    return anclas


def _renglones_ordinarios(texto):
    for bloque in texto['blocks']:
        for renglon in bloque['lines']:
            partes, cajas = [], []
            espacio = False
            origen = None
            avance = _Avance(renglon['dir'])
            for tramo in renglon['spans']:
                for letra in tramo['chars']:
                    caracter = letra['c']
                    if caracter.isspace():
                        espacio = bool(partes)
                        continue
                    if avance.retrocede(letra['origin'], letra['bbox']) or espacio:
                        partes.append(' ')
                        cajas.append(None)
                        espacio = False
                    if origen is None:
                        origen = letra['origin']
                    partes.append(caracter)
                    cajas.extend([letra['bbox']] * len(caracter))
            if partes:
                yield Renglon(''.join(partes), cajas, renglon['dir'], origen)


def _textos_del_contenido(pagina):
    """Lo escrito en la página, sin lo que dibujan los campos y las notas."""
    giro = pagina.rotation
    if giro:
        pagina.set_rotation(0)
    try:
        lista = pagina.get_displaylist(annots=0)
        return (fitz.TextPage(lista.get_textpage(_FLAGS_TEXTO)),
                fitz.TextPage(lista.get_textpage(_FLAGS_TEXTO | fitz.TEXT_IGNORE_ACTUALTEXT)))
    finally:
        if giro:
            pagina.set_rotation(giro)


def capas(pagina):
    semantica, literal = _textos_del_contenido(pagina)
    if semantica.extractText() == literal.extractText():
        datos = semantica.extractRAWDICT()
        if any(_es_oblicua(*linea['dir']) for bloque in datos['blocks'] for linea in bloque['lines']):
            return list(_renglones(semantica)), None
        return list(_renglones_ordinarios(datos)), None
    return list(_renglones(semantica)), list(_renglones(literal, literal=True))


def alinear(semanticas, literales):
    por_origen = {_clave_renglon(linea): (i, 0) for i, linea in enumerate(literales)}
    por_caja = {}
    for i, linea in enumerate(literales):
        for j, caja in enumerate(linea.cajas):
            if caja is not None:
                por_caja.setdefault(caja, (i, j))
    pares = [por_origen.get(_clave_renglon(linea)) or por_caja.get(linea.cajas[0])
             for linea in semanticas]
    # Una alternativa más corta puede partir el renglón semántico. El inicio
    # de la siguiente línea acota la sustitución dentro del renglón dibujado.
    proximos = {}
    hasta = {}
    for i in reversed(range(len(pares))):
        if pares[i] is not None:
            literal, desde = pares[i]
            hasta[i] = proximos.get(literal, len(literales[literal].cajas))
            proximos[literal] = desde
    return pares, hasta


_ERROR_TACHADO = ('No se ha podido eliminar todo el texto de la zona tachada. '
                  'No se ha guardado la copia.')


def _intersectan(a, b):
    return (min(a[2], b[2]) - max(a[0], b[0]) > 0.0001
            and min(a[3], b[3]) - max(a[1], b[1]) > 0.0001)


def _intervalos(indices):
    salida = []
    for i in sorted(indices):
        if salida and salida[-1][1] == i:
            salida[-1] = (salida[-1][0], i + 1)
        else:
            salida.append((i, i + 1))
    return tuple(salida)


def _envolvente(cajas):
    cajas = [caja for caja in cajas if caja is not None]
    return (min(c[0] for c in cajas), min(c[1] for c in cajas),
            max(c[2] for c in cajas), max(c[3] for c in cajas))


def _seleccion(linea, rects, oblicuas):
    envolvente = _envolvente(linea.cajas)
    candidatas = [rect for rect in rects if _intersectan(envolvente, rect)]
    angulo = degrees(atan2(linea.direccion[1], linea.direccion[0]))
    inclinadas = [(giro, rect) for direccion, caja, giro, rect in oblicuas
                  if abs((angulo - direccion + 180) % 360 - 180) < 0.01
                  and _intersectan(envolvente, caja)]
    elegidos = set()
    if not candidatas and not inclinadas:
        return elegidos
    ultimo = -1
    for i, caja in enumerate(linea.cajas):
        if caja is None:
            continue
        marcado = any(_intersectan(caja, rect) for rect in candidatas)
        if not marcado and inclinadas:
            centro = fitz.Point((caja[0] + caja[2]) / 2, (caja[1] + caja[3]) / 2)
            marcado = any(rect.contains(centro * giro) for giro, rect in inclinadas)
        if marcado:
            elegidos.add(i)
            if ultimo >= 0:
                elegidos.update(range(ultimo + 1, i))
            ultimo = i
        else:
            ultimo = -1
    return elegidos


def _apariciones(texto, fragmento):
    inicio = texto.find(fragmento)
    while inicio >= 0:
        yield inicio
        inicio = texto.find(fragmento, inicio + 1)


def _aparicion_por_posicion(semantica, literal, posiciones, fragmento, inicio, desde, hasta):
    longitud = len(fragmento)
    zona = _envolvente(literal.cajas[inicio:inicio + longitud])
    alternativas = [(p, _envolvente(semantica.cajas[p:p + longitud])) for p in posiciones]
    cercanas = [(p, caja) for p, caja in alternativas if _intersectan(zona, caja)]
    if len(cercanas) != 1:
        return []
    indice, caja = cercanas[0]
    # La asociación debe ser única en ambas capas de la línea.
    originales = [p + desde for p in _apariciones(literal.texto[desde:hasta], fragmento)]
    if len(originales) != len(posiciones):
        return []
    solapadas = [p for p in originales if _intersectan(caja, _envolvente(literal.cajas[p:p + longitud]))]
    return [indice] if solapadas == [inicio] else []


def _seleccion_semantica(linea, contraparte, indices, desde, hasta):
    elegidos = {i for i in indices if desde <= i < hasta}
    if not elegidos:
        return set(), False
    if linea.texto == contraparte.texto:
        return elegidos, False
    if all(i in elegidos or caja is None for i, caja in enumerate(contraparte.cajas)
           if desde <= i < hasta):
        return set(range(len(linea.texto))), False

    anclas = anclas_de_renglon(linea, contraparte)
    partes = set()
    imprecisa = False
    for inicio, fin in _intervalos(elegidos):
        fragmento = contraparte.texto[inicio:fin].strip()
        if not fragmento:
            continue
        posiciones = list(_apariciones(linea.texto, fragmento))
        if len(posiciones) > 1:
            compatibles = {i for i, j in anclas if inicio <= j < fin}
            if compatibles:
                posiciones = [p for p in posiciones if any(p <= i < p + len(fragmento) for i in compatibles)]
            else:
                posiciones = _aparicion_por_posicion(linea, contraparte, posiciones, fragmento, inicio, desde, hasta)
        if len(posiciones) == 1:
            partes.update(range(posiciones[0], posiciones[0] + len(fragmento)))
        else:
            parejas = [(i, j) for i, j in anclas if inicio <= j < fin]
            partes.update(i for i, _ in parejas)
            imprecisa |= sum(not c.isspace() for c in fragmento) > len(parejas)
    return partes, imprecisa


def _sin_intervalos(texto, intervalos):
    partes = []
    desde = 0
    for inicio, fin in intervalos:
        partes.append(texto[desde:inicio])
        desde = fin
    partes.append(texto[desde:])
    return ''.join(partes)


def texto_compacto(texto):
    indices = [i for i, caracter in enumerate(texto) if not caracter.isspace()]
    return ''.join(texto[i] for i in indices), indices


@dataclass
class TachadoEnPagina:
    semanticas: list
    literales: list

    @cached_property
    def compactas(self):
        return [texto_compacto(linea.texto) for linea, _, _ in self.semanticas]

    def _recortes_por_aparicion(self, original):
        # La extracción puede insertar espacios dentro de una palabra de ActualText.
        normalizado, posiciones = texto_compacto(original)
        apariciones = []
        if normalizado:
            for (renglon, intervalos, dudosa), (texto, indices) in zip(self.semanticas, self.compactas):
                for inicio in _apariciones(texto, normalizado):
                    if dudosa:
                        raise ApiError(_ERROR_TACHADO, 422)
                    fin = inicio + len(normalizado)
                    recortes = []
                    for a, b in intervalos:
                        primer = bisect_left(indices, a, inicio, fin)
                        ultimo = bisect_left(indices, b, primer, fin)
                        if primer < ultimo:
                            recortes.append((posiciones[primer - inicio], posiciones[ultimo - inicio - 1] + 1))
                    apariciones.append((renglon.cajas[indices[inicio]], tuple(recortes)))
        return apariciones

    def recortar(self, original):
        recortes = {intervalos for _, intervalos in self._recortes_por_aparicion(original)}
        if len(recortes) > 1:
            raise ApiError(_ERROR_TACHADO, 422)
        intervalos = next(iter(recortes), ())
        return _sin_intervalos(original, intervalos) if intervalos else None

    def variantes(self, original):
        apariciones = self._recortes_por_aparicion(original)
        cambios = {caja: _sin_intervalos(original, tramos) if tramos else None for caja, tramos in apariciones}
        if None not in cambios and len(cambios) == len(apariciones) and len(set(cambios.values())) > 1:
            return cambios
        return None

    def comprobar(self, pagina):
        semanticas, literales = capas(pagina)
        for antes, despues in ((self.semanticas, semanticas), (self.literales, literales or semanticas)):
            fragmentos = {linea.texto[a:b].replace(' ', '') for linea, intervalos, _ in antes
                          for a, b in intervalos if linea.texto[a:b].strip()}
            # La extracción puede partir una etiqueta en mitad de un dato al
            # quedar un hueco donde antes se dibujaban los glifos.
            conservados = ''.join(_sin_intervalos(linea.texto, i) for linea, i, _ in antes).replace(' ', '')
            actual = ''.join(linea.texto for linea in despues).replace(' ', '')
            for dato in fragmentos:
                if actual.count(dato) > conservados.count(dato):
                    raise ApiError(_ERROR_TACHADO, 422)


def planificar_tachado(pagina, zonas, cuadros=()):
    """Localiza lo elegido en ambas capas antes de modificar el PDF."""
    rects = [tuple(rect) for rect in zonas]
    oblicuas = []
    for cuadro, angulo in cuadros:
        giro = fitz.Matrix(-angulo)
        oblicuas.append((angulo, tuple(cuadro.rect), giro, (cuadro * giro).rect))
    semanticas, literales = capas(pagina)
    dibujadas = semanticas if literales is None else literales
    elegidas = [_seleccion(linea, rects, oblicuas) for linea in dibujadas]
    literal = [(linea, _intervalos(indices), False)
               for linea, indices in zip(dibujadas, elegidas)]
    if literales is None:
        return TachadoEnPagina(literal, literal)

    pares, hasta = alinear(semanticas, literales)
    semantico = []
    for i, linea in enumerate(semanticas):
        par = pares[i]
        if par is None:
            indices, imprecisa = _seleccion(linea, rects, oblicuas), False
        else:
            indice, desde = par
            indices, imprecisa = _seleccion_semantica(
                linea, literales[indice], elegidas[indice], desde, hasta[i])
        semantico.append((linea, _intervalos(indices), imprecisa))
    return TachadoEnPagina(semantico, literal)
