import re
from math import atan2, ceil, degrees, floor

import fitz

from api.anotaciones_tachadas import tachar_encima
from api.pdf_geometria import matriz_pagina, matriz_visible, sin_unidad
from api.texto_tachado_pdf import capas
from errors import ApiError


def dar_recursos_a_las_formas(pagina: fitz.Page) -> None:
    """Las formas sin recursos propios usan los de quien las contiene: se los copia.

    Es una forma antigua, pero válida, de escribir un PDF. Al tachar, MuPDF
    reescribe cada forma con sus propios recursos, no encuentra lo heredado
    —un estado gráfico, una fuente— y lo tira: la forma cambiaba de aspecto.
    """
    documento = pagina.parent
    tipo, recursos = documento.xref_get_key(pagina.xref, 'Resources')
    if tipo not in ('xref', 'dict'):
        return
    pendientes, vistos = [(pagina.xref, recursos)], set()
    while pendientes:
        actual, recursos = pendientes.pop()
        clase, lista = documento.xref_get_key(actual, 'Resources/XObject')
        if clase == 'xref':
            lista = documento.xref_object(int(lista.split()[0]))
        for xref in map(int, re.findall(r'/[^\s/<>\[\]()]+\s+(\d+) 0 R', lista or '')):
            if xref in vistos or documento.xref_get_key(xref, 'Subtype')[1] != '/Form':
                continue
            vistos.add(xref)
            # Dentro de otra forma se heredan los de esa forma, no los de la
            # página: con los de la página, el texto cambiaba de letra.
            tipo, propios = documento.xref_get_key(xref, 'Resources')
            if tipo == 'null':
                documento.xref_set_key(xref, 'Resources', recursos)
                propios = recursos
            pendientes.append((xref, propios))


def aplicar_tachados(pagina: fitz.Page, zonas: list[tuple], *, pintar=True, modo='todo') -> None:
    """Aplica las zonas elegidas y conserva las anotaciones Redact del PDF."""
    if not zonas:
        return
    documento = pagina.parent
    pendientes = [anotacion.xref for anotacion in pagina.annots(types=(fitz.PDF_ANNOT_REDACT,))]
    giro = pagina.rotation
    dar_recursos_a_las_formas(pagina)
    try:
        # Las zonas ya van sin girar. Con la página recortada y girada, PyMuPDF
        # borraba el texto en su sitio y pintaba la barra en otro.
        pagina.set_rotation(0)
        # PyMuPDF aplica todas las anotaciones Redact de la página en una pasada.
        for xref in pendientes:
            documento.xref_set_key(xref, 'Subtype', '/Stamp')
        with sin_unidad(pagina) as unidad:
            for rect, color in zonas:
                pagina.add_redact_annot(fitz.Rect(rect) / unidad, fill=color if pintar else False)
            pagina.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_NONE if modo == 'sin_imagenes' else fitz.PDF_REDACT_IMAGE_PIXELS,
                graphics=(fitz.PDF_REDACT_LINE_ART_NONE if modo == 'solo_imagenes'
                          else fitz.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED),
                text=fitz.PDF_REDACT_TEXT_NONE if modo == 'solo_imagenes' else fitz.PDF_REDACT_TEXT_REMOVE)
    finally:
        pagina.set_rotation(giro)
        for xref in pendientes:
            documento.xref_set_key(xref, 'Subtype', '/Redact')
    if modo == 'todo':
        tachar_encima(pagina, [rect for rect, _ in zonas])


def _pdf_numeros(valores):
    return ' '.join(f'{v:.10f}' for v in valores)


def _transformar_contenido(pagina, matriz):
    pagina.wrap_contents()
    fitz.TOOLS._insert_contents(pagina, f'q {_pdf_numeros(matriz)} cm\n'.encode('ascii'), overlay=False)
    fitz.TOOLS._insert_contents(pagina, b'\nQ\n', overlay=True)


def _glifos_visibles(pagina):
    semanticas, literales = capas(pagina)
    for linea in literales if literales is not None else semanticas:
        angulo = degrees(atan2(linea.direccion[1], linea.direccion[0]))
        for caracter, caja in zip(linea.texto, linea.cajas):
            if caja is not None:
                yield caracter, angulo, fitz.Point((caja[0] + caja[2]) / 2, (caja[1] + caja[3]) / 2)


def _comprobar_glifos(esperados, actuales):
    celdas = {}
    paso = 0.05
    for caracter, _, punto in actuales:
        clave = (caracter, floor(punto.x / paso), floor(punto.y / paso))
        celdas.setdefault(clave, []).append(punto)

    def encontrar(caracter, punto):
        x, y = floor(punto.x / paso), floor(punto.y / paso)
        for i in (x - 1, x, x + 1):
            for j in (y - 1, y, y + 1):
                vecinos = celdas.get((caracter, i, j), ())
                for k, vecino in enumerate(vecinos):
                    if abs(vecino.x - punto.x) <= paso and abs(vecino.y - punto.y) <= paso:
                        vecinos.pop(k)
                        return True
        return False

    if (len(esperados) != sum(map(len, celdas.values()))
            or any(not encontrar(c, punto) for c, _, punto in esperados)):
        raise ApiError('El tachado oblicuo afecta a texto ajeno o deja parte del dato. '
                       'No se ha guardado la copia.', 422)


def _bandas_del_cuadro(cuadro):
    """Cubre el cuadrilátero por franjas con un margen subpunto."""
    puntos = (cuadro.ul, cuadro.ur, cuadro.lr, cuadro.ll)
    aristas = list(zip(puntos, (*puntos[1:], puntos[0])))

    def extremos(y):
        xs = []
        for a, b in aristas:
            if min(a.y, b.y) <= y <= max(a.y, b.y):
                if a.y == b.y:
                    xs.extend((a.x, b.x))
                else:
                    xs.append(a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y))
        return min(xs), max(xs)

    cortes = sorted({p.y for p in puntos})
    for y0, y1 in zip(cortes, cortes[1:]):
        a, b = extremos(y0)
        c, d = extremos(y1)
        pasos = max(1, ceil(max(y1 - y0, abs(a - c), abs(b - d)) / 0.75))
        for i in range(pasos):
            ii, ss = i / pasos, (i + 1) / pasos
            yield fitz.Rect(min(a + (c - a) * ii, a + (c - a) * ss), y0 + (y1 - y0) * ii,
                            max(b + (d - b) * ii, b + (d - b) * ss), y0 + (y1 - y0) * ss)


def aplicar_tachados_oblicuos(pagina: fitz.Page, zonas: list[tuple]) -> None:
    """Orienta la página de trabajo con cada renglón y restaura el contenido."""
    if not zonas:
        return
    pdf_a_pagina = matriz_pagina(pagina) * ~matriz_visible(pagina)
    pagina_a_pdf = ~pdf_a_pagina
    caja = pagina.rect * ~matriz_visible(pagina)
    x, y = (caja.tl + caja.br) / 2
    grupos = {}
    mascaras = []
    for cuadro, angulo, color in zonas:
        grupos.setdefault(round(angulo, 5), []).append((cuadro, color))
        puntos = [p * pagina_a_pdf for p in (cuadro.ul, cuadro.ur, cuadro.lr, cuadro.ll)]
        trazado = f'{_pdf_numeros(puntos[0])} m ' + ' '.join(f'{_pdf_numeros(p)} l' for p in puntos[1:])
        mascaras.append(f'{_pdf_numeros(color)} rg {trazado} h f')

    proyecciones = {}
    for angulo, grupo in grupos.items():
        giro = fitz.Matrix(1, 0, 0, 1, -x, -y) * fitz.Matrix(-angulo) * fitz.Matrix(1, 0, 0, 1, x, y)
        marcas = [((cuadro * giro).rect, color) for cuadro, color in grupo]
        proyecciones[angulo] = (giro, marcas)

    esperados = []
    for caracter, angulo, punto in _glifos_visibles(pagina):
        marcado = any(abs((angulo - giro + 180) % 360 - 180) < 0.01
                      and any(rect.contains(punto * transformacion) for rect, _ in marcas)
                      for giro, (transformacion, marcas) in proyecciones.items())
        if not marcado:
            esperados.append((caracter, angulo, punto))

    for giro, marcas in proyecciones.values():
        transformacion = pdf_a_pagina * giro * pagina_a_pdf
        _transformar_contenido(pagina, transformacion)
        try:
            aplicar_tachados(pagina, marcas, pintar=False, modo='sin_imagenes')
        finally:
            _transformar_contenido(pagina, ~transformacion)

    # MuPDF borra la imagen por cajas en sus coordenadas de píxel. Sobre la
    # página rotada, una única caja se ensancha al proyectarse en la imagen.
    imagenes = [fitz.Rect(info['bbox']) for info in pagina.get_image_info()]
    bandas = [(rect, color) for cuadro, _, color in zonas
              if any(cuadro.rect.intersects(imagen) for imagen in imagenes)
              for rect in _bandas_del_cuadro(cuadro)]
    aplicar_tachados(pagina, bandas, pintar=False, modo='solo_imagenes')

    tachar_encima(pagina, [banda for cuadro, _, _ in zonas for banda in _bandas_del_cuadro(cuadro)])

    _comprobar_glifos(esperados, _glifos_visibles(pagina))
    pagina.wrap_contents()
    contenido = ('\nq\n' + '\n'.join(mascaras) + '\nQ\n').encode('ascii')
    fitz.TOOLS._insert_contents(pagina, contenido, overlay=True)
