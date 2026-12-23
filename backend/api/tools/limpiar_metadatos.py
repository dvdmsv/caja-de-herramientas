"""Herramienta: ver qué cuentan de ti tus archivos, corregirlo o borrarlo.

Un PDF lleva dentro quién lo escribió y con qué programa; una foto de móvil lleva
el modelo de la cámara, la fecha exacta y, muy a menudo, **las coordenadas del
sitio donde se hizo**. Se reparte sin querer cada vez que se manda un archivo.

Va en dos fases, y ese es todo el punto de la herramienta:

1. ``/limpiar-metadatos/inspeccionar`` mira los archivos y cuenta lo que llevan
   dentro **sin tocarlos**. Cada dato viene con una clave, para poder señalarlo,
   y con su valor entero, para poder cambiarlo.
2. ``/limpiar-metadatos`` recibe qué claves hay que borrar de cada archivo
   (``seleccion``) y cuáles hay que reescribir (``cambios``). Se puede tirar el
   GPS de una foto y conservar la fecha de la toma, o corregir el autor de un PDF
   que salió con el nombre de otro.

Borrar y cambiar el mismo dato a la vez es un error: no hay forma de adivinar
cuál de las dos cosas quería quien lo pidió.

De un PDF se enseñan **siempre** sus ocho campos, con valor o sin él: son un
juego fijo y corto, y así se puede rellenar el que falte. De una foto sólo lo que
lleva: inventarle un "número de serie" a una cámara no significa nada.

En los JPEG los metadatos se arrancan **sin recomprimir la imagen**: si se borra
todo el EXIF se omite su segmento, y si se borra sólo una parte se reconstruye el
segmento con lo que se conserva. Los datos de la imagen se copian tal cual, así
que limpiar nunca cuesta calidad.
"""
import os
import shutil
import struct
import tempfile
from datetime import datetime
from io import BytesIO
from mmap import ACCESS_READ, mmap

import fitz  # PyMuPDF
import pikepdf
from PIL import Image, PngImagePlugin
from PIL.ExifTags import GPSTAGS, TAGS
from flask import Blueprint, jsonify

from api.tachados_pdf import dar_recursos_a_las_formas
from api.tipografia import para_fuente_base
from api import current_session, imaging, limites, metadatos_contenedores, params, progreso
from api.abrir_pdf import abrir
from api.formatos import extension_de, extensiones_de_entrada, salidas_disponibles
from api.imagenes_pdf import hay_imagenes_ilegibles
from api.metadatos_tiff import (
    CAMPOS_EDITABLES, CAMPOS_EXIF, CAMPOS_IFD_FOTO, IFD_FOTO, IFD_GPS, IFD_INTEROPERABILIDAD,
    CambioTiffError, Tiff, TiffError,
)
from errors import ApiError
from storage import storage, nombre_seguro

bp = Blueprint('limpiar_metadatos', __name__, url_prefix='/api/tools')

# Campos de un PDF, con el nombre que se le enseña al usuario. La clave es la
# misma que usa PyMuPDF, así que sirve tal cual para borrarlos.
CAMPOS_PDF = [
    ('title', 'Título'),
    ('author', 'Autor'),
    ('subject', 'Asunto'),
    ('keywords', 'Palabras clave'),
    ('creator', 'Creado con'),
    ('producer', 'Generado por'),
    ('creationDate', 'Fecha de creación'),
    ('modDate', 'Fecha de modificación'),
]

# Claves que no son etiquetas EXIF sueltas.
CLAVE_GPS = 'gps'
CLAVE_OTROS = 'exif:otros'
CLAVE_XMP = 'xmp'
CLAVE_IPTC = 'iptc'
CLAVE_COMENTARIO = 'comentario'
CLAVE_DATOS_BMP = 'bmp:datos'
CLAVE_TEXTOS_PNG = 'textos-png'
CLAVE_OTROS_JPEG = 'jpeg:otros'
# Sin ella, una foto vertical se ve tumbada, y no dice nada de nadie: se conserva
# siempre y no se cuenta como un dato.
ORIENTACION = 0x0112

# Cómo se reconoce cada bloque de metadatos dentro de un JPEG. No basta el
# marcador: en APP1 caben tanto el EXIF como el XMP, y se borran por separado.
FIRMAS_JPEG = [
    (0xE1, b'Exif\x00\x00', 'exif'),
    (0xE1, b'http://ns.adobe.com/xap/', CLAVE_XMP),
    (0xE1, b'http://ns.adobe.com/xmp/extension/\0', CLAVE_XMP),
    (0xED, metadatos_contenedores.PHOTOSHOP, CLAVE_IPTC),
    (0xFE, b'', CLAVE_COMENTARIO),
]

MAXIMO_VALOR = 120

# Longitud máxima de un valor escrito a mano. Ni el título de un PDF ni el autor
# de una foto necesitan más, y sin tope cualquiera podría meter un megabyte de
# texto en una cabecera.
MAXIMO_EDITADO = 500

CLAVES_PDF = {clave for clave, _ in CAMPOS_PDF}

# Formatos en los que se acepta una fecha escrita a mano: los mismos en los que
# se enseña. Guardarla es pasarla a la sintaxis de fechas del PDF.
FORMATOS_FECHA = ('%d/%m/%Y %H:%M', '%d/%m/%Y')


def _extensiones_admitidas() -> set:
    return {'.pdf'} | extensiones_de_entrada()


@bp.post('/limpiar-metadatos/inspeccionar')
def inspeccionar():
    """Lo que llevan dentro los archivos. No escribe nada."""
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona al menos un archivo.')

    informe = []
    for record, ruta in _entradas(session_id, file_ids):
        if record.ext == '.pdf':
            campos, ubicacion = _mirar_pdf(ruta, record.name)
        else:
            campos, ubicacion = _mirar_imagen(ruta, record.name)
        informe.append({'id': record.id, 'archivo': record.name,
                        'campos': campos, 'ubicacion': ubicacion})

    return jsonify({'metadatos': informe})


@bp.post('/limpiar-metadatos')
def limpiar_metadatos():
    session_id = current_session()
    datos = params.cuerpo()
    file_ids = params.ids(datos, minimo=1, mensaje='Selecciona al menos un archivo.')
    a_fondo = params.booleano(datos, 'a_fondo', False)
    entradas = _entradas(session_id, file_ids)
    seleccion = _leer_seleccion(datos, file_ids)
    cambios = _leer_cambios(datos, entradas, seleccion)

    with storage.lote_salidas(session_id) as reservar:
        salidas = []
        for record, origen in progreso.contando(entradas, len(entradas), 'Reescribiendo los archivos'):
            marcadas = seleccion.get(record.id, set())
            nuevos = cambios.get(record.id, {})
            base = os.path.splitext(nombre_seguro(record.name))[0]
            sufijo = 'sin-metadatos' if marcadas is None or marcadas or a_fondo else 'metadatos'

            if record.ext == '.pdf':
                destino, salida = reservar(f'{base}-{sufijo}.pdf')
                _limpiar_pdf(origen, destino, record.name, marcadas, nuevos, a_fondo)
            else:
                formato, extension = _formato_de_salida(record.ext)
                if marcadas is not None and not marcadas and not nuevos and Image.EXTENSION.get(record.ext) != formato:
                    extension = record.ext  # Una copia literal conserva su formato y su extensión.
                destino, salida = reservar(f'{base}-{sufijo}{extension}')
                _limpiar_imagen(origen, destino, record.name, marcadas, nuevos, formato)
            salidas.append(salida)

        resultados = [storage.commit_output(session_id, salida).to_json() for salida in salidas]
    return jsonify({'files': resultados}), 201


def _entradas(session_id: str, file_ids: list[str]) -> list:
    """Resuelve y valida todos los archivos antes de tocar ninguno."""
    admitidas = _extensiones_admitidas()
    entradas = []
    for file_id in file_ids:
        record = storage.record_of(session_id, file_id)
        if record.ext not in admitidas:
            raise ApiError(f'"{record.name}" no es un PDF ni una imagen.', 400)
        entradas.append((record, storage.path_of(session_id, file_id)))
    return entradas


def _leer_seleccion(datos: dict, file_ids: list[str]) -> dict:
    """Qué claves hay que borrar de cada archivo.

    Sin `seleccion` se borra todo, que es lo que espera quien llame a la API a
    mano sin haber pasado por la inspección.
    """
    crudo = datos.get('seleccion')
    if crudo is None:
        return {file_id: None for file_id in file_ids}  # None = todo
    if not isinstance(crudo, dict):
        raise ApiError('La selección de metadatos no es válida.', 400)

    seleccion = {}
    for file_id in file_ids:
        claves = crudo.get(file_id, [])
        if not isinstance(claves, list) or not all(isinstance(c, str) for c in claves):
            raise ApiError('La selección de metadatos no es válida.', 400)
        seleccion[file_id] = set(claves)
    return seleccion


def _leer_cambios(datos: dict, entradas: list, seleccion: dict) -> dict:
    """Qué valor nuevo lleva cada clave, por archivo.

    Se valida contra el tipo del archivo: en un PDF sólo caben sus ocho campos, y
    en una foto sólo las etiquetas EXIF que la herramienta enseña.
    """
    crudo = datos.get('cambios')
    if crudo is None:
        return {}
    if not isinstance(crudo, dict):
        raise ApiError('Los cambios de metadatos no son válidos.', 400)

    cambios = {}
    for record, _ in entradas:
        campos = crudo.get(record.id) or {}
        if not isinstance(campos, dict):
            raise ApiError('Los cambios de metadatos no son válidos.', 400)

        marcadas = seleccion.get(record.id)
        limpio = {}
        for clave, valor in campos.items():
            if not isinstance(valor, str):
                raise ApiError('Los cambios de metadatos no son válidos.', 400)
            if len(valor) > MAXIMO_EDITADO:
                raise ApiError(f'El valor que has escrito en "{record.name}" es demasiado largo '
                               f'(máximo {MAXIMO_EDITADO} caracteres).', 400)
            editable = (clave in CAMPOS_EDITABLES if record.ext in ('.tif', '.tiff')
                        else _clave_editable(clave, record.ext == '.pdf'))
            if not editable:
                raise ApiError(f'"{clave}" no es un dato que se pueda cambiar.', 400)
            # Con `marcadas is None` se ha pedido borrarlo todo y volver a
            # escribir lo que venga: eso no es una contradicción. Marcar **este**
            # dato para borrarlo y a la vez darle un valor, sí.
            if marcadas is not None and clave in marcadas:
                raise ApiError(f'No se puede borrar y cambiar el mismo dato de "{record.name}".',
                               400)
            limpio[clave] = valor.strip()
        if limpio:
            cambios[record.id] = limpio
    return cambios


def _clave_editable(clave: str, es_pdf: bool) -> bool:
    if es_pdf:
        return clave in CLAVES_PDF
    etiqueta = clave[5:] if clave.startswith('exif:') else ''
    return etiqueta.isdigit() and int(etiqueta) in CAMPOS_EXIF


# --- PDF -------------------------------------------------------------------

def _mirar_pdf(ruta: str, nombre: str) -> tuple[list, bool]:
    with _abrir_pdf(ruta, nombre) as documento:
        campos = _campos_pdf(documento.metadata or {})
        if documento.xref_xml_metadata() != 0:
            campos.append(_bloque(CLAVE_XMP, 'Metadatos XMP',
                                  'un bloque incrustado en el documento'))
    return campos, False


def _preparar_cabecera(documento) -> None:
    """Hace que se guarden los cambios del trailer, donde está `Info`.

    Con la xref en un flujo —así escribe WeasyPrint—, MuPDF 1.25.5 pierde en
    silencio lo que se cambie en el trailer si es lo primero que se toca: «borrar
    todo» dejaba el título dentro. Reescribir antes otro objeto, tal cual, basta.
    """
    raiz = documento.pdf_catalog()
    documento.update_object(raiz, documento.xref_object(raiz))


def _limpiar_pdf(origen: str, destino: str, nombre: str, marcadas, cambios: dict,
                 a_fondo: bool) -> None:
    with _abrir_pdf(origen, nombre) as documento:
        todo = marcadas is None
        if not todo and not marcadas and not cambios and not a_fondo:
            shutil.copyfile(origen, destino)  # no hay nada que hacer
            return

        try:
            _preparar_cabecera(documento)
            if a_fondo:
                reescribir = not hay_imagenes_ilegibles(documento)
                for pagina in documento:
                    dar_recursos_a_las_formas(pagina)
                    _preparar_textos_de_tachado(pagina)
                # Mantener enlaces y limpiar el contenido de los adjuntos en la
                # segunda pasada, también cuando el fichero figura en /AF. Lo
                # escrito en un formulario es contenido: `scrub` lo vaciaría.
                documento.scrub(remove_links=False, attached_files=False, javascript=False,
                                 xml_metadata=False, reset_fields=False, reset_responses=False,
                                 hidden_text=False, clean_pages=reescribir)
                if not reescribir:
                    # Sin `clean_pages`, `scrub` se salta los tachados y las miniaturas.
                    for pagina in documento:
                        if any(pagina.annots(types=(fitz.PDF_ANNOT_REDACT,))):
                            pagina.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE)
                        documento.xref_set_key(pagina.xref, 'Thumb', 'null')

            if todo:
                documento.set_metadata({})
                documento.del_xml_metadata()
            else:
                campos = {clave: '' for clave, _ in CAMPOS_PDF if clave in marcadas}
                if campos:
                    documento.set_metadata(campos)
                if CLAVE_XMP in marcadas:
                    documento.del_xml_metadata()

            if cambios:
                documento.set_metadata({clave: _valor_pdf(clave, valor)
                                        for clave, valor in cambios.items()})

            if a_fondo:
                with tempfile.TemporaryDirectory(dir=os.path.dirname(destino)) as temporal:
                    previo = os.path.join(temporal, 'previo.pdf')
                    documento.save(previo, deflate=True, garbage=4, clean=reescribir)
                    with pikepdf.Pdf.open(previo) as pdf:
                        _limpiar_objetos_pdf(pdf)
                        pdf.save(destino, fix_metadata_version=False)
            else:
                # Sin `clean`: reescribiría el contenido de las páginas, que aquí no se
                # toca, y falla con un árbol de páginas mal contado.
                documento.save(destino, deflate=True, garbage=4)
        except ApiError:
            raise
        except Exception as err:
            raise ApiError(f'No se ha podido guardar "{nombre}": {err}', 422) from err


def _preparar_textos_de_tachado(pagina) -> None:
    """El texto que sustituye a un tachado pendiente, con los códigos de su fuente.

    PyMuPDF lo escribe al aplicarlo y cambiaba el euro y las comillas por «?».
    """
    documento = pagina.parent
    for anotacion in pagina.annots(types=(fitz.PDF_ANNOT_REDACT,)):
        tipo, texto = documento.xref_get_key(anotacion.xref, 'OverlayText')
        if tipo == 'string' and (listo := para_fuente_base(texto)) != texto:
            documento.xref_set_key(anotacion.xref, 'OverlayText',
                                   f'<FEFF{listo.encode("utf-16-be").hex()}>')


def _limpiar_objetos_pdf(pdf: pikepdf.Pdf) -> None:
    """Revisa también los objetos directos como /AA, /Next y fichas de adjuntos."""
    formas_vistas = set()
    for pagina in pdf.pages:
        recursos = pagina.obj.get('/Resources', {})
        contenido = _filtrar_texto_oculto(pagina, recursos)
        if contenido is not None:
            pagina.obj.Contents = pdf.make_stream(contenido)
        _limpiar_texto_en_formas(recursos, formas_vistas)
        anotaciones = pagina.obj.get('/Annots')
        if not isinstance(anotaciones, pikepdf.Array):
            continue
        conservadas = pikepdf.Array()
        for anotacion in anotaciones:
            if not isinstance(anotacion, pikepdf.Dictionary):
                continue
            if '/IRT' in anotacion or anotacion.get('/Subtype') == pikepdf.Name.Popup:
                continue
            if '/Popup' in anotacion:
                del anotacion['/Popup']
            conservadas.append(anotacion)
        pagina.obj.Annots = conservadas

    vistos = set()
    pendientes = [pdf.trailer]
    while pendientes:
        objeto = pendientes.pop()
        if not isinstance(objeto, (pikepdf.Array, pikepdf.Dictionary, pikepdf.Stream)):
            continue
        if objeto.is_indirect:
            if objeto.objgen in vistos:
                continue
            vistos.add(objeto.objgen)
        if isinstance(objeto, pikepdf.Array):
            pendientes.extend(objeto)
            continue

        if objeto.get('/S') == pikepdf.Name.JavaScript:
            del objeto['/S']
            if '/JS' in objeto:
                del objeto['/JS']
        for clave in ('/Metadata', '/AF', '/EmbeddedFiles'):
            if clave in objeto:
                del objeto[clave]
        if isinstance(objeto, pikepdf.Stream) and objeto.get('/Type') == pikepdf.Name.Metadata:
            objeto.write(b'deleted')
        archivos = objeto.get('/EF')
        if isinstance(archivos, pikepdf.Dictionary):
            for _, flujo in archivos.items():
                if isinstance(flujo, pikepdf.Stream):
                    flujo.write(b' ')
                    if '/Params' in flujo:
                        del flujo['/Params']
        pendientes.extend(valor for _, valor in objeto.items())


def _limpiar_texto_en_formas(recursos, vistos: set) -> None:
    pendientes = [recursos]
    while pendientes:
        recursos = pendientes.pop()
        for _, forma in recursos.get('/XObject', {}).items():
            if not isinstance(forma, pikepdf.Stream) or forma.get('/Subtype') != pikepdf.Name.Form:
                continue
            if forma.objgen in vistos:
                continue
            vistos.add(forma.objgen)
            propios = forma.get('/Resources', recursos)
            contenido = _filtrar_texto_oculto(forma, propios)
            if contenido is not None:
                forma.write(contenido)
            pendientes.append(propios)


def _filtrar_texto_oculto(contenido, recursos) -> bytes | None:
    """Conserva operadores de posicionamiento y el texto usado como máscara."""
    estados = recursos.get('/ExtGState', {})
    modo, relleno, trazo = 0, 1, 1
    pila = []
    salida = []
    cambiado = False
    for instruccion in pikepdf.parse_content_stream(contenido):
        operador = str(instruccion.operator)
        argumentos = instruccion.operands
        if operador == 'q':
            pila.append((modo, relleno, trazo))
        elif operador == 'Q' and pila:
            modo, relleno, trazo = pila.pop()
        elif operador == 'Tr' and argumentos:
            modo = argumentos[0]
        elif operador == 'gs' and argumentos:
            estado = estados.get(str(argumentos[0]), {})
            relleno = estado.get('/ca', relleno)
            trazo = estado.get('/CA', trazo)
        elif operador in ('Tj', 'TJ', "'", '"'):
            oculto = (modo == 3 or modo == 0 and relleno == 0 or modo == 1 and trazo == 0
                      or modo == 2 and relleno == trazo == 0)
            if oculto:
                cambiado = True
                if operador == '"' and len(argumentos) >= 2:
                    salida.append(([argumentos[0]], pikepdf.Operator('Tw')))
                    salida.append(([argumentos[1]], pikepdf.Operator('Tc')))
                if operador in ("'", '"'):
                    salida.append(([], pikepdf.Operator('T*')))
                continue
        salida.append(instruccion)
    return pikepdf.unparse_content_stream(salida) if cambiado else None


def _abrir_pdf(ruta: str, nombre: str):
    try:
        documento = abrir(ruta)
    except Exception as err:
        raise ApiError(f'No se ha podido abrir "{nombre}": {err}', 422) from err
    if documento.needs_pass:
        documento.close()
        raise ApiError(f'"{nombre}" está protegido con contraseña. Quítasela primero.', 422)
    return documento


def _campos_pdf(metadatos: dict) -> list[dict]:
    """Los ocho campos, con valor o sin él: los vacíos se pueden rellenar."""
    campos = []
    for clave, etiqueta in CAMPOS_PDF:
        valor = _fecha_legible((metadatos.get(clave) or '').strip())
        campos.append({'clave': clave, 'etiqueta': etiqueta,
                       'valor': _recortar(valor), 'texto': valor, 'editable': True})
    return campos


def _valor_pdf(clave: str, valor: str) -> str:
    """Lo que se escribe en el PDF; las fechas vuelven a su sintaxis."""
    if clave not in ('creationDate', 'modDate') or not valor:
        return valor
    for formato in FORMATOS_FECHA:
        try:
            return datetime.strptime(valor, formato).strftime('D:%Y%m%d%H%M%S')
        except ValueError:
            continue
    raise ApiError(f'"{valor}" no es una fecha. Escríbela como 31/12/2026 o 31/12/2026 09:30.',
                   400)


def _fecha_legible(valor: str) -> str:
    """"D:20260901083704Z'" -> "01/09/2026 08:37". Lo demás se deja como está."""
    if not valor.startswith('D:') or len(valor) < 10:
        return valor
    crudo = valor[2:]
    try:
        fecha = f'{crudo[6:8]}/{crudo[4:6]}/{crudo[0:4]}'
        return f'{fecha} {crudo[8:10]}:{crudo[10:12]}' if len(crudo) >= 12 else fecha
    except (IndexError, ValueError):
        return valor


# --- imágenes --------------------------------------------------------------

def _mirar_imagen(ruta: str, nombre: str) -> tuple[list, bool]:
    extension = os.path.splitext(nombre)[1].lower()
    if extension in ('.tif', '.tiff'):
        try:
            with open(ruta, 'rb') as archivo, mmap(archivo.fileno(), 0, access=ACCESS_READ) as fuente:
                return Tiff(len(fuente), lambda pos, n: fuente[pos:pos + n]).inspeccionar()
        except TiffError as error:
            raise ApiError(f'No se ha podido abrir "{nombre}": {error}', 422) from error
    if extension in ('.gif', '.ico'):
        with open(ruta, 'rb') as archivo:
            datos = archivo.read()
        if extension == '.gif':
            claves = {clave for _, _, clave in metadatos_contenedores.bloques_gif(datos)}
            campos = [_bloque(clave, etiqueta, 'un bloque incrustado en el archivo')
                      for clave, etiqueta in ((CLAVE_COMENTARIO, 'Comentario'), (CLAVE_XMP, 'Metadatos XMP'))
                      if clave in claves]
            return campos, False
        variantes = metadatos_contenedores.entradas_ico(datos)
        unicos = {}
        ubicacion = False
        for offset, tamano in dict.fromkeys((o, t) for _, o, t in variantes):
            if not datos.startswith(metadatos_contenedores.PNG, offset, offset + tamano):
                continue
            with imaging.abrir(BytesIO(datos[offset:offset + tamano]), nombre, normalizar_color=False) as variante:
                campos, gps = _mirar_campos_imagen(variante)
                ubicacion |= gps
                for campo in campos + _textos_png(datos[offset:offset + tamano]):
                    unicos.setdefault(campo['clave'], campo)
        return list(unicos.values()), ubicacion

    with imaging.abrir(ruta, nombre, normalizar_color=False) as imagen:
        campos, ubicacion = _mirar_campos_imagen(imagen)
        if imagen.format in ('JPEG', 'MPO'):
            with open(ruta, 'rb') as archivo:
                bloques = metadatos_contenedores.otros_bloques_jpeg(archivo.read())
            if bloques:
                nombres = ', '.join(dict.fromkeys(nombre for _, _, nombre in bloques))
                campos.append(_bloque(CLAVE_OTROS_JPEG, 'Otros bloques del JPG', _recortar(nombres)))
        if imagen.format == 'BMP' and _datos_adicionales_bmp(ruta):
            campos.append(_bloque(CLAVE_DATOS_BMP, 'Datos adicionales del BMP',
                                  'un bloque incrustado en el archivo'))
    if extension == '.png':
        with open(ruta, 'rb') as archivo:
            campos += _textos_png(archivo.read())
    return campos, ubicacion


def _textos_png(datos: bytes) -> list[dict]:
    nombres = metadatos_contenedores.textos_png(datos)
    return [_bloque(CLAVE_TEXTOS_PNG, 'Textos del PNG', _recortar(', '.join(nombres)))] if nombres else []


def _mirar_campos_imagen(imagen: Image.Image) -> tuple[list, bool]:
    campos, ubicacion = _campos_exif(imagen)
    for clave, etiqueta in ((CLAVE_XMP, 'Metadatos XMP'),
                            (CLAVE_IPTC, 'Datos IPTC (pies de foto, autoría)'),
                            (CLAVE_COMENTARIO, 'Comentario')):
        if _leer_bloque(imagen, clave):
            campos.append(_bloque(clave, etiqueta, 'un bloque incrustado en el archivo'))
    return campos, ubicacion


def _datos_adicionales_bmp(ruta: str) -> bool:
    """Detecta reservas, un perfil V5 o datos después de las filas de la imagen."""
    with open(ruta, 'rb') as archivo:
        cabecera = archivo.read(138)
    if len(cabecera) < 26 or cabecera[:2] != b'BM':
        return False
    reservado, offset, dib = struct.unpack_from('<III', cabecera, 6)
    if reservado or dib >= 124 and len(cabecera) >= 138 and struct.unpack_from('<I', cabecera, 130)[0]:
        return True
    if dib == 12:
        ancho, alto, _, bits = struct.unpack_from('<HHHH', cabecera, 18)
        bytes_pixeles = (ancho * bits + 31) // 32 * 4 * alto
    elif dib >= 40 and len(cabecera) >= 54:
        ancho, alto, _, bits, compresion, bytes_pixeles = struct.unpack_from('<iiHHII', cabecera, 18)
        if compresion in (0, 3, 6):
            bytes_pixeles = (ancho * bits + 31) // 32 * 4 * abs(alto)
    else:
        return False
    return bytes_pixeles > 0 and os.path.getsize(ruta) > offset + bytes_pixeles


def _bloque(clave: str, etiqueta: str, valor: str) -> dict:
    """Un metadato que sólo se puede conservar o tirar entero, nunca escribir."""
    return {'clave': clave, 'etiqueta': etiqueta, 'valor': valor,
            'texto': '', 'editable': False}


NOMBRES_BLOQUES_IMAGEN = {
    CLAVE_XMP: ('xmp', 'XML:com.adobe.xmp', 'Raw profile type xmp'),
    CLAVE_IPTC: ('iptc', 'photoshop', 'Raw profile type iptc'),
    CLAVE_COMENTARIO: ('comment', 'Comment', 'Description'),
}


def _leer_bloque(imagen: Image.Image, clave: str):
    if clave == CLAVE_IPTC and imagen.format in ('JPEG', 'MPO'):
        return any(tipo == 'APP13' and datos.startswith(metadatos_contenedores.PHOTOSHOP)
                   and any(id_recurso == 0x0404 for id_recurso, _ in metadatos_contenedores.recursos_photoshop(datos))
                   for tipo, datos in imagen.applist)
    if clave == CLAVE_XMP and imagen.format in ('JPEG', 'MPO'):
        return any(tipo == 'APP1' and any(datos.startswith(firma) for _, firma, familia in FIRMAS_JPEG
                                         if familia == CLAVE_XMP)
                   for tipo, datos in imagen.applist)
    return next((imagen.info[nombre] for nombre in NOMBRES_BLOQUES_IMAGEN[clave]
                 if imagen.info.get(nombre)), None)


def _campos_exif(imagen: Image.Image) -> tuple[list[dict], bool]:
    try:
        exif = imagen.getexif()
    except Exception:
        return [], False
    if not exif:
        return [], False

    campos = []
    foto = _subifd_exif(exif, IFD_FOTO)
    for etiqueta, valor in {**exif, **foto}.items():
        if etiqueta in CAMPOS_EXIF and valor not in (None, ''):
            texto = _texto_exif(valor)
            campos.append({'clave': f'exif:{etiqueta}', 'etiqueta': CAMPOS_EXIF[etiqueta],
                           'valor': _recortar(texto), 'texto': texto, 'editable': True})

    gps = _subifd_exif(exif, IFD_GPS)
    if gps:
        campos.append(_bloque(CLAVE_GPS, 'Ubicación', _coordenadas(gps)))

    # Lo que no se enseña de una en una también se puede decidir: si no
    # apareciera aquí, se borraría sin que el usuario lo hubiera visto.
    otras = [e for e in (*exif, *foto) if e not in CAMPOS_EXIF and e not in (IFD_FOTO, IFD_GPS, ORIENTACION)]
    if otras:
        campos.append(_bloque(CLAVE_OTROS, 'Otros datos de la cámara',
                              f'{len(otras)} campos técnicos (exposición, resolución…)'))

    return campos, bool(gps)


def _subifd_exif(exif: Image.Exif, etiqueta: int) -> dict:
    try:
        return exif.get_ifd(etiqueta)
    except Exception:
        return {}


def _texto_exif(valor) -> str:
    """Lo que dice una etiqueta EXIF, con los acentos en su sitio.

    El EXIF declara sus campos de texto como ASCII, así que Pillow los lee como
    latin-1 y "José" llega como "JosÃ©". Casi todo el mundo —exiftool incluido—
    escribe ahí UTF-8, que es también lo que escribe esta herramienta, así que se
    intenta interpretarlo como tal y se deja como estaba si no cuela.
    """
    texto = str(valor).strip()
    try:
        return texto.encode('latin-1').decode('utf-8')
    except (UnicodeEncodeError, UnicodeDecodeError):
        return texto


def _valor_exif(texto: str):
    """Lo que se escribe en una etiqueta EXIF.

    Pillow cambia por "?" lo que no sea ASCII, así que un nombre con acentos
    quedaría destrozado. En bytes sí lo escribe tal cual, y en UTF-8 es como lo
    espera cualquier lector moderno.
    """
    return texto if texto.isascii() else texto.encode('utf-8')


def _coordenadas(gps: dict) -> str:
    """Las coordenadas en grados, para que se vea que no es un dato abstracto."""
    partes = {GPSTAGS.get(clave, clave): valor for clave, valor in gps.items()}
    try:
        latitud = _grados(partes['GPSLatitude'], partes.get('GPSLatitudeRef', 'N'))
        longitud = _grados(partes['GPSLongitude'], partes.get('GPSLongitudeRef', 'E'))
        return f'{latitud:.5f}, {longitud:.5f}'
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return 'sí, con coordenadas dentro'


def _grados(valor, referencia: str) -> float:
    grados, minutos, segundos = (float(parte) for parte in valor)
    resultado = grados + minutos / 60 + segundos / 3600
    return -resultado if referencia in ('S', 'W') else resultado


def _limpiar_imagen(origen: str, destino: str, nombre: str, marcadas, cambios: dict,
                    formato: str) -> None:
    todo = marcadas is None
    if not todo and not marcadas and not cambios:
        shutil.copyfile(origen, destino)  # no hay nada que hacer
        return
    if formato == 'TIFF':
        _limpiar_tiff(origen, destino, nombre, marcadas, cambios)
        return

    # Si se toca cualquier cosa del EXIF, el bloque original sobra entero: lo que
    # se conserva se vuelve a escribir ya filtrado y con los valores nuevos.
    exif_tocado = todo or bool(cambios) or any(
        clave == CLAVE_GPS or clave.startswith('exif:') for clave in marcadas)

    if formato == 'WEBP':
        with imaging.abrir(origen, nombre, orientar=False, normalizar_color=False) as imagen, open(origen, 'rb') as archivo:
            exif = _exif_resultante(imagen, marcadas, cambios) if exif_tocado else None
            salida = metadatos_contenedores.reescribir_webp(
                archivo.read(), exif_tocado, exif, todo or CLAVE_XMP in marcadas,
                imagen.width, imagen.height, imagen.has_transparency_data)
        with open(destino, 'wb') as archivo:
            archivo.write(salida)
        return

    if formato in ('GIF', 'ICO') or os.path.splitext(nombre)[1].lower() == '.png':
        with open(origen, 'rb') as archivo:
            datos = archivo.read()
        if formato == 'GIF':
            if cambios:
                raise ApiError('Los datos de GIF no son editables.', 400)
            _limpiar_gif(datos, destino, marcadas)
            return

        def editar_png(imagen):
            return _limpiar_png(imagen, nombre, marcadas, cambios, exif_tocado)

        if formato == 'ICO':
            if cambios and not any(datos.startswith(metadatos_contenedores.PNG, offset, offset + tamano)
                                   for _, offset, tamano in metadatos_contenedores.entradas_ico(datos)):
                raise ApiError('El icono no contiene variantes PNG con EXIF editable.', 422)
            salida = metadatos_contenedores.reescribir_ico(datos, editar_png)
        else:
            salida = editar_png(datos)
        with open(destino, 'wb') as archivo:
            archivo.write(salida)
        return

    with imaging.abrir(origen, nombre, orientar=formato != 'AVIF', normalizar_color=False) as imagen:
        if imagen.format in ('JPEG', 'MPO'):  # MPO: un JPG con más imágenes detrás
            exif = None
            if exif_tocado:
                # El raster del JPEG se queda intacto, con la orientación de la fuente.
                with Image.open(origen) as original:
                    exif = _exif_resultante(original, marcadas, cambios)
            _reescribir_jpeg(origen, destino, marcadas, exif, exif_tocado)
            return

        exif = _exif_resultante(imagen, marcadas, cambios)
        orientacion = imagen.getexif().get(0x0112, 1) if formato == 'AVIF' else 1
        metadatos = _opciones_metadatos_imagen(imagen, formato, marcadas, exif)
        if formato == 'AVIF':
            if getattr(imagen, 'is_animated', False):
                duraciones = []
                for fotograma in range(imagen.n_frames):
                    imagen.seek(fotograma)
                    imagen.load()
                    duraciones.append(imagen.info['duration'])
                imagen.seek(0)
                metadatos.update(save_all=True, duration=duraciones)
            giro = _GIROS_EXIF.get(orientacion)
            if giro is not None:
                visual = Image.Exif()
                if exif:
                    visual.load(exif)
                    visual.pop(0x0112, None)
                metadatos['exif'] = visual.tobytes() if visual else b''
                imagen = _FotogramasOrientados(imagen, giro)
        imaging.guardar(imagen, destino, formato, 95, metadatos=metadatos)


def _limpiar_tiff(origen: str, destino: str, nombre: str, marcadas, cambios: dict) -> None:
    try:
        with open(origen, 'rb') as archivo, mmap(archivo.fileno(), 0, access=ACCESS_READ) as fuente:
            tiff = Tiff(len(fuente), lambda pos, n: fuente[pos:pos + n])
            parches = tiff.editar(marcadas, cambios)
            with memoryview(fuente) as contenido, open(destino, 'wb') as salida:
                cursor = 0
                ceros = bytes(64 * 1024)
                for inicio, fin, datos in parches:
                    salida.write(contenido[cursor:inicio])
                    if datos is None:
                        for posicion in range(inicio, fin, len(ceros)):
                            salida.write(ceros[:min(fin - posicion, len(ceros))])
                    else:
                        salida.write(datos)
                    cursor = fin
                salida.write(contenido[cursor:])
    except CambioTiffError as error:
        raise ApiError(str(error), 400) from error
    except TiffError as error:
        raise ApiError(f'No se han podido editar los metadatos de "{nombre}": {error}', 422) from error


_GIROS_EXIF = {
    2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180, 4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE, 6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE, 8: Image.Transpose.ROTATE_90,
}


class _FotogramasOrientados(Image.Image):
    """Entrega cada fotograma en su orientación visible sin acumular el raster de todos."""

    def __init__(self, origen: Image.Image, giro: Image.Transpose):
        super().__init__()
        self.origen = origen
        self.giro = giro
        self.n_frames = origen.n_frames
        self.is_animated = origen.is_animated
        self._mode = origen.mode
        self._size = (origen.height, origen.width) if giro in (
            Image.Transpose.TRANSPOSE, Image.Transpose.ROTATE_270,
            Image.Transpose.TRANSVERSE, Image.Transpose.ROTATE_90,
        ) else origen.size

    def seek(self, fotograma: int) -> None:
        if self.origen.tell() != fotograma:
            self.origen.seek(fotograma)
            self._im = None

    def tell(self) -> int:
        return self.origen.tell()

    def load(self):
        if self._im is None:
            with self.origen.transpose(self.giro) as orientado:
                self.im = orientado.im
        return super().load()


def _limpiar_gif(datos: bytes, destino: str, marcadas) -> None:
    fuente = memoryview(datos)
    posicion = 0
    with open(destino, 'wb') as archivo:
        for inicio, fin, clave in metadatos_contenedores.bloques_gif(datos):
            if marcadas is None or clave in marcadas:
                archivo.write(fuente[posicion:inicio])
                posicion = fin
        archivo.write(fuente[posicion:])


def _limpiar_png(datos: bytes, nombre: str, marcadas, cambios: dict, exif_tocado: bool) -> bytes:
    try:
        with Image.open(BytesIO(datos)) as imagen:
            if imagen.format != 'PNG':
                raise ValueError('El contenido no es PNG.')
            limites.comprobar_lienzo(imagen.width, imagen.height, f'«{nombre}»')
            exif = _exif_resultante(imagen, marcadas, cambios) if exif_tocado else None
    except ApiError:
        raise
    except Image.DecompressionBombError as err:
        raise ApiError(f'El PNG de «{nombre}» supera el límite de píxeles.', 413) from err
    except (OSError, ValueError, SyntaxError) as err:
        raise ApiError(f'No se ha podido leer el PNG de «{nombre}».', 422) from err
    borrar = {CLAVE_XMP, CLAVE_IPTC, CLAVE_COMENTARIO, CLAVE_TEXTOS_PNG} if marcadas is None else marcadas
    return metadatos_contenedores.reescribir_png(datos, borrar, exif, exif_tocado)


def _opciones_metadatos_imagen(imagen: Image.Image, formato: str, marcadas, exif: bytes | None) -> dict:
    # Algunos escritores de Pillow requieren estos valores como argumentos de save().
    metadatos = {'exif': exif or b''}
    bloques = {}
    for clave, nombres in NOMBRES_BLOQUES_IMAGEN.items():
        if marcadas is not None and clave not in marcadas:
            bloques[clave] = _leer_bloque(imagen, clave)
        for nombre in nombres:
            imagen.info.pop(nombre, None)
    imagen.info.pop('exif', None)
    imagen.info.pop('Raw profile type exif', None)

    if formato == 'PNG':
        info = PngImagePlugin.PngInfo()
        if xmp := bloques.get(CLAVE_XMP):
            info.add_itxt('XML:com.adobe.xmp', xmp)
        if comentario := bloques.get(CLAVE_COMENTARIO):
            info.add_text('Description', comentario)
        if perfil := bloques.get(CLAVE_IPTC):
            if isinstance(perfil, bytes):
                perfil = f'\niptc\n{len(perfil):8d}\n{perfil.hex()}\n'
            if isinstance(perfil, str):
                info.add_text('Raw profile type iptc', perfil, zip=True)
        metadatos['pnginfo'] = info
    elif formato == 'AVIF':
        xmp = bloques.get(CLAVE_XMP, b'') or b''
        metadatos['xmp'] = xmp.encode('utf-8') if isinstance(xmp, str) else xmp
        if perfil := imagen.info.get('icc_profile'):
            metadatos['icc_profile'] = perfil
    return metadatos


def _exif_resultante(imagen: Image.Image, marcadas, cambios: dict) -> bytes | None:
    """El EXIF que hay que escribir, ya serializado. `None` si no queda nada.

    Se reconstruye con Pillow en vez de tocar los bytes originales: sabe
    serializar el bloque entero, y así conservar la fecha mientras se tira el
    GPS —o corregir el autor— no obliga a recomprimir la imagen.
    """
    try:
        original = imagen.getexif()
    except Exception:
        original = Image.Exif()

    exif = Image.Exif()
    foto: dict = {}
    if original.get(ORIENTACION) in _GIROS_EXIF:
        exif[ORIENTACION] = original[ORIENTACION]
    if marcadas is not None:
        def conservar(etiqueta: int) -> bool:
            clave = f'exif:{etiqueta}' if etiqueta in CAMPOS_EXIF else CLAVE_OTROS
            return clave not in marcadas

        for etiqueta, valor in original.items():
            if etiqueta not in (IFD_FOTO, IFD_GPS, ORIENTACION) and conservar(etiqueta):
                exif[etiqueta] = valor
        foto = {etiqueta: valor for etiqueta, valor in _subifd_exif(original, IFD_FOTO).items() if conservar(etiqueta)}
        if IFD_INTEROPERABILIDAD in foto:
            interop = _subifd_exif(original, IFD_INTEROPERABILIDAD)
            if interop:
                foto[IFD_INTEROPERABILIDAD] = interop
            else:
                del foto[IFD_INTEROPERABILIDAD]
        if CLAVE_GPS not in marcadas and (gps := _subifd_exif(original, IFD_GPS)):
            exif[IFD_GPS] = gps

    for clave, valor in cambios.items():
        etiqueta = int(clave[5:])
        if valor:
            texto = _valor_exif(valor)
            if etiqueta in foto or etiqueta in CAMPOS_IFD_FOTO and etiqueta not in exif:
                foto[etiqueta] = texto
                if etiqueta in exif:
                    exif[etiqueta] = texto
            else:
                exif[etiqueta] = texto
        else:
            exif.pop(etiqueta, None)  # dejar un campo en blanco es quitarlo
            foto.pop(etiqueta, None)

    if foto:
        exif[IFD_FOTO] = foto
    return exif.tobytes() if exif else None


def _reescribir_jpeg(origen: str, destino: str, marcadas, exif: bytes | None,
                     exif_tocado: bool) -> None:
    """Copia el JPEG con las cabeceras que toquen, sin tocar la imagen."""
    with open(origen, 'rb') as fichero:
        datos = fichero.read()

    if not datos.startswith(b'\xff\xd8'):
        shutil.copyfile(origen, destino)  # no es lo que decía ser: mejor no tocarlo
        return

    if marcadas is None or CLAVE_OTROS_JPEG in marcadas:
        datos = metadatos_contenedores.sin_otros_bloques_jpeg(datos)
    salida = bytearray(datos[:2])
    if exif is not None:
        # El EXIF que se conserva va en su sitio de siempre: el primer APP1.
        salida += b'\xff\xe1' + (len(exif) + 2).to_bytes(2, 'big') + exif

    i = 2
    while i < len(datos) - 1 and datos[i] == 0xFF:
        marcador = datos[i + 1]
        if marcador == 0xDA:  # empiezan los datos comprimidos: el resto va tal cual
            salida += datos[i:]
            break
        longitud = int.from_bytes(datos[i + 2:i + 4], 'big')
        if longitud < 2:
            salida += datos[i:]
            break
        contenido = datos[i + 4:i + 2 + longitud]
        if marcador == 0xED and marcadas is not None and CLAVE_IPTC in marcadas \
                and contenido.startswith(metadatos_contenedores.PHOTOSHOP):
            restante = metadatos_contenedores.quitar_iptc_jpeg(contenido)
            if restante:
                salida += b'\xff\xed' + struct.pack('>H', len(restante) + 2) + restante
        elif not _sobra_segmento(marcador, contenido, marcadas, exif_tocado):
            salida += datos[i:i + 2 + longitud]
        i += 2 + longitud
    else:
        salida += datos[i:]

    with open(destino, 'wb') as fichero:
        fichero.write(bytes(salida))


def _sobra_segmento(marcador: int, contenido: bytes, marcadas, exif_tocado: bool) -> bool:
    """Si este segmento del JPEG lleva algo que el usuario ha marcado.

    Lo que no encaje con ninguna firma se queda: APP0 es el JFIF y APP2 suele
    llevar el perfil de color, y quitarlos estropearía la imagen.
    """
    for esperado, firma, familia in FIRMAS_JPEG:
        if marcador == esperado and contenido.startswith(firma):
            if familia == 'exif':
                # El EXIF que se conserve se vuelve a escribir aparte, filtrado y
                # con los valores nuevos, así que en cuanto se toque algo de él
                # sobra el original.
                return exif_tocado
            if marcadas is None:
                return True
            return familia in marcadas
    return False


def _formato_de_salida(extension: str) -> tuple[str, str]:
    """El mismo formato que traía, si esta instalación sabe escribirlo."""
    if extension in ('.tif', '.tiff'):
        return 'TIFF', '.tiff'
    escribibles = {f['id'] for f in salidas_disponibles()} - {'PDF'}
    formato = Image.EXTENSION.get(extension.lower())
    if formato in ('GIF', 'ICO'):
        return formato, extension
    if formato in escribibles:
        return formato, extension_de(formato) or extension.lower()
    return 'PNG', '.png'


def _recortar(valor: str) -> str:
    return valor if len(valor) <= MAXIMO_VALOR else valor[:MAXIMO_VALOR - 1] + '…'
