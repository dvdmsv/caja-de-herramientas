"""Ver, corregir y borrar lo que un archivo cuenta de quien lo hizo.

Lo que se comprueba aquí es lo que se rompería sin darse cuenta: que editar una
foto **no la recomprima** —los bytes de la imagen tienen que salir idénticos— y
que borrar y cambiar convivan sin pisarse.
"""
import io
from pathlib import Path
import struct

import fitz
import pikepdf
import pytest
from PIL import Image, ImageCms, PngImagePlugin, TiffImagePlugin

from tests.conftest import SESION


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


def subir(contenido: bytes, nombre: str) -> str:
    from storage import storage

    from tests.conftest import subida
    return storage.save_upload(SESION, subida(contenido, nombre)).id


def pdf_con_metadatos(**metadatos) -> bytes:
    documento = fitz.open()
    documento.new_page().insert_text((72, 100), 'Hola', fontsize=12)
    if metadatos:
        documento.set_metadata(metadatos)
    datos = documento.tobytes(deflate=True)
    documento.close()
    return datos


def foto_con_exif(autor='Quien fuera', modelo='Camarita 1') -> bytes:
    imagen = Image.new('RGB', (64, 48))
    imagen.putdata([((x * 4) % 256, (y * 5) % 256, (x + y) % 256)
                    for y in range(48) for x in range(64)])
    exif = Image.Exif()
    exif[0x013B] = autor
    exif[0x0110] = modelo
    memoria = io.BytesIO()
    imagen.save(memoria, format='JPEG', quality=92, exif=exif)
    return memoria.getvalue()


def pixeles_jpeg(datos: bytes) -> bytes:
    """Los bytes comprimidos de la imagen: del comienzo del barrido al final."""
    return datos[datos.index(b'\xff\xda'):]


def inspeccionar(cliente, file_id):
    respuesta = cliente.post('/api/tools/limpiar-metadatos/inspeccionar',
                             headers={'X-Session-Id': SESION}, json={'file_ids': [file_id]})
    assert respuesta.status_code == 200, respuesta.get_json()
    return {campo['clave']: campo for campo in respuesta.get_json()['metadatos'][0]['campos']}


def aplicar(cliente, file_id, **cuerpo):
    return cliente.post('/api/tools/limpiar-metadatos', headers={'X-Session-Id': SESION},
                        json={'file_ids': [file_id], **cuerpo})


def contenido_de(respuesta) -> bytes:
    from storage import storage
    assert respuesta.status_code == 201, respuesta.get_json()
    ruta = storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])
    with open(ruta, 'rb') as fichero:
        return fichero.read()


# --- PDF -------------------------------------------------------------------

def test_bmp_inspecciona_y_quita_datos_tras_los_pixeles(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/metadatos-referencia.bmp'
    original = muestra.read_bytes()
    id_archivo = subir(original, 'referencia.bmp')
    assert inspeccionar(cliente, id_archivo)['bmp:datos']['editable'] is False
    copia = contenido_de(aplicar(cliente, id_archivo, seleccion={id_archivo: []}))
    assert copia == original
    limpia = contenido_de(aplicar(cliente, id_archivo, seleccion={id_archivo: ['bmp:datos']}))
    assert b'Datos privados de prueba BMP' not in limpia
    with Image.open(io.BytesIO(original)) as antes, Image.open(io.BytesIO(limpia)) as despues:
        assert despues.format == 'BMP'
        assert despues.size == antes.size
        assert despues.tobytes() == antes.tobytes()


@pytest.mark.parametrize('ruta', ['tablas-precision-referencia.pdf', 'firmas/objstm.pdf',
                                  'revisiones-firma/revision-xref-flujo.pdf'])
def test_quita_y_corrige_los_datos_con_la_xref_en_un_flujo(cliente, ruta):
    """Así son los PDF que salen de «HTML a PDF» y de «Markdown a PDF»."""
    original = (Path(__file__).resolve().parents[2] / 'docs/paridad' / ruta).read_bytes()

    def metadatos(**opciones):
        archivo = subir(original, 'flujo.pdf')
        if 'cambios' in opciones:
            opciones['cambios'] = {archivo: opciones['cambios']}
        if 'seleccion' in opciones:
            opciones['seleccion'] = {archivo: opciones['seleccion']}
        with fitz.open(stream=contenido_de(aplicar(cliente, archivo, **opciones)), filetype='pdf') as pdf:
            return pdf.metadata

    with fitz.open(stream=original, filetype='pdf') as pdf:
        productor = pdf.metadata['producer']
    assert productor
    for opciones in ({}, {'a_fondo': True}, {'seleccion': ['producer', 'title']}):
        datos = metadatos(**opciones)
        assert not datos['producer'] and not datos['title'], opciones
    assert metadatos(cambios={'title': 'Título nuevo'})['title'] == 'Título nuevo'
    datos = metadatos(seleccion=[], cambios={'title': 'Título nuevo'})
    assert datos['title'] == 'Título nuevo' and datos['producer'] == productor


def test_limpieza_profunda_de_formulario_con_adjuntos_respuestas_y_acciones(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/metadatos-referencia.pdf'
    salida = contenido_de(aplicar(cliente, subir(muestra.read_bytes(), 'referencia.pdf'), a_fondo=True))
    with fitz.open(stream=salida, filetype='pdf') as documento:
        assert documento[0].get_text().splitlines() == ['Contenido visible', 'Valor privado del formulario']
        assert [enlace['page'] for enlace in documento[0].get_links()] == [1]
        assert documento.get_toc() == [[1, 'Destino', 2]]
        assert not documento.metadata.get('author')
        with pikepdf.Pdf.open(io.BytesIO(salida)) as pdf:
            assert pdf.Root.AcroForm.Fields[0].V == 'Valor privado del formulario'
            assert not pdf.attachments
            assert '/AF' not in pdf.Root
            assert '/Metadata' not in pdf.Root
            assert '/Metadata' not in pdf.pages[0].Resources
            assert '/JS' not in pdf.Root.OpenAction
            assert '/JS' not in pdf.Root.AA.WC
            notas = [a.Contents for a in pdf.pages[0].Annots if a.Subtype == pikepdf.Name.Text]
            assert notas == ['Comentario que se conserva']
            adjunto, = [a for a in pdf.pages[0].Annots if a.Subtype == pikepdf.Name.FileAttachment]
            assert adjunto.FS.EF.F.read_bytes() == b' '
            assert not any(b'PRIVADO' in flujo.read_bytes() for flujo in pdf.objects
                           if isinstance(flujo, pikepdf.Stream))


def test_lote_de_limpieza_descarta_la_primera_salida_si_falla_la_segunda(cliente):
    from storage import storage

    primero = subir(pdf_con_metadatos(author='Primer archivo'), 'primero.pdf')
    with fitz.open() as doc:
        doc.new_page()
        protegido = doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw='propietario', user_pw='contraseña')
    segundo = subir(protegido, 'protegido.pdf')
    carpeta = Path(storage.session_dir(SESION))
    originales = set(carpeta.glob('*.pdf'))
    respuesta = cliente.post('/api/tools/limpiar-metadatos', headers={'X-Session-Id': SESION},
                             json={'file_ids': [primero, segundo], 'a_fondo': True})
    assert respuesta.status_code == 422
    assert set(carpeta.glob('*.pdf')) == originales


def test_un_pdf_ensena_sus_ocho_campos_aunque_esten_vacios(cliente):
    """Si sólo se enseñara lo que hay, no se podría rellenar lo que falta."""
    campos = inspeccionar(cliente, subir(pdf_con_metadatos(), 'vacio.pdf'))

    assert len(campos) == 8
    assert campos['title']['valor'] == ''
    assert campos['title']['editable'] is True


def test_cambiar_el_titulo_de_un_pdf(cliente, tmp_path):
    file_id = subir(pdf_con_metadatos(title='Borrador', author='Quien fuera'), 'doc.pdf')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: []},
                                  cambios={file_id: {'title': 'Memoria 2026'}}))

    with fitz.open(stream=salida, filetype='pdf') as documento:
        assert documento.metadata['title'] == 'Memoria 2026'
        assert documento.metadata['author'] == 'Quien fuera'  # lo no tocado se queda


def test_borrar_un_campo_y_cambiar_otro_a_la_vez(cliente):
    file_id = subir(pdf_con_metadatos(title='Borrador', author='Quien fuera'), 'doc.pdf')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: ['author']},
                                  cambios={file_id: {'title': 'Memoria 2026'}}))

    with fitz.open(stream=salida, filetype='pdf') as documento:
        assert documento.metadata['title'] == 'Memoria 2026'
        assert not documento.metadata['author']


def test_borrar_y_cambiar_el_mismo_campo_es_un_error(cliente):
    file_id = subir(pdf_con_metadatos(title='Borrador'), 'doc.pdf')

    respuesta = aplicar(cliente, file_id, seleccion={file_id: ['title']},
                        cambios={file_id: {'title': 'Otro'}})

    assert respuesta.status_code == 400
    assert 'borrar y cambiar' in respuesta.get_json()['error']


def test_una_fecha_se_escribe_como_se_lee(cliente):
    file_id = subir(pdf_con_metadatos(), 'doc.pdf')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: []},
                                  cambios={file_id: {'creationDate': '31/12/2026 09:30'}}))

    with fitz.open(stream=salida, filetype='pdf') as documento:
        assert documento.metadata['creationDate'].startswith('D:20261231093000')


def test_una_fecha_ininteligible_se_explica(cliente):
    file_id = subir(pdf_con_metadatos(), 'doc.pdf')

    respuesta = aplicar(cliente, file_id, seleccion={file_id: []},
                        cambios={file_id: {'creationDate': 'el martes'}})

    assert respuesta.status_code == 400
    assert '31/12/2026' in respuesta.get_json()['error']


def test_no_se_puede_colar_una_clave_que_no_es_de_un_pdf(cliente):
    file_id = subir(pdf_con_metadatos(), 'doc.pdf')

    respuesta = aplicar(cliente, file_id, seleccion={file_id: []},
                        cambios={file_id: {'exif:271': 'Nikon'}})

    assert respuesta.status_code == 400


# --- fotos -----------------------------------------------------------------
@pytest.mark.parametrize('limpieza_total', [False, True])
def test_tiff_multipagina_borra_iptc_y_conserva_los_rasters(cliente, limpieza_total):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/metadatos-multipagina.tiff'
    original = muestra.read_bytes()
    id_archivo = subir(original, 'paginas.tif')
    assert set(inspeccionar(cliente, id_archivo)) == {'exif:306', 'exif:315', 'iptc', 'xmp'}
    opciones = {} if limpieza_total else {
        'seleccion': {id_archivo: ['iptc']},
        'cambios': {id_archivo: {'exif:315': 'José Fernández'}},
    }
    respuesta = aplicar(cliente, id_archivo, **opciones)
    salida = contenido_de(respuesta)
    assert respuesta.get_json()['files'][0]['name'] == 'paginas-sin-metadatos.tiff'
    assert b'IPTC privado' not in salida
    with Image.open(io.BytesIO(original)) as antes, Image.open(io.BytesIO(salida)) as despues:
        assert antes.n_frames == despues.n_frames == 2
        for pagina in range(2):
            antes.seek(pagina)
            despues.seek(pagina)
            assert antes.size == despues.size
            assert antes.tobytes() == despues.tobytes()
            assert antes.tag_v2[34675] == despues.tag_v2[34675]
            assert antes.tag_v2[273] == despues.tag_v2[273]
            assert antes.tag_v2[279] == despues.tag_v2[279]
            assert 33723 not in despues.tag_v2
            if limpieza_total:
                assert {306, 315, 700}.isdisjoint(despues.tag_v2)
            else:
                assert antes.tag_v2[700] == despues.tag_v2[700]
    campos = inspeccionar(cliente, subir(salida, 'salida.tiff'))
    if limpieza_total:
        assert not campos
    else:
        assert campos['exif:315']['texto'] == 'José Fernández'
        assert campos['exif:306']['texto'] == '2026:12:06 10:00:00'


@pytest.mark.parametrize(('modo', 'grande', 'firma'), [
    ('RGB', True, b'II+\x00'),
    ('I;16B', False, b'MM\x00*'),
])
def test_tiff_elimina_gps_y_reubica_el_directorio_si_crece(cliente, modo, grande, firma):
    original = io.BytesIO()
    exif = Image.Exif()
    racional = TiffImagePlugin.IFDRational
    exif[0x8825] = {1: 'S', 2: (racional(40), racional(30), racional(0)),
                   3: 'E', 4: (racional(3), racional(15), racional(0))}
    Image.new(modo, (12, 8), 1).save(original, format='TIFF', exif=exif.tobytes(), big_tiff=grande)
    datos = original.getvalue()
    assert datos.startswith(firma)
    id_archivo = subir(datos, 'foto.tiff')
    assert inspeccionar(cliente, id_archivo)['gps']['valor'] == '-40.50000, 3.25000'

    nuevos = {'exif:315': 'Ada Lovelace', 'exif:271': 'Cámara nueva'}
    salida = contenido_de(aplicar(cliente, id_archivo, seleccion={id_archivo: ['gps']},
                                  cambios={id_archivo: nuevos}))
    assert salida.startswith(firma)
    campos = inspeccionar(cliente, subir(salida, 'editada.tiff'))
    assert {clave: c['texto'] for clave, c in campos.items()} == nuevos
    with Image.open(original) as antes, Image.open(io.BytesIO(salida)) as despues:
        assert antes.tobytes() == despues.tobytes()
        assert 0x8825 not in despues.tag_v2



def test_cambiar_el_autor_de_una_foto_no_recomprime_la_imagen(cliente):
    """Es la razón de ser del camino sin recompresión.

    Guardar con Pillow a secas daría bytes distintos: cada edición costaría una
    generación de calidad.
    """
    original = foto_con_exif(autor='Quien fuera')
    file_id = subir(original, 'foto.jpg')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: []},
                                  cambios={file_id: {'exif:315': 'Ada Lovelace'}}))

    assert pixeles_jpeg(salida) == pixeles_jpeg(original)
    with Image.open(io.BytesIO(salida)) as imagen:
        exif = imagen.getexif()
        assert exif[0x013B] == 'Ada Lovelace'
        assert exif[0x0110] == 'Camarita 1'  # el modelo sigue ahí


def test_borrar_el_modelo_y_corregir_el_autor_de_una_foto(cliente):
    file_id = subir(foto_con_exif(), 'foto.jpg')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: ['exif:272']},
                                  cambios={file_id: {'exif:315': 'Ada Lovelace'}}))

    with Image.open(io.BytesIO(salida)) as imagen:
        exif = imagen.getexif()
        assert exif[0x013B] == 'Ada Lovelace'
        assert 0x0110 not in exif


def test_dejar_un_campo_en_blanco_lo_quita(cliente):
    file_id = subir(foto_con_exif(), 'foto.jpg')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: []},
                                  cambios={file_id: {'exif:315': ''}}))

    with Image.open(io.BytesIO(salida)) as imagen:
        assert 0x013B not in imagen.getexif()


def test_borrarlo_todo_y_escribir_encima(cliente):
    """Sin `seleccion` se borra todo; lo que venga en `cambios` se escribe después."""
    file_id = subir(foto_con_exif(), 'foto.jpg')

    salida = contenido_de(aplicar(cliente, file_id, cambios={file_id: {'exif:33432': '2026'}}))

    with Image.open(io.BytesIO(salida)) as imagen:
        exif = imagen.getexif()
        assert exif[0x8298] == '2026'
        assert 0x0110 not in exif


def test_un_nombre_con_acentos_sobrevive_al_viaje(cliente):
    """El EXIF dice ASCII y Pillow cambia lo demás por "?".

    Se escribe en UTF-8, como hace exiftool, y la propia herramienta lo vuelve a
    leer bien: sin esto, "José Pérez" volvería como "Jos? P?rez".
    """
    file_id = subir(foto_con_exif(), 'foto.jpg')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: []},
                                  cambios={file_id: {'exif:315': 'José Pérez'}}))
    de_nuevo = subir(salida, 'foto-2.jpg')

    assert inspeccionar(cliente, de_nuevo)['exif:315']['texto'] == 'José Pérez'


def test_sin_tocar_nada_el_archivo_sale_igual(cliente):
    original = foto_con_exif()
    file_id = subir(original, 'foto.jpg')

    salida = contenido_de(aplicar(cliente, file_id, seleccion={file_id: []}))

    assert salida == original


def test_heic_quita_gps_y_guarda_el_resto_en_png(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'frontend/android/app/src/androidTest/assets/gps-fecha.heic'
    original = muestra.read_bytes()
    id_archivo = subir(original, 'foto.heic')
    assert inspeccionar(cliente, id_archivo)['gps']['valor'] == '40.41667, -3.66667'

    copia = aplicar(cliente, id_archivo, seleccion={id_archivo: []})
    assert contenido_de(copia) == original
    assert copia.get_json()['files'][0]['name'] == 'foto-metadatos.heic'

    editada = aplicar(cliente, id_archivo, seleccion={id_archivo: ['gps']},
                     cambios={id_archivo: {'exif:36867': '2026:12:05 10:30:00'}})
    salida = contenido_de(editada)
    assert editada.get_json()['files'][0]['name'] == 'foto-sin-metadatos.png'
    with Image.open(muestra) as antes, Image.open(io.BytesIO(salida)) as despues:
        assert despues.format == 'PNG'
        assert despues.size == antes.size
        assert despues.tobytes() == antes.tobytes()
        assert not despues.getexif().get_ifd(0x8825)
        assert despues.getexif()[0x0132] == '2026:11:27 10:00:00'
    nueva = inspeccionar(cliente, subir(salida, 'salida.png'))
    assert 'gps' not in nueva
    assert nueva['exif:36867']['texto'] == '2026:12:05 10:30:00'


def test_borrar_datos_tecnicos_conserva_la_fecha_exif_anidada(cliente):
    exif = Image.Exif()
    exif[0x8769] = {0x9003: '2026:11:27 10:00:00', 0x829A: (1, 200)}
    with io.BytesIO() as memoria:
        Image.new('RGB', (16, 16)).save(memoria, 'JPEG', exif=exif)
        original = memoria.getvalue()
    id_archivo = subir(original, 'anidada.jpg')
    assert inspeccionar(cliente, id_archivo)['exif:36867']['texto'] == '2026:11:27 10:00:00'
    salida = contenido_de(aplicar(cliente, id_archivo, seleccion={id_archivo: ['exif:otros']}))
    assert pixeles_jpeg(salida) == pixeles_jpeg(original)
    with Image.open(io.BytesIO(salida)) as imagen:
        assert imagen.getexif().get_ifd(0x8769) == {0x9003: '2026:11:27 10:00:00'}


def test_gif_limpia_comentario_y_xmp_sin_tocar_los_fotogramas(cliente):
    with io.BytesIO() as memoria:
        primero = Image.new('RGB', (12, 12), 'red')
        segundo = Image.new('RGB', (12, 12), 'blue')
        primero.save(memoria, 'GIF', save_all=True, append_images=[segundo], loop=3, duration=[110, 230])
        animacion = memoria.getvalue()
    assert animacion[-1:] == b';'
    comentario = b'\x21\xfe\x07privado\x00'
    xmp = b'\x21\xff\x0bXMP DataXMP\x04dato\x00'
    original = animacion[:-1] + comentario + xmp + b';'
    archivo = subir(original, 'animacion.gif')
    assert set(inspeccionar(cliente, archivo)) == {'comentario', 'xmp'}
    respuesta = aplicar(cliente, archivo, seleccion={archivo: ['comentario']})
    assert respuesta.get_json()['files'][0]['name'] == 'animacion-sin-metadatos.gif'
    assert contenido_de(respuesta) == animacion[:-1] + xmp + b';'
    assert contenido_de(aplicar(cliente, archivo)) == animacion


def _icono(variantes):
    directorio = bytearray(struct.pack('<HHH', 0, 1, len(variantes)))
    offset = 6 + 16 * len(variantes)
    for lado, imagen in variantes:
        directorio.extend(struct.pack('<BBBBHHII', lado, lado, 0, 0, 1, 32, len(imagen), offset))
        offset += len(imagen)
    return bytes(directorio) + b''.join(imagen for _, imagen in variantes)


def test_ico_inspecciona_todos_los_png_y_limpia_sin_perder_variantes(cliente):
    from api.metadatos_contenedores import entradas_ico

    exif = Image.Exif()
    exif[0x013B] = 'Autor de prueba'
    exif[0x8825] = {1: 'N', 2: (40, 25, 0), 3: 'W', 4: (3, 40, 0)}
    info = PngImagePlugin.PngInfo()
    info.add_itxt('XML:com.adobe.xmp', '<prueba/>')
    perfil = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    with io.BytesIO() as memoria:
        Image.new('RGBA', (16, 16), (40, 80, 120, 128)).save(
            memoria, 'PNG', exif=exif, pnginfo=info, icc_profile=perfil)
        pequeno = memoria.getvalue()
    with io.BytesIO() as memoria:
        Image.new('RGBA', (32, 32), (1, 2, 3, 255)).save(
            memoria, 'ICO', sizes=[(32, 32)], bitmap_format='bmp')
        dib = memoria.getvalue()[22:]

    archivo = subir(_icono([(32, dib), (16, pequeno)]), 'variantes.ico')
    campos = inspeccionar(cliente, archivo)
    assert campos['gps']['valor'] == '40.41667, -3.66667'
    assert campos['exif:315']['texto'] == 'Autor de prueba'
    assert 'xmp' in campos
    respuesta = aplicar(cliente, archivo, seleccion={archivo: ['gps']},
                        cambios={archivo: {'exif:315': 'Autor corregido'}})
    assert respuesta.get_json()['files'][0]['name'] == 'variantes-sin-metadatos.ico'
    salida = contenido_de(respuesta)
    (_, inicio_dib, largo_dib), (_, inicio_png, largo_png) = entradas_ico(salida)
    assert salida[inicio_dib:inicio_dib + largo_dib] == dib
    with Image.open(io.BytesIO(salida[inicio_png:inicio_png + largo_png])) as png:
        assert png.size == (16, 16)
        assert png.getpixel((0, 0)) == (40, 80, 120, 128)
        assert not png.getexif().get_ifd(0x8825)
        assert png.getexif()[0x013B] == 'Autor corregido'
        assert png.info['XML:com.adobe.xmp'] == '<prueba/>'
        assert png.info['icc_profile'] == perfil


def test_png_animado_borra_xmp_y_conserva_los_fotogramas_exactos(cliente):
    info = PngImagePlugin.PngInfo()
    info.add_itxt('XML:com.adobe.xmp', '<prueba/>')
    exif = Image.Exif()
    exif[0x013B] = 'Autor de prueba'
    with io.BytesIO() as memoria:
        Image.new('RGBA', (7, 5), (12, 24, 48, 96)).save(
            memoria, 'PNG', save_all=True, duration=[100, 220], loop=2,
            append_images=[Image.new('RGBA', (7, 5), (48, 24, 12, 255))],
            pnginfo=info, exif=exif)
        original = memoria.getvalue()
    archivo = subir(original, 'animacion.png')
    assert 'xmp' in inspeccionar(cliente, archivo)
    salida = contenido_de(aplicar(cliente, archivo, seleccion={archivo: ['xmp']}))

    def bloques_animados(datos):
        posicion = 8
        while posicion < len(datos):
            largo, tipo = struct.unpack_from('>I4s', datos, posicion)
            fin = posicion + 12 + largo
            if tipo in (b'acTL', b'fcTL', b'IDAT', b'fdAT'):
                yield datos[posicion:fin]
            posicion = fin

    assert list(bloques_animados(salida)) == list(bloques_animados(original))
    with Image.open(io.BytesIO(salida)) as png:
        assert png.n_frames == 2
        assert png.getexif()[0x013B] == 'Autor de prueba'
        assert 'XML:com.adobe.xmp' not in png.info


def test_avif_conserva_animacion_al_editar_exif(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'frontend/android/app/src/androidTest/assets/metadatos-animacion.avif'
    original = muestra.read_bytes()
    id_archivo = subir(original, 'animacion.avif')
    assert inspeccionar(cliente, id_archivo)['gps']['valor'] == '40.41667, -3.66667'
    respuesta = aplicar(cliente, id_archivo, seleccion={id_archivo: ['gps']},
                        cambios={id_archivo: {'exif:315': 'Autor corregido'}})
    salida = contenido_de(respuesta)
    assert respuesta.get_json()['files'][0]['name'] == 'animacion-sin-metadatos.avif'
    with Image.open(io.BytesIO(salida)) as avif, Image.open(muestra) as entrada:
        assert avif.format == 'AVIF' and avif.n_frames == 2 and avif.size == (72, 40)
        assert not avif.getexif().get_ifd(0x8825)
        assert avif.getexif()[0x013B] == 'Autor corregido'
        assert avif.getexif()[0x0132] == '2026:12:06 10:00:00'
        assert avif.info['xmp'] == entrada.info['xmp']
        assert avif.info['icc_profile'] == entrada.info['icc_profile']
        for numero, duracion in enumerate((120, 240)):
            avif.seek(numero)
            avif.load()
            assert avif.info['duration'] == duracion
            assert avif.getpixel((0, 0))[3] == (120 if numero == 0 else 255)


def test_avif_animado_conserva_orientacion_al_borrar_metadatos(cliente, monkeypatch):
    from api import imaging

    exif = Image.Exif()
    exif[0x013B] = 'Autor de prueba'
    with io.BytesIO() as memoria:
        Image.new('RGB', (12, 8), 'red').save(
            memoria, 'AVIF', save_all=True, append_images=[Image.new('RGB', (12, 8), 'blue')],
            duration=[110, 230], exif=exif)
        archivo = subir(memoria.getvalue(), 'orientado.avif')
    abrir = imaging.abrir

    def abrir_con_orientacion(*args, **kwargs):
        imagen = abrir(*args, **kwargs)
        imagen.getexif()[0x0112] = 6
        return imagen

    # La prueba suministra la orientación que presenta un decodificador AVIF.
    monkeypatch.setattr(imaging, 'abrir', abrir_con_orientacion)
    salida = contenido_de(aplicar(cliente, archivo))
    with Image.open(io.BytesIO(salida)) as avif:
        assert avif.size == (8, 12) and avif.n_frames == 2
        assert avif.getexif().get(0x0112, 1) == 1
        assert 0x013B not in avif.getexif()


def test_jpeg_quita_solo_iptc_del_segmento_photoshop(cliente):
    perfil = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    xmp = b'<x:xmpmeta xmlns:x="adobe:ns:meta/"/>'
    with io.BytesIO() as memoria:
        Image.new('RGB', (12, 8), (140, 50, 25)).save(
            memoria, 'JPEG', icc_profile=perfil, xmp=xmp, comment=b'Comentario elegido')
        jpeg = memoria.getvalue()

    def recurso(numero, datos):
        return b'8BIM' + struct.pack('>H', numero) + b'\x03nom' + struct.pack('>I', len(datos)) + datos + b'\0' * (len(datos) % 2)

    recurso_ajeno = recurso(0x0F01, b'Conservar recurso')
    bloque_iptc = recurso(0x0404, b'\x1c\x02\x78\0\x0cIPTC privado')
    app13 = b'Photoshop 3.0\0' + recurso_ajeno + bloque_iptc
    original = jpeg[:2] + b'\xff\xed' + struct.pack('>H', len(app13) + 2) + app13 + jpeg[2:]
    id_archivo = subir(original, 'recursos.jpg')
    assert set(inspeccionar(cliente, id_archivo)) == {'xmp', 'iptc', 'comentario', 'jpeg:otros'}
    salida = contenido_de(aplicar(cliente, id_archivo, seleccion={id_archivo: ['iptc']}))
    assert recurso_ajeno in salida and b'IPTC privado' not in salida
    assert pixeles_jpeg(salida) == pixeles_jpeg(jpeg)
    with Image.open(io.BytesIO(salida)) as imagen:
        assert imagen.info['icc_profile'] == perfil
        assert imagen.info['xmp'] == xmp
        assert imagen.info['comment'] == b'Comentario elegido'
    assert 'iptc' not in inspeccionar(cliente, subir(salida, 'sin-iptc.jpg'))


def test_jpeg_inspecciona_y_quita_xmp_extendido(cliente):
    with io.BytesIO() as memoria:
        Image.new('RGB', (12, 8), (140, 50, 25)).save(memoria, 'JPEG')
        jpeg = memoria.getvalue()
    xml = b'<x:xmpmeta xmlns:x="adobe:ns:meta/"/>'
    marcador = b'http://ns.adobe.com/xmp/extension/\0' + b'A' * 32 + struct.pack('>II', len(xml), 0) + xml
    original = jpeg[:2] + b'\xff\xe1' + struct.pack('>H', len(marcador) + 2) + marcador + jpeg[2:]
    archivo = subir(original, 'xmp-ext.jpg')
    assert 'xmp' in inspeccionar(cliente, archivo)
    salida = contenido_de(aplicar(cliente, archivo, seleccion={archivo: ['xmp']}))
    assert salida == jpeg


def test_webp_animado_conserva_fotogramas_al_quitar_el_gps(cliente):
    exif = Image.Exif()
    exif[0x013B] = 'Autor de prueba'
    exif[0x8825] = {1: 'N', 2: (40, 25, 0), 3: 'W', 4: (3, 40, 0)}
    perfil = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    xmp = b'<x:xmpmeta xmlns:x="adobe:ns:meta/"/>'
    with io.BytesIO() as memoria:
        Image.new('RGBA', (9, 7), (70, 32, 90, 128)).save(
            memoria, 'WEBP', save_all=True, duration=[120, 220], loop=2,
            append_images=[Image.new('RGBA', (9, 7), (30, 42, 170, 255))],
            lossless=True, xmp=xmp, exif=exif, icc_profile=perfil)
        original = memoria.getvalue()
    archivo = subir(original, 'animado.webp')
    assert inspeccionar(cliente, archivo)['gps']['valor'] == '40.41667, -3.66667'
    salida = contenido_de(aplicar(cliente, archivo, seleccion={archivo: ['gps']}))

    def fotogramas(datos):
        posicion = 12
        while posicion < len(datos):
            tipo, tamano = struct.unpack_from('<4sI', datos, posicion)
            fin = posicion + 8 + tamano + (tamano & 1)
            if tipo in (b'ANIM', b'ANMF'):
                yield datos[posicion:fin]
            posicion = fin

    assert list(fotogramas(salida)) == list(fotogramas(original))
    with Image.open(io.BytesIO(salida)) as webp:
        assert webp.n_frames == 2 and webp.info['loop'] == 2
        assert webp.info['icc_profile'] == perfil
        assert webp.info['xmp'] == xmp
        assert not webp.getexif().get_ifd(0x8825)
        assert webp.getexif()[0x013B] == 'Autor de prueba'


def test_webp_basico_admite_añadir_exif_sin_volver_a_codificar(cliente):
    with io.BytesIO() as memoria:
        Image.new('RGBA', (8, 6), (50, 90, 41, 128)).save(memoria, 'WEBP', lossless=True)
        original = memoria.getvalue()
    assert original[12:16] == b'VP8L'
    archivo = subir(original, 'simple.webp')
    salida = contenido_de(aplicar(cliente, archivo, seleccion={archivo: []},
                                  cambios={archivo: {'exif:315': 'Autor añadido'}}))
    assert salida[12:16] == b'VP8X'
    assert original[12:] in salida
    with Image.open(io.BytesIO(salida)) as webp:
        assert webp.getpixel((0, 0)) == (50, 90, 41, 128)
        assert inspeccionar(cliente, subir(salida, 'exif.webp'))['exif:315']['texto'] == 'Autor añadido'


def test_los_textos_de_un_png_se_ensenan_y_se_borran(cliente):
    """El autor, el título o las instrucciones de un generador de imágenes se
    quedaban dentro sin decirlo, aunque la pantalla dijera que no quedaba nada."""
    original = (Path(__file__).resolve().parents[2] / 'docs/paridad/imagenes/textos.png').read_bytes()
    archivo = subir(original, 'textos.png')

    campos = inspeccionar(cliente, archivo)
    assert campos['textos-png']['valor'] == 'Author, Título'

    solo = aplicar(cliente, archivo, seleccion={archivo: ['textos-png']})
    salida = contenido_de(solo)
    assert b'Author' not in salida and b'Comment\0' in salida and b'eXIf' in salida

    limpio = contenido_de(aplicar(cliente, archivo))
    assert not [t for t in (b'tEXt', b'zTXt', b'iTXt', b'Ana') if t in limpio]
    with Image.open(io.BytesIO(original)) as antes, Image.open(io.BytesIO(limpio)) as despues:
        assert antes.tobytes() == despues.tobytes()


FORMA_HEREDADA = Path(__file__).resolve().parents[2] / 'docs/paridad/forma-recursos-heredados-referencia.pdf'


def _tono_de_la_forma(ruta) -> tuple:
    """Un punto del rectángulo semitransparente que dibuja la forma."""
    with fitz.open(ruta) as pdf:
        return pdf[0].get_pixmap(dpi=72).pixel(240, 500)


def test_la_limpieza_a_fondo_conserva_lo_que_la_forma_hereda_de_la_pagina(cliente):
    """La forma no trae recursos y usa el estado gráfico de la página. Al aplicar
    el tachado pendiente, MuPDF lo tiraba y el rectángulo dejaba de ser
    transparente. Android comprueba lo mismo en `metadatos-regresion.test.ts`."""
    from storage import storage
    assert _tono_de_la_forma(FORMA_HEREDADA) == (255, 128, 128)
    archivo = subir(FORMA_HEREDADA.read_bytes(), 'forma.pdf')

    respuesta = aplicar(cliente, archivo, a_fondo=True)

    assert respuesta.status_code == 201, respuesta.get_json()
    ruta = storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])
    assert _tono_de_la_forma(ruta) == (255, 128, 128)
    with fitz.open(ruta) as pdf:
        assert 'Dentro de la forma' in pdf[0].get_text()
        assert not list(pdf[0].annots())


JPG_DE_MOVIL = Path(__file__).resolve().parents[2] / 'docs/paridad/imagenes/jpg-de-movil.jpg'
SECRETOS = (b'Autora', b'Autor IPTC', b'MINIATURA SECRETA', b'PROCEDENCIA SECRETA', b'VIDEO SECRETO')


def test_un_jpg_de_movil_se_limpia_entero_sin_tumbarse_ni_recomprimirse(cliente):
    """La foto está guardada tumbada con su marca de giro, y lleva una segunda
    imagen, procedencia C2PA, miniatura de Photoshop y un vídeo detrás. Android
    comprueba lo mismo en `bloques-jpeg.test.ts`."""
    original = JPG_DE_MOVIL.read_bytes()
    archivo = subir(original, 'foto.jpg')

    campos = inspeccionar(cliente, archivo)
    assert set(campos['jpeg:otros']['valor'].split(', ')) == {
        'procedencia (C2PA)', 'datos de Photoshop', 'imágenes añadidas', 'datos tras la imagen'}
    assert 'exif:otros' not in campos  # La orientación no es un dato de nadie.

    limpio = contenido_de(aplicar(cliente, archivo))
    assert [s for s in SECRETOS if s in limpio] == []
    with Image.open(io.BytesIO(original)) as antes, Image.open(io.BytesIO(limpio)) as despues:
        assert dict(despues.getexif()) == {0x0112: 6}
        assert despues.info['icc_profile'] == antes.info['icc_profile']
        assert despues.tobytes() == antes.tobytes()
    assert set(inspeccionar(cliente, subir(limpio, 'limpia.jpg'))) == set()


def test_lo_que_no_se_elige_de_un_jpg_de_movil_se_queda(cliente):
    archivo = subir(JPG_DE_MOVIL.read_bytes(), 'foto.jpg')

    sin_gps = contenido_de(aplicar(cliente, archivo, seleccion={archivo: ['gps']}))
    assert [s for s in SECRETOS if s not in sin_gps] == []

    sin_otros = contenido_de(aplicar(cliente, archivo, seleccion={archivo: ['jpeg:otros']}))
    assert [s for s in SECRETOS if s in sin_otros] == [b'Autora', b'Autor IPTC']


@pytest.mark.parametrize('formato', ['PNG', 'WEBP'])
def test_borrar_todo_no_tumba_la_foto(cliente, formato):
    exif = Image.Exif()
    exif[0x0112], exif[0x013B] = 6, 'Autora'
    memoria = io.BytesIO()
    Image.new('RGB', (40, 20), 'red').save(memoria, formato, exif=exif)

    limpio = contenido_de(aplicar(cliente, subir(memoria.getvalue(), f'foto.{formato.lower()}')))

    with Image.open(io.BytesIO(limpio)) as imagen:
        assert dict(imagen.getexif()) == {0x0112: 6}


def test_la_limpieza_a_fondo_escribe_el_texto_de_los_tachados_pendientes(cliente):
    """Con su euro, que salía como «?». Android comprueba lo mismo."""
    from storage import storage
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/tachado-con-texto-referencia.pdf'
    respuesta = aplicar(cliente, subir(muestra.read_bytes(), 'tachado.pdf'), a_fondo=True)
    with fitz.open(storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])) as pdf:
        texto = ' '.join(pdf[0].get_text().split())
    assert 'Dato que se borra' not in texto
    for escrito in ('SUSTITUTO SECRETO', 'Centrado ñ €', 'Derecha', 'una sola línea del recuadro'):
        assert escrito in texto


def test_limpia_un_pdf_con_el_recuento_de_paginas_equivocado(cliente):
    original = (Path(__file__).resolve().parents[2] / 'docs/paridad/aplanar-recuento-referencia.pdf').read_bytes()
    salida = contenido_de(aplicar(cliente, subir(original, 'recuento.pdf')))
    with fitz.open(stream=original, filetype='pdf') as antes, fitz.open(stream=salida, filetype='pdf') as despues:
        assert len(despues) == len(antes)
        assert not despues.metadata['producer']
        for n in range(len(antes)):
            try:
                esperado = antes[n].get_text()
            except (IndexError, RuntimeError, ValueError):
                continue  # Página que el recuento promete y no existe.
            assert despues[n].get_text() == esperado


def _letras_y_texto(pagina):
    letras = {tramo['font'] for bloque in pagina.get_text('dict')['blocks']
              for linea in bloque.get('lines', []) for tramo in linea['spans']}
    return letras, pagina.get_text().split()


def test_a_fondo_conserva_la_letra_de_una_forma_dentro_de_otra(cliente):
    """La forma interior no trae recursos: usa los de la que la contiene."""
    original = (Path(__file__).resolve().parents[2] / 'docs/paridad/tachado-form-referencia.pdf').read_bytes()
    salida = contenido_de(aplicar(cliente, subir(original, 'formas.pdf'), a_fondo=True))
    with fitz.open(stream=original, filetype='pdf') as antes, fitz.open(stream=salida, filetype='pdf') as despues:
        for pagina, limpia in zip(antes, despues, strict=True):
            assert _letras_y_texto(limpia) == _letras_y_texto(pagina)
            assert limpia.get_pixmap().samples == pagina.get_pixmap().samples


def test_tachar_en_otro_sitio_conserva_la_letra_de_una_forma_dentro_de_otra():
    from api.tachados_pdf import aplicar_tachados

    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/tachado-form-referencia.pdf'
    with fitz.open(ruta) as antes, fitz.open(ruta) as despues:
        aplicar_tachados(despues[2], [((150, 5, 160, 15), (0, 0, 0))])
        assert _letras_y_texto(despues[2]) == _letras_y_texto(antes[2])
