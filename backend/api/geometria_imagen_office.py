"""Conserva el encuadre de los dibujos de Word en imágenes que Markdown puede mostrar."""

import re
from dataclasses import dataclass
from io import BytesIO
from math import ceil, cos, floor, isfinite, radians, sin, sqrt

from lxml import etree
from PIL import Image, ImageOps

from api.imagenes_markdown import formato_ilustracion
from api.limites import MEGAPIXELES_MAXIMOS

_A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
_PIC = '{http://schemas.openxmlformats.org/drawingml/2006/picture}'
_WP = '{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}'
_W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
_V = '{urn:schemas-microsoft-com:vml}'
_O = '{urn:schemas-microsoft-com:office:office}'
_R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
_MC = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'
_MEDIDA_VML = re.compile(r'([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+))(pt|px|in|cm|mm|pc)?')
_UNIDADES_VML = {'pt': 1, 'px': .75, 'in': 72, 'cm': 72 / 2.54, 'mm': 72 / 25.4, 'pc': 12}


@dataclass(frozen=True)
class GeometriaImagenOffice:
    margenes: tuple[float, float, float, float]
    giro: float
    invertir_x: bool
    invertir_y: bool
    proporcion: float


def _numero(valor):
    try:
        numero = float(valor)
        return numero if isfinite(numero) else 0
    except (TypeError, ValueError):
        return 0


def _fraccion(valor):
    texto = (valor or '').strip()
    return _numero(texto[:-1]) / 100 if texto.endswith('%') else _numero(texto) / 100000


def _geometria(foto):
    recorte = foto.find(f'{_PIC}blipFill/{_A}srcRect')
    transformacion = foto.find(f'{_PIC}spPr/{_A}xfrm')
    margenes = tuple(_fraccion(recorte.get(c)) if recorte is not None else 0 for c in ('l', 't', 'r', 'b'))
    giro = _numero(transformacion.get('rot')) % 21600000 / 60000 if transformacion is not None else 0
    invertir_x = transformacion is not None and transformacion.get('flipH') in ('1', 'true')
    invertir_y = transformacion is not None and transformacion.get('flipV') in ('1', 'true')
    if not (giro or invertir_x or invertir_y or any(margenes)):
        return None
    medidas = transformacion.find(_A + 'ext') if transformacion is not None else None
    ancho = _numero(medidas.get('cx')) if medidas is not None else 0
    alto = _numero(medidas.get('cy')) if medidas is not None else 0
    return GeometriaImagenOffice(margenes, giro, invertir_x, invertir_y, ancho / alto if ancho > 0 and alto > 0 else 0)


def _fraccion_vml(valor):
    texto = (valor or '').strip().lower()
    if texto.endswith('f'):
        return _numero(texto[:-1]) / 65536
    if texto.endswith('%'):
        return _numero(texto[:-1]) / 100
    return _numero(texto)


def _medida_vml(dato):
    medida = _MEDIDA_VML.fullmatch(dato)
    return _numero(medida[1]) * _UNIDADES_VML[medida[2] or 'px'] if medida else 0


def _geometria_vml(imagen, forma):
    estilos = {}
    for par in forma.get('style', '').lower().split(';'):
        clave, separador, valor = par.partition(':')
        if separador:
            estilos[clave.strip()] = valor.strip()
    margenes = tuple(_fraccion_vml(imagen.get(c)) for c in ('cropleft', 'croptop', 'cropright', 'cropbottom'))
    rotacion = estilos.get('rotation', '')
    giro = (_numero(rotacion[:-2]) / 65536 if rotacion.endswith('fd') else _numero(rotacion.removesuffix('deg'))) % 360
    flip = estilos.get('flip', '')
    invertir_x, invertir_y = 'x' in flip, 'y' in flip
    if not (giro or invertir_x or invertir_y or any(margenes)):
        return None
    ancho, alto = (_medida_vml(estilos.get(clave, '')) for clave in ('width', 'height'))
    return GeometriaImagenOffice(margenes, giro, invertir_x, invertir_y, ancho / alto if ancho > 0 and alto > 0 else 0)


def _rutas_imagenes_word(entrada):
    nombres = set(entrada.namelist())
    if 'word/_rels/document.xml.rels' not in nombres:
        return {}
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    raiz = etree.fromstring(entrada.read('word/_rels/document.xml.rels'), parser)
    rutas = {}
    for nodo in raiz:
        identificador, destino = nodo.get('Id'), nodo.get('Target', '')
        if not identificador or nodo.get('TargetMode') == 'External' or not nodo.get('Type', '').lower().endswith('/image'):
            continue
        ruta = destino[1:] if destino.startswith('/') else 'word/' + destino
        if ruta in nombres:
            rutas[identificador] = ruta
    return rutas


def _preferir_drawingml(origen, entrada, rutas):
    soportadas = {}

    def disponible(blip):
        relacion = blip.get(_R + 'embed')
        if relacion not in soportadas:
            ruta = rutas.get(relacion)
            if ruta:
                with entrada.open(ruta) as fuente:
                    cabecera = fuente.read(12)
                soportadas[relacion] = bool(formato_ilustracion(cabecera) or ruta.lower().endswith('.svg'))
            else:
                soportadas[relacion] = False
        return soportadas[relacion]

    modificado = False
    for alternativa in reversed(list(origen.iter(_MC + 'AlternateContent'))):
        for opcion in alternativa.findall(_MC + 'Choice'):
            fotos = list(opcion.iter(_PIC + 'pic'))
            blips = [foto.find(f'{_PIC}blipFill/{_A}blip') for foto in fotos]
            if blips and all(blip is not None and disponible(blip) for blip in blips):
                for nodo in list(opcion):
                    alternativa.addprevious(nodo)
                alternativa.getparent().remove(alternativa)
                modificado = True
                break
    return modificado


def _dibujo_vml_temporal(id_doc, marca, relacion):
    # Usamos el lector de DrawingML de Mammoth también para las imágenes VML, ya que el
    # lector de VML pierde el texto alternativo y mueve la imagen fuera de su párrafo.
    dibujo = etree.Element(_W + 'drawing')
    linea = etree.SubElement(dibujo, _WP + 'inline')
    medidas = {'cx': '12700', 'cy': '12700'}
    etree.SubElement(linea, _WP + 'extent', medidas)
    etree.SubElement(linea, _WP + 'docPr', id=str(id_doc), name='Imagen', descr=marca)
    grafico = etree.SubElement(linea, _A + 'graphic')
    datos = etree.SubElement(grafico, _A + 'graphicData', uri=_PIC[1:-1])
    foto = etree.SubElement(datos, _PIC + 'pic')
    propiedades = etree.SubElement(foto, _PIC + 'nvPicPr')
    etree.SubElement(propiedades, _PIC + 'cNvPr', id='0', name='Imagen')
    etree.SubElement(propiedades, _PIC + 'cNvPicPr')
    relleno = etree.SubElement(foto, _PIC + 'blipFill')
    etree.SubElement(relleno, _A + 'blip', {_R + 'embed': relacion})
    etree.SubElement(etree.SubElement(relleno, _A + 'stretch'), _A + 'fillRect')
    forma = etree.SubElement(foto, _PIC + 'spPr')
    transformar = etree.SubElement(forma, _A + 'xfrm')
    etree.SubElement(transformar, _A + 'off', x='0', y='0')
    etree.SubElement(transformar, _A + 'ext', medidas)
    etree.SubElement(etree.SubElement(forma, _A + 'prstGeom', prst='rect'), _A + 'avLst')
    return dibujo


def marcar_imagenes_word(origen, entrada, marcas):
    hay_compatibilidad = next(origen.iter(_MC + 'AlternateContent'), None) is not None
    hay_vml = next(origen.iter(_V + 'imagedata'), None) is not None
    rutas = _rutas_imagenes_word(entrada) if hay_compatibilidad or hay_vml else {}
    modificado = _preferir_drawingml(origen, entrada, rutas) if hay_compatibilidad else False
    # Mammoth entrega el texto alternativo al convertir cada imagen, pero omite su geometría.
    propiedades = list(origen.iter(_WP + 'docPr'))
    vml = list(origen.iter(_V + 'imagedata'))
    reservados = {n.get(c, '') for n in propiedades for c in ('descr', 'title')} | {n.get(_O + 'title', '') for n in vml}
    prefijo = '_mdImagen_'
    while any(n.startswith(prefijo) for n in reservados):
        prefijo += '_'
    ultimo_id = max((_numero(n.get('id')) for n in propiedades), default=0)
    for nodo in propiedades:
        dibujo = nodo.getparent()
        foto = dibujo.find(f'{_A}graphic/{_A}graphicData/{_PIC}pic')
        geometria = _geometria(foto) if foto is not None else None
        if geometria:
            marca = prefijo + str(len(marcas) + 1)
            descripcion = nodo.get('descr', '')
            marcas[marca] = (descripcion if descripcion.strip() else nodo.get('title', ''), geometria)
            nodo.set('descr', marca)
    for imagen in vml:
        forma = imagen.getparent()
        descripcion = forma.get('alt', '').strip() or imagen.get(_O + 'title', '')
        pict = next(imagen.iterancestors(_W + 'pict'), None)
        if pict is None:
            continue
        relacion = imagen.get(_R + 'id') or imagen.get(_O + 'relid')
        if relacion in rutas:
            marca = prefijo + str(len(marcas) + 1)
            marcas[marca] = (descripcion, _geometria_vml(imagen, forma))
            ultimo_id += 1
            pict.addprevious(_dibujo_vml_temporal(int(ultimo_id), marca, relacion))
        elif descripcion:
            texto = etree.Element(_W + 't')
            texto.text = descripcion
            pict.addprevious(texto)
        forma.remove(imagen)
        modificado = True
    return modificado or bool(marcas)


def _redondear(valor):
    return floor(valor + .5)


def transformar_ilustracion_office(datos, geometria):
    limite = MEGAPIXELES_MAXIMOS * 1_000_000
    try:
        with Image.open(BytesIO(datos)) as original:
            if original.width * original.height > limite:
                return None
            imagen = ImageOps.exif_transpose(original).convert('RGBA')
    except (OSError, ValueError, Image.DecompressionBombError):
        return None
    with imagen:
        izquierda, arriba, derecha, abajo = geometria.margenes
        bordes = (izquierda * imagen.width, arriba * imagen.height,
                  (1 - derecha) * imagen.width, (1 - abajo) * imagen.height)
        if not all(isfinite(borde) and abs(borde) <= 2**53 - 1 for borde in bordes):
            return None
        x, y, fin_x, fin_y = map(_redondear, bordes)
        ancho, alto = fin_x - x, fin_y - y
        if ancho <= 0 or alto <= 0:
            return None
        proporcion = geometria.proporcion or ancho / alto
        w = max(1, _redondear(min(ancho, alto * proporcion)))
        h = max(1, _redondear(min(alto, ancho / proporcion)))
        radianes = radians(geometria.giro)
        seno, coseno = sin(radianes), cos(radianes)
        caja_ancho, caja_alto = w * abs(coseno) + h * abs(seno), w * abs(seno) + h * abs(coseno)
        escala = min(1, sqrt(limite / (ceil(caja_ancho) * ceil(caja_alto))), limite / max(caja_ancho, caja_alto))
        salida_ancho, salida_alto = max(1, ceil(caja_ancho * escala - 1e-8)), max(1, ceil(caja_alto * escala - 1e-8))
        if salida_ancho * salida_alto > limite:
            return None
        # El borde del recorte queda transparente durante el giro, incluso si hay imagen fuera de él.
        izq, sup = max(x, 0), max(y, 0)
        der, inf = min(fin_x, imagen.width), min(fin_y, imagen.height)
        tamano = salida_ancho, salida_alto
        if izq >= der or sup >= inf:
            salida = Image.new('RGBA', tamano)
        else:
            sx = ancho / (w * escala) * (-1 if geometria.invertir_x else 1)
            sy = alto / (h * escala) * (-1 if geometria.invertir_y else 1)
            a, b, d, e = coseno * sx, seno * sx, -seno * sy, coseno * sy
            ox, oy = salida_ancho / 2, salida_alto / 2
            c, f = x - izq + ancho / 2 - a * ox - b * oy, y - sup + alto / 2 - d * ox - e * oy
            with imagen.crop((izq, sup, der, inf)) as visible:
                salida = visible.transform(tamano, Image.Transform.AFFINE, (a, b, c, d, e, f), Image.Resampling.BICUBIC)
        with salida, BytesIO() as destino:
            salida.save(destino, format='PNG')
            return destino.getvalue()
