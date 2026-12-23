"""Referencias de página que necesitan tratamiento antes de seleccionar en MuPDF."""
import fitz

from api import progreso

M = fitz.mupdf

HEREDABLES = ('Resources', 'MediaBox', 'CropBox', 'Rotate')
CAMPOS = ('FT', 'T', 'TU', 'TM', 'Ff', 'V', 'DV', 'DA', 'DR', 'Q', 'DS', 'RV', 'Opt',
          'MaxLen', 'TI', 'I', 'Lock', 'SV', 'Kids', 'Parent')
ATRIBUTOS_WIDGET = ('Type', 'Subtype', 'Rect', 'P', 'Contents', 'NM', 'M', 'F', 'AP', 'AS', 'Border',
                    'C', 'StructParent', 'OC', 'H', 'MK', 'A', 'BS')


def _copiar_diccionario(objeto):
    # Las referencias indirectas se conservan. Los contenedores directos
    # necesitan su propia copia para que el guardado los renumere una vez.
    return M.pdf_deep_copy_obj(M.pdf_resolve_indirect(objeto))


def conservar_ramas(documento: fitz.Document, paginas: list[int]) -> None:
    pdf = M.pdf_document_from_fz_document(documento.this)
    raiz = M.pdf_dict_gets(M.pdf_trailer(pdf), 'Root')
    indice = M.pdf_dict_gets(raiz, 'Outlines')
    if not M.pdf_is_dict(indice):
        return
    retenidas = {documento.page_xref(i) for i in paginas}
    visitados = set()

    def nivel(nodo, profundidad):
        queda_alguno = False
        while profundidad <= 256 and M.pdf_is_dict(nodo):
            numero = M.pdf_to_num(nodo)
            if numero and numero in visitados:
                break
            if numero:
                visitados.add(numero)
            hijos = nivel(M.pdf_dict_gets(nodo, 'First'), profundidad + 1)
            destino = _destino_local(pdf, nodo)
            eliminado = M.pdf_is_indirect(destino) and M.pdf_to_num(destino) not in retenidas
            if eliminado and hijos:
                # El selector de MuPDF elimina una rama si el destino de su
                # padre desaparece. Como encabezado puede conservar sus hijos.
                M.pdf_dict_dels(nodo, 'Dest')
                M.pdf_dict_dels(nodo, 'A')
            queda_alguno = queda_alguno or not eliminado or hijos
            nodo = M.pdf_dict_gets(nodo, 'Next')
        return queda_alguno

    nivel(M.pdf_dict_gets(indice, 'First'), 1)


def _destino_local(pdf, nodo):
    accion = M.pdf_dict_gets(nodo, 'A')
    if M.pdf_is_dict(accion):
        if M.pdf_to_name(M.pdf_dict_gets(accion, 'S')) != 'GoTo':
            return M.PdfObj()
        destino = M.pdf_dict_gets(accion, 'D')
    else:
        destino = M.pdf_dict_gets(nodo, 'Dest')
    if M.pdf_is_name(destino) or M.pdf_is_string(destino):
        destino = M.pdf_lookup_dest(pdf, destino)
    if M.pdf_is_dict(destino):
        destino = M.pdf_dict_gets(destino, 'D')
    if M.pdf_is_array(destino) and M.pdf_array_len(destino):
        return M.pdf_array_get(destino, 0)
    return M.PdfObj()


def duplicar_pagina(documento: fitz.Document, numero: int) -> int:
    """Añade otra página con anotaciones independientes y los mismos campos."""
    progreso.comprobar_cancelacion()
    pdf = M.pdf_document_from_fz_document(documento.this)
    original = M.pdf_lookup_page_obj(pdf, numero)
    objeto = _copiar_diccionario(original)
    for clave in HEREDABLES:
        valor = M.pdf_dict_get_inheritable(original, getattr(M, f'PDF_ENUM_NAME_{clave}'))
        if not M.pdf_is_null(valor):
            M.pdf_dict_puts(objeto, clave, M.pdf_deep_copy_obj(valor))
    copia = M.pdf_add_object(pdf, objeto)
    posicion = documento.page_count
    M.pdf_insert_page(pdf, -1, copia)
    anotaciones = M.pdf_dict_gets(original, 'Annots')
    if M.pdf_is_array(anotaciones):
        _duplicar_anotaciones(pdf, original, copia, anotaciones)
    return posicion


def _duplicar_anotaciones(pdf, original, copia, anotaciones):
    originales = M.pdf_new_array(pdf, M.pdf_array_len(anotaciones))
    nuevas = M.pdf_new_array(pdf, M.pdf_array_len(anotaciones))
    referencias = {}
    for i in range(M.pdf_array_len(anotaciones)):
        anotacion = M.pdf_array_get(anotaciones, i)
        if not M.pdf_is_dict(anotacion):
            M.pdf_array_push(originales, anotacion)
            continue
        xref = M.pdf_to_num(anotacion)
        widget = M.pdf_to_name(M.pdf_dict_gets(anotacion, 'Subtype')) == 'Widget'
        if widget:
            anotacion = _widget_separado(pdf, original, anotacion)
        M.pdf_array_push(originales, anotacion)
        diccionario = _copiar_diccionario(anotacion)
        M.pdf_dict_puts(diccionario, 'P', copia)
        nueva = M.pdf_add_object(pdf, diccionario)
        M.pdf_array_push(nuevas, nueva)
        if xref:
            referencias[xref] = nueva
        if widget:
            campo = M.pdf_dict_gets(anotacion, 'Parent')
            hijos = M.pdf_dict_gets(campo, 'Kids')
            if not M.pdf_is_array(hijos):
                hijos = M.pdf_new_array(pdf, 2)
                M.pdf_array_push(hijos, anotacion)
                M.pdf_dict_puts(campo, 'Kids', hijos)
            M.pdf_array_push(hijos, nueva)

    for nueva in referencias.values():
        relaciones = ('Popup', 'IRT', 'Parent') if M.pdf_to_name(M.pdf_dict_gets(nueva, 'Subtype')) == 'Popup' else ('Popup', 'IRT')
        for clave in relaciones:
            destino = M.pdf_to_num(M.pdf_dict_gets(nueva, clave))
            if destino in referencias:
                M.pdf_dict_puts(nueva, clave, referencias[destino])
    M.pdf_dict_puts(original, 'Annots', originales)
    M.pdf_dict_puts(copia, 'Annots', nuevas)


def _widget_separado(pdf, pagina, fusionado):
    padre = M.pdf_dict_gets(fusionado, 'Parent')
    if M.pdf_is_dict(padre) and all(M.pdf_is_null(M.pdf_dict_gets(fusionado, clave)) for clave in ('FT', 'T')):
        return fusionado
    # Un widget con nombre o tipo propios es también el campo terminal.
    # Mantener esa referencia en Fields, Kids y CO y separar sus widgets.
    objeto = _copiar_diccionario(fusionado)
    for clave in CAMPOS:
        M.pdf_dict_dels(objeto, clave)
    M.pdf_dict_puts(objeto, 'P', pagina)
    M.pdf_dict_puts(objeto, 'Parent', fusionado)
    widget = M.pdf_add_object(pdf, objeto)
    for clave in ATRIBUTOS_WIDGET:
        M.pdf_dict_dels(fusionado, clave)
    hijos = M.pdf_new_array(pdf, 2)
    M.pdf_array_push(hijos, widget)
    M.pdf_dict_puts(fusionado, 'Kids', hijos)
    return widget


def corregir_recuento(documento: fitz.Document) -> bool:
    """Recuenta las hojas de un árbol de páginas sin alterar sus referencias."""
    pdf = M.pdf_document_from_fz_document(documento.this)
    catalogo = M.pdf_dict_gets(M.pdf_trailer(pdf), 'Root')
    visitados, cambios = set(), []

    def contar(nodo, profundidad):
        numero = M.pdf_to_num(nodo)
        if not numero or numero in visitados or profundidad > 256 or not M.pdf_is_dict(nodo):
            return None
        visitados.add(numero)
        tipo = M.pdf_to_name(M.pdf_dict_gets(nodo, 'Type'))
        if tipo == 'Page':
            return 1
        hijos = M.pdf_dict_gets(nodo, 'Kids')
        if tipo != 'Pages' or not M.pdf_is_array(hijos):
            return None
        progreso.comprobar_cancelacion()
        total = 0
        for i in range(M.pdf_array_len(hijos)):
            cantidad = contar(M.pdf_array_get(hijos, i), profundidad + 1)
            if cantidad is None:
                return None
            total += cantidad
        cuenta = M.pdf_dict_gets(nodo, 'Count')
        if not M.pdf_is_number(cuenta) or M.pdf_to_real(cuenta) != total:
            cambios.append((nodo, total))
        return total

    if contar(M.pdf_dict_gets(catalogo, 'Pages'), 0) is None:
        return False
    for nodo, total in cambios:
        M.pdf_dict_puts(nodo, 'Count', M.pdf_new_int(total))
    return bool(cambios)
