"""Libros electrónicos: «EPUB a PDF», «PDF a EPUB» y el escritor de EPUB.

Lo que se comprueba es lo que hace que un lector abra el libro: que el
`mimetype` vaya el primero y sin comprimir, que cada archivo sea XML bien
formado y que el índice sea el de los capítulos. Y, de punta a punta, **la ida
y la vuelta**: un PDF con títulos e imágenes pasa a EPUB, el EPUB lo abre
PyMuPDF (que es un lector de EPUB de verdad) y vuelve a PDF con el texto entero.
"""
import io
from pathlib import Path
import zipfile
import xml.etree.ElementTree as ET

import fitz
import pytest
from PIL import Image

from tests.conftest import SESION, subida


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


def subir(datos, nombre):
    from storage import storage
    return storage.save_upload(SESION, subida(datos, nombre)).id


def post(cliente, ruta, **cuerpo):
    return cliente.post(ruta, headers={'X-Session-Id': SESION}, json=cuerpo)


def leer_salida(respuesta) -> bytes:
    from storage import storage
    with open(storage.path_of(SESION, respuesta.get_json()['files'][0]['id']), 'rb') as archivo:
        return archivo.read()


def png(color=(200, 30, 30), lado=200) -> bytes:
    salida = io.BytesIO()
    Image.new('RGB', (lado, lado), color).save(salida, 'PNG')
    return salida.getvalue()


def libro_pdf(capitulos=3, con_imagen=True, con_texto=True) -> bytes:
    """Un PDF con título, capítulos con su título grande y una ilustración."""
    documento = fitz.open()
    pagina = documento.new_page()
    if con_texto:
        pagina.insert_text((72, 120), 'Libro de pruebas', fontsize=30)
    for numero in range(1, capitulos + 1):
        pagina = documento.new_page()
        if con_texto:
            pagina.insert_text((72, 90), f'Capítulo {numero}', fontsize=22)
            for renglon in range(12):
                pagina.insert_text((72, 140 + renglon * 16), f'Texto del capítulo {numero}, renglón {renglon}.',
                                   fontsize=11)
        if con_imagen and numero == 2:
            pagina.insert_image(fitz.Rect(72, 400, 272, 600), stream=png())
    documento.set_metadata({'title': 'Mi libro', 'author': 'Ana Autora'})
    datos = documento.tobytes()
    documento.close()
    return datos


def libro_epub(capitulos=3) -> bytes:
    """Un EPUB mínimo hecho con el propio escritor, con una imagen en el primero."""
    from api import epub
    partes = [(f'Capítulo {n}', epub.a_xhtml(f'# Capítulo {n}\n\n' + 'Texto del capítulo. ' * 200
                                             + ('\n\n![](imagenes/img-001.png)' if n == 1 else '')))
              for n in range(1, capitulos + 1)]
    return epub.construir(partes, {'imagenes/img-001.png': png()}, 'Libro EPUB', 'Autor')


# --- el escritor de EPUB, sin Flask --------------------------------------

def test_el_mimetype_va_el_primero_y_sin_comprimir():
    """Los lectores reconocen un EPUB por sus primeros bytes."""
    datos = libro_epub()
    assert datos[30:38] == b'mimetype'
    with zipfile.ZipFile(io.BytesIO(datos)) as zipf:
        primero = zipf.infolist()[0]
        assert primero.filename == 'mimetype'
        assert primero.compress_type == zipfile.ZIP_STORED
        assert zipf.read('mimetype') == b'application/epub+zip'


def test_todo_es_xml_bien_formado_y_el_indice_son_los_capitulos():
    with zipfile.ZipFile(io.BytesIO(libro_epub(capitulos=4))) as zipf:
        for nombre in zipf.namelist():
            if nombre.endswith(('.xhtml', '.opf', '.ncx', '.xml')):
                ET.fromstring(zipf.read(nombre))  # lanza si no lo es
        nav = zipf.read('OEBPS/nav.xhtml').decode()
    assert [f'Capítulo {n}' in nav for n in range(1, 5)] == [True] * 4


def test_se_corta_por_el_titulo_que_se_repite_no_por_el_del_libro():
    """El título del libro suele ser el único `#`; los capítulos, `##`."""
    from api import epub
    texto = '# El libro\n\n## Uno\n\nA\n\n## Dos\n\nB\n\n```\n## no es un título\n```'
    assert [titulo for titulo, _ in epub.capitulos(texto)] == ['Inicio', 'Uno', 'Dos']


def test_un_capitulo_enorme_se_reparte_sin_salir_del_indice_mas_de_una_vez():
    from api import epub
    texto = '## Único\n\n' + '\n\n'.join('Párrafo largo. ' * 40 for _ in range(600))
    partes = epub.capitulos(texto)
    assert len(partes) > 1
    assert [titulo for titulo, _ in partes if titulo] == ['Único']
    assert all(len(cuerpo) < epub.CAPITULO_GRANDE * 1.1 for _, cuerpo in partes)


def test_el_html_del_markdown_de_pdf_estructura_sale_como_xhtml():
    from api import epub
    xhtml = epub.a_xhtml('<p align="center">Uno<br>Dos</p>\n\n<div style="page-break-after: always"></div>')
    ET.fromstring(f'<body>{xhtml}</body>')
    assert 'text-align: center' in xhtml and 'page-break' not in xhtml


# --- PDF a EPUB -----------------------------------------------------------

def test_la_inspeccion_trae_titulo_autor_y_si_tiene_texto(cliente):
    cuerpo = post(cliente, '/api/tools/pdf-a-epub/inspeccionar',
                  file_ids=[subir(libro_pdf(), 'libro.pdf')]).get_json()
    assert cuerpo == {'titulo': 'Mi libro', 'autor': 'Ana Autora', 'paginas': 4, 'con_texto': True}

    escaneado = post(cliente, '/api/tools/pdf-a-epub/inspeccionar',
                     file_ids=[subir(libro_pdf(con_texto=False), 'informe_anual-2026.pdf')]).get_json()
    assert escaneado['con_texto'] is False
    assert escaneado['titulo'] == 'Mi libro'


def test_inspeccion_y_epub_con_texto_despues_de_veinte_paginas(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-referencia.pdf'
    archivos = [subir(muestra.read_bytes(), muestra.name)]
    inspeccion = post(cliente, '/api/tools/pdf-a-epub/inspeccionar', file_ids=archivos)
    assert inspeccion.json == {'titulo': 'Mi libro', 'autor': 'Ana Autora', 'paginas': 24, 'con_texto': True}

    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=archivos, autor='Ana Autora')
    assert respuesta.status_code == 201
    with fitz.open(stream=leer_salida(respuesta), filetype='epub') as libro:
        assert [titulo for _, titulo, _ in libro.get_toc()][-3:] == ['Capítulo 1', 'Capítulo 2', 'Capítulo 3']


def test_epub_respeta_el_orden_de_columnas_del_pdf(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/word-bloques-columnas.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    with fitz.open(stream=leer_salida(respuesta), filetype='epub') as libro:
        texto = ' '.join(' '.join(pagina.get_text().split()) for pagina in libro)
    assert texto.count('Calendario previsto') == 2
    assert texto.index('El responsable deja constancia') < texto.index('Calendario previsto')
    assert texto.index('Al terminar se incorpora') < texto.index('Registro de las comprobaciones')


def test_epub_reconstruye_una_tabla_partida_desde_calc(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/tablas-calc-referencia.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        capitulos = [ET.fromstring(paquete.read(nombre)) for nombre in paquete.namelist()
                     if 'capitulo' in nombre and nombre.endswith('.xhtml')]
    tablas = [tabla for capitulo in capitulos for tabla in capitulo.findall('.//{*}table')]
    filas = [tabla.findall('.//{*}tr') for tabla in tablas]
    assert [len(tabla) for tabla in filas] == [6, 6, 6, 6, 6, 58]
    textos = [''.join(fila.itertext()) for fila in filas[-1]]
    assert sum('Referencia' in texto for texto in textos) == 1
    assert [texto.strip().split()[0] for texto in textos if texto.strip().startswith('L-')] == [
        f'L-{i:03d}' for i in range(7, 59)
    ]


def test_epub_conserva_estilos_en_celdas_y_alineacion_de_importes(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/tablas-formato-referencia.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        xhtml = ''.join(paquete.read(nombre).decode() for nombre in paquete.namelist()
                        if 'capitulo' in nombre and nombre.endswith('.xhtml'))
    assert '<td>A | B</td>' in xhtml
    assert '<td><strong>Revision</strong> <em>urgente</em></td>' in xhtml
    assert '<td><code>R`|7</code></td>' in xhtml
    assert '<td style="text-align:right">(35,50)</td>' in xhtml
    assert '<td style="text-align:right"><strong>1 196,56</strong></td>' in xhtml


def test_epub_indice_de_capitulos_y_niveles_del_pdf(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/encabezados-referencia.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    datos = leer_salida(respuesta)
    with fitz.open(stream=datos, filetype='epub') as libro:
        assert [titulo for _, titulo, _ in libro.get_toc()] == [
            'Manual de gestión documental', '1. Entrada de expedientes', '2. Custodia de documentos',
        ]
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        xhtml = ''.join(paquete.read(nombre).decode() for nombre in paquete.namelist()
                        if 'capitulo' in nombre and nombre.endswith('.xhtml'))
    assert '<h3>1.1. Criterios de revisión</h3>' in xhtml
    assert '<h3>2.1. Criterios de revisión</h3>' in xhtml
    assert xhtml.count('<p># marca literal del manual</p>') == 2


def test_epub_preserva_la_lista_anidada_y_los_estados_de_casillas(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/listas-referencia.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        xhtml = ''.join(paquete.read(nombre).decode() for nombre in paquete.namelist()
                        if 'capitulo' in nombre and nombre.endswith('.xhtml'))
    assert '<ol>\n<li>Preparar el expediente con todos los justificantes.\n<ul>' in xhtml
    assert '<li>Cerrar la revisión</li>\n</ol>' in xhtml
    assert '<li>[x] Anexos recibidos</li>\n<li>[ ] Firma pendiente</li>' in xhtml
    assert '<li>[x] Registrar el número de referencia</li>\n<li>[ ] Archivar el documento definitivo</li>' in xhtml
    assert 'page-break-after' not in xhtml


def test_epub_conserva_codigo_y_citas_y_omite_los_comentarios_del_indice(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/codigo-citas-referencia.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    datos = leer_salida(respuesta)
    with fitz.open(stream=datos, filetype='epub') as libro:
        assert [titulo for _, titulo, _ in libro.get_toc()] == ['Guía de ejemplos', 'Primer ejemplo', 'Segundo ejemplo']
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        capitulos = [ET.fromstring(paquete.read(nombre)) for nombre in paquete.namelist()
                     if 'capitulo' in nombre and nombre.endswith('.xhtml')]
    codigo = next(elemento for capitulo in capitulos for elemento in capitulo.findall('.//{*}pre/{*}code'))
    assert codigo.text.splitlines() == [
        'def ejemplo():', '    return "valor < 2"', '````', '## comentario de código', '~~~', '## otro comentario',
    ]
    cita = next(elemento for capitulo in capitulos for elemento in capitulo.findall('.//{*}blockquote'))
    assert ''.join(cita.itertext()).strip() == 'Conserva una copia del documento hasta que termine la revisión.'


def test_epub_reutiliza_el_jpeg_original_y_conserva_figuras_pies_y_tabla(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/ilustraciones-referencia.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    with fitz.open(muestra) as pdf:
        imagenes = [pdf.extract_image(fila[0]) for fila in pdf[0].get_images()]
        fotos = [imagen['image'] for imagen in imagenes if imagen['ext'] == 'jpeg']
    datos = leer_salida(respuesta)
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        imagenes = [nombre for nombre in paquete.namelist() if nombre.startswith('OEBPS/imagenes/')]
        assert imagenes == ['OEBPS/imagenes/img-001.jpg', 'OEBPS/imagenes/img-002.png']
        assert fotos == [paquete.read(imagenes[0])]
        assert b'href="imagenes/img-001.jpg" media-type="image/jpeg"' in paquete.read('OEBPS/content.opf')
        with Image.open(io.BytesIO(paquete.read(imagenes[1]))) as esquema:
            assert esquema.mode == 'RGBA' and esquema.size == (84, 64)
            assert esquema.getpixel((0, 0)) == (0, 0, 0, 0)
            assert esquema.getpixel((42, 32)) == (24, 78, 201, 128)
        capitulos = [ET.fromstring(paquete.read(nombre)) for nombre in paquete.namelist()
                     if 'capitulo' in nombre and nombre.endswith('.xhtml')]
    rutas = [imagen.get('src') for capitulo in capitulos for imagen in capitulo.findall('.//{*}img')]
    assert rutas == ['imagenes/img-001.jpg', 'imagenes/img-001.jpg', 'imagenes/img-002.png']
    cuerpo = list(capitulos[0].find('./{*}body'))
    tabla = next(i for i, elemento in enumerate(cuerpo) if elemento.tag.endswith('}table'))
    assert cuerpo[tabla - 1].text == 'Figura 1. Material recién recibido.'
    assert cuerpo[tabla - 2].find('./{*}img').get('src') == 'imagenes/img-001.jpg'
    with fitz.open(stream=datos, filetype='epub') as libro:
        assert len(libro.get_toc()) == 3


def test_epub_conserva_los_pixeles_de_una_figura_girada_recortada_y_repetida(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/ilustraciones-giro-recorte.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    with fitz.open(muestra) as pdf:
        referencia = pdf.extract_image(pdf[0].get_images()[0][0])['image']
    with Image.open(io.BytesIO(referencia)) as fuente:
        original = fuente.convert('RGBA')
    esperadas = [original.transpose(Image.Transpose.ROTATE_90), original.crop((32, 0, 120, 80)), original]
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        imagenes = [nombre for nombre in paquete.namelist() if nombre.startswith('OEBPS/imagenes/')]
        assert imagenes == [f'OEBPS/imagenes/img-{i:03d}.png' for i in range(1, 4)]
        for ruta, esperada in zip(imagenes, esperadas):
            with Image.open(io.BytesIO(paquete.read(ruta))) as imagen:
                assert imagen.size == esperada.size
                assert imagen.convert('RGBA').tobytes() == esperada.tobytes()
        capitulos = [ET.fromstring(paquete.read(nombre)) for nombre in paquete.namelist()
                     if 'capitulo' in nombre and nombre.endswith('.xhtml')]
    rutas = [imagen.get('src') for capitulo in capitulos for imagen in capitulo.findall('.//{*}img')]
    assert rutas == [f'imagenes/img-{i:03d}.png' for i in [1, 2, 3, 1]]


def test_epub_preserva_recortes_vectoriales_y_sus_huecos(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/ilustraciones-recortes-internos.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        capitulos = [ET.fromstring(paquete.read(nombre)) for nombre in paquete.namelist()
                     if 'capitulo' in nombre and nombre.endswith('.xhtml')]
        rutas = [imagen.get('src') for capitulo in capitulos for imagen in capitulo.findall('.//{*}img')]
        assert rutas == [f'imagenes/img-{i:03d}.png' for i in [1, 2, 1, 3]]
        with Image.open(io.BytesIO(paquete.read('OEBPS/' + rutas[0]))) as hueco:
            assert hueco.size == (90, 60)
            assert hueco.getpixel((2, 2)) == (224, 36, 45, 255)
            assert hueco.getpixel((30, 30)) == (0, 0, 0, 0)
            assert hueco.getchannel('A').histogram()[0] == 40 * 30
        with Image.open(io.BytesIO(paquete.read('OEBPS/' + rutas[1]))) as diagonal:
            assert diagonal.size == (120, 80)
            assert diagonal.getpixel((110, 75)) == (0, 0, 0, 0)
            assert diagonal.getpixel((10, 10)) == (224, 36, 45, 255)
        with Image.open(io.BytesIO(paquete.read('OEBPS/' + rutas[-1]))) as completa:
            assert completa.size == (120, 80)
            assert completa.convert('RGBA').getpixel((110, 75)) == (236, 196, 23, 255)


def test_epub_conserva_el_recorte_por_texto_y_las_opacidades_de_grupo_e_imagen(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/ilustraciones-texto-opacidad.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    datos = leer_salida(respuesta)
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        capitulos = [ET.fromstring(paquete.read(nombre)) for nombre in paquete.namelist()
                     if 'capitulo' in nombre and nombre.endswith('.xhtml')]
        rutas = [imagen.get('src') for capitulo in capitulos for imagen in capitulo.findall('.//{*}img')]
        assert rutas == [f'imagenes/img-{i:03d}.png' for i in [1, 2, 3]]
        with Image.open(io.BytesIO(paquete.read('OEBPS/' + rutas[0]))) as letra:
            assert letra.size == (64, 70)
            assert [letra.getpixel(punto)[3] for punto in [(9, 35), (30, 35), (2, 2)]] == [255, 0, 0]
        for ruta, alfa in zip(rutas[1:], [127, 63]):
            with Image.open(io.BytesIO(paquete.read('OEBPS/' + ruta))) as imagen:
                assert imagen.size == (120, 80)
                assert imagen.getchannel('A').getextrema() == (alfa, alfa)
    with fitz.open(stream=datos, filetype='epub') as libro:
        assert [titulo for _, titulo, _ in libro.get_toc()] == [
            'Ilustración recortada con texto', 'Grupo con opacidad media', 'Opacidad directa',
        ]


@pytest.mark.parametrize(('muestra', 'destinos'), [
    ('word-enlaces-referencia.pdf', [
        ('anexo técnico', 'https://example.com/anexo?exp=AR-004&vista=detalle'),
        ('Escribe al equipo', 'mailto:equipo@example.com?subject=Revisi%C3%B3n'),
        ('llama a central', 'tel:+34910000000'), ('archivo histórico', 'ftp://example.com/archivo'),
        ('Ficha del expediente', 'https://example.com/expedientes/AR-004'),
    ]),
    ('enlaces-margenes-referencia.pdf', [
        ('Documentación externa', 'https://example.com/doc%281%29%7Cx?label=&copy;'),
        ('Documentación técnica', 'https://example.com/consulta'),
        ('Soporte técnico', 'mailto:soporte@example.com'),
    ]),
])
def test_epub_preserva_los_destinos_externos_del_pdf(cliente, muestra, destinos):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad' / muestra
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(ruta.read_bytes(), ruta.name)], portada=False)
    assert respuesta.status_code == 201
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        capitulos = [ET.fromstring(paquete.read(nombre)) for nombre in paquete.namelist()
                     if 'capitulo' in nombre and nombre.endswith('.xhtml')]
    assert [(''.join(enlace.itertext()), enlace.get('href')) for capitulo in capitulos
            for enlace in capitulo.findall('.//{*}a')
            if (enlace.get('href') or '').startswith(('http:', 'https:', 'mailto:', 'tel:', 'ftp:'))] == destinos


def test_epub_resuelve_saltos_dentro_de_un_capitulo_y_entre_capitulos(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/enlaces-internos-referencia.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201
    datos = leer_salida(respuesta)
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        primero = paquete.read('OEBPS/capitulo-001.xhtml').decode()
        segundo = paquete.read('OEBPS/capitulo-002.xhtml').decode()
    assert '<a id="pdf-dest-1-1"></a>\n<h2>Sección especial</h2>' in primero
    assert 'href="#pdf-dest-1-1">Ver sección especial' in primero
    assert primero.count('href="capitulo-002.xhtml#pdf-dest-2-1"') == 2
    assert '<a id="pdf-dest-2-1"></a>\n<h1>Apéndice de consulta</h1>' in segundo
    assert 'href="capitulo-001.xhtml#pdf-dest-1-1">Volver a la sección especial' in segundo
    assert 'href="capitulo-001.xhtml#pdf-dest-1-2">Volver al inicio' in segundo
    with fitz.open(stream=datos, filetype='epub') as libro:
        libro.layout(width=420, height=600, fontsize=12)
        assert [titulo for _, titulo, _ in libro.get_toc()] == ['Guía de saltos', 'Apéndice de consulta']
        assert sorted(enlace['page'] for enlace in libro[0].get_links()) == [0, 1, 1]
        vuelta = libro[1].get_links()
        assert all(enlace['page'] == 0 for enlace in vuelta)
        assert len({enlace['to'].y for enlace in vuelta}) == 2


def test_las_mascaras_de_la_pagina_y_las_imagenes_superpuestas_se_conservan(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/ilustraciones-mascaras-superpuestas.pdf'
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(muestra.read_bytes(), muestra.name)], portada=False)
    assert respuesta.status_code == 201, respuesta.json
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        nombres = sorted(n for n in paquete.namelist() if '/img-' in n)
        imagenes = [Image.open(io.BytesIO(paquete.read(n))).convert('RGBA') for n in nombres]
        capitulos = [paquete.read(f'OEBPS/capitulo-00{i}.xhtml').decode() for i in (1, 2, 3)]
    # El degradado que define la máscara no es una ilustración.
    assert [capitulo.count('<img') for capitulo in capitulos] == [1, 1, 2]
    desvanecida, silueta, foto, sello = imagenes
    assert [desvanecida.getpixel((x, 50))[3] for x in (8, 80, 120)] == [243, 126, 62]
    assert [silueta.getpixel((x, 50))[3] for x in (8, 80, 120)] == [0, 0, 255]
    assert silueta.getpixel((120, 50))[:3] == foto.getpixel((120, 50))[:3]
    assert foto.getextrema()[3] == (255, 255) and sello.getextrema()[3] == (127, 127)


def test_notas_impresas_con_saltos_en_ambos_sentidos_en_epub_y_markdown(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/pdf-notas-al-pie-referencia.pdf'
    ids = [subir(muestra.read_bytes(), muestra.name)]
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=ids, portada=False)
    assert respuesta.status_code == 201, respuesta.json
    datos = leer_salida(respuesta)
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        capitulos = [paquete.read(f'OEBPS/capitulo-00{i}.xhtml').decode() for i in (1, 2)]
    for i, capitulo in enumerate(capitulos, 1):
        assert f'href="#pdf-dest-{i}-{3 if i == 1 else 1}">1</a>' in capitulo
        assert f'href="#pdf-dest-{i}-{4 if i == 1 else 2}">1</a>. Revisado en el turno {17 if i == 1 else 26}.' in capitulo
        assert capitulo.count('href="#pdf-dest-') == (4 if i == 1 else 2)
        assert f'<p>3. La nota tiene dos llamadas indistinguibles del turno {10 * i}.</p>' in capitulo
    assert 'Esta nota no tiene una llamada elevada.' in capitulos[1]
    assert 'Página 2' not in capitulos[1]
    with fitz.open(stream=datos, filetype='epub') as libro:
        libro.layout(width=420, height=600, fontsize=12)
        for numero, cantidad in ((0, 4), (1, 2)):
            enlaces = libro[numero].get_links()
            assert [enlace['page'] for enlace in enlaces] == [numero] * cantidad
            assert len({enlace['to'].y for enlace in enlaces}) == cantidad

    respuesta = post(cliente, '/api/tools/a-markdown', file_ids=ids)
    assert respuesta.status_code == 201, respuesta.json
    texto = leer_salida(respuesta).decode()
    assert 'acta[1](#pdf-dest-1-3) antes de cerrar.' in texto
    assert '[1](#pdf-dest-1-4). Revisado en el turno 17.' in texto
    assert 'inventario[1](#pdf-dest-2-1) al abrir la jornada.' in texto
    assert '[1](#pdf-dest-2-2). Revisado en el turno 26.' in texto
    assert r'3\. La nota tiene dos llamadas indistinguibles del turno 10.' in texto
    assert texto.count('](#pdf-dest-') == 6


def test_notas_cuyo_texto_empieza_en_el_folio_siguiente_conservan_su_destino(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/pdf-notas-entre-folios-referencia.pdf'
    ids = [subir(muestra.read_bytes(), muestra.name)]
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=ids, portada=False)
    assert respuesta.status_code == 201, respuesta.json
    datos = leer_salida(respuesta)
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        primero, segundo, tercero = [paquete.read(f'OEBPS/capitulo-00{i}.xhtml').decode() for i in (1, 2, 3)]
    assert 'acta<a href="capitulo-002.xhtml#pdf-dest-2-1">7</a>' in primero
    assert '<a href="capitulo-001.xhtml#pdf-dest-1-1">7</a>. Control visual del expediente 26.' in segundo
    assert 'inventario<a href="capitulo-003.xhtml#pdf-dest-3-3">8</a>' in segundo
    assert '<a href="capitulo-002.xhtml#pdf-dest-2-2">8</a>. Control visual del expediente 39.' in tercero
    assert '<p>6. Dos llamadas en el folio anterior.</p>' in segundo
    assert 'Anote el cierre9 en la hoja de la tarde.' in segundo
    assert 'cuadro<a href="#pdf-dest-3-1">9</a>' in tercero
    assert 'Control visual del expediente 17.' in primero
    with fitz.open(stream=datos, filetype='epub') as libro:
        libro.layout(width=420, height=600, fontsize=12)
        assert [sorted(enlace['page'] for enlace in pagina.get_links()) for pagina in libro] == [[1], [0, 2], [1, 2, 2]]

    respuesta = post(cliente, '/api/tools/a-markdown', file_ids=ids)
    assert respuesta.status_code == 201, respuesta.json
    texto = leer_salida(respuesta).decode()
    assert 'acta[7](#pdf-dest-2-1)' in texto
    assert '[7](#pdf-dest-1-1). Control visual del expediente 26.' in texto
    assert 'inventario[8](#pdf-dest-3-3)' in texto
    assert '[8](#pdf-dest-2-2). Control visual del expediente 39.' in texto
    assert r'6\. Dos llamadas en el folio anterior.' in texto
    assert texto.count('](#pdf-dest-') == 6


def test_una_nota_de_varios_renglones_sigue_siendo_una_nota_aunque_cambie_de_folio(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/pdf-notas-continuadas-referencia.pdf'
    ids = [subir(muestra.read_bytes(), muestra.name)]
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=ids, portada=False)
    assert respuesta.status_code == 201, respuesta.json
    datos = leer_salida(respuesta)
    with zipfile.ZipFile(io.BytesIO(datos)) as paquete:
        uno, dos, tres, cuatro = [paquete.read(f'OEBPS/capitulo-00{i}.xhtml').decode() for i in (1, 2, 3, 4)]
    # En el mismo folio, y con la palabra partida por el salto de página.
    assert 'transportista que haya realizado la descarga del pedido 17.</p>' in uno
    assert 'recibe en el muelle hasta que el responsable confirma su destino. El número 26 ' in uno
    assert 'de la campaña anterior.</p>' in uno
    assert 'último bulto' not in dos
    assert 'la carga del camión, con la hora de salida y el nombre de quien firma.</p>' in tres
    assert 'hora de salida' not in cuatro
    # Lo que sólo está cerca de una nota se queda como párrafo.
    assert 'Véase el anexo de embalaje</p>' in dos
    assert '<p>elaboración propia a partir del inventario 39.</p>' in tres
    assert '<p>Consulte las dudas en la extensión 204.</p>' in cuatro
    with fitz.open(stream=datos, filetype='epub') as libro:
        libro.layout(width=420, height=600, fontsize=12)
        assert [len(pagina.get_links()) for pagina in libro] == [4, 4, 2, 0]

    respuesta = post(cliente, '/api/tools/a-markdown', file_ids=ids)
    assert respuesta.status_code == 201, respuesta.json
    texto = leer_salida(respuesta).decode()
    assert 'en el muelle hasta que el responsable' in texto
    assert texto.count('](#pdf-dest-') == 10


def test_las_notas_con_la_marca_pegada_al_texto_se_separan_y_se_enlazan(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/pdf-notas-marca-pegada-referencia.pdf'
    ids = [subir(muestra.read_bytes(), muestra.name)]
    respuesta = post(cliente, '/api/tools/a-markdown', file_ids=ids)
    assert respuesta.status_code == 201, respuesta.json
    texto = leer_salida(respuesta).decode()
    for esperado in (
        '[1](#pdf-dest-1-2) Véase el anexo 17, donde',
        'borrado o que no coincide con la del día anterior.',
        '[2](#pdf-dest-1-4) 2019 fue el primer año',
        'quince días[3](#pdf-dest-2-1) de antelación. El caudal máximo es de 25 m3 por hora',
        '[3](#pdf-dest-2-2) El aviso 26 ',
        '[\\*](#pdf-dest-3-2) La carpeta 39 ',
        '\n10euros de fianza',
        'principal[¹](#pdf-dest-4-1) antes',
        '[¹](#pdf-dest-4-2) Véase el plano 52 ',
        '48 m² y tiene dos salidas[²](#pdf-dest-4-3) ',
    ):
        assert esperado in texto
    assert texto.count('](#pdf-dest-') == 12

    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=ids, portada=False)
    assert respuesta.status_code == 201, respuesta.json
    with fitz.open(stream=leer_salida(respuesta), filetype='epub') as libro:
        libro.layout(width=420, height=600, fontsize=12)
        assert [[enlace['page'] for enlace in pagina.get_links()] for pagina in libro] == [[0] * 4, [1] * 2, [2] * 2, [3] * 4]


def test_las_llamadas_entre_parentesis_o_corchetes_se_enlazan_si_son_inequivocas(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/pdf-notas-entre-signos-referencia.pdf'
    ids = [subir(muestra.read_bytes(), muestra.name)]
    respuesta = post(cliente, '/api/tools/a-markdown', file_ids=ids)
    assert respuesta.status_code == 201, respuesta.json
    texto = leer_salida(respuesta).decode()
    for esperado in (
        'registro [(1)](#pdf-dest-1-1) antes del día 17.',
        '[(1)](#pdf-dest-1-2) Calle del Puerto 26, ',
        'provisional [(2)](#pdf-dest-1-3), que',
        'siguen a la publicación, incluidos los sábados.',
        'identidad [\\[1\\]](#pdf-dest-2-1) y',
        '[\\[1\\]](#pdf-dest-2-2) También sirve el pasaporte 39.',
        'son (1) residir en el municipio, (2) no tener deudas y (3) firmar.',
        '\n(3) Consulte las condiciones.\n',
        '\n(4) Nota que nadie cita.\n',
        'de mes (5) y no se amplía.',
        '\n(5) El mismo cuerpo',
    ):
        assert esperado in texto
    assert texto.count('](#pdf-dest-') == 6

    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=ids, portada=False)
    with fitz.open(stream=leer_salida(respuesta), filetype='epub') as libro:
        libro.layout(width=420, height=600, fontsize=12)
        assert [len(pagina.get_links()) for pagina in libro] == [4, 2, 0]


def test_ida_y_vuelta_el_libro_se_puede_leer_entero(cliente):
    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(libro_pdf(), 'libro.pdf')],
                     titulo='Título elegido', autor='Otra Autora')
    assert respuesta.status_code == 201
    datos = leer_salida(respuesta)

    with zipfile.ZipFile(io.BytesIO(datos)) as zipf:
        nombres = zipf.namelist()
        opf = zipf.read('OEBPS/content.opf').decode()
    assert 'Título elegido' in opf and 'Otra Autora' in opf
    assert 'OEBPS/imagenes/portada.jpg' in nombres and 'properties="cover-image"' in opf
    assert any(n.startswith('OEBPS/imagenes/img-') for n in nombres), 'la ilustración se ha perdido'

    # PyMuPDF abre EPUB: es un lector de verdad.
    with fitz.open(stream=datos, filetype='epub') as libro:
        indice = [titulo for _, titulo, _ in libro.get_toc()]
        # El texto fluye: parte los renglones donde le toca, no donde el PDF.
        texto = ' '.join(''.join(pagina.get_text() for pagina in libro).split())
    assert indice[-3:] == ['Capítulo 1', 'Capítulo 2', 'Capítulo 3']
    assert 'Texto del capítulo 3, renglón 11.' in texto


def test_sin_portada_si_no_se_quiere(cliente):
    datos = leer_salida(post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(libro_pdf(), 'libro.pdf')],
                             portada=False))
    with zipfile.ZipFile(io.BytesIO(datos)) as zipf:
        assert 'OEBPS/imagenes/portada.jpg' not in zipf.namelist()


def test_un_escaneado_manda_al_ocr(cliente):
    respuesta = post(cliente, '/api/tools/pdf-a-epub',
                     file_ids=[subir(libro_pdf(con_texto=False), 'escaneado.pdf')])
    assert respuesta.status_code == 422
    assert 'OCR' in respuesta.get_json()['error']


def test_las_imagenes_no_cambian_documento_a_markdown(tmp_path):
    """La opción va apagada de serie: «Documento a Markdown» sigue sin imágenes."""
    from api import pdf_estructura
    ruta = tmp_path / 'libro.pdf'
    ruta.write_bytes(libro_pdf())
    imagenes = {}
    con = pdf_estructura.pdf_a_markdown(str(ruta), imagenes=imagenes)
    sin = pdf_estructura.pdf_a_markdown(str(ruta))
    assert '![](imagenes/img-001.png)' in con and list(imagenes) == ['imagenes/img-001.png']
    assert '![]' not in sin
    assert sin == con.replace('![](imagenes/img-001.png)\n\n', '')


# --- EPUB a PDF -----------------------------------------------------------

@pytest.mark.parametrize('pagina, ancho', [('a5', 420), ('a4', 595), ('lector', 255)])
def test_el_libro_sale_con_el_tamano_de_pagina_pedido(cliente, pagina, ancho):
    respuesta = post(cliente, '/api/tools/epub-a-pdf', file_ids=[subir(libro_epub(), 'libro.epub')],
                     pagina=pagina)
    assert respuesta.status_code == 201
    with fitz.open(stream=leer_salida(respuesta), filetype='pdf') as pdf:
        assert round(pdf[0].rect.width) == ancho
        assert pdf.metadata['title'] == 'Libro EPUB'
        # El índice del libro, como marcadores del PDF.
        assert [titulo for _, titulo, _ in pdf.get_toc()] == ['Capítulo 1', 'Capítulo 2', 'Capítulo 3']
        assert any(pagina.get_images() for pagina in pdf), 'la imagen del primer capítulo se ha perdido'


def test_con_letra_grande_salen_mas_paginas(cliente):
    paginas = {}
    for letra in ('pequena', 'grande'):
        respuesta = post(cliente, '/api/tools/epub-a-pdf', file_ids=[subir(libro_epub(), f'{letra}.epub')],
                         letra=letra)
        with fitz.open(stream=leer_salida(respuesta), filetype='pdf') as pdf:
            paginas[letra] = pdf.page_count
    assert paginas['grande'] > paginas['pequena']


def test_un_epub_roto_se_dice(cliente):
    roto = io.BytesIO()
    with zipfile.ZipFile(roto, 'w') as zipf:
        zipf.writestr('mimetype', 'application/epub+zip')
        zipf.writestr('META-INF/container.xml', '<container>sin cerrar')
    respuesta = post(cliente, '/api/tools/epub-a-pdf', file_ids=[subir(roto.getvalue(), 'roto.epub')])
    assert respuesta.status_code == 422


def test_un_epub_con_drm_no_se_intenta(cliente):
    """Sin mirarlo, MuPDF lo abre y saca páginas de basura."""
    datos = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(libro_epub())) as origen, zipfile.ZipFile(datos, 'w') as destino:
        for info in origen.infolist():
            destino.writestr(info, origen.read(info.filename))
        destino.writestr('META-INF/encryption.xml',
                         '<encryption><EncryptedData><EncryptionMethod '
                         'Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>')
    respuesta = post(cliente, '/api/tools/epub-a-pdf', file_ids=[subir(datos.getvalue(), 'comprado.epub')])
    assert respuesta.status_code == 422
    assert 'DRM' in respuesta.get_json()['error']


def test_las_fuentes_ofuscadas_no_son_drm():
    """El ofuscado de fuentes lleva `encryption.xml` y es legal y muy común."""
    from api.tools import epub_a_pdf
    datos = io.BytesIO()
    with zipfile.ZipFile(datos, 'w') as zipf:
        zipf.writestr('META-INF/encryption.xml',
                      '<encryption><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></encryption>')
    ruta = io.BytesIO(datos.getvalue())
    assert epub_a_pdf._con_drm(ruta) is False


def test_el_pdf_de_un_libro_conserva_enlaces_y_fondos(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/libro-fondos-enlaces-referencia.epub'
    respuesta = post(cliente, '/api/tools/epub-a-pdf', file_ids=[subir(muestra.read_bytes(), muestra.name)])
    assert respuesta.status_code == 201, respuesta.json
    datos = leer_salida(respuesta)
    assert len(datos) < 300_000, 'las fuentes van enteras'
    with fitz.open(stream=datos, filetype='pdf') as pdf:
        enlaces = [[enlace.get('uri') or enlace['page'] for enlace in pagina.get_links()] for pagina in pdf]
        assert enlaces == [[1, 'https://ejemplo.es/', 2], [], [0]]
        colores = {tuple(round(canal * 255) for canal in dibujo['fill']) for dibujo in pdf[0].get_drawings() if dibujo.get('fill')}
    # `background: color`, en la hoja y en el propio elemento.
    assert {(34, 68, 102), (51, 51, 51)} <= colores


@pytest.mark.parametrize('como', ['danada', 'color-desconocido'])
def test_una_imagen_ilegible_se_queda_fuera_y_el_libro_no(cliente, como):
    from tests.conftest import pdf_con_imagen_ilegible

    respuesta = post(cliente, '/api/tools/pdf-a-epub', file_ids=[subir(pdf_con_imagen_ilegible(como), 'ilegible.pdf')])
    assert respuesta.status_code == 201, respuesta.get_json()
    with zipfile.ZipFile(io.BytesIO(leer_salida(respuesta))) as paquete:
        assert [n for n in paquete.namelist() if '/img-' in n] == ['OEBPS/imagenes/img-001.jpg']
