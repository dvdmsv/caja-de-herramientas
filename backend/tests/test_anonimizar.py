"""Tachar por patrón: que encuentre lo que hay, que no invente y que borre.

Va en dos mitades, que es como está partido el código. La lógica de los patrones
—`api/patrones.py`— se prueba con cadenas escritas a mano, sin PDF ninguno,
porque lo que ahí se equivoque acaba en un documento con un DNI sin tachar. Y la
herramienta se prueba de punta a punta leyendo el PDF resultante con PyMuPDF: que
el recuadro esté puesto no demuestra nada, porque el texto puede seguir debajo.
"""
from io import BytesIO
from pathlib import Path

import fitz
import pikepdf
import pytest

from tests.conftest import SESION, subida

TODOS = ['dni', 'nie', 'iban', 'telefono', 'correo', 'tarjeta', 'cif',
         'matricula', 'codigo_postal']


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


def documento(renglones, giro=0):
    """Un PDF de una página con un renglón por elemento."""
    archivo = fitz.open()
    pagina = archivo.new_page()
    for indice, texto in enumerate(renglones):
        pagina.insert_text((72, 100 + indice * 30), texto, fontsize=12)
    pagina.set_rotation(giro)
    datos = archivo.tobytes()
    archivo.close()
    return datos


def subir(datos, nombre='contrato.pdf'):
    from storage import storage
    return storage.save_upload(SESION, subida(datos, nombre)).id


def anonimizar(cliente, datos, **opciones):
    opciones.setdefault('tipos', TODOS)
    return cliente.post('/api/tools/anonimizar-pdf', headers={'X-Session-Id': SESION},
                        json={'file_ids': [subir(datos)], **opciones})


def texto_de(respuesta) -> str:
    from storage import storage

    ruta = storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])
    with fitz.open(ruta) as archivo:
        return '\n'.join(pagina.get_text() for pagina in archivo)


# --- los patrones, sin PDF de por medio ----------------------------------

@pytest.mark.parametrize('texto, tipo', [
    ('12345678Z', 'dni'),
    ('12345678 Z', 'dni'),
    ('12345678-Z', 'dni'),
    ('X1234567L', 'nie'),
    ('ES9121000418450200051332', 'iban'),
    ('ES91 2100 0418 4502 0005 1332', 'iban'),
    ('4539 1488 0343 6467', 'tarjeta'),
    ('600123456', 'telefono'),
    ('+34 600 123 456', 'telefono'),
    ('ana.ruiz@ejemplo.es', 'correo'),
])
def test_lo_que_es_un_dato_se_encuentra(texto, tipo):
    from api import patrones

    encontradas = patrones.coincidencias(texto, set(patrones.PATRONES))
    assert [c[2] for c in encontradas] == [tipo]
    assert texto[encontradas[0][0]:encontradas[0][1]] == texto


@pytest.mark.parametrize('texto, tipo', [
    ('A58818501', 'cif'),      # control en cifra
    ('Q2826004J', 'cif'),      # control en letra
    ('G28029643', 'cif'),
    ('1234 BCD', 'matricula'),
    ('1234BCD', 'matricula'),
    ('M-1234-AB', 'matricula'),
    ('28001', 'codigo_postal'),
])
def test_los_patrones_nuevos_encuentran_lo_suyo(texto, tipo):
    from api import patrones

    encontradas = patrones.coincidencias(texto, set(patrones.PATRONES))
    assert [c[2] for c in encontradas] == [tipo]


@pytest.mark.parametrize('texto', [
    'A58818502',   # el control no cuadra
    'Q2826004K',
    '1234 AEI',    # una matrícula no lleva vocales
    '1234 QQQ',    # ni Q
    '99999',       # no hay provincia 99
])
def test_los_patrones_nuevos_tampoco_se_inventan_nada(texto):
    from api import patrones

    assert patrones.coincidencias(texto, set(patrones.PATRONES)) == []


def test_el_codigo_postal_es_el_mas_ruidoso_y_por_eso_va_aparte():
    """Cinco cifras seguidas son muchas cosas. Se admite porque el usuario lo
    marca a propósito, y la pantalla lo deja desmarcado de serie."""
    from api import patrones

    encontradas = patrones.coincidencias('El importe fue 12500', {'codigo_postal'})
    assert [c[2] for c in encontradas] == ['codigo_postal']
    # Sin marcarlo, no molesta.
    assert patrones.coincidencias('El importe fue 12500', {'dni', 'iban'}) == []


@pytest.mark.parametrize('texto', [
    '12345678 A',               # la letra de control no cuadra: es una factura
    'X1234567 X',               # ídem con el NIE
    'ES9121000418450200051333',  # el módulo 97 no da 1
    '1234 5678 9012 3456',      # no pasa Luhn: es un número de pedido
    '123456789',                # nueve cifras, pero un teléfono no empieza por 1
])
def test_lo_que_solo_lo_parece_no_se_tacha(texto):
    """Validar es la diferencia entre anonimizar y estropear el documento."""
    from api import patrones

    assert patrones.coincidencias(texto, set(patrones.PATRONES)) == []


def test_un_iban_no_se_cuenta_ademas_como_telefono():
    """Sus grupos de cifras también casan con el teléfono; gana el más largo."""
    from api import patrones

    encontradas = patrones.coincidencias('ES91 2100 0418 4502 0005 1332',
                                         set(patrones.PATRONES))
    assert [c[2] for c in encontradas] == ['iban']


def test_un_dato_partido_en_dos_palabras_se_encuentra_entero():
    """«12345678 Z» son dos palabras para PyMuPDF, y la caja tiene que cubrir las dos."""
    from api import patrones

    palabras = [(10, 20, 30, 32, 'DNI', 0, 0, 0),
                (35, 20, 90, 32, '12345678', 0, 0, 1),
                (93, 20, 100, 32, 'Z', 0, 0, 2)]
    zonas = patrones.zonas_de_palabras(palabras, {'dni'})

    assert len(zonas) == 1
    assert zonas[0] == (35, 20, 100, 32, 'dni')


def test_no_se_junta_el_final_de_un_renglon_con_el_principio_del_siguiente():
    """Buscar de corrido inventaría datos donde sólo hay un salto de línea."""
    from api import patrones

    palabras = [(10, 20, 60, 32, '12345678', 0, 0, 0),
                (10, 40, 20, 52, 'Z', 0, 1, 0)]
    assert patrones.zonas_de_palabras(palabras, {'dni'}) == []


def test_una_expresion_que_no_compila_se_dice_y_no_revienta():
    from api import patrones

    with pytest.raises(ValueError) as fallo:
        patrones.compilar('(sin cerrar')
    assert 'no es válida' in str(fallo.value)


def test_una_expresion_demasiado_larga_no_se_acepta():
    from api import patrones

    with pytest.raises(ValueError):
        patrones.compilar('a' * (patrones.MAXIMO_PATRON + 1))


# --- la herramienta, leyendo el PDF que sale -----------------------------

def test_el_texto_desaparece_del_archivo(cliente):
    """Lo que importa no es que no se vea: es que no se pueda copiar."""
    respuesta = anonimizar(cliente, documento([
        'Contrato con Ana Ruiz',
        'DNI 12345678 Z y correo ana@ejemplo.es',
        'IBAN ES91 2100 0418 4502 0005 1332',
    ]))

    assert respuesta.status_code == 201
    assert respuesta.get_json()['tachadas'] == 3
    salida = texto_de(respuesta)
    assert '12345678' not in salida
    assert 'ana@ejemplo.es' not in salida
    assert 'ES91' not in salida


def test_tacha_el_dato_elegido_y_conserva_las_marcas_pendientes_y_los_trazos(cliente):
    from storage import storage

    with fitz.open() as pdf:
        pagina = pdf.new_page(width=300, height=200)
        pagina.draw_line((10, 45), (220, 45), width=2)
        pagina.insert_text((40, 50), '12345678 Z', fontsize=12)
        pagina.insert_text((40, 115), 'Conservar este texto', fontsize=12)
        marca = pagina.add_redact_annot(fitz.Rect(30, 101, 180, 118), fill=(0, 0, 1))
        marca.set_info(content='Pendiente de revisión')
        original = pdf.tobytes()

    respuesta = anonimizar(cliente, original, tipos=['dni'], color='blanco')
    assert respuesta.status_code == 201
    assert respuesta.get_json()['tachadas'] == 1
    ruta = storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])
    with fitz.open(ruta) as salida:
        pagina = salida[0]
        assert '12345678' not in pagina.get_text()
        assert 'Conservar este texto' in pagina.get_text()
        assert [(a.type[1], a.info['content'], tuple(a.rect)) for a in pagina.annots()] == [
            ('Redact', 'Pendiente de revisión', (30, 101, 180, 118))]
        mapa = pagina.get_pixmap()
        assert [mapa.pixel(x, 45) for x in (20, 60, 200)] == [(0, 0, 0), (255, 255, 255), (0, 0, 0)]


def test_un_documento_largo_no_se_rechaza_por_tener_muchos_datos(cliente):
    """Un contrato de trescientas páginas con un DNI en cada una es uso normal.

    El tope existe contra una expresión desbocada, no contra un documento
    grande. Medido: un PDF así da 24 coincidencias por página, así que con el
    tope en 2000 fallaba a partir de unas 84 páginas —y el mensaje culpaba a una
    expresión propia que nadie había escrito—.
    """
    renglones = [
        'Don Juan Ejemplo, DNI 12345678 Z, telefono 600 123 456,',
        'correo juan@ejemplo.es, cuenta ES91 2100 0418 4502 0005 1332.',
    ]
    archivo = fitz.open()
    for _ in range(120):
        pagina = archivo.new_page()
        for indice, texto in enumerate(renglones * 5):
            pagina.insert_text((50, 80 + indice * 20), texto, fontsize=9)
    datos = archivo.tobytes()
    archivo.close()

    respuesta = anonimizar(cliente, datos)

    assert respuesta.status_code == 201
    # 2000 era el tope viejo: el documento tiene que pasarlo holgadamente para
    # que este test siga significando algo.
    assert respuesta.get_json()['tachadas'] > 2000
    assert '12345678' not in texto_de(respuesta)


def test_el_aviso_de_demasiadas_no_culpa_a_una_expresion_que_no_existe(cliente):
    """Decir «tu expresión casa con demasiadas cosas» a quien sólo marcó DNI
    manda a buscar el problema donde no está."""
    from api.tools import anonimizar_pdf
    from errors import ApiError

    with pytest.raises(ApiError) as fallo:
        anonimizar_pdf._pasarse(5, propio=None)
    assert 'expresión' not in fallo.value.message

    with pytest.raises(ApiError) as fallo:
        anonimizar_pdf._pasarse(5, propio=object())
    assert 'expresión' in fallo.value.message


def test_los_dos_topes_de_marcas_van_juntos():
    """Si el visor admite menos marcas de las que la inspección devuelve, marcar
    en el visor funciona y **guardar** falla con otro 413. Son la misma red."""
    from api.tools import anonimizar_pdf, visor

    assert visor.MAXIMO_MARCAS >= anonimizar_pdf.MAXIMO_ZONAS


def test_lo_que_no_es_un_dato_se_queda(cliente):
    """Tachar de más estropea el documento tan bien como tachar de menos."""
    respuesta = anonimizar(cliente, documento([
        'Factura 12345678 A de Ana Ruiz',
        'Referencia 1234 5678 9012 3456',
    ]), tipos=['dni', 'tarjeta'])

    assert respuesta.status_code == 422
    assert 'No se ha encontrado' in respuesta.get_json()['error']


def test_un_escaneado_sin_texto_manda_al_ocr(cliente):
    """Devolverlo intacto haría creer que el documento está limpio."""
    archivo = fitz.open()
    archivo.new_page().draw_rect(fitz.Rect(72, 72, 300, 300), fill=(0.5, 0.5, 0.5))
    datos = archivo.tobytes()
    archivo.close()

    respuesta = anonimizar(cliente, datos)

    assert respuesta.status_code == 422
    assert 'OCR' in respuesta.get_json()['error']


def test_hay_que_marcar_algo(cliente):
    respuesta = anonimizar(cliente, documento(['nada']), tipos=[], patron='')

    assert respuesta.status_code == 400
    assert 'al menos un tipo' in respuesta.get_json()['error']


def test_una_expresion_rota_se_contesta_con_400(cliente):
    respuesta = anonimizar(cliente, documento(['nada']), tipos=[], patron='(sin cerrar')

    assert respuesta.status_code == 400
    assert 'no es válida' in respuesta.get_json()['error']


def test_un_tipo_inventado_se_contesta_con_400(cliente):
    respuesta = anonimizar(cliente, documento(['nada']), tipos=['huella-dactilar'])

    assert respuesta.status_code == 400
    assert 'huella-dactilar' in respuesta.get_json()['error']


def test_la_expresion_propia_tacha_lo_suyo(cliente):
    respuesta = anonimizar(cliente, documento(['Expediente AB-2026-0042 de Ana']),
                           tipos=[], patron=r'[A-Z]{2}-\d{4}-\d{4}')

    assert respuesta.status_code == 201
    salida = texto_de(respuesta)
    assert 'AB-2026-0042' not in salida
    assert 'Ana' in salida


def test_la_inspeccion_cuenta_sin_tocar_el_archivo(cliente):
    """Es lo que se enseña antes de un borrado que no tiene vuelta atrás."""
    ident = subir(documento(['DNI 12345678 Z', 'DNI 12345678Z otra vez', 'Tel 600123456']))

    respuesta = cliente.post('/api/tools/anonimizar-pdf/inspeccionar',
                             headers={'X-Session-Id': SESION},
                             json={'file_ids': [ident], 'tipos': TODOS})

    cuerpo = respuesta.get_json()
    assert respuesta.status_code == 200
    assert cuerpo['total'] == 3
    assert {r['tipo']: r['cuantas'] for r in cuerpo['recuento']} == {'dni': 2, 'telefono': 1}

    assert [m['tipo'] for m in cuerpo['paginas'][0]['marcas']] == ['dni', 'dni', 'telefono']

    from storage import storage
    with fitz.open(storage.path_of(SESION, ident)) as archivo:
        assert '12345678' in archivo[0].get_text()


@pytest.mark.parametrize('giro', [0, 90, 180, 270])
def test_las_zonas_que_lee_el_visor_vuelven_a_su_sitio(giro):
    """`_proporciones` tiene que ser el inverso exacto del `_rectangulos` del visor.

    El visor pinta lo que devuelve la inspección como una marca más suya. Si los
    dos no coinciden, no falla nada: salen recuadros en el sitio equivocado.
    """
    from api.tools.anonimizar_pdf import _proporciones
    from api.tools.visor import _rectangulos

    archivo = fitz.open()
    pagina = archivo.new_page(width=595, height=842)
    pagina.set_rotation(giro)
    original = (72.0, 100.0, 180.0, 115.0)

    vuelta = _rectangulos(pagina, [_proporciones(pagina, original)])[0]

    assert vuelta.x0 == pytest.approx(original[0], abs=1e-6)
    assert vuelta.y0 == pytest.approx(original[1], abs=1e-6)
    assert vuelta.x1 == pytest.approx(original[2], abs=1e-6)
    assert vuelta.y1 == pytest.approx(original[3], abs=1e-6)
    archivo.close()


def test_tacha_solo_los_caracteres_elegidos_y_coloca_la_marca_con_userunit(cliente):
    with fitz.open() as archivo:
        pagina = archivo.new_page(width=480, height=350)
        pagina.insert_text((38, 42), 'izqEXP-4801der')
        pagina.insert_text((38, 100), 'CRUCE')
        pagina.insert_text((300, 100), 'COL')
        pagina.set_cropbox(fitz.Rect(20, 10, 458, 319))
        pagina.set_rotation(90)
        archivo.xref_set_key(pagina.xref, 'UserUnit', '2.5')
        original = archivo.tobytes()
    patron = r'EXP-4801|CRUCE\s+COL'
    ident = subir(original)
    respuesta = cliente.post('/api/tools/anonimizar-pdf/inspeccionar',
                             headers={'X-Session-Id': SESION},
                             json={'file_ids': [ident], 'tipos': [], 'patron': patron})

    assert respuesta.status_code == 200
    assert respuesta.get_json()['total'] == 1
    izquierda, _, derecha, _ = respuesta.get_json()['paginas'][0]['marcas'][0]['rect']
    assert 0.88 < izquierda < derecha < 0.95
    salida = anonimizar(cliente, original, tipos=[], patron=patron)
    assert salida.status_code == 201
    assert salida.get_json()['tachadas'] == 1
    texto = texto_de(salida)
    assert 'EXP-4801' not in texto
    assert all(resto in texto for resto in ('izq', 'der', 'CRUCE', 'COL'))


@pytest.mark.parametrize('angulo,giro,unidad', [
    (5, 0, 1), (45, 0, 1), (-45, 0, 1), (135, 0, 1),
    (25, 90, 2.5), (35, 180, 1.5), (70, 270, 4),
])
@pytest.mark.parametrize('desde_visor', [False, True])
def test_tacha_solamente_los_glifos_oblicuos_de_la_coincidencia(cliente, angulo, giro, unidad, desde_visor):
    from api.pdf_geometria import matriz_visible

    with fitz.open() as pdf:
        pagina = pdf.new_page()
        origen = fitz.Point(250, 300)
        pagina.insert_text(origen, 'izqSUB-4804der', fontsize=14, morph=(origen, fitz.Matrix(angulo)))
        pagina.insert_text((130, 100), 'Texto separado', fontsize=13)
        pagina.set_cropbox(fitz.Rect(20, 30, 490, 610))
        pagina.set_rotation(giro)
        pdf.xref_set_key(pagina.xref, 'UserUnit', str(unidad))
        entrada = pdf.tobytes()

    if desde_visor:
        cabecera = {'X-Session-Id': SESION}
        archivo = {'file_ids': [subir(entrada)]}
        previa = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers=cabecera,
                              json={**archivo, 'tipos': [], 'patron': 'SUB-4804'})
        assert previa.status_code == 200, previa.get_json()
        assert previa.get_json()['total'] == 1
        marca = previa.get_json()['paginas'][0]['marcas'][0]
        assert len(marca['cuadro']) == 8
        assert marca['cuadro'][0] != marca['cuadro'][2]
        assert marca['cuadro'][1] != marca['cuadro'][3]
        resultado = cliente.post('/api/tools/visor/guardar', headers=cabecera, json={**archivo, 'tachados': [
            {'pagina': 1, 'color': 'negro', 'rects': [marca['rect']], 'cuadro': marca['cuadro']}]})
    else:
        resultado = anonimizar(cliente, entrada, tipos=[], patron=r'SUB-4804')
    assert resultado.status_code == 201, resultado.get_json()
    if not desde_visor:
        assert resultado.get_json()['tachadas'] == 1
    texto = texto_de(resultado)
    assert 'SUB-4804' not in texto
    assert {'izq', 'der', 'Texto', 'separado'} <= set(texto.split())
    from storage import storage
    ruta = storage.path_of(SESION, resultado.get_json()['files'][0]['id'])
    with fitz.open(stream=entrada, filetype='pdf') as original, fitz.open(ruta) as salida:
        assert salida[0].rotation == giro
        assert salida[0].rect == original[0].rect
        assert salida[0].cropbox == original[0].cropbox
        trazo = original[0].get_texttrace()[0]
        centro = fitz.Point(trazo['chars'][6][2]) * matriz_visible(original[0])
        pixeles = salida[0].get_pixmap()
        assert pixeles.pixel(round(centro.x), round(centro.y)) == (0, 0, 0)


def test_un_tachado_oblicuo_no_entrega_una_copia_si_borra_texto_superpuesto(cliente):
    with fitz.open() as pdf:
        pagina = pdf.new_page()
        origen = fitz.Point(250, 300)
        pagina.insert_text(origen, 'izqSUB-4804der', fontsize=14, morph=(origen, fitz.Matrix(135)))
        pagina.insert_text((130, 250), 'Texto separado', fontsize=13)
        entrada = pdf.tobytes()

    resultado = anonimizar(cliente, entrada, tipos=[], patron=r'SUB-4804')
    assert resultado.status_code == 422
    assert 'texto ajeno' in resultado.get_json()['error']
    assert 'files' not in resultado.get_json()


def test_tachado_oblicuo_borra_la_imagen_subyacente_solo_alrededor_de_la_marca(cliente):
    with fitz.open() as pdf:
        pagina = pdf.new_page()
        fondo = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 500, 700), False)
        fondo.set_rect(fondo.irect, (30, 180, 180))
        pagina.insert_image(pagina.rect, pixmap=fondo)
        origen = fitz.Point(250, 300)
        pagina.insert_text(origen, 'izqSUB-4804der', fontsize=14, morph=(origen, fitz.Matrix(45)))
        entrada = pdf.tobytes()

    resultado = anonimizar(cliente, entrada, tipos=[], patron=r'SUB-4804')
    assert resultado.status_code == 201
    from storage import storage
    ruta = storage.path_of(SESION, resultado.get_json()['files'][0]['id'])
    with fitz.open(ruta) as pdf:
        pagina = pdf[0]
        imagenes = pagina.get_images()
        assert len(imagenes) == 1
        # Los píxeles de la propia imagen prueban el borrado bajo la máscara.
        fondo = fitz.Pixmap(pdf, imagenes[0][0])
        assert fondo.pixel(236, 216) == (255, 255, 255)
        assert fondo.pixel(215, 194) == (30, 180, 180)


def _pdf_con_texto_alternativo(contenido, propiedad='ADA-4805', forma=False):
    salida = BytesIO()
    with pikepdf.Pdf.new() as pdf:
        pagina = pdf.add_blank_page(page_size=(480, 350))
        fuente = pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1,
                                    BaseFont=pikepdf.Name.Helvetica)
        alternativa = pdf.make_indirect(pikepdf.Dictionary(ActualText=pikepdf.String(propiedad)))
        pagina.Resources = pikepdf.Dictionary(
            Font=pikepdf.Dictionary(F=fuente), Properties=pikepdf.Dictionary(Propiedad=alternativa))
        if forma:
            flujo = pdf.make_stream(contenido)
            flujo.update(pikepdf.Dictionary(
                Type=pikepdf.Name.XObject, Subtype=pikepdf.Name.Form,
                BBox=pikepdf.Array([0, 0, 480, 350]), Resources=pagina.Resources))
            pagina.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Fm=flujo))
            contenido = b'/Fm Do'
        pagina.Contents = pdf.make_stream(contenido)
        pdf.save(salida)
    return salida.getvalue()


def test_tacha_el_texto_dibujado_y_las_alternativas_inline_y_nombradas(cliente):
    original = _pdf_con_texto_alternativo(
        b'/Span << /ActualText (Alias) >> BDC BT /F 12 Tf 28 298 Td (REAL-5021) Tj ET EMC\n'
        b'/Span << /ActualText <FEFF004F00430055004C0054004F002D0034003800300036> >> BDC '
        b'BT /F 12 Tf 28 260 Td (Simbolo) Tj ET EMC\n'
        b'BT /F 12 Tf 28 225 Td (Izquierda ) Tj /Span /Propiedad BDC (SimboloNombrado) Tj EMC ( Derecha) Tj ET\n'
        b'/Span << /ActualText (Etiqueta accesible intacta) >> BDC BT /F 12 Tf 28 190 Td (Accesible) Tj ET EMC'
    )
    patron = r'REAL-5021|OCULTO-4806|ADA-4805'
    previa = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                          json={'file_ids': [subir(original)], 'tipos': [], 'patron': patron})
    assert previa.status_code == 200
    assert previa.get_json()['total'] == 3
    assert set(previa.get_json()['ejemplos']) == {'REAL-5021', 'OCULTO-4806', 'ADA-4805'}

    resultado = anonimizar(cliente, original, tipos=[], patron=patron)
    assert resultado.status_code == 201
    assert resultado.get_json()['tachadas'] == 3
    from storage import storage
    ruta = storage.path_of(SESION, resultado.get_json()['files'][0]['id'])
    with fitz.open(ruta) as pdf:
        pagina = pdf[0]
        semantico = pagina.get_text()
        literal = pagina.get_text(flags=fitz.TEXTFLAGS_TEXT | fitz.TEXT_IGNORE_ACTUALTEXT)
        for dato in ('REAL-5021', 'OCULTO-4806', 'ADA-4805', 'Simbolo'):
            assert dato not in semantico and dato not in literal
        assert all(texto in semantico for texto in ('Izquierda', 'Derecha', 'Etiqueta accesible intacta'))
        assert 'Accesible' in literal
    with pikepdf.Pdf.open(ruta) as pdf:
        pagina = pdf.pages[0]
        propiedades = pagina.Resources.get('/Properties', pikepdf.Dictionary())
        assert '/Propiedad' not in propiedades
        operaciones = pikepdf.parse_content_stream(pagina, operators='BDC')
        assert [str(op.operands[1].ActualText) for op in operaciones] == ['Etiqueta accesible intacta']


@pytest.mark.parametrize('etiqueta,forma,esperada', [
    (b'/Propiedad', False, 'izqder'),
    (b'<< /ActualText (izqEXP-4801der) >>', False, 'izqder'),
    (b'<< /ActualText (izqEXP-4801der) >>', True, 'izqder'),
    (b'<< /ActualText (Etiqueta AAAA EXP-4801 doc) >>', False, 'Etiqueta AAAA  doc'),
])
def test_tacha_parte_de_una_alternativa_y_conserva_su_contexto(cliente, etiqueta, forma, esperada):
    original = _pdf_con_texto_alternativo(
        b'/Span ' + etiqueta + b' BDC BT /F 12 Tf 28 298 Td (izqEXP-4801der) Tj ET EMC',
        propiedad='izqEXP-4801der',
        forma=forma,
    )
    resultado = anonimizar(cliente, original, tipos=[], patron=r'EXP-4801')

    assert resultado.status_code == 201
    assert resultado.get_json()['tachadas'] == 1
    from storage import storage
    ruta = storage.path_of(SESION, resultado.get_json()['files'][0]['id'])
    with fitz.open(ruta) as pdf:
        dibujado = ''.join(chr(c[0]) for tramo in pdf[0].get_texttrace() for c in tramo['chars'])
        assert dibujado == 'izqder'
    with pikepdf.Pdf.open(ruta) as pdf:
        alternativas = []
        for objeto in pdf.objects:
            if isinstance(objeto, pikepdf.Stream):
                flujo = objeto.read_bytes()
                assert b'EXP-4801' not in flujo
                assert b'004500580050002D0034003800300031' not in flujo.upper()
                if b'/ActualText' in flujo:
                    for op in pikepdf.parse_content_stream(objeto, operators='BDC'):
                        propiedades = op.operands[1]
                        if isinstance(propiedades, pikepdf.Dictionary) and '/ActualText' in propiedades:
                            alternativas.append(str(propiedades.ActualText))
            elif isinstance(objeto, pikepdf.Dictionary) and '/ActualText' in objeto:
                alternativas.append(str(objeto.ActualText))
        if etiqueta == b'/Propiedad':
            alternativas = [str(pdf.pages[0].Resources.Properties.Propiedad.ActualText)]
        assert alternativas == [esperada]


def test_rechaza_el_resultado_si_todavia_contiene_una_alternativa_seleccionada(cliente, monkeypatch):
    from api.tools import anonimizar_pdf
    monkeypatch.setattr(anonimizar_pdf, 'editar_alternativas', lambda *_: None)
    original = _pdf_con_texto_alternativo(
        b'/Span /Propiedad BDC BT /F 12 Tf 28 298 Td (izqEXP-4801der) Tj ET EMC',
        propiedad='izqEXP-4801der',
    )
    respuesta = anonimizar(cliente, original, tipos=[], patron=r'EXP-4801')
    assert respuesta.status_code == 422
    assert 'texto recuperable' in respuesta.get_json()['error']
    assert 'files' not in respuesta.get_json()


def test_recorta_la_alternativa_del_arbol_estructural(cliente):
    base = _pdf_con_texto_alternativo(
        b'/Span <</MCID 0>> BDC BT /F 12 Tf 28 298 Td (izqEXP-4801der) Tj ET EMC\n'
        b'/Span <</MCID 1>> BDC BT /F 12 Tf 28 260 Td (Accesible) Tj ET EMC'
    )
    salida = BytesIO()
    with pikepdf.Pdf.open(BytesIO(base)) as pdf:
        pagina = pdf.pages[0]
        pagina.StructParents = 0
        raiz = pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.StructTreeRoot))
        etiquetas = pikepdf.Array([
            pdf.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.StructElem, S=pikepdf.Name.Span,
                                                 P=raiz, Pg=pagina.obj, K=i, ActualText=texto))
            for i, texto in enumerate(('Etiqueta AAAA EXP-4801 doc', 'Etiqueta accesible intacta'))
        ])
        raiz.K = etiquetas
        raiz.ParentTree = pdf.make_indirect(pikepdf.Dictionary(Nums=pikepdf.Array([0, etiquetas])))
        pdf.Root.StructTreeRoot = raiz
        pdf.Root.MarkInfo = pikepdf.Dictionary(Marked=True)
        pdf.save(salida)

    resultado = anonimizar(cliente, salida.getvalue(), tipos=[], patron=r'EXP-4801')

    assert resultado.status_code == 201
    assert resultado.get_json()['tachadas'] == 1
    from storage import storage
    ruta = storage.path_of(SESION, resultado.get_json()['files'][0]['id'])
    with pikepdf.Pdf.open(ruta) as pdf:
        raiz = pdf.Root.StructTreeRoot
        esperadas = ['Etiqueta AAAA  doc', 'Etiqueta accesible intacta']
        assert [str(nodo.ActualText) for nodo in raiz.K] == esperadas
        assert [str(nodo.ActualText) for nodo in raiz.ParentTree.Nums[1]] == esperadas


# --- el constructor de expresiones: probar y ver ejemplos ----------------

def probar(cliente, patron, texto):
    return cliente.post('/api/tools/anonimizar-pdf/probar', headers={'X-Session-Id': SESION},
                        json={'patron': patron, 'texto': texto})


def test_la_prueba_resalta_lo_que_casa_linea_a_linea(cliente):
    respuesta = probar(cliente, r'EXP-\d{4}', 'Ver EXP-2026 y EXP-2027\nnada\nEXP-1')

    cuerpo = respuesta.get_json()
    assert respuesta.status_code == 200
    assert cuerpo['total'] == 2
    assert cuerpo['lineas'][0] == [
        {'texto': 'Ver ', 'coincide': False}, {'texto': 'EXP-2026', 'coincide': True},
        {'texto': ' y ', 'coincide': False}, {'texto': 'EXP-2027', 'coincide': True},
    ]
    assert cuerpo['lineas'][1] == [{'texto': 'nada', 'coincide': False}]
    assert cuerpo['lineas'][2] == [{'texto': 'EXP-1', 'coincide': False}]


def test_la_prueba_no_junta_una_linea_con_la_siguiente(cliente):
    """Igual que en el documento, que se busca renglón a renglón."""
    assert probar(cliente, r'\d{8} ?Z', '12345678\nZ').get_json()['total'] == 0


def test_la_prueba_va_en_trozos_para_que_un_emoji_no_descuadre_el_resaltado(cliente):
    """Python cuenta caracteres y JavaScript unidades UTF-16: con posiciones, esto fallaría."""
    lineas = probar(cliente, r'\d+', '😀 ref 42').get_json()['lineas']
    assert lineas[0] == [{'texto': '😀 ref ', 'coincide': False}, {'texto': '42', 'coincide': True}]


def test_la_prueba_dice_por_que_no_vale_la_expresion(cliente):
    respuesta = probar(cliente, '(sin cerrar', 'hola')
    assert respuesta.status_code == 400
    assert 'no es válida' in respuesta.get_json()['error']


def test_la_prueba_no_admite_un_documento_entero(cliente):
    from api.tools import anonimizar_pdf

    respuesta = probar(cliente, 'a', 'a' * (anonimizar_pdf.MAXIMO_PRUEBA + 1))
    assert respuesta.status_code == 400


def test_los_ejemplos_son_textos_distintos_con_tope():
    from api import patrones

    propio = patrones.compilar(r'EXP-\d+')
    palabras = [(0, 0, 1, 1, 'EXP-1', 0, 0, 0), (0, 0, 1, 1, 'EXP-2', 0, 0, 1),
                (0, 0, 1, 1, 'EXP-1', 0, 1, 0), (0, 0, 1, 1, 'EXP-3', 0, 2, 0)]
    assert patrones.ejemplos_de_palabras(palabras, propio) == ['EXP-1', 'EXP-2', 'EXP-3']
    assert patrones.ejemplos_de_palabras(palabras, propio, maximo=2) == ['EXP-1', 'EXP-2']


def test_un_ejemplo_partido_en_dos_palabras_sale_entero():
    """Se busca como se tacha: con las palabras del renglón unidas por un espacio."""
    from api import patrones

    palabras = [(0, 0, 1, 1, '12345678', 0, 0, 0), (0, 0, 1, 1, 'Z', 0, 0, 1)]
    assert patrones.ejemplos_de_palabras(palabras, patrones.compilar(r'\d{8} Z')) == ['12345678 Z']


def test_la_inspeccion_ensena_ejemplos_de_la_expresion_propia(cliente):
    ident = subir(documento(['Expediente AB-2026-0042', 'y AB-2025-0001', 'otra vez AB-2026-0042']))

    cuerpo = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                          json={'file_ids': [ident], 'tipos': [], 'patron': r'[A-Z]{2}-\d{4}-\d{4}'}).get_json()

    assert cuerpo['ejemplos'] == ['AB-2026-0042', 'AB-2025-0001']
    assert cuerpo['total'] == 3


# --- lo que no está en el contenido de la página -------------------------

ENCIMA = Path(__file__).resolve().parents[2] / 'docs/paridad/anonimizar-encima-referencia.pdf'


def comprobar_encima(respuesta, *, documento_entero):
    """Mira cada objeto y cada flujo: que no se vea no significa que no esté."""
    from storage import storage
    assert respuesta.status_code == 201, respuesta.get_json()
    with fitz.open(storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])) as pdf:
        contenido = b''
        for xref in range(1, pdf.xref_length()):
            contenido += pdf.xref_object(xref).encode() + (pdf.xref_stream(xref) or b'' if pdf.xref_is_stream(xref) else b'')
        restos = [r for r in (b'ana.lopez', b'612 345 678', *([b'12345678'] if documento_entero else []))
                  if r in contenido]
        assert restos == []
        una, dos = pdf[0], pdf[1]
        assert {c.field_name: c.field_value for c in una.widgets()} == {'dni': '', 'ajeno': 'Valor ajeno'}
        assert [c.field_value for c in dos.widgets()] == ['']
        assert [a.info['content'] for a in una.annots()] == ['Nota ajena']
        assert [e['uri'] for e in una.get_links()] == ['https://ejemplo.org/']
        assert 'Texto que se conserva' in una.get_text() and 'Web ajena' in una.get_text()
        assert '12345678' not in una.get_text() + dos.get_text()
        return pdf.metadata, pdf.get_toc()


def test_tacha_campos_notas_enlaces_indice_y_metadatos(cliente):
    """Android comprueba el mismo archivo en `anonimizar.test.ts`."""
    datos = ENCIMA.read_bytes()
    informe = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                           json={'file_ids': [subir(datos)], 'tipos': TODOS}).get_json()
    assert {f['tipo']: f['cuantas'] for f in informe['recuento']} == {'dni': 4, 'correo': 2, 'telefono': 1}
    assert informe['fuera_de_pagina'] == ['metadatos', 'índice']

    metadatos, indice = comprobar_encima(anonimizar(cliente, datos), documento_entero=True)

    assert (metadatos['title'], metadatos['author']) == ('Expediente [borrado]', 'Autora ajena')
    assert [titulo for _, titulo, _ in indice] == ['Capítulo ajeno', 'Ficha [borrado]']


def test_el_visor_vacia_el_campo_y_quita_la_nota_que_se_tachan(cliente):
    """La barra quedaba debajo del campo, y el valor seguía dentro del PDF."""
    identificador = subir(ENCIMA.read_bytes())
    informe = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                           json={'file_ids': [identificador], 'tipos': TODOS}).get_json()
    respuesta = cliente.post('/api/tools/visor/guardar', headers={'X-Session-Id': SESION}, json={
        'file_ids': [identificador],
        'tachados': [{'pagina': p['pagina'], 'color': 'negro', 'rects': [m['rect']]}
                     for p in informe['paginas'] for m in p['marcas']]})

    comprobar_encima(respuesta, documento_entero=False)


def test_un_documento_con_el_dato_solo_en_el_titulo_se_puede_limpiar(cliente):
    pdf = fitz.open()
    pdf.new_page().insert_text((72, 72), 'Sin datos')
    pdf.set_metadata({'title': 'Expediente 12345678Z'})

    respuesta = anonimizar(cliente, pdf.tobytes())

    assert respuesta.status_code == 201
    from storage import storage
    with fitz.open(storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])) as limpio:
        assert limpio.metadata['title'] == 'Expediente [borrado]'


def test_la_inspeccion_dice_que_adjuntos_y_firmas_no_mira(cliente):
    """La misma muestra que `anonimizar.test.ts`: las dos versiones avisan igual."""
    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/anonimizar-sin-revisar-referencia.pdf'
    for datos, esperado in [
        (muestra.read_bytes(), {'adjuntos': ['nómina.txt', 'nota.txt'], 'firmas': 1}),
        (documento(['DNI 12345678Z']), {'adjuntos': [], 'firmas': 0}),
    ]:
        respuesta = cliente.post('/api/tools/anonimizar-pdf/inspeccionar', headers={'X-Session-Id': SESION},
                                 json={'file_ids': [subir(datos)], 'tipos': ['dni']})
        assert respuesta.json['total'] == 1
        assert respuesta.json['sin_revisar'] == esperado
