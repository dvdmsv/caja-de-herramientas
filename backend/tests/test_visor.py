"""Guardar desde el visor.

Lo que pinta el visor en el navegador tiene que acabar en el PDF, en su sitio y
del tipo que cualquier lector entiende. Los rectángulos van en proporciones
de 0 a 1, arriba a la izquierda, sobre la página sin el giro del usuario.
"""
import base64
import io
from pathlib import Path

import fitz
import pikepdf
import pytest
from PIL import Image

from tests.conftest import SESION


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


def documento(ruta, contrasena=None, paginas=2, giro=0):
    pdf = fitz.open()
    for numero in range(paginas):
        pagina = pdf.new_page()
        pagina.insert_text((72, 100), f'Texto de la página {numero + 1}', fontsize=14)
        if giro:
            pagina.set_rotation(giro)
    opciones = {}
    if contrasena:
        opciones = {'encryption': fitz.PDF_ENCRYPT_AES_256, 'user_pw': contrasena,
                    'owner_pw': contrasena + '-dueño'}
    pdf.save(str(ruta), **opciones)
    pdf.close()
    return str(ruta)


def subir(ruta):
    from storage import storage

    from tests.conftest import subida
    with open(ruta, 'rb') as fh:
        return storage.save_upload(SESION, subida(fh.read(), 'documento.pdf')).id


def guardar(cliente, file_id, **cambios):
    return cliente.post('/api/tools/visor/guardar', headers={'X-Session-Id': SESION},
                        json={'file_ids': [file_id], **cambios})


def resultado(respuesta):
    from storage import storage
    return storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])


SUBRAYADO = {'subrayados': [{'pagina': 1, 'color': 'amarillo', 'rects': [[0.1, 0.1, 0.5, 0.15]]}]}


def test_cancelar_el_guardado_descarta_el_pdf_ya_escrito(cliente, tmp_path, monkeypatch):
    from api import progreso
    from storage import storage

    identificador = subir(documento(tmp_path / 'original.pdf'))
    carpeta = Path(storage.session_dir(SESION))
    anteriores = {ruta.name for ruta in carpeta.iterdir() if ruta.is_file()}
    trabajo = 'b' * 32
    guardar_documento = fitz.Document.save

    def escribir_y_cancelar(pdf, *args, **opciones):
        guardar_documento(pdf, *args, **opciones)
        progreso.marcar_cancelacion(SESION, trabajo)

    with monkeypatch.context() as cambios:
        cambios.setattr(fitz.Document, 'save', escribir_y_cancelar)
        respuesta = cliente.post('/api/tools/visor/guardar', headers={'X-Session-Id': SESION, 'X-Trabajo-Id': trabajo},
                                 json={'file_ids': [identificador], **SUBRAYADO})

    assert respuesta.status_code == 409, respuesta.get_json()
    assert {ruta.name for ruta in carpeta.iterdir() if ruta.is_file()} == anteriores
    assert guardar(cliente, identificador, **SUBRAYADO).status_code == 201


def test_un_pdf_protegido_se_guarda_con_su_contrasena_y_sigue_protegido(cliente, tmp_path):
    file_id = subir(documento(tmp_path / 'protegido.pdf', contrasena='1234'))

    respuesta = guardar(cliente, file_id, contrasena='1234', **SUBRAYADO)

    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(resultado(respuesta)) as pdf:
        assert pdf.needs_pass, 'el resultado ha perdido la contraseña'
        assert pdf.authenticate('1234')
        assert [a.type[1] for a in pdf[0].annots()] == ['Highlight']


def test_sin_contrasena_o_con_una_mala_no_se_guarda(cliente, tmp_path):
    file_id = subir(documento(tmp_path / 'protegido.pdf', contrasena='1234'))

    sin = guardar(cliente, file_id, **SUBRAYADO)
    mala = guardar(cliente, file_id, contrasena='4321', **SUBRAYADO)

    assert sin.status_code == 422
    assert mala.status_code == 422
    assert 'no es correcta' in mala.get_json()['error']


def test_un_pdf_sin_contrasena_ignora_la_que_llegue(cliente, tmp_path):
    file_id = subir(documento(tmp_path / 'libre.pdf'))

    respuesta = guardar(cliente, file_id, contrasena='lo-que-sea', **SUBRAYADO)

    assert respuesta.status_code == 201
    with fitz.open(resultado(respuesta)) as pdf:
        assert not pdf.needs_pass


def test_protegido_y_quitando_paginas(cliente, tmp_path):
    """`select` reescribe el documento: tiene que seguir saliendo cifrado."""
    file_id = subir(documento(tmp_path / 'protegido.pdf', contrasena='1234', paginas=3))

    respuesta = guardar(cliente, file_id, contrasena='1234',
                        paginas=[{'numero': 1, 'rotacion': 0}, {'numero': 3, 'rotacion': 90}])

    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(resultado(respuesta)) as pdf:
        assert pdf.needs_pass and pdf.authenticate('1234')
        assert pdf.page_count == 2
        assert pdf[1].rotation == 90


@pytest.mark.parametrize('heredado', [False, True])
def test_tacha_el_dato_de_una_pagina_sin_cambiar_la_propiedad_compartida(cliente, tmp_path, heredado):
    ruta = tmp_path / 'etiquetas.pdf'
    with pikepdf.Pdf.new() as pdf:
        fuente = pdf.make_indirect(pikepdf.Dictionary(
            Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
        etiqueta = pdf.make_indirect(pikepdf.Dictionary(ActualText='Antes REF-8600 Después'))
        recursos = pdf.make_indirect(pikepdf.Dictionary(
            Font=pikepdf.Dictionary(F=fuente), Properties=pikepdf.Dictionary(P=etiqueta)))
        for _ in range(2):
            pagina = pdf.add_blank_page(page_size=(480, 350))
            if heredado:
                del pagina.Resources
            else:
                pagina.Resources = recursos
            pagina.Contents = pdf.make_stream(b'/Span /P BDC BT /F 12 Tf 25 245 Td (izqREF-8600der) Tj ET EMC')
        if heredado:
            pdf.Root.Pages.Resources = recursos
        pdf.save(ruta)
    identificador = subir(ruta)
    previa = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                          json={'file_ids': [identificador], 'tipos': [], 'patron': 'REF-8600'})
    assert previa.get_json()['total'] == 2
    rect = previa.get_json()['paginas'][0]['marcas'][0]['rect']
    respuesta = guardar(cliente, identificador, tachados=[{'pagina': 1, 'color': 'negro', 'rects': [rect]}])

    assert respuesta.status_code == 201, respuesta.get_json()
    with pikepdf.Pdf.open(resultado(respuesta)) as pdf:
        etiquetas = [str(pagina.Resources.Properties.P.ActualText) for pagina in pdf.pages]
        assert etiquetas == ['Antes  Después', 'Antes REF-8600 Después']
        for posicion, pagina in enumerate(pdf.pages):
            flujos = [pagina.Contents] if isinstance(pagina.Contents, pikepdf.Stream) else pagina.Contents
            assert any(b'REF-8600' in flujo.read_bytes() for flujo in flujos) == (posicion == 1)

    if heredado:
        marcas = [{'pagina': fila['pagina'], 'color': 'negro', 'rects': [fila['marcas'][0]['rect']]}
                  for fila in previa.get_json()['paginas']]
        ambas = guardar(cliente, identificador, tachados=marcas)
        assert ambas.status_code == 201
        with pikepdf.Pdf.open(resultado(ambas), inherit_page_attributes=False) as pdf:
            assert '/Resources' not in pdf.Root.Pages
            for objeto in pdf.objects:
                if isinstance(objeto, pikepdf.Dictionary) and '/ActualText' in objeto:
                    assert 'REF-8600' not in str(objeto.ActualText)


@pytest.mark.parametrize('posicion', ['25 190', '112 245'])
def test_tacha_una_sola_aparicion_de_la_etiqueta_reutilizada_en_la_pagina(cliente, tmp_path, posicion):
    ruta = tmp_path / 'etiqueta-reutilizada.pdf'
    with pikepdf.Pdf.new() as pdf:
        fuente = pdf.make_indirect(pikepdf.Dictionary(
            Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
        propiedad = pdf.make_indirect(pikepdf.Dictionary(ActualText='Antes REF-8600 Después', Lang='es'))
        pagina = pdf.add_blank_page(page_size=(480, 350))
        pagina.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F=fuente),
                                              Properties=pikepdf.Dictionary(P=propiedad))
        pagina.Contents = pdf.make_stream((
            '/Span /P BDC BT /F 12 Tf 25 245 Td (izqREF-8600der) Tj ET EMC\n'
            f'/Span /P BDC BT /F 12 Tf {posicion} Td (izqREF-8600der) Tj ET EMC').encode('ascii'))
        pdf.save(ruta)
    identificador = subir(ruta)
    previa = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                          json={'file_ids': [identificador], 'tipos': [], 'patron': 'REF-8600'})
    assert previa.get_json()['total'] == 2
    rect = min((m['rect'] for m in previa.get_json()['paginas'][0]['marcas']), key=lambda rect: (rect[1], rect[0]))
    respuesta = guardar(cliente, identificador, tachados=[{'pagina': 1, 'color': 'negro', 'rects': [rect]}])

    assert respuesta.status_code == 201, respuesta.get_json()
    with pikepdf.Pdf.open(resultado(respuesta)) as pdf, fitz.open(resultado(respuesta)) as salida:
        pagina = pdf.pages[0]
        etiquetas = []
        for operandos, operador in pikepdf.parse_content_stream(pagina):
            if str(operador) == 'BDC':
                propiedad = (pagina.Resources.Properties[str(operandos[1])]
                             if isinstance(operandos[1], pikepdf.Name) else operandos[1])
                etiquetas.append((str(propiedad.ActualText), str(propiedad.Lang)))
        assert etiquetas == [('Antes  Después', 'es'), ('Antes REF-8600 Después', 'es')]
        assert salida[0].get_text().count('REF-8600') == 1
        assert salida[0].read_contents().count(b'REF-8600') == 1


def _guardar_seleccion_de_etiquetas(cliente, ruta, seleccion):
    identificador = subir(ruta)
    rectangulos = []
    for renglon, dato in seleccion:
        previa = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                              json={'file_ids': [identificador], 'tipos': [], 'patron': dato})
        assert previa.get_json()['total'] == 2
        marcas = previa.get_json()['paginas'][0]['marcas']
        rectangulos.append(sorted((m['rect'] for m in marcas), key=lambda rect: rect[1])[renglon])
    return guardar(cliente, identificador, tachados=[{'pagina': 1, 'color': 'negro', 'rects': rectangulos}])



@pytest.mark.parametrize(('seleccion', 'esperadas'), [
    ([(0, '12345678Z')], ['Antes  Después', 'Antes 12345678Z Después']),
    ([(0, '1234'), (1, '5678Z')], ['Antes 5678Z Después', 'Antes 1234 Después']),
])
def test_tacha_cada_etiqueta_repetida_segun_su_posicion_en_el_arbol(cliente, seleccion, esperadas):
    ruta = Path(__file__).parents[2] / 'docs/paridad/tachado-estructural-referencia.pdf'
    respuesta = _guardar_seleccion_de_etiquetas(cliente, ruta, seleccion)
    assert respuesta.status_code == 201, respuesta.get_json()
    with pikepdf.Pdf.open(resultado(respuesta)) as pdf, fitz.open(resultado(respuesta)) as salida:
        raiz = pdf.Root.StructTreeRoot
        assert [(str(nodo.ActualText), str(nodo.Lang)) for nodo in raiz.K] == [
            (texto, 'es') for texto in reversed(esperadas)]
        assert [str(nodo.ActualText) for nodo in raiz.ParentTree.Nums[1]] == esperadas
        assert salida[0].get_text().count('12345678Z') == esperadas.count('Antes 12345678Z Después')
        assert salida[0].read_contents().count(b'12345678Z') == esperadas.count('Antes 12345678Z Después')


@pytest.mark.parametrize(('seleccion', 'esperadas'), [
    ([(0, '12345678Z')], ['Antes  Después', 'Antes 12345678Z Después']),
    ([(0, '1234'), (1, '5678Z')], ['Antes 5678Z Después', 'Antes 1234 Después']),
])
def test_tacha_etiquetas_en_linea_repetidas_segun_su_posicion(cliente, seleccion, esperadas):
    ruta = Path(__file__).parents[2] / 'docs/paridad/tachado-en-linea-referencia.pdf'
    respuesta = _guardar_seleccion_de_etiquetas(cliente, ruta, seleccion)
    assert respuesta.status_code == 201, respuesta.get_json()
    with pikepdf.Pdf.open(resultado(respuesta)) as pdf:
        pagina = pdf.pages[0]
        etiquetas = [operandos[1] for operandos, operador in pikepdf.parse_content_stream(pagina, 'BDC')]
        assert [str(p.ActualText) for p in etiquetas] == [*esperadas, 'Leyenda accesible']
        assert [str(p.Lang) for p in etiquetas] == ['es', 'fr', 'es']
        glifos = [str(valor) for operandos, operador in pikepdf.parse_content_stream(pagina, 'Tj TJ')
                  for valor in (operandos[0] if str(operador) == 'TJ' else operandos)
                  if isinstance(valor, pikepdf.String)]
        assert ''.join(glifos).count('12345678Z') == esperadas.count('Antes 12345678Z Después')


def test_tacha_las_etiquetas_de_una_sola_aparicion_de_un_form(cliente):
    ruta = Path(__file__).parents[2] / 'docs/paridad/tachado-form-referencia.pdf'
    identificador = subir(ruta)
    previa = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                          json={'file_ids': [identificador], 'tipos': ['dni'], 'patron': 'REF-8600'})
    assert previa.get_json()['total'] == 10
    paginas = previa.get_json()['paginas']
    tachados = []
    for indice, cantidad in [(0, 2), (2, 1)]:
        rects = sorted((m['rect'] for m in paginas[indice]['marcas']), key=lambda rect: rect[1])
        tachados.append({'pagina': indice + 1, 'color': 'negro', 'rects': rects[:cantidad]})
    respuesta = guardar(cliente, identificador, tachados=tachados)
    assert respuesta.status_code == 201, respuesta.get_json()

    def comprobar(contenido, recursos):
        etiquetas, glifos = [], []
        for operandos, operador in pikepdf.parse_content_stream(contenido, 'Do BDC Tj TJ'):
            if str(operador) == 'Do':
                forma = recursos.XObject[str(operandos[0])]
                anidadas, texto = comprobar(forma, forma.get('/Resources', recursos))
                etiquetas.extend(anidadas)
                glifos.append(texto)
            elif str(operador) == 'BDC':
                propiedad = (recursos.Properties[str(operandos[1])]
                             if isinstance(operandos[1], pikepdf.Name) else operandos[1])
                etiquetas.append((str(propiedad.ActualText), str(propiedad.Lang)))
            else:
                texto = operandos[0] if str(operador) == 'TJ' else operandos
                glifos.extend(str(valor) for valor in texto if isinstance(valor, pikepdf.String))
        return etiquetas, ''.join(glifos)

    original = [('Antes 12345678Z Después', 'es'), ('Ficha REF-8600 cerrada', 'fr')]
    with pikepdf.Pdf.open(resultado(respuesta)) as pdf:
        for pagina, esperadas, cantidades in zip(pdf.pages, [
            [('Antes  Después', 'es'), ('Ficha  cerrada', 'fr'), *original],
            original,
            [('Antes  Después', 'es'), original[1], *original],
        ], [(1, 1), (1, 1), (1, 2)]):
            etiquetas, glifos = comprobar(pagina, pagina.Resources)
            assert etiquetas == esperadas
            assert (glifos.count('12345678Z'), glifos.count('REF-8600')) == cantidades
        assert [len(pagina.Resources.XObject) for pagina in pdf.pages] == [2, 1, 2]


# --- notas, dibujos, formas, sellos, imágenes y las que ya traía -------------

def visible(pagina, punto):
    """Dónde cae, en proporciones de lo que se ve, un punto del espacio sin girar."""
    p = fitz.Point(punto) * pagina.rotation_matrix
    return p.x / pagina.rect.width, p.y / pagina.rect.height


def imagen_mitad_roja():
    """Un PNG de 40×40 con la mitad de arriba roja y la de abajo azul."""
    pixeles = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 40, 40), False)
    pixeles.set_rect(fitz.IRect(0, 0, 40, 20), (255, 0, 0))
    pixeles.set_rect(fitz.IRect(0, 20, 40, 40), (0, 0, 255))
    import base64
    return 'data:image/png;base64,' + base64.b64encode(pixeles.tobytes('png')).decode()


@pytest.mark.parametrize('giro', [0, 90, 180, 270])
def test_cada_tipo_queda_donde_se_puso(cliente, tmp_path, giro):
    file_id = subir(documento(tmp_path / 'd.pdf', paginas=1, giro=giro))

    respuesta = guardar(cliente, file_id,
        notas=[{'pagina': 1, 'color': 'rojo', 'x': 0.2, 'y': 0.3, 'texto': 'Revisar esto'}],
        trazos=[{'pagina': 1, 'color': 'azul', 'grosor': 3,
                 'trazos': [[[0.5, 0.5], [0.55, 0.6], [0.6, 0.5]]]}],
        formas=[{'pagina': 1, 'color': 'negro', 'figura': 'rectangulo', 'grosor': 2,
                 'desde': [0.1, 0.7], 'hasta': [0.3, 0.8]},
                {'pagina': 1, 'color': 'rojo', 'figura': 'flecha', 'grosor': 2,
                 'desde': [0.6, 0.1], 'hasta': [0.8, 0.2]}],
        sellos=[{'pagina': 1, 'color': 'rojo', 'rect': [0.55, 0.75, 0.9, 0.82],
                 'texto': 'APROBADO'}])

    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(resultado(respuesta)) as pdf:
        pagina = pdf[0]
        por_tipo = {a.type[1]: a for a in pagina.annots()}
        assert set(por_tipo) == {'Text', 'Ink', 'Square', 'Line', 'FreeText'}

        nota = por_tipo['Text']
        assert nota.info['content'] == 'Revisar esto'
        # El icono mide lo suyo desde su punto en el espacio sin girar: lo que
        # importa es que el punto pedido quede en una de sus esquinas.
        esquinas = [visible(pagina, esquina) for esquina in
                    (nota.rect.tl, nota.rect.tr, nota.rect.bl, nota.rect.br)]
        assert any(x == pytest.approx(0.2, abs=0.005) and y == pytest.approx(0.3, abs=0.005)
                   for x, y in esquinas), esquinas

        cuadro = por_tipo['Square'].rect * pagina.rotation_matrix
        cuadro.normalize()
        centro = ((cuadro.x0 + cuadro.x1) / 2 / pagina.rect.width,
                  (cuadro.y0 + cuadro.y1) / 2 / pagina.rect.height)
        assert centro == (pytest.approx(0.2, abs=0.02), pytest.approx(0.75, abs=0.02))

        assert por_tipo['Line'].line_ends == (fitz.PDF_ANNOT_LE_NONE, fitz.PDF_ANNOT_LE_OPEN_ARROW)
        assert 'APROBADO' in por_tipo['FreeText'].info['content']


@pytest.mark.parametrize('giro', [0, 90, 180, 270])
def test_la_firma_se_ve_derecha_aunque_la_pagina_venga_girada(cliente, tmp_path, giro):
    """Rasterizando: la mitad roja de la imagen tiene que quedar arriba en lo
    que se ve. `get_text` no sirve para esto (mide en el espacio sin girar)."""
    file_id = subir(documento(tmp_path / 'd.pdf', paginas=1, giro=giro))

    respuesta = guardar(cliente, file_id, imagenes=[
        {'pagina': 1, 'color': 'negro', 'rect': [0.4, 0.4, 0.6, 0.6], 'datos': imagen_mitad_roja()}])

    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(resultado(respuesta)) as pdf:
        imagen = pdf[0].get_pixmap(dpi=36)
        ancho, alto = imagen.width, imagen.height
        arriba = imagen.pixel(int(ancho * 0.5), int(alto * 0.45))
        abajo = imagen.pixel(int(ancho * 0.5), int(alto * 0.55))
        assert arriba[0] > 200 and arriba[2] < 80, arriba
        assert abajo[2] > 200 and abajo[0] < 80, abajo


def test_quita_solo_las_anotaciones_que_se_piden(cliente, tmp_path):
    ruta = tmp_path / 'con-notas.pdf'
    pdf = fitz.open()
    pagina = pdf.new_page()
    quitar = pagina.add_text_annot((100, 100), 'fuera')
    pagina.add_text_annot((200, 200), 'se queda')
    xref = quitar.xref
    pdf.save(str(ruta))
    pdf.close()
    file_id = subir(str(ruta))

    respuesta = guardar(cliente, file_id, anotaciones_borradas=[{'pagina': 1, 'id': f'{xref}R'}])

    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(resultado(respuesta)) as resultante:
        assert [a.info['content'] for a in resultante[0].annots()] == ['se queda']


@pytest.mark.parametrize('cambio, mensaje', [
    ({'formas': [{'pagina': 1, 'figura': 'estrella', 'desde': [0, 0], 'hasta': [1, 1]}]}, 'Figura'),
    ({'imagenes': [{'pagina': 1, 'rect': [0, 0, 0.5, 0.5], 'datos': 'data:image/png;base64,AAAA'}]},
     'PNG'),
    ({'sellos': [{'pagina': 1, 'rect': [0, 0, 0.5, 0.5], 'texto': '  '}]}, 'sin texto'),
    ({'notas': [{'pagina': 9, 'x': 0, 'y': 0, 'texto': 'x'}]}, 'no existe'),
    ({'anotaciones_borradas': [{'pagina': 1, 'id': 'javascript'}]}, 'no es válida'),
])
def test_lo_que_no_vale_se_rechaza_con_su_motivo(cliente, tmp_path, cambio, mensaje):
    file_id = subir(documento(tmp_path / 'd.pdf', paginas=1))

    respuesta = guardar(cliente, file_id, **cambio)

    assert respuesta.status_code == 400
    assert mensaje in respuesta.get_json()['error']


@pytest.mark.parametrize('giro_archivo', [0, 90])
@pytest.mark.parametrize('giro_usuario', [0, 90, 180, 270])
def test_la_firma_puesta_con_la_pagina_girada_en_el_visor_sale_derecha(
        cliente, tmp_path, giro_archivo, giro_usuario):
    """Quien gira una página en el visor suele hacerlo para leerla derecha, y
    la firma tiene que quedar derecha tal y como la estaba viendo: con el giro
    del archivo y el suyo, que se aplica luego con `paginas`."""
    file_id = subir(documento(tmp_path / 'd.pdf', paginas=1, giro=giro_archivo))

    respuesta = guardar(cliente, file_id,
                        imagenes=[{'pagina': 1, 'color': 'negro', 'rect': [0.4, 0.4, 0.6, 0.6],
                                   'datos': imagen_mitad_roja(), 'rotacion': giro_usuario}],
                        paginas=[{'numero': 1, 'rotacion': giro_usuario}])

    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(resultado(respuesta)) as pdf:
        imagen = pdf[0].get_pixmap(dpi=36)
        # El centro del recuadro es el mismo en cualquier giro: (0,5, 0,5).
        cx, cy = imagen.width // 2, imagen.height // 2
        lado = min(imagen.width, imagen.height) * 0.05
        arriba = imagen.pixel(cx, int(cy - lado))
        abajo = imagen.pixel(cx, int(cy + lado))
        assert arriba[0] > 200 and arriba[2] < 80, (arriba, abajo)
        assert abajo[2] > 200 and abajo[0] < 80, (arriba, abajo)


# --- que lo que se guarda caiga donde se puso ------------------------------

GEOMETRIA = Path(__file__).resolve().parents[2] / 'docs/paridad/visor-geometria-referencia.pdf'


def caja_de(pagina, es_color):
    """En proporciones de lo que se ve, el rectángulo que ocupan unos píxeles."""
    pixmap = pagina.get_pixmap(dpi=72)
    muestras = pixmap.samples  # Cada acceso hace una copia.
    puntos = [(i % pixmap.width, i // pixmap.width) for i in range(pixmap.width * pixmap.height)
              if es_color(*muestras[i * 3:i * 3 + 3])]
    xs, ys = [x for x, _ in puntos], [y for _, y in puntos]
    return [min(xs) / pixmap.width, min(ys) / pixmap.height,
            (max(xs) + 1) / pixmap.width, (max(ys) + 1) / pixmap.height]


@pytest.mark.parametrize('numero', [1, 2])
def test_con_unidad_propia_o_recorte_y_giro_todo_cae_en_su_sitio(cliente, numero):
    """Con `UserUnit` la barra y los textos iban al doble de distancia; con recorte
    y giro la imagen se salía y el subrayado era un óvalo. Android mira lo mismo."""
    roja = io.BytesIO()
    Image.new('RGB', (40, 20), (220, 0, 0)).save(roja, 'PNG')
    zona = {'tachado': [.1, .4, .5, .5], 'subrayado': [.1, .1, .6, .15], 'imagen': [.6, .6, .9, .8]}
    respuesta = guardar(cliente, subir(GEOMETRIA), **{
        'tachados': [{'pagina': numero, 'color': 'negro', 'rects': [zona['tachado']]}],
        'subrayados': [{'pagina': numero, 'color': 'amarillo', 'rects': [zona['subrayado']]}],
        'imagenes': [{'pagina': numero, 'rect': zona['imagen'], 'rotacion': 0,
                      'datos': 'data:image/png;base64,' + base64.b64encode(roja.getvalue()).decode()}],
        'textos': [{'pagina': numero, 'x': .1, 'y': .9, 'texto': '850 € – “a”', 'fuente': 'sans',
                    'color': 'azul', 'tamano': 12}]})
    assert respuesta.status_code == 201, respuesta.get_json()

    with fitz.open(resultado(respuesta)) as pdf:
        pagina = pdf[numero - 1]
        for nombre, color in (('tachado', lambda r, g, b: r + g + b < 60),
                              ('subrayado', lambda r, g, b: r > 200 and g > 150 and b < 150),
                              ('imagen', lambda r, g, b: r > 180 and g < 60 and b < 60)):
            assert caja_de(pagina, color) == pytest.approx(zona[nombre], abs=.02), nombre
        x0, _, x1, y1 = caja_de(pagina, lambda r, g, b: b > 150 and r < 120)
        assert (x0, y1) == pytest.approx((.1, .9), abs=.02)
        assert (x1 - x0) * pagina.rect.width == pytest.approx(57, abs=5)
        assert '850 € – “a”' in pagina.get_text()


def test_tachar_conserva_lo_que_una_forma_hereda_de_la_pagina(cliente):
    """Al tachar, MuPDF reescribía la forma sin el estado gráfico que heredaba."""
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/forma-recursos-heredados-referencia.pdf'
    respuesta = guardar(cliente, subir(str(muestra)),
                        tachados=[{'pagina': 1, 'color': 'negro', 'rects': [[.1, .05, .5, .1]]}])
    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(resultado(respuesta)) as pdf:
        assert pdf[0].get_pixmap(dpi=72).pixel(240, 500) == (255, 128, 128)
