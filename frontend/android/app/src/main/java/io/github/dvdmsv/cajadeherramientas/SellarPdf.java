package io.github.dvdmsv.cajadeherramientas;

import com.tom_roush.pdfbox.pdmodel.*;
import com.tom_roush.pdfbox.cos.*;
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle;
import com.tom_roush.pdfbox.pdmodel.graphics.image.PDImageXObject;
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.*;
import com.tom_roush.pdfbox.pdmodel.interactive.digitalsignature.*;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDSignatureField;
import org.bouncycastle.asn1.*;
import org.bouncycastle.asn1.cms.*;
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers;
import org.bouncycastle.cert.X509CertificateHolder;
import org.bouncycastle.cert.jcajce.JcaCertStore;
import org.bouncycastle.cms.*;
import org.bouncycastle.cms.jcajce.*;
import org.bouncycastle.operator.ContentSigner;
import org.bouncycastle.operator.jcajce.*;
import org.bouncycastle.tsp.*;
import java.io.*;
import java.net.*;
import java.math.BigInteger;
import java.security.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

final class SellarPdf {
    /** No se llega a la autoridad de tiempo: el mensaje va tal cual, sin el prefijo de fallo genérico. */
    static final class SinAutoridad extends IOException {
        SinAutoridad(String servidor){super("No se ha podido contactar con la autoridad de tiempo (" + servidor + "). Comprueba que el teléfono tenga conexión a internet y que la app pueda usarla.");}
    }
    static void comprobar(AtomicBoolean cancelado) throws IOException {if(cancelado.get())throw new IOException("Operación cancelada.");}
    static URI validarAutoridad(String texto) throws IOException {
        try {
            URI url = new URI(texto);
            if (url.toASCIIString().length() <= 300 && "https".equalsIgnoreCase(url.getScheme()) && url.getHost() != null
                && url.getRawUserInfo() == null && url.getRawFragment() == null
                && url.getPort() != 0 && url.getPort() <= 65535) return url;
        } catch (URISyntaxException ignorada) {
            // Todas las URL incorrectas reciben el mismo mensaje.
        }
        throw new IOException("Escribe una URL HTTPS válida, sin credenciales ni fragmentos.");
    }

    static final class ConexionTiempo {
        final AtomicBoolean cancelado;
        private final AtomicReference<HttpURLConnection> activa = new AtomicReference<>();

        ConexionTiempo(AtomicBoolean cancelado) { this.cancelado = cancelado; }

        void asociar(HttpURLConnection conexion) {
            activa.set(conexion);
            if (cancelado.get()) cerrar(conexion);
        }

        void cerrar(HttpURLConnection conexion) {
            if (activa.compareAndSet(conexion, null)) conexion.disconnect();
        }

        void cancelar() {
            cancelado.set(true);
            HttpURLConnection conexion = activa.getAndSet(null);
            if (conexion != null) conexion.disconnect();
        }
    }

    static TimeStampToken tiempo(byte[] hash, URI url, ConexionTiempo consulta) throws Exception {
        AtomicBoolean cancelado = consulta.cancelado;
        comprobar(cancelado);
        TimeStampRequestGenerator gen=new TimeStampRequestGenerator();gen.setCertReq(true);
        TimeStampRequest request=gen.generate(TSPAlgorithms.SHA256,hash,new BigInteger(128,new SecureRandom()));
        URL autoridad = url.toURL();
        HttpURLConnection connection = (HttpURLConnection) autoridad.openConnection();
        int espera = BuildConfig.TSA_TIMEOUT_SECONDS * 1000;
        connection.setConnectTimeout(espera);
        connection.setReadTimeout(espera);
        connection.setInstanceFollowRedirects(false);
        connection.setRequestMethod("POST");connection.setDoOutput(true);connection.setRequestProperty("Content-Type","application/timestamp-query");
        connection.setRequestProperty("Accept","application/timestamp-reply");
        consulta.asociar(connection);
        try {
            comprobar(cancelado);
            byte[] body=request.getEncoded();connection.setFixedLengthStreamingMode(body.length);
            try(OutputStream out=connection.getOutputStream()){out.write(body);}
            comprobar(cancelado);
            int codigo = connection.getResponseCode();
            comprobar(cancelado);
            if(codigo!=200)throw new IOException("La autoridad de tiempo no ha aceptado la solicitud.");
            String tipo = connection.getContentType();
            if (tipo == null || !"application/timestamp-reply".equalsIgnoreCase(tipo.split(";", 2)[0].trim())) {
                throw new IOException("La autoridad ha devuelto una respuesta de sellado no válida.");
            }
            ByteArrayOutputStream response=new ByteArrayOutputStream();
            try(InputStream in=connection.getInputStream()) {
                byte[] b=new byte[8192];int n;
                while((n=in.read(b))!=-1){comprobar(cancelado);if(response.size()+n>1024*1024)throw new IOException("La respuesta de tiempo es demasiado grande.");response.write(b,0,n);}
            }
            TimeStampResponse parsed=new TimeStampResponse(response.toByteArray());parsed.validate(request);
            TimeStampToken token=parsed.getTimeStampToken();
            if(token==null||parsed.getFailInfo()!=null)throw new IOException("La autoridad de tiempo no ha emitido un sello.");
            Collection<X509CertificateHolder> certs=token.getCertificates().getMatches(token.getSID());
            if(certs.isEmpty())throw new IOException("El sello no incluye su certificado.");
            token.validate(new JcaSimpleSignerInfoVerifierBuilder().setProvider(FirmasPdf.BC).build(certs.iterator().next()));
            comprobar(cancelado);return token;
        } catch (UnknownHostException | ConnectException | SocketTimeoutException | javax.net.ssl.SSLException e) {
            comprobar(cancelado);
            throw new SinAutoridad(autoridad.getHost());
        } catch (IOException e) {
            comprobar(cancelado);
            throw e;
        } finally { consulta.cerrar(connection); }
    }
    /** El resumen que corresponde a la curva: uno más corto desperdicia su seguridad. */
    private static String resumenDeCurva(PrivateKey clave) {
        // La clave de KeyChain no enseña sus parámetros si está en el hardware.
        if (!(clave instanceof java.security.interfaces.ECKey)) return "SHA256";
        int bits = ((java.security.interfaces.ECKey) clave).getParams().getCurve().getField().getFieldSize();
        return bits > 384 ? "SHA512" : bits > 256 ? "SHA384" : "SHA256";
    }

    /**
     * Lo que firma además del documento, según PAdES (EN 319 142-1): la huella del
     * certificado, para que nadie pueda cambiarlo después, y no la hora, que va en
     * el propio PDF. Sin esto se declaraba PAdES y un validador no lo admitía.
     */
    private static CMSAttributeTableGenerator atributosPades(java.security.cert.X509Certificate certificado) throws Exception {
        byte[] huella = MessageDigest.getInstance("SHA-256").digest(certificado.getEncoded());
        ASN1EncodableVector propios = new ASN1EncodableVector();
        propios.add(new Attribute(PKCSObjectIdentifiers.id_aa_signingCertificateV2, new DERSet(
                new org.bouncycastle.asn1.ess.SigningCertificateV2(new org.bouncycastle.asn1.ess.ESSCertIDv2(huella)))));
        CMSAttributeTableGenerator deSerie = new DefaultSignedAttributeTableGenerator(new AttributeTable(propios));
        return parametros -> deSerie.getAttributes(parametros).remove(CMSAttributes.signingTime);
    }

    static byte[] firmarCms(InputStream input,FirmasPdf.Identidad identidad,boolean conTiempo,URI autoridad,ConexionTiempo consulta) throws Exception {
        AtomicBoolean cancelado = consulta.cancelado;
        String type=identidad.clave.getAlgorithm();
        String alg=type.equalsIgnoreCase("EC")?resumenDeCurva(identidad.clave)+"withECDSA":type.equalsIgnoreCase("DSA")?"SHA256withDSA":type.equalsIgnoreCase("RSA")?"SHA256withRSA":null;
        if(alg==null)throw new IOException("El algoritmo del certificado no está admitido.");
        ContentSigner signer=new JcaContentSignerBuilder(alg).build(identidad.clave);
        CMSSignedDataGenerator gen=new CMSSignedDataGenerator();
        gen.addSignerInfoGenerator(new JcaSignerInfoGeneratorBuilder(new JcaDigestCalculatorProviderBuilder().setProvider(FirmasPdf.BC).build())
            .setSignedAttributeGenerator(atributosPades(identidad.cadena[0])).build(signer,identidad.cadena[0]));
        gen.addCertificates(new JcaCertStore(Arrays.asList(identidad.cadena)));
        CMSTypedData data=new CMSTypedData(){
            public ASN1ObjectIdentifier getContentType(){return PKCSObjectIdentifiers.data;}
            public Object getContent(){return input;}
            public void write(OutputStream out)throws IOException {byte[] b=new byte[8192];int n;while((n=input.read(b))!=-1){comprobar(cancelado);out.write(b,0,n);}}
        };
        CMSSignedData cms=gen.generate(data,false);
        if(conTiempo) {
            List<SignerInformation> signers=new ArrayList<>();
            for(SignerInformation info:cms.getSignerInfos().getSigners()) {
                TimeStampToken token=tiempo(MessageDigest.getInstance("SHA-256").digest(info.getSignature()),autoridad,consulta);
                ASN1EncodableVector attributes=new ASN1EncodableVector();
                attributes.add(new Attribute(PKCSObjectIdentifiers.id_aa_signatureTimeStampToken,new DERSet(ASN1Primitive.fromByteArray(token.getEncoded()))));
                signers.add(SignerInformation.replaceUnsignedAttributes(info,new AttributeTable(attributes)));
            }
            cms=CMSSignedData.replaceSigners(cms,new SignerInformationStore(signers));
        }
        return cms.getEncoded();
    }
    /** El hueco grande de siempre: sólo si el calculado se queda corto. */
    static final int RESERVA_MAXIMA=256*1024;

    /**
     * Cuánto reservar para el CMS. Va en hexadecimal dentro del PDF, así que
     * ocupa el doble: con los 256 KB fijos de antes, cada firma añadía 512 KB
     * a un PDF de 9 KB. Una firma son la cadena de certificados más unos pocos
     * KB; un sello de tiempo trae además el token de la autoridad, que lleva sus
     * propios certificados, y su tamaño no se sabe hasta pedirlo: de ahí el
     * margen holgado.
     */
    static int reserva(FirmasPdf.Identidad identidad,boolean sello,boolean conTiempo)throws Exception {
        int cadena=0;
        if(!sello&&identidad!=null)for(java.security.cert.X509Certificate c:identidad.cadena)cadena+=c.getEncoded().length;
        return cadena+8*1024+(sello||conTiempo?32*1024:0);
    }

    static void ejecutar(File entrada,File salida,FirmasPdf.Identidad identidad,boolean sello,boolean conTiempo,
                         String motivo,String lugar,int pagina,float[] rect,byte[] png,URI autoridad,ConexionTiempo consulta)throws Exception {
        try {
            ejecutar(entrada,salida,identidad,sello,conTiempo,motivo,lugar,pagina,rect,png,autoridad,consulta,reserva(identidad,sello,conTiempo));
        } catch(IOException e) {
            // PDFBox no deja agrandar el hueco una vez escrito: se repite entero.
            // Con sello de tiempo eso vuelve a pedirlo, lo que sólo pasará si la
            // autoridad devuelve un token fuera de lo normal.
            if(e.getMessage()==null||!e.getMessage().contains("not enough space"))throw e;
            ejecutar(entrada,salida,identidad,sello,conTiempo,motivo,lugar,pagina,rect,png,autoridad,consulta,RESERVA_MAXIMA);
        }
        if (sello) {
            try {
                FirmasPdf.comprobarSelloGuardado(salida, consulta.cancelado);
            } catch (Exception e) {
                salida.delete();
                throw e;
            }
        }
    }

    private static void ejecutar(File entrada,File salida,FirmasPdf.Identidad identidad,boolean sello,boolean conTiempo,
                         String motivo,String lugar,int pagina,float[] rect,byte[] png,URI autoridad,ConexionTiempo consulta,int reserva)throws Exception {
        AtomicBoolean cancelado = consulta.cancelado;
        comprobar(cancelado);
        if(entrada.length()==0||entrada.length()>50L*1024*1024)throw new IOException("Selecciona un PDF de hasta 50 MB.");
        try(PDDocument doc=PDDocument.load(entrada);SignatureOptions options=new SignatureOptions()) {
            if(doc.isEncrypted()||doc.getNumberOfPages()==0)throw new IOException("El PDF está protegido o vacío.");
            if (sello) FirmasPdf.comprobarRevisionesSellables(doc, entrada, cancelado);
            CertificacionPdf.comprobar(doc,entrada);
            // El sello de tiempo del documento no cuenta como cambio en una certificación
            // (ISO 32000-2, tabla 257): sólo una firma nueva choca con «sin cambios».
            // Y un recuadro nuevo la rompe con cualquier permiso: Acrobat tampoco lo admite.
            boolean visible=rect!=null&&png!=null;
            COSBase perms=sello?null:doc.getDocumentCatalog().getCOSObject().getDictionaryObject(COSName.PERMS);
            if(perms instanceof COSDictionary) {
                COSBase mdp=((COSDictionary)perms).getDictionaryObject(COSName.DOCMDP);
                if(mdp instanceof COSDictionary) {
                    boolean prohibido=false;
                    COSBase refs=((COSDictionary)mdp).getDictionaryObject(COSName.REFERENCE);
                    if(refs instanceof COSArray)for(COSBase ref:(COSArray)refs) {
                        COSBase value=ref instanceof COSObject?((COSObject)ref).getObject():ref;
                        if(value instanceof COSDictionary) {
                            COSBase params=((COSDictionary)value).getDictionaryObject(COSName.TRANSFORM_PARAMS);
                            if(params instanceof COSDictionary&&((COSDictionary)params).getInt(COSName.P,2)==1)prohibido=true;
                        }
                    }
                    if(prohibido)throw new IOException("El autor de este PDF lo certificó sin permitir cambios. No se puede añadir otra firma.");
                    if(visible)throw new IOException("Este PDF está certificado y una firma visible invalidaría la certificación. Desmarca «Firma visible» para firmarlo.");
                }
            }
            PDSignature sig=new PDSignature();sig.setFilter(PDSignature.FILTER_ADOBE_PPKLITE);
            sig.setSubFilter(sello?COSName.getPDFName("ETSI.RFC3161"):PDSignature.SUBFILTER_ETSI_CADES_DETACHED);
            sig.getCOSObject().setName(COSName.TYPE,sello?"DocTimeStamp":"Sig");sig.setSignDate(Calendar.getInstance());
            if(!sello){sig.setName(FirmasPdf.comun(identidad.cadena[0].getSubjectX500Principal()));sig.setReason(motivo);sig.setLocation(lugar);}
            options.setPreferredSignatureSize(reserva);
            if(pagina<0||pagina>=doc.getNumberOfPages())throw new IOException("La página de firma no existe.");
            options.setPage(pagina);
            doc.addSignature(sig,input->{
                try {
                    if(!sello)return firmarCms(input,identidad,conTiempo,autoridad,consulta);
                    MessageDigest digest=MessageDigest.getInstance("SHA-256");byte[] b=new byte[8192];int n;
                    while((n=input.read(b))!=-1){comprobar(cancelado);digest.update(b,0,n);}
                    return tiempo(digest.digest(),autoridad,consulta).getEncoded();
                }catch(SinAutoridad e){throw e;}
                catch(Exception e){throw new IOException("No se ha podido firmar o sellar el PDF: "+e.getMessage(),e);}
            },options);
            if(sello) {
                // PDFBox le pone una apariencia vacía, y con ella deja de verse como un
                // simple sello: pyHanko daba por rota una certificación «sin cambios».
                for(PDSignatureField f:doc.getSignatureFields())if(f.getSignature()!=null&&f.getSignature().getCOSObject()==sig.getCOSObject())
                    f.getWidgets().get(0).getCOSObject().removeItem(COSName.AP);
            }
            if(!sello&&rect!=null&&png!=null) {
                for(float f:rect)if(!Float.isFinite(f))throw new IOException("El recuadro no es válido.");
                if(rect.length!=4||rect[2]<=rect[0]||rect[3]<=rect[1]||png.length>10*1024*1024)throw new IOException("La apariencia no es válida.");
                PDSignatureField field=null;
                for(PDSignatureField f:doc.getSignatureFields())if(f.getSignature()!=null&&f.getSignature().getCOSObject()==sig.getCOSObject()){field=f;break;}
                if(field==null)throw new IOException("No se ha podido crear el campo de firma.");
                PDAnnotationWidget widget=field.getWidgets().get(0);PDPage page=doc.getPage(pagina);
                PDRectangle box=new PDRectangle(rect[0],rect[1],rect[2]-rect[0],rect[3]-rect[1]);
                widget.setRectangle(box);widget.setPage(page);widget.setPrinted(true);
                // addSignature sin plantilla visual no enlaza el widget a /Annots.
                // /P en el widget no basta para que los lectores lo representen.
                java.util.List<com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotation> annotations=new java.util.ArrayList<>(page.getAnnotations());
                boolean presente=false;
                for(com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotation a:annotations)if(a.getCOSObject()==widget.getCOSObject())presente=true;
                if(!presente)annotations.add(widget);
                page.setAnnotations(annotations);
                PDAppearanceStream appearance=new PDAppearanceStream(doc);appearance.setResources(new PDResources());appearance.setBBox(new PDRectangle(box.getWidth(),box.getHeight()));
                try(PDPageContentStream stream=new PDPageContentStream(doc,appearance)) {
                    stream.drawImage(PDImageXObject.createFromByteArray(doc,png,"apariencia"),0,0,box.getWidth(),box.getHeight());
                }
                PDAppearanceDictionary dictionary=new PDAppearanceDictionary();dictionary.setNormalAppearance(appearance);widget.setAppearance(dictionary);
                widget.getCOSObject().setNeedToBeUpdated(true);field.getCOSObject().setNeedToBeUpdated(true);page.getCOSObject().setNeedToBeUpdated(true);
            }
            comprobar(cancelado);
            try(OutputStream out=new FileOutputStream(salida)){doc.saveIncremental(out);}
            comprobar(cancelado);
            if(salida.length()>250L*1024*1024)throw new IOException("El resultado supera 250 MB.");
        }catch(Exception e){salida.delete();throw e;}
    }
}
