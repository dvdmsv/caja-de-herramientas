"""Texto en los bordes de una página, con sus coordenadas de giro."""
import fitz

from api.pdf_geometria import matriz_pagina
from errors import ApiError


def escribir_en_borde(pagina, texto: str, ajustes: dict) -> None:
    caja = pagina.rect
    margen, tamano = ajustes['margen'], ajustes['tamano']
    fuente = fitz.Font(ajustes['fuente'])
    motor = fitz.mupdf
    glifos = motor.fz_new_text()
    avance = motor.fz_show_string(glifos, fuente.this, motor.FzMatrix(tamano, 0, 0, -tamano, 0, 0),
                                  texto, 0, 0, motor.FZ_BIDI_NEUTRAL, motor.FZ_LANG_UNSET)
    ancho = avance.e
    tinta = motor.fz_bound_text(glifos, motor.FzStrokeState(None), motor.FzMatrix(1, 0, 0, 1, 0, 0))

    if ajustes['alineacion'] == 'izquierda':
        x = caja.x0 + margen
    elif ajustes['alineacion'] == 'derecha':
        x = caja.x1 - margen - ancho
    else:
        x = caja.x0 + (caja.width - ancho) / 2

    # `insert_text` sitúa la línea base: arriba hay que bajarla el cuerpo entero
    # para que el texto quede dentro del margen, no pisándolo.
    y = caja.y0 + margen + tamano if ajustes['borde'] == 'arriba' else caja.y1 - margen

    # MuPDF añade un punto de tolerancia alrededor de la tinta. Permitir
    # que esa tolerancia llegue al borde sin recortar los glifos.
    if (ancho > caja.width - 2 * margen
            or y + tinta.y0 + 1 < caja.y0 or y + tinta.y1 - 1 > caja.y1):
        raise ApiError('El texto no cabe en la página. Reduce el tamaño o el margen.', 400)

    nombre = _poner_fuente(pagina, fuente)
    cm = ' '.join(f'{v:.10f}' for v in ~matriz_pagina(pagina))
    color = ' '.join(f'{v:.10f}' for v in ajustes['color'])
    caracteres = texto.encode('cp1252').hex()
    contenido = (f'\nQ\nq {cm} cm BT /{nombre} {tamano} Tf {color} rg '
                 f'1 0 0 -1 {x:.10f} {y:.10f} Tm <{caracteres}> Tj ET Q\n')
    # Restaurar el estado inicial incluso si el contenido original trae un
    # recorte o una transformación para el resto de la página.
    pagina.wrap_contents()
    fitz.TOOLS._insert_contents(pagina, b'q\n', overlay=False)
    fitz.TOOLS._insert_contents(pagina, contenido.encode('ascii'), overlay=True)


def _poner_fuente(pagina, fuente: fitz.Font) -> str:
    motor = fitz.mupdf
    pdf = motor.pdf_document_from_fz_document(pagina.parent.this)
    hoja = motor.pdf_page_from_fz_page(pagina.this)
    recursos = motor.pdf_page_resources(hoja)
    # La copia tiene que ser entera. Con `pdf_copy_dict` el diccionario de
    # imágenes seguía siendo el mismo objeto en todas las páginas que comparten
    # recursos, y al guardar con `garbage` MuPDF lo renumeraba una vez por cada
    # una: imágenes perdidas o cambiadas por otra, sin ningún error. Y hay que
    # resolver antes la referencia, porque de una indirecta sólo copia el número
    # y se acabaría escribiendo en los recursos compartidos.
    recursos = (motor.pdf_deep_copy_obj(motor.pdf_resolve_indirect(recursos))
                if motor.pdf_is_dict(recursos) else motor.pdf_new_dict(pdf, 1))
    fuentes = motor.pdf_dict_gets(recursos, 'Font')
    fuentes = motor.pdf_copy_dict(fuentes) if motor.pdf_is_dict(fuentes) else motor.pdf_new_dict(pdf, 1)
    nombre = 'CajaTexto'
    while not motor.pdf_is_null(motor.pdf_dict_gets(fuentes, nombre)):
        nombre += '_'
    referencia = motor.pdf_add_simple_font(pdf, fuente.this, motor.PDF_SIMPLE_ENCODING_LATIN)
    motor.pdf_dict_puts(fuentes, nombre, referencia)
    motor.pdf_dict_puts(recursos, 'Font', fuentes)
    motor.pdf_dict_puts(hoja.obj(), 'Resources', recursos)
    return nombre
