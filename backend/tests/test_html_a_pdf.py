"""«HTML a PDF»: que salga la página que se ve y que no se lleve nada más.

A diferencia del resto de la suite, aquí sí se maqueta con WeasyPrint de verdad:
lo que importa de esta herramienta —que respete el CSS del archivo y que no
lea el disco ni pida nada a la red— sólo se puede comprobar convirtiendo. Cada
documento es pequeño y tarda décimas de segundo.

Lo que se comprueba del PDF se lee con PyMuPDF: el texto, su color, su tamaño,
las medidas de la página, las imágenes que lleva y los adjuntos incrustados.
"""
import re
from pathlib import Path

import fitz
import pytest

from tests.conftest import SESION, subida

RUTA = '/api/tools/html-a-pdf'

ESTILADO = b"""<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Factura</title>
<style>
  h1 { color: #c00000; font-size: 30pt; }
  .importe { color: rgb(0, 0, 255); font-weight: bold; }
</style></head>
<body>
  <h1>Factura 2026-17</h1>
  <p>Total a pagar: <span class="importe">121,00 \xe2\x82\xac</span></p>
  <p style="color: #008000">Gracias por su confianza.</p>
</body></html>
"""


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


def subir(datos: bytes, nombre: str = 'pagina.html', sesion: str = SESION) -> str:
    from storage import storage
    return storage.save_upload(sesion, subida(datos, nombre)).id


def convertir(cliente, sesion: str = SESION, **cuerpo):
    return cliente.post(RUTA, headers={'X-Session-Id': sesion}, json=cuerpo)


def pdf_de(respuesta, indice: int = 0, sesion: str = SESION) -> fitz.Document:
    from storage import storage
    assert respuesta.status_code == 201, respuesta.get_json()
    file_id = respuesta.get_json()['files'][indice]['id']
    with open(storage.path_of(sesion, file_id), 'rb') as fh:
        return fitz.open(stream=fh.read(), filetype='pdf')


def tramos(documento: fitz.Document) -> list[dict]:
    """Cada trozo de texto con su letra, tamaño y color, de todas las páginas."""
    return [tramo for pagina in documento for bloque in pagina.get_text('dict')['blocks']
            for linea in bloque.get('lines', []) for tramo in linea['spans']]


def tramo_con(documento: fitz.Document, texto: str) -> dict:
    return next(t for t in tramos(documento) if texto in t['text'])


# --- La conversión ------------------------------------------------------------

def test_convierte_el_html_con_su_texto_y_sus_estilos(cliente):
    respuesta = convertir(cliente, file_ids=[subir(ESTILADO, 'factura.html')])

    documento = pdf_de(respuesta)
    assert respuesta.get_json()['files'][0]['name'] == 'factura.pdf'
    texto = documento[0].get_text()
    assert 'Factura 2026-17' in texto
    assert '121,00 €' in texto

    titulo = tramo_con(documento, 'Factura 2026-17')
    assert titulo['color'] == 0xC00000
    assert titulo['size'] == pytest.approx(30, abs=0.5)
    importe = tramo_con(documento, '121,00')
    assert importe['color'] == 0x0000FF
    assert 'bold' in importe['font'].lower()
    assert tramo_con(documento, 'Gracias')['color'] == 0x008000


def test_html_declara_windows_1251_y_enlaza_dos_hojas_incrustadas(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert tramo_con(documento, 'Отчёт о работе')['color'] == 0xC00000
        assert tramo_con(documento, 'Проверка текста.')['color'] == 0x0000CC


def test_html_imprime_las_reglas_de_impresion_y_enlaza_a_la_posicion_del_ancla(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-impresion-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')], pagina='carta', margen=25)
    with pdf_de(respuesta) as documento:
        assert len(documento) == 2
        assert medidas(documento) == (612, 792)
        assert tramo_con(documento, 'Texto para imprimir')['bbox'][0] == pytest.approx(25 * MM, abs=1.5)
        assert tramo_con(documento, 'Texto para imprimir')['color'] == 0x960040
        assert tramo_con(documento, 'Aviso del informe')['color'] == 0x008080
        assert 'Texto para pantalla' not in documento[0].get_text()
        enlace, = documento[0].get_links()
        assert enlace['nameddest'] == 'observaciones'
        destino = documento.resolve_names()['observaciones']
        assert destino['page'] == 1
        punto = fitz.Point(*destino['to']) * documento[1].transformation_matrix
        assert punto.y == pytest.approx(tramo_con(documento, 'Observaciones del informe')['bbox'][1], abs=18)


def test_html_imprime_hojas_importadas_data_y_respeta_su_posicion_en_la_cascada(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-css-importado-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert tramo_con(documento, 'Total de la factura')['color'] == 0x166088
        assert tramo_con(documento, 'Vencimiento a treinta días')['color'] == 0x813616
        assert tramo_con(documento, 'Aviso para otra salida')['color'] == 0x17202A
        assert tramo_con(documento, 'Estilo del documento')['color'] == 0x3E4850


def test_respeta_los_atributos_de_presentacion_del_html_antiguo(cliente):
    """Muchos programas de gestión siguen escribiendo `<font color>` y `bgcolor`."""
    respuesta = convertir(cliente, file_ids=[subir(
        b'<p><font color="#aa00aa">Antiguo</font></p>'
        b'<table><tr><td bgcolor="#00cc00" width="80">celda</td></tr></table>')])

    documento = pdf_de(respuesta)
    assert tramo_con(documento, 'Antiguo')['color'] == 0xAA00AA
    rellenos = {tuple(round(c, 1) for c in d['fill']) for d in documento[0].get_drawings() if d.get('fill')}
    assert (0.0, 0.8, 0.0) in rellenos


def test_html_antiguo_conserva_presentacion_y_prioridad_del_css(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-presentacion-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        cabecera = tramo_con(documento, 'Factura del taller')
        assert cabecera['color'] == 0x6A3818
        assert cabecera['bbox'][0] == pytest.approx(15 * MM + 18, abs=1)
        destacado = tramo_con(documento, 'Medida destacada')
        assert destacado['color'] == 0xAA00AA
        assert destacado['size'] == pytest.approx(18, abs=0.25)
        assert tramo_con(documento, 'Estilo del documento')['color'] == 0x196050
        assert tramo_con(documento, 'Selector preferente')['color'] == 0x264FBC
        assert tramo_con(documento, 'Estilo en línea')['color'] == 0x0050BD
        con_relleno = tramo_con(documento, 'Detalle con relleno')['bbox'][0]
        sin_relleno = tramo_con(documento, 'Detalle alineado')['bbox'][0]
        assert con_relleno - sin_relleno == pytest.approx(6, abs=0.25)
        rellenos = [d for d in documento[0].get_drawings() if d['fill']]
        fondo, = (d['rect'] for d in rellenos if tuple(round(v * 255) for v in d['fill']) == (212, 234, 217))
        assert fondo.width == pytest.approx(141, abs=2)
        assert len(rellenos) > 4


def test_html_bgcolor_y_align_estan_por_debajo_del_css(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-atributos-cascada-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert tramo_con(documento, 'Izquierda por CSS')['bbox'][0] < 60
        assert tramo_con(documento, 'Derecha por atributo')['bbox'][2] > 540
        assert tramo_con(documento, 'Derecha en línea')['bbox'][2] > 540
        fondos = {tuple(round(v * 255) for v in d['fill']) for d in documento[0].get_drawings() if d['fill']}
        assert fondos == {(129, 148, 204), (244, 218, 175), (240, 179, 222)}


def test_html_imprime_el_texto_css_generado_a_partir_de_atributos(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-contenido-atributos-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        texto = ' '.join(documento[0].get_text().split())
        assert 'Ref. A"4 </style> — Preparación [envío]' in texto
        assert 'Ref. B-26 — Validación [recogida]' in texto
        assert 'Sin cabecera [control]' in texto
        assert 'Nota fija: Importe sin impuestos' in texto
        assert 'Tono #d4ead9: Clasificación' in texto
        assert 'SUPRIMIDO' not in texto and 'Solo pantalla' not in texto
        assert tramo_con(documento, 'Ref. B-26')['color'] == 0x295E86


def test_html_combina_saltos_antes_y_despues_sin_insertar_paginas_en_blanco(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-saltos-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 6
        textos = [pagina.get_text() for pagina in documento]
        assert 'Portada del informe' in textos[0]
        assert 'Detalle de la factura' in textos[1] and 'Detalle en la misma página' in textos[1]
        assert 'Párrafo oculto' not in textos[1]
        assert 'Condiciones de pago' in textos[2] and 'Transferencia bancaria' in textos[2]
        assert 'Apéndice de la factura' in textos[3]
        assert textos[4].strip() == ''
        assert 'Anexo en página izquierda' in textos[5]


# --- Las opciones de página ---------------------------------------------------

SIN_MARGEN_PROPIO = (b'<html><body style="margin: 0"><p style="margin: 0">Arriba a la izquierda</p>'
                     b'</body></html>')

MM = 72 / 25.4


def medidas(documento: fitz.Document) -> tuple[float, float]:
    return round(documento[0].rect.width), round(documento[0].rect.height)


@pytest.mark.parametrize('opciones, esperado', [
    ({}, (595, 842)),                                             # A4 vertical, por defecto
    ({'pagina': 'carta'}, (612, 792)),
    ({'pagina': 'a4', 'orientacion': 'horizontal'}, (842, 595)),
    ({'pagina': 'carta', 'orientacion': 'horizontal'}, (792, 612)),
])
def test_tamano_y_orientacion_de_la_pagina(cliente, opciones, esperado):
    respuesta = convertir(cliente, file_ids=[subir(SIN_MARGEN_PROPIO)], **opciones)
    assert medidas(pdf_de(respuesta)) == esperado


def test_lo_elegido_manda_sobre_el_page_del_documento(cliente):
    """Quien elige Carta en la pantalla quiere Carta, diga lo que diga el CSS."""
    propio = b'<style>@page { size: A5 landscape; margin: 0 } body { margin: 0 }</style><p>Hola</p>'
    respuesta = convertir(cliente, file_ids=[subir(propio)], pagina='carta', margen=25)
    documento = pdf_de(respuesta)
    assert medidas(documento) == (612, 792)
    assert tramo_con(documento, 'Hola')['bbox'][0] == pytest.approx(25 * MM, abs=1.5)


@pytest.mark.parametrize('margen', [0, 10, 30])
def test_el_margen_aparta_el_texto_del_borde(cliente, margen):
    respuesta = convertir(cliente, file_ids=[subir(SIN_MARGEN_PROPIO)], margen=margen)
    x0, y0, *_ = tramo_con(pdf_de(respuesta), 'Arriba')['bbox']
    assert x0 == pytest.approx(margen * MM, abs=1.5)
    assert y0 == pytest.approx(margen * MM, abs=4)


def test_el_margen_fuera_de_rango_se_recorta(cliente):
    respuesta = convertir(cliente, file_ids=[subir(SIN_MARGEN_PROPIO)], margen=500)
    assert tramo_con(pdf_de(respuesta), 'Arriba')['bbox'][0] == pytest.approx(40 * MM, abs=1.5)


@pytest.mark.parametrize('opciones', [
    {'pagina': 'a3'},
    {'orientacion': 'diagonal'},
    {'margen': 'mucho'},
])
def test_una_opcion_que_no_existe_se_rechaza(cliente, opciones):
    respuesta = convertir(cliente, file_ids=[subir(SIN_MARGEN_PROPIO)], **opciones)
    assert respuesta.status_code == 400
    assert 'error' in respuesta.get_json()


# --- Lotes, validaciones y sesiones -------------------------------------------

def pdfs_generados(sesion: str = SESION) -> list[str]:
    from storage import storage
    carpeta = storage.session_dir(sesion)
    return sorted(nombre for nombre in __import__('os').listdir(carpeta) if nombre.endswith('.pdf'))


def test_un_lote_sale_como_un_pdf_por_archivo_y_en_orden(cliente):
    ids = [subir(b'<p>Primero</p>', 'uno.html'), subir(b'<p>Segundo</p>', 'dos.HTM'),
           subir(b'<p>Tercero</p>', 'TRES.HTML')]
    respuesta = convertir(cliente, file_ids=ids)

    assert [f['name'] for f in respuesta.get_json()['files']] == ['uno.pdf', 'dos.pdf', 'TRES.pdf']
    for indice, palabra in enumerate(['Primero', 'Segundo', 'Tercero']):
        assert palabra in pdf_de(respuesta, indice)[0].get_text()


def test_lo_que_no_es_html_se_rechaza_antes_de_convertir_nada(cliente):
    ids = [subir(b'<p>Bien</p>', 'bien.html'), subir(b'# Titulo', 'nota.md')]
    respuesta = convertir(cliente, file_ids=ids)

    assert respuesta.status_code == 400
    assert 'nota.md' in respuesta.get_json()['error']
    assert pdfs_generados() == []


def test_un_html_vacio_se_explica(cliente):
    respuesta = convertir(cliente, file_ids=[subir(b'  \n ', 'vacio.html')])
    assert respuesta.status_code == 422
    assert 'vacio.html' in respuesta.get_json()['error']


def test_sin_archivos_no_hay_nada_que_convertir(cliente):
    respuesta = convertir(cliente, file_ids=[])
    assert respuesta.status_code == 400
    assert 'HTML' in respuesta.get_json()['error']


def test_no_se_puede_convertir_el_archivo_de_otra_sesion(cliente):
    ajeno = subir(b'<p>Secreto ajeno</p>', 'ajeno.html', sesion='b' * 32)
    respuesta = convertir(cliente, file_ids=[ajeno])

    assert respuesta.status_code == 404
    assert pdfs_generados() == [] and pdfs_generados('b' * 32) == []


def test_el_resultado_queda_en_la_sesion_de_quien_lo_pide(cliente):
    respuesta = convertir(cliente, file_ids=[subir(b'<p>Mio</p>')])
    file_id = respuesta.get_json()['files'][0]['id']
    assert pdfs_generados() == [f'{file_id}.pdf']
    otra = cliente.get(f'/api/files/{file_id}/download', headers={'X-Session-Id': 'b' * 32})
    assert otra.status_code == 404


# --- Codificación -------------------------------------------------------------

@pytest.mark.parametrize('contenido', [
    '<meta charset="windows-1252"><p>Año de la señal: 5 €</p>'.encode('cp1252'),
    '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"><p>Año de la señal</p>'
    .encode('latin-1'),
    '<p>Año de la señal: 5 €</p>'.encode('utf-8'),                 # sin declarar
    '﻿<p>Año de la señal: 5 €</p>'.encode('utf-8'),           # con BOM de Windows
])
def test_respeta_la_codificacion_del_archivo(cliente, contenido):
    respuesta = convertir(cliente, file_ids=[subir(contenido)])
    assert 'Año de la señal' in pdf_de(respuesta)[0].get_text()


# --- Lo que el propio archivo trae dentro sí se pinta -------------------------

def png(color=(200, 30, 30), lado=8) -> bytes:
    import io

    from PIL import Image
    salida = io.BytesIO()
    Image.new('RGB', (lado, lado), color).save(salida, 'PNG')
    return salida.getvalue()


def data_uri(datos: bytes, tipo: str = 'image/png') -> str:
    import base64
    return f'data:{tipo};base64,{base64.b64encode(datos).decode()}'


def html(texto: str) -> bytes:
    return f'<!doctype html><html><head><meta charset="utf-8"></head><body>{texto}</body></html>'.encode()


def imagenes(documento: fitz.Document) -> int:
    """Imágenes del documento entero. `page.get_images()` no basta: un fondo CSS
    va dentro de un patrón, y las de dentro de un patrón no las cuenta."""
    return sum(1 for xref in range(1, documento.xref_length())
               if documento.xref_get_key(xref, 'Subtype')[1] == '/Image')


def test_las_imagenes_data_se_incrustan(cliente):
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        f'<img src="{data_uri(png())}" width="80">'
        f'<div style="width: 40px; height: 40px; background-image: url(\'{data_uri(png((0, 0, 200)))}\')"></div>'
    ))]))
    assert imagenes(documento) == 2


def test_html_conserva_posicion_y_repeticion_de_fondos_data(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-fondos-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert 'Etiqueta sobre un fondo' in ' '.join(pagina.get_text().split())
        mapa = pagina.get_pixmap()
        assert mapa.pixel(50, 90) == pytest.approx((245, 221, 176), abs=1)
        assert mapa.pixel(138, 83) == (188, 42, 48)
        assert mapa.pixel(46, 132) == (28, 138, 72)
        assert mapa.pixel(146, 132) == (72, 196, 205)
        assert mapa.pixel(101, 122) == (188, 42, 48)
        assert mapa.pixel(90, 149) == pytest.approx((228, 237, 247), abs=1)
        assert mapa.pixel(44, 187) == (255, 255, 255)
        assert mapa.pixel(91, 186) == pytest.approx((248, 230, 227), abs=1)
        assert mapa.pixel(152, 184) == pytest.approx((208, 32, 160), abs=1)


def test_html_pinta_fondos_y_bordes_de_celdas(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-fondos-bordes-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert 'Detalle del informe' in pagina.get_text()
        assert [enlace.get('uri') for enlace in pagina.get_links()] == ['https://ejemplo.es/detalle']
        cajas = {}
        for dibujo in pagina.get_drawings():
            if dibujo.get('fill'):
                color = tuple(round(canal * 255) for canal in dibujo['fill'])
                cajas.setdefault(color, dibujo)
        for color, alto in [((186, 222, 212), 40), ((240, 194, 121), 14), ((191, 222, 224), 30)]:
            assert cajas[color]['rect'].height == pytest.approx(alto, abs=0.1)
        assert cajas[(231, 184, 94)]['fill_opacity'] == pytest.approx(0.6)
        assert cajas[(128, 24, 64)]['fill_opacity'] == pytest.approx(0.4)
        escala = 3
        mapa = pagina.get_pixmap(matrix=fitz.Matrix(escala, escala))

        def pixel(x, y):
            return mapa.pixel(int(x * escala), int(y * escala))

        guiones = cajas[(226, 203, 216)]['rect']
        paso = guiones.width / (2 * int(guiones.width // 30) + 1)
        assert pixel(guiones.x0 + paso / 2, guiones.y0 + 2.5) == pytest.approx((16, 24, 32), abs=1)
        assert pixel(guiones.x0 + 1.5 * paso, guiones.y0 + 2.5) == pytest.approx((226, 203, 216), abs=1)
        puntos = cajas[(204, 223, 238)]['rect']
        distancia = (puntos.width - 5) / int(puntos.width // 10)
        assert pixel(puntos.x0 + 2.5 + distancia, puntos.y0 + 2.5) == pytest.approx((35, 53, 72), abs=1)
        assert pixel(puntos.x0 + 2.5 + distancia / 2, puntos.y0 + 2.5) == pytest.approx((204, 223, 238), abs=1)
        assert pixel(10, 10) == (255, 255, 255)
        assert pixel(50, 180) == pytest.approx((53, 86, 116), abs=1)


def test_html_recorta_los_fondos_redondeados(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-esquinas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'esquinas.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert 'Radios porcentuales' in pagina.get_text()
        assert [enlace.get('uri') for enlace in pagina.get_links()] == ['https://ejemplo.es/esquinas']
        trazados = pagina.get_drawings(extended=True)
        assert any(d['type'] == 'clip' and any(i[0] == 'c' for i in d['items']) for d in trazados)
        borde = next(d for d in trazados if d.get('fill_opacity') == 0.5)
        assert sum(i[0] == 'c' for i in borde['items']) == 8
        mapa = pagina.get_pixmap(matrix=fitz.Matrix(3, 3))
        papel = (53, 76, 98)
        muestras = [
            (53, 53, papel), (90, 53, (190, 222, 225)), (233, 53, (190, 222, 225)),
            (236, 96, papel), (55, 95, (190, 222, 225)),
            (263, 57, papel), (330, 54, (161, 110, 132)), (330, 59, (226, 203, 216)),
            (69, 123, papel), (94, 123, (240, 194, 121)), (200, 140, papel),
            (254, 114, papel), (270, 116, (49, 181, 128)), (390, 119, (45, 158, 183)),
            (54, 163, papel), (79, 163, (173, 120, 223)),
            (250, 163, papel), (280, 163, (58, 33, 46)), (280, 172, (255, 240, 188)),
        ]
        for x, y, esperado in muestras:
            assert mapa.pixel(x * 3, y * 3) == pytest.approx(esperado, abs=2), (x, y)


def test_html_respeta_los_anchos_fijos_y_las_celdas_combinadas(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-columnas-fijas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'columnas.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert [enlace.get('uri') for enlace in pagina.get_links()] == ['https://ejemplo.es/detalle']
        assert 'Saldo' in pagina.get_text()
        posiciones = {}
        for dibujo in pagina.get_drawings():
            if dibujo.get('fill'):
                color = tuple(round(canal * 255) for canal in dibujo['fill'])
                caja = dibujo['rect']
                posiciones.setdefault(color, []).append((caja.x0, caja.width))
        esperado = {
            (186, 222, 212): [(50.52, 80), (50.52, 100), (50.52, 100), (43.52, 132.67)],
            (240, 194, 121): [(138.52, 100), (158.52, 148), (176.19, 132.67)],
            (226, 203, 216): [(246.52, 188), (246.52, 188), (314.52, 120), (308.85, 132.67), (308.85, 132.67)],
            (204, 223, 238): [(50.52, 188), (158.52, 276), (43.52, 265.33)],
        }
        for color, cajas in esperado.items():
            assert len(posiciones[color]) == len(cajas)
            for medida, esperada in zip(posiciones[color], cajas):
                assert medida == pytest.approx(esperada, abs=0.05)
        assert posiciones[(173, 120, 223)]


def test_html_pinta_los_fondos_de_columnas_y_filas_en_su_orden(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-fondos-columnas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'fondos.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert [enlace.get('uri') for enlace in pagina.get_links()] == ['https://ejemplo.es/detalle']
        anchos = [caja[0] for caja in pagina.search_for('Cantidad')]
        assert anchos == pytest.approx([148.52], abs=0.05)
        mapa = pagina.get_pixmap(matrix=fitz.Matrix(3, 3))
        papel = (53, 86, 116)
        morado = (173, 120, 223)
        grupo = (177, 209, 228)
        muestras = [
            (54, 54, morado), (127, 73, morado), (134, 73, papel), (141, 73, grupo), (260, 73, grupo),
            (235, 103, morado), (280, 103, (240, 194, 121)),
            (51, 116, papel), (90, 120, (152, 102, 122)), (61, 121, (203, 166, 135)),
            (145, 120, (154, 137, 124)), (260, 120, (154, 137, 124)),
            (53, 161, (190, 222, 212)), (250, 161, (190, 222, 212)),
        ]
        for x, y, esperado in muestras:
            assert mapa.pixel(x * 3, y * 3) == pytest.approx(esperado, abs=2), (x, y)


@pytest.mark.parametrize(('modo', 'cortes', 'limites'), [
    ('simple', [14, 14, 14, 14, 6], [552.52, 544.52, 340.52]),
    ('doble', [10, 10, 10, 10, 10, 10, 2], [556.52, 548.52, 232.52]),
    ('mixto', [12, 12, 12, 12, 12, 2], [540.52, 532.52, 204.52]),
])
def test_html_mide_los_bordes_de_las_filas_al_paginar(cliente, modo, cortes, limites):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-fondos-columnas-referencia.html'
    html = ruta.read_text(encoding='utf-8').replace('<th>Código</th>', '<th><a href="#mov-61">Código</a></th>')
    filas = []
    for i in range(1, 63):
        etiqueta = 'Movimiento' if modo == 'doble' else 'Mov.'
        detalle = 'Importe<br>Comprobado' if modo == 'mixto' and i % 3 == 0 else 'Importe'
        estilo = ' style="vertical-align:bottom"' if modo == 'mixto' and i % 3 == 0 else ''
        ancla = ' id="mov-61"' if i == 61 else ''
        filas.append(f'<tr><td{estilo}{ancla}>{etiqueta} {i:02}</td><td>12</td><td>{detalle}</td></tr>')
    inicio = '<tr><td colspan="2"><a'
    html = html.replace(inicio, ''.join(filas) + inicio)
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'movimientos.html')], pagina='carta', orientacion='horizontal')
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(cortes)
        consecutivos = []
        for i, pagina in enumerate(documento):
            palabras = re.findall(r'(?:Mov\.|Movimiento)\s+(\d+)', pagina.get_text())
            consecutivos.extend(map(int, palabras))
            assert len(palabras) == cortes[i]
            assert pagina.get_text().count('Código') == 1
            enlaces = pagina.get_links()
            assert [enlace.get('page') for enlace in enlaces if enlace.get('page') is not None] == [len(cortes) - 1]
            assert [enlace['uri'] for enlace in enlaces if 'uri' in enlace] == (
                ['https://ejemplo.es/detalle'] if i == len(cortes) - 1 else [])
            fondos = [dibujo['rect'] for dibujo in pagina.get_drawings()
                      if tuple(round(canal * 255) for canal in dibujo.get('fill') or ()) == (173, 120, 223)]
            assert min(fondo.y0 for fondo in fondos) == pytest.approx(50.52 if i == 0 else 42.52, abs=0.05)
            final = limites[0] if i == 0 else limites[2] if i == len(cortes) - 1 else limites[1]
            assert max(fondo.y1 for fondo in fondos) == pytest.approx(final, abs=0.05)
        assert consecutivos == list(range(1, 63))


def test_html_conserva_los_degradados_como_sombreados_pdf(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-degradados-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert 'Trama del informe' in pagina.get_text()
        assert not pagina.get_images()
        assert any(documento.xref_get_key(xref, 'ShadingType')[0] == 'int'
                   for xref in range(1, documento.xref_length()))
        mapa = pagina.get_pixmap()
        puntos = [(49, 71, (178, 67, 81)), (72, 71, (133, 80, 123)), (145, 71, (58, 103, 191)),
                  (72, 96, (146, 54, 162)), (92, 96, (190, 162, 198)), (72, 104, (178, 133, 188)), (46, 140, (249, 173, 50)),
                  (53, 140, (36, 136, 71)), (61, 140, (249, 173, 50)), (68, 140, (36, 136, 71)),
                  (50, 180, (47, 59, 175)), (105, 180, (148, 150, 199)), (155, 180, (239, 232, 222))]
        for x, y, esperado in puntos:
            assert mapa.pixel(x, y) == pytest.approx(esperado, abs=2), (x, y)


def test_html_pagina_los_fondos_desplazables_y_fijos(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-fondos-paginados-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 3
        assert 'Fila 01' in documento[0].get_text()
        assert 'Fila 60' in documento[2].get_text()
        degradado = [(199, 61, 62), (187, 64, 74), (151, 75, 106)]
        for i, pagina in enumerate(documento):
            mapa = pagina.get_pixmap()
            assert mapa.pixel(15, 20) == (255, 255, 255)
            assert mapa.pixel(75, 820) == (255, 255, 255)
            assert mapa.pixel(100, 185) == pytest.approx(degradado[i], abs=2)
            assert mapa.pixel(170, 180) == (33, 115, 69)
            assert mapa.pixel(518, 72) == (230, 171, 43)
            assert mapa.pixel(500, 72) == pytest.approx((246, 250, 241), abs=1)
            y_insignia = 794 if i < 2 else 397
            assert mapa.pixel(107, y_insignia) == (230, 171, 43)


def test_un_svg_data_y_uno_en_linea_se_dibujan(cliente):
    from urllib.parse import quote
    svg = ("<svg xmlns='http://www.w3.org/2000/svg' width='50' height='50'>"
           "<rect width='50' height='50' fill='#00ff00'/></svg>")
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        f'<img src="data:image/svg+xml,{quote(svg)}">'
        '<svg width="30" height="30"><circle cx="15" cy="15" r="15" fill="#ff00ff"/></svg>'
    ))]))
    rellenos = {tuple(round(c, 2) for c in d['fill']) for d in documento[0].get_drawings() if d.get('fill')}
    assert (0.0, 1.0, 0.0) in rellenos
    assert (1.0, 0.0, 1.0) in rellenos


def test_html_conserva_tres_ilustraciones_svg_incrustadas(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-svg-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert 'Ilustraciones del informe' in pagina.get_text()
        assert 'Diagrama no disponible' in pagina.get_text()
        rellenos = {tuple(round(canal * 255) for canal in dibujo['fill']): dibujo['rect']
                    for dibujo in pagina.get_drawings() if dibujo['fill']}
        for color, ancho, alto in [((208, 32, 160), 30, 22.5), ((0, 176, 96), 36, 24), ((48, 96, 192), 42, 27)]:
            caja = rellenos[color]
            assert (caja.width, caja.height) == pytest.approx((ancho, alto), abs=0.25)


# --- Lo que no se deja hacer --------------------------------------------------

@pytest.fixture
def servidor(monkeypatch):
    """Un servidor HTTP en 127.0.0.1 que apunta cada petición que recibe.

    Sirve a todo una imagen PNG o una hoja de estilo, para que si WeasyPrint
    llegara a pedir algo, lo recibiera y lo usara. Se quitan los proxies del
    entorno: con uno puesto, la petición no llegaría aquí y el test pasaría
    sin probar nada.
    """
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    for variable in ('http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'):
        monkeypatch.delenv(variable, raising=False)
    monkeypatch.setenv('no_proxy', '*')

    pedidas = []
    imagen = png()

    class Apuntador(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 — nombre que impone http.server
            pedidas.append(self.path)
            css = self.path.endswith('.css')
            cuerpo = b'p { color: #ff0000 }' if css else imagen
            self.send_response(200)
            self.send_header('Content-Type', 'text/css' if css else 'image/png')
            self.send_header('Content-Length', str(len(cuerpo)))
            self.end_headers()
            self.wfile.write(cuerpo)

        def log_message(self, *_):
            pass

    servidor = ThreadingHTTPServer(('127.0.0.1', 0), Apuntador)
    hilo = threading.Thread(target=servidor.serve_forever, daemon=True)
    hilo.start()
    yield f'http://127.0.0.1:{servidor.server_address[1]}', pedidas
    servidor.shutdown()
    servidor.server_close()


def svg_anidado(href: str) -> str:
    """Un SVG en `data:` que a su vez pide una imagen: la puerta de atrás clásica."""
    from urllib.parse import quote
    svg = ("<svg xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink' "
           f"width='20' height='20'><image xlink:href='{href}' width='20' height='20'/></svg>")
    return f'data:image/svg+xml,{quote(svg)}'


VECTORES_DE_RED = {
    'img': '<img src="{url}/img.png">',
    'hoja de estilo': '<link rel="stylesheet" href="{url}/estilo.css"><p>x</p>',
    '@import': '<style>@import url("{url}/importado.css");</style><p>x</p>',
    'fondo css': '<div style="width: 9px; height: 9px; background-image: url(\'{url}/fondo.png\')"></div>',
    '@font-face': '<style>@font-face {{ font-family: Remota; src: url("{url}/letra.woff2") }}'
                  ' p {{ font-family: Remota }}</style><p>x</p>',
    'viñeta': '<ul style="list-style-image: url(\'{url}/vineta.png\')"><li>x</li></ul>',
    'content: url()': '<style>p::before {{ content: url("{url}/antes.png") }}</style><p>x</p>',
    'object': '<object data="{url}/objeto.png" type="image/png"></object>',
    'embed': '<embed src="{url}/embed.png" type="image/png">',
    'svg en línea': '<svg width="9" height="9"><image href="{url}/svg.png" width="9" height="9"/></svg>',
    'svg anidado en data:': '<img src="{anidado}">',
    'base': '<base href="{url}/carpeta/"><img src="relativa.png">',
    'adjunto link': '<link rel="attachment" href="{url}/adjunto.txt"><p>x</p>',
    'adjunto a': '<a rel="attachment" href="{url}/anexo.txt">anexo</a>',
}


@pytest.mark.parametrize('vector', VECTORES_DE_RED)
def test_no_pide_nada_a_la_red(cliente, servidor, vector):
    url, pedidas = servidor
    contenido = VECTORES_DE_RED[vector].format(url=url, anidado=svg_anidado(f'{url}/anidada.png'))
    respuesta = convertir(cliente, file_ids=[subir(html(contenido))])

    assert respuesta.status_code == 201, respuesta.get_json()
    assert pedidas == []


@pytest.fixture
def secretos(tmp_path):
    """Archivos del servidor que ningún HTML subido debería poder leer."""
    carpeta = tmp_path / 'secretos'
    carpeta.mkdir()
    (carpeta / 'secreto.png').write_bytes(png())
    (carpeta / 'rojo.css').write_text('p { color: #ff0000 }')
    (carpeta / 'secreto.txt').write_text('contraseña del servidor')
    return carpeta


def test_no_lee_imagenes_del_disco(cliente, secretos, monkeypatch):
    monkeypatch.chdir(secretos)  # para que una ruta relativa tuviera dónde caer
    url = secretos.as_uri()
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        f'<img src="{url}/secreto.png">'
        f'<img src="{secretos}/secreto.png">'
        '<img src="secreto.png">'
        f'<img src="{svg_anidado(url + "/secreto.png")}">'
        f'<div style="width: 9px; height: 9px; background: url(\'{url}/secreto.png\')"></div>'
    ))]))
    assert imagenes(documento) == 0


def test_una_etiqueta_base_no_abre_el_disco(cliente, secretos):
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        f'<base href="{secretos.as_uri()}/"><link rel="stylesheet" href="rojo.css">'
        '<p>Texto</p><img src="secreto.png">'
    ))]))
    assert imagenes(documento) == 0
    assert tramo_con(documento, 'Texto')['color'] != 0xFF0000


def test_una_etiqueta_base_no_convierte_los_enlaces_relativos_en_externos(cliente):
    """Aunque no se descargue nada, `<base>` no debe decidir adónde llevan los enlaces."""
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        '<base href="https://malo.example/"><p><a href="pagar.html">Pagar</a></p>'
    ))]))
    assert not any('malo.example' in (e.get('uri') or '') for e in documento[0].get_links())


def test_no_aplica_hojas_de_estilo_del_disco(cliente, secretos):
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        f'<link rel="stylesheet" href="{secretos.as_uri()}/rojo.css">'
        f'<style>@import url("{secretos.as_uri()}/rojo.css");</style><p>Texto</p>'
    ))]))
    assert tramo_con(documento, 'Texto')['color'] != 0xFF0000


def test_un_svg_no_lee_el_disco_con_entidades_externas(cliente, secretos):
    from urllib.parse import quote
    svg = (f'<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "{secretos.as_uri()}/secreto.txt">]>'
           "<svg xmlns='http://www.w3.org/2000/svg' width='300' height='40'>"
           "<text x='0' y='20'>[&x;]</text></svg>")
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        f'<p>Antes</p><img src="data:image/svg+xml,{quote(svg)}">'
    ))]))
    # El lector de XML no resuelve la entidad externa y descarta ese SVG entero;
    # lo que importa es que el secreto no llegue y el resto se convierta.
    texto = documento[0].get_text()
    assert 'Antes' in texto
    assert 'contraseña' not in texto


def test_un_documento_desmesurado_se_para_con_un_413(cliente, monkeypatch):
    from api.tools import html_a_pdf
    monkeypatch.setattr(html_a_pdf, 'MAXIMO_PAGINAS', 2)
    paginas = b''.join(b'<p style="break-after: page">Hoja</p>' for _ in range(3))

    respuesta = convertir(cliente, file_ids=[subir(paginas, 'largo.html')])
    assert respuesta.status_code == 413
    assert 'largo.html' in respuesta.get_json()['error']
    assert pdfs_generados() == []


def adjuntos(documento: fitz.Document) -> int:
    """Archivos incrustados en el documento y anotaciones de archivo adjunto."""
    anotaciones = sum(1 for pagina in documento
                      for _ in pagina.annots(types=[fitz.PDF_ANNOT_FILE_ATTACHMENT]))
    return documento.embfile_count() + anotaciones


@pytest.mark.parametrize('origen', ['disco', 'data'])
def test_no_incrusta_adjuntos(cliente, secretos, origen):
    """WeasyPrint incrusta en el PDF lo que enlaza un `rel="attachment"`. Con una
    ruta del disco sería sacar archivos del servidor dentro del PDF; con `data:`
    es meter en el PDF un archivo que no se ve. Ni lo uno ni lo otro."""
    href = (f'{secretos.as_uri()}/secreto.txt' if origen == 'disco'
            else data_uri(b'carga escondida', 'application/octet-stream'))
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        f'<link rel="attachment" href="{href}" title="adjunto">'
        f'<p><a rel="attachment" href="{href}">Anexo</a></p>'
    ))]))
    assert adjuntos(documento) == 0
    assert 'Anexo' in documento[0].get_text()


def test_no_ejecuta_javascript(cliente):
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        '<p id="x">original</p>'
        '<script>document.getElementById("x").textContent = "cambiado"; document.write("INYECTADO")</script>'
        '<p onclick="alert(1)">pulsable</p>'
    ))]))
    texto = documento[0].get_text()
    assert 'original' in texto and 'pulsable' in texto
    assert 'cambiado' not in texto and 'INYECTADO' not in texto and 'getElementById' not in texto


def test_los_enlaces_javascript_y_file_no_llegan_al_pdf(cliente, secretos):
    documento = pdf_de(convertir(cliente, file_ids=[subir(html(
        '<p><a href="javascript:alert(1)">malo</a> <a href="JaVaScRiPt:alert(2)">malo2</a> '
        f'<a href="{secretos.as_uri()}/secreto.txt">local</a> '
        '<a href="https://ejemplo.es/">web</a> <a href="mailto:ana@ejemplo.es">correo</a> '
        '<a href="#abajo">dentro</a></p><h2 id="abajo">Abajo</h2>'
    ))]))
    enlaces = documento[0].get_links()
    externos = sorted(e['uri'] for e in enlaces if e.get('uri'))
    assert externos == ['https://ejemplo.es/', 'mailto:ana@ejemplo.es']
    assert any(e.get('nameddest') == 'abajo' for e in enlaces)       # el ancla interna sigue
    assert 'malo' in documento[0].get_text() and 'local' in documento[0].get_text()


def test_html_imprime_los_contadores_css_con_su_alcance_y_formato(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-contadores-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        assert documento[0].get_text().splitlines() == [
            'Sección I: Preparación', '1 · E: Entrada (a)', '1.1 · A: Anexo (a)', '1.2 · R: Revisión (a)',
            '2 · V: Validación (a)', 'Ajuste (a)', '9 · M: Reinicio manual (a)', 'Sección II: Entrega',
            '[4] Pliego', '[4] Mismo número', '[8] Acuse', '[9] Archivo',
            'A-4: Copia interna', 'A-5: Copia externa', '06: Copia adicional', '[2]: Saldo', 'Fin · ii',
        ]
        assert tramo_con(documento, 'Sección II')['color'] == 0x295E86


def test_html_repite_la_cabecera_y_el_pie_en_una_tabla_partida(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tablas-paginadas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 4
        filas = []
        columnas = []
        for i, pagina in enumerate(documento):
            texto = pagina.get_text()
            movimientos = [int(linea.removeprefix('Movimiento ')) for linea in texto.splitlines()
                           if linea.startswith('Movimiento ')]
            filas.append(movimientos)
            assert texto.count('Referencia del registro') == texto.count('Importe provisional') == 1
            assert texto.rindex('Movimiento ') < texto.index('Importe provisional')
            assert ('Origen del registro' in texto) == ('Fin del informe' in texto) == (i == 3)
            assert sum(l.get('uri') == 'https://ejemplo.es/detalle' for l in pagina.get_links()) == 1
            columnas.append(pagina.search_for('Cifra')[0].x0)
        assert [(g[0], g[-1], len(g)) for g in filas] == [(1, 6, 6), (7, 16, 10), (17, 45, 29), (46, 52, 7)]
        assert [fila for grupo in filas for fila in grupo] == list(range(1, 53))
        assert max(columnas) - min(columnas) < 2
        assert any(l.get('page') == 2 for l in documento[0].get_links())


def test_html_aplica_el_css_de_impresion_al_svg_vectorial(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-svg-estilos-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'plano.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        assert pagina.get_images() == []
        assert tramo_con(documento, 'PLANO NORTE')['color'] == 0x295E86
        colores = {tuple(round(canal * 255) for canal in dibujo['fill']): dibujo['rect']
                   for dibujo in pagina.get_drawings() if dibujo['fill']}
        fondo = colores[(234, 172, 48)]
        assert (fondo.width, fondo.height) == pytest.approx((72, 36), abs=0.1)
        assert (216, 41, 37) not in colores
        contornos = {tuple(round(canal * 255) for canal in dibujo['color'])
                     for dibujo in pagina.get_drawings() if dibujo['color']}
        assert (85, 34, 170) in contornos
        pixeles = pagina.get_pixmap(alpha=False)
        izquierda = pixeles.pixel(round(fondo.x0 + 8), round(fondo.y0 + 7))
        derecha = pixeles.pixel(round(fondo.x1 - 8), round(fondo.y0 + 7))
        assert izquierda[0] - derecha[0] > 100


def test_html_aplica_las_capas_de_impresion_y_su_prioridad(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-capas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 1
        pagina = documento[0]
        for texto, color in [
            ('Orden de capas', 0x24674A), ('Regla sin capa', 0x5742A1),
            ('Prioridad importante', 0x285584), ('Estilo en línea', 0x245249),
            ('Detalle anidado', 0x005988), ('Capa anónima', 0x7A2C6E), ('Hoja importada', 0x167878),
            ('Valor restaurado', 0x59820A), ('Variable heredada', 0x194F87),
            ('Archivo ', 0x762348),
        ]:
            assert tramo_con(documento, texto)['color'] == color
        assert 'Archivo del informe' in pagina.get_text()
        assert 'Solo pantalla' not in pagina.get_text()
        sin_sangria = tramo_con(documento, 'Texto sin sangría')['bbox'][0]
        con_sangria = tramo_con(documento, 'Variable heredada')['bbox'][0]
        assert con_sangria - sin_sangria == pytest.approx(6 * MM, abs=0.25)
        assert tramo_con(documento, 'Alineación y fondo')['bbox'][0] < 60
        rellenos = {tuple(round(canal * 255) for canal in dibujo['fill'])
                   for dibujo in pagina.get_drawings() if dibujo['fill']}
        assert (214, 224, 233) in rellenos and (212, 234, 217) not in rellenos


def test_html_imprime_los_margenes_y_contadores_de_pagina(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-margenes-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 4
        for i, (pagina, romano, centro) in enumerate(zip(
            documento, ['IV', 'V', 'VI', 'VII'],
            ['Informe mensual', 'Página izquierda', 'Informe mensual', 'Cierre mensual'],
        )):
            texto = pagina.get_text()
            assert 'Solo pantalla' not in texto
            assert ('Contabilidad' in texto) == (i in (1, 3))
            assert ('Sin movimientos' in texto) == (i == 2)
            assert centro in texto
            assert f'Archivo {"BCD8"[i]} / {i + 5}' in texto
            folio = pagina.search_for(f'Folio {romano}')[0]
            assert folio.y1 < 15 * MM
            assert folio.x1 == pytest.approx(pagina.rect.width - 15 * MM, abs=1.5)
            contador = pagina.search_for(f'{i + 4} de 4')[0]
            assert contador.y0 > pagina.rect.height - 15 * MM
            assert contador.x1 == pytest.approx(pagina.rect.width - 15 * MM, abs=1.5)
            assert pagina.search_for('+')[0].x0 >= pagina.rect.width - 15 * MM - 0.1
            lateral = next(t for b in pagina.get_text('dict')['blocks'] for l in b.get('lines', [])
                           for t in l['spans'] if t['text'] == 'L')
            assert 0 < lateral['bbox'][0] < 15 * MM
            assert lateral['origin'][1] == pytest.approx(pagina.rect.height / 2, abs=8)
        assert tramo_con(documento, 'Folio IV')['color'] == 0x672C4C
        assert tramo_con(documento, '4 de 4')['size'] == pytest.approx(12, abs=0.25)
        for i, cuerpo in [(0, 'Apertura del informe'), (1, 'Detalle de movimientos'), (3, 'Cierre del informe')]:
            assert documento[i].search_for(cuerpo)[0].y0 > 15 * MM


def test_html_recupera_cadenas_de_las_secciones_en_los_margenes(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-cadenas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    esperados = [
        ('A I Actas iniciales', 'A I Actas iniciales', 'A I Actas iniciales', '', '[A] / [A]', 'A'),
        ('B II Balance', 'A I Actas iniciales', 'En línea', '', '[B] / [B]', 'BC'),
        ('En línea', 'En línea', 'En línea', 'En línea', '[C] / [C]', ''),
        ('Final', 'Final', 'Final', '', 'Archivo', ''),
    ]
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        for i, (pagina, valores) in enumerate(zip(documento, esperados), 1):
            primero, inicio, ultimo, anterior, signos, letra = valores
            cabecera = fitz.Rect(0, 0, pagina.rect.width, 15 * MM)
            pie = fitz.Rect(0, pagina.rect.height - 15 * MM, pagina.rect.width, pagina.rect.height)
            assert pagina.get_text(clip=cabecera).splitlines() == [
                f'Primero: {primero}', f'Inicio: {inicio}', f'Último: {ultimo}',
            ]
            assert pagina.get_text(clip=pie).splitlines() == [
                f'Anterior: {anterior}'.strip(), f'Signos: {signos}', f'Letra: {letra} · {i}/4'.replace('  ', ' '),
            ]
            assert 'Solo pantalla' not in pagina.get_text()
            assert 'oculto' not in pagina.get_text()


@pytest.mark.parametrize('orientacion', ['vertical', 'horizontal'])
def test_html_elige_la_cadena_inicial_por_el_orden_de_las_cajas_en_linea(cliente, orientacion):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-cadenas-en-linea-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')], orientacion=orientacion)
    esperados = [
        ('Base', 'Base'), ('Segundo RTL', 'Base'), ('Primero RTL', 'Primero RTL'),
        ('Segundo anidado', 'Primero RTL'), ('Tras caja vacía', 'Segundo anidado'), ('Primero anidado', 'Primero anidado'),
    ]
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        for pagina, (asignacion, inicio) in zip(documento, esperados):
            cabecera = fitz.Rect(0, 0, pagina.rect.width, 15 * MM)
            assert pagina.get_text(clip=cabecera).splitlines() == [
                f'Primero {asignacion}', f'Inicio {inicio}', f'Último {asignacion}',
            ]


@pytest.mark.parametrize(('papel', 'orientacion', 'continuaciones'), [('a4', 'vertical', 1), ('carta', 'horizontal', 2)])
@pytest.mark.parametrize('variante', ['bloques', 'parrafo', 'flotante', 'blanco', 'anonimo'])
def test_html_repite_cadenas_de_bloques_fragmentados(cliente, papel, orientacion, continuaciones, variante):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-cadenas-fragmentadas-referencia.html'
    contenido = ruta.read_text(encoding='utf-8')
    if variante == 'blanco':
        contenido = contenido.replace('<p>Registro 035</p>', '<p class="derecha">Registro 035</p>')
    elif variante == 'flotante':
        movimientos = ''.join(f'<p>Movimiento {n:03d}</p>' for n in range(1, 111))
        contenido = contenido.replace('<section id="serie"', '<aside class="nota" id="serie"').replace('</section>', '</aside>' + movimientos)
    elif variante in ('parrafo', 'anonimo'):
        registros = [f'Registro {n:03d}' for n in range(1, 111)]
        indice_enlace = 109 if variante == 'parrafo' else 108
        registros[indice_enlace] = f'<a href="#inicio">{registros[indice_enlace]}</a>'
        texto = '\n'.join(registros)
        if variante == 'parrafo':
            texto = f'<p class="lineas" id="serie" data-seccion="Serie">{texto}\n</p>'
        else:
            texto = ('<section class="lineas" id="serie" data-seccion="Serie">'
                     f'<aside class="nota">Nota auxiliar</aside>{texto}</section>')
        contenido = re.sub(r'<section id="serie".*?</section>', lambda _: texto, contenido, flags=re.S)
    con_revision = variante not in ('parrafo', 'anonimo')
    primero = ('Base', 'Base', 'Revisión' if con_revision else 'Serie', '', 'BaseSerieRevisión' if con_revision else 'BaseSerie')
    esperado = [primero]
    if variante == 'blanco':
        esperado.append(('Revisión', 'Revisión', 'Revisión', 'Revisión', ''))
    esperado += ([('Serie', 'Serie', 'Serie', '', 'Serie')] * continuaciones
                 + [('Serie', 'Serie', 'Cierre', '', 'SerieCierre'), ('Cierre', 'Cierre', 'Cierre', 'Cierre', '')])
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperado)
        registros = []
        for i, (pagina, (primera, inicio, ultima, excepto, todas)) in enumerate(zip(documento, esperado)):
            margen = 15 * MM
            cabecera = fitz.Rect(0, 0, pagina.rect.width, margen)
            cuerpo = fitz.Rect(0, margen, pagina.rect.width, pagina.rect.height - margen)
            pie = fitz.Rect(0, pagina.rect.height - margen, pagina.rect.width, pagina.rect.height)
            assert pagina.get_text(clip=cabecera).splitlines() == [f'Primero {primera}', f'Inicio {inicio}', f'Último {ultima}']
            assert pagina.get_text(clip=pie).splitlines() == [f'Excepto {excepto}'.strip(), f'Asignaciones {todas}'.strip()]
            texto = pagina.get_text(clip=cuerpo)
            if variante == 'blanco' and i == 1:
                assert not texto.strip()
            registros.extend(re.findall(r'Registro (\d{3})', texto))
            destinos = [enlace['page'] for enlace in pagina.get_links()]
            enlazado = 'Registro 109' if variante == 'anonimo' else 'Registro 110'
            assert destinos == ([0] if enlazado in texto or 'Tras el salto' in texto else [])
        assert registros == [f'{n:03d}' for n in range(1, 111)]


@pytest.mark.parametrize(('papel', 'orientacion', 'altura_viudas', 'altura_huerfanas'), [
    ('a4', 'vertical', 658, 728),
    ('carta', 'horizontal', 428, 498),
])
@pytest.mark.parametrize(('variante', 'cantidades'), [('viudas', (5, 4)), ('huerfanas', (0, 9)), ('libre', (7, 2))])
def test_html_respeta_viudas_y_huerfanas_de_parrafos(cliente, papel, orientacion, altura_viudas,
                                              altura_huerfanas, variante, cantidades):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-parrafos-viudas-referencia.html'
    contenido = ruta.read_text(encoding='utf-8')
    if variante == 'huerfanas':
        contenido = contenido.replace('658pt', f'{altura_huerfanas}pt').replace('orphans: 1; widows: 4', 'orphans: 3; widows: 2')
    else:
        contenido = contenido.replace('658pt', f'{altura_viudas}pt')
        if variante == 'libre':
            contenido = contenido.replace('widows: 4', 'widows: 1')
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        assert len(documento) == 2
        registro = 1
        for i, (pagina, cantidad) in enumerate(zip(documento, cantidades)):
            texto = pagina.get_text()
            assert re.findall(r'Bloque-(\d{3})', texto) == [f'{n:03d}' for n in range(registro, registro + cantidad)]
            assert [enlace['page'] for enlace in pagina.get_links()] == [0] * cantidad
            if i == 1:
                primero, = pagina.search_for(f'Bloque-{registro:03d}')
                cabecera, = pagina.search_for('Cabecera posterior')
                assert cabecera.y0 - primero.y0 == pytest.approx(cantidad * 14, abs=1.5)
                assert 'Registro A' in texto and 'Registro B' in texto and 'Fin del informe' in texto
            else:
                assert 'Cabecera posterior' not in texto
            registro += cantidad


@pytest.mark.parametrize(('papel', 'orientacion', 'filas'), [
    ('a4', 'vertical', (51, 52, 7)),
    ('carta', 'horizontal', (34, 35, 35, 6)),
])
@pytest.mark.parametrize(('variante', 'cabecera', 'pie'), [
    ('grupos', 'HRCI', 'PS'), ('celdas', 'I', 'S'), ('primera-vacia', '', 'S'), ('contenedores', 'THRCIM', 'PS'),
])
def test_html_repite_cadenas_de_cabeceras_y_pies_de_tabla(cliente, papel, orientacion, filas, variante, cabecera, pie):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-cadenas-tablas-referencia.html'
    contenido = ruta.read_text(encoding='utf-8')
    if variante in ('celdas', 'primera-vacia'):
        for cadena in ('H', 'R', 'P'):
            contenido = contenido.replace(f' data-cadena="{cadena}"', '')
        if variante == 'celdas':
            contenido = contenido.replace('Previo ', '').replace(' data-cadena="C"', '')
        else:
            contenido = re.sub(r'<th data-cadena="C">.*?</th>', '<th><b></b></th>', contenido)
    if variante == 'contenedores':
        contenido = contenido.replace('<table id="inventario">', '<table id="inventario" data-cadena="T">')
        contenido = contenido.replace('<tbody>', '<tbody data-cadena="M">')
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(filas) + 1
        registro = 1
        for i, (pagina, cantidad) in enumerate(zip(documento, (*filas, 0))):
            margen = 15 * MM
            cuerpo = pagina.get_text(clip=fitz.Rect(0, margen, pagina.rect.width, pagina.rect.height - margen))
            arriba = pagina.get_text(clip=fitz.Rect(0, 0, pagina.rect.width, margen)).splitlines()
            abajo = pagina.get_text(clip=fitz.Rect(0, pagina.rect.height - margen, pagina.rect.width, pagina.rect.height)).splitlines()
            numeros = list(range(registro, registro + cantidad))
            assert re.findall(r'Registro (\d{3})', cuerpo) == [f'{n:03d}' for n in numeros]
            registros_con_cadena = ''.join('V' for n in numeros if n in (3, 55, 87))
            primero = 'Base' if i == 0 else (cabecera or registros_con_cadena or 'S')[0] if cantidad else 'S'
            inicio = 'Base' if i == 0 else (cabecera or 'S')[0]
            todas = ('Base' if i == 0 else '') + cabecera + registros_con_cadena + pie if cantidad else ''
            assert arriba == [f'Primero {primero}', f'Inicio {inicio if cantidad else "S"}', 'Último S']
            assert abajo == [
                'Excepto' if cantidad else 'Excepto S',
                f'Asignaciones {todas}'.strip(),
                'Columna Base / Control' if i == 0 else 'Columna Control / Control',
            ]
            assert ('Subtotal' in cuerpo) == bool(cantidad)
            assert [enlace['page'] for enlace in pagina.get_links()] == ([0] if not cantidad or variante != 'primera-vacia' else [])
            registro += cantidad


@pytest.mark.parametrize(('papel', 'orientacion', 'filas'), [
    ('a4', 'vertical', (24, 26, 10)), ('carta', 'horizontal', (15, 16, 16, 13)),
])
def test_html_repite_cadenas_de_tablas_interiores_y_exteriores(cliente, papel, orientacion, filas):
    directorio = Path(__file__).resolve().parents[2] / 'docs/paridad'
    contenido = (directorio / 'html-tabla-interior-paginada-referencia.html').read_text(encoding='utf-8')
    plantilla = (directorio / 'html-cadenas-tablas-referencia.html').read_text(encoding='utf-8')
    margenes = plantilla[plantilla.index('  @page'):plantilla.index('  body')]
    contenido = (contenido.replace('</head>', f'<style>{margenes}[data-cadena] {{string-set: seccion attr(data-cadena)}}</style></head>')
                 .replace('<table class="resumen">', '<table class="resumen" data-cadena="T">')
                 .replace('<thead><tr><th>Cabecera general', '<thead data-cadena="H"><tr><th>Cabecera general')
                 .replace('<tfoot><tr><td colspan="2">Subtotal general', '<tfoot data-cadena="P"><tr><td colspan="2">Subtotal general')
                 .replace('<caption>Título del detalle', '<caption data-cadena="C">Título del detalle')
                 .replace('<thead><tr><th><a href="https://ejemplo.es/detalle">', '<thead data-cadena="D"><tr><th><a href="https://ejemplo.es/detalle">')
                 .replace('<tfoot><tr><td colspan="2">Subtotal del detalle', '<tfoot data-cadena="S"><tr><td colspan="2">Subtotal del detalle'))
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), 'inventario.html')], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(filas)
        registro = 1
        for i, (pagina, cantidad) in enumerate(zip(documento, filas)):
            margen = 15 * MM
            cuerpo = pagina.get_text(clip=fitz.Rect(0, margen, pagina.rect.width, pagina.rect.height - margen))
            arriba = pagina.get_text(clip=fitz.Rect(0, 0, pagina.rect.width, margen)).splitlines()
            abajo = pagina.get_text(clip=fitz.Rect(0, pagina.rect.height - margen, pagina.rect.width, pagina.rect.height)).splitlines()
            assert arriba == ['Primero T', 'Inicio T', 'Último P']
            assert abajo == ['Excepto', 'Asignaciones ' + ('THCDSP' if i == 0 else 'THDSP'), 'Columna /']
            assert re.findall(r'Registro (\d{2})', cuerpo) == [f'{n:02d}' for n in range(registro, registro + cantidad)]
            registro += cantidad


def comprobar_flotantes(documento, orientacion):
    margen = 15 * MM
    assert len(documento) == 3
    for pagina, (primero, inicio) in zip(documento, [
        ('Base', 'Base'), ('Movimientos', 'Base'), ('Inventario', 'Inventario'),
    ]):
        assert (pagina.rect.width > pagina.rect.height) == (orientacion == 'horizontal')
        cabecera = [tramo['text'] for bloque in pagina.get_text('dict')['blocks'] for linea in bloque.get('lines', [])
                    for tramo in linea['spans'] if tramo['origin'][1] < margen]
        assert cabecera == [f'Primero {primero}', f'Inicio {inicio}']

    derecha = documento[1]
    nota = derecha.search_for('Nota derecha')[0]
    detalle = derecha.search_for('Detalle al lado')[0]
    limpio = derecha.search_for('Línea que limpia el margen derecho.')[0]
    assert nota.x0 == pytest.approx(derecha.rect.width - margen - 78, abs=1.5)
    assert detalle.x0 == pytest.approx(margen, abs=1.5)
    assert detalle.y0 == pytest.approx(nota.y0, abs=1.5)
    assert limpio.y0 - detalle.y0 == pytest.approx(28, abs=1.5)
    assert [enlace['uri'] for enlace in derecha.get_links()] == ['https://ejemplo.es/derecha']

    izquierda = documento[2]
    nota = izquierda.search_for('Nota izquierda')[0]
    assert nota.x0 == pytest.approx(margen, abs=1.5)
    texto = izquierda.get_text('dict')
    lineas = [linea['spans'][0] for bloque in texto['blocks'] for linea in bloque.get('lines', [])]
    al_lado = [tramo for tramo in lineas if tramo['origin'][0] == pytest.approx(margen + 124, abs=1.5)]
    assert len(al_lado) == 4
    assert al_lado[0]['text'] == 'ALFA'
    assert al_lado[0]['color'] == 0x295E86
    assert al_lado[-1]['origin'][1] - al_lado[0]['origin'][1] == pytest.approx(42, abs=1.5)
    debajo = next(tramo for tramo in lineas if tramo['origin'][1] > al_lado[-1]['origin'][1] + 1)
    assert debajo['origin'][0] == pytest.approx(margen, abs=1.5)
    assert debajo['origin'][1] - al_lado[-1]['origin'][1] == pytest.approx(14, abs=1.5)
    assert izquierda.get_text().count('OMEGA') == 1
    enlaces = izquierda.get_links()
    assert {e['uri'] for e in enlaces if 'uri' in e} == {'https://ejemplo.es/izquierda', 'https://ejemplo.es/detalle'}
    assert [e.get('page') for e in enlaces if e['kind'] in (fitz.LINK_GOTO, fitz.LINK_NAMED)] == [0]
    grafico = next(d['rect'] for d in izquierda.get_drawings()
                   if d['fill'] and tuple(round(c * 255) for c in d['fill']) == (41, 94, 134))
    assert (grafico.x0, grafico.width, grafico.height) == pytest.approx((margen, 24, 12), abs=0.25)


@pytest.mark.parametrize('orientacion', ['vertical', 'horizontal'])
def test_html_rodea_flotantes_y_recupera_el_ancho_completo_del_parrafo(cliente, orientacion):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')], orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes(documento, orientacion)


def comprobar_flotantes_dobles(documento, orientacion, html):
    esperados = [
        ('Base', 'Base', 'Base'), ('Corto primero', 'Corto primero', 'Largo segundo'),
        ('Derecho segundo', 'Largo segundo', 'Derecho segundo'), ('Derecho segundo', 'Derecho segundo', 'Derecho segundo'),
    ]
    margen = 15 * MM
    assert len(documento) == len(esperados)
    parrafo = re.search(r'<p>(<strong>ALFA.*?OMEGA)</p>', html, re.DOTALL)[1]
    texto = re.sub(r'<[^>]+>|\s+', '', parrafo)
    for i, (pagina, (primero, inicio, ultimo)) in enumerate(zip(documento, esperados)):
        ancho = pagina.rect.width
        assert (ancho > pagina.rect.height) == (orientacion == 'horizontal')
        tramos = [t for b in pagina.get_text('dict')['blocks'] for l in b.get('lines', []) for t in l['spans']]
        cabecera = [t['text'] for t in tramos if t['origin'][1] < margen]
        assert cabecera == [f'Primero {primero}', f'Inicio {inicio}', f'Último {ultimo}']
        if i == 0:
            continue
        izquierda = pagina.search_for('Nota izquierda')[0]
        derecha = pagina.search_for('Nota derecha')[0]
        assert izquierda.x0 == pytest.approx(margen, abs=1.5)
        assert derecha.x0 == pytest.approx(ancho - margen - 110, abs=1.5)
        assert izquierda.y0 == pytest.approx(derecha.y0, abs=1.5)
        if i == 3:
            inicial = pagina.search_for('Línea central inicial.')[0]
            siguiente = pagina.search_for('Línea central siguiente.')[0]
            limpia = pagina.search_for('Línea después de ambos flotantes.')[0]
            assert [inicial.x0, siguiente.x0, limpia.x0] == pytest.approx([margen + 114, margen + 114, margen], abs=1.5)
            assert limpia.y0 - inicial.y0 == pytest.approx(28, abs=1.5)
            continue
        lineas = {}
        excluidos = ('Nota izquierda', 'Nota derecha', 'Línea después de ambos flotantes.')
        for tramo in tramos:
            if tramo['origin'][1] >= margen and tramo['text'] not in excluidos:
                lineas.setdefault(round(tramo['origin'][1], 1), []).append(tramo)
        ordenadas = [sorted(tramos, key=lambda tramo: tramo['origin'][0]) for _, tramos in sorted(lineas.items())]
        assert re.sub(r'\s+', '', ''.join(t['text'] for linea in ordenadas for t in linea)) == texto
        assert [linea[0]['origin'][0] for linea in ordenadas[:7]] == pytest.approx(
            [margen + 114] * (6 if i == 1 else 2) + [margen] * (1 if i == 1 else 5), abs=1.5,
        )
        bases = sorted(lineas)
        assert [y - bases[0] for y in bases[:7]] == pytest.approx([14 * n for n in range(7)], abs=1.5)
        extremos = [max(t['bbox'][2] for t in linea) for linea in ordenadas]
        assert max(extremos[:2]) <= ancho - margen - 122 + 1.5
        assert max(extremos[2:6] if i == 1 else extremos[6:]) > ancho - margen - 122 + 5
        enlaces = pagina.get_links()
        assert {e['uri'] for e in enlaces if 'uri' in e} == {'https://ejemplo.es/derecha', 'https://ejemplo.es/izquierda'}
        internos = [e.get('page') for e in enlaces if e['kind'] in (fitz.LINK_GOTO, fitz.LINK_NAMED)]
        assert internos and set(internos) == {0}


@pytest.mark.parametrize('orientacion', ['vertical', 'horizontal'])
def test_html_rodea_flotantes_simultaneos_y_amplia_el_parrafo_por_etapas(cliente, orientacion):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-dobles-referencia.html'
    contenido = ruta.read_bytes()
    respuesta = convertir(cliente, file_ids=[subir(contenido, 'informe.html')], orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes_dobles(documento, orientacion, contenido.decode('utf-8'))


def muestra_de_flotantes_con_salto(html, relleno):
    lineas = ''.join(f'<p>Movimiento previo {i:02}.</p>' for i in range(1, relleno + 1))
    return re.sub(r'(<!-- Inicio del relleno -->)[\s\S]*?(<!-- Fin del relleno -->)',
                  lambda marca: marca[1] + lineas + marca[2], html)


def comprobar_flotantes_con_salto(documento, papel, orientacion, relleno, html):
    margen = 15 * MM
    ancho, alto = (210 * MM, 297 * MM) if papel == 'a4' else (612, 792)
    if orientacion == 'horizontal':
        ancho, alto = alto, ancho
    valores = [
        ('Base', 'Base', 'Base'), ('Corto primero', 'Base', 'Corto primero'),
        ('Largo segundo', 'Largo segundo', 'Largo segundo'),
    ]
    assert len(documento) == len(valores)
    for pagina, (primero, inicio, ultimo) in zip(documento, valores):
        assert (pagina.rect.width, pagina.rect.height) == pytest.approx((ancho, alto), abs=0.25)
        cabecera = [t['text'] for b in pagina.get_text('dict')['blocks'] for l in b.get('lines', [])
                    for t in l['spans'] if t['origin'][1] < margen]
        assert cabecera == [f'Primero {primero}', f'Inicio {inicio}', f'Último {ultimo}']
    anterior, continuada = documento[1], documento[2]
    corto = anterior.search_for('Nota derecha')
    largo = continuada.search_for('Nota izquierda')
    assert len(corto) == len(largo) == 1
    assert not anterior.search_for('Nota izquierda')
    assert not continuada.search_for('Nota derecha')
    assert not anterior.search_for('ALFA')
    assert corto[0].x0 == pytest.approx(ancho - margen - 110, abs=1.5)
    assert largo[0].x0 == pytest.approx(margen, abs=1.5)
    previo = anterior.search_for(f'Movimiento previo {relleno:02}.')[0]
    assert corto[0].y0 - previo.y0 == pytest.approx(14, abs=1.5)
    primero = continuada.search_for('ALFA')[0]
    assert primero.y0 == pytest.approx(largo[0].y0, abs=1.5)
    assert primero.x0 == pytest.approx(margen + 114, abs=1.5)
    cuerpo = re.search(r'<p>(<strong>ALFA.*?OMEGA)</p>', html, re.DOTALL)[1]
    extraido = re.search(r'ALFA.*?OMEGA', continuada.get_text(), re.DOTALL)[0]
    assert re.sub(r'\s+', '', extraido) == re.sub(r'<[^>]+>|\s+', '', cuerpo)
    assert [enlace['uri'] for enlace in anterior.get_links()] == ['https://ejemplo.es/derecha']
    enlaces = continuada.get_links()
    assert [enlace['uri'] for enlace in enlaces if 'uri' in enlace] == ['https://ejemplo.es/izquierda']
    assert {e.get('page') for e in enlaces if e['kind'] in (fitz.LINK_GOTO, fitz.LINK_NAMED)} == {0, 1, 2}


@pytest.mark.parametrize(('papel', 'orientacion', 'relleno'), [
    ('a4', 'vertical', 52), ('a4', 'horizontal', 34), ('carta', 'vertical', 48), ('carta', 'horizontal', 35),
])
def test_html_reparte_los_flotantes_segun_lo_que_cabe_antes_del_salto(cliente, papel, orientacion, relleno):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-salto-referencia.html'
    contenido = muestra_de_flotantes_con_salto(ruta.read_text(encoding='utf-8'), relleno)
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), 'informe.html')], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes_con_salto(documento, papel, orientacion, relleno, contenido)


def muestra_de_flotantes_despues_de_tabla(html, filas):
    def fila(i):
        registro = f'Registro {i:03}'
        if i == 1:
            registro = f'<a href="#registro-final">{registro}</a>'
        atributo = ' id="registro-final"' if i == filas else ''
        return f'<tr{atributo}><td>{registro}</td><td>Movimiento ordinario {i:03}</td></tr>'

    registros = ''.join(fila(i) for i in range(1, filas + 1))
    return re.sub(r'(<!-- Inicio de filas -->)[\s\S]*?(<!-- Fin de filas -->)',
                  lambda marca: marca[1] + registros + marca[2], html)


def comprobar_flotantes_despues_de_tabla(documento, html, filas, corte, conserva_corto):
    margen = 15 * MM
    base = ('Base', 'Base', 'Base')
    cabeceras = [
        base, base,
        ('Corto primero', 'Base', 'Corto primero') if conserva_corto else base,
        ('Largo segundo', 'Largo segundo', 'Largo segundo') if conserva_corto else (
            'Corto primero', 'Corto primero', 'Largo segundo'),
    ]
    assert len(documento) == len(cabeceras)
    for i, (pagina, (primero, inicio, ultimo)) in enumerate(zip(documento, cabeceras)):
        cabecera = [t['text'] for b in pagina.get_text('dict')['blocks'] for l in b.get('lines', [])
                    for t in l['spans'] if t['origin'][1] < margen]
        assert cabecera == [f'Primero {primero}', f'Inicio {inicio}', f'Último {ultimo}']
        texto = pagina.get_text()
        registros = [int(registro) for registro in re.findall(r'Registro (\d{3})', texto)]
        assert registros == (list(range(1, corte + 1)) if i == 1 else list(range(corte + 1, filas + 1)) if i == 2 else [])
        assert texto.count('Cabecera del inventario') == texto.count('Subtotal de la tabla') == int(i in (1, 2))
        assert texto.count('Nota derecha') == int(i == (2 if conserva_corto else 3))
        assert texto.count('Nota izquierda') == int(i == 3)
    assert [enlace.get('page') for enlace in documento[1].get_links()] == [2]
    corta = documento[2 if conserva_corto else 3]
    larga = documento[3]
    nota_corta = corta.search_for('Nota derecha')[0]
    nota_larga = larga.search_for('Nota izquierda')[0]
    if conserva_corto:
        subtotal = corta.search_for('Subtotal de la tabla')[0]
        assert nota_corta.y0 - subtotal.y0 == pytest.approx(14, abs=1.5)
    else:
        assert nota_corta.y0 == pytest.approx(nota_larga.y0, abs=1.5)
    assert nota_corta.x0 == pytest.approx(corta.rect.width - margen - 110, abs=1.5)
    assert nota_larga.x0 == pytest.approx(margen, abs=1.5)
    alfa = larga.search_for('ALFA')[0]
    assert alfa.y0 == pytest.approx(nota_larga.y0, abs=1.5)
    assert alfa.x0 == pytest.approx(margen + 114, abs=1.5)
    esperado = re.search(r'<p>(<strong>ALFA.*?OMEGA)</p>', html, re.DOTALL)[1]
    extraido = re.search(r'ALFA.*?OMEGA', re.sub(r'Nota (derecha|izquierda)', '', larga.get_text()), re.DOTALL)[0]
    assert re.sub(r'\s+', '', extraido) == re.sub(r'<[^>]+>|\s+', '', esperado)
    assert [e['uri'] for e in corta.get_links() if 'uri' in e and e['uri'].endswith('/derecha')] == ['https://ejemplo.es/derecha']
    assert [e['uri'] for e in larga.get_links() if 'uri' in e and e['uri'].endswith('/izquierda')] == ['https://ejemplo.es/izquierda']
    destinos = {e.get('page') for e in larga.get_links() if e['kind'] in (fitz.LINK_GOTO, fitz.LINK_NAMED)}
    assert destinos == ({0, 2, 3} if conserva_corto else {0, 3})


@pytest.mark.parametrize(('papel', 'orientacion', 'filas', 'corte', 'conserva_corto'), [
    ('a4', 'vertical', 99, 52, True), ('a4', 'vertical', 103, 52, False),
    ('a4', 'horizontal', 65, 34, True), ('a4', 'horizontal', 67, 34, False),
    ('carta', 'vertical', 94, 48, True), ('carta', 'vertical', 95, 48, False),
    ('carta', 'horizontal', 67, 35, True), ('carta', 'horizontal', 70, 35, False),
])
def test_html_mide_los_flotantes_despues_de_paginar_la_tabla(cliente, papel, orientacion, filas, corte, conserva_corto):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-despues-de-tabla-referencia.html'
    contenido = muestra_de_flotantes_despues_de_tabla(ruta.read_text(encoding='utf-8'), filas)
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), 'informe.html')], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes_despues_de_tabla(documento, contenido, filas, corte, conserva_corto)


def muestra_de_flotante_fragmentado(html, previos, parrafo):
    def editar(grupo, limite, id_parrafo=''):
        patron = rf'(<!-- Inicio de {grupo} -->)([\s\S]*?)(<!-- Fin de {grupo} -->)'

        def fragmento(marca):
            lineas = re.findall(r'<p[^>]*>(.*?)</p>', marca[2])[:limite]
            if parrafo:
                bloques = f'<p{id_parrafo}>' + '<br>'.join(lineas) + '</p>'
            else:
                bloques = ''.join(f'<p{id_parrafo if i == 0 else ""}>{linea}</p>' for i, linea in enumerate(lineas))
            return marca[1] + bloques + marca[3]

        return re.sub(patron, fragmento, html)

    html = editar('anteriores', previos, ' id="inicio"')
    html = editar('notas', 75)
    html = editar('movimientos', 70)
    return html.replace('<aside id="lateral">', '<aside id="lateral" class="derecha">') if parrafo else html


def comprobar_flotante_fragmentado(documento, papel, orientacion, previos, capacidad, parrafo):
    horizontal = orientacion == 'horizontal'
    notas = [2, capacidad]
    if papel == 'a4' and horizontal:
        ultimo = 2 if parrafo else 1
        notas.extend([75 - sum(notas) - ultimo, ultimo])
    else:
        notas.append(75 - sum(notas))
    margen = 15 * MM
    ancho, alto = (210 * MM, 297 * MM) if papel == 'a4' else (612, 792)
    if horizontal:
        ancho, alto = alto, ancho
    assert len(documento) == len(notas)
    inicio = 1
    pagina_nota = next(i for i in range(len(notas)) if sum(notas[:i + 1]) >= 57)
    enlaces = []
    for i, (pagina, cantidad) in enumerate(zip(documento, notas)):
        texto = pagina.get_text()
        assert (pagina.rect.width, pagina.rect.height) == pytest.approx((ancho, alto), abs=0.25)
        assert [int(n) for n in re.findall(r'Nota lateral (\d{3})', texto)] == list(range(inicio, inicio + cantidad))
        assert [int(n) for n in re.findall(r'Movimiento principal (\d{3})', texto)] == list(range(inicio, min(inicio + cantidad, 71)))
        assert texto.count('Final de revisión.') == int(i == len(notas) - 1)
        if i == 0:
            nota = pagina.search_for('Nota lateral 001')[0]
            movimiento = pagina.search_for('Movimiento principal 001')[0]
            anterior = pagina.search_for(f'Texto anterior {previos:02}')[0]
            assert nota.y0 - anterior.y0 == pytest.approx(14, abs=1.5)
            assert nota.y0 == pytest.approx(movimiento.y0, abs=1.5)
            assert nota.x0 == pytest.approx(ancho - margen - 122 if parrafo else margen, abs=1.5)
            assert movimiento.x0 == pytest.approx(margen if parrafo else margen + 134, abs=1.5)
        enlaces.extend((i, e.get('page')) for e in pagina.get_links() if e['kind'] in (fitz.LINK_GOTO, fitz.LINK_NAMED))
        inicio += cantidad
    assert set(enlaces) == {(0, 0), (0, pagina_nota), (len(notas) - 1, 0)}
    assert [e['uri'] for p in documento for e in p.get_links() if 'uri' in e] == ['https://ejemplo.es/detalle']


@pytest.mark.parametrize(('papel', 'orientacion', 'previos', 'capacidad'), [
    ('a4', 'vertical', 52, 54), ('a4', 'horizontal', 34, 36),
    ('carta', 'vertical', 48, 50), ('carta', 'horizontal', 35, 37),
])
@pytest.mark.parametrize('parrafo', [False, True])
def test_html_fragmenta_el_contenido_del_flotante_desde_el_primer_folio(cliente, papel, orientacion, previos, capacidad, parrafo):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotante-fragmentado-referencia.html'
    contenido = muestra_de_flotante_fragmentado(ruta.read_text(encoding='utf-8'), previos, parrafo)
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), 'informe.html')], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotante_fragmentado(documento, papel, orientacion, previos, capacidad, parrafo)


def muestra_de_flotantes_simultaneos_fragmentados(html, previos, izq, der, parrafo):
    def editar(grupo, cantidad, linea_unica=False, id_inicial='', id_final=''):
        patron = rf'(<!-- Inicio de {grupo} -->)([\s\S]*?)(<!-- Fin de {grupo} -->)'

        def fragmento(marca):
            lineas = [linea for bloque in re.findall(r'<p[^>]*>(.*?)</p>', marca[2], re.DOTALL)
                      for linea in bloque.splitlines()][:cantidad]
            if id_final:
                lineas = [re.sub(r'</?span[^>]*>', '', linea) for linea in lineas]
                lineas[-1] = f'<span id="{id_final}">{lineas[-1]}</span>'
            if linea_unica:
                bloques = '<p class="lineas">' + '\n'.join(lineas) + '</p>'
            else:
                bloques = ''.join(f'<p{id_inicial if i == 0 else ""}>{linea}</p>' for i, linea in enumerate(lineas))
            return marca[1] + bloques + marca[3]

        return re.sub(patron, fragmento, html)

    html = editar('anteriores', previos, id_inicial=' id="inicio"')
    html = editar('izquierdas', izq, parrafo, id_final='nota-izquierda-final')
    html = editar('derechas', der, parrafo)
    return editar('movimientos', 80, parrafo)


def comprobar_flotantes_simultaneos_fragmentados(
        documento, papel, orientacion, previos, capacidad, izq, der, parrafo, mismo_lado=False):
    horizontal = orientacion == 'horizontal'
    margen = 15 * MM
    ancho, alto = (210 * MM, 297 * MM) if papel == 'a4' else (612, 792)
    if horizontal:
        ancho, alto = alto, ancho
    capacidades = [2, capacidad, capacidad, capacidad]
    laterales = capacidades.copy()
    if horizontal and papel == 'a4' and parrafo:
        laterales[2] -= 1
    assert len(documento) == (3 if 2 + 2 * capacidad >= 80 else 4)
    pagina_fin_izq = next(i for i in range(len(documento)) if sum(laterales[:i + 1]) >= izq)
    enlaces = []
    for i, pagina in enumerate(documento):
        texto = pagina.get_text()
        assert (pagina.rect.width, pagina.rect.height) == pytest.approx((ancho, alto), abs=0.25)
        inicio_lado, fin_lado = sum(laterales[:i]) + 1, sum(laterales[:i + 1]) + 1
        inicio, fin = sum(capacidades[:i]) + 1, sum(capacidades[:i + 1]) + 1
        for etiqueta, total in [('Nota izquierda', izq), ('Nota derecha', der), ('Movimiento principal', 80)]:
            lateral = etiqueta != 'Movimiento principal'
            desde, hasta = (inicio_lado, fin_lado) if lateral else (inicio, fin)
            assert [int(n) for n in re.findall(rf'{etiqueta} (\d{{3}})', texto)] == list(range(desde, min(total + 1, hasta)))
        assert texto.count('Final de revisión.') == int(i == len(documento) - 1)
        if i == 0:
            izquierda = pagina.search_for('Nota izquierda 001')[0]
            derecha = pagina.search_for('Nota derecha 001')[0]
            anterior = pagina.search_for(f'Texto anterior {previos:03}')[0]
            assert izquierda.y0 - anterior.y0 == pytest.approx(14, abs=1.5)
            assert derecha.y0 == pytest.approx(izquierda.y0, abs=1.5)
            assert izquierda.x0 == pytest.approx(margen, abs=1.5)
            assert derecha.x0 == pytest.approx(margen + 124 if mismo_lado else ancho - margen - 99, abs=1.5)
        estrechas = max(0, izq - inicio_lado + 1) if i == pagina_fin_izq else capacidad if i < pagina_fin_izq else 0
        if mismo_lado and inicio_lado <= der:
            linea, = pagina.search_for(f'Nota derecha {inicio_lado:03}')
            assert linea.x0 == pytest.approx(margen + (124 if inicio_lado <= izq else 0), abs=1.5)
        for n in range(inicio, min(81, fin)):
            linea = pagina.search_for(f'Movimiento principal {n:03}')[0]
            if mismo_lado and n <= der:
                reserva = 109 + (124 if inicio_lado <= izq else 0)
            else:
                reserva = 124 if n - inicio < estrechas else 0
            assert linea.x0 == pytest.approx(margen + reserva, abs=1.5)
        enlaces.extend((i, e.get('page')) for e in pagina.get_links() if e['kind'] in (fitz.LINK_GOTO, fitz.LINK_NAMED))
    assert set(enlaces) == {(0, 0), (0, pagina_fin_izq), (len(documento) - 1, 0)}
    assert [e['uri'] for p in documento for e in p.get_links() if 'uri' in e] == ['https://ejemplo.es/detalle']


@pytest.mark.parametrize(('papel', 'orientacion', 'previos', 'capacidad', 'izq', 'der', 'parrafo'), [
    ('a4', 'vertical', 52, 54, 75, 75, True), ('a4', 'vertical', 52, 54, 45, 75, False),
    ('a4', 'horizontal', 34, 36, 75, 75, True), ('a4', 'horizontal', 34, 36, 75, 45, False),
    ('carta', 'vertical', 48, 50, 75, 75, True), ('carta', 'vertical', 48, 50, 75, 45, False),
    ('carta', 'horizontal', 35, 37, 75, 75, True), ('carta', 'horizontal', 35, 37, 2, 75, False),
])
def test_html_fragmenta_dos_flotantes_y_recupera_el_ancho_del_parrafo(
        cliente, papel, orientacion, previos, capacidad, izq, der, parrafo):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-simultaneos-fragmentados-referencia.html'
    contenido = muestra_de_flotantes_simultaneos_fragmentados(ruta.read_text(encoding='utf-8'), previos, izq, der, parrafo)
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), 'informe.html')], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes_simultaneos_fragmentados(documento, papel, orientacion, previos, capacidad, izq, der, parrafo)


@pytest.mark.parametrize(('papel', 'orientacion', 'previos', 'capacidad', 'izq', 'der'), [
    ('a4', 'vertical', 52, 54, 45, 75), ('a4', 'horizontal', 34, 36, 75, 45),
    ('carta', 'vertical', 48, 50, 75, 45), ('carta', 'horizontal', 35, 37, 2, 75),
])
def test_html_fragmenta_flotantes_del_mismo_lado(cliente, papel, orientacion, previos, capacidad, izq, der):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-simultaneos-fragmentados-referencia.html'
    contenido = muestra_de_flotantes_simultaneos_fragmentados(ruta.read_text(encoding='utf-8'), previos, izq, der, False)
    contenido = contenido.replace('float: right; width: 99pt; margin-left: 10pt;',
                                  'float: left; width: 99pt; margin-right: 10pt;')
    respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes_simultaneos_fragmentados(
            documento, papel, orientacion, previos, capacidad, izq, der, False, mismo_lado=True)


def comprobar_flotantes_del_mismo_lado(documento, papel, orientacion):
    assert len(documento) == 4
    margen = 15 * 72 / 25.4
    for i, pagina in enumerate(documento):
        assert (pagina.rect.width > pagina.rect.height) == (orientacion == 'horizontal')
        ancho = {'a4': 210 * 72 / 25.4, 'carta': 612}[papel] if orientacion == 'vertical' else {
            'a4': 297 * 72 / 25.4, 'carta': 792}[papel]
        assert pagina.rect.width == pytest.approx(ancho, abs=1)
        derecha = i >= 2
        borde = pagina.rect.width - margen if derecha else margen
        notas = [pagina.search_for(f'Nota {nombre}') for nombre in ('exterior', 'interior')]
        assert all(len(nota) == 1 for nota in notas)
        exterior, interior = [nota[0] for nota in notas]
        assert exterior.y0 == pytest.approx(interior.y0, abs=1.5)
        assert (exterior.x1 if derecha else exterior.x0) == pytest.approx(borde, abs=1.5)
        assert (interior.x1 if derecha else interior.x0) == pytest.approx(
            borde + (-80 if derecha else 80), abs=1.5)
        reservas = [192, 192, 80, 80, 0, 0] if i % 2 == 0 else [192, 192, 192, 192, 0, 0]
        for n, reserva in enumerate(reservas, 1):
            linea, = pagina.search_for(f'Movimiento {n}')
            assert linea.y0 == pytest.approx(exterior.y0 + (n - 1) * 14, abs=1.5)
            assert (linea.x1 if derecha else linea.x0) == pytest.approx(
                borde + (-reserva if derecha else reserva), abs=1.5)
        assert {enlace.get('uri') for enlace in pagina.get_links()} == {
            'https://ejemplo.es/exterior', 'https://ejemplo.es/interior'}


@pytest.mark.parametrize(('papel', 'orientacion'), [('a4', 'vertical'), ('carta', 'horizontal')])
def test_html_rodea_flotantes_del_mismo_lado(cliente, papel, orientacion):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-mismo-lado-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes_del_mismo_lado(documento, papel, orientacion)


def comprobar_flotantes_escalonados(documento, papel, orientacion):
    assert len(documento) == 8
    margen = 15 * MM
    ancho, alto = (210 * MM, 297 * MM) if papel == 'a4' else (612, 792)
    if orientacion == 'horizontal':
        ancho, alto = alto, ancho
    for i, pagina in enumerate(documento):
        assert (pagina.rect.width, pagina.rect.height) == pytest.approx((ancho, alto), abs=1)
        primero = 'izquierda' if i in (0, 1, 4, 5) else 'derecha'
        segundo = 'izquierda' if 2 <= i <= 5 else 'derecha'
        bordes = {'izquierda': margen, 'derecha': ancho - margen}
        sentidos = {'izquierda': 1, 'derecha': -1}
        primera, = pagina.search_for('Nota primera')
        segunda, = pagina.search_for('Nota segunda')
        assert segunda.y0 - primera.y0 == pytest.approx(28, abs=1.5)
        assert (primera.x0 if primero == 'izquierda' else primera.x1) == pytest.approx(bordes[primero], abs=1.5)
        assert (segunda.x0 if segundo == 'izquierda' else segunda.x1) == pytest.approx(
            bordes[segundo] + sentidos[segundo] * (80 if primero == segundo else 0), abs=1.5)
        primera_reserva = {primero: 80}
        dos_reservas = {**primera_reserva, segundo: 112 + primera_reserva.get(segundo, 0)}
        final = primera_reserva if i % 2 == 0 else {segundo: dos_reservas[segundo]}
        for n, (nombre, reservas) in enumerate(zip(
                ('Antes', 'Durante', 'Después', 'Libre'), (primera_reserva, dos_reservas, final, {}))):
            for d, (lado, borde) in enumerate(bordes.items()):
                rect, = pagina.search_for(f'{nombre} a la {lado}')
                assert rect.y0 - primera.y0 == pytest.approx(28 * n + 14 * d, abs=1.5)
                assert (rect.x0 if lado == 'izquierda' else rect.x1) == pytest.approx(
                    borde + sentidos[lado] * reservas.get(lado, 0), abs=1.5)
        assert {enlace.get('uri') for enlace in pagina.get_links()} == {
            'https://ejemplo.es/primera', 'https://ejemplo.es/segunda'}


@pytest.mark.parametrize(('papel', 'orientacion'), [('a4', 'vertical'), ('carta', 'horizontal')])
def test_html_rodea_flotantes_escalonados(cliente, papel, orientacion):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-escalonados-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_flotantes_escalonados(documento, papel, orientacion)


def comprobar_salto_de_flotantes_escalonados(documento):
    assert len(documento) == 2
    margen = 15 * MM
    primera, segunda = documento
    assert sorted(primera.get_text().splitlines()) == ['Inicio del documento', 'Nota primera', 'Texto entre las notas']
    assert sorted(segunda.get_text().splitlines()) == [
        'Fin del documento', 'Línea al margen derecho', 'Nota segunda', 'Siguiente línea derecha', 'Texto junto a la nota']
    nota_inicial, = primera.search_for('Nota primera')
    nota_tardia, = segunda.search_for('Nota segunda')
    comienzo, = primera.search_for('Inicio del documento')
    inicial, = primera.search_for('Texto entre las notas')
    siguiente, = segunda.search_for('Texto junto a la nota')
    derecha, = segunda.search_for('Línea al margen derecho')
    assert inicial.y0 == pytest.approx(nota_inicial.y0, abs=1.5)
    assert siguiente.y0 == pytest.approx(nota_tardia.y0, abs=1.5)
    assert inicial.x0 == pytest.approx(margen + 80, abs=1.5)
    assert siguiente.x0 == pytest.approx(margen, abs=1.5)
    assert derecha.x1 == pytest.approx(segunda.rect.width - margen - 112, abs=1.5)
    altura_anterior = 490 if primera.rect.width > primera.rect.height else 728
    assert nota_inicial.y0 - comienzo.y0 == pytest.approx(altura_anterior, abs=1.5)
    assert nota_tardia.y0 < margen + 14
    for pagina in documento:
        enlace, = pagina.get_links()
        assert enlace.get('page') == 0


@pytest.mark.parametrize(('papel', 'orientacion', 'altura'), [('a4', 'vertical', 728), ('carta', 'horizontal', 490)])
def test_html_reubica_el_segundo_de_dos_flotantes_escalonados(cliente, papel, orientacion, altura):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-escalonados-salto-referencia.html'
    contenido = ruta.read_bytes().replace(b'height: 728pt', f'height: {altura}pt'.encode())
    respuesta = convertir(cliente, file_ids=[subir(contenido, ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_salto_de_flotantes_escalonados(documento)


def comprobar_flotantes_multiples(documento):
    assert len(documento) == 5
    margen = 15 * MM
    reservas = [
        [(172, 112), (172, 0), (80, 0), (0, 0)],
        [(172, 112), (172, 112), (172, 0), (0, 0)],
        [(172, 200), (172, 112), (80, 112), (80, 0), (0, 0)],
        [(0, 292), (0, 292), (0, 292), (0, 0)],
    ]
    for i, pagina in enumerate(documento):
        nombres = ('a', 'b', 'c', 'd') if i in (2, 4) else ('c', 'd', 'b') if i == 3 else ('a', 'b', 'c')
        notas = {n: pagina.search_for(f'Nota {n.upper()}')[0] for n in nombres}
        arriba = notas[nombres[0]].y0
        borde_derecho = pagina.rect.width - margen
        for n, rect in notas.items():
            assert rect.y0 == pytest.approx(arriba, abs=1.5)
            if n in ('c', 'd') or i == 3:
                reserva = {'c': 0, 'd': 112, 'b': 200}[n]
                assert rect.x1 == pytest.approx(borde_derecho - reserva, abs=1.5)
            else:
                assert rect.x0 == pytest.approx(margen + (80 if n == 'b' else 0), abs=1.5)
        urls = {f'https://ejemplo.es/{n}' for n in nombres}
        if i < len(reservas):
            for n, (izquierda, derecha) in enumerate(reservas[i], 1):
                linea_a, = pagina.search_for(f'Movimiento {n} A')
                linea_b, = pagina.search_for(f'Movimiento {n} B')
                assert linea_a.x0 == pytest.approx(margen + izquierda, abs=1.5)
                assert linea_b.x1 == pytest.approx(borde_derecho - derecha, abs=1.5)
                assert linea_a.y0 == pytest.approx(arriba + 28 * (n - 1), abs=1.5)
                assert linea_b.y0 == pytest.approx(linea_a.y0 + 14, abs=1.5)
        else:
            for n, izquierda in enumerate([172] * 4 + [80] * 4 + [0] * 2, 1):
                linea, = pagina.search_for(f'Movimiento {n:02}')
                assert linea.x0 == pytest.approx(margen + izquierda, abs=1.5)
                assert linea.y0 == pytest.approx(arriba + 14 * (n - 1), abs=1.5)
            urls.add('https://ejemplo.es/texto')
        assert {enlace.get('uri') for enlace in pagina.get_links()} == urls


def comprobar_paginacion_de_flotantes_multiples(documento, capacidad):
    assert len(documento) == (5 if capacidad == 54 else 6)
    margen = 15 * MM
    primera, segunda = documento[0], documento[1]
    assert set(primera.get_text().splitlines()) == {'Inicio de las notas breves', 'Nota breve A', 'Nota breve B', 'Detalle A'}
    assert set(segunda.get_text().splitlines()) == {'Nota breve C', 'Texto junto a la nota', 'Línea al margen derecho'}
    assert primera.search_for('Nota breve B')[0].x0 == pytest.approx(margen + 80, abs=1.5)
    assert segunda.search_for('Línea al margen derecho')[0].x1 == pytest.approx(segunda.rect.width - margen - 112, abs=1.5)
    assert [enlace.get('page') for p in (primera, segunda) for enlace in p.get_links()] == [0, 0, 0]
    inicio = 1
    for i in range(2, len(documento)):
        pagina = documento[i]
        cantidad = 2 if i == 2 else capacidad
        texto = pagina.get_text()
        for etiqueta, total in [('Nota A', 75), ('Nota B', 45), ('Nota C', 75), ('Nota D', 2), ('Movimiento', 80)]:
            esperados = range(inicio, min(inicio + cantidad, total + 1))
            assert [int(n) for n in re.findall(rf'{etiqueta} (\d{{3}})', texto)] == list(esperados)
        for n in range(inicio, min(inicio + cantidad, 81)):
            linea, = pagina.search_for(f'Movimiento {n:03}')
            reserva = 172 if n <= 45 else 80 if n <= 75 else 0
            assert linea.x0 == pytest.approx(margen + reserva, abs=1.5)
        assert [enlace.get('page') for enlace in pagina.get_links()] == ([4] if i == 2 else [])
        inicio += cantidad


@pytest.mark.parametrize(('papel', 'orientacion', 'altura', 'capacidad'), [
    ('a4', 'vertical', 728, 54), ('carta', 'horizontal', 490, 37),
])
def test_html_rodea_tres_o_mas_flotantes(cliente, papel, orientacion, altura, capacidad):
    carpeta = Path(__file__).resolve().parents[2] / 'docs/paridad'
    for sufijo in ('', '-paginados'):
        ruta = carpeta / f'html-flotantes-multiples{sufijo}-referencia.html'
        contenido = ruta.read_bytes().replace(b'height: 728pt', f'height: {altura}pt'.encode())
        respuesta = convertir(cliente, file_ids=[subir(contenido, ruta.name)], pagina=papel, orientacion=orientacion)
        with pdf_de(respuesta) as documento:
            if sufijo:
                comprobar_paginacion_de_flotantes_multiples(documento, capacidad)
            else:
                comprobar_flotantes_multiples(documento)


def comprobar_tramos_de_flotantes(documento):
    assert len(documento) == 4
    margen = 15 * MM
    notas = [
        [('A', False, 0, 0), ('C', True, 0, 28), ('B', False, 80, 56)],
        [('A', True, 0, 0), ('C', False, 0, 28), ('B', True, 80, 56), ('D', False, 112, 84)],
        [('A', False, 0, 0), ('B', False, 80, 14), ('C', True, 0, 70)],
        [('A', False, 0, 0), ('B', False, 80, 14), ('C', True, 0, 98)],
    ]
    reservas = [
        [(80, 0), (80, 112), (172, 112), (80, 0), (0, 0)],
        [(0, 80), (112, 80), (112, 172), (200, 172), (200, 172), (0, 0)],
        [(172, 0), (172, 0), (172, 112), (0, 112), (0, 0), (0, 0)],
    ]
    for i, pagina in enumerate(documento):
        arriba = pagina.search_for('Nota A')[0].y0
        borde_derecho = pagina.rect.width - margen
        for nombre, derecha, reserva, desfase in notas[i]:
            nota, = pagina.search_for(f'Nota {nombre}')
            assert nota.y0 == pytest.approx(arriba + desfase, abs=1.5)
            assert (nota.x1 if derecha else nota.x0) == pytest.approx(
                borde_derecho - reserva if derecha else margen + reserva, abs=1.5)
        urls = {f'https://ejemplo.es/{nombre.lower()}' for nombre, *_ in notas[i]}
        if i < len(reservas):
            for n, (izquierda, derecha) in enumerate(reservas[i], 1):
                linea_a, = pagina.search_for(f'Movimiento {n} A')
                linea_b, = pagina.search_for(f'Movimiento {n} B')
                assert linea_a.x0 == pytest.approx(margen + izquierda, abs=1.5)
                assert linea_b.x1 == pytest.approx(borde_derecho - derecha, abs=1.5)
                assert linea_a.y0 == pytest.approx(arriba + 28 * (n - 1) + (14 if i == 2 else 0), abs=1.5)
                assert linea_b.y0 == pytest.approx(linea_a.y0 + 14, abs=1.5)
        else:
            for n in range(1, 7):
                linea, = pagina.search_for(f'Movimiento {n:02}')
                assert linea.x0 == pytest.approx(margen + 172, abs=1.5)
                assert linea.y0 == pytest.approx(arriba + 14 * n, abs=1.5)
            urls.add('https://ejemplo.es/texto')
        assert {enlace.get('uri') for enlace in pagina.get_links()} == urls


def comprobar_parrafo_entre_flotantes_escalonados(documento, horizontal):
    cantidades = ([(5, 3, 4, 2, 2), (37, 37, 37, 6, 37), (33, 5, 34, 0, 37), (0, 0, 0, 0, 4)]
                 if horizontal else [(4, 2, 3, 1, 0), (54, 43, 54, 7, 54), (17, 0, 18, 0, 26)])
    assert len(documento) == len(cantidades)
    margen = 15 * MM
    inicio = [1] * 5
    for i, pagina in enumerate(documento):
        texto = pagina.get_text()
        inicio_mov = inicio[4]
        for s, (etiqueta, cantidad) in enumerate(zip(('Nota A', 'Nota B', 'Nota C', 'Nota D', 'Movimiento'), cantidades[i])):
            assert [int(n) for n in re.findall(rf'{etiqueta} (\d{{3}})', texto)] == list(range(inicio[s], inicio[s] + cantidad))
            inicio[s] += cantidad
        arriba = None
        for n in range(inicio_mov, inicio[4]):
            linea, = pagina.search_for(f'Movimiento {n:03}')
            if arriba is None:
                arriba = linea.y0
            reserva = 172 if n <= (44 if horizontal else 43) else 80 if n <= (72 if horizontal else 71) else 0
            assert linea.x0 == pytest.approx(margen + reserva, abs=1.5)
            assert linea.y0 - arriba == pytest.approx(14 * (n - inicio_mov), abs=1.5)
        enlaces = pagina.get_links()
        internos = {e['page'] for e in enlaces if 'page' in e}
        assert internos == ({0, 2} if horizontal and i == 0 else {0} if i == 0 else {2} if i == 1 and not horizontal else set())
        assert {e['uri'] for e in enlaces if 'uri' in e} == (
            {'https://ejemplo.es/detalle'} if i == (2 if horizontal else 1) else set())


@pytest.mark.parametrize(('papel', 'orientacion', 'altura'), [('a4', 'vertical', 700), ('carta', 'horizontal', 448)])
def test_html_rodea_tres_o_mas_flotantes_escalonados(cliente, papel, orientacion, altura):
    carpeta = Path(__file__).resolve().parents[2] / 'docs/paridad'
    for sufijo in ('', '-paginados'):
        ruta = carpeta / f'html-flotantes-tramos{sufijo}-referencia.html'
        contenido = ruta.read_bytes().replace(b'height: 700pt', f'height: {altura}pt'.encode())
        respuesta = convertir(cliente, file_ids=[subir(contenido, ruta.name)], pagina=papel, orientacion=orientacion)
        with pdf_de(respuesta) as documento:
            if sufijo:
                comprobar_parrafo_entre_flotantes_escalonados(documento, orientacion == 'horizontal')
            else:
                comprobar_tramos_de_flotantes(documento)


def comprobar_relevo_de_flotantes(documento):
    assert len(documento) == 5
    margen = 15 * MM
    notas = [
        [('A', False, 0, 0), ('C', True, 0, 0), ('B', False, 0, 28)],
        [('A', True, 0, 0), ('C', False, 0, 0), ('B', True, 0, 28), ('D', True, 92, 56)],
        [('A', False, 0, 0), ('C', True, 0, 0), ('B', False, 0, 28), ('D', False, 58, 56)],
        [('A', True, 0, 0), ('C', False, 0, 0), ('B', True, 0, 28), ('E', True, 0, 84)],
        [('A', False, 0, 0), ('B', False, 200, 0), ('C', True, 0, 0), ('E', False, 0, 28), ('D', True, 0, 56)],
    ]
    reservas = [
        [(80, 112), (80, 112), (80, 112), (0, 112), (0, 0)],
        [(112, 80), (112, 92), (112, 180), (112, 180), (0, 0)],
        [(112, 112), (58, 112), (168, 112), (168, 112), (0, 0)],
        [(112, 80), (112, 80), (112, 0), (112, 80), (0, 0)],
        [(280, 102), (70, 102), (70, 310), (0, 310), (0, 0)],
    ]
    for i, pagina in enumerate(documento):
        arriba = pagina.search_for('Nota A')[0].y0
        borde_derecho = pagina.rect.width - margen
        for nombre, derecha, reserva, desfase in notas[i]:
            nota, = pagina.search_for(f'Nota {nombre}')
            assert nota.y0 == pytest.approx(arriba + desfase, abs=1.5)
            assert (nota.x1 if derecha else nota.x0) == pytest.approx(
                borde_derecho - reserva if derecha else margen + reserva, abs=1.5)
        for n, (izquierda, derecha) in enumerate(reservas[i], 1):
            linea_a, = pagina.search_for(f'Movimiento {n} A')
            linea_b, = pagina.search_for(f'Movimiento {n} B')
            assert linea_a.x0 == pytest.approx(margen + izquierda, abs=1.5)
            assert linea_b.x1 == pytest.approx(borde_derecho - derecha, abs=1.5)
            assert linea_a.y0 == pytest.approx(arriba + 28 * (n - 1), abs=1.5)
            assert linea_b.y0 == pytest.approx(linea_a.y0 + 14, abs=1.5)
        assert {enlace.get('uri') for enlace in pagina.get_links()} == {
            f'https://ejemplo.es/{nombre.lower()}' for nombre, *_ in notas[i]}


def comprobar_relevo_entre_folios(documento, horizontal):
    cantidades = ([(3, 5, 3), (37, 37, 37), (35, 33, 37), (0, 0, 3)]
                 if horizontal else [(2, 4, 2), (54, 54, 54), (19, 17, 24)])
    assert len(documento) == len(cantidades)
    margen = 15 * MM
    inicio = [1] * 3
    for i, pagina in enumerate(documento):
        texto = pagina.get_text()
        inicio_mov = inicio[2]
        for s, (etiqueta, cantidad) in enumerate(zip(('Nota B', 'Nota C', 'Movimiento'), cantidades[i])):
            assert [int(n) for n in re.findall(rf'{etiqueta} (\d{{3}})', texto)] == list(range(inicio[s], inicio[s] + cantidad))
            inicio[s] += cantidad
        borde = pagina.rect.width - margen if horizontal else margen
        if i == 0:
            primera, = pagina.search_for('Nota inicial')
            segunda, = pagina.search_for('Nota B 001')
            assert (primera.x1 if horizontal else primera.x0) == pytest.approx(borde, abs=1.5)
            assert (segunda.x1 if horizontal else segunda.x0) == pytest.approx(borde, abs=1.5)
            assert segunda.y0 - primera.y0 == pytest.approx(28, abs=1.5)
        arriba = None
        for n in range(inicio_mov, inicio[2]):
            linea, = pagina.search_for(f'Movimiento {n:03}')
            if arriba is None:
                arriba = linea.y0
            reserva = (92 if horizontal else 80) if n <= 75 else 0
            assert (linea.x1 if horizontal else linea.x0) == pytest.approx(
                borde - reserva if horizontal else borde + reserva, abs=1.5)
            assert linea.y0 - arriba == pytest.approx(14 * (n - inicio_mov), abs=1.5)
        enlaces = pagina.get_links()
        assert {e['page'] for e in enlaces if 'page' in e} == ({0, 2} if i == 0 else set())
        assert {e['uri'] for e in enlaces if 'uri' in e} == ({'https://ejemplo.es/detalle'} if i == 2 else set())


@pytest.mark.parametrize(('papel', 'orientacion'), [('a4', 'vertical'), ('carta', 'horizontal')])
def test_html_reutiliza_el_espacio_de_un_flotante_terminado(cliente, papel, orientacion):
    carpeta = Path(__file__).resolve().parents[2] / 'docs/paridad'
    for sufijo in ('', '-paginados'):
        ruta = carpeta / f'html-flotantes-relevo{sufijo}-referencia.html'
        contenido = ruta.read_bytes()
        if sufijo and orientacion == 'horizontal':
            contenido = contenido.replace(b'height: 700pt', b'height: 448pt').replace(b'<body>', b'<body class="reflejo">')
        respuesta = convertir(cliente, file_ids=[subir(contenido, ruta.name)], pagina=papel, orientacion=orientacion)
        with pdf_de(respuesta) as documento:
            if sufijo:
                comprobar_relevo_entre_folios(documento, orientacion == 'horizontal')
            else:
                comprobar_relevo_de_flotantes(documento)


def comprobar_texto_previo_a_un_flotante(documento, horizontal, estrechos):
    cantidades = ([(2, 2, 0, 0, 0), (37, 3, 2, 18, 32), (36, 0, 0, 0, 37), (0, 0, 0, 0, 1)]
                 if horizontal else [(2, 2, 0, 0, 0), (54, 3, 2, 18, 49), (19, 0, 0, 0, 21)])
    assert len(documento) == len(cantidades)
    margen = 15 * MM
    indices = [1] * 5
    for i, pagina in enumerate(documento):
        texto = pagina.get_text()
        inicio_mov = indices[4]
        for j, (etiqueta, cantidad) in enumerate(zip(('Nota A', 'Antes de B', 'Antes de C', 'Nota C', 'Movimiento'), cantidades[i])):
            assert [int(n) for n in re.findall(rf'{etiqueta} (\d{{3}})', texto)] == list(range(indices[j], indices[j] + cantidad))
            indices[j] += cantidad
        notas = pagina.search_for('Nota B')
        assert len(notas) == int(i == 1)
        if i == 1:
            previo, = pagina.search_for('Antes de B 005')
            siguiente, = pagina.search_for('Antes de C 001')
            assert notas[0].y0 - previo.y0 == pytest.approx(14, abs=1.5)
            assert notas[0].y0 == pytest.approx(siguiente.y0, abs=1.5)
            assert notas[0].x1 == pytest.approx(pagina.rect.width - margen, abs=1.5)
        arriba = None
        for n in range(inicio_mov, indices[4]):
            linea, = pagina.search_for(f'Movimiento {n:03}')
            if arriba is None:
                arriba = linea.y0
            reserva = 172 if n <= estrechos else 80 if n <= 68 else 0
            assert linea.x0 == pytest.approx(margen + reserva, abs=1.5)
            assert linea.y0 - arriba == pytest.approx(14 * (n - inicio_mov), abs=1.5)
        enlaces = pagina.get_links()
        assert {e['page'] for e in enlaces if 'page' in e} == ({0, 2} if i == 1 else set())
        assert {e['uri'] for e in enlaces if 'uri' in e} == (
            {'https://ejemplo.es/detalle'} if i == (2 if horizontal else 1) else set())


@pytest.mark.parametrize(('papel', 'orientacion', 'altura'), [('a4', 'vertical', 728), ('carta', 'horizontal', 490)])
@pytest.mark.parametrize(('borde', 'estrechos'), [
    (b'padding-bottom: 1pt;', 19),
    (b'padding-bottom: 0.25pt;', 19),
    (b'margin-bottom: -0.25pt;', 18),
])
def test_html_reparte_el_texto_antes_de_empezar_otro_flotante(cliente, papel, orientacion, altura, borde, estrechos):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-inicio-paginado-referencia.html'
    contenido = (ruta.read_bytes().replace(b'height: 728pt', f'height: {altura}pt'.encode())
                 .replace(b'padding-bottom: 1pt;', borde))
    respuesta = convertir(cliente, file_ids=[subir(contenido, ruta.name)], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        comprobar_texto_previo_a_un_flotante(documento, orientacion == 'horizontal', estrechos)


@pytest.mark.parametrize(('papel', 'orientacion', 'altura', 'movimientos'), [
    ('a4', 'vertical', 672, [6, 54, 4]),
    ('carta', 'horizontal', 434, [6, 37, 21]),
])
def test_html_rodea_flotantes_con_texto_anonimo(cliente, papel, orientacion, altura, movimientos):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-flotantes-texto-anonimo-referencia.html'
    corto = ruta.read_text(encoding='utf-8')
    notas = ''.join(f'<p>Nota {i:03d}</p>' for i in range(6, 13))
    cola = ''.join(f'\nMovimiento {i:03d}' for i in range(9, 65))
    largo = (corto.replace('<p id="inicio">', f'<p id="inicio" style="height:{altura}pt">')
             .replace('</aside>', notas + '</aside>')
             .replace('Movimiento 008<p>', 'Movimiento 008' + cola + '<p>'))
    for contenido, cantidades, estrechos in ((corto, [(5, 8)], 6), (largo, list(zip([6, 6, 0], movimientos)), 13)):
        respuesta = convertir(cliente, file_ids=[subir(contenido.encode(), ruta.name)], pagina=papel, orientacion=orientacion)
        with pdf_de(respuesta) as documento:
            assert len(documento) == len(cantidades)
            indices = [1, 1]
            for i, (pagina, cantidades_en_pagina) in enumerate(zip(documento, cantidades)):
                for j, (etiqueta, cantidad) in enumerate(zip(('Nota', 'Movimiento'), cantidades_en_pagina)):
                    numeros = list(range(indices[j], indices[j] + cantidad))
                    assert re.findall(rf'{etiqueta} (\d{{3}})', pagina.get_text()) == [f'{n:03d}' for n in numeros]
                    cajas = [pagina.search_for(f'{etiqueta} {n:03d}')[0] for n in numeros]
                    for n, caja in zip(numeros, cajas):
                        assert caja.x0 == pytest.approx(15 * MM + (96 if j == 1 and n <= estrechos else 0), abs=0.1)
                        assert caja.y0 == pytest.approx(cajas[0].y0 + 14 * (n - numeros[0]), abs=0.1)
                    indices[j] += cantidad
                assert ('Fin del informe' in pagina.get_text()) == (i == len(cantidades) - 1)
                enlaces = pagina.get_links()
                assert [e['uri'] for e in enlaces if 'uri' in e] == (['https://ejemplo.es/detalle'] if i == 0 else [])
                assert [e['page'] for e in enlaces if 'page' in e] == ([0] if i == 0 else [])


def test_html_compone_elementos_con_formato_en_los_margenes(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-elementos-margen-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 3
        for i, (pagina, serie, firma, repeticiones) in enumerate(zip(
            documento, ['Norte', 'Norte', 'Sur'], ['aprobada', 'aprobada', 'de cierre'], [1, 2, 1],
        ), 1):
            texto = pagina.get_text()
            assert 'Firma preliminar' not in texto
            assert ('Nota visible en el cuerpo.' in texto) == (i == 1)
            assert texto.count('Solo márgenes') == 1
            assert pagina.search_for('Solo márgenes')[0].y0 > pagina.rect.height - 15 * MM
            assert texto.count(f'Serie {serie}') == repeticiones
            assert all(caja.y1 < 15 * MM for caja in pagina.search_for(f'Serie {serie}'))
            assert pagina.search_for(f'Firma {firma} · {i}/3')[0].y0 > pagina.rect.height - 15 * MM
            colores = [t['color'] for b in pagina.get_text('dict')['blocks'] for l in b.get('lines', [])
                       for t in l['spans'] if t['text'].strip() == serie]
            assert colores == [0x672C4C] * repeticiones
            enlaces = [e['from'] for e in pagina.get_links() if e.get('uri') == 'https://ejemplo.es/serie']
            assert enlaces and all(caja.y1 < 15 * MM for caja in enlaces)
            logos = [d['rect'] for d in pagina.get_drawings()
                     if d['fill'] and tuple(round(canal * 255) for canal in d['fill']) == (234, 176, 48)]
            assert len(logos) == repeticiones
            assert pagina.get_images() == []
            for logo in logos:
                assert (logo.width, logo.height) == pytest.approx((18, 9), abs=0.1)
                assert 0 < logo.y0 < logo.y1 < 15 * MM


def test_html_pagina_las_secciones_nombradas_con_sus_margenes(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-paginas-nombradas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    esperados = [
        ('Portada', '', 'Cubierta del documento'),
        ('Cuerpo izquierdo', 'Primera del cuerpo', 'Primer movimiento del informe'),
        ('Cuerpo', 'Segunda del cuerpo', 'Segundo movimiento del informe'),
        ('Informe general', 'Página en blanco', ''),
        ('Anexo', '', 'Inventario del anexo'),
        ('Informe general', '', 'Cláusulas generales del informe'),
        ('Cuerpo', 'Primera del cuerpo', 'Vuelta al cuerpo del informe'),
        ('Cuerpo izquierdo', 'Segunda del cuerpo', 'Último registro consecutivo'),
    ]
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        for i, (pagina, (titulo, detalle, cuerpo)) in enumerate(zip(documento, esperados), 1):
            cabecera = fitz.Rect(0, 0, pagina.rect.width, 15 * MM)
            central = fitz.Rect(0, 15 * MM, pagina.rect.width, pagina.rect.height - 15 * MM)
            pie = fitz.Rect(0, pagina.rect.height - 15 * MM, pagina.rect.width, pagina.rect.height)
            assert pagina.get_text(clip=cabecera).splitlines() == [t for t in (titulo, detalle) if t]
            if cuerpo:
                assert cuerpo in pagina.get_text(clip=central)
            else:
                assert not pagina.get_text(clip=central).strip()
            esperado = [f'{i} de {len(esperados)}']
            if i in (1, 5):
                esperado.insert(0, 'Archivo')
            assert pagina.get_text(clip=pie).splitlines() == esperado
            assert ('Nota sin nombre en la misma página' in pagina.get_text()) == (i == 5)
            assert 'Bloque descartado' not in pagina.get_text()
        assert tramo_con(documento, 'Cuerpo izquierdo')['color'] == 0x672C4C


def test_html_coloca_el_titulo_superior_antes_de_la_tabla_paginada(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tabla-titulo-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 2
        for i, pagina in enumerate(documento):
            texto = pagina.get_text()
            primero, ultimo = (1, 24) if i == 0 else (25, 50)
            filas = [int(linea.removeprefix('Artículo ')) for linea in texto.splitlines() if linea.startswith('Artículo ')]
            assert filas == list(range(primero, ultimo + 1))
            assert texto.count('Referencia') == texto.count('Subtotal de la página') == 1
            assert ('Existencias del almacén' in texto) == ('Unidades disponibles al cierre' in texto) == (i == 0)
            assert sum(e.get('uri') == 'https://ejemplo.es/almacen' for e in pagina.get_links()) == 1
        primera = documento[0]
        titulo = primera.search_for('Existencias del almacén')[0]
        cabecera = primera.search_for('Referencia')[0]
        assert titulo.y1 < cabecera.y0
        assert titulo.x0 == pytest.approx(cabecera.x0, abs=1.5)
        assert titulo.x0 > 95
        assert tramo_con(documento, 'Existencias del almacén')['color'] == 0x295E86
        assert any(enlace.get('page') == 0 for enlace in primera.get_links())


@pytest.mark.parametrize('espaciado', [None, '2pt', '1pt 2pt'])
def test_html_conserva_las_columnas_al_partir_celdas_extendidas(cliente, espaciado):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tabla-celdas-extendidas-referencia.html'
    html = ruta.read_text(encoding='utf-8')
    if espaciado:
        html = html.replace('border-collapse: collapse;', f'border-collapse: separate; border-spacing: {espaciado};')
        respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')], pagina='carta', orientacion='horizontal')
        esperados = [(1, 11), (12, 27), (28, 43), (44, 48), (49, 52)]
    else:
        respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
        esperados = [(1, 11), (12, 39), (40, 48), (49, 52)]
    paso = 28 if espaciado else 25
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        columnas_base = [documento[0].search_for(t)[0].x0 for t in ('Referencia', 'Área', 'Centro', 'Importe')]
        derecha_base = documento[0].search_for('Total 11')[0].x1
        for i, (pagina, (primera, ultima)) in enumerate(zip(documento, esperados)):
            texto = pagina.get_text()
            filas = [int(linea.removeprefix('Operación ')) for linea in texto.splitlines() if linea.startswith('Operación ')]
            assert filas == list(range(primera, ultima + 1))
            assert texto.count('Referencia') == texto.count('Subtotal del informe') == 1
            assert ('Bloque Norte' in texto) == ('Zona compartida' in texto) == (i == 0)
            assert ('Centro unificado' in texto) == ('Estantería común' in texto) == (37 in filas)
            assert ('Área final' in texto) == (46 in filas)
            assert sum(e.get('uri') == 'https://ejemplo.es/norte' for e in pagina.get_links()) == (1 if i == 0 else 0)
            columnas = [pagina.search_for(t)[0].x0 for t in ('Referencia', 'Área', 'Centro', 'Importe')]
            assert columnas == pytest.approx(columnas_base, abs=1)
            assert pagina.search_for(f'Total {primera:02}')[0].x1 == pytest.approx(derecha_base, abs=1)
            alturas = [pagina.search_for(f'Operación {fila:02}')[0].y0 for fila in filas]
            assert alturas == pytest.approx([alturas[0] + j * paso for j in range(len(filas))], abs=0.25)
            if 40 in filas:
                assert pagina.search_for('Área 40')[0].x0 == pytest.approx(columnas_base[1], abs=1)
            if 49 in filas:
                assert pagina.search_for('Centro 49')[0].x0 == pytest.approx(columnas_base[2], abs=1)


def test_html_pagina_la_tabla_exterior_y_conserva_los_detalles_anidados(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tablas-anidadas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    esperados = [(1, 12), (13, 33), (34, 42)]
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        x_detalle = documento[0].search_for('Descripción exterior')[0].x0
        for i, (pagina, (primera, ultima)) in enumerate(zip(documento, esperados)):
            texto = pagina.get_text()
            filas = [int(linea.removeprefix('Componente ')) for linea in texto.splitlines() if linea.startswith('Componente ')]
            assert filas == list(range(primera, ultima + 1))
            assert texto.count('Referencia exterior') == texto.count('Subtotal exterior') == 1
            assert pagina.search_for('Descripción exterior')[0].x0 == pytest.approx(x_detalle, abs=1)
            assert ('Título interior norte' in texto) == ('Tornillo norte' in texto) == (i == 0)
            assert ('Título interior sur' in texto) == ('Título de tercer nivel' in texto) == (i == 1)
            enlaces = pagina.get_links()
            assert sum(e.get('uri') == 'https://ejemplo.es/inventario' for e in enlaces) == 1
            if i == 0:
                titulo = pagina.search_for('Título interior norte')[0]
                clave = pagina.search_for('Clave norte')[0]
                assert titulo.y1 < clave.y0 and titulo.x0 >= x_detalle - 1
                assert any(e.get('uri') == 'https://ejemplo.es/norte' for e in enlaces)
                assert any(e.get('page') == 0 for e in enlaces)
            if i == 1:
                titulo = pagina.search_for('Título de tercer nivel')[0]
                assert titulo.y1 < pagina.search_for('Junta sur')[0].y0
                assert pagina.search_for('Subtotal sur')[0].y1 < pagina.search_for('Título interior sur')[0].y0
                assert any(e.get('uri') == 'https://ejemplo.es/sur' for e in enlaces)


@pytest.mark.parametrize(('papel', 'orientacion', 'bordes', 'cortes', 'pie'), [
    ('a4', 'vertical', 'normal', (24, 50, 60), (25.5, 25.5)),
    ('a4', 'horizontal', 'normal', (14, 30, 46, 60), (25.5, 25.5, 25.5)),
    ('carta', 'vertical', 'normal', (22, 46, 60), (25.5, 25.5)),
    ('carta', 'horizontal', 'normal', (15, 31, 47, 60), (25.5, 25.5, 25.5)),
    ('carta', 'horizontal', 'sin-borde', (15, 32, 49, 60), (25, 25, 25)),
    ('carta', 'horizontal', 'dos-puntos', (15, 31, 47, 60), (26, 26, 26)),
    ('carta', 'horizontal', 'separado-medio-punto', (15, 32, 49, 60), (25, 24.5, 24.5)),
    ('carta', 'horizontal', 'separado', (15, 32, 49, 60), (26, 25, 25)),
    ('carta', 'horizontal', 'separado-dos-puntos', (14, 30, 46, 60), (28, 26, 26)),
    ('carta', 'horizontal', 'separado-con-marco', (15, 32, 49, 60), (26.5, 25.5, 25.5)),
    ('carta', 'horizontal', 'separado-con-marco-un-punto', (15, 31, 47, 60), (27, 26, 26)),
    ('carta', 'horizontal', 'separado-vertical', (15, 32, 49, 60), (26, 25, 25)),
    ('carta', 'horizontal', 'separado-horizontal', (16, 33, 50, 60), (24, 24, 24)),
    ('carta', 'horizontal', 'separado-dos-ejes', (15, 32, 49, 60), (26, 25, 25)),
    ('carta', 'horizontal', 'separado-con-selectores', (14, 30, 46, 60), (28, 26, 26)),
    ('carta', 'horizontal', 'separado-con-bloques', (13, 29, 45, 60, 60), (53, 26, 26, 51.961)),
])
def test_html_repite_ambas_cabeceras_al_partir_una_tabla_interior(cliente, papel, orientacion, bordes, cortes, pie):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tabla-interior-paginada-referencia.html'
    html = ruta.read_text(encoding='utf-8')
    if bordes == 'sin-borde':
        html = html.replace('padding: 5pt 8pt; border: 1pt solid #456', 'padding: 5.5pt 8pt; border: 0')
    elif bordes == 'dos-puntos':
        html = html.replace('padding: 5pt 8pt; border: 1pt solid #456', 'padding: 4.5pt 8pt; border: 2pt solid #456')
    elif bordes.startswith('separado'):
        espaciado = {'separado-medio-punto': '0.5pt', 'separado-dos-puntos': '2pt',
                     'separado-vertical': '0 1pt', 'separado-horizontal': '1pt 0',
                     'separado-dos-ejes': '2pt 1pt', 'separado-con-selectores': '1pt 2pt',
                     'separado-con-bloques': '1pt 2pt'}.get(bordes, '1pt')
        html = html.replace('border: 1pt solid #456', 'border: 0')
        marcos = {'separado-con-marco': '0.5pt', 'separado-con-marco-un-punto': '1pt'}
        marco = f' border: {marcos[bordes]} solid #456;' if bordes in marcos else ''
        html = html.replace('border-collapse: collapse;', f'border-collapse: separate; border-spacing: {espaciado};{marco}')
        if bordes == 'separado-con-selectores':
            html = html.replace('</style>', '''tbody tr:nth-child(even) > td:first-child { color: #a64b37; }
                tbody tr:nth-child(odd) > td:first-child { color: #126935; } tr.oculta { display:none; }</style>''')
            html = html.replace('<tr><td>Registro 03', '<tr class="oculta"><td>Fila oculta</td><td>6</td></tr><tr><td>Registro 03')
        if bordes == 'separado-con-bloques':
            html = html.replace('<body>', '<body><div style="height:25pt">Inicio antes de la tabla</div>')
            html = html.replace('</body>', '<div style="height:38pt">Cierre tras la tabla</div></body>')
    distancia_final = {'separado': 381, 'separado-dos-puntos': 475,
                       'separado-con-marco': 382, 'separado-con-marco-un-punto': 433, 'separado-con-bloques': 52}.get(bordes)
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')], pagina=papel, orientacion=orientacion)
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(cortes)
        for i, (pagina, ultima) in enumerate(zip(documento, cortes)):
            primera = cortes[i - 1] + 1 if i else 1
            texto = pagina.get_text()
            registros = [int(linea.removeprefix('Registro ')) for linea in texto.splitlines() if linea.startswith('Registro ')]
            assert registros == list(range(primera, ultima + 1))
            if bordes == 'separado-con-selectores':
                assert 'Fila oculta' not in texto
                colores = [s['color'] for bloque in pagina.get_text('dict')['blocks']
                           for linea in bloque.get('lines', ()) for s in linea['spans'] if s['text'].startswith('Registro ')]
                assert colores == [0x126935 if (n + (n >= 3)) % 2 else 0xa64b37 for n in registros]
            for marca in ('Cabecera general', 'Subtotal general'):
                assert texto.splitlines().count(marca) == 1
            for marca in ('Detalle', 'Subtotal del detalle'):
                assert texto.splitlines().count(marca) == bool(registros)
            assert ('Título del detalle' in texto) == ('Entrada previa' in texto) == ('Grupo del inventario' in texto) == (i == 0)
            assert ('Entrada posterior' in texto) == (i == len(cortes) - 1)
            if bordes == 'separado-con-bloques':
                assert ('Inicio antes de la tabla' in texto) == (i == 0)
                assert ('Cierre tras la tabla' in texto) == (i == len(cortes) - 1)
            if i < len(pie):
                abajo = pagina.search_for('Subtotal general')[0].y0
                arriba = pagina.search_for('Cabecera general')[0].y0
                assert abajo - arriba == pytest.approx(pagina.rect.height - 30 * MM - pie[i], abs=0.1)
            if i == len(cortes) - 1 and distancia_final is not None:
                abajo = pagina.search_for('Subtotal general')[0].y0
                arriba = pagina.search_for('Cabecera general')[0].y0
                assert abajo - arriba == pytest.approx(distancia_final, abs=0.1)
            enlaces = pagina.get_links()
            assert sum(e.get('uri') == 'https://ejemplo.es/inventario' for e in enlaces) == 1
            assert sum(e.get('uri') == 'https://ejemplo.es/detalle' for e in enlaces) == bool(registros)
            if i == 0:
                destino = next(j for j, corte in enumerate(cortes) if corte >= 56)
                assert any(e.get('page') == destino for e in enlaces)


def test_html_pagina_las_tablas_interiores_en_paralelo(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tablas-paralelas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    esperados = [((1, 11), (1, 20)), ((12, 37), (21, 27)), ((38, 60), (0, -1))]
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        for i, (pagina, cortes) in enumerate(zip(documento, esperados)):
            lineas = pagina.get_text().splitlines()
            for lado, (primera, ultima) in zip('AB', cortes):
                registros = [int(linea[2:]) for linea in lineas if linea.startswith(f'{lado}-')]
                assert registros == list(range(primera, ultima + 1))
                assert lineas.count(f'Cabecera {lado}') == lineas.count(f'Subtotal {lado}') == bool(registros)
                assert (f'Título {lado}' in lineas) == (i == 0)
                assert sum(e.get('uri') == f'https://ejemplo.es/lote-{lado.lower()}' for e in pagina.get_links()) == bool(registros)
            assert lineas.count('Cabecera general') == lineas.count('Subtotal general') == 1
            assert ('Entrada anterior' in lineas) == (i == 0)
            assert ('Entrada posterior' in lineas) == (i == 2)
            if i == 0:
                assert any(e.get('page') == 1 for e in pagina.get_links())
            if i < 2:
                cabecera_a, cabecera_b = (pagina.search_for(f'Cabecera {lado}')[0] for lado in 'AB')
                assert cabecera_a.x1 < cabecera_b.x0


def test_html_pagina_tablas_sucesivas_en_una_misma_celda(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tablas-sucesivas-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    esperados = [((1, 24), (0, -1), (1, 20)), ((25, 42), (1, 5), (21, 30)),
                 ((0, -1), (6, 29), (0, -1)), ((0, -1), (30, 30), (0, -1))]
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        for i, (pagina, cortes) in enumerate(zip(documento, esperados)):
            lineas = pagina.get_text().splitlines()
            enlaces = pagina.get_links()
            for letra, (primera, ultima), pagina_titulo in zip('ABC', cortes, (0, 3, 0)):
                registros = [int(linea[2:]) for linea in lineas if linea.startswith(f'{letra}-')]
                assert registros == list(range(primera, ultima + 1))
                assert lineas.count(f'Cabecera {letra}') == lineas.count(f'Subtotal {letra}') == bool(registros)
                assert (f'Título {letra}' in lineas) == (i == pagina_titulo)
                assert sum(e.get('uri') == f'https://ejemplo.es/lote-{letra.lower()}' for e in enlaces) == bool(registros)
            assert lineas.count('Cabecera general') == lineas.count('Subtotal general') == 1
            assert lineas.count('Importe agrupado') == (i == 0)
            assert sum(e.get('uri') == 'https://ejemplo.es/agrupado' for e in enlaces) == (i == 0)
            assert ('Entrada anterior' in lineas) == (i == 0)
            assert ('Entrada posterior' in lineas) == (i == 3)
            if i == 0:
                assert any(e.get('page') == 3 for e in enlaces)
            if i == 1:
                assert pagina.search_for('Subtotal A')[0].y1 < pagina.search_for('Cabecera B')[0].y0
                assert pagina.search_for('Cabecera A')[0].x1 < pagina.search_for('Cabecera C')[0].x0
                assert pagina.search_for('A-25')[0].x0 == pytest.approx(pagina.search_for('A-29')[0].x0, abs=1)
            if i == 3:
                assert pagina.search_for('Subtotal B')[0].y1 < pagina.search_for('Título B')[0].y0


@pytest.mark.parametrize('espaciado_independiente', [False, True])
def test_html_pagina_el_detalle_con_celdas_exteriores_extendidas(cliente, espaciado_independiente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tabla-extension-exterior-referencia.html'
    html = ruta.read_text(encoding='utf-8')
    if espaciado_independiente:
        html = html.replace('border-collapse: collapse;', 'border-collapse: separate; border-spacing: 1pt 2pt;')
        respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')], pagina='carta', orientacion='horizontal')
        esperados = [(1, 12), (13, 26), (27, 40), (41, 54), (55, 60)]
    else:
        respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
        esperados = [(1, 24), (25, 50), (51, 60)]
    ultimo = len(esperados) - 1
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        columnas = []
        for i, (pagina, (primera, ultima)) in enumerate(zip(documento, esperados)):
            lineas = pagina.get_text().splitlines()
            registros = [int(linea.removeprefix('Registro ')) for linea in lineas if linea.startswith('Registro ')]
            assert registros == list(range(primera, ultima + 1))
            for marca in ('Cabecera general', 'Detalle', 'Subtotal del detalle', 'Subtotal general'):
                assert lineas.count(marca) == 1
            for marca in ('Grupo central', 'Control agrupado', 'Título del detalle', 'Entrada previa'):
                assert lineas.count(marca) == (i == 0)
            for marca in ('Revisión del detalle', 'Entrada posterior', 'Cierre del inventario', 'Otro grupo'):
                assert lineas.count(marca) == (i == ultimo)
            enlaces = pagina.get_links()
            for ruta in ('inventario', 'detalle'):
                assert sum(e.get('uri') == f'https://ejemplo.es/{ruta}' for e in enlaces) == 1
            for ruta in ('almacen', 'control'):
                assert sum(e.get('uri') == f'https://ejemplo.es/{ruta}' for e in enlaces) == (i == 0)
            if i == 0:
                assert any(e.get('page') == ultimo for e in enlaces)
            columnas.append(pagina.search_for(f'Registro {primera:02d}')[0].x0)
        assert max(columnas) - min(columnas) < 1
        assert documento[ultimo].search_for('Otro grupo')[0].x0 < documento[ultimo].search_for('Entrada posterior')[0].x0 < columnas[-1]


def test_html_pagina_texto_y_tablas_en_una_misma_celda(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tablas-contenido-mixto-referencia.html'
    respuesta = convertir(cliente, file_ids=[subir(ruta.read_bytes(), 'informe.html')])
    esperados = [((1, 22), (0, -1), (1, 20)), ((23, 42), (1, 2), (21, 30)),
                 ((0, -1), (3, 26), (0, -1)), ((0, -1), (27, 30), (0, -1))]
    bloques = (('Contexto del inventario', 'Inicio de la revisión', 'Columna de contraste'),
               ('Paso al segundo lote', 'Nota de contraste', 'Fin del contraste'), (),
               ('Validación del segundo lote', 'Volver a la nota', 'Entrada posterior'))
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        for i, (pagina, cortes) in enumerate(zip(documento, esperados)):
            texto = pagina.get_text()
            lineas = texto.splitlines()
            enlaces = pagina.get_links()
            for letra, (primera, ultima) in zip('ABC', cortes):
                registros = [int(linea[2:]) for linea in lineas if linea.startswith(f'{letra}-')]
                assert registros == list(range(primera, ultima + 1))
                assert lineas.count(f'Cabecera {letra}') == lineas.count(f'Subtotal {letra}') == bool(registros)
            for j, grupo in enumerate(bloques):
                for bloque in grupo:
                    assert texto.count(bloque) == (i == j)
            for marca in ('Cabecera general', 'Subtotal general'):
                assert lineas.count(marca) == 1
            assert sum(e.get('uri') == 'https://ejemplo.es/contexto' for e in enlaces) == (i == 0)
            assert lineas.count('Importe agrupado') == (i == 0)
            assert sum(e.get('uri') == 'https://ejemplo.es/agrupado' for e in enlaces) == (i == 0)
            if i == 0:
                assert any(e.get('page') == 3 for e in enlaces)
                assert pagina.search_for('Inicio de la revisión')[0].y1 < pagina.search_for('Título A')[0].y0
            if i == 1:
                assert pagina.search_for('Subtotal A')[0].y1 < pagina.search_for('Paso al segundo lote')[0].y0
                assert pagina.search_for('Nota de contraste')[0].y1 < pagina.search_for('Cabecera B')[0].y0
                assert pagina.search_for('Subtotal C')[0].y1 < pagina.search_for('Fin del contraste')[0].y0
            if i == 3:
                assert any(e.get('page') == 1 for e in enlaces)
                assert pagina.search_for('Título B')[0].y1 < pagina.search_for('Validación del segundo lote')[0].y0


@pytest.mark.parametrize('registros_c', [30, 45])
def test_html_pagina_tablas_alojadas_en_celdas_extendidas(cliente, registros_c):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-tablas-en-celdas-extendidas-referencia.html'
    ultimo = '<tr><td>C-30</td><td>60</td></tr>'
    adicionales = ''.join(f'\n<tr><td>C-{i:02d}</td><td>{2*i}</td></tr>' for i in range(31, registros_c + 1))
    html = ruta.read_text(encoding='utf-8').replace(ultimo, ultimo + adicionales)
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
    esperados = [((1, 24), (1, 20)), ((25, 50), (21, min(42, registros_c))),
                 ((51, 60), (43, registros_c))]
    columnas = [[], []]
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(esperados)
        for i, (pagina, cortes) in enumerate(zip(documento, esperados)):
            lineas = pagina.get_text().splitlines()
            enlaces = pagina.get_links()
            for j, (prefijo, (primera, ultima), cabecera, pie) in enumerate(zip(
                    ('Registro ', 'C-'), cortes, ('Detalle', 'Datos C'), ('Subtotal del detalle', 'Subtotal C'))):
                registros = [int(linea.removeprefix(prefijo)) for linea in lineas if linea.startswith(prefijo)]
                assert registros == list(range(primera, ultima + 1))
                assert lineas.count(cabecera) == lineas.count(pie) == bool(registros)
                if registros:
                    columnas[j].append(pagina.search_for(f'{prefijo}{primera:02d}')[0].x0)
            for marca in ('Cabecera general', 'Subtotal general'):
                assert lineas.count(marca) == 1
            for marca in ('Grupo base', 'Alta del grupo', 'Título del detalle', 'Título C', 'Control inicial'):
                assert lineas.count(marca) == (i == 0)
            for marca in ('Control posterior', 'Cierre de C', 'Control final', 'Otro grupo', 'Entrada posterior'):
                assert lineas.count(marca) == (i == 2)
            for ruta, repeticiones in (('inventario', 1), ('detalle', 1), ('lote-c', i < 2 or registros_c > 42), ('grupo', i == 0)):
                assert sum(e.get('uri') == f'https://ejemplo.es/{ruta}' for e in enlaces) == repeticiones
            if i == 0:
                assert any(e.get('page') == 2 for e in enlaces)
            if i == 2:
                assert any(e.get('page') == 0 for e in enlaces)
                assert pagina.search_for('Registro 51')[0].y0 - pagina.search_for('Control posterior')[0].y0 == pytest.approx(20, abs=1)
                assert pagina.search_for('Control posterior')[0].y1 < pagina.search_for('Control final')[0].y0
                assert pagina.search_for('Control final')[0].y1 < pagina.search_for('Entrada posterior')[0].y0
                cierre = pagina.search_for('Cierre de C')[0]
                if registros_c > 42:
                    assert pagina.search_for('Subtotal C')[0].y1 < cierre.y0
                else:
                    assert cierre.y0 - pagina.search_for('Registro 51')[0].y0 == pytest.approx(5, abs=1)
                assert pagina.search_for('Cierre de C')[0].x0 < pagina.search_for('Control final')[0].x0
                assert pagina.search_for('Otro grupo')[0].x0 < pagina.search_for('Entrada posterior')[0].x0
    for posiciones in columnas:
        assert max(posiciones) - min(posiciones) < 1
    assert columnas[0][0] < columnas[1][0]


@pytest.mark.parametrize('saltos_explicitos', [False, True])
def test_html_pagina_un_parrafo_largo_dentro_de_una_celda(cliente, saltos_explicitos):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-parrafo-en-celda-referencia.html'
    html = ruta.read_text(encoding='utf-8')
    if saltos_explicitos:
        html = html.replace('widows: 3', 'widows: 15')
        for i in range(2, 220, 2):
            nota = f'Nota-{i:03d} control A'
            html = html.replace(nota, nota + '<br>')
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
    corte = 190 if saltos_explicitos else 194
    with pdf_de(respuesta) as documento:
        assert len(documento) == 3
        for i, (pagina, (primera, ultima)) in enumerate(zip(documento, ((1, 94), (95, corte), (corte + 1, 220)))):
            texto = pagina.get_text()
            notas = [int(n) for n in re.findall(r'Nota-(\d+)', texto)]
            assert notas == list(range(primera, ultima + 1))
            for marca in ('Cabecera general', 'Subtotal general'):
                assert texto.splitlines().count(marca) == 1
            assert ('Cabecera C' in texto) == ('Subtotal C' in texto) == (i < 2)
            assert ('Cabecera A' in texto) == ('Subtotal A' in texto) == ('Entrada posterior' in texto) == (i == 2)
            assert ('Volver a la primera nota' in texto) == (i == 2)
            if i == 2:
                registros = [int(n) for n in re.findall(r'A-(\d+)', texto)]
                assert registros == list(range(1, 13))
                assert pagina.search_for('Nota-220')[0].y1 < pagina.search_for('Cabecera A')[0].y0
            enlaces = pagina.get_links()
            assert any(e.get('uri') == 'https://ejemplo.es/revision' for e in enlaces) == (i < 2)
            if i != 1:
                assert any(e.get('page') == (2 if i == 0 else 0) for e in enlaces)
        assert next(t for t in tramos(documento) if 'Nota-105' in t['text'])['flags'] & fitz.TEXT_FONT_BOLD
        assert next(t for t in tramos(documento) if 'Nota-200' in t['text'])['flags'] & fitz.TEXT_FONT_ITALIC


@pytest.mark.parametrize('niveles', [3, 4])
def test_html_pagina_el_detalle_de_tercer_y_cuarto_nivel(cliente, niveles):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-detalle-tercer-nivel-referencia.html'
    html = ruta.read_text(encoding='utf-8')
    if niveles == 4:
        html = html.replace('<table class="detalle">',
                            '<table><thead><tr><th>Cabecera auxiliar</th></tr></thead>'
                            '<tfoot><tr><td>Subtotal auxiliar</td></tr></tfoot>'
                            '<tbody><tr><td><table class="detalle">').replace(
            '                </table>\n              </td></tr>',
            '                </table></td></tr></tbody></table>\n              </td></tr>')
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
    cortes = [11, 35, 59, 60] if niveles == 3 else [11, 33, 55, 60]
    marcas = ['Cabecera general', 'Subtotal general', 'Cabecera intermedia', 'Subtotal intermedio',
              'Registros', 'Subtotal del detalle']
    if niveles == 4:
        marcas += ['Cabecera auxiliar', 'Subtotal auxiliar']
    columna = []
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(cortes)
        for i, (pagina, ultima) in enumerate(zip(documento, cortes)):
            primera = cortes[i - 1] + 1 if i else 1
            lineas = pagina.get_text().splitlines()
            registros = [int(n.removeprefix('Registro ')) for n in lineas if n.startswith('Registro ')]
            assert registros == list(range(primera, ultima + 1))
            columna.append(pagina.search_for(f'Registro {primera:02d}')[0].x0)
            for marca in marcas:
                assert lineas.count(marca) == 1
            for marca in ('Entrada previa', 'Grupo del inventario', 'Título intermedio', 'Antes del detalle'):
                assert lineas.count(marca) == (i == 0)
            for marca in ('Título del detalle', 'Después del detalle', 'Entrada posterior', 'Cierre del inventario'):
                assert lineas.count(marca) == (i == 3)
            enlaces = pagina.get_links()
            for enlace in ('inventario', 'intermedia', 'detalle'):
                assert sum(e.get('uri') == f'https://ejemplo.es/{enlace}' for e in enlaces) == 1
            assert sum(e.get('uri') == 'https://ejemplo.es/grupo' for e in enlaces) == (i == 0)
            if i == 0:
                assert any(e.get('page') == niveles - 1 for e in enlaces)
                assert pagina.search_for('Antes del detalle')[0].y1 < pagina.search_for('Registros')[0].y0
            if i == 3:
                pie, titulo, cierre = (pagina.search_for(marca)[0] for marca in
                                       ('Subtotal del detalle', 'Título del detalle', 'Después del detalle'))
                assert pie.y1 < titulo.y0 < titulo.y1 < cierre.y0
    assert max(columna) - min(columna) < 1


@pytest.mark.parametrize('extension_exterior', [False, True])
def test_html_pagina_un_detalle_en_una_celda_intermedia_extendida(cliente, extension_exterior):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-rowspan-intermedio-referencia.html'
    html = ruta.read_text(encoding='utf-8')
    if extension_exterior:
        html = html.replace('<td>\n          <table class="intermedia">', '<td rowspan="3">\n          <table class="intermedia">')
        html = html.replace('      <tr><td>Entrada posterior',
                            '      <tr><td>Seguimiento</td></tr>\n'
                            '      <tr><td><a href="https://ejemplo.es/cotejo">Cotejar</a></td></tr>\n'
                            '      <tr><td>Entrada posterior')
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
    cortes = ((1, 11), (12, 35), (36, 59), (60, 60))
    columna = []
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(cortes)
        for i, (pagina, (primera, ultima)) in enumerate(zip(documento, cortes)):
            lineas = pagina.get_text().splitlines()
            registros = [int(n.removeprefix('Mov ')) for n in lineas if n.startswith('Mov ')]
            assert registros == list(range(primera, ultima + 1))
            movimiento = pagina.search_for(f'Mov {primera:02d}')[0]
            columna.append(movimiento.x0)
            for marca in ('Cabecera general', 'Subtotal general', 'Cabecera intermedia', 'Subtotal intermedio', 'Datos', 'Subtotal del detalle'):
                assert lineas.count(marca) == 1
            for marca in ('Título intermedio', 'Antes del detalle', 'Alta'):
                assert lineas.count(marca) == (i == 0)
            for marca in ('Título del detalle', 'Después del detalle', 'Revisión', 'Validar', 'Entrada posterior'):
                assert lineas.count(marca) == (i == 3)
            for marca in ('Seguimiento', 'Cotejar'):
                assert lineas.count(marca) == (extension_exterior and i == 3)
            enlaces = pagina.get_links()
            for enlace, cantidad in (('inventario', 1), ('intermedia', 1), ('detalle', 1), ('grupo', i == 0),
                                     ('control', i == 3), ('cotejo', extension_exterior and i == 3)):
                assert sum(e.get('uri') == f'https://ejemplo.es/{enlace}' for e in enlaces) == cantidad
            if i == 0:
                assert any(e.get('page') == 2 for e in enlaces)
            if i == 3:
                assert any(e.get('page') == 0 for e in enlaces)
                revision, validar, despues, entrada = (pagina.search_for(marca)[0] for marca in
                                                       ('Revisión', 'Validar', 'Después del detalle', 'Entrada posterior'))
                assert movimiento.y0 - revision.y0 == pytest.approx(20, abs=1)
                assert validar.y0 - movimiento.y0 == pytest.approx(5, abs=1)
                assert movimiento.x1 < revision.x0 == validar.x0
                assert entrada.y0 - despues.y0 == pytest.approx(55, abs=2)
                if extension_exterior:
                    seguimiento, cotejar = (pagina.search_for(marca)[0] for marca in ('Seguimiento', 'Cotejar'))
                    assert cotejar.y0 - seguimiento.y0 == pytest.approx(25, abs=1)
                    assert seguimiento.x0 == cotejar.x0 < movimiento.x0
    assert max(columna) - min(columna) < 1


@pytest.mark.parametrize(('alto_css', 'alto_real', 'caja', 'cortes'), [
    (30, 30, '', (23, 48, 60)),
    (31, 31, '', (22, 46, 60)),
    (31.5, 31.5, 'box-sizing: border-box; padding: 2pt 4pt; border: 1pt solid #456;', (22, 46, 60)),
    (25.5, 31.5, 'padding: 2pt 4pt; border: 1pt solid #456;', (22, 46, 60)),
])
def test_html_pagina_bloques_de_altura_fija(cliente, alto_css, alto_real, caja, cortes):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-fondos-paginados-referencia.html'
    html = ruta.read_text(encoding='utf-8').replace('.fila { line-height: 30pt; }', f'.fila {{ height: {alto_css}pt; {caja} }}')
    html = html.replace('Detalle del informe</div>', '<a href="#fila-49">Detalle del informe</a></div>')
    html = html.replace('<div class="fila">Fila 49', '<div class="fila" id="fila-49">Fila 49')
    if not caja:
        html = html.replace('Fila 24</div>', 'Fila 24<br>Segunda línea</div>')
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 3
        primera = 1
        for i, (pagina, ultima) in enumerate(zip(documento, cortes)):
            texto = pagina.get_text()
            assert [int(fila) for fila in re.findall(r'Fila (\d+)', texto)] == list(range(primera, ultima + 1))
            y0, y1 = (pagina.search_for(f'Fila {n:02d}')[0].y0 for n in (primera, ultima))
            assert y1 - y0 == pytest.approx((ultima - primera) * alto_real, abs=0.25)
            assert ('Segunda línea' in texto) == (i == 1 and not caja)
            if i == 0:
                assert any(enlace.get('page') == 2 for enlace in pagina.get_links())
            mapa = pagina.get_pixmap()
            assert mapa.pixel(518, 72) == (230, 171, 43)
            y_insignia = 790 if i < 2 else round(42.52 + (ultima - primera + 1) * alto_real - 4)
            assert mapa.pixel(107, y_insignia) == (230, 171, 43)
            primera = ultima + 1


def test_html_pagina_bloques_de_altura_fija_antes_y_despues_de_una_tabla(cliente):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-fondos-paginados-referencia.html'
    html = ruta.read_text(encoding='utf-8').replace(
        '.fila { line-height: 30pt; }',
        '.fila { height: 31pt; } table { width: 100%; border-collapse: collapse; }'
        ' td, th { font: 10pt/14pt sans-serif; padding: 5pt; border: 1pt solid #456; }',
    )
    movimientos = ''.join(f'<tr><td>Movimiento {i:02d}</td><td>{2*i}</td></tr>' for i in range(1, 37))
    movimientos = movimientos.replace('<tr><td>Movimiento 36', '<tr id="mov-36"><td>Movimiento 36')
    tabla = ('<table><thead><tr><th><a href="#mov-36">Cabecera</a></th><th>Importe</th></tr></thead>'
             '<tfoot><tr><td colspan="2">Subtotal</td></tr></tfoot><tbody>' + movimientos + '</tbody></table>')
    html = html.replace('    <div class="fila">Fila 26', tabla + '\n    <div class="fila">Fila 26')
    respuesta = convertir(cliente, file_ids=[subir(html.encode(), 'informe.html')])
    filas = ((1, 22), (23, 25), (26, 38), (39, 60))
    detalle = ((0, -1), (1, 24), (25, 36), (0, -1))
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(filas)
        for i, (pagina, (primera, ultima), (desde, hasta)) in enumerate(zip(documento, filas, detalle)):
            texto = pagina.get_text()
            assert [int(fila) for fila in re.findall(r'Fila (\d+)', texto)] == list(range(primera, ultima + 1))
            assert [int(fila) for fila in re.findall(r'Movimiento (\d+)', texto)] == list(range(desde, hasta + 1))
            assert texto.splitlines().count('Cabecera') == texto.splitlines().count('Subtotal') == (i in (1, 2))
            if i == 1:
                assert pagina.search_for('Fila 25')[0].y1 < pagina.search_for('Cabecera')[0].y0
                assert any(enlace.get('page') == 2 for enlace in pagina.get_links())
            if i == 2:
                assert pagina.search_for('Subtotal')[0].y1 < pagina.search_for('Fila 26')[0].y0


def html_bloques_compuestos(variante):
    ruta = Path(__file__).resolve().parents[2] / 'docs/paridad/html-parrafo-en-celda-referencia.html'
    parrafo = '<p class="revision" id="nota-revision">'
    vuelta = '<p><a href="#nota-revision">Volver a la primera nota</a></p>'
    cierre = vuelta + '<div><a href="#cuaderno">Fin de control</a></div>'
    html = ruta.read_text(encoding='utf-8').replace(
        parrafo, '<div id="cuaderno" style="border-top:1pt solid #456;padding-top:1pt"><div>Inicio de control</div>' + parrafo)
    if variante == 'doble':
        html = html.replace(vuelta, cierre + '<div>')
        html = html.replace('</table>\n        </td>\n        <td>', '</table></div></div>\n        </td>\n        <td>', 1)
        html = html.replace('<table class="lote-c"', '<div><table class="lote-c"')
        html = html.replace('</table>\n        </td>\n      </tr>', '</table></div>\n        </td>\n      </tr>')
    else:
        html = html.replace(vuelta, cierre + '</div>')
    if variante == 'simple':
        html = re.sub(r'<table class="lote-a"[\s\S]*?</table>', '<p id="fin-revision">Fin del inventario</p>', html)
        html = re.sub(r'<table class="lote-c"[\s\S]*?</table>', 'Grupo auxiliar', html)
    return html.encode()


@pytest.mark.parametrize('variante', ['compuesto', 'doble', 'simple'])
def test_html_pagina_bloques_compuestos_en_una_celda(cliente, variante):
    respuesta = convertir(cliente, file_ids=[subir(html_bloques_compuestos(variante), 'informe.html')])
    with pdf_de(respuesta) as documento:
        assert len(documento) == 3
        x = []
        for i, (pagina, (primera, ultima)) in enumerate(zip(documento, ((1, 92), (93, 192), (193, 220)))):
            texto = pagina.get_text()
            lineas = texto.splitlines()
            assert [int(n) for n in re.findall(r'Nota-(\d+)', texto)] == list(range(primera, ultima + 1))
            nota = pagina.search_for(f'Nota-{primera:03d}')[0]
            x.append(nota.x0)
            for marca in ('Cabecera general', 'Subtotal general'):
                assert lineas.count(marca) == 1
            assert lineas.count('Inicio de control') == (i == 0)
            for marca in ('Fin de control', 'Volver a la primera nota', 'Entrada posterior'):
                assert lineas.count(marca) == (i == 2)
            for marca in ('Cabecera C', 'Subtotal C'):
                assert lineas.count(marca) == (variante != 'simple' and i < 2)
            for marca in ('Cabecera A', 'Subtotal A'):
                assert lineas.count(marca) == (variante != 'simple' and i == 2)
            enlaces = pagina.get_links()
            assert any(e.get('uri') == 'https://ejemplo.es/revision' for e in enlaces) == (i < 2)
            assert [e['page'] for e in enlaces if 'page' in e] == ([2] if i == 0 else [0, 0] if i == 2 else [])
            if i == 0:
                assert pagina.search_for('Inicio de control')[0].y1 < nota.y0
            if i == 2:
                assert pagina.search_for('Nota-220')[0].y1 < pagina.search_for('Fin de control')[0].y0
                assert pagina.search_for('Fin de control')[0].y1 < pagina.search_for(
                    'Cabecera A' if variante != 'simple' else 'Fin del inventario')[0].y0
        assert max(x) - min(x) < 1
        assert next(t for t in tramos(documento) if 'Nota-105' in t['text'])['flags'] & fitz.TEXT_FONT_BOLD
        assert next(t for t in tramos(documento) if 'Nota-200' in t['text'])['flags'] & fitz.TEXT_FONT_ITALIC


@pytest.mark.parametrize('orientacion', ['vertical', 'horizontal'])
def test_html_conserva_los_cortes_y_subtotales_del_fragmento_carta(cliente, orientacion):
    respuesta = convertir(cliente, file_ids=[subir(html_bloques_compuestos('doble'), 'informe.html')],
                          pagina='carta', margen=10, orientacion=orientacion)
    vertical = orientacion == 'vertical'
    cortes = ((1, 90), (91, 186), (187, 220), (0, -1)) if vertical else ((1, 96), (97, 204), (205, 220), (0, -1))
    contraste = ((1, 20), (21, 30), (0, -1), (0, -1)) if vertical else ((1, 13), (14, 28), (29, 30), (0, -1))
    with pdf_de(respuesta) as documento:
        assert len(documento) == len(cortes)
        for i, (pagina, (primera, ultima), (desde, hasta)) in enumerate(zip(documento, cortes, contraste)):
            assert tuple(pagina.rect)[2:] == pytest.approx((612, 792) if vertical else (792, 612), abs=0.1)
            texto = pagina.get_text()
            assert [int(n) for n in re.findall(r'Nota-(\d+)', texto)] == list(range(primera, ultima + 1))
            assert [int(n) for n in re.findall(r'\bC-(\d+)', texto)] == list(range(desde, hasta + 1))
            assert [int(n) for n in re.findall(r'\bA-(\d+)', texto)] == (list(range(1, 13)) if i == 2 else [])
            assert texto.splitlines().count('Cabecera general') == 1
            assert texto.splitlines().count('Subtotal general') == (1 if vertical or i != 2 else 0)
            assert ('Entrada posterior' in texto) == (i == 3)
            enlaces = [e['page'] for e in pagina.get_links() if 'page' in e]
            assert enlaces == ([2] if i == 0 else [0, 0] if i == 2 else [])
