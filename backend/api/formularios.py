"""Selección de páginas sin perder el árbol AcroForm del documento."""
import re

import fitz
import pikepdf as pdf

from api.paginas_pdf import conservar_ramas


def seleccionar_paginas(documento: fitz.Document, paginas: list[int]) -> None:
    conservar_ramas(documento, paginas)
    catalogo = documento.pdf_catalog()
    tipo, valor = documento.xref_get_key(catalogo, 'AcroForm')
    if tipo not in {'dict', 'xref'}:
        documento.select(paginas)
        return

    # Usar un objeto indirecto permite modificar Fields sin reescribir DR,
    # DA ni los demás recursos del formulario, incluso si venía directo.
    if tipo == 'dict':
        formulario = documento.get_new_xref()
        documento.update_object(formulario, valor)
        valor = f'{formulario} 0 R'
    else:
        formulario = int(valor.split()[0])

    conservados = set()
    padres = set()
    for numero in set(paginas):
        for xref, subtipo, _ in documento[numero].annot_xrefs():
            if subtipo != fitz.PDF_ANNOT_WIDGET:
                continue
            while xref not in conservados:
                conservados.add(xref)
                tipo_padre, padre = documento.xref_get_key(xref, 'Parent')
                if tipo_padre != 'xref':
                    break
                xref = int(padre.split()[0])
                padres.add(xref)

    # select también vacía Kids en campos padre. Guardar las listas antes.
    listas = []

    def filtrar(xref, clave):
        tipo_lista, lista = documento.xref_get_key(xref, clave)
        if tipo_lista == 'xref':
            lista = documento.xref_object(int(lista.split()[0]))
        elif tipo_lista != 'array':
            return
        referencias = [m.group() for m in re.finditer(r'(\d+)\s+\d+\s+R\b', lista)
                       if int(m.group(1)) in conservados]
        listas.append((xref, clave, '[' + ' '.join(referencias) + ']'))

    for padre in padres:
        filtrar(padre, 'Kids')
    filtrar(formulario, 'Fields')
    filtrar(formulario, 'CO')
    documento.select(paginas)
    if not conservados:
        return
    for xref, clave, referencias in listas:
        documento.xref_set_key(xref, clave, referencias)
    documento.xref_set_key(catalogo, 'AcroForm', valor)


_TOKEN_DA = re.compile(rb'%[^\r\n]*|/[^\x00\t\n\f\r ()<>\[\]{}%/]+|[^\x00\t\n\f\r ()<>\[\]{}%/]+')
_TAMANO_FUENTE = re.compile(rb'[+-]?(?:\d+\.?\d*|\.\d+)')


def _ajustar_fuentes(apariencia, alias):
    original = bytes(apariencia)
    tokens = [t for t in _TOKEN_DA.finditer(original) if not t[0].startswith(b'%')]
    salida = bytearray()
    inicio = 0
    for nombre, tamano, operador in zip(tokens, tokens[1:], tokens[2:]):
        if operador[0] != b'Tf' or not nombre[0].startswith(b'/') or not _TAMANO_FUENTE.fullmatch(tamano[0]):
            continue
        nuevo = alias.get(str(pdf.Object.parse(nombre[0])))
        if nuevo is None:
            continue
        salida.extend(original[inicio:nombre.start()])
        salida.extend(pdf.Name(nuevo).unparse())
        inicio = nombre.end()
    salida.extend(original[inicio:])
    return pdf.String(bytes(salida))


def _nombre_libre(nombre, ocupados):
    nuevo = nombre
    sufijo = 2
    while nuevo in ocupados:
        nuevo = f'{nombre}_{sufijo}'
        sufijo += 1
    return nuevo


def _unir_recursos(destino, origen, copiar):
    renombres = {}
    recursos = origen.get('/DR')
    if not isinstance(recursos, pdf.Dictionary):
        return renombres
    if '/DR' not in destino:
        destino.DR = pdf.Dictionary()
    for categoria, grupo in recursos.items():
        propios = destino.DR.get(categoria)
        if propios is None:
            destino.DR[categoria] = copiar(grupo)
        elif isinstance(propios, pdf.Dictionary) and isinstance(grupo, pdf.Dictionary):
            for nombre, recurso in grupo.items():
                if categoria == '/Font':
                    nuevo = _nombre_libre(nombre, propios)
                    propios[nuevo] = copiar(recurso)
                    if nuevo != nombre:
                        renombres[nombre] = nuevo
                elif nombre not in propios:
                    propios[nombre] = copiar(recurso)
    return renombres


def unir_formulario(salida, origen, formulario, nombres):
    """Registra en un paso el mismo árbol que referencian los widgets ya copiados."""
    campos = formulario.get('/Fields')
    if not isinstance(campos, pdf.Array) or not len(campos):
        return

    def copiar(objeto):
        if not isinstance(objeto, pdf.Object):
            return objeto
        return salida.copy_foreign(objeto if objeto.is_indirect else origen.make_indirect(objeto))

    destino = salida.Root.get('/AcroForm')
    if destino is None:
        destino = salida.make_indirect(pdf.Dictionary(Fields=pdf.Array()))
        salida.Root.AcroForm = destino
    alias = _unir_recursos(destino, formulario, copiar)
    apariencia = formulario.get('/DA')
    if isinstance(apariencia, pdf.String):
        apariencia = _ajustar_fuentes(apariencia, alias) if alias else pdf.String(bytes(apariencia))
        if '/DA' not in destino:
            destino.DA = apariencia
    alineacion = formulario.get('/Q')

    copiados = set()
    for original in campos:
        if not isinstance(original, pdf.Dictionary):
            continue
        campo = copiar(original)
        if isinstance(campo.get('/T'), pdf.String):
            nombre = str(campo.T)
            nuevo = _nombre_libre(nombre, nombres)
            if nuevo != nombre:
                campo.T = pdf.String(nuevo)
            nombres.add(nuevo)
        if '/Q' not in campo and alineacion is not None:
            campo.Q = alineacion
        destino.Fields.append(campo)
        pendientes = [campo]
        while pendientes:
            hijo = pendientes.pop()
            if not isinstance(hijo, pdf.Dictionary) or hijo.objgen in copiados:
                continue
            if hijo.is_indirect:
                copiados.add(hijo.objgen)
            if alias and isinstance(hijo.get('/DA'), pdf.String):
                hijo.DA = _ajustar_fuentes(hijo.DA, alias)
            hijos = hijo.get('/Kids')
            if isinstance(hijos, pdf.Array):
                pendientes.extend(hijos)
        if '/DA' not in campo and apariencia is not None:
            campo.DA = apariencia

    orden = formulario.get('/CO')
    if isinstance(orden, pdf.Array):
        for campo in orden:
            if isinstance(campo, pdf.Dictionary) and campo.is_indirect:
                copia = copiar(campo)
                if copia.objgen in copiados:
                    if '/CO' not in destino:
                        destino.CO = pdf.Array()
                    destino.CO.append(copia)
    if formulario.get('/NeedAppearances'):
        destino.NeedAppearances = True
    banderas = formulario.get('/SigFlags')
    if isinstance(banderas, int):
        destino.SigFlags = destino.get('/SigFlags', 0) | banderas
