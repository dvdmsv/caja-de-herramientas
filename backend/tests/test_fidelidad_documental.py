"""Regresiones de exportación verificadas después de reabrir el archivo final."""
import io
from base64 import b64encode
from pathlib import Path
from random import Random

import fitz
import pikepdf
import pytest
from PIL import Image

from tests.conftest import SESION, subida


@pytest.fixture
def cliente(entorno):
    entorno()
    import app
    return app.create_app('pesados').test_client()


def subir(datos, nombre='documento.pdf'):
    from storage import storage
    return storage.save_upload(SESION, subida(datos, nombre)).id


def ejecutar(cliente, herramienta, ids, **opciones):
    return cliente.post('/api/tools/' + herramienta, headers={'X-Session-Id': SESION},
                        json={'file_ids': ids, **opciones})


def resultado(respuesta):
    from storage import storage
    assert respuesta.status_code == 201, respuesta.get_json()
    return storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])


def png(imagen):
    datos = io.BytesIO()
    imagen.save(datos, 'PNG')
    return datos.getvalue()


def test_imagen_a_pdf_usa_el_tamano_fisico_de_la_muestra_de_300_ppp(cliente):
    imagen = Path(__file__).resolve().parents[2] / 'docs/paridad/imagen-300-ppp.png'
    ident = subir(imagen.read_bytes(), imagen.name)
    salida = resultado(ejecutar(cliente, 'imagen-a-pdf', [ident], pagina='ajustada'))
    with fitz.open(salida) as documento:
        assert documento[0].rect.width == pytest.approx(72, abs=0.01)
        assert documento[0].rect.height == pytest.approx(36, abs=0.01)


def test_imagen_a_pdf_respeta_ppp_orientacion_alfa_y_primera_pagina(cliente):
    corpus = Path(__file__).resolve().parents[2] / 'docs/paridad'
    giro = [(20, 20, 230), (230, 20, 20), (230, 220, 20), (20, 220, 20)]
    alfa = [(242, 137, 137), (20, 220, 20), (137, 137, 242), (230, 220, 20)]
    alfa_girado = [alfa[2], alfa[0], alfa[3], alfa[1]]
    casos = [
        ('imagen-ppp-exif.jpg', 300.5, (60, 120), giro),
        ('imagen-ppp-fraccionarios.tiff', 257.81, (60, 120), giro),
        ('bigtiff-teselas.tiff', 308.61, (29, 35), giro),
        ('bigtiff-franjas.tiff', 300.5, (35, 29), alfa),
        ('tiff-planar-teselas.tiff', 311.5, (29, 35), alfa_girado),
        ('tiff-planar-franjas.tiff', 311.5, (35, 29), alfa),
    ]
    ids = [subir((corpus / nombre).read_bytes(), nombre) for nombre, *_ in casos]
    salida = resultado(ejecutar(cliente, 'imagen-a-pdf', ids, pagina='ajustada', calidad=100))
    with fitz.open(salida) as documento:
        assert documento.page_count == len(casos)
        for pagina, (_, ppp, (ancho, alto), colores) in zip(documento, casos):
            assert pagina.rect.width == pytest.approx(ancho * 72 / ppp, abs=0.001)
            assert pagina.rect.height == pytest.approx(alto * 72 / ppp, abs=0.001)
            mapa = pagina.get_pixmap(matrix=fitz.Matrix(4, 4))
            cuadrantes = [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)]
            for (x, y), color in zip(cuadrantes, colores):
                pixel = mapa.pixel(round(x * mapa.width), round(y * mapa.height))
                assert pixel == pytest.approx(color, abs=12)


def test_imagen_a_pdf_rechaza_tiff_con_tesela_sin_datos(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/tiff-teselas-vacias.tiff'
    assert ejecutar(cliente, 'imagen-a-pdf', [subir(muestra.read_bytes(), muestra.name)]).status_code == 422


@pytest.mark.parametrize(('extension', 'herramienta', 'opciones'), [
    ('png', 'convertir-imagen', {'formato': 'PNG'}),
    ('tiff', 'convertir-imagen', {'formato': 'PNG'}),
    ('png', 'comprimir-imagen', {'calidad': 95}),
    ('png', 'editar-imagen', {}),
    ('png', 'imagen-a-pdf', {'pagina': 'ajustada', 'calidad': 100}),
    ('tiff', 'imagen-a-pdf', {'pagina': 'ajustada', 'calidad': 100}),
])
def test_conserva_los_colores_display_p3_al_exportar(cliente, extension, herramienta, opciones):
    muestra = Path(__file__).resolve().parents[2] / f'docs/paridad/imagen-display-p3.{extension}'
    salida = resultado(ejecutar(cliente, herramienta, [subir(muestra.read_bytes(), muestra.name)], **opciones))
    if herramienta == 'imagen-a-pdf':
        with fitz.open(salida) as pdf:
            assert tuple(pdf[0].rect)[2:] == pytest.approx((72, 48), abs=0.01)
            pagina = pdf[0].get_pixmap(matrix=fitz.Matrix(2, 2))
            assert pagina.pixel(36, 48) == pytest.approx((217, 56, 0), abs=3)
            assert pagina.pixel(108, 48) == pytest.approx((155, 198, 181), abs=3)
    else:
        with Image.open(salida) as imagen:
            assert imagen.size == (120, 80)
            assert imagen.getpixel((30, 40)) == (217, 56, 0, 255)
            assert imagen.getpixel((90, 40)) == (56, 142, 108, 128)
            assert not imagen.info.get('icc_profile')


def test_markdown_repite_en_el_pie_el_titulo_que_corresponde_a_cada_pagina(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/pie-referencia.md'
    salida = resultado(ejecutar(cliente, 'markdown-a-pdf', [subir(muestra.read_bytes(), muestra.name)]))
    titulos = ['Primer título', 'Último en la primera página', 'Capítulo de prueba — Καλημέρα']
    with fitz.open(salida) as documento:
        assert documento.page_count == 3
        for i, (pagina, titulo) in enumerate(zip(documento, titulos), start=1):
            pie, = [caja for caja in pagina.search_for(titulo) if caja.y0 > 790]
            assert pie.x0 == pytest.approx(56.7, abs=0.5)
            assert pagina.search_for(f'Página {i} de 3')[0].y0 > 790


def test_markdown_a_pdf_conserva_el_color_del_codigo_seleccionable(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/resaltado-referencia.md'
    salida = resultado(ejecutar(cliente, 'markdown-a-pdf', [subir(muestra.read_bytes(), muestra.name)]))
    with fitz.open(salida) as documento:
        pagina = documento[0]
        tramos = {tramo['text'].strip(): tramo['color'] for bloque in pagina.get_text('dict')['blocks']
                  if bloque['type'] == 0 for linea in bloque['lines'] for tramo in linea['spans']}
        assert tramos['def'] == 0x007020
        assert tramos['"á"'] == 0x4070A0
        assert '<span>tal & cual</span>' in pagina.get_text()


def test_markdown_a_pdf_renderiza_una_ilustracion_grande_y_su_ancla(cliente):
    dimensiones = (1200, 680)
    with Image.frombytes('RGB', dimensiones, Random(1744).randbytes(1200 * 680 * 3)) as foto:
        imagen = b64encode(png(foto)).decode('ascii')
    contexto = '\n\n'.join(f'Línea de contexto {n}.' for n in range(1, 9))
    texto = (f'# Memoria ilustrada\n\n[Ir al detalle](#detalle)\n\n{contexto}\n\n'
             '<h2 id="detalle">Detalle de la ilustración</h2>\n\n'
             '![Fotografía de referencia][imagen]\n\n'
             f'[imagen]: data:image/png;base64,{imagen}\n')
    assert len(texto) > 2_000_000
    ruta = resultado(ejecutar(cliente, 'markdown-a-pdf', [subir(texto.encode(), 'ilustrado.md')]))
    with fitz.open(ruta) as documento, pikepdf.open(ruta) as pdf:
        assert documento.page_count == 1
        pagina = documento[0]
        imagen, = pagina.get_image_info()
        assert (imagen['width'], imagen['height']) == dimensiones
        enlace, = pdf.pages[0].obj['/Annots']
        nombre, destino = pdf.Root['/Names']['/Dests']['/Names']
        assert str(enlace['/Dest']) == str(nombre) == 'detalle'
        altura = pagina.search_for('Detalle de la ilustración')[0].y0
        assert pagina.rect.height - float(destino[3]) == pytest.approx(altura, abs=20)


def test_markdown_a_pdf_conserva_los_svg_como_vectores(cliente):
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/markdown-svg-referencia.md'
    ruta = resultado(ejecutar(cliente, 'markdown-a-pdf', [subir(muestra.read_bytes(), muestra.name)]))
    with fitz.open(ruta) as documento:
        pagina = documento[0]
        assert pagina.get_image_info() == []
        rectangulos = [dibujo['rect'] for dibujo in pagina.get_drawings()
                       if dibujo['fill'] and tuple(round(c * 255) for c in dibujo['fill']) == (40, 124, 86)]
        assert len(rectangulos) == 3
        for rectangulo, tamano in zip(rectangulos, ((90, 45), (90, 45), (60, 30)), strict=True):
            assert (rectangulo.width, rectangulo.height) == pytest.approx(tamano, abs=0.1)


@pytest.mark.parametrize('escaneado', [False, True])
def test_anonimizado_identifica_imagenes_sin_texto(cliente, escaneado):
    with fitz.open() as doc:
        doc.new_page().insert_text((50, 80), 'ana@example.org')
        if escaneado:
            imagen = doc[0].get_pixmap().tobytes('png')
            p = doc.new_page()
            p.insert_image(p.rect, stream=imagen)
        doc.new_page()  # Una página en blanco no necesita OCR.
        ident = subir(doc.tobytes())
    for slug in ['anonimizar-pdf/inspeccionar', 'anonimizar-pdf']:
        r = ejecutar(cliente, slug, [ident], tipos=['correo'])
        assert r.status_code in (200, 201)
        assert r.json['paginas_sin_capa'] == ([2] if escaneado else [])


def test_firma_conserva_posicion_y_orientacion_en_paginas_mixtas(cliente):
    with fitz.open() as doc:
        for i, giro in enumerate([0, 90, 180, 270]):
            doc.new_page(width=200 + i * 20, height=400).set_rotation(giro)
        ident = subir(doc.tobytes())
    firma = Image.new('RGB', (40, 12), 'red')
    firma.paste((0, 0, 255), (20, 0, 40, 12))
    sello = subir(png(firma), 'firma.png')
    r = ejecutar(cliente, 'firmar', [ident], firma_id=sello, todas=True, x=.8, y=.5, ancho=.2)
    with fitz.open(resultado(r)) as doc:
        for p in doc:
            mapa = p.get_pixmap()
            for x, esperado in [(.75, (255, 0, 0)), (.85, (0, 0, 255))]:
                assert mapa.pixel(round(x * mapa.width), round(.5 * mapa.height)) == esperado


def test_firma_gira_90_grados_en_una_pagina_ya_girada(cliente):
    with fitz.open() as doc:
        pagina = doc.new_page(width=300, height=400)
        pagina.insert_text((20, 45), 'Texto que permanece')
        pagina.set_rotation(90)
        ident = subir(doc.tobytes())
    sello = subir(png(Image.new('RGB', (80, 5), 'blue')), 'firma.png')
    r = ejecutar(cliente, 'firmar', [ident], firma_id=sello, rotacion=90)
    with fitz.open(resultado(r)) as doc:
        mapa = doc[0].get_pixmap()
        assert (mapa.width, mapa.height) == (400, 300)
        assert mapa.pixel(200, 200) == mapa.pixel(200, 280) == (0, 0, 255)
        assert mapa.pixel(180, 240) == (255, 255, 255)
        _, _, ancho, alto, *_ = doc[0].get_images(full=True)[0]
        assert (ancho, alto) == (26, 417)


def test_preparar_firma_rechaza_un_trazo_que_queda_transparente(cliente):
    blanco = subir(png(Image.new('RGB', (80, 40), 'white')), 'firma.png')
    r = ejecutar(cliente, 'firmar/preparar', [], firma_id=blanco, quitar_fondo=True)
    assert r.status_code == 422
    assert 'no ha quedado nada de la firma' in r.json['error']


def formulario(indirecto):
    with fitz.open() as doc:
        for nombre in ['uno', 'dos']:
            p = doc.new_page()
            w = fitz.Widget()
            w.field_type = fitz.PDF_WIDGET_TYPE_TEXT
            w.field_name = nombre
            w.field_value = 'origen'
            w.rect = fitz.Rect(30, 60, 230, 90)
            p.add_widget(w)
        origen = doc.tobytes()
    with pikepdf.open(io.BytesIO(origen)) as pdf:
        form = pdf.Root.AcroForm
        campos = form.Fields
        padre = pdf.make_indirect(pikepdf.Dictionary(T='grupo', Kids=campos))
        for campo in campos:
            campo.Parent = padre
        form.Fields = pdf.make_indirect(pikepdf.Array([padre]))
        form.DR = pikepdf.Dictionary(Font=pikepdf.Dictionary())
        if indirecto:
            pdf.Root.AcroForm = pdf.make_indirect(form)
        salida = io.BytesIO()
        pdf.save(salida)
        return salida.getvalue()


@pytest.mark.parametrize('indirecto', [False, True])
@pytest.mark.parametrize('slug, opciones', [
    ('dividir-pdf', {'paginas': '2'}),
    ('organizar-pdf', {'paginas': [{'numero': 2}]}),
    ('visor/guardar', {'paginas': [{'numero': 2}]})])
def test_formulario_conserva_jerarquia_recursos_y_edicion(cliente, tmp_path, slug, opciones, indirecto):
    ident = subir(formulario(indirecto))
    salida = resultado(ejecutar(cliente, slug, [ident], **opciones))
    ruta_editada = tmp_path / 'editado.pdf'
    with pikepdf.open(salida) as pdf:
        form = pdf.Root.AcroForm
        assert '/Font' in form.DR
        [raiz] = form.Fields
        [campo] = raiz.Kids
        assert str(raiz.T) == 'grupo'
        assert str(campo.T) == 'dos'
        assert campo.Parent.objgen == raiz.objgen
        assert pdf.pages[0].Annots[0].objgen == campo.objgen
        campo.V = 'nuevo valor'
        pdf.save(ruta_editada)
    with fitz.open(ruta_editada) as doc:
        assert next(doc[0].widgets()).field_value == 'nuevo valor'


def test_unir_conserva_uri_posicion_y_zoom(cliente):
    with fitz.open() as doc:
        doc.new_page()
        doc.set_toc([[1, 'Inicio', 1]])
        uno = subir(doc.tobytes())
    with fitz.open() as doc:
        doc.new_page()
        doc.set_toc([[1, 'Sitio', -1, {'kind': fitz.LINK_URI, 'uri': 'https://example.org'}],
                     [1, 'Detalle', 1, {'kind': fitz.LINK_GOTO, 'to': fitz.Point(38, 222), 'zoom': 2}]])
        dos = subir(doc.tobytes())
    with fitz.open(resultado(ejecutar(cliente, 'unir-pdf', [uno, dos]))) as doc:
        _, externo, interno = doc.get_toc(simple=False)
        assert externo[3]['uri'] == 'https://example.org'
        assert interno[2] == 2
        assert interno[3]['to'] == fitz.Point(38, 222)
        assert interno[3]['zoom'] == 2


def test_quitar_y_cambiar_claves_antiguas_cortas(cliente):
    with fitz.open() as doc:
        doc.new_page()
        ident = subir(doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw='a', owner_pw='a'))
    def cambiar(actual, **opciones):
        return ejecutar(cliente, 'proteger-pdf', [ident], password_actual=actual, **opciones)
    assert cambiar('b', accion='quitar').status_code == 403
    assert cambiar('a', accion='proteger', password='b').status_code == 400
    with fitz.open(resultado(cambiar('a', accion='quitar'))) as doc:
        assert not doc.needs_pass
    with fitz.open(resultado(cambiar('a', accion='proteger', password='nueva'))) as doc:
        assert doc.authenticate('nueva')


def test_proteger_valida_longitud_y_permisos_en_el_archivo_exportado(cliente):
    with fitz.open() as doc:
        doc.new_page()
        ident = subir(doc.tobytes())
    for password in ['a' * 41, '🙂' * 32, 'abc\0d']:
        respuesta = ejecutar(cliente, 'proteger-pdf', [ident], accion='proteger', password=password)
        assert respuesta.status_code == 400
    password = '🙂' * 31 + 'abc'
    respuesta = ejecutar(cliente, 'proteger-pdf', [ident], accion='proteger', password=password)
    with fitz.open(resultado(respuesta)) as doc:
        assert doc.authenticate(password)
        assert doc.permissions == -3340


def test_los_permisos_cifrados_exigen_la_clave_de_propietario(cliente):
    muestra = Path(__file__).parents[2] / 'docs/paridad/proteger-permisos-referencia.pdf'
    ident = subir(muestra.read_bytes())
    propietario = 'permiso-de-prueba'
    nueva = '🙂' * 31 + 'abc'
    for opciones in ({'accion': 'quitar'}, {'accion': 'proteger', 'password': nueva}):
        falta = ejecutar(cliente, 'proteger-pdf', [ident], **opciones)
        assert falta.status_code == 400 and 'propietario' in falta.json['error']
        assert ejecutar(cliente, 'proteger-pdf', [ident], password_actual='errónea', **opciones).status_code == 403

    salida = ejecutar(cliente, 'proteger-pdf', [ident], accion='proteger', password_actual=propietario, password=nueva)
    with pikepdf.open(resultado(salida), password=nueva) as documento:
        assert documento.encryption.R == 6 and documento.encryption.P == -3340
        assert len(documento.pages) == 4
    cambio = salida.json['files'][0]['id']
    assert ejecutar(cliente, 'proteger-pdf', [cambio], accion='quitar', password_actual=propietario).status_code == 403
    claro = ejecutar(cliente, 'proteger-pdf', [cambio], accion='quitar', password_actual=nueva)
    retiro_directo = ejecutar(cliente, 'proteger-pdf', [ident], accion='quitar', password_actual=propietario)
    for respuesta in (claro, retiro_directo):
        with pikepdf.open(resultado(respuesta)) as documento:
            assert not documento.is_encrypted
            assert len(documento.pages) == 4 and '/AcroForm' in documento.Root


def test_quita_cifrado_con_claves_vacias(cliente):
    buffer = io.BytesIO()
    with pikepdf.Pdf.new() as documento:
        documento.add_blank_page()
        documento.save(buffer, encryption=pikepdf.Encryption(owner='', user=''))
    respuesta = ejecutar(cliente, 'proteger-pdf', [subir(buffer.getvalue())], accion='quitar')
    with pikepdf.open(resultado(respuesta)) as documento:
        assert not documento.is_encrypted


def test_unir_respeta_destino_remoto_y_destino_con_nombre(cliente):
    with pikepdf.Pdf.new() as pdf:
        pdf.add_blank_page()
        primero = io.BytesIO()
        pdf.save(primero)
        pdf.Root.Dests = pikepdf.Dictionary(Seccion=pikepdf.Array([pdf.pages[0].obj, pikepdf.Name.Fit]))
        remoto = pikepdf.Dictionary(S=pikepdf.Name.GoToR, F='manual.pdf',
                                    D=pikepdf.Array([8, pikepdf.Name.XYZ, 10, 50, 2]))
        with pdf.open_outline() as indice:
            indice.root.extend([pikepdf.OutlineItem('Manual', action=remoto),
                                pikepdf.OutlineItem('Sección', pikepdf.Name.Seccion)])
        segundo = io.BytesIO()
        pdf.save(segundo)
    r = ejecutar(cliente, 'unir-pdf', [subir(primero.getvalue()), subir(segundo.getvalue())])
    with pikepdf.open(resultado(r)) as pdf:
        manual, seccion = pdf.open_outline().root
        assert str(manual.action.F) == 'manual.pdf'
        assert list(manual.action.D) == [8, pikepdf.Name.XYZ, 10, 50, 2]
        assert seccion.destination[0].objgen == pdf.pages[1].objgen
        assert seccion.destination[1] == pikepdf.Name.Fit


@pytest.mark.parametrize('tamano', [(300, 300), (400, 300), (300, 400)])
def test_imagen_a_pdf_no_deforma_la_imagen(cliente, tamano):
    """Las cuadradas salían estiradas hasta llenar la hoja."""
    ident = subir(png(Image.new('RGB', tamano, 'navy')), 'foto.png')
    salida = resultado(ejecutar(cliente, 'imagen-a-pdf', [ident], pagina='a4', orientacion='vertical'))
    with fitz.open(salida) as documento:
        pagina = documento[0]
        caja = pagina.get_image_rects(pagina.get_images()[0][0])[0]
        assert caja.width / caja.height == pytest.approx(tamano[0] / tamano[1], abs=.01)
        assert (caja.x0 + caja.x1) / 2 == pytest.approx(pagina.rect.width / 2, abs=.5)
        assert (caja.y0 + caja.y1) / 2 == pytest.approx(pagina.rect.height / 2, abs=.5)
