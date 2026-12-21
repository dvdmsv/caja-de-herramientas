"""Comparar dos documentos: qué páginas se corresponden y en qué se diferencian.

Está aparte de la herramienta a propósito, como `pdf_estructura.py`: aquí no hay
archivos, ni sesión, ni Flask, así que se puede probar con listas y con imágenes
hechas a mano.

Son tres preguntas independientes y se responden por separado:

1. **Qué página de un documento es cuál en el otro** (`alinear`). Si alguien mete
   una página en medio, las demás no cambian: lo que cambia es su número. Casar
   por posición diría que ha cambiado todo de ahí para abajo.
2. **Qué dice cada uno** (`diferencias_de_texto`), sobre el Markdown que saca
   `pdf_estructura`, que es lo que ya se usa para leer un PDF como texto.
3. **Qué se ve distinto** (`zonas_cambiadas`). Una firma nueva o un logotipo
   cambiado no tocan una sola letra, así que el texto no los ve.
"""
import difflib
import re
from dataclasses import dataclass

from PIL import Image, ImageChops

IGUAL = 'igual'
CAMBIADA = 'cambiada'
ANADIDA = 'añadida'
QUITADA = 'quitada'

ANADIDO = 'añadido'
QUITADO = 'quitado'
CAMBIADO = 'cambiado'

MAXIMO_PARES_REEMPLAZO = 10_000
LADO_CONTENIDO = 12


@dataclass(frozen=True)
class Pareja:
    """Una página del documento A frente a la que le corresponde en el B.

    `a` y `b` son índices desde cero; uno de los dos es `None` cuando la página
    sólo está en un lado.
    """
    estado: str
    a: int | None
    b: int | None


@dataclass(frozen=True)
class Diferencia:
    tipo: str
    antes: str
    despues: str


def alinear(paginas_a: list[str], paginas_b: list[str]) -> list[Pareja]:
    """Empareja las páginas de los dos documentos por lo que dicen.

    Dos páginas con el mismo texto salen como iguales aunque se vean distintas:
    quien compare también los píxeles puede ascender una pareja a `cambiada`.
    """
    huellas_a = [huella(texto) for texto in paginas_a]
    huellas_b = [huella(texto) for texto in paginas_b]
    comparador = difflib.SequenceMatcher(None, huellas_a, huellas_b, autojunk=False)

    parejas: list[Pareja] = []
    for etiqueta, i1, i2, j1, j2 in comparador.get_opcodes():
        if etiqueta == 'equal':
            parejas += [Pareja(IGUAL, i, j) for i, j in zip(range(i1, i2), range(j1, j2))]
        elif etiqueta == 'replace':
            parejas.extend(_reemplazos(huellas_a, huellas_b, i1, i2, j1, j2))
        elif etiqueta == 'delete':
            parejas += [Pareja(QUITADA, i, None) for i in range(i1, i2)]
        else:  # insert
            parejas += [Pareja(ANADIDA, None, j) for j in range(j1, j2)]
    return parejas


def huella(texto: str) -> str:
    """El texto de una página sin lo que no distingue: espacios y mayúsculas."""
    return ' '.join(texto.split()).lower()


def _es_visual(huella: str) -> bool:
    return huella.startswith('\0')


def _miniatura(huella: str) -> str:
    # Una página con texto repetido lleva su miniatura seguida del texto normalizado.
    return huella[1:].partition('\0')[0]


def _parecido_rgb(a: str, b: str, maximo: int, penalizacion: int) -> int:
    distancia, tinta = 0, 0
    blanco = ord('7')
    for ca, cb in zip(a, b):
        izquierda, derecha = ord(ca), ord(cb)
        distancia += abs(izquierda - derecha)
        tinta += blanco - min(izquierda, derecha)
    # Mide el cambio respecto a las zonas dibujadas, para que el fondo blanco
    # no haga coincidir por error páginas con poco contenido visible.
    return max(0, maximo - penalizacion * distancia // tinta) if tinta else 0


def _contenido_visual(miniatura: str) -> str:
    if not re.fullmatch(r'[0-9]{4}', miniatura[:4]):
        return ''
    ancho, alto = int(miniatura[:2]), int(miniatura[2:4])
    datos = miniatura[4:]
    if not ancho or not alto or len(datos) != ancho * alto * 3:
        return ''

    x0, y0, x1, y1 = ancho, alto, 0, 0
    for y in range(alto):
        for x in range(ancho):
            i = (y * ancho + x) * 3
            if min(datos[i:i + 3]) <= '4':
                x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x + 1), max(y1, y + 1)
    if min(x1 - x0, y1 - y0) < 3:
        return ''

    # Centra la caja de contenido en un cuadrado y toma cuatro muestras por
    # celda. La proporción se mantiene, aunque se hayan recortado los márgenes.
    lado = max(x1 - x0, y1 - y0)
    muestras = LADO_CONTENIDO * 2

    def eje(inicio, fin):
        centro = (inicio + fin - lado) * muestras
        return [(centro + (2 * j + 1) * lado) // (2 * muestras) for j in range(muestras)]

    columnas, filas = eje(x0, x1), eje(y0, y1)
    contenido = []
    for f in range(0, muestras, 2):
        for c in range(0, muestras, 2):
            rgb = []
            for y in filas[f:f + 2]:
                for x in columnas[c:c + 2]:
                    i = (y * ancho + x) * 3
                    rgb.append(datos[i:i + 3] if x0 <= x < x1 and y0 <= y < y1 else '777')
            contenido.extend(chr((sum(map(ord, canal)) + 2) // 4) for canal in zip(*rgb))
    return ''.join(contenido)


def _parecido_visual(a: str, b: str, contenido_a: str, contenido_b: str) -> int:
    if not a or not b:
        return 0
    directo = _parecido_rgb(a[4:], b[4:], 2000, 8000) if len(a) == len(b) and a[:4] == b[:4] else 0
    if directo >= 1500 or not contenido_a or not contenido_b:
        return directo
    # La miniatura recentrada tolera el cambio de márgenes y una pequeña
    # desviación de muestreo. Un parecido directo fuerte tiene preferencia.
    return max(directo, _parecido_rgb(contenido_a, contenido_b, 1500, 2700))


def _reemplazos(a: list[str], b: list[str], i: int, x: int, j: int, y: int):
    """Ante inserciones y ediciones contiguas, conserva las parejas más parecidas."""
    a_corto = x - i <= y - j
    cortos, largos = sorted((x - i, y - j))

    def coincide(c, l):
        ia, ib = (i + c, j + l) if a_corto else (i + l, j + c)
        # Con el mismo texto y dos miniaturas, decide la comparación a 110 ppp.
        mismo_texto = (_es_visual(a[ia]) and _es_visual(b[ib])
                       and a[ia][1:].partition('\0')[2] == b[ib][1:].partition('\0')[2])
        estado = IGUAL if mismo_texto else CAMBIADA
        return Pareja(estado, ia, ib)

    def sobra(l):
        return Pareja(ANADIDA, None, j + l) if a_corto else Pareja(QUITADA, i + l, None)

    if not cortos or cortos == largos or cortos * largos > MAXIMO_PARES_REEMPLAZO:
        for l in range(largos):
            yield coincide(l, l) if l < cortos else sobra(l)
        return

    corto, largo = (a[i:x], b[j:y]) if a_corto else (b[j:y], a[i:x])
    palabras_cortas = [set() if _es_visual(h) else set(re.findall(r'[^\W_]+', h.lower())) for h in corto]
    palabras_largas = [set() if _es_visual(h) else set(re.findall(r'[^\W_]+', h.lower())) for h in largo]
    minis_cortas = [_miniatura(h) if _es_visual(h) else '' for h in corto]
    minis_largas = [_miniatura(h) if _es_visual(h) else '' for h in largo]
    contenido_corto = list(map(_contenido_visual, minis_cortas))
    contenido_largo = list(map(_contenido_visual, minis_largas))
    puntajes = [[0] * (largos + 1) for _ in range(cortos + 1)]
    unir = [bytearray(largos) for _ in range(cortos)]
    for c in range(cortos - 1, -1, -1):
        ultimo = largos - (cortos - c)
        for l in range(ultimo, -1, -1):
            if minis_cortas[c] or minis_largas[l]:
                parecido = _parecido_visual(minis_cortas[c], minis_largas[l], contenido_corto[c], contenido_largo[l])
            else:
                izquierda, derecha = palabras_cortas[c], palabras_largas[l]
                denominador = len(izquierda) + len(derecha)
                parecido = 2000 * len(izquierda & derecha) // denominador if denominador else 0
            pareja = parecido + puntajes[c + 1][l + 1]
            if l == ultimo or pareja >= puntajes[c][l + 1]:
                puntajes[c][l] = pareja
                unir[c][l] = 1
            else:
                puntajes[c][l] = puntajes[c][l + 1]
    c = 0
    for l in range(largos):
        if c < cortos and unir[c][l]:
            yield coincide(c, l)
            c += 1
        else:
            yield sobra(l)


def diferencias_de_texto(antes: str, despues: str) -> list[Diferencia]:
    """Qué párrafos se añaden, se quitan o cambian, en el orden en que salen.

    Se compara línea a línea sobre el Markdown: cada línea es un párrafo, un
    título o una fila de tabla, que es la unidad que una persona reconoce.
    """
    lineas_antes = _lineas(antes)
    lineas_despues = _lineas(despues)
    comparador = difflib.SequenceMatcher(None, lineas_antes, lineas_despues, autojunk=False)

    diferencias: list[Diferencia] = []
    for etiqueta, i1, i2, j1, j2 in comparador.get_opcodes():
        if etiqueta == 'equal':
            continue
        if etiqueta == 'replace':
            for pareja in _reemplazos(lineas_antes, lineas_despues, i1, i2, j1, j2):
                if pareja.a is None:
                    diferencias.append(Diferencia(ANADIDO, '', lineas_despues[pareja.b]))
                elif pareja.b is None:
                    diferencias.append(Diferencia(QUITADO, lineas_antes[pareja.a], ''))
                else:
                    diferencias.append(Diferencia(CAMBIADO, lineas_antes[pareja.a], lineas_despues[pareja.b]))
        elif etiqueta == 'delete':
            diferencias += [Diferencia(QUITADO, lineas_antes[i], '') for i in range(i1, i2)]
        else:
            diferencias += [Diferencia(ANADIDO, '', lineas_despues[j]) for j in range(j1, j2)]
    return diferencias


def _lineas(texto: str) -> list[str]:
    return [linea.strip() for linea in texto.splitlines() if linea.strip()]


def zonas_cambiadas(imagen_a: Image.Image, imagen_b: Image.Image, umbral: int = 40,
                    hueco: int = 10, minimo: int = 3) -> list[tuple[int, int, int, int]]:
    """Los rectángulos donde las dos páginas no coinciden, en píxeles de la B.

    `umbral` es cuánto tiene que cambiar un píxel para contar: por debajo están
    el ruido del antialiasing y las diferencias de rasterizado, que si no
    marcarían la página entera. Las filas con algo se agrupan en bandas —`hueco`
    dice cuántas filas en blanco no rompen una— y de cada banda sale su recuadro.
    """
    if imagen_a.size != imagen_b.size:
        # Páginas de distinto tamaño: se comparan a la medida de la nueva, que es
        # la que se va a enseñar.
        imagen_a = imagen_a.resize(imagen_b.size)
    return zonas_cambiadas_por_franjas([(imagen_a, imagen_b)], umbral, hueco, minimo)


def zonas_cambiadas_por_franjas(franjas, umbral: int = 40, hueco: int = 10,
                                minimo: int = 3) -> list[tuple[int, int, int, int]]:
    """Agrupa los cambios RGB en bandas, incluso si cruzan un corte del raster."""
    bandas: list[list[int]] = []
    primer_y = 0
    tabla = [255 if valor >= umbral else 0 for valor in range(256)]
    for anterior, nueva in franjas:
        a = anterior if anterior.mode == 'RGB' else anterior.convert('RGB')
        b = nueva if nueva.mode == 'RGB' else nueva.convert('RGB')
        rojo, verde, azul = ImageChops.difference(a, b).split()
        mascara = ImageChops.lighter(ImageChops.lighter(rojo, verde), azul).point(tabla)
        caja = mascara.getbbox()
        if caja:
            for fila in range(caja[1], caja[3]):
                cambio = mascara.crop((caja[0], fila, caja[2], fila + 1)).getbbox()
                if cambio:
                    x0, x1 = caja[0] + cambio[0], caja[0] + cambio[2]
                    y = primer_y + fila
                    if bandas and y - bandas[-1][3] <= hueco:
                        banda = bandas[-1]
                        banda[0], banda[2], banda[3] = min(banda[0], x0), max(banda[2], x1), y + 1
                    else:
                        bandas.append([x0, y, x1, y + 1])
        primer_y += nueva.height
    return [(x0, y0, x1, y1) for x0, y0, x1, y1 in bandas if y1 - y0 >= minimo]
