"""Edición de ActualText en páginas y Form XObject tras el tachado."""

import re
from secrets import token_hex

import fitz
import pikepdf

from api.texto_tachado_pdf import _ERROR_TACHADO, capas, texto_compacto
from errors import ApiError


M = fitz.mupdf


def _contenido(pagina) -> bytes:
    """El dibujo de la página. PyMuPDF falla si está en blanco y no tiene ninguno."""
    return pagina.read_contents() if pagina.get_contents() else b''


def _editar_flujo(datos, editar):
    # Los nombres PDF admiten escapes #xx. Deja fuera sólo los flujos que
    # claramente carecen de la clave y evita reconstruir los demás sin cambios.
    if b'/ActualText' not in datos and b'#' not in datos:
        return None
    with pikepdf.Pdf.new() as auxiliar:
        instrucciones = pikepdf.parse_content_stream(auxiliar.make_stream(datos))
        cambiado = False
        for instruccion in instrucciones:
            if str(instruccion.operator) not in ('BDC', 'DP') or len(instruccion.operands) != 2:
                continue
            propiedades = instruccion.operands[1]
            if not isinstance(propiedades, pikepdf.Dictionary):
                continue
            actual = propiedades.get('/ActualText')
            if not isinstance(actual, pikepdf.String):
                continue
            nuevo = editar(str(actual))
            if nuevo is None:
                continue
            if nuevo.strip():
                propiedades.ActualText = pikepdf.String(nuevo)
            else:
                del propiedades['/ActualText']
            cambiado = True
        return pikepdf.unparse_content_stream(instrucciones) if cambiado else None


def _alternativa_editada(diccionario, editar):
    actual = M.pdf_dict_gets(diccionario, 'ActualText')
    return editar(M.pdf_to_text_string(actual)) if M.pdf_is_string(actual) else None


def _escribir_alternativa(diccionario, nuevo):
    if nuevo.strip():
        M.pdf_dict_puts(diccionario, 'ActualText', M.pdf_new_text_string(nuevo))
    else:
        M.pdf_dict_dels(diccionario, 'ActualText')


def _posiciones_de_etiquetas(pagina, prefijo, *, en_forma=False):
    posiciones = {}
    # En un Form MuPDF puede conservar el primer glifo dibujado en la extracción.
    inicio = '.' + prefijo[1:] if en_forma else prefijo
    final = r'([\ue030-\ue039]+\ue002)' if en_forma else r'(\d+Z)'
    patron = re.compile(inicio + final)
    for linea in capas(pagina)[0]:
        texto, indices = texto_compacto(linea.texto)
        for coincidencia in patron.finditer(texto):
            posiciones.setdefault(prefijo + coincidencia.group(1), []).append(linea.cajas[indices[coincidencia.start()]])
    return posiciones


def _separar_etiquetas_de_formas(pagina, plan, reemplazos, conservadas):
    """Separa usos de Form sólo cuando se identifica cada alternativa en la página."""
    documento = pagina.parent
    pdf = M.pdf_document_from_fz_document(documento.this)
    hoja = M.pdf_page_from_fz_page(pagina.this)
    recursos_pagina = M.pdf_page_resources(hoja)
    if not M.pdf_dict_len(M.pdf_dict_gets(recursos_pagina, 'XObject')):
        return
    # La zona privada evita que MuPDF empareje el sondeo con letras del Form.
    prefijo = '\ue000' + ''.join(chr(0xe010 + int(c, 16)) for c in token_hex(3)) + '\ue001'
    variantes, grupos = {}, {}
    activos, intactas = set(), set()
    cantidad, posible = 0, True

    def marcar(texto):
        nonlocal cantidad, posible
        if not posible:
            return None
        if texto not in variantes:
            variantes[texto] = plan.variantes(texto)
        if not variantes[texto]:
            return None
        codigos = grupos.setdefault(texto, [])
        if len(codigos) >= len(variantes[texto]):
            posible = False
            return None
        codigo = prefijo + ''.join(chr(0xe030 + int(c)) for c in str(cantidad)) + '\ue002'
        cantidad += 1
        codigos.append(codigo)
        return codigo

    def alias_en(diccionario, base):
        nombre = base
        while not M.pdf_is_null(M.pdf_dict_gets(diccionario, nombre)):
            nombre += '_'
        return nombre

    def reemplazar_operando(instruccion, posicion, valor):
        operandos = list(instruccion.operands)
        operandos[posicion] = valor
        return pikepdf.ContentStreamInstruction(operandos, instruccion.operator)

    def flujo(datos, diccionario=None):
        return M.pdf_add_stream(pdf, M.fz_new_buffer_from_copied_data(datos), diccionario or M.PdfObj(), 0)

    def preparar(datos, recursos, *, en_forma=False, heredados=False):
        if not posible:
            return None
        instrucciones = pikepdf.parse_content_stream(auxiliar.make_stream(datos))
        objetos = M.pdf_dict_gets(recursos, 'XObject')
        propiedades = M.pdf_dict_gets(recursos, 'Properties')
        propios, nuevas = None, None
        formas_usadas, formas_sustituidas = set(), set()
        propiedades_usadas, propiedades_sustituidas = set(), set()
        cambio, hijo_hereda = False, False
        for i, instruccion in enumerate(instrucciones):
            operador, operandos = str(instruccion.operator), instruccion.operands
            if operador == 'Do' and len(operandos) == 1 and isinstance(operandos[0], pikepdf.Name):
                nombre = str(operandos[0])[1:]
                original = M.pdf_dict_gets(objetos, nombre)
                if M.pdf_is_stream(original) and M.pdf_to_name(M.pdf_dict_gets(original, 'Subtype')) == 'Form':
                    copia, hereda = preparar_forma(original, recursos)
                    hijo_hereda |= hereda
                    if copia is not None:
                        if propios is None:
                            propios = M.pdf_copy_dict(objetos)
                        alias = alias_en(propios, f'CajaForma{i}')
                        M.pdf_dict_puts(propios, alias, copia)
                        instrucciones[i] = reemplazar_operando(instruccion, 0, pikepdf.Name('/' + alias))
                        formas_sustituidas.add(nombre)
                        formas_usadas.add(alias)
                        cambio = True
                        continue
                formas_usadas.add(nombre)
            if operador not in ('BDC', 'DP') or len(operandos) != 2:
                continue
            etiqueta = operandos[1]
            if isinstance(etiqueta, pikepdf.Name):
                nombre = str(etiqueta)[1:]
                original = M.pdf_dict_gets(propiedades, nombre)
                actual = M.pdf_dict_gets(original, 'ActualText')
                codigo = marcar(M.pdf_to_text_string(actual)) if en_forma and operador == 'BDC' and M.pdf_is_string(actual) else None
                if codigo is not None:
                    if nuevas is None:
                        nuevas = M.pdf_copy_dict(propiedades)
                    alias = alias_en(nuevas, f'CajaEtiqueta{i}')
                    copia = M.pdf_copy_dict(original)
                    _escribir_alternativa(copia, codigo)
                    M.pdf_dict_puts(nuevas, alias, copia)
                    instrucciones[i] = reemplazar_operando(instruccion, 1, pikepdf.Name('/' + alias))
                    propiedades_sustituidas.add(nombre)
                    propiedades_usadas.add(alias)
                    cambio = True
                else:
                    propiedades_usadas.add(nombre)
            elif en_forma and operador == 'BDC' and isinstance(etiqueta, pikepdf.Dictionary):
                actual = etiqueta.get('/ActualText')
                codigo = marcar(str(actual)) if isinstance(actual, pikepdf.String) else None
                if codigo is not None:
                    etiqueta.ActualText = pikepdf.String(codigo)
                    cambio = True
        if not cambio or not posible:
            return None

        def depurar(diccionario, copia, sustituidos, usados):
            if hijo_hereda:
                return copia
            retirar = sustituidos - usados
            if heredados:
                retirar |= {M.pdf_to_name(M.pdf_dict_get_key(diccionario, i))
                            for i in range(M.pdf_dict_len(diccionario))} - usados
            if retirar:
                if copia is None:
                    copia = M.pdf_copy_dict(diccionario)
                for nombre in retirar:
                    M.pdf_dict_dels(copia, nombre)
            return copia

        propios = depurar(objetos, propios, formas_sustituidas, formas_usadas)
        nuevas = depurar(propiedades, nuevas, propiedades_sustituidas, propiedades_usadas)
        nuevos_recursos = M.pdf_copy_dict(recursos)
        if propios is not None:
            M.pdf_dict_puts(nuevos_recursos, 'XObject', propios)
        if nuevas is not None:
            M.pdf_dict_puts(nuevos_recursos, 'Properties', nuevas)
        return pikepdf.unparse_content_stream(instrucciones), nuevos_recursos

    def preparar_forma(forma, recursos_padre):
        xref = M.pdf_to_num(forma)
        locales = M.pdf_dict_gets(forma, 'Resources')
        hereda = not M.pdf_is_dict(locales)
        if xref in activos or len(activos) >= 32 or xref in intactas:
            return None, hereda
        activos.add(xref)
        try:
            preparado = preparar(documento.xref_stream(xref), recursos_padre if hereda else locales,
                                 en_forma=True, heredados=hereda)
        finally:
            activos.remove(xref)
        if preparado is None:
            if not hereda:
                intactas.add(xref)
            return None, hereda
        datos, recursos = preparado
        diccionario = M.pdf_copy_dict(forma)
        for clave in ('Length', 'Filter', 'DecodeParms'):
            M.pdf_dict_dels(diccionario, clave)
        M.pdf_dict_puts(diccionario, 'Resources', recursos)
        return flujo(datos, diccionario), False

    with pikepdf.Pdf.new() as auxiliar:
        preparado = preparar(_contenido(pagina), recursos_pagina)
    if preparado is None:
        return
    datos, recursos = preparado
    objeto = hoja.obj()
    contenido = M.pdf_dict_gets(objeto, 'Contents')
    anteriores = M.pdf_dict_gets(objeto, 'Resources')
    sondeo = flujo(datos)
    M.pdf_dict_puts(objeto, 'Contents', sondeo)
    M.pdf_dict_puts(objeto, 'Resources', recursos)
    confirmar = False
    try:
        posiciones = _posiciones_de_etiquetas(documento[pagina.number], prefijo, en_forma=True)
        for texto, codigos in grupos.items():
            cajas = [posiciones.get(codigo, []) for codigo in codigos]
            if (len(cajas) != len(variantes[texto]) or any(len(caja) != 1 for caja in cajas)
                    or {caja[0] for caja in cajas} != variantes[texto].keys()):
                return
        for texto, codigos in grupos.items():
            for codigo in codigos:
                nuevo = variantes[texto][posiciones[codigo][0]]
                reemplazos[codigo] = texto if nuevo is None else nuevo
                if nuevo is None:
                    conservadas.add(codigo)
        confirmar = True
    finally:
        if not confirmar:
            M.pdf_dict_puts(objeto, 'Contents', contenido)
            if M.pdf_is_null(anteriores):
                M.pdf_dict_dels(objeto, 'Resources')
            else:
                M.pdf_dict_puts(objeto, 'Resources', anteriores)


def separar_etiquetas_de_pagina(pagina: fitz.Page, plan):
    """Localiza los BDC ambiguos y distingue cada uso durante el tachado."""
    documento = pagina.parent
    pdf = M.pdf_document_from_fz_document(documento.this)
    hoja = M.pdf_page_from_fz_page(pagina.this)
    separadas, conservadas = set(), set()
    reemplazos = {}
    _separar_etiquetas_de_formas(pagina, plan, reemplazos, conservadas)
    recursos = M.pdf_page_resources(hoja)
    propiedades = M.pdf_dict_gets(recursos, 'Properties')

    def recortar(texto):
        conservadas.discard(texto)
        return reemplazos[texto] if texto in reemplazos else plan.recortar(texto)

    def comprobar():
        if conservadas:
            raise ApiError(_ERROR_TACHADO, 422)

    with pikepdf.Pdf.new() as auxiliar:
        instrucciones = pikepdf.parse_content_stream(auxiliar.make_stream(_contenido(pagina)))
        usos, directas = {}, {}
        for i, instruccion in enumerate(instrucciones):
            if str(instruccion.operator) != 'BDC' or len(instruccion.operands) != 2:
                continue
            nombre = instruccion.operands[1]
            if isinstance(nombre, pikepdf.Name):
                usos.setdefault(str(nombre)[1:], []).append(i)
            elif isinstance(nombre, pikepdf.Dictionary):
                actual = nombre.get('/ActualText')
                if isinstance(actual, pikepdf.String):
                    directas.setdefault(str(actual), []).append(i)

        candidatas = []
        for texto, indices in directas.items():
            if len(indices) > 1:
                cambios = plan.variantes(texto)
                if cambios and len(cambios) == len(indices):
                    candidatas.append((None, texto, indices, cambios))
        for nombre, indices in usos.items():
            if len(indices) < 2:
                continue
            propiedad = M.pdf_dict_gets(propiedades, nombre)
            actual = M.pdf_dict_gets(propiedad, 'ActualText')
            if not M.pdf_is_string(actual):
                continue
            texto = M.pdf_to_text_string(actual)
            cambios = plan.variantes(texto)
            if cambios and len(cambios) == len(indices) and None in cambios.values():
                candidatas.append((nombre, texto, indices, cambios))
        if not candidatas:
            return separadas, recortar, comprobar

        # Cada uso emite un identificador temporal en el lugar real de su texto.
        # La primera caja permite vincularlo con el plan, incluso en la misma línea.
        prefijo = 'S' + token_hex(3).upper() + 'Z'
        prueba = instrucciones.copy()
        codigos = {}
        for nombre, _, indices, _ in candidatas:
            for i in indices:
                codigo = f'{prefijo}{i}Z'
                codigos[i] = codigo
                etiqueta = (pikepdf.Dictionary(instrucciones[i].operands[1])
                            if nombre is None else pikepdf.Dictionary())
                etiqueta.ActualText = pikepdf.String(codigo)
                prueba[i] = pikepdf.ContentStreamInstruction(
                    [instrucciones[i].operands[0], etiqueta], pikepdf.Operator('BDC'))
        objeto = hoja.obj()
        contenido = M.pdf_dict_gets(objeto, 'Contents')
        buffer = M.fz_new_buffer_from_copied_data(pikepdf.unparse_content_stream(prueba))
        M.pdf_dict_puts(objeto, 'Contents', M.pdf_add_stream(pdf, buffer, M.PdfObj(), 0))
        try:
            posiciones = _posiciones_de_etiquetas(documento[pagina.number], prefijo)
        finally:
            M.pdf_dict_puts(objeto, 'Contents', contenido)

        propias, modificado = None, False
        for nombre, texto, indices, cambios in candidatas:
            cajas = [posiciones.get(codigos[i], []) for i in indices]
            if any(len(caja) != 1 for caja in cajas) or {caja[0] for caja in cajas} != cambios.keys():
                continue
            modificado = True
            if nombre is None:
                for i, caja in zip(indices, cajas):
                    nuevo = cambios[caja[0]]
                    marca = codigos[i]
                    reemplazos[marca] = texto if nuevo is None else nuevo
                    if nuevo is None:
                        conservadas.add(marca)
                    etiqueta = instrucciones[i].operands[1]
                    etiqueta.ActualText = pikepdf.String(marca)
                continue
            if propias is None:
                propias = M.pdf_copy_dict(propiedades)
            separadas.add(nombre)
            original = M.pdf_dict_gets(propiedades, nombre)
            for i, caja in zip(indices, cajas):
                nuevo = cambios[caja[0]]
                if nuevo is None:
                    continue
                copia = M.pdf_copy_dict(original)
                _escribir_alternativa(copia, nuevo)
                alias = f'CajaTachado{i}'
                while not M.pdf_is_null(M.pdf_dict_gets(propias, alias)):
                    alias += '_'
                M.pdf_dict_puts(propias, alias, copia)
                separadas.add(alias)
                instrucciones[i] = pikepdf.ContentStreamInstruction(
                    [instrucciones[i].operands[0], pikepdf.Name('/' + alias)], pikepdf.Operator('BDC'))
        if modificado:
            buffer = M.fz_new_buffer_from_copied_data(pikepdf.unparse_content_stream(instrucciones))
            M.pdf_dict_puts(objeto, 'Contents', M.pdf_add_stream(pdf, buffer, M.PdfObj(), 0))
        if propias is not None:
            nuevos = M.pdf_copy_dict(recursos)
            M.pdf_dict_puts(nuevos, 'Properties', propias)
            M.pdf_dict_puts(objeto, 'Resources', nuevos)
        return separadas, recortar, comprobar


def editar_alternativas(pagina: fitz.Page, editar, *, separadas=()) -> None:
    """Actualiza las etiquetas seleccionadas y conserva el resto del marcado."""
    documento = pagina.parent
    pdf = M.pdf_document_from_fz_document(documento.this)
    hoja = M.pdf_page_from_fz_page(pagina.this)
    formas = {}

    def editar_recursos(original, omitir=()):
        propios = None
        propiedades = M.pdf_dict_gets(original, 'Properties')
        copia_propiedades = None
        for i in range(M.pdf_dict_len(propiedades)):
            clave = M.pdf_dict_get_key(propiedades, i)
            if M.pdf_to_name(clave) in omitir:
                continue
            diccionario = M.pdf_dict_get_val(propiedades, i)
            nuevo = _alternativa_editada(diccionario, editar)
            if nuevo is None:
                continue
            copia = M.pdf_copy_dict(diccionario)
            _escribir_alternativa(copia, nuevo)
            if copia_propiedades is None:
                copia_propiedades = M.pdf_copy_dict(propiedades)
            M.pdf_dict_put(copia_propiedades, clave, copia)
        if copia_propiedades is not None:
            propios = M.pdf_copy_dict(original)
            M.pdf_dict_puts(propios, 'Properties', copia_propiedades)

        objetos = M.pdf_dict_gets(original, 'XObject')
        copia_objetos = None
        for i in range(M.pdf_dict_len(objetos)):
            forma = M.pdf_dict_get_val(objetos, i)
            if not M.pdf_is_stream(forma) or M.pdf_to_name(M.pdf_dict_gets(forma, 'Subtype')) != 'Form':
                continue
            xref = M.pdf_to_num(forma)
            if xref not in formas:
                # Deja la referencia original al encontrar un ciclo.
                formas[xref] = None
                recursos = editar_recursos(M.pdf_dict_gets(forma, 'Resources'))
                datos = documento.xref_stream(xref)
                contenido = _editar_flujo(datos, editar)
                if contenido is not None or recursos is not None:
                    diccionario = M.pdf_copy_dict(forma)
                    for clave in ('Length', 'Filter', 'DecodeParms'):
                        M.pdf_dict_dels(diccionario, clave)
                    if recursos is not None:
                        M.pdf_dict_puts(diccionario, 'Resources', recursos)
                    flujo = M.fz_new_buffer_from_copied_data(datos if contenido is None else contenido)
                    formas[xref] = M.pdf_add_stream(pdf, flujo, diccionario, 0)
            if formas[xref] is not None:
                if copia_objetos is None:
                    copia_objetos = M.pdf_copy_dict(objetos)
                M.pdf_dict_put(copia_objetos, M.pdf_dict_get_key(objetos, i), formas[xref])
        if copia_objetos is not None:
            if propios is None:
                propios = M.pdf_copy_dict(original)
            M.pdf_dict_puts(propios, 'XObject', copia_objetos)
        return propios

    contenido = _editar_flujo(_contenido(pagina), editar)
    if contenido is not None:
        buffer = M.fz_new_buffer_from_copied_data(contenido)
        flujo = M.pdf_add_stream(pdf, buffer, M.PdfObj(), 0)
        M.pdf_dict_puts(hoja.obj(), 'Contents', flujo)
    recursos = editar_recursos(M.pdf_page_resources(hoja), separadas)
    if recursos is not None:
        M.pdf_dict_puts(hoja.obj(), 'Resources', recursos)


def _resolver_variantes_de_estructura(documento, indice, plan, grupos):
    """Localiza las alternativas del árbol sin cambiar el contenido de la página."""
    anteriores = []
    codigos = {}
    prefijo = 'S' + token_hex(3).upper() + 'Z'
    try:
        for texto, (variantes, nodos) in grupos.items():
            if len(nodos) != len(variantes):
                plan.recortar(texto)
            for nodo in nodos:
                codigo = f'{prefijo}{len(anteriores)}Z'
                codigos.setdefault(texto, []).append(codigo)
                anteriores.append((nodo, M.pdf_dict_gets(nodo, 'ActualText')))
                _escribir_alternativa(nodo, codigo)
        posiciones = _posiciones_de_etiquetas(documento[indice], prefijo)
    finally:
        for nodo, anterior in anteriores:
            M.pdf_dict_puts(nodo, 'ActualText', anterior)

    cambios = []
    for texto, (variantes, nodos) in grupos.items():
        cajas = [posiciones.get(codigo, []) for codigo in codigos[texto]]
        if any(len(caja) != 1 for caja in cajas) or {caja[0] for caja in cajas} != variantes.keys():
            plan.recortar(texto)
        for nodo, caja in zip(nodos, cajas):
            nuevo = variantes[caja[0]]
            if nuevo is not None:
                cambios.append((nodo, nuevo))
    return cambios


def preparar_estructura(documento: fitz.Document, editar=None, *, por_pagina=None):
    """Guarda el contexto accesible antes de que MuPDF tache el contenido."""
    pdf = M.pdf_document_from_fz_document(documento.this)
    catalogo = M.pdf_dict_gets(M.pdf_trailer(pdf), 'Root')
    raiz = M.pdf_dict_gets(catalogo, 'StructTreeRoot')
    nodos = [(M.pdf_dict_gets(raiz, 'K'), 0)]
    visitados = set()
    cambios = []
    ambiguas = {}
    while nodos:
        nodo, pagina = nodos.pop()
        if M.pdf_is_indirect(nodo):
            xref = M.pdf_to_num(nodo)
            if xref in visitados:
                continue
            visitados.add(xref)
        if M.pdf_is_array(nodo):
            nodos.extend((M.pdf_array_get(nodo, i), pagina) for i in range(M.pdf_array_len(nodo)))
        elif M.pdf_is_dict(nodo):
            pagina = M.pdf_to_num(M.pdf_dict_gets(nodo, 'Pg')) or pagina
            nodos.append((M.pdf_dict_gets(nodo, 'K'), pagina))
            if por_pagina is None:
                nuevo = _alternativa_editada(nodo, editar)
            elif pagina in por_pagina:
                indice, plan = por_pagina[pagina]
                actual = M.pdf_dict_gets(nodo, 'ActualText')
                if not M.pdf_is_string(actual):
                    continue
                texto = M.pdf_to_text_string(actual)
                grupos = ambiguas.get(indice)
                if grupos and texto in grupos:
                    grupos[texto][1].append(nodo)
                    continue
                variantes = plan.variantes(texto)
                if variantes:
                    ambiguas.setdefault(indice, {})[texto] = (variantes, [nodo])
                    continue
                nuevo = plan.recortar(texto)
            else:
                continue
            if nuevo is not None:
                cambios.append((nodo, nuevo))
    for indice, plan in (por_pagina or {}).values():
        if indice in ambiguas:
            cambios.extend(_resolver_variantes_de_estructura(documento, indice, plan, ambiguas[indice]))
    return cambios


def aplicar_estructura(cambios) -> None:
    for nodo, nuevo in cambios:
        if M.pdf_is_dict(nodo):
            _escribir_alternativa(nodo, nuevo)


def retirar_recursos_sustituidos(documento: fitz.Document) -> None:
    """Descarta los recursos del árbol que ninguna página sigue heredando."""
    pdf = M.pdf_document_from_fz_document(documento.this)
    catalogo = M.pdf_dict_gets(M.pdf_trailer(pdf), 'Root')
    activos = set()

    def necesita_heredar(nodo):
        xref = M.pdf_to_num(nodo)
        if xref in activos or not M.pdf_is_dict(nodo):
            return True
        hijos = M.pdf_dict_gets(nodo, 'Kids')
        propios = M.pdf_dict_gets(nodo, 'Resources')
        tiene_recursos = M.pdf_is_dict(propios)
        if not M.pdf_is_array(hijos):
            return not tiene_recursos
        activos.add(xref)
        try:
            dependencias = [necesita_heredar(M.pdf_array_get(hijos, i))
                            for i in range(M.pdf_array_len(hijos))]
        finally:
            activos.remove(xref)
        depende = any(dependencias)
        if tiene_recursos and not depende:
            M.pdf_dict_dels(nodo, 'Resources')
        return depende and not tiene_recursos

    necesita_heredar(M.pdf_dict_gets(catalogo, 'Pages'))
