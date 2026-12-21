package io.github.dvdmsv.cajadeherramientas;
import java.io.*;import java.net.*;import java.nio.file.*;import java.security.*;import java.math.BigInteger;import java.util.*;import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import com.tom_roush.pdfbox.pdmodel.*;import com.tom_roush.pdfbox.pdmodel.interactive.digitalsignature.*;
import org.bouncycastle.asn1.*;import org.bouncycastle.asn1.x500.X500Name;import org.bouncycastle.asn1.x509.*;import org.bouncycastle.cert.*;import org.bouncycastle.cert.jcajce.*;import org.bouncycastle.cms.*;import org.bouncycastle.cms.jcajce.*;import org.bouncycastle.operator.jcajce.*;import org.bouncycastle.tsp.*;import org.bouncycastle.util.io.pem.*;
public class ArnesTiempo {
 static int checks=0,calls=0,failures=0;static String mode="ok";static byte[] lastBody;static X509CertificateHolder certificate;static KeyPair keys;
 static final URI PREDETERMINADA = URI.create(BuildConfig.TSA_URL);
 static URI autoridad = PREDETERMINADA;
 static volatile CountDownLatch esperando, desconectada;
 static void check(boolean b,String msg){if(!b)throw new AssertionError(msg);checks++;System.out.println("PASS "+msg);}
 static SellarPdf.ConexionTiempo consulta() { return new SellarPdf.ConexionTiempo(new AtomicBoolean()); }
 static void rejected(String modeName)throws Exception {mode=modeName;try{SellarPdf.tiempo(new byte[32],autoridad,consulta());throw new AssertionError("Acepta "+modeName);}catch(IOException|TSPException|org.bouncycastle.cms.CMSException e){checks++;System.out.println("PASS rechaza "+modeName+" "+e.getClass().getSimpleName());}}
 static byte[] response(byte[] body)throws Exception {
  TimeStampRequest req=new TimeStampRequest(body);lastBody=body;
  check(req.getMessageImprintAlgOID().equals(TSPAlgorithms.SHA256),"request SHA256");check(req.getNonce()!=null&&req.getNonce().bitLength()<=128,"request nonce");check(req.getCertReq(),"request certificado");check(body.length<200,"sólo huella y datos RFC3161");
  if(mode.equals("nonce")||mode.equals("hash")){TimeStampRequestGenerator g=new TimeStampRequestGenerator();g.setCertReq(true);byte[] h=req.getMessageImprintDigest().clone();if(mode.equals("hash"))h[0]^=1;req=g.generate(TSPAlgorithms.SHA256,h,req.getNonce().add(mode.equals("nonce")?BigInteger.ONE:BigInteger.ZERO));}
  var signer=new JcaContentSignerBuilder("SHA256withRSA").setProvider(FirmasPdf.BC).build(keys.getPrivate());
  var digests=new JcaDigestCalculatorProviderBuilder().setProvider(FirmasPdf.BC).build();
  var si=new JcaSignerInfoGeneratorBuilder(digests).build(signer,certificate);
  var generator=new TimeStampTokenGenerator(si,digests.get(new AlgorithmIdentifier(new ASN1ObjectIdentifier("1.3.14.3.2.26"))),new ASN1ObjectIdentifier("1.2.3.4.1"));
  if(!mode.equals("sin-cert"))generator.addCertificates(new org.bouncycastle.util.CollectionStore<X509CertificateHolder>(List.of(certificate)));
  var gen=new TimeStampResponseGenerator(generator,TSPAlgorithms.ALLOWED);
  byte[] out=gen.generateGrantedResponse(req,BigInteger.valueOf(System.nanoTime()),new Date()).getEncoded();
  if(mode.equals("alterado"))out[out.length-10]^=1;
  return out;
 }
 static class Mock extends HttpURLConnection {
  ByteArrayOutputStream request=new ByteArrayOutputStream();Mock(URL url){super(url);calls++;}
  public void disconnect(){if(desconectada!=null)desconectada.countDown();}public boolean usingProxy(){return false;}public void connect(){}
  public OutputStream getOutputStream(){return request;}
  private void esperarCancelacion() throws IOException {
   esperando.countDown();
   try {
    if (!desconectada.await(5, TimeUnit.SECONDS)) throw new AssertionError("La conexión siguió bloqueada");
   } catch (InterruptedException error) { throw new IOException(error); }
   throw new SocketException("Conexión cerrada");
  }
  public int getResponseCode() throws IOException {
   if (mode.equals("esperando-cabeceras")) esperarCancelacion();
   return mode.equals("http")?503:mode.equals("redirect")?302:200;
  }
  public String getContentType(){return mode.equals("tipo")?"text/html":"application/timestamp-reply";}
  public InputStream getInputStream()throws IOException {
   int timeout=BuildConfig.TSA_TIMEOUT_SECONDS*1000;
   check(getConnectTimeout()==timeout&&getReadTimeout()==timeout,"plazo configurado");check(!getInstanceFollowRedirects(),"sin redirección");check("POST".equals(getRequestMethod()),"POST");check("application/timestamp-query".equals(getRequestProperty("Content-Type")),"tipo consulta");
   if(mode.equals("lectura"))throw new SocketTimeoutException("TSA no responde");
   if(mode.equals("esperando-cuerpo")) return new InputStream() {
    @Override public int read() throws IOException { esperarCancelacion(); return -1; }
    @Override public int read(byte[] datos, int inicio, int longitud) throws IOException { return read(); }
   };
   if(mode.equals("grande"))return new ByteArrayInputStream(new byte[1024*1024+1]);
   try{return new ByteArrayInputStream(response(request.toByteArray()));}catch(Exception e){throw new IOException(e);}
  }
 }
 static void comprobarCancelacion(String fase, File original) throws Exception {
  mode = fase;
  esperando = new CountDownLatch(1);
  desconectada = new CountDownLatch(1);
  var consulta = consulta();
  File destino = new File("auditoria/" + fase + ".pdf");
  var executor = Executors.newSingleThreadExecutor();
  try {
   var resultado = executor.submit(() -> {
    try { SellarPdf.ejecutar(original,destino,null,true,false,"","",0,null,null,autoridad,consulta); }
    catch (IOException error) { return error.getMessage(); }
    return "";
   });
   check(esperando.await(5, TimeUnit.SECONDS), "la solicitud llega a " + fase);
   consulta.cancelar();
   check(resultado.get(2, TimeUnit.SECONDS).contains("Operación cancelada") && !destino.exists(),
    "cancelación desconecta " + fase + " y elimina el PDF parcial");
  } finally {
   consulta.cancelar();
   executor.shutdownNow();
   esperando = desconectada = null;
  }
 }
 static void verify(File file,int count)throws Exception {
  byte[] all=Files.readAllBytes(file.toPath());try(PDDocument doc=PDDocument.load(file)){
   check(doc.getSignatureDictionaries().size()==count,"número de sellos "+count);
   for(PDSignature sig:doc.getSignatureDictionaries()){
    check("ETSI.RFC3161".equals(sig.getSubFilter()),"subfilter RFC3161");check("DocTimeStamp".equals(sig.getCOSObject().getNameAsString(com.tom_roush.pdfbox.cos.COSName.TYPE)),"tipo DocTimeStamp");
    byte[] encoded=sig.getContents(all),signed=sig.getSignedContent(all);TimeStampToken token=new TimeStampToken(new CMSSignedData(encoded));
    token.validate(new JcaSimpleSignerInfoVerifierBuilder().setProvider(FirmasPdf.BC).build(certificate));
    check(Arrays.equals(token.getTimeStampInfo().getMessageImprintDigest(),MessageDigest.getInstance("SHA-256").digest(signed)),"digest ByteRange íntegro");
    Files.write(Path.of("auditoria/ultimo-token.tst"),token.getEncoded());Files.write(Path.of("auditoria/ultimo-contenido.bin"),signed);
   }
  }
 }
 public static void main(String[]args)throws Exception {
  URL.setURLStreamHandlerFactory(protocol->protocol.equals("https")?new URLStreamHandler(){protected URLConnection openConnection(URL u){check(autoridad.toString().equals(u.toString()),"URL TSA configurada");return new Mock(u);}}:null);
  KeyPairGenerator kp=KeyPairGenerator.getInstance("RSA");kp.initialize(2048);keys=kp.generateKeyPair();X500Name name=new X500Name("CN=TSA de prueba offline");
  var builder=new JcaX509v3CertificateBuilder(name,BigInteger.ONE,new Date(System.currentTimeMillis()-86400000),new Date(System.currentTimeMillis()+86400000),name,keys.getPublic());
  builder.addExtension(Extension.extendedKeyUsage,true,new ExtendedKeyUsage(KeyPurposeId.id_kp_timeStamping));builder.addExtension(Extension.keyUsage,true,new KeyUsage(KeyUsage.digitalSignature));builder.addExtension(Extension.basicConstraints,true,new BasicConstraints(false));
  certificate=builder.build(new JcaContentSignerBuilder("SHA256withRSA").build(keys.getPrivate()));
  try(PemWriter writer=new PemWriter(new FileWriter("auditoria/tsa.pem"))){writer.writeObject(new PemObject("CERTIFICATE",certificate.getEncoded()));}
  byte[] hash=MessageDigest.getInstance("SHA-256").digest("documento artificial".getBytes());var token=SellarPdf.tiempo(hash,autoridad,consulta());check(Arrays.equals(hash,token.getTimeStampInfo().getMessageImprintDigest()),"huella devuelta exacta");
  int before=calls;var cancelada = consulta(); cancelada.cancelar();
  try{SellarPdf.tiempo(hash,autoridad,cancelada);throw new AssertionError("No cancela");}catch(IOException ok){check(calls==before,"cancelación no consulta TSA");}
  for (String mal : List.of("http://autoridad.example/tsr", "https:///tsr", "https://usuario@autoridad.example/tsr",
    "https://autoridad.example/tsr#", "https://autoridad.example:65536/tsr", "https://autoridad.example/" + "a".repeat(300))) {
   try { SellarPdf.validarAutoridad(mal); throw new AssertionError("Acepta URL inválida"); }
   catch (IOException esperado) { check(true, "rechaza URL de ajuste inválida"); }
  }
  for(String s:new String[]{"nonce","hash","sin-cert","alterado","http","redirect","grande","tipo","lectura"})rejected(s);
  mode="ok";File original=new File("auditoria/base.pdf");try(PDDocument doc=new PDDocument()){doc.addPage(new PDPage());doc.save(original);}
  autoridad = SellarPdf.validarAutoridad("https://otra-autoridad.example:8443/sellos?perfil=pdf");
  comprobarCancelacion("esperando-cabeceras", original);
  comprobarCancelacion("esperando-cuerpo", original);
  mode="ok";
  File out=new File("auditoria/sello.pdf");SellarPdf.ejecutar(original,out,null,true,false,"","",0,null,null,autoridad,consulta());verify(out,1);
  var x509 = new JcaX509CertificateConverter().setProvider(FirmasPdf.BC).getCertificate(certificate);
  var identidad = new FirmasPdf.Identidad(keys.getPrivate(), new java.security.cert.X509Certificate[]{x509});
  byte[] contenido = "Contenido de la firma".getBytes(java.nio.charset.StandardCharsets.UTF_8);
  var firma = new CMSSignedData(SellarPdf.firmarCms(new ByteArrayInputStream(contenido),identidad,true,autoridad,consulta()));
  var firmante = firma.getSignerInfos().getSigners().iterator().next();
  var atributo = firmante.getUnsignedAttributes().get(org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers.id_aa_signatureTimeStampToken);
  var selloFirma = new TimeStampToken(org.bouncycastle.asn1.cms.ContentInfo.getInstance(atributo.getAttrValues().getObjectAt(0)));
  check(Arrays.equals(selloFirma.getTimeStampInfo().getMessageImprintDigest(),
    MessageDigest.getInstance("SHA-256").digest(firmante.getSignature())), "firma CMS sellada con la autoridad elegida");
  int consultas = calls;
  SellarPdf.firmarCms(new ByteArrayInputStream(contenido),identidad,false,null,consulta());
  check(calls == consultas, "firma sin sello no consulta la autoridad");
  byte[] source=Files.readAllBytes(original.toPath()),result=Files.readAllBytes(out.toPath());check(Arrays.equals(source,Arrays.copyOf(result,source.length)),"revisión incremental conserva original");
  File extra=new File("auditoria/sello-con-datos-posteriores.pdf");
  byte[] extendido=Arrays.copyOf(result,result.length+1);extendido[result.length]='\n';Files.write(extra.toPath(),extendido);
  try {FirmasPdf.comprobarSelloGuardado(extra,new AtomicBoolean());throw new AssertionError("El sello no cubre los bytes añadidos");}
  catch(IOException esperado){check(esperado.getMessage().contains("PDF completo"),"la validación final exige cobertura completa");}
  autoridad = PREDETERMINADA;
  File second=new File("auditoria/dos-sellos.pdf");SellarPdf.ejecutar(out,second,null,true,false,"","",0,null,null,autoridad,consulta());verify(second,2);
  check(Arrays.equals(result,Arrays.copyOf(Files.readAllBytes(second.toPath()),result.length)),"segunda revisión conserva primer sello");
  mode="http";File failure=new File("auditoria/fallo.pdf");try{SellarPdf.ejecutar(original,failure,null,true,false,"","",0,null,null,autoridad,consulta());throw new AssertionError("No rechaza fallo TSA");}catch(IOException ok){check(!failure.exists(),"fallo TSA elimina PDF parcial y no sustituye por fecha visible");}
  mode="ok";
  for(String line:Files.readAllLines(Path.of("auditoria/matriz-base.log"))) {
   String[] parts=line.split(" ");if(parts.length!=3)continue;String fixtureName=parts[0];boolean expected=parts[2].equals("True");File in=new File("auditoria/"+fixtureName+".pdf");int requests=calls;
   try {SellarPdf.ejecutar(in,new File("auditoria/"+fixtureName+"-sellada.pdf"),null,true,false,"","",0,null,null,autoridad,consulta());if(!expected)failures++;System.out.println((expected?"PASS":"FAIL")+" MATRIZ "+fixtureName+" aceptada consultasTSA="+(calls-requests));}
   catch(Exception e){if(expected||calls!=requests)failures++;System.out.println((!expected&&calls==requests?"PASS":"FAIL")+" MATRIZ "+fixtureName+" rechazada consultasTSA="+(calls-requests)+" "+e.getMessage());}
  }
  System.out.println("TOTAL CONTROLES "+checks+"; CASOS FALLIDOS "+failures);if(failures>0)System.exit(1);
 }
}
