"""La firma con un `.p12`: tiene que ser PAdES y no romper lo ya firmado."""
import base64
import io
from datetime import datetime, timezone
from pathlib import Path

import fitz
import pytest

from tests.conftest import SESION, subida

CABECERAS = {'X-Session-Id': SESION}
CONTRASENA = 'prueba'


@pytest.fixture
def cliente(entorno):
    entorno()
    from app import create_app
    return create_app('pesados').test_client()


@pytest.fixture(params=['rsa', 'p256', 'p384'])
def p12(request):
    return hacer_p12(request.param)


def hacer_p12(tipo='rsa', titular='Ana López', correo=None):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec, rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    clave = {'rsa': lambda: rsa.generate_private_key(public_exponent=65537, key_size=2048),
             'p256': lambda: ec.generate_private_key(ec.SECP256R1()),
             'p384': lambda: ec.generate_private_key(ec.SECP384R1())}[tipo]()
    nombre = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, titular),
                        *([x509.NameAttribute(NameOID.EMAIL_ADDRESS, correo)] if correo else [])])
    certificado = (x509.CertificateBuilder().subject_name(nombre).issuer_name(nombre)
                   .public_key(clave.public_key()).serial_number(x509.random_serial_number())
                   .not_valid_before(datetime(2020, 1, 1, tzinfo=timezone.utc))
                   .not_valid_after(datetime(2040, 1, 1, tzinfo=timezone.utc))
                   .sign(clave, hashes.SHA256()))
    return base64.b64encode(pkcs12.serialize_key_and_certificates(
        b'prueba', clave, certificado, None,
        serialization.BestAvailableEncryption(CONTRASENA.encode()))).decode()


def firmar(cliente, datos, p12, **opciones):
    from storage import storage

    id = storage.save_upload(SESION, subida(datos, 'contrato.pdf')).id
    respuesta = cliente.post('/api/tools/firmar-certificado', headers=CABECERAS, json={
        'file_ids': [id], 'certificado': p12, 'contrasena': CONTRASENA, **opciones})
    assert respuesta.status_code == 201, respuesta.get_json()
    return Path(storage.path_of(SESION, respuesta.get_json()['files'][0]['id'])).read_bytes()


@pytest.mark.parametrize('visible', [True, False])
def test_firma_pades_y_conserva_la_firma_anterior(cliente, p12, visible):
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation import validate_pdf_signature

    with fitz.open() as documento:
        documento.new_page().insert_text((50, 60), 'Contrato')
        original = documento.tobytes()

    primera = firmar(cliente, original, p12, visible=visible, motivo='Conforme')
    segunda = firmar(cliente, primera, p12, visible=visible)

    # Incremental: lo ya firmado sigue byte a byte.
    assert primera.startswith(original) and segunda.startswith(primera)
    firmas = PdfFileReader(io.BytesIO(segunda)).embedded_signatures
    assert len(firmas) == 2
    for firma in firmas:
        assert firma.sig_object['/SubFilter'] == '/ETSI.CAdES.detached'
        # EN 319 142-1: la huella del certificado va firmada y la hora no.
        atributos = {atributo['type'].native for atributo in firma.signer_info['signed_attrs']}
        assert 'signing_certificate_v2' in atributos
        assert 'signing_time' not in atributos
        assert firma.sig_object['/M']
        estado = validate_pdf_signature(firma)
        assert estado.intact and estado.valid


@pytest.mark.parametrize('p12', ['rsa'], indirect=True)  # la autoridad simulada sólo firma con RSA
def test_el_sello_de_tiempo_va_dentro_de_la_firma_pades(cliente, p12, monkeypatch):
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.timestamps import DummyTimeStamper
    from api import firma_digital

    firmante = firma_digital.cargar_firmante({'certificado': p12, 'contrasena': CONTRASENA})
    sellador = DummyTimeStamper(firmante.signing_cert, firmante.signing_key,
                                fixed_dt=datetime(2026, 12, 22, tzinfo=timezone.utc))
    monkeypatch.setattr(firma_digital, 'sellador', lambda datos: sellador)
    with fitz.open() as documento:
        documento.new_page()
        firmado = firmar(cliente, documento.tobytes(), p12, visible=False)

    firma, = PdfFileReader(io.BytesIO(firmado)).embedded_signatures
    assert firma.sig_object['/SubFilter'] == '/ETSI.CAdES.detached'
    atributos = {atributo['type'].native for atributo in firma.signer_info['unsigned_attrs']}
    assert 'signature_time_stamp_token' in atributos


@pytest.mark.parametrize('p12', ['rsa'], indirect=True)
@pytest.mark.parametrize('recorte', [None, (100, 50, 500, 700)])
@pytest.mark.parametrize('giro', [0, 90, 180, 270])
def test_el_sello_sale_derecho_y_en_su_sitio(cliente, p12, giro, recorte):
    import numpy as np
    from PIL import Image
    from storage import storage

    with fitz.open() as documento:
        pagina = documento.new_page(width=595, height=842)
        if recorte:
            pagina.set_cropbox(fitz.Rect(recorte))
        pagina.set_rotation(giro)
        datos = documento.tobytes()

    # Un trazo macizo, que va a la izquierda: con sólo texto, el sello del revés
    # se parece demasiado al derecho.
    trazo = io.BytesIO()
    Image.new('RGB', (200, 200), 'black').save(trazo, 'PNG')
    comunes = {'visible': True, 'quitar_fondo': False,
               'trazo_id': storage.save_upload(SESION, subida(trazo.getvalue(), 'trazo.png')).id}
    firmado = firmar(cliente, datos, p12, x=0.6, y=0.3, ancho=0.5, pagina=1, **comunes)
    dibujo = cliente.post('/api/tools/firmar-certificado/apariencia', headers=CABECERAS,
                          json={'certificado': p12, 'contrasena': CONTRASENA, **comunes})
    sello = Image.open(io.BytesIO(dibujo.data)).convert('L')

    with fitz.open(stream=firmado) as documento:
        imagen = documento[0].get_pixmap(dpi=144)
    pagina = np.array(Image.frombytes('RGB', (imagen.width, imagen.height), imagen.samples).convert('L'))
    filas, columnas = np.where(pagina < 200)
    x0, x1, y0, y1 = columnas.min(), columnas.max() + 1, filas.min(), filas.max() + 1

    assert (x0 + x1) / 2 / imagen.width == pytest.approx(0.6, abs=0.005)
    assert (y0 + y1) / 2 / imagen.height == pytest.approx(0.3, abs=0.005)
    assert (x1 - x0) / imagen.width == pytest.approx(0.5, abs=0.01)
    # Derecho: de los cuatro giros posibles, el que se parece a la vista previa.
    visto = np.array(sello.resize((300, 135)), dtype=float).ravel()
    recortado = Image.fromarray(pagina[y0:y1, x0:x1])
    parecido = [np.corrcoef(np.array(recortado.rotate(g, expand=True).resize((300, 135)),
                                     dtype=float).ravel(), visto)[0, 1] for g in (0, 90, 180, 270)]
    assert parecido[0] > 0.7 and max(parecido[1:]) < 0.5, parecido


@pytest.mark.parametrize('p12', ['rsa'], indirect=True)
@pytest.mark.parametrize('giro, esperado', [
    # Medido con AutoFirma 1.9: con estas cajas el sello queda centrado en
    # (0,6; 0,3) de la página que se ve, también con el recorte.
    (0, (340, 535)), (90, (480, 375)), (180, (335, 527)), (270, (472, 380))])
def test_autofirma_recibe_la_caja_de_la_pagina_girada(cliente, p12, giro, esperado):
    from asn1crypto import x509
    from api import firma_digital
    from storage import storage

    with fitz.open() as documento:
        pagina = documento.new_page(width=595, height=842)
        documento.xref_set_key(pagina.xref, 'CropBox', '[100 150 500 700]')
        documento.xref_set_key(pagina.xref, 'Rotate', str(giro))
        id = storage.save_upload(SESION, subida(documento.tobytes(), 'contrato.pdf')).id
    certificado = firma_digital.cargar_firmante(
        {'certificado': p12, 'contrasena': CONTRASENA}).signing_cert
    assert isinstance(certificado, x509.Certificate)

    paquete = cliente.post('/api/tools/firmar-certificado/autofirma', headers=CABECERAS, json={
        'file_ids': [id], 'certificado_publico': base64.b64encode(certificado.dump()).decode(),
        'x': 0.6, 'y': 0.3, 'ancho': 0.4, 'pagina': 1, 'visible': True}).get_json()

    x0, y0, x1, y1 = paquete['recuadro']
    assert ((x0 + x1) / 2, (y0 + y1) / 2) == pytest.approx(esperado, abs=1)


def test_la_hora_del_sello_no_depende_del_nombre_de_zona_del_sistema():
    from api import firma_digital

    formato = firma_digital.estilo_de_sello(['%(ts)s']).timestamp_format
    escrita = datetime(2026, 12, 22, 21, 6, 48, tzinfo=timezone.utc).strftime(formato)
    assert escrita == '22/12/2026 21:06:48 UTC+00:00'


def certificado_por_su_autor(p12, permiso):
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import signers
    from api import firma_digital

    firmante = firma_digital.cargar_firmante({'certificado': p12, 'contrasena': CONTRASENA})
    with fitz.open() as documento:
        documento.new_page()
        escritor = IncrementalPdfFileWriter(io.BytesIO(documento.tobytes()))
    return signers.sign_pdf(escritor, signers.PdfSignatureMetadata(
        field_name='Autor', certify=True, docmdp_permissions=permiso), signer=firmante).getvalue()


@pytest.mark.parametrize('p12', ['rsa'], indirect=True)
@pytest.mark.parametrize('permiso, visible, motivo', [
    (1, False, 'sin permitir cambios'), (1, True, 'sin permitir cambios'),
    (2, True, 'Desmarca «Firma visible»'), (3, True, 'Desmarca «Firma visible»'),
    (2, False, None), (3, False, None)])
def test_firmar_no_rompe_la_certificacion_del_autor(cliente, p12, permiso, visible, motivo):
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.fields import MDPPerm
    from pyhanko.sign.validation import validate_pdf_signature
    from storage import storage

    original = certificado_por_su_autor(p12, MDPPerm(permiso))
    if motivo is None:
        firmado = firmar(cliente, original, p12, visible=visible)
        assert validate_pdf_signature(
            PdfFileReader(io.BytesIO(firmado)).embedded_signatures[0]).docmdp_ok
        return
    id = storage.save_upload(SESION, subida(original, 'contrato.pdf')).id
    for ruta in ('firmar-certificado', 'firmar-certificado/autofirma'):
        # Con la casilla del sello de tiempo no se culpa a la autoridad.
        respuesta = cliente.post(f'/api/tools/{ruta}', headers=CABECERAS, json={
            'file_ids': [id], 'certificado': p12, 'contrasena': CONTRASENA,
            'visible': visible, 'sello_de_tiempo': True})
        assert respuesta.status_code == 422 and motivo in respuesta.get_json()['error'], respuesta.get_json()


LARGO = 'FERNANDEZ DE CORDOBA MARTINEZ MARIA DE LOS ANGELES - 12345678Z'


@pytest.mark.parametrize('con_trazo', [False, True])
@pytest.mark.parametrize('titular', [LARGO, 'M' * 64, 'Ana Gil'])
def test_el_nombre_cabe_entero_en_el_sello(cliente, titular, con_trazo):
    from PIL import Image

    from storage import storage

    with fitz.open() as documento:
        documento.new_page()
        original = documento.tobytes()
    opciones = {'motivo': 'CONFORMIDAD CON TODAS LAS CLAUSULAS DEL CONTRATO Y SUS ANEXOS', 'ancho': 0.5}
    if con_trazo:
        trazo = io.BytesIO()
        Image.new('L', (60, 30), 0).save(trazo, 'PNG')
        opciones['trazo_id'] = storage.save_upload(SESION, subida(trazo.getvalue(), 'trazo.png')).id

    firmado = firmar(cliente, original, hacer_p12(titular=titular, correo='ana@example.com'), **opciones)
    with fitz.open(stream=firmado, filetype='pdf') as documento:
        pagina = documento[0]
        caja = next(pagina.widgets()).rect
        palabras = pagina.get_text('words')
        texto = ' '.join(palabra[4] for palabra in palabras)
    assert titular.replace(' ', '') in texto.replace(' ', '')
    assert 'ANEXOS' in texto and '@' not in texto
    for x0, y0, x1, y1, *_ in palabras:
        assert caja.x0 <= x0 and x1 <= caja.x1 and caja.y0 - 1 <= y0 and y1 <= caja.y1 + 1


def test_un_porcentaje_en_el_motivo_no_impide_firmar(cliente):
    with fitz.open() as documento:
        documento.new_page()
        original = documento.tobytes()
    firmado = firmar(cliente, original, hacer_p12(titular='100% GIL (x)s'),
                     motivo='Descuento del 10% de abril', lugar='%(signer)s')
    with fitz.open(stream=firmado, filetype='pdf') as documento:
        texto = documento[0].get_text()
    assert '100% GIL (x)s' in texto and 'Descuento del 10% de abril' in texto and 'Lugar: %(signer)s' in texto
