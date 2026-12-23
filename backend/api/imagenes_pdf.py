"""Imágenes XObject de páginas y de formularios anidados."""

from collections import defaultdict, deque
from dataclasses import dataclass
from math import ceil, hypot, sqrt

import fitz

from api import limites, progreso

M = fitz.mupdf


@dataclass
class RecorteTrazado:
    trazado: M.FzPath
    matriz: fitz.Matrix
    caja: fitz.Rect
    par_impar: bool
    rectangulo: bool
    trazo: M.FzStrokeState | None = None


@dataclass
class RecorteTexto:
    texto: M.FzText
    matriz: fitz.Matrix
    caja: fitz.Rect
    trazo: M.FzStrokeState | None
    rectangulo: bool = False


@dataclass
class AparicionImagen:
    recortes: tuple[RecorteTrazado | RecorteTexto, ...]
    opacidad: float
    # Bajo una máscara de la página: su puesto entre las imágenes dibujadas, y sus píxeles.
    enmascarada: tuple[int, int, int] | None = None


@dataclass
class ImagenTenue:
    imagen: M.FzImage
    matriz: fitz.Matrix
    aparicion: AparicionImagen


# En la pila de recortes, una máscara de luminosidad o de alfa de la página.
_MASCARA = object()


class _Vertices(M.FzPathWalker2):
    def __init__(self):
        super().__init__()
        for operacion in ('moveto', 'lineto', 'curveto', 'closepath'):
            getattr(self, f'use_virtual_{operacion}')()
        self.puntos = []
        self.tramos = 0
        self.curvas = False

    def moveto(self, ctx, x, y):
        self.tramos += 1
        self.puntos.append(fitz.Point(x, y))

    def lineto(self, ctx, x, y):
        self.puntos.append(fitz.Point(x, y))

    def curveto(self, ctx, *puntos):
        self.curvas = True

    def closepath(self, ctx):
        pass

    def forma_rectangulo(self, matriz):
        if self.curvas or self.tramos != 1:
            return False
        puntos = self.puntos
        if len(puntos) == 5 and puntos[0] == puntos[-1]:
            puntos = puntos[:-1]
        if len(puntos) != 4:
            return False
        esquinas = [tuple(p * matriz) for p in puntos]
        return len(set(esquinas)) == 4 and all(
            (abs(x0 - x1) < .001) != (abs(y0 - y1) < .001)
            for (x0, y0), (x1, y1) in zip(esquinas, esquinas[1:] + esquinas[:1]))


def clave_aparicion(matriz, ancho, alto):
    return (*[round(valor, 4) for valor in matriz], ancho, alto)


class _RecortesImagenes(M.FzDevice2):
    def __init__(self):
        super().__init__()
        for operacion in ('clip_path', 'clip_stroke_path', 'clip_text', 'clip_stroke_text', 'clip_image_mask',
                          'fill_image', 'pop_clip', 'begin_mask', 'end_mask', 'begin_group', 'end_group'):
            getattr(self, f'use_virtual_{operacion}')()
        self.pila = []
        self.mascaras = 0
        self.dibujadas = 0
        self.opacidades = [1.0]
        self.apariciones = defaultdict(deque)
        self.tenues: list[ImagenTenue] = []

    def clip_path(self, ctx, path, even_odd, ctm, scissor):
        trazado = M.FzPath(M.ll_fz_keep_path(path))
        matriz = fitz.Matrix(M.FzMatrix(ctm))
        caja = fitz.Rect(M.ll_fz_bound_path(path, None, ctm))
        vertices = _Vertices()
        M.fz_walk_path(trazado, vertices, vertices.m_internal)
        self.pila.append(RecorteTrazado(trazado, matriz, caja, bool(even_odd), vertices.forma_rectangulo(matriz)))

    def clip_stroke_path(self, ctx, path, stroke, ctm, scissor):
        trazado = M.FzPath(M.ll_fz_keep_path(path))
        trazo = M.FzStrokeState(M.ll_fz_keep_stroke_state(stroke))
        matriz = fitz.Matrix(M.FzMatrix(ctm))
        caja = fitz.Rect(M.ll_fz_bound_path(path, stroke, ctm))
        self.pila.append(RecorteTrazado(trazado, matriz, caja, False, False, trazo))

    def _recortar_texto(self, text, ctm, stroke=None):
        texto = M.FzText(M.ll_fz_keep_text(text))
        trazo = M.FzStrokeState(M.ll_fz_keep_stroke_state(stroke)) if stroke else None
        matriz = fitz.Matrix(M.FzMatrix(ctm))
        caja = fitz.Rect(M.ll_fz_bound_text(text, stroke, ctm))
        self.pila.append(RecorteTexto(texto, matriz, caja, trazo))

    def clip_text(self, ctx, text, ctm, scissor):
        self._recortar_texto(text, ctm)

    def clip_stroke_text(self, ctx, text, stroke, ctm, scissor):
        self._recortar_texto(text, ctm, stroke)

    def clip_image_mask(self, ctx, *args):
        self.pila.append(None)

    def pop_clip(self, ctx):
        if self.pila:
            self.pila.pop()

    def begin_mask(self, ctx, *args):
        self.mascaras += 1

    def end_mask(self, ctx, *args):
        self.mascaras -= 1
        self.pila.append(_MASCARA)

    def begin_group(self, ctx, caja, espacio, aislado, knockout, mezcla, alpha):
        self.opacidades.append(self.opacidades[-1] * alpha)

    def end_group(self, ctx):
        self.opacidades.pop()

    def fill_image(self, ctx, imagen, ctm, alpha, color):
        if not self.mascaras:
            matriz = fitz.Matrix(M.FzMatrix(ctm))
            recortes = tuple(recorte for recorte in self.pila if isinstance(recorte, (RecorteTrazado, RecorteTexto)))
            en_mascara = any(recorte is _MASCARA for recorte in self.pila)
            enmascarada = (self.dibujadas, imagen.w, imagen.h) if en_mascara else None
            self.dibujadas += 1
            aparicion = AparicionImagen(recortes, self.opacidades[-1] * alpha, enmascarada)
            # El dispositivo de texto de MuPDF omite las imágenes con alfa inferior a 0,5.
            if alpha < .5:
                if aparicion.opacidad > 0:
                    self.tenues.append(ImagenTenue(M.FzImage(M.ll_fz_keep_image(imagen)), matriz, aparicion))
            else:
                self.apariciones[clave_aparicion(matriz, imagen.w, imagen.h)].append(aparicion)


def recortes_de_imagenes(pagina: fitz.Page) -> tuple[dict, list[ImagenTenue]]:
    """Recoge los recortes y la opacidad activos en cada aparición de una imagen."""
    trazado = _RecortesImagenes()
    matriz = M.FzMatrix(*pagina.derotation_matrix)
    M.fz_run_page_contents(pagina.this, trazado, matriz, M.FzCookie())
    M.fz_close_device(trazado)
    return trazado.apariciones, trazado.tenues


class _AislarImagen(M.FzDevice2):
    """Deja pasar una sola imagen, con los recortes, grupos y máscaras que la rodean.

    Dentro de la definición de una máscara pasa todo: es lo que le da forma.
    """

    def __init__(self, destino: M.FzDevice, elegida: int):
        super().__init__()
        self.destino, self.elegida = destino, elegida
        self.mascaras = self.dibujadas = 0
        for operacion in _SIEMPRE + _SOLO_EN_MASCARA + ('begin_mask', 'end_mask', 'fill_image'):
            getattr(self, f'use_virtual_{operacion}')()

    def begin_mask(self, ctx, *args):
        self.mascaras += 1
        M.ll_fz_begin_mask(self.destino.m_internal, *args)

    def end_mask(self, ctx, funcion=None):
        self.mascaras -= 1
        if funcion is None:
            M.ll_fz_end_mask(self.destino.m_internal)
        else:
            M.ll_fz_end_mask_tr(self.destino.m_internal, funcion)

    def fill_image(self, ctx, *args):
        if not self.mascaras:
            self.dibujadas += 1
            if self.dibujadas - 1 != self.elegida:
                return
        M.ll_fz_fill_image(self.destino.m_internal, *args)


_SIEMPRE = ('clip_path', 'clip_stroke_path', 'clip_text', 'clip_stroke_text', 'clip_image_mask', 'pop_clip',
            'begin_group', 'end_group')
_SOLO_EN_MASCARA = ('fill_path', 'stroke_path', 'fill_text', 'stroke_text', 'fill_shade', 'fill_image_mask')


def _reenviar(operacion: str, solo_en_mascara: bool):
    original = getattr(M, f'll_fz_{operacion}')

    def metodo(self, ctx, *args):
        if self.mascaras or not solo_en_mascara:
            original(self.destino.m_internal, *args)
    return metodo


for _operacion in _SIEMPRE + _SOLO_EN_MASCARA:
    setattr(_AislarImagen, _operacion, _reenviar(_operacion, _operacion in _SOLO_EN_MASCARA))


def rasterizar_enmascarada(pagina: fitz.Page, enmascarada: tuple[int, int, int], matriz: tuple, caja: fitz.Rect) -> bytes:
    """La imagen tal y como se ve bajo la máscara de la página, sobre fondo transparente."""
    elegida, *pixeles = enmascarada
    escala, ancho, alto = _lienzo_de(*pixeles, matriz, caja)
    pix = M.fz_new_pixmap_with_bbox(M.fz_device_rgb(), M.FzIrect(0, 0, ancho, alto), M.FzSeparations(), 1)
    M.fz_clear_pixmap(pix)
    dibujo = M.fz_new_draw_device(M.FzMatrix(), pix)
    filtro = _AislarImagen(dibujo, elegida)
    transformacion = pagina.derotation_matrix * fitz.Matrix(escala, 0, 0, escala, -caja.x0 * escala, -caja.y0 * escala)
    M.fz_run_page_contents(pagina.this, filtro, M.FzMatrix(*transformacion), M.FzCookie())
    M.fz_close_device(filtro)
    M.fz_close_device(dibujo)
    return fitz.Pixmap(pix).tobytes('png')


def _lienzo_de(ancho_imagen: int, alto_imagen: int, matriz: tuple, caja: fitz.Rect) -> tuple[float, int, int]:
    limites.comprobar_lienzo(ancho_imagen, alto_imagen)
    a, b, c, d, _, _ = matriz
    ancho_columna, alto_columna = hypot(a, b), hypot(c, d)
    if not ancho_columna or not alto_columna:
        raise ValueError('Imagen con una transformación degenerada')
    escala = min(max(ancho_imagen / ancho_columna, alto_imagen / alto_columna),
                 sqrt(limites.MEGAPIXELES_MAXIMOS * 1_000_000 / caja.get_area()))
    ancho = max(1, ceil(caja.width * escala - .00001))
    alto = max(1, ceil(caja.height * escala - .00001))
    limites.comprobar_lienzo(ancho, alto)
    return escala, ancho, alto


def rasterizar_colocacion(documento: fitz.Document, xref: int, matriz: tuple, caja: fitz.Rect,
                          recortes: tuple[RecorteTrazado | RecorteTexto, ...] = (), opacidad: float = 1,
                          imagen: M.FzImage | None = None) -> bytes:
    """Rasteriza los píxeles de la imagen aislada con la geometría visible en la página."""
    if imagen is None:
        pdf = fitz._as_pdf_document(documento)
        imagen = M.pdf_load_image(pdf, M.pdf_new_indirect(pdf, xref, 0))
    a, b, c, d, x, y = matriz
    escala, ancho, alto = _lienzo_de(imagen.w(), imagen.h(), matriz, caja)
    pix = M.fz_new_pixmap_with_bbox(M.fz_device_rgb(), M.FzIrect(0, 0, ancho, alto), M.FzSeparations(), 1)
    M.fz_clear_pixmap(pix)
    dibujo = M.fz_new_draw_device(M.FzMatrix(escala, 0, 0, escala, 0, 0), pix)
    transformacion = M.FzMatrix(a, b, c, d, x - caja.x0, y - caja.y0)
    infinito = M.FzRect(M.fz_infinite_rect)
    for recorte in recortes:
        a, b, c, d, x, y = recorte.matriz
        local = M.FzMatrix(a, b, c, d, x - caja.x0, y - caja.y0)
        if isinstance(recorte, RecorteTexto):
            if recorte.trazo is None:
                M.fz_clip_text(dibujo, recorte.texto, local, infinito)
            else:
                M.fz_clip_stroke_text(dibujo, recorte.texto, recorte.trazo, local, infinito)
        elif recorte.trazo is None:
            M.fz_clip_path(dibujo, recorte.trazado, recorte.par_impar, local, infinito)
        else:
            M.fz_clip_stroke_path(dibujo, recorte.trazado, recorte.trazo, local, infinito)
    mascara = imagen.mask()
    if mascara.m_internal:
        M.fz_clip_image_mask(dibujo, mascara, transformacion, infinito)
    M.fz_fill_image(dibujo, imagen, transformacion, opacidad, M.FzColorParams(M.fz_default_color_params))
    if mascara.m_internal:
        M.fz_pop_clip(dibujo)
    for _ in recortes:
        M.fz_pop_clip(dibujo)
    M.fz_close_device(dibujo)
    return fitz.Pixmap(pix).tobytes('png')


def hay_imagenes_ilegibles(documento: fitz.Document) -> bool:
    """Si trae alguna imagen que MuPDF no sabe leer.

    Guardar con `clean=True` quita esas imágenes de la página sin avisar, aunque
    otro lector sí pueda enseñarlas: con ellas se guarda sin esa limpieza.
    """
    pdf = fitz._as_pdf_document(documento)
    for xref in range(1, documento.xref_length()):
        progreso.comprobar_cancelacion()
        if documento.xref_get_key(xref, 'Subtype')[1] != '/Image':
            continue
        try:
            M.pdf_load_image(pdf, M.pdf_new_indirect(pdf, xref, 0))
        except (RuntimeError, M.FzErrorBase) as error:
            if limites.es_falta_de_memoria(error):
                raise
            return True
    return False


def recorrer_imagenes(documento, lado_minimo: int, etapa: str):
    """Enumera las imágenes directas de cada recurso antes de recorrer sus formularios."""
    pdf = fitz._as_pdf_document(documento)
    vistas: set[int] = set()
    formularios: set[int] = set()
    paginas = documento.page_count
    for numero in progreso.contando(range(paginas), paginas, etapa):
        pagina = M.pdf_load_object(pdf, documento.page_xref(numero))
        pendientes = [(0, M.pdf_dict_gets_inheritable(pagina, 'Resources'))]
        while pendientes:
            formulario, recursos = pendientes.pop()
            if formulario:
                if formulario in formularios:
                    continue
                formularios.add(formulario)
            objetos = M.pdf_dict_gets(recursos, 'XObject')
            hijos = []
            for i in range(M.pdf_dict_len(objetos)):
                objeto = M.pdf_dict_get_val(objetos, i)
                xref = M.pdf_to_num(objeto)
                if not xref:
                    continue
                subtipo = M.pdf_dict_get_name(objeto, M.PDF_ENUM_NAME_Subtype)
                if subtipo == 'Form':
                    hijos.append((xref, M.pdf_dict_gets(objeto, 'Resources')))
                elif subtipo == 'Image' and xref not in vistas:
                    vistas.add(xref)
                    ancho = M.pdf_dict_get_int(objeto, M.PDF_ENUM_NAME_Width)
                    alto = M.pdf_dict_get_int(objeto, M.PDF_ENUM_NAME_Height)
                    if min(ancho, alto) >= lado_minimo and ancho > 0 and alto > 0:
                        yield xref, ancho, alto, recursos
            pendientes.extend(reversed(hijos))
