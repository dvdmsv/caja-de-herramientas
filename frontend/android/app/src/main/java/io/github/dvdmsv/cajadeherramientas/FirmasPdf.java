package io.github.dvdmsv.cajadeherramientas;

import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.interactive.digitalsignature.PDSignature;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDSignatureField;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDAcroForm;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDField;
import org.bouncycastle.cert.X509CertificateHolder;
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter;
import org.bouncycastle.cms.*;
import org.bouncycastle.cms.jcajce.JcaSimpleSignerInfoVerifierBuilder;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.bouncycastle.tsp.TimeStampToken;
import org.json.*;
import java.io.*;
import java.security.*;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Validación criptográfica sin raíces de confianza ni consultas de red. */
final class FirmasPdf {
    static final Provider BC=new BouncyCastleProvider();
    static String fecha(Date date) {
        if(date==null)return null;
        SimpleDateFormat f=new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX",Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));return f.format(date);
    }
    static String comun(javax.security.auth.x500.X500Principal principal) {
        org.bouncycastle.asn1.x500.X500Name name=org.bouncycastle.asn1.x500.X500Name.getInstance(principal.getEncoded());
        org.bouncycastle.asn1.x500.RDN[] cn=name.getRDNs(org.bouncycastle.asn1.x500.style.BCStyle.CN);
        return cn.length>0?org.bouncycastle.asn1.x500.style.IETFUtils.valueToString(cn[0].getFirst().getValue()):principal.getName();
    }
    static boolean autofirmado(X509Certificate cert) {
        if(!cert.getIssuerX500Principal().equals(cert.getSubjectX500Principal()))return false;
        try{cert.verify(cert.getPublicKey(),BC);return true;}catch(Exception e){return false;}
    }
    static JSONObject certificado(X509Certificate c) throws JSONException {
        Date now=new Date();return new JSONObject().put("nombre",comun(c.getSubjectX500Principal()))
            .put("emisor",comun(c.getIssuerX500Principal())).put("desde",fecha(c.getNotBefore())).put("hasta",fecha(c.getNotAfter()))
            .put("caducado",c.getNotAfter().before(now)).put("todavia_no",c.getNotBefore().after(now)).put("autofirmado",autofirmado(c));
    }
    static final class Identidad {
        final PrivateKey clave;final X509Certificate[] cadena;
        Identidad(PrivateKey clave,X509Certificate[] cadena){this.clave=clave;this.cadena=cadena;}
    }
    static Identidad abrir(byte[] p12,char[] password) throws IOException {
        try {
            if(p12.length==0||p12.length>256*1024)throw new IOException();
            KeyStore store=KeyStore.getInstance("PKCS12",BC);store.load(new ByteArrayInputStream(p12),password);
            for(Enumeration<String> en=store.aliases();en.hasMoreElements();) {
                String alias=en.nextElement();if(!store.isKeyEntry(alias))continue;
                Key key=store.getKey(alias,password);if(!(key instanceof PrivateKey))continue;
                java.security.cert.Certificate[] chain=store.getCertificateChain(alias);
                if(chain==null||chain.length==0)continue;
                X509Certificate[] certs=Arrays.copyOf(chain,chain.length,X509Certificate[].class);
                return new Identidad((PrivateKey)key,certs);
            }
        }catch(Exception ignored){}finally{Arrays.fill(password,'\0');Arrays.fill(p12,(byte)0);}
        throw new IOException("No se ha podido abrir el certificado. Comprueba la contraseña y el archivo .p12 o .pfx.");
    }
    static JSONArray inspeccionar(File file,AtomicBoolean cancelado) throws Exception {
        if(file.length()>50L*1024*1024)throw new IOException("El PDF supera 50 MB.");
        byte[] bytes=java.nio.file.Files.readAllBytes(file.toPath());
        try(PDDocument doc=PDDocument.load(bytes)) {
            if(doc.isEncrypted())throw new IOException("Quita la contraseña del PDF antes de comprobarlo.");
            JSONArray result=new JSONArray();
            // En el orden en que se firmó, que no tiene por qué ser el de las casillas.
            java.util.TreeMap<Long, JSONObject> porOrden = new java.util.TreeMap<>();
            // Una inspección debe leer los campos originales, sin aplicar reparaciones del formulario.
            PDAcroForm formulario = doc.getDocumentCatalog().getAcroForm(null);
            if (formulario == null) return result;
            for (PDField campo : formulario.getFieldTree()) {
                if (cancelado.get()) throw new IOException("Operación cancelada.");
                if (!(campo instanceof PDSignatureField)) continue;
                PDSignature firma = ((PDSignatureField) campo).getSignature();
                if (firma == null) continue;
                int[] rango = firma.getByteRange();
                long fin = rango != null && rango.length == 4 ? (long) rango[2] + rango[3] : Long.MAX_VALUE - 10000;
                while (porOrden.containsKey(fin)) fin++;
                porOrden.put(fin, resumen(firma, campo.getFullyQualifiedName(), bytes, doc, cancelado));
            }
            if (cancelado.get()) throw new IOException("Operación cancelada.");
            for (JSONObject firma : porOrden.values()) result.put(firma);
            return result;
        }
    }

    static void comprobarRevisionesSellables(PDDocument doc, File entrada, AtomicBoolean cancelado) throws Exception {
        PDAcroForm formulario = doc.getDocumentCatalog().getAcroForm(null);
        if (formulario == null) return;
        byte[] bytes = null;
        for (PDField campo : formulario.getFieldTree()) {
            SellarPdf.comprobar(cancelado);
            if (!(campo instanceof PDSignatureField)) continue;
            PDSignature firma = ((PDSignatureField) campo).getSignature();
            if (firma == null) continue;
            if (bytes == null) bytes = java.nio.file.Files.readAllBytes(entrada.toPath());
            int[] rango = rangoValido(firma, bytes.length);
            String cobertura = cobertura(bytes, rango);
            if ("parcial".equals(cobertura)) throw new CertificacionPdf.IncumplePermisos();
            if ("revision".equals(cobertura)) {
                String cambios = CambiosFirmaPdf.deRevisiones(doc, bytes, rango[2] + rango[3],
                        CambiosFirmaPdf.Bloqueo.de(firma), cancelado);
                SellarPdf.comprobar(cancelado);
                if (CambiosFirmaPdf.CAMBIO_CONTENIDO.equals(cambios)) throw new CertificacionPdf.IncumplePermisos();
            }
        }
    }

    static void comprobarSelloGuardado(File salida, AtomicBoolean cancelado) throws Exception {
        SellarPdf.comprobar(cancelado);
        byte[] bytes = java.nio.file.Files.readAllBytes(salida.toPath());
        try (PDDocument doc = PDDocument.load(salida)) {
            PDAcroForm formulario = doc.getDocumentCatalog().getAcroForm(null);
            PDSignature ultimo = null;
            if (formulario != null) for (PDField campo : formulario.getFieldTree()) {
                SellarPdf.comprobar(cancelado);
                if (!(campo instanceof PDSignatureField)) continue;
                PDSignature firma = ((PDSignatureField) campo).getSignature();
                if (firma == null || !"todo".equals(cobertura(bytes, rangoValido(firma, bytes.length)))) continue;
                if (ultimo != null) throw selloIncompleto();
                ultimo = firma;
            }
            if (ultimo == null || !"ETSI.RFC3161".equals(ultimo.getSubFilter())
                    || !"DocTimeStamp".equals(ultimo.getCOSObject().getNameAsString(com.tom_roush.pdfbox.cos.COSName.TYPE))) {
                throw selloIncompleto();
            }
            TimeStampToken token = new TimeStampToken(new CMSSignedData(leerContenidoCms(ultimo.getContents(bytes))));
            Collection<X509CertificateHolder> certificados = token.getCertificates().getMatches(token.getSID());
            if (certificados.isEmpty()) throw selloIncompleto();
            SignerInformationVerifier verificador = new JcaSimpleSignerInfoVerifierBuilder().setProvider(BC)
                    .build(certificados.iterator().next());
            if (!validaSello(token, verificador, ultimo.getSignedContent(bytes))) throw selloIncompleto();
            SellarPdf.comprobar(cancelado);
            try {
                CertificacionPdf.comprobar(doc, salida);
            } catch (CertificacionPdf.IncumplePermisos e) {
                throw new IOException("El PDF sellado incumple las restricciones de la certificación anterior.", e);
            }
            SellarPdf.comprobar(cancelado);
        }
    }

    private static IOException selloIncompleto() {
        return new IOException("El resultado no contiene un sello de tiempo íntegro para el PDF completo.");
    }

    private static boolean validaSello(TimeStampToken sello, SignerInformationVerifier verificador,
                                      byte[] contenido) throws Exception {
        sello.validate(verificador);
        byte[] huella = MessageDigest.getInstance(sello.getTimeStampInfo().getMessageImprintAlgOID().getId(), BC)
                .digest(contenido);
        return MessageDigest.isEqual(huella, sello.getTimeStampInfo().getMessageImprintDigest());
    }

    private static int[] rangoValido(PDSignature firma, int longitud) throws IOException {
        int[] rango = firma.getByteRange();
        if (rango == null || rango.length != 4 || rango[0] != 0 || rango[1] < 0 || rango[2] <= rango[1]
                || rango[3] < 0 || (long) rango[2] + rango[3] > longitud) {
            throw new IOException("El rango de bytes de la firma no es válido.");
        }
        return rango;
    }

    /**
     * La firma guarda la huella del certificado con el que se hizo (ESS). Sin mirarla,
     * se podía cambiar el nombre del firmante y seguir saliendo como intacta.
     */
    private static boolean esElCertificadoFirmado(SignerInformation firmante, X509CertificateHolder certificado)
            throws Exception {
        org.bouncycastle.asn1.cms.AttributeTable atributos = firmante.getSignedAttributes();
        if (atributos == null) return true;
        byte[] der = certificado.getEncoded();
        org.bouncycastle.asn1.cms.Attribute v2 = atributos.get(
                org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers.id_aa_signingCertificateV2);
        if (v2 != null) {
            org.bouncycastle.asn1.ess.ESSCertIDv2 id = org.bouncycastle.asn1.ess.SigningCertificateV2
                    .getInstance(v2.getAttrValues().getObjectAt(0)).getCerts()[0];
            return java.util.Arrays.equals(id.getCertHash(), java.security.MessageDigest.getInstance(
                    id.getHashAlgorithm().getAlgorithm().getId(), BC).digest(der));
        }
        org.bouncycastle.asn1.cms.Attribute v1 = atributos.get(
                org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers.id_aa_signingCertificate);
        if (v1 == null) return true;
        return java.util.Arrays.equals(org.bouncycastle.asn1.ess.SigningCertificate
                .getInstance(v1.getAttrValues().getObjectAt(0)).getCerts()[0].getCertHash(),
                java.security.MessageDigest.getInstance("SHA-1").digest(der));
    }

    /** Lee el ContentInfo de /Contents: en PDF suele llevar relleno de ceros hasta el hueco reservado. */
    static org.bouncycastle.asn1.cms.ContentInfo leerContenidoCms(byte[] contents) throws IOException {
        try (org.bouncycastle.asn1.ASN1InputStream entrada = new org.bouncycastle.asn1.ASN1InputStream(contents)) {
            org.bouncycastle.asn1.ASN1Primitive objeto = entrada.readObject();
            if (objeto == null) throw new IOException("No content found.");
            int b;
            while ((b = entrada.read()) != -1) {
                if (b != 0) throw new IOException("Datos inesperados tras la firma CMS.");
            }
            return org.bouncycastle.asn1.cms.ContentInfo.getInstance(objeto);
        }
    }

    private static String cobertura(byte[] bytes, int[] rango) {
        int fin = rango[2] + rango[3];
        boolean gap = rango[2] - rango[1] >= 2 && bytes[rango[1]] == '<' && bytes[rango[2] - 1] == '>';
        for (int i = rango[1] + 1; gap && i < rango[2] - 1; i++) {
            int c = bytes[i] & 255;
            if (Character.digit((char) c, 16) < 0 && !Character.isWhitespace(c)) gap = false;
        }
        String antes = new String(bytes, Math.max(0, rango[1] - 64), Math.min(64, rango[1]),
                java.nio.charset.StandardCharsets.ISO_8859_1);
        if (!gap || !antes.matches("(?s).*?/Contents\\s*$")) return "parcial";
        if (fin == bytes.length) return "todo";
        String cierre = new String(bytes, Math.max(0, fin - 40), Math.min(40, fin),
                java.nio.charset.StandardCharsets.ISO_8859_1);
        return cierre.matches("(?s).*%%EOF\\s*") ? "revision" : "parcial";
    }
    private static JSONObject resumen(PDSignature sig, String campo, byte[] bytes, PDDocument documento,
                                      AtomicBoolean cancelado) throws Exception {
        boolean sello="ETSI.RFC3161".equals(sig.getSubFilter());
        JSONObject r=new JSONObject().put("campo",campo).put("tipo",sello?"sello_tiempo":"firma")
            .put("firmante",sig.getName()==null?"Firmante desconocido":sig.getName()).put("emisor","desconocido")
            .put("autofirmado",false).put("fecha",sig.getSignDate()==null?JSONObject.NULL:fecha(sig.getSignDate().getTime()))
            .put("sello_tiempo",JSONObject.NULL).put("intacta",JSONObject.NULL).put("cobertura","desconocida")
            .put("cambios",JSONObject.NULL).put("vigente_al_firmar",JSONObject.NULL).put("error",JSONObject.NULL);
        try {
            int[] range = rangoValido(sig, bytes.length);
            byte[] contents=sig.getContents(bytes),signed=sig.getSignedContent(bytes);
            org.bouncycastle.asn1.cms.ContentInfo info = leerContenidoCms(contents);
            CMSSignedData cms=sello?new CMSSignedData(info):new CMSSignedData(new CMSProcessableByteArray(signed),info);
            Collection<SignerInformation> signers=cms.getSignerInfos().getSigners();
            if(signers.size()!=1)throw new IOException("El contenedor debe identificar un firmante.");
            SignerInformation signer=signers.iterator().next();
            Collection<X509CertificateHolder> holders=cms.getCertificates().getMatches(signer.getSID());
            if(holders.isEmpty())throw new IOException("Falta el certificado del firmante.");
            X509CertificateHolder holder=holders.iterator().next();
            X509Certificate cert=new JcaX509CertificateConverter().setProvider(BC).getCertificate(holder);
            if (!sello && !esElCertificadoFirmado(signer, holder)) {
                r.put("intacta", false);
                throw new IOException("el certificado que lleva dentro no es el que se usó al firmar.");
            }
            // La integridad CMS y la vigencia son resultados independientes.
            // RFC3161 sí necesita certificado asociado para validar ESS/EKU.
            SignerInformationVerifier verifier=sello?new JcaSimpleSignerInfoVerifierBuilder().setProvider(BC).build(holder):new JcaSimpleSignerInfoVerifierBuilder().setProvider(BC).build(cert.getPublicKey());
            Date when=sig.getSignDate()==null?null:sig.getSignDate().getTime();
            boolean intacta;
            if(sello) {
                TimeStampToken token=new TimeStampToken(cms);when=token.getTimeStampInfo().getGenTime();
                intacta=validaSello(token,verifier,signed);
                r.put("sello_tiempo",fecha(when));r.put("fecha",fecha(when));
            } else {
                try{intacta=signer.verify(verifier);}
                catch(CMSSignerDigestMismatchException e){intacta=false;}
                org.bouncycastle.asn1.cms.Attribute time=signer.getSignedAttributes()==null?null:signer.getSignedAttributes().get(org.bouncycastle.asn1.cms.CMSAttributes.signingTime);
                if(time!=null)when=org.bouncycastle.asn1.cms.Time.getInstance(time.getAttrValues().getObjectAt(0)).getDate();
                org.bouncycastle.asn1.cms.Attribute timestamp=signer.getUnsignedAttributes()==null?null:signer.getUnsignedAttributes().get(org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers.id_aa_signatureTimeStampToken);
                if(timestamp!=null) {
                    TimeStampToken token=new TimeStampToken(new CMSSignedData(timestamp.getAttrValues().getObjectAt(0).toASN1Primitive().getEncoded()));
                    Collection<X509CertificateHolder> tsCerts=token.getCertificates().getMatches(token.getSID());
                    if(tsCerts.isEmpty())throw new IOException("Falta el certificado del sello de tiempo.");
                    if(!validaSello(token, new JcaSimpleSignerInfoVerifierBuilder().setProvider(BC)
                            .build(tsCerts.iterator().next()), signer.getSignature())) {
                        throw new IOException("El sello de tiempo no corresponde a esta firma.");
                    }
                    r.put("sello_tiempo",fecha(token.getTimeStampInfo().getGenTime()));
                }
                r.put("fecha",when==null?JSONObject.NULL:fecha(when));
            }
            int end = range[2] + range[3];
            String cobertura = cobertura(bytes, range);
            String cambios = "todo".equals(cobertura) ? "nada" : CambiosFirmaPdf.DESCONOCIDOS;
            if (intacta && "revision".equals(cobertura)) {
                cambios = CambiosFirmaPdf.deRevisiones(documento, bytes, end,
                        CambiosFirmaPdf.Bloqueo.de(sig), cancelado);
            }
            r.put("firmante",comun(cert.getSubjectX500Principal())).put("emisor",comun(cert.getIssuerX500Principal()))
                .put("autofirmado",autofirmado(cert)).put("intacta",intacta).put("cobertura",cobertura)
                .put("cambios",cambios)
                .put("vigente_al_firmar",when==null?JSONObject.NULL:!when.before(cert.getNotBefore())&&!when.after(cert.getNotAfter()));
        }catch(Exception e){r.put("error","No se ha podido comprobar esta firma: "+e.getMessage());}
        return r;
    }
}
