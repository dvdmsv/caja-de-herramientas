"""Correos `.eml` y `.msg`: que salga el correo que se ve en el buzón, no el MIME en crudo.

Lo que se comprueba es lo que markitdown hacía mal —asunto codificado, cuerpo en
quoted-printable, adjuntos en base64— y lo que un correo real trae a menudo:
HTML con su versión en texto, juegos de caracteres antiguos, adjuntos sin nombre
o con el mismo nombre, y correos reenviados como adjunto.

«Correo a PDF» y «Documento a Markdown» comparten la lectura de cabeceras,
cuerpo y adjuntos.
"""
import hashlib
import io
import json
import os
import struct
from email.message import EmailMessage
from pathlib import Path
from zipfile import ZipFile

import fitz
import pytest

from tests.conftest import SESION


@pytest.fixture
def cliente(entorno):
    entorno()
    import app as modulo
    return modulo.create_app('pesados').test_client()


def correo_completo() -> EmailMessage:
    mensaje = EmailMessage()
    mensaje['From'] = 'Ana Pérez <ana@ejemplo.es>'
    mensaje['To'] = 'luis@ejemplo.es'
    mensaje['Cc'] = 'equipo@ejemplo.es'
    mensaje['Subject'] = 'Presupuesto del año 2026'
    mensaje['Date'] = 'Wed, 23 Sep 2026 10:00:00 +0200'
    mensaje.set_content('Hola,\nadjunto el presupuesto.\n')
    mensaje.add_alternative(
        '<p>Hola,</p><p>adjunto el <b>presupuesto</b>.</p>'
        '<table><tr><th>Concepto</th><th>Importe</th></tr>'
        '<tr><td>Total</td><td>100 €</td></tr></table>', subtype='html')
    mensaje.add_attachment(b'%PDF-1.4 falso', maintype='application', subtype='pdf',
                           filename='presupuesto.pdf')
    return mensaje


def guardar(tmp_path, mensaje, nombre='correo.eml') -> str:
    ruta = tmp_path / nombre
    ruta.write_bytes(bytes(mensaje))
    return str(ruta)


def test_decodifica_cabeceras_y_prefiere_el_html(entorno, tmp_path):
    entorno()
    from api import correo

    leido = correo.leer(guardar(tmp_path, correo_completo()), 'correo.eml')

    assert leido.asunto == 'Presupuesto del año 2026'
    assert leido.de == 'Ana Pérez <ana@ejemplo.es>'
    assert leido.fecha == '23/09/2026 10:00 (+0200)'
    # El HTML gana al texto: la negrita y la tabla sólo están ahí.
    assert '**presupuesto**' in leido.cuerpo
    assert '| Total | 100 € |' in leido.cuerpo
    assert [a.nombre for a in leido.adjuntos] == ['presupuesto.pdf']
    assert leido.adjuntos[0].datos == b'%PDF-1.4 falso'


def test_el_markdown_lleva_cabeceras_cuerpo_y_adjuntos(entorno, tmp_path):
    entorno()
    from api import correo

    texto = correo.a_markdown(correo.leer(guardar(tmp_path, correo_completo()), 'c.eml'))

    assert texto.startswith('# Presupuesto del año 2026')
    # Los ángulos van escapados: sin eso, el PDF los tomaría por una etiqueta HTML.
    assert r'- **De:** Ana Pérez \<ana@ejemplo.es\>' in texto
    assert '- **CC:** equipo@ejemplo.es' in texto
    assert '## Adjuntos' in texto
    assert '- presupuesto.pdf (14 B)' in texto
    assert '=?utf-8?' not in texto and 'Content-Type' not in texto


def test_texto_plano_en_latin1(entorno, tmp_path):
    entorno()
    from api import correo

    crudo = ('From: pepe@ejemplo.es\r\nSubject: Reunión\r\n'
             'Content-Type: text/plain; charset="iso-8859-1"\r\n'
             'Content-Transfer-Encoding: 8bit\r\n\r\n'
             'Mañana a las diez.\r\n').encode('iso-8859-1')
    ruta = tmp_path / 'latin1.eml'
    ruta.write_bytes(crudo)

    leido = correo.leer(str(ruta), 'latin1.eml')

    assert leido.asunto == 'Reunión'
    assert leido.cuerpo == 'Mañana a las diez.'
    assert leido.adjuntos == []


def test_adjuntos_sin_nombre_repetidos_y_reenviados(entorno, tmp_path):
    entorno()
    from api import correo

    reenviado = EmailMessage()
    reenviado['From'] = 'otro@ejemplo.es'
    reenviado['Subject'] = 'Original'
    reenviado.set_content('El primero.')

    mensaje = EmailMessage()
    mensaje['From'] = 'ana@ejemplo.es'
    mensaje['Subject'] = 'Varios'
    mensaje.set_content('Van tres cosas.')
    mensaje.add_attachment(b'uno', maintype='text', subtype='csv', filename='datos.csv')
    mensaje.add_attachment(b'dos', maintype='text', subtype='csv', filename='datos.csv')
    mensaje.add_attachment(b'\x89PNG', maintype='image', subtype='png')
    mensaje.add_attachment(reenviado)

    leido = correo.leer(guardar(tmp_path, mensaje), 'varios.eml')

    nombres = [a.nombre for a in leido.adjuntos]
    assert nombres == ['datos.csv', 'datos-2.csv', 'adjunto-3.png', 'Original.eml']
    assert b'El primero.' in leido.adjuntos[3].datos


@pytest.mark.parametrize('linea', ['\n', '\r\n'])
def test_un_correo_adjunto_conserva_sus_finales_de_linea(entorno, tmp_path, linea):
    entorno()
    from api import correo

    dentro = EmailMessage()
    dentro['Subject'] = 'Original'
    dentro.set_content('El primero.')
    mensaje = EmailMessage()
    mensaje['Subject'] = 'Reenvío'
    mensaje.set_content('Va adjunto.')
    mensaje.add_attachment(dentro)
    ruta = tmp_path / 'reenviado.eml'
    ruta.write_bytes(mensaje.as_bytes(policy=mensaje.policy.clone(linesep=linea)))

    [adjunto] = correo.leer(str(ruta), 'reenviado.eml').adjuntos
    assert f'El primero.{linea}'.encode() in adjunto.datos
    assert (b'\r\n' in adjunto.datos) == (linea == '\r\n')


def test_lo_que_no_es_un_correo_se_rechaza(entorno, tmp_path):
    entorno()
    from api import correo
    from errors import ApiError

    ruta = tmp_path / 'nota.eml'
    ruta.write_text('Esto es una nota cualquiera.\n')

    with pytest.raises(ApiError) as error:
        correo.leer(str(ruta), 'nota.eml')
    assert error.value.status == 422
    assert 'no parece un correo' in str(error.value)


def test_documento_a_markdown_acepta_eml_y_entrega_los_adjuntos(cliente):
    from storage import storage
    from tests.conftest import subida

    file_id = storage.save_upload(SESION, subida(bytes(correo_completo()), 'correo.eml')).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION},
                             json={'file_ids': [file_id]})

    assert respuesta.status_code == 201, respuesta.get_json()
    datos = respuesta.get_json()
    assert [f['name'] for f in datos['files']] == ['correo.md', 'presupuesto.pdf']
    assert datos['vistas_previas'][0]['texto'].startswith('# Presupuesto del año 2026')
    with open(storage.path_of(SESION, datos['files'][1]['id']), 'rb') as fh:
        assert fh.read() == b'%PDF-1.4 falso'


def test_correo_a_pdf_rechaza_lo_que_no_es_eml(cliente):
    from storage import storage
    from tests.conftest import subida

    file_id = storage.save_upload(SESION, subida(b'hola', 'nota.txt')).id
    respuesta = cliente.post('/api/tools/correo-a-pdf', headers={'X-Session-Id': SESION},
                             json={'file_ids': [file_id]})

    assert respuesta.status_code == 400


def test_correo_a_pdf_y_zip_de_la_muestra_compartida(cliente):
    from app import create_app
    from storage import storage
    from tests.conftest import subida

    muestra = Path(__file__).resolve().parents[2] / 'docs/paridad/correo-referencia.eml'
    registro = storage.save_upload(SESION, subida(muestra.read_bytes(), muestra.name))
    cabeceras = {'X-Session-Id': SESION}
    respuesta = cliente.post('/api/tools/correo-a-pdf', headers=cabeceras, json={'file_ids': [registro.id]})
    assert respuesta.status_code == 201, respuesta.json
    archivos = respuesta.json['files']
    assert [a['name'] for a in archivos] == ['correo-referencia.pdf', 'adjunto-1.png', 'Acta.TXT', 'ACTA-2.txt', 'Mensaje inicial.eml']
    with fitz.open(storage.path_of(SESION, archivos[0]['id'])) as pdf:
        texto = ' '.join(' '.join(p.get_text() for p in pdf).split())
        for contenido in ('Acta de reunión', '23/09/2026 10:25 (+0200)', 'Texto principal.',
                          '100 €', 'Acta.TXT (8 B)', 'ACTA-2.txt (5 B)'):
            assert contenido in texto
        assert 'Contenido del correo reenviado.' not in texto

    repetido = storage.save_upload(SESION, subida(b'tercero', 'ACTA.TXT'))
    ids = [a['id'] for a in archivos] + [repetido.id]
    zip_respuesta = create_app('web').test_client().post('/api/files/zip', headers=cabeceras, json={'file_ids': ids})
    assert zip_respuesta.status_code == 201, zip_respuesta.json
    with ZipFile(storage.path_of(SESION, zip_respuesta.json['files'][0]['id'])) as paquete:
        assert paquete.read('Acta.TXT') == b'original'
        assert paquete.read('ACTA-2.txt') == b'copia'
        assert paquete.read('ACTA-3.TXT') == b'tercero'
        reenviado = paquete.read('Mensaje inicial.eml')
        assert b'Contenido del correo reenviado.' in reenviado and b'interno.bin' in reenviado


def test_correo_a_pdf_descarta_el_pdf_si_falla_la_escritura_de_un_adjunto(cliente, monkeypatch):
    from errors import ApiError
    from storage import storage
    from tests.conftest import subida

    registro = storage.save_upload(SESION, subida(bytes(correo_completo()), 'correo.eml'))
    carpeta = Path(storage.session_dir(SESION))
    archivos_antes = {archivo.name for archivo in carpeta.iterdir()}
    confirmar = storage.commit_output

    def confirmar_con_fallo(sesion, salida):
        if salida.name == 'presupuesto.pdf':
            raise ApiError('El adjunto no cabe.', 413)
        return confirmar(sesion, salida)

    monkeypatch.setattr(storage, 'commit_output', confirmar_con_fallo)
    respuesta = cliente.post('/api/tools/correo-a-pdf', headers={'X-Session-Id': SESION}, json={'file_ids': [registro.id]})
    assert respuesta.status_code == 413
    assert {archivo.name for archivo in carpeta.iterdir()} == archivos_antes


# --- Outlook .msg -----------------------------------------------------------

MSG = os.path.join(os.path.dirname(__file__), 'archivos', 'outlook.msg')


def test_msg_de_outlook(entorno):
    """El `.msg` de ejemplo de markitdown (MIT): cabeceras, fecha y cuerpo."""
    entorno()
    from api import correo

    leido = correo.leer(MSG, 'outlook.msg')

    assert leido.asunto == 'Test Email Message'
    # markitdown sólo daba la dirección; el nombre también va en el .msg.
    assert leido.de.endswith(' <test.sender@example.com>')
    assert leido.para == 'test.recipient@example.com'
    assert leido.cuerpo == 'This is the body of the test email message'
    assert leido.fecha  # la saca de las propiedades fijas: markitdown no la da
    assert leido.adjuntos == []


class MsgFalso:
    """Lo justo de `OleFileIO` para probar lo que el `.msg` de ejemplo no trae."""

    def __init__(self, flujos: dict[str, bytes]):
        self.flujos = flujos

    def exists(self, ruta):
        return ruta in self.flujos

    def openstream(self, ruta):
        return io.BytesIO(self.flujos[ruta])

    def listdir(self):
        return [ruta.split('/') for ruta in self.flujos]


def utf16(texto: str) -> bytes:
    return texto.encode('utf-16-le')


def test_msg_con_adjuntos_html_y_texto_ansi(entorno):
    entorno()
    from api import correo

    # Página de códigos 1252 en las propiedades fijas: cabecera de 32 bytes y
    # una entrada de 16 con la etiqueta 0x3FFD0003.
    fijas = bytes(32) + struct.pack('<II8s', (0x3FFD << 16) | 0x0003, 0,
                                    struct.pack('<I', 1252) + bytes(4))
    msg = MsgFalso({
        '__properties_version1.0': fijas,
        '__substg1.0_0037001E': 'Reunión del lunes'.encode('cp1252'),
        '__substg1.0_0C1A001F': utf16('Ana Pérez'),
        '__substg1.0_0C1F001F': utf16('/O=EXCHANGELABS/OU=GRUPO/CN=ANA'),
        '__substg1.0_5D01001F': utf16('ana@ejemplo.es'),
        '__substg1.0_0E04001F': utf16('Luis'),
        '__substg1.0_10130102': '<p>Va el <b>acta</b>.</p>'.encode('utf-8'),
        '__attach_version1.0_#00000000/__substg1.0_3707001F': utf16('acta.pdf'),
        '__attach_version1.0_#00000000/__substg1.0_37010102': b'%PDF-1.4 acta',
        '__attach_version1.0_#00000001/__substg1.0_37010102': b'sin nombre',
        # Un correo adjunto dentro: va como carpeta, sin flujo de datos.
        '__attach_version1.0_#00000002/__substg1.0_3707001F': utf16('reenviado.msg'),
    })

    leido = correo._correo_de_msg(msg)

    assert leido.asunto == 'Reunión del lunes'
    # La dirección X.500 de Exchange no sirve: gana la SMTP.
    assert leido.de == 'Ana Pérez <ana@ejemplo.es>'
    assert leido.cuerpo == 'Va el **acta**.'
    assert [(a.nombre, a.datos) for a in leido.adjuntos] == [
        ('acta.pdf', b'%PDF-1.4 acta'), ('adjunto-2.bin', b'sin nombre')]


def test_documento_a_markdown_acepta_msg(cliente):
    from storage import storage
    from tests.conftest import subida

    with open(MSG, 'rb') as fh:
        file_id = storage.save_upload(SESION, subida(fh.read(), 'aviso.msg')).id
    respuesta = cliente.post('/api/tools/a-markdown', headers={'X-Session-Id': SESION},
                             json={'file_ids': [file_id]})

    assert respuesta.status_code == 201, respuesta.get_json()
    assert respuesta.get_json()['vistas_previas'][0]['texto'].startswith('# Test Email Message')


# --- Corpus común con Android ------------------------------------------------

CORPUS = Path(__file__).resolve().parents[2] / 'docs/paridad/correo'
ESPERADO = json.loads((CORPUS / 'esperado.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('nombre', ESPERADO)
def test_corpus_de_correos(entorno, nombre):
    """`tests/local/correo-regresion.test.ts` compara los mismos archivos con el mismo resultado."""
    entorno()
    from api import correo

    leido = correo.leer(str(CORPUS / nombre), nombre)
    assert correo.a_markdown(leido).split('\n') == ESPERADO[nombre]['texto']
    assert [[a.nombre, a.tipo, hashlib.sha256(a.datos).hexdigest()] for a in leido.adjuntos] == ESPERADO[nombre]['adjuntos']
