"""De un PDF a Markdown conservando la estructura que se ve en la página.

"Documento a Markdown" usaba markitdown también para los PDF, y markitdown lee
el PDF con pdfminer como un chorro de texto: los títulos salen como una línea
más, la negrita que un programa simula escribiendo el texto dos veces con medio
punto de desplazamiento sale **dos veces** («PPeerrssoonnaa»), el pie de cada
página («1 de 2») acaba en mitad del texto y las tablas sin rejilla se pierden.
Y como sale todo pegado, sin líneas en blanco, el Markdown entero se lee como
un único párrafo. Con eso, "Markdown a PDF" no tiene nada que maquetar.

Aquí se lee con PyMuPDF, que da cada tramo de texto con su tipografía, tamaño,
banderas y posición, y con eso se reconstruye:

- **Títulos**: por tamaño respecto al cuerpo dominante, o por ir enteros en
  negrita y solos en su renglón. Los niveles salen de ordenar los estilos de
  título que aparecen, del más grande al más pequeño.
- **Negrita, cursiva y código** en línea, por las banderas y el nombre de la
  fuente.
- **Tablas**: las que tienen rejilla, con `find_tables()`; las que no —que son
  la mayoría de las que genera un programa—, alineando columnas de renglones
  consecutivos. Las celdas de formulario (una etiqueta pequeña encima del
  valor) se desdoblan en una fila de etiquetas y otra de valores.
- **Listas**, por la viñeta o el número, con el nivel según la sangría.
- **Bloques de código**, con la sangría recuperada de la posición.
- **Citas**: bloques en cursiva sangrados.
- **Cabeceras y pies de página**: lo que se repite en la franja superior o
  inferior de varias páginas se quita del texto; si no lleva el número de
  página, se deja una vez al final para no perder información.

Es heurística, y por eso conservadora: ante la duda, un párrafo. Un párrafo
de más se lee bien; una tabla inventada, no.
"""
from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field, replace
from math import floor, isfinite
from urllib.parse import quote

import fitz  # PyMuPDF
from markdown_it import MarkdownIt

from api import limites
from api.imagenes_pdf import clave_aparicion, rasterizar_colocacion, rasterizar_enmascarada, recortes_de_imagenes
from api.pdf_geometria import matriz_pagina
from api.pdf_notas import enlazar_notas

# Banderas de PyMuPDF para cada tramo de texto.
_CURSIVA, _MONO, _NEGRITA = 2, 8, 16
_RECORTADO = 64  # char_flags de un carácter usado como recorte en PyMuPDF.
_ENLACE_EXTERNO = re.compile(r'^(https?|mailto|tel|ftp):', re.IGNORECASE)
_LECTOR_EN_LINEA = MarkdownIt('commonmark', {'html': False, 'xhtmlOut': True})

# Sin TEXT_PRESERVE_LIGATURES: así «ﬁ» sale como «fi» y el texto se puede buscar.
_FLAGS_TEXTO = fitz.TEXT_PRESERVE_WHITESPACE | fitz.TEXT_MEDIABOX_CLIP | fitz.TEXT_DEHYPHENATE

VINETA = re.compile(r'^\s*([•◦▪‣○●■□–—+\-*·])\s+(.*)$')
NUMERADA = re.compile(r'^\s*(\d{1,3}|[a-zA-Z])([.)])\s+(.*)$')
NUMERO_PAGINA = re.compile(
    r'^\s*(p[aá]g(ina|\.)?\s*)?\d{1,4}(\s*(de|/|of)\s*\d{1,4})?\s*$', re.IGNORECASE)
VALOR_NUMERICO = re.compile(r'^[-+−]?\s*[€$£]?\s*[0-9]+(?:[.,\s][0-9]+)*\s*[€$£%]?$')

MARCA_SUELTA = re.compile(r'^([•◦▪‣○●■□–—\-*·]|(?:\d{1,3}|[a-zA-Z])[.)]|\[[ xX]\])$')
# Word y LibreOffice dibujan las viñetas con Symbol y Wingdings, cuyos signos
# llegan como caracteres privados: sin traducir no se reconoce la lista.
VINETA_SIMBOLO = re.compile(r'^(\s*)[\uf020-\uf0ff](?=\s|$)')
TAREA = re.compile(r'^\s*\[([ xX])\]\s+(.*)$')

# Lado de una casilla dibujada, en puntos: de un 6 pt de formulario apretado a
# la de 14 pt de un impreso generoso.
CASILLA_MINIMA, CASILLA_MAXIMA = 5, 16

# Hueco que separa dos celdas del mismo renglón, en proporción a la letra. MuPDF
# ya deja en la misma línea lo que está a un espacio normal.
HUECO_ENTRE_CELDAS = 0.7

# Franja de la página, por arriba y por abajo, donde viven cabeceras y pies.
FRANJA = 0.08


@dataclass
class Tramo:
    texto: str
    tamano: float
    negrita: bool
    cursiva: bool
    mono: bool
    x0: float
    x1: float
    crudo: bool = False  # Markdown ya escrito (la casilla «[x]»): no se escapa
    enlace: str | None = None
    base_y: float | None = None


@dataclass
class Linea:
    """Un trozo de texto continuo en un renglón (PyMuPDF lo llama «line»)."""
    tramos: list[Tramo]
    x0: float
    y0: float
    x1: float
    y1: float
    nota_al_pie: bool = False
    # Los demás renglones de la nota, aunque estén en el folio siguiente.
    seguidas: list[Linea] = field(default_factory=list)

    @property
    def texto(self) -> str:
        return ''.join(t.texto for t in self.tramos)

    @property
    def tamano(self) -> float:
        return max((t.tamano for t in self.tramos if t.texto.strip()), default=0)

    @property
    def negrita(self) -> bool:
        return all(t.negrita for t in self.tramos if t.texto.strip())

    @property
    def cursiva(self) -> bool:
        return all(t.cursiva for t in self.tramos if t.texto.strip())

    @property
    def mono(self) -> bool:
        return all(t.mono for t in self.tramos if t.texto.strip())


@dataclass
class Renglon:
    """Las líneas que comparten altura. Separadas por un hueco grande, son celdas."""
    celdas: list[list[Linea]]
    y0: float
    y1: float
    pagina: int
    continuacion: bool = False

    @property
    def lineas(self) -> list[Linea]:
        return [linea for celda in self.celdas for linea in celda]

    @property
    def x0(self) -> float:
        return min(linea.x0 for linea in self.lineas)

    @property
    def x1(self) -> float:
        return max(linea.x1 for linea in self.lineas)

    @property
    def tamano(self) -> float:
        return max(linea.tamano for linea in self.lineas)

    @property
    def texto(self) -> str:
        return ' '.join(_texto_celda(celda) for celda in self.celdas)


@dataclass
class Tabla:
    filas: list[list[str]]
    y0: float
    pagina: int
    alineada_derecha: list[bool] = field(default_factory=list)
    caja: Caja | None = None


# ─── Lectura ────────────────────────────────────────────────────────────────


def pdf_a_markdown(ruta: str, imagenes: dict | None = None, *, conservar_enlaces: bool = False) -> str:
    """El PDF en Markdown.

    Con `imagenes` (un diccionario vacío), además coloca cada imagen del PDF en
    su sitio del texto como `![](imagenes/img-001.png)` y deja sus bytes en el
    diccionario con esa misma ruta. Lo usa «PDF a EPUB», donde un libro sin sus
    ilustraciones está incompleto. **Va apagado de serie**: «Documento a
    Markdown» y «Comparar PDF» no lo piden, y para ellos una imagen sería ruido.
    """
    destinos = {}
    with fitz.open(ruta) as documento:
        for pagina in documento:
            enderezar(pagina)
        paginas = [_leer_pagina(pagina, numero, para_epub=imagenes is not None,
                                enlaces=enlaces_de_pagina(documento, pagina, destinos) if conservar_enlaces else ())
                   for numero, pagina in enumerate(documento)]
        cajas = [pagina.rect for pagina in documento]
        colocadas = _imagenes(documento, imagenes) if imagenes is not None else {}

    altos = [caja.height for caja in cajas]
    if conservar_enlaces:
        enlazar_notas([(numero, lineas, altos[numero]) for numero, lineas, _ in paginas],
                      lambda numero, punto: _registrar_destino(destinos, numero, punto))
    cuerpo, pies = _quitar_cabeceras_y_pies(paginas, altos, len(cajas))
    lineas = [linea for _, lineas_pagina, _ in cuerpo for linea in lineas_pagina]
    if not any(linea.texto.strip() for linea in lineas) and not any(t for _, _, t in cuerpo):
        return ''

    tamano_cuerpo = _tamano_dominante(lineas)
    bloques = []
    for numero, lineas_pagina, tablas in cuerpo:
        de_la_pagina = _componer_pagina(
            lineas_pagina, tablas, tamano_cuerpo, colocadas.get(numero, []), cajas[numero], numero)
        portada = numero == 0 and len(cuerpo) > 1 and _es_portada(de_la_pagina, tamano_cuerpo)
        if numero in destinos:
            _asignar_anclas(de_la_pagina, destinos[numero])
        bloques.extend(de_la_pagina)
        if portada:
            bloques.append(Bloque('salto'))

    bloques = _unir_tablas_partidas(bloques, cajas)
    niveles = _niveles_de_titulo(bloques, tamano_cuerpo)
    partes = []
    for bloque in bloques:
        partes.extend(f'<a id="{ancla}"></a>' for ancla in bloque.anclas)
        if bloque.tipo != 'ancla':
            partes.append(_escribir(bloque, niveles))
    partes.extend(pies)
    return '\n\n'.join(parte for parte in partes if parte.strip()).strip() + '\n'


def enlaces_de_pagina(documento: fitz.Document, pagina: fitz.Page, destinos: dict) -> list[tuple[fitz.Rect, str]]:
    try:
        enlaces = pagina.get_links()
    except (ValueError, RuntimeError):
        return []
    resultado = []
    for enlace in enlaces:
        url = enlace.get('uri')
        numero = enlace.get('page')
        # PyMuPDF da un `[página /Fit]` como enlace con nombre, con la página en texto y contada desde uno.
        ajustado = enlace['kind'] == fitz.LINK_NAMED and isinstance(numero, str) and numero.isdecimal()
        if ajustado:
            numero = int(numero) - 1
        if enlace['kind'] == fitz.LINK_URI and url and _ENLACE_EXTERNO.match(url) and not re.search(r'[\x00-\x1f\x7f]', url):
            resultado.append((enlace['from'] * pagina.derotation_matrix, url))
        elif isinstance(numero, int) and 0 <= numero < len(documento) and (
            ajustado or enlace['kind'] == fitz.LINK_GOTO or enlace['kind'] == fitz.LINK_NAMED and enlace.get('nameddest')
        ):
            punto = enlace.get('to')
            if isinstance(punto, fitz.Point):
                pagina_destino = documento[numero]
                if enlace['kind'] == fitz.LINK_NAMED:
                    # PyMuPDF devuelve los destinos con nombre en coordenadas PDF.
                    punto = punto * matriz_pagina(pagina_destino)
                punto = punto * pagina_destino.derotation_matrix
                clave = tuple(round(v, 1) if isfinite(v) else None for v in punto)
            else:
                clave = (None, None)
            resultado.append((enlace['from'] * pagina.derotation_matrix, _registrar_destino(destinos, numero, clave)))
    return resultado


def _registrar_destino(destinos: dict, numero: int, punto: tuple) -> str:
    de_la_pagina = destinos.setdefault(numero, {})
    ancla = de_la_pagina.setdefault(punto, f'pdf-dest-{numero + 1}-{len(de_la_pagina) + 1}')
    return '#' + ancla


# Cuánto hay que girar la página para que se lea derecho un texto que corre en esa dirección.
_GIRO_PARA_LEER = {(0, -1): 90, (-1, 0): 180, (0, 1): 270}


def enderezar(pagina: fitz.Page) -> None:
    """Deja derecha una página cuyo texto está casi todo girado.

    Una hoja apaisada suele ser una vertical con el contenido tumbado y un
    `/Rotate`: leída sin él, cada renglón parecía una marca lateral y se perdía
    la página entera. Sólo cambia el documento en memoria.
    """
    direcciones = Counter()
    for bloque in pagina.get_text('dict', flags=fitz.TEXT_PRESERVE_WHITESPACE)['blocks']:
        for linea in bloque.get('lines', ()):
            direccion = tuple(round(valor) for valor in linea['dir'])
            direcciones[direccion] += sum(len(span['text'].strip()) for span in linea['spans'])
    if not direcciones:
        return
    dominante, cantidad = direcciones.most_common(1)[0]
    if dominante in _GIRO_PARA_LEER and cantidad * 2 > direcciones.total():
        pagina.set_rotation(_GIRO_PARA_LEER[dominante])
        pagina.remove_rotation()
    elif pagina.rotation:
        # El texto ya corre derecho sin el giro, que es como lo da PyMuPDF.
        pagina.set_rotation(0)


def _leer_pagina(pagina: fitz.Page, numero: int, para_epub: bool = False, enlaces=()):
    tablas = _tablas_con_rejilla(pagina, numero, enlaces)
    zonas = [fitz.Rect(t_bbox) for t_bbox, _ in tablas]
    lineas: list[Linea] = []
    texto = pagina.get_textpage(flags=_FLAGS_TEXTO)
    datos = texto.extractRAWDICT() if enlaces else texto.extractDICT()
    brutas = [bruta for bloque in datos['blocks'] for bruta in bloque.get('lines', [])]
    completas = texto.extractText().split('\n')[:-1]
    for bruta, completa in zip(brutas, completas if len(completas) == len(brutas) else [''] * len(brutas)):
        if abs(bruta['dir'][1]) > 0.1:  # texto girado: sellos, marcas laterales
            continue
        x0, y0, x1, y1 = bruta['bbox']
        centro = fitz.Point((x0 + x1) / 2, (y0 + y1) / 2)
        if any(centro in zona for zona in zonas):
            continue
        tramos = _tramos_linea(bruta, enlaces, para_epub)
        leido = ''.join(t.texto for t in tramos)
        if not leido.strip():
            continue
        # Un `ActualText` más largo que lo dibujado llega cortado por aquí y
        # entero en el texto llano.
        if len(completa) > len(leido) and completa.replace('\u00a0', ' ').startswith(leido):
            tramos[-1].texto += completa[len(leido):]
        _traducir_vineta(tramos)
        lineas.append(Linea(tramos, x0, y0, x1, y1))
    lineas = _sin_negrita_simulada(lineas)
    _poner_casillas(pagina, lineas)
    return numero, lineas, tablas


# Lo más pequeño que se considera una imagen de contenido, en puntos por lado.
# Por debajo son adornos: viñetas dibujadas, iconos de un pie, separadores.
IMAGEN_MINIMA = 48

# Una imagen que ocupa el mismo lugar de cabecera o pie en tantas páginas se
# considera decoración, igual que el texto que se repite en las franjas.
IMAGEN_REPETIDA = 3

# Los formatos que un lector de EPUB enseña tal cual; los demás (JPEG 2000,
# JBIG2, TIFF…) se pasan a PNG.
FORMATOS_WEB = {'png', 'jpeg', 'jpg', 'gif'}


def _posicion_decorativa(caja: fitz.Rect, pagina: fitz.Rect) -> tuple | None:
    if caja.y0 <= pagina.y0 + pagina.height * FRANJA and caja.y1 <= pagina.y0 + pagina.height * .2:
        origen, lado = pagina.y0, 'cabecera'
    elif caja.y1 >= pagina.y1 - pagina.height * FRANJA and caja.y0 >= pagina.y1 - pagina.height * .2:
        origen, lado = pagina.y1, 'pie'
    else:
        return None
    return lado, *(floor(v / 2 + .5) for v in (caja.x0 - pagina.x0, caja.y0 - origen, caja.width, caja.height))


def _imagenes_de(documento: fitz.Document, pagina: fitz.Page) -> list[dict]:
    """`pagina.get_image_info(xrefs=True)`, que falla entero si no puede leer una imagen."""
    huellas = {}
    for xref, *_ in pagina.get_images():
        try:
            huellas[fitz.Pixmap(documento, xref).digest] = xref
        except (RuntimeError, ValueError, fitz.mupdf.FzErrorBase) as error:
            if limites.es_falta_de_memoria(error):
                raise
    return [{**info, 'xref': huellas.get(info['digest'], 0)} for info in pagina.get_image_info(hashes=True)]


def _imagenes(documento: fitz.Document, destino: dict) -> dict:
    """Las imágenes de contenido de cada página, como bloques con su altura.

    Deja los bytes en `destino`, con la ruta con la que las nombra el Markdown.
    Una imagen o variante se guarda una vez aunque se use en varios sitios.
    """
    usos = Counter()
    por_pagina = []
    for pagina in documento:
        vistas = []
        caja_pagina = pagina.rect * pagina.derotation_matrix
        imagenes = _imagenes_de(documento, pagina)
        recortes_pagina, tenues = recortes_de_imagenes(pagina)
        apariciones = []
        for info in imagenes:
            matriz = info['transform']
            cola = recortes_pagina.get(clave_aparicion(matriz, info['width'], info['height']))
            if not cola and not info.get('xref'):
                # Un sombreado, que MuPDF también cuenta como imagen: es dibujo, no una ilustración.
                continue
            apariciones.append((info.get('xref', 0), fitz.Rect(info['bbox']), matriz,
                                cola.popleft() if cola else None, None))
        for tenue in tenues:
            apariciones.append((0, fitz.Rect(0, 0, 1, 1) * tenue.matriz, tuple(tenue.matriz), tenue.aparicion, tenue.imagen))
        for xref, caja, matriz, aparicion, imagen in apariciones:
            caja &= caja_pagina
            opacidad = aparicion.opacidad if aparicion else 1
            if opacidad <= 0:
                continue
            recortes = tuple(r for r in (aparicion.recortes if aparicion else ()) if not (r.rectangulo and caja in r.caja))
            for recorte in recortes:
                caja &= recorte.caja
            if caja.is_empty or caja.width < IMAGEN_MINIMA or caja.height < IMAGEN_MINIMA:
                continue
            posicion = _posicion_decorativa(caja, caja_pagina)
            vistas.append((xref, caja, matriz, (xref, posicion) if xref and posicion else None, recortes, opacidad, imagen,
                           aparicion.enmascarada if aparicion else None))
        usos.update({posicion for _, _, _, posicion, *_ in vistas if posicion is not None})
        por_pagina.append(vistas)

    colocadas: dict[int, list] = {}
    nombres: dict[tuple, str] = {}
    nombres_recortadas: dict[bytes, str] = {}
    for numero, vistas in enumerate(por_pagina):
        for xref, caja, matriz, posicion, recortes, opacidad, imagen, enmascarada in vistas:
            if posicion and usos[posicion] >= IMAGEN_REPETIDA:
                continue
            propia = bool(recortes) or imagen is not None or enmascarada is not None
            a, b, c, d, x, y = matriz
            normal = not recortes and not enmascarada and opacidad == 1 and a > 0 and d > 0 and abs(b) + abs(c) < .001 and all(
                abs(valor - borde) < .001 for valor, borde in zip((x, y, x + a, y + d), caja))
            clave = (xref,) if normal else (xref, a, b, c, d, x - caja.x0, y - caja.y0, caja.width, caja.height, opacidad)
            nombre = nombres.get(clave) if xref and not propia else None
            if nombre is None:
                datos, extension = _bytes_de_imagen(documento, documento[numero], xref, caja,
                                                    None if normal else matriz, recortes, opacidad, imagen, enmascarada)
                if not datos:
                    continue
                nombre = nombres_recortadas.get(datos) if propia else None
                if nombre is None:
                    nombre = f'imagenes/img-{len(destino) + 1:03d}.{extension}'
                    destino[nombre] = datos
                    if propia:
                        nombres_recortadas[datos] = nombre
                    elif xref:
                        nombres[clave] = nombre
            colocadas.setdefault(numero, []).append((tuple(caja), Bloque('imagen', items=[nombre], y0=caja.y0, caja=tuple(caja))))
    return colocadas


def _bytes_de_imagen(documento: fitz.Document, pagina: fitz.Page, xref: int, caja: fitz.Rect, matriz: tuple | None,
                     recortes: tuple, opacidad: float, imagen, enmascarada: tuple[int, int, int] | None):
    """Los bytes de una imagen, en un formato que un lector de EPUB sepa enseñar.

    Tal cual si ya lo está (una foto sigue siendo el mismo JPEG, sin perder
    calidad); si lleva transparencia aparte o viene en un formato de impresión,
    en PNG. Las que no tienen `xref` (imágenes metidas en el propio contenido de
    la página) se rasterizan recortando su caja.
    """
    try:
        if enmascarada:
            return rasterizar_enmascarada(pagina, enmascarada, matriz, caja), 'png'
        if matriz is not None and (xref or imagen is not None):
            return rasterizar_colocacion(documento, xref, matriz, caja, recortes, opacidad, imagen), 'png'
        if not xref:
            return pagina.get_pixmap(clip=caja * pagina.rotation_matrix, dpi=150).tobytes('png'), 'png'
        extraida = documento.extract_image(xref)
        extension = (extraida.get('ext') or '').lower()
        if extraida.get('smask') or extension not in FORMATOS_WEB:
            mapa = fitz.Pixmap(documento, xref)
            if extraida.get('smask'):
                mapa = fitz.Pixmap(mapa, fitz.Pixmap(documento, extraida['smask']))
            if mapa.n - mapa.alpha >= 4:  # CMYK: un PNG no lo admite
                mapa = fitz.Pixmap(fitz.csRGB, mapa)
            return mapa.tobytes('png'), 'png'
        return extraida['image'], 'jpg' if extension == 'jpeg' else extension
    except (RuntimeError, ValueError, fitz.mupdf.FzErrorBase) as error:
        if limites.es_falta_de_memoria(error):
            raise
        # Una imagen que MuPDF no sabe leer se queda fuera; el resto del libro, no.
        return None, ''


def _poner_casillas(pagina: fitz.Page, lineas: list[Linea]) -> None:
    """Las casillas dibujadas delante de un texto pasan a «[x]» o «[ ]».

    Una casilla no es texto: es un cuadrado dibujado, así que sin esto una lista
    de tareas —o las opciones marcadas de un impreso— perdía justo lo que dice
    si algo está hecho o elegido. Si está marcada se decide mirando el centro
    en píxeles y no el trazado: una casilla vacía con borde redondeado también
    se dibuja como una figura rellena (el anillo del borde).
    """
    casillas = {}
    for dibujo in pagina.get_drawings():
        rect = dibujo['rect']
        if CASILLA_MINIMA <= rect.width <= CASILLA_MAXIMA and abs(rect.width - rect.height) <= 1.5:
            casillas[tuple(round(v) for v in rect)] = rect
    if not casillas:
        return
    usadas = set()
    for linea in sorted(lineas, key=lambda l: l.x0):
        centro = (linea.y0 + linea.y1) / 2
        for clave, rect in casillas.items():
            if clave in usadas or not rect.y0 - 2 <= centro <= rect.y1 + 2:
                continue
            if not 0 <= linea.x0 - rect.x1 <= max(12, linea.tamano):
                continue
            usadas.add(clave)
            marca = '[x] ' if _casilla_marcada(pagina, rect) else '[ ] '
            linea.tramos.insert(0, Tramo(marca, linea.tamano, False, False, False,
                                         rect.x0, rect.x1, crudo=True))
            linea.x0 = rect.x0
            break


def _casilla_marcada(pagina: fitz.Page, rect: fitz.Rect) -> bool:
    lado = min(rect.width, rect.height) * 0.3
    centro = fitz.Rect(rect.x0 + rect.width / 2 - lado / 2, rect.y0 + rect.height / 2 - lado / 2,
                       rect.x0 + rect.width / 2 + lado / 2, rect.y0 + rect.height / 2 + lado / 2)
    imagen = pagina.get_pixmap(clip=centro, dpi=144, colorspace=fitz.csGRAY)
    muestras = imagen.samples
    return bool(muestras) and sum(muestras) / len(muestras) < 200


def _tramos_linea(linea, enlaces, para_epub: bool = False) -> list[Tramo]:
    caja_linea = fitz.Rect(linea['bbox'])
    candidatos = [(rect, uri) for rect, uri in enlaces if rect.intersects(caja_linea)]
    tramos = []
    for span in linea['spans']:
        if para_epub and span.get('alpha') == 0 and span.get('char_flags', 0) & _RECORTADO:
            continue
        caracteres = span.get('chars', ())
        texto = span.get('text') if 'text' in span else ''.join(c['c'] for c in caracteres)
        if not texto:
            continue
        tramo = _tramo(span, texto)
        if not candidatos or not caracteres:
            tramos.append(tramo)
            continue
        previo = None
        for caracter in caracteres:
            x0, y0, x1, y1 = caracter['bbox']
            centro = ((x0 + x1) / 2, (y0 + y1) / 2)
            destino = next((uri for rect, uri in candidatos if centro in rect), None)
            letra = caracter['c'].replace('\u00a0', ' ')
            if previo is not None and previo.enlace == destino:
                previo.texto += letra
                previo.x1 = max(previo.x1, x1)
            else:
                previo = replace(tramo, texto=letra, x0=x0, x1=x1, enlace=destino)
                tramos.append(previo)
    return tramos


def _traducir_vineta(tramos: list[Tramo]) -> None:
    primero = tramos[0]
    primero.texto = VINETA_SIMBOLO.sub(r'\1•', primero.texto)
    # El segundo nivel de Word es una «o» de Courier delante de texto que no lo es.
    if primero.mono and primero.texto.strip() == 'o' and any(t.texto.strip() and not t.mono for t in tramos[1:]):
        primero.texto = '◦ '


def _es_marca_suelta(celda: list[Linea], siguiente: list[Linea]) -> bool:
    texto = ''.join(l.texto for l in celda).strip()
    if MARCA_SUELTA.match(texto):
        return True
    if texto == 'o' and all(l.mono for l in celda) and not siguiente[0].mono:
        celda[0].tramos = [replace(celda[0].tramos[0], texto='◦')]
        return True
    return False


def _tramo(span, texto: str) -> Tramo:
    fuente = span['font'].lower()
    flags = span['flags']
    return Tramo(
        texto=texto.replace('\u00a0', ' '),
        tamano=round(span['size'], 1),
        negrita=bool(flags & _NEGRITA) or any(p in fuente for p in ('bold', 'black', 'heavy', 'semibold')),
        cursiva=bool(flags & _CURSIVA) or 'italic' in fuente or 'oblique' in fuente,
        # La letra invisible del OCR se declara de ancho fijo, y no es código.
        mono='glyphless' not in fuente and (
            bool(flags & _MONO) or any(p in fuente for p in ('mono', 'courier', 'consolas', 'code'))),
        x0=span['bbox'][0], x1=span['bbox'][2],
        base_y=span['origin'][1],
    )


def _sin_negrita_simulada(lineas: list[Linea]) -> list[Linea]:
    """Quita las copias desplazadas con las que se simula la negrita.

    Un programa sin variante negrita de la fuente escribe el texto dos (o más)
    veces con una fracción de punto de desplazamiento. Se queda una copia, que
    pasa a contar como negrita.
    """
    resultado: list[Linea] = []
    for linea in lineas:
        gemela = next((otra for otra in resultado[-6:]
                       if otra.texto == linea.texto
                       and abs(otra.y0 - linea.y0) < 1 and abs(otra.x0 - linea.x0) < 2), None)
        if gemela:
            for tramo in gemela.tramos:
                tramo.negrita = True
            continue
        resultado.append(linea)
    return resultado


# ─── Tablas con rejilla ────────────────────────────────────────────────────


def merece_ser_tabla(columnas: int, filas: int, llenas: int, lineas_en_la_mayor: int,
                     de_formulario: int = 0) -> bool:
    """Si lo que ha encontrado `find_tables` es una tabla o sólo un recuadro.

    `find_tables` marca como tabla cualquier rejilla, y en un PDF hay rejillas
    por todas partes: el marco de una portada, una caja de aviso, un pie. Una
    tabla inventada es peor que una tabla perdida, aquí y en «Extraer tablas»,
    así que el criterio es uno solo y lo comparten los dos.

    Lo mide cada uno a su manera —uno sobre las líneas con su tamaño de letra,
    el otro sobre el texto llano—, pero la decisión se toma aquí.
    """
    if columnas < 2 or llenas < 3:
        return False
    # Una sola fila sólo vale si parece un formulario (etiqueta encima, valor
    # debajo), que es como se maquetan muchos impresos oficiales.
    if filas < 2 and de_formulario < 2:
        return False
    # Un marco con un párrafo dentro no es una tabla.
    return lineas_en_la_mayor <= 6


def _tablas_con_rejilla(pagina: fitz.Page, numero: int, enlaces=()):
    """Las tablas que se ven dibujadas. Descarta lo que sólo es un marco.

    Sin al menos dos bordes horizontales y dos verticales dibujados no puede
    haber una celda —la estrategia de `find_tables` sale de las líneas y los
    rectángulos—, y es lo que tiene una novela en casi todas sus páginas. Mirarlo
    antes cuesta muy poco y ahorra `find_tables`, que es casi todo el tiempo de
    un libro largo. Los rectángulos que cubren la página entera no cuentan: son
    el fondo, y un PDF sacado de un EPUB lleva uno en cada página.
    """
    if not _puede_tener_rejilla(pagina):
        return []
    try:
        encontradas = pagina.find_tables().tables
    except Exception:  # noqa: BLE001 — una detección fallida no debe tumbar la conversión
        return []
    resultado = []
    for tabla in encontradas:
        celdas = [[_celda_rejilla(pagina, rect, enlaces) for rect in fila.cells] for fila in tabla.rows]
        llenas = [c for fila in celdas for c in fila if c and c[0]]
        if not llenas:
            continue
        de_formulario = sum(1 for c in llenas if len(c[1]) >= 2 and c[1][0].tamano < c[1][1].tamano * 0.9)
        if not merece_ser_tabla(tabla.col_count, tabla.row_count, len(llenas),
                                max(len(c[1]) for c in llenas), de_formulario):
            continue
        extraida = _tabla_de_celdas(celdas, tabla.bbox[1], numero)
        extraida.caja = tabla.bbox
        resultado.append((tabla.bbox, extraida))
    return resultado


def _puede_tener_rejilla(pagina: fitz.Page) -> bool:
    """Si lo dibujado en la página da para formar al menos una celda."""
    area = abs(pagina.rect)
    horizontales = verticales = 0
    for dibujo in pagina.get_cdrawings():
        if abs(fitz.Rect(dibujo['rect'])) >= area * 0.9:
            continue
        for item in dibujo['items']:
            if item[0] in ('re', 'qu'):  # rectángulo o cuadrilátero: cuatro bordes
                horizontales += 2
                verticales += 2
            elif item[0] == 'l':
                inicio, fin = fitz.Point(item[1]), fitz.Point(item[2])
                if abs(inicio.y - fin.y) < 1:
                    horizontales += 1
                elif abs(inicio.x - fin.x) < 1:
                    verticales += 1
        if horizontales >= 2 and verticales >= 2:
            return True
    return False


def _celda_rejilla(pagina: fitz.Page, rect, enlaces=()):
    """(texto en Markdown, líneas con su tamaño) de una celda."""
    if rect is None:
        return None
    caja = fitz.Rect(rect)
    candidatos = [(area, uri) for area, uri in enlaces if caja.intersects(area)]
    datos = pagina.get_text('rawdict' if candidatos else 'dict', clip=caja, flags=_FLAGS_TEXTO)
    lineas = []
    for bloque in datos['blocks']:
        for bruta in bloque.get('lines', []):
            tramos = _tramos_linea(bruta, candidatos)
            if any(tramo.texto.strip() for tramo in tramos):
                lineas.append(Linea(tramos, *bruta['bbox']))
    lineas = _sin_negrita_simulada(lineas)
    return (_texto_celda(lineas), lineas)


def _tabla_de_celdas(celdas, y0: float, numero: int) -> Tabla:
    """Celdas de rejilla a filas de texto, desdoblando las de formulario."""
    def es_formulario(celda):
        if not celda or len(celda[1]) < 2:
            return False
        etiqueta, valor = celda[1][0], celda[1][1]
        return etiqueta.tamano < valor.tamano * 0.9

    llenas = [c for fila in celdas for c in fila if c and c[0]]
    formulario = sum(es_formulario(c) for c in llenas) >= max(2, len(llenas) * 0.6)

    filas: list[list[str]] = []
    for fila in celdas:
        if formulario:
            etiquetas, valores = [], []
            for celda in fila:
                if es_formulario(celda):
                    etiquetas.append(_markdown_tramos(celda[1][0].tramos).strip())
                    valores.append(_texto_celda(celda[1][1:]))
                else:
                    etiquetas.append('')
                    valores.append(celda[0] if celda else '')
            filas.append(etiquetas)
            filas.append(valores)
        else:
            filas.append([celda[0] if celda else '' for celda in fila])

    if formulario:
        # Las filas de etiquetas que no van en la cabecera se marcan en negrita:
        # "Markdown a PDF" las pinta como etiquetas.
        for indice in range(2, len(filas), 2):
            filas[indice] = [f'**{_sin_negrita(c)}**' if c else '' for c in filas[indice]]
    return Tabla(filas, y0, numero)


# ─── Cabeceras, pies y tamaño del cuerpo ───────────────────────────────────


def _quitar_cabeceras_y_pies(paginas, altos, total):
    # Cabeceras y pies son letra pequeña. Un título grande que cae en la franja
    # —«Solicitud… hoja 2» arriba del todo— es contenido, aunque cambie de
    # número en cada página.
    dominante = _tamano_dominante([l for _, lineas, _ in paginas for l in lineas])

    def _en_franja(linea, alto):
        return not linea.nota_al_pie and _en_la_franja(linea, alto) and linea.tamano <= dominante * 1.1

    if total < 2:
        # Con una sola página no hay repetición que buscar. Se quita el número
        # de página y lo que en la franja repite un texto de la propia página:
        # el título que muchos programas ponen también en el pie.
        limpias = []
        for numero, lineas, tablas in paginas:
            alto = altos[numero]
            fuera = {_normalizar(l.texto) for l in lineas if not _en_franja(l, alto)}
            limpias.append((numero, [l for l in lineas if not (_en_franja(l, alto) and (
                NUMERO_PAGINA.match(l.texto) or _normalizar(l.texto) in fuera))], tablas))
        return limpias, []

    firmas = Counter()
    textos: dict[str, set] = {}
    for numero, lineas, _ in paginas:
        vistas = {}
        for linea in lineas:
            if _en_franja(linea, altos[numero]):
                texto = linea.texto.strip()
                vistas[re.sub(r'\d+', '#', texto)] = texto
        firmas.update(vistas.keys())
        for firma, texto in vistas.items():
            textos.setdefault(firma, set()).add(texto)
    repetidas = {firma for firma, veces in firmas.items() if veces >= max(2, total * 0.6)}

    pies: list[str] = []
    limpias = []
    for numero, lineas, tablas in paginas:
        conservadas = []
        for linea in lineas:
            texto = linea.texto.strip()
            firma = re.sub(r'\d+', '#', texto)
            if _en_franja(linea, altos[numero]) and (firma in repetidas or NUMERO_PAGINA.match(texto)):
                # Lo que es igual en todas las páginas es información (un
                # teléfono, un aviso); lo que cambia lleva el número de página.
                if len(textos.get(firma, ())) == 1 and not NUMERO_PAGINA.match(texto):
                    nota = (_proteger_inicio(_texto_celda([linea])) if any(t.enlace for t in linea.tramos)
                            else _parrafo_simple(texto))
                    if nota not in pies:
                        pies.append(nota)
                continue
            conservadas.append(linea)
        limpias.append((numero, conservadas, tablas))
    return limpias, pies


def _normalizar(texto: str) -> str:
    return re.sub(r'\s+', ' ', texto).strip().casefold()


def _en_la_franja(linea: Linea, alto: float) -> bool:
    return linea.y1 < alto * FRANJA or linea.y0 > alto * (1 - FRANJA)


def _tamano_dominante(lineas: list[Linea]) -> float:
    pesos = Counter()
    for linea in lineas:
        for tramo in linea.tramos:
            if not tramo.mono:
                pesos[round(tramo.tamano * 2) / 2] += len(tramo.texto.strip())
    return pesos.most_common(1)[0][0] if pesos else 10


# ─── Renglones y bloques ───────────────────────────────────────────────────


def _renglones(lineas: list[Linea], pagina: int) -> list[Renglon]:
    """Agrupa las líneas por altura y, dentro de cada altura, en celdas."""
    renglones: list[Renglon] = []
    for linea in sorted(lineas, key=lambda l: (round(l.y0), l.x0)):
        alto = max(linea.y1 - linea.y0, 1)
        destino = next((r for r in reversed(renglones[-3:])
                        if abs((r.y0 + r.y1) / 2 - (linea.y0 + linea.y1) / 2) < alto * 0.45), None)
        if destino:
            destino.celdas.append([linea])
            destino.y0, destino.y1 = min(destino.y0, linea.y0), max(destino.y1, linea.y1)
        else:
            renglones.append(Renglon([[linea]], linea.y0, linea.y1, pagina))

    for renglon in renglones:
        lineas_ordenadas = sorted(renglon.lineas, key=lambda l: l.x0)
        celdas = [[lineas_ordenadas[0]]]
        for linea in lineas_ordenadas[1:]:
            anterior = celdas[-1][-1]
            hueco = linea.x0 - anterior.x1
            if hueco > max(linea.tamano, anterior.tamano) * HUECO_ENTRE_CELDAS:
                celdas.append([linea])
            else:
                celdas[-1].append(linea)
        # Una viñeta o un número sueltos, separados de su texto, van con él.
        if len(celdas) > 1 and _es_marca_suelta(celdas[0], celdas[1]):
            celdas[0:2] = [celdas[0] + celdas[1]]
        renglon.celdas = celdas
    return renglones


@dataclass
class Bloque:
    tipo: str  # titulo | parrafo | lista | codigo | cita | tabla | definiciones | imagen | salto
    renglones: list[Renglon] = field(default_factory=list)
    tabla: Tabla | None = None
    estilo: tuple = ()
    alineacion: str = ''
    items: list = field(default_factory=list)
    y0: float = 0
    caja: Caja | None = None
    anclas: list[str] = field(default_factory=list)


Caja = tuple[float, float, float, float]
ElementoPagina = tuple[Caja, Linea | Bloque]


def _asignar_anclas(bloques: list[Bloque], destinos: dict) -> None:
    if not bloques:
        # Una página sin texto puede seguir siendo el destino de un salto.
        bloques.append(Bloque('ancla', anclas=list(destinos.values())))
        return

    def caja_de(bloque):
        if bloque.caja:
            return bloque.caja
        if bloque.tabla and bloque.tabla.caja:
            return bloque.tabla.caja
        if bloque.renglones:
            return (min(r.x0 for r in bloque.renglones), min(r.y0 for r in bloque.renglones),
                    max(r.x1 for r in bloque.renglones), max(r.y1 for r in bloque.renglones))
        return (0, bloque.y0, 0, bloque.y0)

    cajas = [caja_de(bloque) for bloque in bloques]

    def distancia(punto, caja):
        return sum(max(caja[i] - v, 0, v - caja[i + 2]) for i, v in enumerate(punto) if v is not None)

    for punto, ancla in destinos.items():
        indice = min(range(len(bloques)), key=lambda i: distancia(punto, cajas[i]))
        bloques[indice].anclas.append(ancla)


@dataclass
class Columnas:
    inicio: int
    fin: int
    izquierda: list[ElementoPagina]
    derecha: list[ElementoPagina]
    coincidencias: int


def _columnas(elementos: list[ElementoPagina], pagina: fitz.Rect) -> list[Columnas]:
    """Localiza canales verticales con renglones de texto a ambos lados."""
    margenes: dict[int, list[Caja]] = {}
    for caja, elemento in elementos:
        if not isinstance(elemento, Linea):
            continue
        x = floor(caja[0] / 4 + .5) * 4
        if pagina.x0 + pagina.width * .25 < x < pagina.x0 + pagina.width * .8:
            margenes.setdefault(x, []).append(caja)

    candidatos = []
    for frontera, anclas in margenes.items():
        if len(anclas) < 3:
            continue
        x_derecha = min(caja[0] for caja in anclas)
        alto = anclas[0][3] - anclas[0][1]
        x_izquierda = x_derecha - max(3, alto / 3)
        hueco = 2 * alto

        def cerrar(inicio, limite):
            segmento = elementos[inicio:limite]
            alineadas = [caja for caja, elemento in segmento
                         if isinstance(elemento, Linea) and abs(caja[0] - frontera) < 4]
            if len(alineadas) < 3:
                return
            primera, ultima = alineadas[0][1], alineadas[-1][3]
            cercanas = [caja for caja, elemento in segmento if isinstance(elemento, Linea)
                        and caja[2] <= x_izquierda and caja[3] > primera - 3 and caja[1] < ultima + 3]
            if len(cercanas) < 3:
                return
            inicio_y, fin_y = min(primera, cercanas[0][1]), max(ultima, cercanas[-1][3])
            desde = next(i for i in range(inicio, limite) if elementos[i][0][3] > inicio_y)
            hasta = desde
            while desde > inicio and elementos[desde][0][1] - elementos[desde - 1][0][3] <= hueco:
                desde -= 1
            while hasta < limite and elementos[hasta][0][1] - fin_y <= hueco:
                fin_y = max(fin_y, elementos[hasta][0][3])
                hasta += 1
            izquierda, derecha = [], []
            for elemento in elementos[desde:hasta]:
                (izquierda if elemento[0][2] <= x_izquierda else derecha).append(elemento)
            candidatos.append(Columnas(desde, hasta, izquierda, derecha, min(len(alineadas), len(cercanas))))

        inicio = 0
        for i, (caja, _) in enumerate(elementos):
            if caja[2] > x_izquierda and caja[0] < x_derecha - 2:
                cerrar(inicio, i)
                inicio = i + 1
        cerrar(inicio, len(elementos))
    elegidas = []
    for candidato in sorted(candidatos, key=lambda bloque: (-bloque.coincidencias, bloque.inicio)):
        if not any(b.inicio < candidato.fin and candidato.inicio < b.fin for b in elegidas):
            elegidas.append(candidato)
    return sorted(elegidas, key=lambda bloque: bloque.inicio)


def _componer_pagina(lineas: list[Linea], tablas: list[tuple[Caja, Tabla]], cuerpo: float,
                     imagenes: list[tuple[Caja, Bloque]], caja: fitz.Rect, numero: int) -> list[Bloque]:
    renglones = _renglones([linea for linea in lineas if not linea.nota_al_pie], numero)
    # Las tablas sin bordes se reconocen antes de separar el texto en columnas.
    insertados = [(recta, Bloque('tabla', tabla=tabla, y0=tabla.y0)) for recta, tabla in tablas] + imagenes
    for linea in lineas:
        if linea.nota_al_pie:
            recta = (linea.x0, linea.y0, linea.x1, linea.y1)
            renglones_nota = [Renglon([[l]], l.y0, l.y1, numero) for l in (linea, *linea.seguidas)]
            insertados.append((recta, Bloque('nota', renglones_nota, y0=linea.y0, caja=recta)))
    restantes = []
    indice = 0
    while indice < len(renglones):
        tabla, consumidos = _tabla_sin_rejilla(renglones, indice)
        if tabla:
            filas = renglones[indice:indice + consumidos]
            recta = (min(r.x0 for r in filas), filas[0].y0, max(r.x1 for r in filas), max(r.y1 for r in filas))
            if tabla.tabla:
                tabla.tabla.caja = recta
            insertados.append((recta, tabla))
            indice += consumidos
        else:
            restantes.append(renglones[indice])
            indice += 1

    elementos: list[ElementoPagina] = list(insertados)
    elementos.extend(((l.x0, l.y0, l.x1, l.y1), l) for r in restantes for l in r.lineas)
    elementos.sort(key=lambda elemento: (elemento[0][1], elemento[0][0]))
    columnas = _columnas(elementos, caja)
    if not columnas:
        return _componer_grupo(restantes, [bloque for _, bloque in insertados], cuerpo, renglones)
    grupos = []
    inicio = 0
    for bloque in columnas:
        if inicio < bloque.inicio:
            grupos.append(elementos[inicio:bloque.inicio])
        grupos.extend((bloque.izquierda, bloque.derecha))
        inicio = bloque.fin
    if inicio < len(elementos):
        grupos.append(elementos[inicio:])
    salida = []
    for grupo in grupos:
        texto = _renglones([e for _, e in grupo if isinstance(e, Linea)], numero)
        otros = [e for _, e in grupo if isinstance(e, Bloque)]
        salida.extend(_componer_grupo(texto, otros, cuerpo))
    return salida


def _componer_grupo(renglones: list[Renglon], otros: list[Bloque], cuerpo: float,
                    referencia: list[Renglon] | None = None) -> list[Bloque]:
    margenes = referencia if referencia is not None else renglones
    izquierda = min((r.x0 for r in margenes), default=0)
    derecha = max((r.x1 for r in margenes), default=izquierda)
    elementos = otros + [_bloque_de_renglon(r, cuerpo, izquierda, derecha) for r in renglones]
    elementos.sort(key=lambda b: b.y0)
    return _fusionar(elementos, cuerpo, izquierda, derecha)


def _bloque_de_renglon(renglon: Renglon, cuerpo: float, izquierda: float, derecha: float) -> Bloque:
    lineas = renglon.lineas
    texto = ' '.join(linea.texto.strip() for linea in lineas)
    tamano = renglon.tamano
    y0 = renglon.y0

    if all(l.mono for l in lineas) and not any(t.enlace for l in lineas for t in l.tramos):
        return Bloque('codigo', [renglon], y0=y0)
    if TAREA.match(texto):
        return Bloque('lista', [renglon], y0=y0)
    if VINETA.match(texto) or NUMERADA.match(texto):
        # «1. DATOS DEL SOLICITANTE» en negrita y solo en su renglón es un
        # apartado, no una lista.
        if not (len(renglon.celdas) == 1 and all(l.negrita for l in lineas) and len(texto) < 90
                and NUMERADA.match(texto)):
            return Bloque('lista', [renglon], y0=y0)

    sola = len(renglon.celdas) == 1
    entera_negrita = all(l.negrita for l in lineas)
    grande = tamano >= cuerpo * (1.15 if entera_negrita else 1.5)
    if sola and len(texto) <= 120 and (grande or (entera_negrita and not texto.endswith((':', ',')))):
        estilo = (round(tamano * 2) / 2, entera_negrita)
        return Bloque('titulo', [renglon], estilo=estilo, y0=y0,
                      alineacion=_alineacion(renglon, izquierda, derecha))

    if all(l.cursiva for l in lineas) and renglon.x0 > izquierda + cuerpo * 1.5:
        return Bloque('cita', [renglon], y0=y0)
    return Bloque('parrafo', [renglon], y0=y0, alineacion=_alineacion(renglon, izquierda, derecha))


def _alineacion(renglon: Renglon, izquierda: float, derecha: float) -> str:
    ancho = derecha - izquierda
    if ancho <= 0 or renglon.x0 - izquierda < ancho * 0.15:
        return ''
    centro = (renglon.x0 + renglon.x1) / 2
    if abs(centro - (izquierda + derecha) / 2) < ancho * 0.06:
        return 'center'
    if derecha - renglon.x1 < ancho * 0.04:
        return 'right'
    return ''


def _fusionar(elementos: list[Bloque], cuerpo: float, izquierda: float, derecha: float) -> list[Bloque]:
    """Une renglones consecutivos del mismo tipo en párrafos, listas y bloques."""
    ancho = max(derecha - izquierda, 1)
    resultado: list[Bloque] = []
    for bloque in elementos:
        previo = resultado[-1] if resultado else None
        if previo and previo.renglones and bloque.renglones and previo.tipo == bloque.tipo \
                and bloque.tipo in ('parrafo', 'codigo', 'cita', 'titulo'):
            ultimo, nuevo = previo.renglones[-1], bloque.renglones[0]
            hueco = nuevo.y0 - ultimo.y1
            tamano = max(ultimo.tamano, nuevo.tamano)
            seguido = -tamano < hueco < tamano * (0.9 if bloque.tipo == 'codigo' else 0.6)
            if bloque.tipo == 'parrafo':
                corto = ultimo.x1 < derecha - ancho * 0.25 and ultimo.texto.rstrip().endswith(('.', ':', ';', '!', '?'))
                empieza_etiqueta = _empieza_por_etiqueta(nuevo)
                seguido = seguido and not corto and not empieza_etiqueta \
                    and previo.alineacion == bloque.alineacion and abs(nuevo.x0 - ultimo.x0) < tamano * 3
            if bloque.tipo == 'titulo':
                seguido = seguido and previo.estilo == bloque.estilo
            if seguido:
                previo.renglones.append(nuevo)
                continue
        if previo and bloque.tipo == 'parrafo' and previo.tipo == 'lista' and bloque.renglones:
            # Continuación de un elemento de lista: sangrado respecto a su viñeta.
            ultimo, nuevo = previo.renglones[-1], bloque.renglones[0]
            hueco = nuevo.y0 - ultimo.y1
            sangrado = nuevo.x0 > ultimo.x0 + 2 or (ultimo.continuacion and nuevo.x0 >= ultimo.x0 - 2)
            if -nuevo.tamano * 0.3 <= hueco < nuevo.tamano * 0.6 and sangrado:
                previo.renglones.append(nuevo)
                nuevo.continuacion = True
                continue
        if previo and bloque.tipo == 'lista' and previo.tipo == 'lista':
            ultimo, nuevo = previo.renglones[-1], bloque.renglones[0]
            if nuevo.y0 - ultimo.y1 < nuevo.tamano * 1.2:
                previo.renglones.append(nuevo)
                continue
        resultado.append(bloque)
    return resultado


def _empieza_por_etiqueta(renglon: Renglon) -> bool:
    primero = renglon.lineas[0].tramos
    negrita = ''.join(t.texto for t in primero if t.negrita).strip()
    return bool(negrita) and negrita.endswith(':') and renglon.lineas[0].texto.strip().startswith(negrita)


# ─── Tablas sin rejilla ────────────────────────────────────────────────────


def _tabla_sin_rejilla(renglones: list[Renglon], inicio: int):
    """Busca una tabla que empiece en `inicio` alineando columnas.

    Hacen falta al menos dos renglones seguidos con el mismo número de celdas
    (dos o más) cuyas columnas se solapen. Un renglón con menos celdas que cae
    dentro de las columnas y pegado al anterior es texto que continúa en otra
    línea de la celda.
    """
    primero = renglones[inicio]
    columnas = len(primero.celdas)
    if columnas < 2:
        return None, 0
    rangos = [(min(l.x0 for l in c), max(l.x1 for l in c)) for c in primero.celdas]
    filas = [[_texto_celda(c) for c in primero.celdas]]
    negritas = [all(l.negrita for l in primero.lineas)]
    derecha = [[c[-1].x1] for c in primero.celdas]
    fin = inicio + 1
    while fin < len(renglones):
        renglon = renglones[fin]
        anterior = renglones[fin - 1]
        if renglon.pagina != primero.pagina or renglon.y0 - anterior.y1 > renglon.tamano * 2.2:
            break
        asignadas = _asignar_columnas(renglon, rangos)
        if asignadas is None:
            break
        if len(renglon.celdas) == columnas:
            filas.append([''] * columnas)
            negritas.append(all(l.negrita for l in renglon.lineas))
            for indice, celda in asignadas:
                filas[-1][indice] = _texto_celda(celda)
                derecha[indice].append(celda[-1].x1)
                rangos[indice] = (min(rangos[indice][0], celda[0].x0), max(rangos[indice][1], celda[-1].x1))
        elif len(filas) >= 1 and renglon.y0 - anterior.y1 < renglon.tamano * 0.5:
            for indice, celda in asignadas:
                filas[-1][indice] = (filas[-1][indice] + ' ' + _texto_celda(celda)).strip()
        else:
            break
        fin += 1

    completas = sum(1 for fila in filas if all(fila))
    if len(filas) < 2 or completas < 1:
        return None, 0
    # Dos columnas de texto corrido son una maquetación a dos columnas, no una tabla.
    if columnas == 2 and (sum(1 for f in filas if min(len(f[0]), len(f[1])) > 45) > len(filas) / 2
                          or all(_texto_corrido([f[i] for f in filas]) for i in (0, 1))):
        return None, 0

    if columnas == 2 and all(f[0].replace('*', '').rstrip().endswith(':') for f in filas if f[0]):
        bloque = Bloque('definiciones', y0=primero.y0)
        bloque.items = [(f[0], f[1]) for f in filas]
        return bloque, fin - inicio

    for indice, negrita in enumerate(negritas):
        if negrita and indice > 0:
            filas[indice] = [f'**{_sin_negrita(c)}**' if c else '' for c in filas[indice]]
    alineada = [max(xs) - min(xs) < 2 and len(xs) > 2 for xs in derecha]
    tabla = Tabla(filas, primero.y0, primero.pagina, alineada)
    return Bloque('tabla', tabla=tabla, y0=primero.y0), fin - inicio


def _texto_corrido(celdas: list[str]) -> bool:
    """Si los renglones de una columna son una frase que sigue, y no datos sueltos."""
    siguen = sum(1 for celda in celdas[1:] if celda[:1].islower())
    return len(celdas) > 1 and siguen >= (len(celdas) - 1) * 0.4


def _asignar_columnas(renglon: Renglon, rangos):
    asignadas = []
    usadas = set()
    for celda in renglon.celdas:
        x0, x1 = celda[0].x0, max(l.x1 for l in celda)
        candidatas = [i for i, (a, b) in enumerate(rangos)
                      if i not in usadas and min(x1, b) - max(x0, a) > -2]
        if len(candidatas) != 1:
            return None
        usadas.add(candidatas[0])
        asignadas.append((candidatas[0], celda))
    return asignadas


# ─── Escritura ─────────────────────────────────────────────────────────────


def _niveles_de_titulo(bloques: list[Bloque], cuerpo: float) -> dict:
    estilos = sorted({b.estilo for b in bloques if b.tipo == 'titulo'}, key=lambda e: (-e[0], not e[1]))
    return {estilo: min(indice + 1, 4) for indice, estilo in enumerate(estilos)}


def _fila_en_negrita(fila: list[str]) -> bool:
    celdas = [celda.strip() for celda in fila if celda.strip()]
    return bool(celdas) and all(celda.startswith('**') and celda.endswith('**') for celda in celdas)


def _filas_de_cabecera(tabla: Tabla) -> int:
    titulo = sum(bool(celda) for celda in tabla.filas[0]) == 1
    fin_negritas = next((i for i, fila in enumerate(tabla.filas) if not _fila_en_negrita(fila)), 0)
    return min(len(tabla.filas), max(2 if titulo else 1, fin_negritas))


def _continuacion_de_tabla(anterior: Tabla, actual: Tabla, cajas: list[fitz.Rect]) -> int | None:
    """Devuelve cuántas filas de cabecera se repiten en una continuación."""
    if actual.pagina != anterior.pagina + 1 or len(anterior.filas[0]) != len(actual.filas[0]):
        return None
    if anterior.caja is None or actual.caja is None:
        return None
    a, b = cajas[anterior.pagina], cajas[actual.pagina]
    if a.y1 - anterior.caja[3] > max(18, a.height * .1) or actual.caja[1] - b.y0 > max(18, b.height * .1):
        return None
    tolerancia = max(3, (anterior.caja[2] - anterior.caja[0]) * .02)
    if any(abs((anterior.caja[i] - a.x0) - (actual.caja[i] - b.x0)) > tolerancia for i in (0, 2)):
        return None

    limite = min(_filas_de_cabecera(anterior), _filas_de_cabecera(actual))
    repetidas = 0
    for a_fila, b_fila in zip(anterior.filas[:limite], actual.filas[:limite]):
        if [_normalizar(celda.replace('*', '')) for celda in a_fila] != [
            _normalizar(celda.replace('*', '')) for celda in b_fila
        ]:
            break
        repetidas += 1
    if repetidas:
        return repetidas if repetidas == limite else None

    # Una continuación sin cabecera debe empezar con los mismos tipos de datos.
    ultima, primera = anterior.filas[-1], actual.filas[0]
    if _fila_en_negrita(primera) or not any(_es_valor_numerico(celda) for celda in ultima):
        return None
    if all(bool(a) == bool(b) and _es_valor_numerico(a) == _es_valor_numerico(b) for a, b in zip(ultima, primera)):
        return 0
    return None


def _unir_tablas_partidas(bloques: list[Bloque], cajas: list[fitz.Rect]) -> list[Bloque]:
    resultado: list[Bloque] = []
    for bloque in bloques:
        previo = resultado[-1] if resultado else None
        if previo and previo.tabla and bloque.tabla:
            repetidas = _continuacion_de_tabla(previo.tabla, bloque.tabla, cajas)
            if repetidas is not None:
                previo.tabla.filas.extend(bloque.tabla.filas[repetidas:])
                previo.tabla.pagina = bloque.tabla.pagina
                previo.tabla.caja = bloque.tabla.caja
                previo.anclas.extend(bloque.anclas)
                continue
        resultado.append(bloque)
    return resultado


def _es_portada(bloques: list[Bloque], cuerpo: float) -> bool:
    """Una primera página con un título grande y apenas texto más."""
    if not bloques or len(bloques) > 6 or any(b.tipo not in ('titulo', 'parrafo') for b in bloques):
        return False
    caracteres = sum(len(r.texto) for b in bloques for r in b.renglones)
    return caracteres < 400 and any(b.tipo == 'titulo' and b.estilo[0] >= cuerpo * 1.8 for b in bloques)


def _escribir(bloque: Bloque, niveles: dict) -> str:
    if bloque.tipo == 'salto':
        # La convención de pandoc y de casi todos los conversores de Markdown a PDF.
        return '<div style="page-break-after: always"></div>'
    if bloque.tipo == 'titulo':
        texto = ' '.join(_sin_negrita(r.texto.strip()) for r in bloque.renglones)
        if not any(t.enlace for r in bloque.renglones for linea in r.lineas for t in linea.tramos):
            texto = escapar_en_linea(texto)
        return '#' * niveles[bloque.estilo] + ' ' + texto
    if bloque.tipo == 'tabla':
        return _escribir_tabla(bloque.tabla)
    if bloque.tipo == 'imagen':
        return f'![]({bloque.items[0]})'
    if bloque.tipo == 'definiciones':
        return '\n'.join(
            f'**{_sin_negrita(etiqueta)}** {valor}'.rstrip() + ('  ' if i < len(bloque.items) - 1 else '')
            for i, (etiqueta, valor) in enumerate(bloque.items))
    if bloque.tipo == 'codigo':
        return _escribir_codigo(bloque)
    if bloque.tipo == 'lista':
        return _escribir_lista(bloque)
    if bloque.alineacion:
        convertir = (_LECTOR_EN_LINEA.renderInline if any(
            t.enlace for r in bloque.renglones for linea in r.lineas for t in linea.tramos) else _markdown_a_html_simple)
        html = '<br>'.join(convertir(_unir_renglones([r])) for r in bloque.renglones)
        return f'<p align="{bloque.alineacion}">{html}</p>'
    texto = _unir_renglones(bloque.renglones)
    if bloque.tipo == 'cita':
        return '> ' + texto
    return _proteger_inicio(texto)


def _unir_renglones(renglones: list[Renglon]) -> str:
    texto = ''
    for renglon in renglones:
        trozo = ' '.join(_texto_celda(c) for c in renglon.celdas).strip()
        if texto.endswith('-') and trozo[:1].islower():
            texto = texto[:-1] + trozo
        else:
            texto = (texto + ' ' + trozo).strip()
    return _limpiar_marcas(texto)


def _escribir_lista(bloque: Bloque) -> str:
    niveles: list[tuple[float, int, int]] = []
    lineas: list[str] = []
    for renglon in bloque.renglones:
        if renglon.continuacion and lineas:
            if lineas[-1].endswith('-') and renglon.texto[:1].islower():
                lineas[-1] = lineas[-1][:-1] + renglon.texto
            else:
                lineas[-1] += ' ' + renglon.texto
            continue
        plano = ' '.join(linea.texto.strip() for linea in renglon.lineas)
        tarea = TAREA.match(plano)
        numerada = NUMERADA.match(plano)
        vineta = VINETA.match(plano)
        marca, prefijo, omitir = '-', '', 0
        if tarea:
            prefijo, omitir = f'[{tarea[1].lower()}] ', tarea.start(2)
        elif numerada and numerada.group(1).isdigit():
            marca, omitir = f'{numerada[1]}.', numerada.start(3)
        elif vineta:
            omitir = vineta.start(2)
        cuerpo = ' '.join(_texto_celda(celda, omitir if i == 0 else 0) for i, celda in enumerate(renglon.celdas)).strip()
        x, ancho = renglon.x0, len(marca) + 1
        while niveles and x < niveles[-1][0] - 6:
            niveles.pop()
        if not niveles or x > niveles[-1][0] + 6:
            sangria = niveles[-1][1] + niveles[-1][2] if niveles else 0
            niveles.append((x, sangria, ancho))
        else:
            base, sangria, _ = niveles[-1]
            niveles[-1] = (base, sangria, ancho)
        lineas.append(' ' * sangria + f'{marca} {prefijo}{cuerpo}')
    return '\n'.join(lineas)


def _escribir_codigo(bloque: Bloque) -> str:
    izquierda = min(r.x0 for r in bloque.renglones)
    lineas = []
    for renglon in bloque.renglones:
        ancho_caracter = renglon.tamano * 0.6
        sangria = round((renglon.x0 - izquierda) / ancho_caracter) if ancho_caracter else 0
        lineas.append(' ' * sangria + ''.join(l.texto for l in renglon.lineas).rstrip())
    return bloque_codigo_markdown('\n'.join(lineas))


def bloque_codigo_markdown(cuerpo: str, lenguaje: str = '') -> str:
    valla = '`' * (1 + max(map(len, re.findall(r'`{3,}', cuerpo)), default=2))
    salto = '' if cuerpo.endswith('\n') else '\n'
    return f'{valla}{lenguaje}\n{cuerpo}{salto}{valla}'


def _escribir_tabla(tabla: Tabla) -> str:
    filas = [[re.sub(r'(?<!\\)\|', r'\\|', celda).replace('\n', '<br>') for celda in fila] for fila in tabla.filas]
    columnas = max(len(f) for f in filas)
    filas = [f + [''] * (columnas - len(f)) for f in filas]
    vacias = [i for i in range(columnas) if not any(f[i].strip() for f in filas)]
    filas = [[c for i, c in enumerate(f) if i not in vacias] for f in filas]
    columnas = len(filas[0])
    derecha = [i for i in range(columnas) if _columna_numerica([f[i] for f in filas[1:]])]
    separador = ['---:' if i in derecha else '---' for i in range(columnas)]
    filas[0] = [_sin_negrita(c) for c in filas[0]]
    lineas = ['| ' + ' | '.join(filas[0]) + ' |', '| ' + ' | '.join(separador) + ' |']
    lineas += ['| ' + ' | '.join(f) + ' |' for f in filas[1:]]
    return '\n'.join(lineas)


def _columna_numerica(valores: list[str]) -> bool:
    llenos = [valor for valor in valores if valor.strip()]
    return bool(llenos) and sum(_es_valor_numerico(valor) for valor in llenos) >= len(llenos) * 0.7


def _es_valor_numerico(valor: str) -> bool:
    texto = re.sub(r'(?<!\\)[*`]+', '', valor).strip()
    if texto.startswith('(') and texto.endswith(')'):
        texto = texto[1:-1].strip()
    return VALOR_NUMERICO.fullmatch(texto) is not None


# ─── Texto en línea ────────────────────────────────────────────────────────


def _texto_celda(lineas: list[Linea], omitir: int = 0) -> str:
    texto = ''
    for indice, linea in enumerate(lineas):
        if omitir and omitir >= len(linea.texto.strip()):
            omitir = max(0, omitir - len(linea.texto.strip()) - 1)
            continue
        comienzo = omitir + len(linea.texto) - len(linea.texto.lstrip()) if omitir else 0
        trozo = _markdown_tramos(linea.tramos, comienzo).strip()
        omitir = 0
        anterior = lineas[indice - 1] if indice else None
        pegada = anterior is not None and abs(anterior.y0 - linea.y0) < 2 \
            and linea.x0 - anterior.x1 < linea.tamano * 0.15 and not linea.texto[:1].isspace() \
            and not anterior.texto[-1:].isspace()
        texto += ('' if pegada or not texto else ' ') + trozo
    return _limpiar_marcas(texto)


def _markdown_tramos(tramos: list[Tramo], omitir: int = 0) -> str:
    """Tramos a Markdown en línea, juntando los contiguos con el mismo estilo."""
    grupos: list[list] = []
    for tramo in tramos:
        texto = tramo.texto[omitir:]
        omitir = max(0, omitir - len(tramo.texto))
        if not texto:
            continue
        estilo = None if tramo.crudo else (tramo.negrita and not tramo.mono, tramo.cursiva and not tramo.mono, tramo.mono)
        clave = (estilo, tramo.enlace)
        if grupos and grupos[-1][0] == clave:
            grupos[-1][1] += texto
        else:
            grupos.append([clave, texto])
    partes: list[list] = []
    for (estilo, enlace), texto in grupos:
        formateado = _formatear_tramo(texto, estilo)
        if partes and partes[-1][0] == enlace:
            partes[-1][1] += formateado
        else:
            partes.append([enlace, formateado])
    return ''.join(enlace_markdown(texto, enlace) if enlace else texto for enlace, texto in partes)


def _formatear_tramo(texto: str, estilo: tuple | None) -> str:
    if estilo is None or not texto.strip():
        return texto
    negrita, cursiva, mono = estilo
    inicio = texto[:len(texto) - len(texto.lstrip())]
    fin = texto[len(texto.rstrip()):]
    nucleo = texto.strip()
    if mono:
        valla = '`' * (1 + max(map(len, re.findall(r'`+', nucleo)), default=0))
        espacio = ' ' if nucleo.startswith('`') or nucleo.endswith('`') else ''
        nucleo = f'{valla}{espacio}{nucleo}{espacio}{valla}'
    else:
        nucleo = escapar_en_linea(nucleo)
        if cursiva:
            nucleo = f'*{nucleo}*'
        if negrita:
            nucleo = f'**{nucleo}**'
    return inicio + nucleo + fin


def enlace_markdown(texto: str, enlace: str) -> str:
    if not texto.strip():
        return texto
    destino = re.sub(r'[\s()<>\\|"*]', lambda m: quote(m[0], safe=''), enlace)
    destino = re.sub(r'&(?=(#[xX][\da-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);)', '&amp;', destino)
    return f'{texto[:len(texto) - len(texto.lstrip())]}[{texto.strip()}]({destino}){texto[len(texto.rstrip()):]}'


def escapar_en_linea(texto: str) -> str:
    texto = re.sub(r'([\\`*_\[\]<>|])', r'\\\1', texto)
    return texto


def _limpiar_marcas(texto: str) -> str:
    texto = re.sub(r'\s+', ' ', texto)
    # «**uno** **dos**» → «**uno dos**»
    texto = re.sub(r'\*\*\s+\*\*', ' ', texto)
    texto = texto.replace('****', '')
    texto = re.sub(r'` ([.,;:)])', r'`\1', texto)
    texto = re.sub(r'(?<![*\\])\*\s+\*(?!\*)', ' ', texto)
    return texto.strip()


def _sin_negrita(texto: str) -> str:
    return re.sub(r'(?<!\\)\*\*', '', texto)


def _proteger_inicio(texto: str) -> str:
    """Que un párrafo que empieza como «1. » o «# » no se lea como lista o título."""
    if re.match(r'^(\d{1,3})([.)])\s', texto):
        return re.sub(r'^(\d{1,3})([.)])', r'\1\\\2', texto)
    if re.match(r'^([#>+\-])\s', texto):
        return '\\' + texto
    return texto


def _parrafo_simple(texto: str) -> str:
    return _proteger_inicio(escapar_en_linea(texto))


def _markdown_a_html_simple(texto: str) -> str:
    html = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', texto)
    html = re.sub(r'(?<![\\*])\*(.+?)\*', r'<em>\1</em>', html)
    return html
