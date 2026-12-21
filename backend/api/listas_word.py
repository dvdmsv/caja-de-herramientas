"""Lee la numeración OOXML y señala los párrafos antes de pasarlos a Mammoth."""

import re
from dataclasses import dataclass
from io import BytesIO
from shutil import copyfileobj
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from lxml import etree

from api.pdf_estructura import _escapar_en_linea

_W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
_ROMANOS = (
    ('', 'M', 'MM', 'MMM'), ('', 'C', 'CC', 'CCC', 'CD', 'D', 'DC', 'DCC', 'DCCC', 'CM'),
    ('', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'), ('', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'),
)


def _hijo(elemento, clave):
    return elemento.find(_W + clave) if elemento is not None else None


def _atributo(elemento, clave):
    return elemento.get(_W + clave) if elemento is not None else None


def _valor(elemento, clave):
    return _atributo(_hijo(elemento, clave), 'val')


def _entero(texto):
    if texto is None or not re.fullmatch(r'-?[0-9]{1,16}', texto):
        return None
    numero = int(texto)
    return numero if abs(numero) <= 9007199254740991 else None


def _indices(elemento, clave, identificador):
    return {_atributo(nodo, identificador): nodo for nodo in elemento.findall(_W + clave)} if elemento is not None else {}


def _primero(fuentes, clave):
    return next((dato for fuente in fuentes if (dato := _valor(fuente, clave)) is not None), None)


def _numero_word(numero, estilo):
    if estilo in ('upperLetter', 'lowerLetter') and 1 <= numero <= 32767:
        veces, letra = divmod(numero - 1, 26)
        return chr((65 if estilo == 'upperLetter' else 97) + letra) * (veces + 1)
    if estilo in ('upperRoman', 'lowerRoman') and 1 <= numero <= 3999:
        texto = ''.join(grupo[int(digito)] for grupo, digito in zip(_ROMANOS, f'{numero:04}'))
        return texto.lower() if estilo == 'lowerRoman' else texto
    if estilo == 'decimalZero' and abs(numero) < 10:
        return f'{numero:03}' if numero < 0 else f'{numero:02}'
    return str(numero)


@dataclass(frozen=True)
class MarcaWord:
    instancia: str
    nivel: int
    numero: int
    etiqueta: str
    delimitador: str | None
    sin_marca: bool = False


@dataclass(frozen=True)
class _Nivel:
    inicio: int = 1
    estilo: str = 'decimal'
    texto: str = ''
    reinicio: int = 0
    legal: bool = False


class _ListasWord:
    def __init__(self, raiz, estilos):
        self.instancias = _indices(raiz, 'num', 'numId')
        self.abstractos = _indices(raiz, 'abstractNum', 'abstractNumId')
        self.estilos = _indices(estilos, 'style', 'styleId')
        self.cuentas = {}
        self.niveles = {}
        self.estilo_lista = {}
        for instancia, num in self.instancias.items():
            abstracto = self.abstractos.get(_valor(num, 'abstractNumId'))
            for nivel, definicion in _indices(abstracto, 'lvl', 'ilvl').items():
                estilo = _valor(definicion, 'pStyle')
                if estilo:
                    self.estilo_lista.setdefault(estilo, (instancia, _entero(nivel) or 0))
        self.estilo_por_defecto = next((clave for clave, e in self.estilos.items()
                                       if _atributo(e, 'type') == 'paragraph' and _atributo(e, 'default') in ('1', 'true', 'on')), '')

    def _cadena(self, identificador):
        vistos = set()
        while identificador and identificador not in vistos:
            vistos.add(identificador)
            estilo = self.estilos.get(identificador)
            if estilo is None:
                break
            yield estilo
            identificador = _valor(estilo, 'basedOn')

    def _nivel(self, instancia, nivel, visitadas=frozenset()):
        clave = (instancia, nivel)
        if clave in self.niveles:
            return self.niveles[clave]
        if instancia in visitadas:
            return None
        num = self.instancias.get(instancia)
        abstracto = self.abstractos.get(_valor(num, 'abstractNumId'))
        modificacion = _indices(num, 'lvlOverride', 'ilvl').get(str(nivel))
        niveles = _indices(abstracto, 'lvl', 'ilvl')
        original = niveles.get(str(nivel), niveles.get(None) if nivel == 0 else None)
        configuracion = _hijo(modificacion, 'lvl')
        vinculo = _valor(abstracto, 'numStyleLink')
        enlace = _primero((_hijo(_hijo(estilo, 'pPr'), 'numPr') for estilo in self._cadena(vinculo)), 'numId')
        heredado = self._nivel(enlace, nivel, visitadas | {instancia}) if original is None and enlace else None
        if original is None and configuracion is None and heredado is None:
            self.niveles[clave] = None
            return None
        bases = (configuracion, original)
        estilo = _primero(bases, 'numFmt') or (heredado.estilo if heredado else 'decimal')
        texto = _primero(bases, 'lvlText')
        inicio = _entero(_valor(modificacion, 'startOverride'))
        reinicio = _entero(_primero(bases, 'lvlRestart'))
        legal = next((n for base in bases if (n := _hijo(base, 'isLgl')) is not None), None)
        if inicio is None:
            inicio = _entero(_primero(bases, 'start'))
        resultado = _Nivel(
            inicio=inicio if inicio is not None else heredado.inicio if heredado else 1,
            estilo=estilo,
            texto=texto if texto is not None else heredado.texto if heredado else '' if estilo in ('bullet', 'none') else f'%{nivel + 1}.',
            reinicio=reinicio if reinicio is not None else heredado.reinicio if heredado else nivel,
            legal=_atributo(legal, 'val') not in ('0', 'false', 'off') if legal is not None else heredado.legal if heredado else False,
        )
        self.niveles[clave] = resultado
        return resultado

    def marcar(self, parrafo):
        propiedades = _hijo(parrafo, 'pPr')
        estilo = _valor(propiedades, 'pStyle') or self.estilo_por_defecto
        cadena = list(self._cadena(estilo))
        numeracion = [_hijo(p, 'numPr') for p in (propiedades, *(_hijo(e, 'pPr') for e in cadena))]
        implicita = next((lista for e in (estilo, *(_atributo(e, 'styleId') for e in cadena))
                         if (lista := self.estilo_lista.get(e))), ('', 0))
        instancia = _primero(numeracion, 'numId') or implicita[0]
        if not instancia or instancia == '0':
            return None
        nivel = _entero(_primero(numeracion, 'ilvl'))
        if nivel is None:
            nivel = implicita[1] if implicita[0] == instancia else 0
        if not 0 <= nivel <= 8:
            return None
        definicion = self._nivel(instancia, nivel)
        if definicion is None:
            return None
        cuentas = self.cuentas.setdefault(instancia, {})
        numero = cuentas.get(nivel, definicion.inicio - 1) + 1
        cuentas[nivel] = numero
        for posterior in list(cuentas):
            if posterior > nivel:
                reinicio = self._nivel(instancia, posterior).reinicio
                if 0 < reinicio and nivel < reinicio:
                    del cuentas[posterior]

        def resolver(coincidencia):
            superior = int(coincidencia[1]) - 1
            if superior > nivel:
                return ''
            otro = self._nivel(instancia, superior)
            return (_numero_word(cuentas.get(superior, otro.inicio), 'decimal' if definicion.legal else otro.estilo)
                    if otro is not None else coincidencia[0])

        if definicion.estilo == 'none':
            return MarcaWord(instancia, nivel, numero, '', None, sin_marca=True)
        etiqueta = '' if definicion.estilo == 'bullet' else re.sub(r'%([1-9])', resolver, definicion.texto)
        delimitador = etiqueta[-1] if 0 <= numero <= 999999999 and etiqueta in (f'{numero}.', f'{numero})') else None
        return MarcaWord(instancia, nivel, numero, etiqueta, delimitador)


def prefijo_visible(marca):
    return re.sub(r'[.!#()+-]', lambda m: '\\' + m[0], _escapar_en_linea(marca.etiqueta)) + ' ' if marca.etiqueta else ''


def renderizar_lista(items):
    niveles = []
    salida = []
    for marca, texto in items:
        while niveles and niveles[-1][0].nivel > marca.nivel:
            niveles.pop()
        anterior, sangria, ancho = niveles[-1] if niveles else (None, 0, 0)
        mismo_nivel = anterior is not None and anterior.nivel == marca.nivel
        if not mismo_nivel:
            sangria += ancho
        else:
            niveles.pop()
        marcador = f'{marca.numero}{marca.delimitador}' if marca.delimitador else '-'
        ancho = len(marcador) + 1
        reinicio = (mismo_nivel and marca.delimitador == anterior.delimitador
                    and (marca.instancia != anterior.instancia or marca.delimitador and marca.numero != anterior.numero + 1))
        niveles.append((marca, sangria, ancho))
        primera, *resto = (('' if marca.delimitador else prefijo_visible(marca)) + texto.strip()).split('\n')
        prefijo = ' ' * sangria
        lineas = [prefijo + '<!-- -->', ''] if reinicio else []
        lineas.extend((f'{prefijo}{marcador} {primera}', *(' ' * (sangria + ancho) + linea if linea else '' for linea in resto)))
        salida.append('\n'.join(lineas))
    return '\n\n'.join(salida)


def preparar_listas_docx(archivo, preparar_imagenes=None):
    """Devuelve el DOCX original o una copia comprimida en memoria con marcas temporales."""
    marcas = {}
    try:
        with ZipFile(archivo) as entrada:
            nombres = set(entrada.namelist())
            hay_listas = 'word/numbering.xml' in nombres
            if not hay_listas and preparar_imagenes is None:
                return archivo, marcas
            parser = etree.XMLParser(resolve_entities=False, no_network=True)
            origen = etree.fromstring(entrada.read('word/document.xml'), parser)
            modificado = preparar_imagenes(origen, entrada) if preparar_imagenes else False
            if hay_listas:
                niveles = etree.fromstring(entrada.read('word/numbering.xml'), parser)
                estilos = (etree.fromstring(entrada.read('word/styles.xml'), parser)
                           if 'word/styles.xml' in nombres else None)
                listas = _ListasWord(niveles, estilos)
            existentes = {n.get(_W + 'name') for n in origen.iter(_W + 'bookmarkStart')}
            prefijo = '_pdfLista_'
            while any(nombre and nombre.startswith(prefijo) for nombre in existentes):
                prefijo += '_'
            inicial = 1 + max((_entero(n.get(_W + 'id')) or 0 for n in origen.iter(_W + 'bookmarkStart')), default=0)
            for parrafo in (origen.iter(_W + 'p') if hay_listas else ()):
                if any(n.tag in (_W + 'del', _W + 'moveFrom') for n in parrafo.iterancestors()):
                    continue
                propiedades = _hijo(parrafo, 'pPr')
                if _hijo(_hijo(propiedades, 'rPr'), 'del') is not None:
                    continue
                marca = listas.marcar(parrafo)
                if marca is None:
                    continue
                modificado = True
                if propiedades is None:
                    propiedades = etree.Element(_W + 'pPr')
                    parrafo.insert(0, propiedades)
                num = _hijo(propiedades, 'numPr')
                if num is None:
                    num = etree.SubElement(propiedades, _W + 'numPr')
                for clave, dato in (('ilvl', '0'), ('numId', '0')):
                    dato_xml = _hijo(num, clave)
                    if dato_xml is None:
                        dato_xml = etree.SubElement(num, _W + clave)
                    dato_xml.set(_W + 'val', dato)
                if marca.sin_marca:
                    continue
                nombre = f'{prefijo}{len(marcas) + 1}'
                identificador = str(inicial + len(marcas))
                marcas[nombre] = marca
                parrafo.insert(1, etree.Element(_W + 'bookmarkStart', {_W + 'name': nombre, _W + 'id': identificador}))
                parrafo.insert(2, etree.Element(_W + 'bookmarkEnd', {_W + 'id': identificador}))
            if not modificado:
                return archivo, marcas
            salida = BytesIO()
            with ZipFile(salida, 'w', compression=ZIP_DEFLATED) as paquete:
                for entrada_zip in entrada.infolist():
                    nombre = entrada_zip.filename
                    if nombre == 'word/document.xml':
                        paquete.writestr(nombre, etree.tostring(origen, encoding='utf-8', xml_declaration=True))
                    else:
                        with entrada.open(entrada_zip) as fuente, paquete.open(nombre, 'w') as destino:
                            copyfileobj(fuente, destino, length=1024 * 1024)
            salida.seek(0)
            return salida, marcas
    except (BadZipFile, KeyError, etree.XMLSyntaxError):
        # MarkItDown mantiene su recuperación habitual de paquetes y XML irregulares.
        return archivo, {}
    finally:
        archivo.seek(0)
