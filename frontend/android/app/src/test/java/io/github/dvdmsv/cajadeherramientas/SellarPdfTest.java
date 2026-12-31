package io.github.dvdmsv.cajadeherramientas;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.PDPage;
import com.tom_roush.pdfbox.pdmodel.interactive.digitalsignature.PDSignature;
import java.io.File;
import java.math.BigInteger;
import java.nio.file.Files;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.cert.X509Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Date;
import java.util.concurrent.atomic.AtomicBoolean;
import org.bouncycastle.asn1.cms.AttributeTable;
import org.bouncycastle.asn1.cms.CMSAttributes;
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers;
import org.bouncycastle.asn1.x500.X500Name;
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter;
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder;
import org.bouncycastle.cms.CMSSignedData;
import org.bouncycastle.cms.SignerInformation;
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class SellarPdfTest {
    /** Lo que se declara PAdES tiene que serlo: con la huella del certificado y sin la hora dentro. */
    @Test public void firmaSegunPadesYConservaLaFirmaAnterior() throws Exception {
        File original = File.createTempFile("base", ".pdf"), una = File.createTempFile("una", ".pdf"),
                dos = File.createTempFile("dos", ".pdf");
        try {
            try (PDDocument doc = new PDDocument()) { doc.addPage(new PDPage()); doc.save(original); }
            firmar(original, una, identidad("RSA", "Ana", null));
            firmar(una, dos, identidad("EC", "Luis", "secp521r1"));

            JSONArray firmas = FirmasPdf.inspeccionar(dos, new AtomicBoolean());
            assertEquals(2, firmas.length());
            for (int i = 0; i < 2; i++) {
                JSONObject firma = firmas.getJSONObject(i);
                assertTrue(firma.toString(), firma.isNull("error") && firma.getBoolean("intacta"));
                assertEquals(i == 0 ? "Ana" : "Luis", firma.getString("firmante"));
                assertTrue(firma.getBoolean("vigente_al_firmar"));
            }
            assertEquals("campos de formulario rellenados", firmas.getJSONObject(0).getString("cambios"));

            byte[] bytes = Files.readAllBytes(dos.toPath());
            try (PDDocument doc = PDDocument.load(bytes)) {
                for (PDSignature firma : doc.getSignatureDictionaries()) {
                    assertEquals("ETSI.CAdES.detached", firma.getSubFilter());
                    assertNotNull(firma.getSignDate());
                    SignerInformation firmante = new CMSSignedData(FirmasPdf.leerContenidoCms(firma.getContents(bytes))).getSignerInfos().iterator().next();
                    AttributeTable atributos = firmante.getSignedAttributes();
                    assertNotNull(atributos.get(PKCSObjectIdentifiers.id_aa_signingCertificateV2));
                    assertNull(atributos.get(CMSAttributes.signingTime));
                    // SHA-512 para la curva de 521 bits, SHA-256 para RSA.
                    assertEquals("Luis".equals(firma.getName()) ? "2.16.840.1.101.3.4.2.3" : "2.16.840.1.101.3.4.2.1",
                            firmante.getDigestAlgOID());
                }
            }
        } finally { for (File archivo : new File[] {original, una, dos}) archivo.delete(); }
    }

    private static void firmar(File entrada, File salida, FirmasPdf.Identidad identidad) throws Exception {
        SellarPdf.ejecutar(entrada, salida, identidad, false, false, "Conforme", "Valladolid", 0, null, null, null,
                new SellarPdf.ConexionTiempo(new AtomicBoolean()));
    }

    private static FirmasPdf.Identidad identidad(String tipo, String nombre, String curva) throws Exception {
        KeyPairGenerator generador = KeyPairGenerator.getInstance(tipo);
        if (curva == null) generador.initialize(2048); else generador.initialize(new ECGenParameterSpec(curva));
        KeyPair claves = generador.generateKeyPair();
        X500Name titular = new X500Name("CN=" + nombre);
        long ahora = System.currentTimeMillis(), dia = 86_400_000L;
        X509Certificate certificado = new JcaX509CertificateConverter().getCertificate(new JcaX509v3CertificateBuilder(
                titular, BigInteger.ONE, new Date(ahora - dia), new Date(ahora + dia), titular, claves.getPublic())
                .build(new JcaContentSignerBuilder(curva == null ? "SHA256withRSA" : "SHA512withECDSA").build(claves.getPrivate())));
        return new FirmasPdf.Identidad(claves.getPrivate(), new X509Certificate[] {certificado});
    }
}
