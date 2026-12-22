"""Leer un correo `.eml` o `.msg`: lo que comparten "Documento a Markdown" y "Correo a PDF".

markitdown no entiende el `.eml`: lo trata como texto plano y devuelve el
mensaje en crudo, con el asunto en `=?utf-8?q?…?=`, las fronteras MIME, el
quoted-printable y los adjuntos en base64. Lo lee el paquete `email` de la
biblioteca estándar, que con `policy.default` ya deshace todas esas
codificaciones y los juegos de caracteres.

El cuerpo se prefiere en HTML, que es el que trae las negritas, las listas y las
tablas, y se pasa a Markdown con el mismo conversor que los demás documentos. Si
sólo hay texto plano, va tal cual.

El `.msg` de Outlook es otra cosa: un archivo OLE, como los `.doc` de antes,
con cada dato en su propio flujo (`__substg1.0_<propiedad><tipo>`). markitdown
lo sabe leer, pero sólo saca remitente, destinatario, asunto y cuerpo en texto:
sin fecha, sin copia, sin el HTML y sin los adjuntos. Se lee aquí con `olefile`
—lo que instala el extra `outlook` de markitdown— para que un `.msg` salga igual
que un `.eml`.

Los adjuntos se nombran en el documento **y** se entregan como archivos
sueltos: un correo suele ser sobre todo lo que trae adjunto, y así se pueden
pasar a otra herramienta sin salir de la aplicación. Las imágenes incrustadas en
el HTML (`cid:`) salen también como adjuntos: el PDF no las pinta.
"""
import codecs
import datetime
import email
import mimetypes
import os
import re
import struct
from base64 import b64encode
from dataclasses import dataclass, field
from email import policy
from email.utils import format_datetime, parsedate_to_datetime
from html import escape
from urllib.parse import quote

from api.epub_markdown import decodificar_html, html_a_markdown
from errors import ApiError
from storage import storage, nombre_seguro


@dataclass
class Adjunto:
    nombre: str
    tipo: str
    datos: bytes


@dataclass
class Correo:
    asunto: str = ''
    de: str = ''
    para: str = ''
    cc: str = ''
    fecha: str = ''
    cuerpo: str = ''
    # El cuerpo sin convertir de un `.msg`, para rehacer un mensaje incrustado.
    html: str = ''
    texto: str = ''
    cuando: datetime.datetime | None = None
    adjuntos: list[Adjunto] = field(default_factory=list)


EXTENSIONES = {'.eml', '.msg'}

# Las que un correo trae a menudo y el registro de Windows puede no conocer.
EXTENSIONES_DE_TIPO = {
    'text/calendar': '.ics', 'text/vcard': '.vcf', 'text/x-vcard': '.vcf', 'message/rfc822': '.eml',
    'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'application/zip': '.zip',
}


def leer(ruta: str, nombre: str) -> Correo:
    try:
        if os.path.splitext(nombre)[1].lower() == '.msg':
            correo = _leer_msg(ruta)
        else:
            correo = _leer_eml(ruta)
    except ApiError:
        raise
    except Exception as err:
        raise ApiError(f'No se ha podido leer el correo "{nombre}": {err}', 422) from err

    # Cualquier texto se deja leer como un correo sin cabeceras: si no trae
    # ninguna de las de siempre, no lo es.
    if not (correo.de or correo.para or correo.asunto or correo.fecha):
        raise ApiError(f'"{nombre}" no parece un correo: no tiene remitente, destinatario, '
                       'asunto ni fecha.', 422)
    return correo


def _leer_eml(ruta: str) -> Correo:
    with open(ruta, 'rb') as fh:
        crudo = fh.read()
    # Con la marca de orden de bytes delante, la primera cabecera no se reconoce.
    # Lo que se vuelve a escribir —un correo adjunto— conserva los finales de línea del original.
    linea = '\r\n' if b'\r\n' in crudo else '\n'
    mensaje = email.message_from_bytes(crudo.removeprefix(b'\xef\xbb\xbf'), policy=policy.default.clone(linesep=linea))
    correo = Correo(
        asunto=_cabecera(mensaje, 'Subject'),
        de=_direcciones(mensaje, 'From'),
        para=_direcciones(mensaje, 'To'),
        cc=_direcciones(mensaje, 'Cc'),
        fecha=_fecha(_cabecera(mensaje, 'Date')))
    cuerpo, sobrantes = _partes_del_cuerpo(mensaje)
    if any(parte.get_content_subtype() == 'html' for parte in cuerpo):
        correo.cuerpo = '\n\n'.join(filter(None, (
            html_a_markdown(_texto(parte) if parte.get_content_subtype() == 'html' else _texto_como_html(parte)).strip()
            for parte in cuerpo)))
    else:
        correo.cuerpo = '\n'.join(map(_texto_plano, cuerpo)).strip()
    _recoger_adjuntos(mensaje, [*cuerpo, *sobrantes], correo.adjuntos)
    return correo


def _es_texto(parte) -> bool:
    return (parte.get_content_type() in ('text/plain', 'text/html') and not parte.get_filename()
            and parte.get_content_disposition() != 'attachment')


def _partes_del_cuerpo(parte) -> tuple[list, list]:
    """Los textos que se leen seguidos, y las otras versiones que no hacen falta.

    Un mensaje puede tener varios: tras una foto intercalada, o el pie que añade
    una lista de correo.
    """
    if not parte.is_multipart():
        return ([parte], []) if _es_texto(parte) else ([], [])
    if parte.get_content_type() == 'message/rfc822':
        return [], []
    leidas = [_partes_del_cuerpo(hija) for hija in parte.iter_parts()]
    if parte.get_content_type() == 'multipart/alternative':
        con_texto = [i for i, (cuerpo, _) in enumerate(leidas) if cuerpo]
        con_html = [i for i in con_texto if any(p.get_content_subtype() == 'html' for p in leidas[i][0])]
        elegida = (con_html or con_texto or [None])[-1]
        cuerpo = leidas[elegida][0] if elegida is not None else []
        return cuerpo, [p for i, (textos, otras) in enumerate(leidas) for p in otras + ([] if i == elegida else textos)]
    return [p for cuerpo, _ in leidas for p in cuerpo], [p for _, otras in leidas for p in otras]


# Propiedades MAPI de un `.msg`, por su número. El tipo va aparte: `001F` es
# texto en UTF-16, `001E` texto en la página de códigos del mensaje y `0102`
# binario.
ASUNTO, REMITENTE_NOMBRE, REMITENTE_CORREO, PARA, CC = 0x0037, 0x0C1A, 0x0C1F, 0x0E04, 0x0E03
REMITENTE_SMTP = 0x5D01
CUERPO_TEXTO, CUERPO_HTML = 0x1000, 0x1013
FECHA_ENVIO, FECHA_ENTREGA = 0x0039, 0x0E06
PAGINA_DE_CODIGOS, PAGINA_DE_INTERNET = 0x3FFD, 0x3FDE
DESTINATARIO_TIPO, DESTINATARIO_SMTP, DESTINATARIO_CORREO = 0x0C15, 0x39FE, 0x3003
MENSAJE_INCRUSTADO = '__substg1.0_3701000D'
ADJUNTO_NOMBRE_LARGO, ADJUNTO_NOMBRE, ADJUNTO_TITULO = 0x3707, 0x3704, 0x3001
ADJUNTO_DATOS, ADJUNTO_TIPO = 0x3701, 0x370E

TIPO_TEXTO_UNICODE, TIPO_TEXTO_ANSI, TIPO_BINARIO = 0x001F, 0x001E, 0x0102
TIPO_ENTERO, TIPO_FECHA = 0x0003, 0x0040

# Los datos de tamaño fijo —números y fechas— no tienen flujo propio: van en
# `__properties_version1.0`, en entradas de 16 bytes tras una cabecera que en
# el mensaje principal mide 32 y en un adjunto 8.
PROPIEDADES = '__properties_version1.0'


def _leer_msg(ruta: str) -> Correo:
    import olefile

    if not olefile.isOleFile(ruta):
        raise ValueError('no es un archivo de Outlook')
    with olefile.OleFileIO(ruta) as msg:
        return _correo_de_msg(msg)


class _Incrustado:
    """Un mensaje de Outlook dentro de otro, visto como si fuera un `.msg` suelto."""

    def __init__(self, msg, carpeta: str):
        self.msg, self.carpeta = msg, carpeta

    def exists(self, ruta):
        return self.msg.exists(f'{self.carpeta}/{ruta}')

    def openstream(self, ruta):
        return self.msg.openstream(f'{self.carpeta}/{ruta}')

    def listdir(self):
        partes = self.carpeta.split('/')
        return [entrada[len(partes):] for entrada in self.msg.listdir()
                if entrada[:len(partes)] == partes and len(entrada) > len(partes)]


def _correo_de_msg(msg, cabecera: int = 32) -> Correo:
    """El correo a partir de un `.msg` ya abierto: cualquier cosa con la
    interfaz de `OleFileIO` que se usa aquí, para poder probarlo sin uno."""
    fijas = _propiedades_fijas(msg, '', cabecera)
    de_mensaje, de_internet = (fijas.get((pagina, TIPO_ENTERO)) for pagina in (PAGINA_DE_CODIGOS, PAGINA_DE_INTERNET))
    codificacion = _codec(de_mensaje or de_internet)

    def texto(propiedad: int, carpeta: str = '') -> str:
        return _texto_msg(msg, carpeta, propiedad, codificacion)

    nombre, direccion = texto(REMITENTE_NOMBRE), texto(REMITENTE_SMTP) or texto(REMITENTE_CORREO)
    # Dentro de una organización, Exchange guarda como dirección una ruta X.500
    # (`/O=EXCHANGELABS/OU=…`), que no le dice nada a nadie.
    if direccion.startswith('/'):
        direccion = ''
    de = f'{nombre} <{direccion}>' if nombre and direccion and nombre != direccion else nombre or direccion

    fecha = fijas.get((FECHA_ENVIO, TIPO_FECHA)) or fijas.get((FECHA_ENTREGA, TIPO_FECHA))
    cuando = _momento(fecha)
    para, cc = ' '.join(texto(PARA).split()), ' '.join(texto(CC).split())
    if not (para and cc):
        lista = _destinatarios(msg, texto)
        para, cc = para or lista[1], cc or lista[2]
    correo = Correo(asunto=' '.join(texto(ASUNTO).split()), de=de, para=para, cc=cc, cuando=cuando,
                    fecha=cuando.strftime('%d/%m/%Y %H:%M (%z)') if cuando else '')

    html = _flujo(msg, '', CUERPO_HTML, TIPO_BINARIO)
    # El HTML suele ser bytes en la codificación que diga su `<meta charset>`;
    # hay programas que lo guardan como un texto más.
    correo.html = decodificar_html(html, _codec(de_internet or de_mensaje)) if html else texto(CUERPO_HTML)
    correo.texto = texto(CUERPO_TEXTO)
    correo.cuerpo = (html_a_markdown(correo.html) if correo.html else correo.texto).strip()

    for carpeta in sorted({'/'.join(entrada[:1]) for entrada in msg.listdir()
                           if entrada[0].startswith('__attach_version1.0_#')}):
        datos = _flujo(msg, carpeta, ADJUNTO_DATOS, TIPO_BINARIO)
        if datos is None:
            # Un correo de Outlook dentro del `.msg` va como carpeta. Sale como
            # `.eml`, igual que un correo reenviado dentro de otro `.eml`.
            incrustado = _Incrustado(msg, f'{carpeta}/{MENSAJE_INCRUSTADO}')
            if incrustado.listdir():
                dentro = _correo_de_msg(incrustado, 24)
                _anadir(correo.adjuntos, f'{dentro.asunto or "correo"}.eml', 'message/rfc822', _a_eml(dentro))
            continue
        nombre = (texto(ADJUNTO_NOMBRE_LARGO, carpeta) or texto(ADJUNTO_NOMBRE, carpeta)
                  or texto(ADJUNTO_TITULO, carpeta))
        tipo = texto(ADJUNTO_TIPO, carpeta) or (mimetypes.guess_type(nombre)[0] if nombre else None)
        _anadir(correo.adjuntos, nombre, tipo or 'application/octet-stream', datos)
    return correo


def _flujo(msg, carpeta: str, propiedad: int, tipo: int) -> bytes | None:
    ruta = f'{carpeta}/' if carpeta else ''
    ruta += f'__substg1.0_{propiedad:04X}{tipo:04X}'
    if not msg.exists(ruta):
        return None
    return msg.openstream(ruta).read()


def _texto_msg(msg, carpeta: str, propiedad: int, codificacion: str) -> str:
    crudo = _flujo(msg, carpeta, propiedad, TIPO_TEXTO_UNICODE)
    if crudo is not None:
        return crudo.decode('utf-16-le', errors='replace').rstrip('\x00')
    crudo = _flujo(msg, carpeta, propiedad, TIPO_TEXTO_ANSI)
    if crudo is not None:
        return _decodificar(crudo, codificacion).rstrip('\x00')
    return ''


def _propiedades_fijas(msg, carpeta: str, cabecera: int) -> dict:
    """Las propiedades de tamaño fijo, por (número, tipo) → valor en bruto."""
    ruta = f'{carpeta}/{PROPIEDADES}' if carpeta else PROPIEDADES
    if not msg.exists(ruta):
        return {}
    crudo = msg.openstream(ruta).read()
    fijas = {}
    for inicio in range(cabecera, len(crudo) - 15, 16):
        etiqueta, _banderas, valor = struct.unpack_from('<II8s', crudo, inicio)
        fijas[(etiqueta >> 16, etiqueta & 0xFFFF)] = valor
    return fijas


def _destinatarios(msg, texto) -> dict[int, str]:
    """Los de «Para» (1) y «CC» (2), de su lista: no todos los programas rellenan el resumen."""
    lista = {1: [], 2: []}
    for carpeta in sorted({entrada[0] for entrada in msg.listdir() if entrada[0].startswith('__recip_version1.0_#')}):
        tipo = _propiedades_fijas(msg, carpeta, 8).get((DESTINATARIO_TIPO, TIPO_ENTERO))
        nombre = texto(ADJUNTO_TITULO, carpeta)  # PR_DISPLAY_NAME, la misma propiedad
        direccion = texto(DESTINATARIO_SMTP, carpeta) or texto(DESTINATARIO_CORREO, carpeta)
        direccion = '' if direccion.startswith('/') else direccion
        quien = f'{nombre} <{direccion}>' if nombre and direccion and nombre != direccion else nombre or direccion
        tipo = struct.unpack('<I', tipo[:4])[0] & 0xF if tipo else 1
        if quien and tipo in lista:
            lista[tipo].append(quien)
    return {tipo: ', '.join(quienes) for tipo, quienes in lista.items()}


def _a_eml(correo: Correo) -> bytes:
    """Un `.eml` a partir de lo leído. `core/local/correo.ts` escribe lo mismo, byte a byte."""
    def codificada(texto: str) -> str:
        return texto if texto.isascii() else f'=?utf-8?B?{b64encode(texto.encode()).decode()}?='

    def direcciones(texto: str) -> str:
        partes = (re.fullmatch(r'(.*) <([^<>]+)>', parte) or parte for parte in texto.split(', '))
        return ', '.join(codificada(p) if isinstance(p, str) else f'{codificada(p[1])} <{p[2]}>' for p in partes)

    def en_lineas(datos: bytes) -> str:
        base64 = b64encode(datos).decode()
        return '\r\n'.join(base64[i:i + 76] for i in range(0, len(base64), 76))

    frontera = '=_mensaje_incrustado'
    while any(frontera.encode() in adjunto.datos for adjunto in correo.adjuntos):
        frontera += '_'
    cabeceras = [('From', direcciones(correo.de)), ('To', direcciones(correo.para)), ('Cc', direcciones(correo.cc)),
                 ('Subject', codificada(correo.asunto)),
                 ('Date', format_datetime(correo.cuando) if correo.cuando else '')]
    lineas = [f'{nombre}: {valor}' for nombre, valor in cabeceras if valor]
    lineas += ['MIME-Version: 1.0', f'Content-Type: multipart/mixed; boundary="{frontera}"', '', f'--{frontera}',
               f'Content-Type: text/{"html" if correo.html else "plain"}; charset=utf-8',
               'Content-Transfer-Encoding: base64', '', en_lineas((correo.html or correo.texto).encode())]
    for adjunto in correo.adjuntos:
        lineas += [f'--{frontera}', f'Content-Type: {adjunto.tipo}',
                   f"Content-Disposition: attachment; filename*=utf-8''{quote(adjunto.nombre, safe='')}",
                   'Content-Transfer-Encoding: base64', '', en_lineas(adjunto.datos)]
    return '\r\n'.join([*lineas, f'--{frontera}--', '']).encode()


def _momento(valor: bytes | None) -> datetime.datetime | None:
    """Mantiene UTC en todos los clientes: un FILETIME no indica la zona del remitente."""
    decimas = struct.unpack('<Q', valor)[0] if valor else 0
    if not decimas:
        return None
    return (datetime.datetime(1601, 1, 1, tzinfo=datetime.timezone.utc)
            + datetime.timedelta(microseconds=decimas // 10))


_PAGINAS = {65001: 'utf-8', 20127: 'cp1252', 20866: 'koi8-r', 21866: 'koi8-u', 20932: 'euc-jp', 51932: 'euc-jp', 51949: 'euc-kr',
            936: 'gbk', 54936: 'gb18030'}


def _codec(valor: bytes | None) -> str:
    """La codificación de los textos «ANSI» del mensaje; si no la dice, la de Windows."""
    if valor:
        pagina = struct.unpack('<I', valor[:4])[0]
        for nombre in (_PAGINAS.get(pagina, ''), f'cp{pagina}', f'iso-8859-{pagina - 28590}'):
            try:
                return codecs.lookup(nombre).name
            except LookupError:
                pass
    return 'cp1252'


def _decodificar(crudo: bytes, codificacion: str) -> str:
    for candidata in ('utf-8', codificacion):
        try:
            return crudo.decode(candidata)
        except UnicodeDecodeError:
            continue
    return crudo.decode(codificacion, errors='replace')


def a_markdown(correo: Correo) -> str:
    """El correo como documento: asunto de título, cabeceras, cuerpo y adjuntos."""
    partes = [f'# {_escapar(correo.asunto) or "(Sin asunto)"}', '']
    for etiqueta, valor in (('De', correo.de), ('Para', correo.para),
                            ('CC', correo.cc), ('Fecha', correo.fecha)):
        if valor:
            partes.append(f'- **{etiqueta}:** {_escapar(valor)}')
    partes += ['', '---', '', correo.cuerpo or '*(El correo no tiene texto.)*']
    if correo.adjuntos:
        partes += ['', '## Adjuntos', '']
        partes += [f'- {_escapar(adjunto.nombre)} ({_tamano(len(adjunto.datos))})'
                   for adjunto in correo.adjuntos]
    return '\n'.join(partes)


def guardar_adjuntos(session_id: str, correo: Correo, reservar=None) -> list:
    """Los adjuntos, como resultados de la sesión. La cuota la mira `commit_output`."""
    guardados = []
    for adjunto in correo.adjuntos:
        destino, salida = (reservar(adjunto.nombre) if reservar else storage.reserve_output(session_id, adjunto.nombre))
        with open(destino, 'wb') as fh:
            fh.write(adjunto.datos)
        guardados.append(storage.commit_output(session_id, salida))
    return guardados


def _recoger_adjuntos(parte, leidas: list, adjuntos: list[Adjunto]) -> None:
    """Todo lo que no es el cuerpo ni otra versión suya, recorriendo las partes anidadas.

    No vale `iter_attachments()` a secas: sólo mira el primer nivel, y las
    imágenes de un `multipart/related` se quedarían sin salir.
    """
    if any(parte is leida for leida in leidas):
        return
    tipo = parte.get_content_type()

    if tipo == 'message/rfc822':
        # Un correo reenviado como adjunto: sale entero como `.eml`, sin
        # abrirlo, que sus adjuntos son suyos.
        anidado = parte.get_content()
        nombre = parte.get_filename() or f'{_cabecera(anidado, "Subject") or "correo"}.eml'
        _anadir(adjuntos, nombre, tipo, anidado.as_bytes())
        return

    if tipo == 'message/delivery-status':
        # `email` lo parte en bloques de cabeceras; se entrega el aviso entero.
        bloques = [bloque.as_bytes().strip() for bloque in parte.get_payload()]
        _anadir(adjuntos, parte.get_filename() or f'adjunto-{len(adjuntos) + 1}.txt', tipo, b'\n\n'.join(bloques))
        return

    if parte.is_multipart():
        for subparte in parte.iter_parts():
            _recoger_adjuntos(subparte, leidas, adjuntos)
        return

    _anadir(adjuntos, parte.get_filename(), tipo, parte.get_payload(decode=True) or b'')


def _anadir(adjuntos: list[Adjunto], nombre: str | None, tipo: str, datos: bytes) -> None:
    nombre = nombre_seguro(nombre.replace('\\', '/').rsplit('/', 1)[-1]) if nombre else ''
    if not nombre or nombre == 'archivo':
        # Windows saca las extensiones de su registro, y ahí no siempre están.
        extension = mimetypes.guess_extension(tipo) or EXTENSIONES_DE_TIPO.get(tipo.split(';')[0].strip().lower(), '.bin')
        nombre = f'adjunto-{len(adjuntos) + 1}{extension}'

    # Dos adjuntos con el mismo nombre saldrían iguales en la lista de
    # resultados, y al bajarlos en ZIP uno pisaría al otro.
    usados = {adjunto.nombre.lower() for adjunto in adjuntos}
    raiz, extension = os.path.splitext(nombre)
    numero = 2
    while nombre.lower() in usados:
        nombre = f'{raiz}-{numero}{extension}'
        numero += 1
    adjuntos.append(Adjunto(nombre, tipo, datos))


def _cabecera(mensaje, clave: str) -> str:
    try:
        valor = mensaje.get(clave)
    except Exception:
        # Una cabecera mal formada no debe tumbar el correo entero.
        return ''
    if not valor:
        return ''
    texto = str(valor)
    if '�' in texto:
        texto = _cabecera_sin_codificar(mensaje, clave) or texto
    return ' '.join(texto.split())


def _direcciones(mensaje, clave: str) -> str:
    texto = _cabecera(mensaje, clave)
    try:
        leida = ', '.join(map(str, mensaje.get(clave).groups))
        if re.search('[\ud800-\udfff\ufffd]', leida):  # tildes a pelo: se parte ya descifrada
            leida = ', '.join(map(str, policy.default.header_factory(clave, texto).groups))
    except Exception:
        return texto
    # Si `email` no ha sabido partirla, vale más la cabecera tal como venía.
    return ' '.join(leida.split()) or texto


def _texto_como_html(parte) -> str:
    return f'<div>{escape(_texto_plano(parte).strip(), quote=False)}</div>'.replace('\n', '<br>')


def _cabecera_sin_codificar(mensaje, clave: str) -> str:
    """Una cabecera con tildes metidas a pelo, sin la codificación `=?…?=`.

    Lo prohíbe el estándar pero lo hacen programas viejos, y `email` deja
    entonces un `�` por cada letra. El valor crudo aún guarda los bytes: se leen
    como UTF-8 y, si no lo son, como la página de códigos de Windows, igual que
    `markdown_html.leer`.
    """
    for nombre, crudo in mensaje.raw_items():
        if nombre.lower() == clave.lower():
            octetos = crudo.encode('utf-8', 'surrogateescape')
            for codificacion in ('utf-8', 'cp1252'):
                try:
                    return octetos.decode(codificacion)
                except UnicodeDecodeError:
                    continue
    return ''


def _fecha(valor: str) -> str:
    """La fecha como la escribiríamos aquí; si no se entiende, tal cual venía."""
    if not valor:
        return ''
    try:
        fecha = parsedate_to_datetime(valor)
        return fecha.strftime('%d/%m/%Y %H:%M (%z)' if fecha.tzinfo else '%d/%m/%Y %H:%M')
    except (TypeError, ValueError):
        return valor


def _texto(parte) -> str:
    declarado = parte.get_content_charset()
    if declarado and declarado != 'us-ascii':
        try:
            return parte.get_content().removeprefix('\ufeff')
        except (LookupError, UnicodeError):
            pass
    # Sin juego de caracteres, o con uno que no existe: el HTML puede decirlo en
    # su `<meta>`, y el texto casi siempre es UTF-8 o Windows-1252.
    return decodificar_html(parte.get_payload(decode=True) or b'')


def _texto_plano(parte) -> str:
    texto = _texto(parte).replace('\r\n', '\n')
    if (parte.get_param('format') or '').lower() != 'flowed':
        return texto
    # RFC 3676: el renglón que acaba en espacio sigue en el siguiente, si los dos
    # tienen la misma profundidad de cita.
    juntar = (parte.get_param('delsp') or '').lower() == 'yes'
    renglones, abierto = [], None
    for renglon in texto.split('\n'):
        cita = re.match('>*', renglon)[0]
        contenido = renglon[len(cita):].removeprefix(' ')
        sigue = contenido.endswith(' ') and contenido != '-- '
        if abierto == cita and contenido != '-- ':
            renglones[-1] += contenido
        else:
            renglones.append(f'{cita} {contenido}' if cita else contenido)
        abierto = cita if sigue else None
        if sigue and juntar:
            renglones[-1] = renglones[-1][:-1]
    return '\n'.join(renglones)


def _escapar(texto: str) -> str:
    """Lo justo para que un nombre o un asunto no se lean como Markdown o HTML.

    `Ana <ana@x.es>` se leería como una etiqueta HTML y desaparecería del PDF.
    """
    for caracter in ('\\', '<', '>', '*', '_', '[', ']', '`'):
        texto = texto.replace(caracter, '\\' + caracter)
    return texto


def _tamano(octetos: int) -> str:
    if octetos < 1024:
        return f'{octetos} B'
    if octetos < 1024 * 1024:
        return f'{octetos / 1024:.0f} KB'
    return f'{octetos / 1024 / 1024:.1f} MB'.replace('.', ',')
