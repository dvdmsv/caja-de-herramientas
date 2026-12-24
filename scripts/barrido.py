#!/usr/bin/env python3
"""Pasada por todas las herramientas contra una instalación en marcha.

Es la comprobación que los tests de `backend/tests/` no pueden hacer: allí no
hay OCR, ni LibreOffice, ni WeasyPrint, ni los tres servicios repartiéndose el
trabajo. Aquí se llama a la API de verdad, como lo haría el navegador.

    docker compose up -d --build
    python3 scripts/barrido.py                    # contra http://localhost:8081
    BASE=http://192.168.1.103:8081 python3 scripts/barrido.py

Contra la aplicación de escritorio, que exige su token en cada petición:

    BASE=http://127.0.0.1:<puerto> TOKEN=<token> python3 scripts/barrido.py

El modo `--paridad` ejecuta y reabre las muestras compartidas que comprueba el
instalador de Windows. Usa PyMuPDF y Pillow del entorno que lanza el barrido.

Devuelve 0 si todo responde y 1 si hay algún fallo, para poder ponerlo en la
integración continua.

Los archivos de prueba los fabrica con PyMuPDF y Pillow. Si no están instalados
aquí —que es lo normal fuera del backend—, los fabrica **dentro de la imagen**,
que sí los lleva. Así esto se puede lanzar desde cualquier sitio que alcance la
API y tenga Docker.
"""
import argparse
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

BASE = os.environ.get('BASE', 'http://localhost:8081').rstrip('/')
SESION = uuid.uuid4().hex
TOKEN = os.environ.get('TOKEN', '')
FALLOS = []
CORPUS_PARIDAD = Path(__file__).resolve().parents[1] / 'docs' / 'paridad'


def peticion(metodo, ruta, cuerpo=None, archivo=None, cabeceras=None):
    cab = {'X-Session-Id': SESION, **(cabeceras or {})}
    if TOKEN:
        cab['Cookie'] = f'escritorio={TOKEN}'
    if archivo:
        frontera = '----barrido'
        with open(archivo, 'rb') as fichero:
            datos = fichero.read()
        cuerpo_bytes = (
            f'--{frontera}\r\nContent-Disposition: form-data; name="files"; '
            f'filename="{os.path.basename(archivo)}"\r\n'
            f'Content-Type: application/octet-stream\r\n\r\n').encode() + datos + \
            f'\r\n--{frontera}--\r\n'.encode()
        cab['Content-Type'] = f'multipart/form-data; boundary={frontera}'
    else:
        cuerpo_bytes = json.dumps(cuerpo).encode() if cuerpo is not None else None
        cab['Content-Type'] = 'application/json'
    pet = urllib.request.Request(BASE + ruta, data=cuerpo_bytes, headers=cab, method=metodo)
    try:
        with urllib.request.urlopen(pet, timeout=300) as respuesta:
            return respuesta.status, respuesta.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()


def texto_del_error(cuerpo):
    try:
        return json.loads(cuerpo).get('error', '')
    except Exception:
        return cuerpo[:120].decode('utf-8', 'replace')


def comprobar(nombre, condicion, detalle=''):
    print(f"  {'✓' if condicion else '✗'} {nombre}" + (f'  — {detalle}' if detalle else ''))
    if not condicion:
        FALLOS.append(nombre)


def prueba(nombre, ruta, cuerpo=None, metodo='POST', espera=(200, 201)):
    codigo, respuesta = peticion(metodo, ruta, cuerpo)
    detalle = ''
    if codigo in espera and respuesta[:1] == b'{':
        datos = json.loads(respuesta)
        if 'files' in datos:
            detalle = f"{len(datos['files'])} archivo(s)"
    comprobar(nombre, codigo in espera, detalle or f'{codigo} {texto_del_error(respuesta)[:70]}')


def letras_del_pdf(pdf):
    """Los nombres de las letras incrustadas en un PDF («Inter», «Charis-SIL»…),
    sin PyMuPDF: WeasyPrint las describe dentro de flujos comprimidos, así que se
    descomprimen con zlib y se buscan sus `/BaseFont`, quitando el prefijo del
    subconjunto (`ABCDEF+`)."""
    import re
    import zlib

    trozos = [pdf]
    for flujo in re.findall(rb'stream\r?\n(.*?)\r?\nendstream', pdf, re.S):
        try:
            trozos.append(zlib.decompress(flujo))
        except zlib.error:
            pass
    return sorted({nombre.split(b'+', 1)[-1].decode('latin-1') for trozo in trozos
                   for nombre in re.findall(rb'/BaseFont\s*/([^\s/<>\[\]()]+)', trozo)})


def prueba_letras(nombre, ruta, cuerpo, esperadas):
    """Comprueba las fuentes incrustadas porque WeasyPrint puede sustituir una fuente al generar el PDF."""
    codigo, respuesta = peticion('POST', ruta, cuerpo)
    if codigo not in (200, 201):
        comprobar(nombre, False, f'{codigo} {texto_del_error(respuesta)[:70]}')
        return
    archivo = json.loads(respuesta)['files'][0]['id']
    codigo, pdf = peticion('GET', f'/api/files/{archivo}/download')
    letras = letras_del_pdf(pdf) if codigo == 200 else []
    bien = all(any(letra.startswith(esperada) for letra in letras) for esperada in esperadas)
    comprobar(nombre, bien, ', '.join(letras) or f'{codigo}, sin letras')


def material(carpeta):
    """Fabrica los archivos de prueba: un PDF con todo dentro, una imagen y texto.

    Con PyMuPDF a mano, aquí mismo. Si no está —que es lo normal fuera del
    backend—, se ejecuta **la misma función** dentro de la imagen, que sí lo
    lleva: se manda su propio código fuente. Así esto corre desde cualquier
    sitio que alcance la API y tenga Docker, y lo que se prueba está escrito una
    sola vez.
    """
    try:
        import fitz  # noqa: F401
        from PIL import Image  # noqa: F401
    except ImportError:
        import inspect
        import textwrap

        cuerpo = textwrap.dedent(inspect.getsource(_fabricar).split('\n', 1)[1])
        receta = 'import sys\ncarpeta = sys.argv[1]\n' + cuerpo
        imagen = os.environ.get('IMAGEN', 'merge-pdf-backend')
        hecho = subprocess.run(['docker', 'run', '--rm', '-v', f'{carpeta}:{carpeta}', imagen,
                                'python', '-c', receta, carpeta],
                               capture_output=True, text=True)
        if hecho.returncode != 0:
            raise SystemExit('No se han podido fabricar los archivos de prueba dentro de '
                             f'la imagen «{imagen}»:\n{hecho.stderr[-600:]}')
        return
    _fabricar(carpeta)


def _fabricar(carpeta):
    import fitz
    from PIL import Image

    documento = fitz.open()
    for numero in range(4):
        pagina = documento.new_page()
        pagina.insert_text((72, 100), f'Memoria de ejemplo · página {numero + 1}', fontsize=14)
        pagina.insert_image(fitz.Rect(72, 200, 272, 350),
                            pixmap=fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 300, 220)))
    documento[0].insert_link({'kind': fitz.LINK_GOTO, 'from': fitz.Rect(72, 150, 250, 170), 'page': 3})
    campo = fitz.Widget()
    campo.field_name = 'firmante'
    campo.field_type = fitz.PDF_WIDGET_TYPE_TEXT
    campo.rect = fitz.Rect(72, 400, 300, 425)
    campo.field_value = 'Ana Ejemplo'
    documento[1].add_widget(campo)
    documento.set_toc([[1, 'Inicio', 1], [1, 'Cuentas', 4]])
    documento.set_metadata({'title': 'Memoria de ejemplo', 'author': 'Ana Ejemplo'})
    documento.save(f'{carpeta}/memoria.pdf', deflate=True)
    documento.close()

    # Un documento largo, para poder mirar el progreso de un trabajo mientras
    # corre: con cuatro páginas todo termina antes de la primera consulta.
    largo = fitz.open()
    for numero in range(30):
        pagina = largo.new_page()
        pagina.insert_text((72, 100), f'Página {numero + 1} de treinta', fontsize=16)
        pagina.draw_circle((300, 400), 150, color=(0.2, 0.3, 0.8), fill=(0.9, 0.9, 1))
    largo.save(f'{carpeta}/largo.pdf', deflate=True)
    largo.close()

    # Una página de tamaño cartel: a 150 ppp se pasa del tope de megapíxeles.
    cartel = fitz.open()
    cartel.new_page(width=5000, height=5000).insert_text((100, 100), 'cartel', fontsize=48)
    cartel.save(f'{carpeta}/cartel.pdf')
    cartel.close()

    Image.new('RGB', (900, 700), (140, 170, 210)).save(f'{carpeta}/foto.jpg', quality=90)

    # Un documento con datos personales de mentira, para "Anonimizar PDF". El
    # DNI y el IBAN son válidos —su letra y su dígito de control cuadran—,
    # porque la herramienta los comprueba y uno inventado no se tacharía. La
    # factura sí es inventada a propósito: tiene que sobrevivir.
    datos = fitz.open()
    pagina = datos.new_page()
    pagina.insert_text((72, 100), 'Contrato con Ana Ruiz', fontsize=12)
    pagina.insert_text((72, 130), 'DNI 12345678 Z · Tel 600 123 456', fontsize=12)
    pagina.insert_text((72, 160), 'IBAN ES91 2100 0418 4502 0005 1332', fontsize=12)
    pagina.insert_text((72, 190), 'Correo ana@ejemplo.es · Factura 12345678 A', fontsize=12)
    datos.save(f'{carpeta}/datos.pdf')
    datos.close()

    # Una factura con la tabla dibujada, para "Extraer tablas". Los importes
    # llevan coma decimal porque es lo único que los distingue de una referencia:
    # así se comprueba que llegan al Excel como números y no como texto.
    tabla = fitz.open()
    hoja = tabla.new_page()
    filas = [['Concepto', 'Uds', 'Importe'],
             ['Horas', '12', '540,00'],
             ['Licencia', '1', '1.200,00'],
             ['Total', '', '1.740,00']]
    for i, fila in enumerate(filas):
        x = 60
        for j, celda in enumerate(fila):
            caja = fitz.Rect(x, 100 + i * 24, x + [160, 60, 100][j], 124 + i * 24)
            hoja.draw_rect(caja, color=(0, 0, 0), width=0.7)
            hoja.insert_text((x + 4, 116 + i * 24), celda, fontsize=9)
            x += [160, 60, 100][j]
    tabla.save(f'{carpeta}/tabla.pdf')
    tabla.close()

    # Un QR, para el lector de códigos.
    import segno

    segno.make('WIFI:S:Oficina;T:WPA;P:clave1234;;').save(f'{carpeta}/codigo.png',
                                                          scale=6, border=4)
    with Image.open(f'{carpeta}/codigo.png') as qr, Image.new('RGB', (8000, 5000), 'white') as grande:
        grande.paste(qr, (6500, 3600))
        grande.save(f'{carpeta}/codigo-40mp.png')

    # HEIC, que es lo que sale de un iPhone. Es el único formato de entrada que
    # depende de un plugin de Pillow (`pillow-heif`), así que la única forma de
    # saber que el plugin sigue dentro de la imagen es subir uno de verdad: sin
    # él la subida se rechaza con «formato no admitido» y nada más se entera.
    from pillow_heif import register_heif_opener

    register_heif_opener()
    Image.new('RGB', (640, 480), (200, 120, 60)).save(f'{carpeta}/foto.heic')
    with open(f'{carpeta}/texto.txt', 'w', encoding='utf-8') as fichero:
        fichero.write('Título\n\nPárrafo de prueba con acentos: ñ á é.\n')
    with open(f'{carpeta}/pagina.html', 'w', encoding='utf-8') as fichero:
        fichero.write('<html><body><h1 style="color:#1a56a8">Página</h1><p>Hola, <a href="https://example.com">mundo</a></p>'
                      '<pre style="font-family:monospace">Nota 01</pre></body></html>')
    with open(f'{carpeta}/notas.md', 'w', encoding='utf-8') as fichero:
        fichero.write('# Título\n\nPárrafo **en negrita** y `código`:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n')

    # Una hoja de cálculo y una presentación, para "Documento a PDF": son las
    # que necesitan Calc e Impress, y sin ellos LibreOffice no escribe nada.
    import openpyxl
    import pptx

    libro = openpyxl.Workbook()
    libro.active.append(['Concepto', 'Importe'])
    libro.active.append(['Horas', 540])
    libro.save(f'{carpeta}/cuentas.xlsx')
    presentacion = pptx.Presentation()
    diapositiva = presentacion.slides.add_slide(presentacion.slide_layouts[1])
    diapositiva.shapes.title.text = 'Presentación de ejemplo'
    presentacion.save(f'{carpeta}/charla.pptx')

    # Un correo con un adjunto, para "Correo a PDF".
    from email.message import EmailMessage

    correo = EmailMessage()
    correo['From'] = 'Ana Ejemplo <ana@ejemplo.es>'
    correo['To'] = 'luis@ejemplo.es'
    correo['Subject'] = 'Presupuesto del año'
    correo['Date'] = 'Wed, 23 Sep 2026 10:00:00 +0200'
    correo.set_content('Hola,\nva el presupuesto.')
    correo.add_attachment(b'%PDF-1.4', maintype='application', subtype='pdf',
                          filename='presupuesto.pdf')
    with open(f'{carpeta}/correo.eml', 'wb') as fichero:
        fichero.write(bytes(correo))

    # Un EPUB mínimo, escrito aquí con zipfile para no depender del escritor de
    # EPUB del backend, que es justo una de las cosas que se prueban.
    import zipfile
    with zipfile.ZipFile(f'{carpeta}/libro.epub', 'w', zipfile.ZIP_DEFLATED) as libro:
        libro.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
        libro.writestr('META-INF/container.xml',
                       '<?xml version="1.0"?><container version="1.0" '
                       'xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
                       '<rootfile full-path="libro.opf" media-type="application/oebps-package+xml"/>'
                       '</rootfiles></container>')
        libro.writestr('libro.opf',
                       '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" '
                       'unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
                       '<dc:identifier id="id">barrido</dc:identifier><dc:title>Libro de prueba</dc:title>'
                       '<dc:language>es</dc:language></metadata><manifest>'
                       '<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>'
                       '<spine><itemref idref="c1"/></spine></package>')
        libro.writestr('c1.xhtml',
                       '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Uno</title>'
                       '</head><body><h1>Capítulo uno</h1>' + '<p>Érase una vez un libro de prueba.</p>' * 40
                       + '</body></html>')


def subir(ruta):
    codigo, cuerpo = peticion('POST', '/api/files', archivo=ruta)
    if codigo != 201:
        raise SystemExit(f'No se ha podido subir {ruta}: {codigo} {texto_del_error(cuerpo)}')
    return json.loads(cuerpo)['files'][0]['id']


def _salida_de_paridad(herramienta, nombres, opciones):
    rutas = [CORPUS_PARIDAD / nombre for nombre in nombres]
    archivos = [(ruta, subir(ruta)) for ruta in rutas]
    estado, cuerpo = peticion('POST', '/api/tools/' + herramienta,
                              {'file_ids': [identificador for _, identificador in archivos], **opciones})
    if estado != 201:
        raise ValueError(f'HTTP {estado}. {texto_del_error(cuerpo)}')
    datos = json.loads(cuerpo)
    if len(datos['files']) != 1:
        raise ValueError(f"Se esperaba una salida y se recibieron {len(datos['files'])}.")
    estado, contenido = peticion('GET', f"/api/files/{datos['files'][0]['id']}/download")
    if estado != 200:
        raise ValueError(f'La descarga devolvió HTTP {estado}.')
    for ruta, identificador in archivos:
        estado, original = peticion('GET', f'/api/files/{identificador}/download')
        if estado != 200 or original != ruta.read_bytes():
            raise ValueError(f'El original {ruta.name} dejó de estar disponible o cambió.')
    return datos, contenido


def comprobar_lotes(carpeta):
    """Un lote cuyo segundo archivo falla no puede tocar los originales ni dejar
    una salida a medias ocupando cuota, y al cambiar ese archivo tiene que salir."""
    imagen = (CORPUS_PARIDAD / 'imagen-300-ppp.png').read_bytes()
    casos = [('convertir-imagen', 'png', imagen), ('comprimir-imagen', 'png', imagen), ('efecto-escaner', 'png', imagen),
             ('html-a-pdf', 'html', b'<h1>Informe de prueba</h1>'), ('markdown-a-pdf', 'md', b'# Informe de prueba')]

    def guardar(nombre, contenido):
        ruta = Path(carpeta) / nombre
        ruta.write_bytes(contenido)
        return subir(str(ruta))

    def usado():
        codigo, cuerpo = peticion('GET', '/api/session/uso')
        return json.loads(cuerpo)['usado'] if codigo == 200 else None

    for herramienta, extension, bueno in casos:
        malo = bueno[:32] if extension == 'png' else b'  \n'
        ruta = f'/api/tools/{herramienta}'
        primero = guardar(f'primero.{extension}', bueno)
        incompleto = guardar(f'incompleto.{extension}', malo)
        antes = usado()
        codigo, cuerpo = peticion('POST', ruta, {'file_ids': [primero, incompleto]})
        originales = [peticion('GET', f'/api/files/{i}/download') for i in (primero, incompleto)]
        comprobar(f'{herramienta}: un archivo malo no toca los originales ni la cuota',
                  codigo == 422 and f'incompleto.{extension}' in texto_del_error(cuerpo)
                  and originales == [(200, bueno), (200, malo)] and antes is not None and usado() == antes,
                  f'{codigo} {texto_del_error(cuerpo)[:70]}')
        codigo, cuerpo = peticion('POST', ruta, {'file_ids': [primero, guardar(f'segundo.{extension}', bueno)]})
        nombres = [archivo['name'] for archivo in json.loads(cuerpo)['files']] if codigo == 201 else []
        comprobar(f'{herramienta}: al cambiarlo, el lote sale entero y en orden',
                  len(nombres) == 2 and nombres[0].startswith('primero') and nombres[1].startswith('segundo'),
                  ', '.join(nombres) or f'{codigo} {texto_del_error(cuerpo)[:70]}')


def comprobar_paridad():
    import fitz
    from openpyxl import load_workbook
    from PIL import Image

    def organizar():
        _, contenido = _salida_de_paridad('organizar-pdf', ['organizar-referencia.pdf'], {
            'paginas': [{'numero': 3, 'rotacion': 90}, {'numero': 1}, {'numero': 5}],
        })
        with fitz.open(stream=contenido, filetype='pdf') as pdf:
            comprobar('Organizar conserva orden y giro',
                      [(p.get_text().splitlines()[0], p.rotation) for p in pdf]
                      == [('Hoja 3', 180), ('Hoja 1', 0), ('Hoja 5', 0)])
            indice = pdf.get_toc(simple=False)
            comprobar('Organizar conserva el grupo plegado y el marcador hijo',
                      [entrada[:3] for entrada in indice[:2]]
                      == [[1, 'Grupo plegado', -1], [2, 'Sección retenida', 1]]
                      and indice[0][3]['collapse'], str([entrada[:3] for entrada in indice[:2]]))
            comprobar('Organizar conserva enlaces y valores de formulario',
                      len(pdf[0].get_links()) == 1 and len(pdf[1].get_links()) == 4
                      and [(w.field_name, w.field_value) for p in pdf for w in p.widgets()]
                      == [('grupo.activo', 'Valor retenido'), ('portada', 'Original')])

    def comparar():
        datos, contenido = _salida_de_paridad(
            'comparar-pdf', ['comparar-cabecera-antes.pdf', 'comparar-cabecera-despues.pdf'], {})
        esperado = {'identicos': False, 'iguales': 2, 'cambiadas': 1, 'anadidas': 1, 'quitadas': 0, 'diferencias': 1}
        comprobar('Comparar alinea escaneos con la misma cabecera', datos['comparacion'] == esperado,
                  str(datos['comparacion']))
        with fitz.open(stream=contenido, filetype='pdf') as pdf:
            texto = ' '.join(pdf[0].get_text().split())
            comprobar('Comparar señala la inserción y la edición en el informe descargado',
                      pdf.page_count == 3 and 'Página 1 · añadida' in texto and 'Página 2 · cambiada' in texto)

    def color():
        _, png = _salida_de_paridad('convertir-imagen', ['imagen-display-p3.tiff'], {'formato': 'PNG'})
        with Image.open(io.BytesIO(png)) as imagen:
            comprobar('Convertir normaliza Display P3 y conserva alfa',
                      imagen.size == (120, 80) and imagen.getpixel((30, 40)) == (217, 56, 0, 255)
                      and imagen.getpixel((90, 40)) == (56, 142, 108, 128),
                      str([imagen.getpixel((30, 40)), imagen.getpixel((90, 40))]))
        _, contenido = _salida_de_paridad('imagen-a-pdf', ['imagen-display-p3.png', 'imagen-display-p3.tiff'],
                                         {'pagina': 'ajustada', 'calidad': 100})
        with fitz.open(stream=contenido, filetype='pdf') as pdf:
            medidas = [(p.rect.width, p.rect.height) for p in pdf]
            comprobar('Imagen a PDF conserva el tamaño físico de PNG y TIFF',
                      len(medidas) == 2 and all(abs(a - 72) <= 0.01 and abs(b - 48) <= 0.01 for a, b in medidas),
                      str(medidas))
            pixeles = []
            for pagina in pdf:
                mapa = pagina.get_pixmap(matrix=fitz.Matrix(2, 2))
                pixeles.extend([mapa.pixel(36, 48), mapa.pixel(108, 48)])
            esperado = [(217, 56, 0), (155, 198, 181)] * 2
            comprobar('Imagen a PDF reproduce el color y compone el alfa sobre blanco',
                      len(pixeles) == len(esperado)
                      and all(abs(a - b) <= 3 for real, ref in zip(pixeles, esperado) for a, b in zip(real, ref)),
                      str(pixeles))

    def tablas():
        nombres = ['tablas-precision-referencia.pdf']
        esperado = json.loads((CORPUS_PARIDAD / 'tablas-precision-esperado.json').read_text(encoding='utf-8'))
        _, contenido = _salida_de_paridad('extraer-tablas', nombres, {'formato': 'json'})
        comprobar('Extraer tablas conserva los decimales y sus tipos en JSON', json.loads(contenido) == esperado)
        _, contenido = _salida_de_paridad('extraer-tablas', nombres, {'formato': 'xlsx'})
        libro = load_workbook(io.BytesIO(contenido), read_only=True)
        try:
            celdas = [(celda.value, celda.data_type) for celda, in libro.active.iter_rows(min_col=2, max_col=2)]
            valores = [(valor, 's' if isinstance(valor, str) else 'n') for _, valor in esperado['tablas'][0]['filas']]
            comprobar('Extraer tablas conserva los decimales y sus tipos en Excel',
                      libro.sheetnames == ['Página 1'] and celdas == valores)
        finally:
            libro.close()

    try:
        for nombre, revisar in [('Organizar PDF', organizar), ('Comparar PDF', comparar),
                                ('Color de imágenes', color), ('Extraer tablas', tablas)]:
            try:
                revisar()
            except (SystemExit, OSError, RuntimeError, ValueError, KeyError, IndexError) as error:
                comprobar(nombre, False, str(error))
        with tempfile.TemporaryDirectory(prefix='barrido-') as carpeta:
            comprobar_lotes(carpeta)
    finally:
        codigo, _ = peticion('DELETE', '/api/session')
        comprobar('Se vació la sesión del barrido', codigo in (200, 204), f'HTTP {codigo}')
    return int(bool(FALLOS))


def main():
    argumentos = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    argumentos.add_argument('--paridad', action='store_true', help='verifica el contenido de las muestras compartidas')
    if argumentos.parse_args().paridad:
        return comprobar_paridad()
    with tempfile.TemporaryDirectory(prefix='barrido-') as carpeta:
        return barrer(carpeta)


def barrer(carpeta):
    material(carpeta)
    pdf, pdf2 = subir(f'{carpeta}/memoria.pdf'), subir(f'{carpeta}/memoria.pdf')
    largo = subir(f'{carpeta}/largo.pdf')
    cartel = subir(f'{carpeta}/cartel.pdf')
    foto = subir(f'{carpeta}/foto.jpg')
    heic = subir(f'{carpeta}/foto.heic')
    personales = subir(f'{carpeta}/datos.pdf')
    conTabla = subir(f'{carpeta}/tabla.pdf')
    codigo = subir(f'{carpeta}/codigo.png')
    txt = subir(f'{carpeta}/texto.txt')
    md = subir(f'{carpeta}/notas.md')
    html = subir(f'{carpeta}/pagina.html')
    xlsx = subir(f'{carpeta}/cuentas.xlsx')
    pptx_ = subir(f'{carpeta}/charla.pptx')
    eml = subir(f'{carpeta}/correo.eml')
    epub = subir(f'{carpeta}/libro.epub')

    print('\n=== PDF ===')
    prueba('unir-pdf', '/api/tools/unir-pdf', {'file_ids': [pdf, pdf2]})
    prueba('dividir-pdf', '/api/tools/dividir-pdf',
           {'file_ids': [pdf], 'modo': 'unico', 'paginas': '1,4'})
    prueba('organizar-pdf', '/api/tools/organizar-pdf',
           {'file_ids': [pdf], 'paginas': [{'numero': 4, 'rotacion': 90}, {'numero': 1, 'rotacion': 0}]})
    prueba('pdf-a-imagen', '/api/tools/pdf-a-imagen',
           {'file_ids': [pdf], 'formato': 'JPEG', 'ppp': 96, 'calidad': 85})
    prueba('pdf-a-imagen/formatos', '/api/tools/pdf-a-imagen/formatos', metodo='GET')
    prueba('comprimir-pdf', '/api/tools/comprimir-pdf',
           {'file_ids': [pdf], 'nivel': 'media', 'web': True})
    prueba('comprimir-pdf (tamaño)', '/api/tools/comprimir-pdf',
           {'file_ids': [pdf], 'objetivo_mb': 0.01})
    prueba('comprimir-pdf/minimo', '/api/tools/comprimir-pdf/minimo', {'file_ids': [pdf]})
    prueba('pdf-a-grises', '/api/tools/pdf-a-grises', {'file_ids': [pdf]})
    prueba('comparar-pdf', '/api/tools/comparar-pdf', {'file_ids': [pdf, pdf2]})
    prueba('aplanar-pdf', '/api/tools/aplanar-pdf',
           {'file_ids': [pdf], 'campos': True, 'anotaciones': True})
    prueba('proteger-pdf', '/api/tools/proteger-pdf',
           {'file_ids': [pdf], 'accion': 'proteger', 'password': 'clave1234', 'password_actual': ''})
    prueba('marca-de-tiempo (visible)', '/api/tools/marca-de-tiempo',
           {'file_ids': [pdf], 'modo': 'visible', 'fecha': '2026-10-08T12:00:00+02:00'})
    prueba('marca-de-tiempo/previsualizar', '/api/tools/marca-de-tiempo/previsualizar',
           {'file_ids': [pdf], 'modo': 'visible', 'fecha': '2026-10-08T12:00:00+02:00'})
    prueba('numerar-paginas', '/api/tools/numerar-paginas', {'file_ids': [pdf]})
    prueba('numerar/previsualizar', '/api/tools/numerar-paginas/previsualizar',
           {'file_ids': [pdf], 'pagina': 1})
    prueba('marca-de-agua', '/api/tools/marca-de-agua',
           {'file_ids': [pdf], 'modo': 'texto', 'texto': 'BORRADOR'})
    prueba('marca/previsualizar', '/api/tools/marca-de-agua/previsualizar',
           {'file_ids': [pdf], 'modo': 'texto', 'texto': 'X', 'pagina': 1})
    prueba('extraer-imagenes', '/api/tools/extraer-imagenes', {'file_ids': [pdf]})
    prueba('anonimizar/inspec', '/api/tools/anonimizar-pdf/inspeccionar',
           {'file_ids': [personales], 'tipos': ['dni', 'telefono', 'iban', 'correo']})
    # El probador del constructor de expresiones: no lleva archivo y va por la
    # lista de rutas ligeras de nginx.
    prueba('anonimizar/probar', '/api/tools/anonimizar-pdf/probar',
           {'patron': r'EXP-\d{4}', 'texto': 'Ver EXP-2026\nnada'})
    prueba('anonimizar-pdf', '/api/tools/anonimizar-pdf',
           {'file_ids': [personales], 'tipos': ['dni', 'telefono', 'iban', 'correo']})
    # PDF/A: Ghostscript de verdad, que es lo que los tests no pueden tocar. El
    # documento usa Helvetica sin incrustar, así que comprueba lo que importa:
    # que la conversión meta la fuente dentro.
    prueba('pdf-a-pdfa', '/api/tools/pdf-a-pdfa', {'file_ids': [personales], 'perfil': '2b'})
    prueba('ocr-pdf', '/api/tools/ocr-pdf', {'file_ids': [pdf], 'idioma': 'spa'})
    prueba('visor/guardar', '/api/tools/visor/guardar',
           {'file_ids': [pdf],
            'subrayados': [{'pagina': 1, 'color': 'amarillo', 'rects': [[0.1, 0.1, 0.5, 0.15]]}]})
    prueba('files/paginas', f'/api/files/{pdf}/paginas', metodo='GET')

    print('\n=== Firma ===')
    prueba('crear-certificado', '/api/tools/crear-certificado',
           {'nombre': 'Ana Ejemplo', 'contrasena': 'clave1234', 'dias': 365})
    prueba('comprobar-firmas', '/api/tools/comprobar-firmas/inspeccionar', {'file_ids': [pdf]})

    print('\n=== Imágenes ===')
    prueba('comprimir-imagen', '/api/tools/comprimir-imagen',
           {'file_ids': [foto], 'calidad': 75, 'lado_maximo': 0})
    prueba('comprimir-imagen (tamaño)', '/api/tools/comprimir-imagen',
           {'file_ids': [foto], 'objetivo_kb': 5})
    prueba('convertir-imagen', '/api/tools/convertir-imagen', {'file_ids': [foto], 'formato': 'PNG'})
    prueba('convertir-imagen (HEIC)', '/api/tools/convertir-imagen',
           {'file_ids': [heic], 'formato': 'JPEG'})
    prueba('convertir/formatos', '/api/tools/convertir-imagen/formatos', metodo='GET')
    prueba('imagen-a-pdf', '/api/tools/imagen-a-pdf', {'file_ids': [foto]})
    prueba('generar-qr', '/api/tools/generar-qr', {'tipo': 'texto', 'texto': 'hola', 'formato': 'png'})
    prueba('leer-codigo', '/api/tools/leer-codigo/inspeccionar', {'file_ids': [codigo]})
    foto_grande = {'file_ids': [subir(f'{carpeta}/codigo-40mp.png')]}
    estado, cuerpo = peticion('POST', '/api/tools/leer-codigo/inspeccionar', foto_grande)
    leidos = json.loads(cuerpo)['informes'][0]['codigos'] if estado == 200 else []
    comprobar('leer-codigo a 40 MP', any(c['clase'] == 'wifi' for c in leidos),
              f'{estado}, {len(leidos)} código(s)')
    prueba('editar-imagen/prev a 40 MP', '/api/tools/editar-imagen/previsualizar', foto_grande)
    prueba('efecto-escaner/prev a 40 MP', '/api/tools/efecto-escaner/previsualizar', foto_grande)
    prueba('firmar/prev a 40 MP', '/api/tools/firmar/previsualizar', foto_grande)
    prueba('firmar/preparar a 40 MP', '/api/tools/firmar/preparar', {'firma_id': foto_grande['file_ids'][0]})
    prueba('firmar con dos firmas', '/api/tools/firmar', {'file_ids': [pdf], 'firmas': [
        {'firma_id': codigo, 'x': .3}, {'firma_id': foto_grande['file_ids'][0], 'x': .7, 'todas': True}]})
    prueba('efecto-escaner', '/api/tools/efecto-escaner',
           {'file_ids': [foto], 'modo': 'blanco-y-negro', 'intensidad': 50})
    prueba('efecto-escaner/prev', '/api/tools/efecto-escaner/previsualizar',
           {'file_ids': [foto], 'modo': 'gris'})
    prueba('editar-imagen', '/api/tools/editar-imagen',
           {'file_ids': [foto], 'recorte': {'x': 0.1, 'y': 0.1, 'ancho': 0.5, 'alto': 0.5},
            'giro': 90, 'lado_maximo': 400})

    print('\n=== Documentos ===')
    prueba('extraer-tablas/inspec', '/api/tools/extraer-tablas/inspeccionar',
           {'file_ids': [conTabla]})
    for formato in ['xlsx', 'csv', 'json', 'markdown']:
        prueba(f'extraer-tablas ({formato})', '/api/tools/extraer-tablas',
               {'file_ids': [conTabla], 'formato': formato})
    prueba('limpiar-metadatos/inspec', '/api/tools/limpiar-metadatos/inspeccionar', {'file_ids': [pdf]})
    prueba('limpiar-metadatos', '/api/tools/limpiar-metadatos',
           {'file_ids': [pdf], 'seleccion': {pdf: ['author']},
            'cambios': {pdf: {'title': 'Título nuevo'}}})
    prueba('a-markdown', '/api/tools/a-markdown', {'file_ids': [pdf]})
    prueba('markdown-a-pdf', '/api/tools/markdown-a-pdf', {'file_ids': [md]})
    for familia, esperada in (('sans', 'Inter'), ('serif', 'Charis-SIL')):
        prueba_letras(f'markdown-a-pdf (letra {familia})', '/api/tools/markdown-a-pdf',
                      {'file_ids': [md], 'familia': familia}, (esperada, 'DejaVu-Sans-Mono'))
    prueba_letras('html-a-pdf (letra monoespaciada)', '/api/tools/html-a-pdf',
                  {'file_ids': [html], 'pagina': 'carta', 'margen': 0}, ('DejaVu-Sans-Mono',))
    prueba('visor-markdown', '/api/tools/visor-markdown/previsualizar', {'file_ids': [md]})
    prueba('visor-markdown (texto)', '/api/tools/visor-markdown/previsualizar',
           {'texto': '# Hola\n\n- [x] listo\n\n| a | b |\n|---|--:|\n| x | 1,50 € |'})
    prueba('documento-a-pdf', '/api/tools/documento-a-pdf', {'file_ids': [txt]})
    prueba('documento-a-pdf (Excel y PowerPoint)', '/api/tools/documento-a-pdf',
           {'file_ids': [xlsx, pptx_]})
    prueba('a-markdown (correo)', '/api/tools/a-markdown', {'file_ids': [eml]})
    prueba('correo-a-pdf', '/api/tools/correo-a-pdf', {'file_ids': [eml]})
    prueba('pdf-a-word', '/api/tools/pdf-a-word', {'file_ids': [pdf]})
    prueba('epub-a-pdf', '/api/tools/epub-a-pdf', {'file_ids': [epub], 'pagina': 'a5'})
    prueba('pdf-a-epub/inspec', '/api/tools/pdf-a-epub/inspeccionar', {'file_ids': [pdf]})
    prueba('pdf-a-epub', '/api/tools/pdf-a-epub', {'file_ids': [pdf], 'titulo': 'Memoria'})

    print('\n=== Lo que tiene que fallar ===')
    codigo, cuerpo = peticion('POST', '/api/tools/pdf-a-imagen',
                              {'file_ids': [cartel], 'formato': 'PNG', 'ppp': 150, 'calidad': 95})
    comprobar('una página imposible se rechaza con 413 y sus medidas',
              codigo == 413 and 'megapíxeles' in texto_del_error(cuerpo),
              f'{codigo} {texto_del_error(cuerpo)[:80]}')

    ruta_mentira = f'{carpeta}/mentira.pdf'
    with open(ruta_mentira, 'wb') as fichero:
        fichero.write(b'\xff\xd8\xff\xe0' + b'x' * 200)
    codigo, cuerpo = peticion('POST', '/api/files', archivo=ruta_mentira)
    comprobar('un JPEG disfrazado de PDF se rechaza al subirlo',
              codigo == 400 and 'JPEG' in texto_del_error(cuerpo),
              f'{codigo} {texto_del_error(cuerpo)[:80]}')

    print('\n=== Progreso y cancelación ===')
    progreso_y_cancelacion(largo)

    print('\n=== Cuota ===')
    codigo, cuerpo = peticion('GET', '/api/session/uso')
    datos = json.loads(cuerpo) if codigo == 200 else {}
    comprobar('la sesión sabe lo que ocupa',
              codigo == 200 and datos.get('usado', 0) > 0 and datos.get('tope', 0) > 0,
              f"{datos.get('usado', 0) // 1024} kB de {datos.get('tope', 0) // 1024 // 1024} MB")

    print('\n=== Lotes con un archivo malo ===')
    comprobar_lotes(carpeta)

    peticion('DELETE', '/api/session')
    print()
    if FALLOS:
        print(f'{len(FALLOS)} FALLOS: ' + ', '.join(FALLOS))
        return 1
    print('Todo responde.')
    return 0


def progreso_y_cancelacion(largo):
    """Lo único que prueba la cadena entera, y sólo se puede probar en marcha.

    El progreso lo escribe `pesados` en el volumen y lo lee `web`: si el volumen
    no estuviera compartido, si nginx mandara `/api/progreso` al servicio que
    trabaja —que está ocupado justo con lo que se pregunta— o si el registro no
    se borrara al acabar, todo lo demás seguiría pasando y esto no.
    """
    trabajo = uuid.uuid4().hex
    resultado = {}

    def trabajar():
        resultado['codigo'], resultado['cuerpo'] = peticion(
            'POST', '/api/tools/pdf-a-imagen',
            {'file_ids': [largo], 'formato': 'PNG', 'ppp': 200},
            cabeceras={'X-Trabajo-Id': trabajo})

    hilo = threading.Thread(target=trabajar)
    hilo.start()

    partes = []
    while hilo.is_alive() and len(partes) < 200:
        codigo, cuerpo = peticion('GET', f'/api/progreso/{trabajo}')
        if codigo == 200:
            estado = json.loads(cuerpo).get('estado')
            if estado:
                partes.append(estado)
        time.sleep(0.1)
    hilo.join()

    comprobar('el trabajo termina bien mientras se le pregunta', resultado.get('codigo') == 201,
              f"{resultado.get('codigo')}")
    comprobar('otro servicio ve por dónde va el trabajo', bool(partes),
              f"{len(partes)} partes, última etapa: {partes[-1]['etapa'] if partes else '—'}")
    if partes:
        avanzados = [p for p in partes if p.get('hechos', 0) > 0]
        comprobar('el parte cuenta pasos de verdad', bool(avanzados),
                  f"{partes[-1].get('hechos')} de {partes[-1].get('total')}")
        comprobar('el parte avanza mientras dura', avanzados[-1]['hechos'] > avanzados[0]['hechos']
                  if len(avanzados) > 1 else False,
                  ' → '.join(str(p['hechos']) for p in partes))

    codigo, cuerpo = peticion('GET', f'/api/progreso/{trabajo}')
    comprobar('al terminar no queda rastro del trabajo',
              codigo == 200 and json.loads(cuerpo).get('estado') is None)

    # Y ahora el mismo trabajo, pero cancelado antes de empezar: tiene que
    # contestar 409 en vez de ponerse a rasterizar trescientas páginas.
    otro = uuid.uuid4().hex
    codigo, _ = peticion('POST', f'/api/progreso/{otro}/cancelar')
    comprobar('se puede pedir la cancelación', codigo == 204, str(codigo))
    empezado = time.monotonic()
    codigo, cuerpo = peticion('POST', '/api/tools/pdf-a-imagen',
                              {'file_ids': [largo], 'formato': 'PNG', 'ppp': 300},
                              cabeceras={'X-Trabajo-Id': otro})
    comprobar('un trabajo cancelado se para y lo dice', codigo == 409,
              f'{codigo} en {time.monotonic() - empezado:.1f} s')


if __name__ == '__main__':
    sys.exit(main())
