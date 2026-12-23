"""Inspección y edición de TIFF y BigTIFF por rangos, sin decodificar el raster.

La fuente sólo expone su tamaño y una lectura por rango. Flask y el worker de
Android aplican el mismo plan de sustituciones y copian el resto del archivo.
"""
import struct
from dataclasses import dataclass
from functools import cached_property


CAMPOS_EXIF = {
    0x010F: 'Marca de la cámara',
    0x0110: 'Modelo de la cámara',
    0xA434: 'Objetivo',
    0x0131: 'Software',
    0x0132: 'Fecha',
    0x9003: 'Fecha de la toma',
    0x013B: 'Autor',
    0x8298: 'Copyright',
    0x013C: 'Equipo',
    0xA431: 'Número de serie',
}
IFD_FOTO = 0x8769
IFD_GPS = 0x8825
IFD_INTEROPERABILIDAD = 0xA005
CAMPOS_IFD_FOTO = {0x9003, 0xA431, 0xA434}
CAMPOS_EDITABLES = {f'exif:{etiqueta}': etiqueta for etiqueta in CAMPOS_EXIF}
PUNTEROS = {330: 'imagen', IFD_FOTO: 'foto', IFD_GPS: 'gps',
            IFD_INTEROPERABILIDAD: 'interoperabilidad'}
ANCHOS = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8,
          11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8}
ENTEROS = {3: 'H', 4: 'I', 13: 'I', 16: 'Q', 18: 'Q'}
COMENTARIOS = {270, 37510, 40092}
# Etiquetas de autoría y captura que también pueden aparecer en un IFD de imagen.
OTROS = {
    269, 285, 316, 33434, 33437, 34850, 34852, 34855, 34856, 34864, 34865,
    34866, 34867, 34868, 34869, 36864, 36868, 36880, 36881, 36882, 37121, 37122,
    37377, 37378, 37379, 37380, 37381, 37382, 37383, 37384, 37385, 37386, 37396,
    37500, 37520, 37521, 37522, 40091, 40093, 40094, 40095, 40960, 40961, 40962,
    40963, 41483, 41484, 41486, 41487, 41488, 41492, 41493, 41495, 41728, 41729,
    41730, 41985, 41986, 41987, 41988, 41989, 41990, 41991, 41992, 41993, 41994,
    41995, 41996, 42016, 42032, 42034, 42035, 42037, 42080, 42081, 42082,
}
TITULOS = {'xmp': 'Metadatos XMP', 'iptc': 'Datos IPTC (pies de foto, autoría)',
           'comentario': 'Comentario'}
PHOTOSHOP = b'Photoshop 3.0\0'
RECURSOS_PHOTOSHOP = {0x0404: 'iptc', 0x0424: 'xmp', 0x0422: 'exif:otros', 0x0423: 'exif:otros'}
# Campos de TIFF 6.0 necesarios para interpretar la primera imagen. Incluye
# color, franjas, teselas, JPEG incrustado, orientación y perfil ICC.
ETIQUETAS_RASTER = {
    *range(254, 267), 273, 274, *range(277, 294), *range(296, 302),
    *range(317, 326), *range(332, 343), 347, *range(512, 522), *range(529, 533),
    32995, 32996, 32997, 32998, 34675,
}
TIPOS_TIFF_CLASICO = {16: (4, 'Q', 'I'), 17: (9, 'q', 'i'), 18: (4, 'Q', 'I')}


class TiffError(ValueError):
    pass


class CambioTiffError(ValueError):
    pass


def recursos_photoshop(datos, inicio=0):
    """Delimita el recurso entero, incluidos el nombre y el relleno."""
    posicion = inicio
    while posicion < len(datos):
        inicio = posicion
        if posicion + 7 > len(datos) or datos[posicion:posicion + 4] not in (
                b'8BIM', b'AgHg', b'DCSR', b'PHUT'):
            raise TiffError('El bloque Photoshop está dañado.')
        recurso, = struct.unpack_from('>H', datos, posicion + 4)
        nombre = 1 + datos[posicion + 6]
        posicion += 6 + nombre + (nombre & 1)
        if posicion + 4 > len(datos):
            raise TiffError('El bloque Photoshop está truncado.')
        tamano, = struct.unpack_from('>I', datos, posicion)
        posicion += 4 + tamano + (tamano & 1)
        if posicion > len(datos):
            raise TiffError('El recurso Photoshop está truncado.')
        yield recurso, datos[inicio:posicion]


@dataclass(frozen=True)
class Etiqueta:
    id: int
    tipo: int
    cantidad: int
    posicion: int
    valor: int
    longitud: int
    externos: bool


@dataclass
class Directorio:
    inicio: int
    fin: int
    papel: str
    siguiente: int
    etiquetas: list[Etiqueta]
    hijos: dict[int, tuple[int, ...]]


@dataclass(frozen=True)
class CampoNuevo:
    id: int
    tipo: int
    cantidad: int
    datos: bytes


def _unir_rangos(rangos):
    unidos = []
    for comienzo, fin in sorted(rangos):
        if unidos and comienzo <= unidos[-1][1]:
            unidos[-1] = unidos[-1][0], max(fin, unidos[-1][1])
        elif comienzo < fin:
            unidos.append((comienzo, fin))
    return unidos


def _bloque(clave, etiqueta, valor='un bloque incrustado en el archivo'):
    return {'clave': clave, 'etiqueta': etiqueta, 'valor': valor, 'texto': '', 'editable': False}


def _familia(etiqueta, papel):
    if etiqueta == IFD_GPS:
        return 'gps'
    if etiqueta in (330, IFD_FOTO, 34377, 34675):
        return None
    if etiqueta in CAMPOS_EXIF:
        return f'exif:{etiqueta}'
    if etiqueta == 700:
        return 'xmp'
    if etiqueta == 33723:
        return 'iptc'
    if etiqueta in COMENTARIOS:
        return 'comentario'
    if etiqueta in OTROS or etiqueta == IFD_INTEROPERABILIDAD or papel in ('foto', 'interoperabilidad'):
        return 'exif:otros'
    return None


class Tiff:
    def __init__(self, longitud, leer):
        self.longitud = longitud
        self._leer = leer
        cabecera = self.leer(0, 4)
        if cabecera[:2] not in (b'II', b'MM'):
            raise TiffError('El archivo no es un TIFF válido.')
        self.orden = '<' if cabecera[:2] == b'II' else '>'
        version, = self.desempaquetar('H', 2)
        if version == 42:
            self.offset_primero, self.ancho, self.contador, self.formato_offset = 4, 4, 'H', 'I'
        elif version == 43 and self.desempaquetar('HH', 4) == (8, 0):
            self.offset_primero, self.ancho, self.contador, self.formato_offset = 8, 8, 'Q', 'Q'
        else:
            raise TiffError('La cabecera TIFF no es válida.')
        self.fin_cabecera = self.offset_primero + self.ancho
        self.registro = struct.Struct(self.orden + 'HH' + self.formato_offset)
        self.tamano_contador = struct.calcsize(self.orden + self.contador)
        self.tamano_registro = self.registro.size + self.ancho
        self.primero, = self.desempaquetar(self.formato_offset, self.offset_primero)
        if not self.primero:
            raise TiffError('El TIFF no contiene páginas.')

    def leer(self, inicio, tamano):
        if inicio < 0 or tamano < 0 or inicio + tamano > self.longitud:
            raise TiffError('El TIFF está truncado.')
        return self._leer(inicio, tamano)

    def desempaquetar(self, formato, inicio):
        estructura = struct.Struct(self.orden + formato)
        return estructura.unpack(self.leer(inicio, estructura.size))

    def empaquetar(self, formato, *valores):
        try:
            return struct.pack(self.orden + formato, *valores)
        except struct.error as error:
            raise TiffError('La edición supera el tamaño admitido por el TIFF.') from error

    def _enteros(self, etiqueta):
        formato = ENTEROS.get(etiqueta.tipo)
        if not formato:
            raise TiffError('Un desplazamiento del TIFF no es válido.')
        return (valor for valor, in struct.iter_unpack(
            self.orden + formato, self.leer(etiqueta.valor, etiqueta.longitud)))

    def _directorio(self, inicio, papel, buscar=None):
        if inicio < self.fin_cabecera:
            raise TiffError('Un directorio TIFF apunta a la cabecera.')
        cuenta, = self.desempaquetar(self.contador, inicio)
        registros = inicio + self.tamano_contador
        fin_registros = registros + cuenta * self.tamano_registro
        lotes = self.leer(registros, fin_registros - registros + self.ancho)
        siguiente, = struct.unpack_from(self.orden + self.formato_offset, lotes, fin_registros - registros)
        etiquetas, hijos = [], {}
        for relativo in range(0, fin_registros - registros, self.tamano_registro):
            id_etiqueta, tipo, cantidad = self.registro.unpack_from(lotes, relativo)
            if buscar is not None and id_etiqueta not in buscar:
                continue
            if tipo not in ANCHOS:
                # Sin el tamaño del tipo no se puede distinguir un valor de un puntero.
                raise TiffError(f'El TIFF usa un tipo de etiqueta no admitido ({tipo}).')
            posicion = registros + relativo
            valor = posicion + self.registro.size
            longitud = ANCHOS[tipo] * cantidad
            externos = longitud > self.ancho
            if externos:
                valor, = struct.unpack_from(self.orden + self.formato_offset, lotes, relativo + self.registro.size)
                if valor < self.fin_cabecera or valor + longitud > self.longitud:
                    raise TiffError('Un valor del TIFF apunta fuera de sus datos.')
            etiqueta = Etiqueta(id_etiqueta, tipo, cantidad, posicion, valor, longitud, externos)
            etiquetas.append(etiqueta)
            if id_etiqueta in PUNTEROS and papel != 'gps':
                hijos[posicion] = tuple(self._enteros(etiqueta))
        return Directorio(inicio, fin_registros + self.ancho, papel, siguiente, etiquetas, hijos)

    @staticmethod
    def _enlaces(directorio, etiquetas):
        if directorio.siguiente:
            yield directorio.siguiente, directorio.papel
        for etiqueta in etiquetas:
            for destino in directorio.hijos.get(etiqueta.posicion, ()):
                if destino:
                    yield destino, PUNTEROS[etiqueta.id]

    @cached_property
    def directorios(self):
        directorios, abiertos = {}, set()
        pendientes = [(self.primero, 'imagen', False)]
        while pendientes:
            inicio, papel, cerrar = pendientes.pop()
            if cerrar:
                abiertos.remove(inicio)
                continue
            if inicio in abiertos or (inicio in directorios and directorios[inicio].papel != papel):
                raise TiffError('El TIFF contiene referencias de página o metadatos incoherentes.')
            if inicio in directorios:
                continue
            directorio = directorios[inicio] = self._directorio(inicio, papel)
            abiertos.add(inicio)
            pendientes.append((inicio, papel, True))
            pendientes.extend((destino, tipo, False)
                              for destino, tipo in reversed(list(self._enlaces(directorio, directorio.etiquetas))))
        rangos = [(d.inicio, d.fin) for d in directorios.values()]
        if sum(b - a for a, b in rangos) != sum(b - a for a, b in _unir_rangos(rangos)):
            raise TiffError('Los directorios del TIFF se solapan.')
        return directorios

    def geometria(self, *, exif=False):
        """Lee la densidad horizontal y la orientación del primer directorio."""
        campos = self._directorio(self.primero, 'imagen', buscar={274, 282, 283, 296})
        etiquetas = {e.id: e for e in campos.etiquetas}

        def numero(id_etiqueta, defecto):
            etiqueta = etiquetas.get(id_etiqueta)
            if etiqueta is None:
                return defecto
            if etiqueta.cantidad == 1 and etiqueta.tipo in (5, 10):
                formato = 'II' if etiqueta.tipo == 5 else 'ii'
                numerador, denominador = self.desempaquetar(formato, etiqueta.valor)
                return numerador / denominador
            if etiqueta.cantidad == 1 and etiqueta.tipo in ENTEROS:
                return next(self._enteros(etiqueta))
            raise TiffError('La densidad TIFF no es un número.')

        try:
            orientacion = numero(274, 1)
            if orientacion not in range(1, 9):
                orientacion = 1
        except (TiffError, ZeroDivisionError):
            orientacion = 1

        try:
            unidad = numero(296, None)
            horizontal = numero(282, None if exif else 1)
            if exif:
                if unidad is None or horizontal is None:
                    return 72, orientacion
            elif unidad not in (None, 2, 3) or not horizontal or not numero(283, 1):
                return None, orientacion
            ppp = horizontal * 2.54 if unidad == 3 else horizontal
            return ppp, orientacion
        except (TiffError, ZeroDivisionError):
            return (72 if exif else None), orientacion

    def vista_clasica(self):
        """Presenta la primera imagen BigTIFF a un lector TIFF de 32 bits.

        El directorio y los valores que necesitan otro tipo se añaden al final.
        Las referencias al raster y al resto de valores conservan sus posiciones.
        """
        if self.ancho == 4:
            return []
        directorio = self._directorio(self.primero, 'imagen', buscar=ETIQUETAS_RASTER)
        if any(inicio < self.fin_cabecera for inicio, _ in self._rangos_raster(directorio)):
            raise TiffError('Los datos de imagen TIFF se solapan con la cabecera.')

        anexo = bytearray(b'\0' * (self.longitud % 2))
        registros = []
        for etiqueta in sorted(directorio.etiquetas, key=lambda e: e.id):
            tipo = etiqueta.tipo
            if tipo in TIPOS_TIFF_CLASICO:
                tipo, _, valor = self._valor_clasico(etiqueta)
                if len(valor) > 4:
                    offset = self.longitud + len(anexo)
                    anexo.extend(valor)
                    valor = self.empaquetar('I', offset)
            elif etiqueta.longitud <= 4:
                valor = bytes(self.leer(etiqueta.valor, etiqueta.longitud))
            else:
                # Incluso un valor de hasta 8 bytes dentro del IFD BigTIFF
                # puede referenciarse por offset desde el directorio clásico.
                valor = self.empaquetar('I', etiqueta.valor)
            registros.append(self.empaquetar('HHI', etiqueta.id, tipo, etiqueta.cantidad)
                            + valor.ljust(4, b'\0'))

        offset_directorio = self.longitud + len(anexo)
        anexo.extend(self.empaquetar('H', len(registros)))
        anexo.extend(b''.join(registros))
        anexo.extend(b'\0' * 4)  # La lectura de imagen de la aplicación usa la primera página.
        if self.longitud + len(anexo) > 2**32:
            raise TiffError('El BigTIFF supera el tamaño admitido por el lector de imagen.')
        orden = b'II' if self.orden == '<' else b'MM'
        cabecera = orden + self.empaquetar('HI', 42, offset_directorio)
        return [(0, len(cabecera), cabecera), (self.longitud, self.longitud, bytes(anexo))]

    def bloques_para_mupdf(self):
        """Prepara las franjas o teselas que requieren decodificación por separado."""
        candidatas = self._directorio(self.primero, 'imagen', buscar={284, 317, 324, 339})
        etiquetas = {e.id: e for e in candidatas.etiquetas}

        def entero(id_etiqueta, defecto=0):
            etiqueta = etiquetas.get(id_etiqueta)
            return next(self._enteros(etiqueta), defecto) if etiqueta else defecto

        if entero(339, 1) == 3:
            # MuPDF lee sus bytes como enteros y devolvería una imagen inventada.
            raise TiffError('Este TIFF guarda los colores en coma flotante y no se puede leer en el teléfono. '
                            'Conviértelo antes a 8 o 16 bits.')
        planar = entero(284, 1) == 2
        teselas = 324 in etiquetas
        if not planar and not (teselas and entero(317, 1) != 1):
            return None

        directorio = self._directorio(self.primero, 'imagen', buscar=ETIQUETAS_RASTER)
        etiquetas = {e.id: e for e in directorio.etiquetas}
        ancho, alto = entero(256), entero(257)
        ancho_bloque = entero(322) if teselas else ancho
        alto_bloque = entero(323) if teselas else min(alto, entero(278, alto))
        if min(ancho, alto, ancho_bloque, alto_bloque) <= 0:
            raise TiffError('Las dimensiones de las franjas o teselas TIFF no son válidas.')
        columnas = (ancho + ancho_bloque - 1) // ancho_bloque
        filas = (alto + alto_bloque - 1) // alto_bloque
        planos = entero(277, 1) if planar else 1
        par = (324, 325) if teselas else (273, 279)
        if not planos or par[0] not in etiquetas or etiquetas[par[0]].cantidad != filas * columnas * planos:
            raise TiffError('El número de bloques TIFF no coincide con sus dimensiones.')
        rangos = list(self._rangos_raster(directorio, pares=(par,), incluir_vacios=True))
        if any(fin <= inicio or inicio < self.fin_cabecera for inicio, fin in rangos):
            raise TiffError('Una franja o tesela TIFF no tiene datos de imagen válidos.')

        # Los bloques se presentan como TIFF clásicos de una sola franja. Esto
        # también reinicia el predictor horizontal en cada tesela.
        sustituidos = {256, 257, 273, 274, 278, 279, 322, 323, 324, 325, 513, 514, 519, 520, 521}
        campos = {etiqueta.id: self._valor_clasico(etiqueta)
                  for etiqueta in directorio.etiquetas if etiqueta.id not in sustituidos}
        salida = None
        if planos == 1:
            campos[284] = self._campo_corto(1)
            entradas = [self._cabecera_de_bloque(campos, ancho_bloque)]
        else:
            entradas, salida = self._cabeceras_de_planos(campos, etiquetas, ancho_bloque, planos)

        return {
            'ancho': ancho, 'alto': alto, 'anchoBloque': ancho_bloque, 'altoBloque': alto_bloque,
            'columnas': columnas, 'filas': filas, 'teselas': teselas,
            'entradas': entradas, 'salida': salida, 'rangos': rangos, 'littleEndian': self.orden == '<',
        }

    def _campo_corto(self, *valores):
        return 3, len(valores), self.empaquetar('H' * len(valores), *valores)

    def _cabeceras_de_planos(self, campos, etiquetas, ancho, planos):
        """Lee las muestras de cada canal como gris antes de convertir el color."""
        bits = tuple(self._enteros(etiquetas[258])) if 258 in etiquetas else (1,)
        formatos = tuple(self._enteros(etiquetas[339])) if 339 in etiquetas else (1,)
        if len(bits) == 1:
            bits *= planos
        if len(formatos) == 1:
            formatos *= planos
        if len(bits) != planos or len(formatos) != planos:
            raise TiffError('La profundidad de los canales del TIFF no es válida.')

        grises = {tag: campos[tag] for tag in (259, 266, 292, 293, 317, 347) if tag in campos}
        grises.update({262: self._campo_corto(1), 277: self._campo_corto(1), 284: self._campo_corto(1)})
        cabeceras = {}
        for profundidad, formato in set(zip(bits, formatos)):
            grises[258], grises[339] = self._campo_corto(profundidad), self._campo_corto(formato)
            cabeceras[profundidad, formato] = self._cabecera_de_bloque(grises, ancho)
        entradas = [cabeceras[clave] for clave in zip(bits, formatos)]

        # MuPDF entrega un byte por muestra. Conservamos la interpretación
        # fotométrica, el alfa y el perfil hasta la conversión conjunta.
        campos.update({258: self._campo_corto(*([8] * planos)), 259: self._campo_corto(1),
                       266: self._campo_corto(1), 284: self._campo_corto(1), 317: self._campo_corto(1),
                       339: self._campo_corto(*([1] * planos))})
        fotometrica = tuple(self._enteros(etiquetas[262])) if 262 in etiquetas else ()
        if fotometrica == (6,):
            campos[530] = self._campo_corto(1, 1)
        return entradas, self._cabecera_de_bloque(campos, ancho)

    def _cabecera_de_bloque(self, campos, ancho):
        campos = {**campos, 256: (4, 1, self.empaquetar('I', ancho))}
        for tag in (257, 273, 278, 279):
            campos[tag] = (4, 1, b'\0' * 4)
        orden = b'II' if self.orden == '<' else b'MM'
        prefijo = bytearray(orden + self.empaquetar('HIH', 42, 8, len(campos)))
        anexo, posiciones = bytearray(), {}
        fin_directorio = len(prefijo) + 12 * len(campos) + 4
        for id_etiqueta, (tipo, cantidad, dato) in sorted(campos.items()):
            prefijo.extend(self.empaquetar('HHI', id_etiqueta, tipo, cantidad))
            if len(dato) <= 4:
                posiciones[id_etiqueta] = len(prefijo)
                prefijo.extend(dato.ljust(4, b'\0'))
            else:
                prefijo.extend(self.empaquetar('I', fin_directorio + len(anexo)))
                anexo.extend(dato.ljust(len(dato) + len(dato) % 2, b'\0'))
        prefijo.extend(b'\0' * 4)
        prefijo.extend(anexo)
        return {'datos': bytes(prefijo), 'posAlto': posiciones[257], 'posFilas': posiciones[278],
                'posOffset': posiciones[273], 'posTamano': posiciones[279]}

    def _valor_clasico(self, etiqueta):
        valor = self.leer(etiqueta.valor, etiqueta.longitud)
        conversion = TIPOS_TIFF_CLASICO.get(etiqueta.tipo)
        if not conversion:
            return etiqueta.tipo, etiqueta.cantidad, bytes(valor)
        tipo, formato_origen, formato_destino = conversion
        valores = struct.iter_unpack(self.orden + formato_origen, valor)
        return tipo, etiqueta.cantidad, b''.join(self.empaquetar(formato_destino, n) for n, in valores)

    def _texto(self, etiqueta):
        texto = bytes(self.leer(etiqueta.valor, etiqueta.longitud)).strip(b'\0')
        try:
            return texto.decode('utf-8').strip()
        except UnicodeDecodeError:
            return texto.decode('latin-1').strip()

    def _coordenadas(self, directorio):
        etiquetas = {e.id: e for e in directorio.etiquetas}

        def grados(posicion, referencia):
            etiqueta = etiquetas[posicion]
            if etiqueta.tipo != 5 or etiqueta.cantidad != 3:
                raise ValueError
            n1, d1, n2, d2, n3, d3 = self.desempaquetar('IIIIII', etiqueta.valor)
            valor = n1 / d1 + n2 / d2 / 60 + n3 / d3 / 3600
            return -valor if referencia in ('S', 'W') else valor

        try:
            latitud = grados(2, self._texto(etiquetas[1]))
            longitud = grados(4, self._texto(etiquetas[3]))
            return f'{latitud:.5f}, {longitud:.5f}'
        except (KeyError, ValueError, ZeroDivisionError):
            return 'sí, con coordenadas dentro'

    def _photoshop(self, etiqueta):
        datos = bytes(self.leer(etiqueta.valor, etiqueta.longitud))
        inicio = len(PHOTOSHOP) if datos.startswith(PHOTOSHOP) else 0
        return datos[:inicio], list(recursos_photoshop(datos, inicio))

    def inspeccionar(self):
        campos, otros = {}, 0
        ubicacion, coordenadas = False, None
        for directorio in self.directorios.values():
            if directorio.papel == 'gps':
                ubicacion = True
                coordenadas = coordenadas or self._coordenadas(directorio)
                continue
            for etiqueta in directorio.etiquetas:
                clave = _familia(etiqueta.id, directorio.papel)
                if etiqueta.id == 34377:
                    _, recursos = self._photoshop(etiqueta)
                    for recurso, _ in recursos:
                        familia = RECURSOS_PHOTOSHOP.get(recurso)
                        if familia in TITULOS:
                            campos.setdefault(familia, _bloque(familia, TITULOS[familia]))
                        otros += familia == 'exif:otros'
                elif clave == 'exif:otros':
                    otros += etiqueta.id != IFD_INTEROPERABILIDAD
                elif clave in TITULOS:
                    campos.setdefault(clave, _bloque(clave, TITULOS[clave]))
                elif etiqueta.id in CAMPOS_EXIF and clave not in campos:
                    valor = self._texto(etiqueta)
                    if valor:
                        corto = valor if len(valor) <= 120 else valor[:119] + '…'
                        campos[clave] = {'clave': clave, 'etiqueta': CAMPOS_EXIF[etiqueta.id],
                                        'valor': corto, 'texto': valor, 'editable': True}
                elif clave == 'gps':
                    ubicacion = True
        if ubicacion:
            campos['gps'] = _bloque('gps', 'Ubicación', coordenadas or 'sí, con coordenadas dentro')
        if otros:
            campos['exif:otros'] = _bloque('exif:otros', 'Otros datos de la cámara',
                                          f'{otros} campos técnicos (exposición, resolución…)')
        return list(campos.values()), ubicacion

    def _plan_por_directorio(self, seleccion, nuevos):
        planes, vistos = {}, set()
        for directorio in self.directorios.values():
            plan = planes[directorio.inicio] = []
            for etiqueta in directorio.etiquetas:
                cambio = None
                if directorio.papel != 'gps':
                    clave = _familia(etiqueta.id, directorio.papel)
                    if etiqueta.id in nuevos and directorio.papel in ('imagen', 'foto'):
                        vistos.add(etiqueta.id)
                        cambio = nuevos[etiqueta.id]
                        if cambio is None:
                            continue
                    elif clave and (seleccion is None or clave in seleccion):
                        continue
                    if etiqueta.id == 34377 and (seleccion is None or seleccion.intersection(RECURSOS_PHOTOSHOP.values())):
                        prefijo, recursos = self._photoshop(etiqueta)
                        conservados = [datos for id_recurso, datos in recursos
                                       if id_recurso not in RECURSOS_PHOTOSHOP or
                                       seleccion is not None and RECURSOS_PHOTOSHOP[id_recurso] not in seleccion]
                        if len(conservados) != len(recursos):
                            if not conservados:
                                continue
                            datos = prefijo + b''.join(conservados)
                            cambio = CampoNuevo(etiqueta.id, 7, len(datos), datos)
                plan.append((etiqueta, cambio))

        pagina = self.directorios[self.primero]
        foto = next((h for e in pagina.etiquetas if e.id == IFD_FOTO
                     for h in pagina.hijos[e.posicion] if h), None)
        for id_etiqueta, campo in nuevos.items():
            if campo is not None and id_etiqueta not in vistos:
                destino = foto if foto and id_etiqueta in CAMPOS_IFD_FOTO else self.primero
                planes[destino].append((None, campo))
        return planes

    def _rangos_raster(self, directorio, pares=((273, 279), (324, 325), (513, 514)), incluir_vacios=False):
        etiquetas = {e.id: e for e in directorio.etiquetas}
        for etiqueta_offset, etiqueta_longitud in pares:
            if etiqueta_offset not in etiquetas:
                continue
            if etiqueta_longitud not in etiquetas:
                raise TiffError('Faltan los tamaños de las franjas, teselas o vistas previas del TIFF.')
            offsets, tamanos = etiquetas[etiqueta_offset], etiquetas[etiqueta_longitud]
            if offsets.cantidad != tamanos.cantidad:
                raise TiffError('Los desplazamientos y tamaños de imagen del TIFF no coinciden.')
            for inicio, tamano in zip(self._enteros(offsets), self._enteros(tamanos)):
                if inicio + tamano > self.longitud:
                    raise TiffError('Hay datos de imagen TIFF fuera del archivo.')
                if tamano or incluir_vacios:
                    yield inicio, inicio + tamano

    def editar(self, seleccion, cambios):
        """Devuelve rangos sustituidos por datos o ceros, más anexos con nuevos valores."""
        if seleccion == set() and not cambios:
            return []
        nuevos = {}
        for clave, valor in cambios.items():
            if clave not in CAMPOS_EDITABLES:
                raise CambioTiffError(f'"{clave}" no es un dato que se pueda cambiar.')
            id_etiqueta = CAMPOS_EDITABLES[clave]
            if '\0' in valor or any(0xD800 <= ord(c) <= 0xDFFF for c in valor):
                raise CambioTiffError(f'El valor para "{clave}" contiene caracteres no válidos.')
            datos = valor.encode('utf-8') + b'\0' if valor else None
            nuevos[id_etiqueta] = CampoNuevo(id_etiqueta, 2, len(datos), datos) if datos else None
        planes = self._plan_por_directorio(seleccion, nuevos)

        activos, pendientes = set(), [self.primero]
        while pendientes:
            inicio = pendientes.pop()
            if inicio in activos:
                continue
            activos.add(inicio)
            entradas = (e for e, _ in planes[inicio] if e)
            pendientes.extend(h for h, _ in self._enlaces(self.directorios[inicio], entradas))

        anexos, parches, borrados, conservados = [], [], [], []
        final = self.longitud

        def reservar(tamano):
            nonlocal final
            alineacion = self.ancho if self.ancho == 8 else 2
            offset = final + (-final % alineacion)
            final = offset + tamano
            if final >= 1 << (self.ancho * 8):
                raise TiffError('La edición supera el tamaño admitido por el TIFF.')
            return offset

        destinos = {}
        for inicio, directorio in self.directorios.items():
            if inicio in activos:
                tamano = self.tamano_contador + len(planes[inicio]) * self.tamano_registro + self.ancho
                destinos[inicio] = inicio if tamano <= directorio.fin - inicio else reservar(tamano)

        for inicio, directorio in self.directorios.items():
            if inicio not in activos:
                borrados.append((inicio, directorio.fin))
                borrados.extend((e.valor, e.valor + e.longitud) for e in directorio.etiquetas if e.externos)
                continue

            registros, retenidos = [], set()
            for etiqueta, cambio in planes[inicio]:
                vinculos = directorio.hijos.get(etiqueta.posicion, ()) if etiqueta else ()
                if vinculos and any(h and destinos[h] != h for h in vinculos):
                    datos = self.empaquetar(ENTEROS[etiqueta.tipo] * len(vinculos),
                                           *(destinos.get(h, 0) for h in vinculos))
                    cambio = CampoNuevo(etiqueta.id, etiqueta.tipo, etiqueta.cantidad, datos)
                if cambio is None:
                    retenidos.add(etiqueta.posicion)
                    registros.append((etiqueta.id, self.leer(etiqueta.posicion, self.tamano_registro)))
                    continue
                valor = cambio.datos
                if len(valor) > self.ancho:
                    offset = reservar(len(valor))
                    anexos.append((offset, valor))
                    valor = self.empaquetar(self.formato_offset, offset)
                registro = self.registro.pack(cambio.id, cambio.tipo, cambio.cantidad)
                registros.append((cambio.id, registro + valor.ljust(self.ancho, b'\0')))

            for etiqueta in directorio.etiquetas:
                if etiqueta.externos:
                    rangos = conservados if etiqueta.posicion in retenidos else borrados
                    rangos.append((etiqueta.valor, etiqueta.valor + etiqueta.longitud))
            siguiente = destinos.get(directorio.siguiente, 0)
            if (len(retenidos) == len(directorio.etiquetas) == len(registros)
                    and siguiente == directorio.siguiente):
                conservados.append((inicio, directorio.fin))
                continue
            if any(e is None for e, _ in planes[inicio]):
                registros.sort(key=lambda registro: registro[0])
            datos = (self.empaquetar(self.contador, len(registros)) + b''.join(r for _, r in registros)
                     + self.empaquetar(self.formato_offset, siguiente))
            destino = destinos[inicio]
            if destino != inicio:
                anexos.append((destino, datos))
                borrados.append((inicio, directorio.fin))
            else:
                parches.append((inicio, directorio.fin, datos.ljust(directorio.fin - inicio, b'\0')))

        if destinos[self.primero] != self.primero:
            parches.append((self.offset_primero, self.fin_cabecera,
                            self.empaquetar(self.formato_offset, destinos[self.primero])))
        borrados = _unir_rangos(borrados)
        alterados = [(a, b) for a, b, _ in parches] + borrados
        if not alterados and not anexos:
            return []
        for directorio in self.directorios.values():
            if directorio.papel == 'imagen':
                conservados.extend(self._rangos_raster(directorio))
        if sum(b - a for a, b in alterados) != sum(b - a for a, b in _unir_rangos(alterados)):
            raise TiffError('Algunos datos TIFF comparten espacio y no se pueden editar por separado.')
        intactos = iter(_unir_rangos(conservados))
        conservado = next(intactos, None)
        for inicio, fin in sorted(alterados):
            while conservado and conservado[1] <= inicio:
                conservado = next(intactos, None)
            if conservado and conservado[0] < fin:
                raise TiffError('Los metadatos TIFF comparten espacio con datos que se deben conservar.')
        parches.extend((inicio, fin, None) for inicio, fin in borrados)
        final = self.longitud
        for offset, datos in sorted(anexos):
            parches.append((self.longitud, self.longitud, b'\0' * (offset - final) + datos))
            final = offset + len(datos)
        return sorted(parches, key=lambda parche: parche[0])


def geometria_jpeg(longitud, leer):
    """La densidad de JFIF tiene prioridad. La orientación se lee de EXIF."""
    if leer(0, min(2, longitud)) != b'\xff\xd8':
        return None, 1
    jfif = None
    exif = None
    posicion = 2
    while posicion + 1 < longitud:
        prefijo, marcador = leer(posicion, 2)
        if prefijo != 0xFF or marcador in (0xDA, 0xD9):
            break
        if marcador == 0xFF:
            posicion += 1
            continue
        posicion += 2
        if marcador == 1 or 0xD0 <= marcador <= 0xD8:
            continue
        if posicion + 2 > longitud:
            break
        tamano, = struct.unpack('>H', leer(posicion, 2))
        if tamano < 2 or posicion + tamano > longitud:
            break
        inicio, cantidad = posicion + 2, tamano - 2
        if marcador == 0xE0 and cantidad >= 12:
            cabecera = leer(inicio, 12)
            if cabecera[:4] == b'JFIF' and cabecera[7] in (1, 2):
                horizontal, = struct.unpack_from('>H', cabecera, 8)
                jfif = horizontal * 2.54 if cabecera[7] == 2 else horizontal
        elif marcador == 0xE1 and cantidad >= 6 and leer(inicio, 6) == b'Exif\0\0':
            if exif is None:
                exif = bytearray()
            exif.extend(leer(inicio + 6, cantidad - 6))
        posicion += tamano

    if exif is None:
        return jfif, 1
    try:
        ppp, orientacion = Tiff(len(exif), lambda inicio, n: exif[inicio:inicio + n]).geometria(exif=True)
    except TiffError:
        ppp, orientacion = 72, 1
    return (jfif if jfif is not None else ppp), orientacion
