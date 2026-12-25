package io.github.dvdmsv.cajadeherramientas;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.net.URI;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name="Ghostscript")
public class GhostscriptPlugin extends Plugin {
    private static final int RECIBIENDO = 0;
    private static final int EJECUTANDO = 1;
    private static final int TERMINADO = 2;
    private volatile String aliasElegido;
    @Override public void load() {com.tom_roush.pdfbox.android.PDFBoxResourceLoader.init(getContext());}
    @PluginMethod public void elegirCertificado(PluginCall call) {
        getActivity().runOnUiThread(()->android.security.KeyChain.choosePrivateKeyAlias(getActivity(),alias->{
            if(alias==null){call.reject("Has cerrado el selector de certificados.","CANCELADO");return;}
            executor.execute(()->{
                try {
                    java.security.cert.X509Certificate[] chain=android.security.KeyChain.getCertificateChain(getContext(),alias);
                    if(chain==null||chain.length==0)throw new IOException("No se ha podido leer el certificado elegido.");
                    aliasElegido=alias;JSObject result=new JSObject();result.put("certificado",Base64.encodeToString(chain[0].getEncoded(),Base64.NO_WRAP));call.resolve(result);
                }catch(Exception e){call.reject(e.getMessage());}
            });
        },new String[]{"RSA","EC","DSA"},null,null,-1,null));
    }
    private FirmasPdf.Identidad identidad(PluginCall call) throws Exception {
        String publico=call.getString("certificado_publico","");
        if(!publico.isEmpty()) {
            if(aliasElegido==null)throw new IOException("Selecciona de nuevo el certificado de Android.");
            java.security.cert.X509Certificate[] chain=android.security.KeyChain.getCertificateChain(getContext(),aliasElegido);
            java.security.PrivateKey key=android.security.KeyChain.getPrivateKey(getContext(),aliasElegido);
            if(chain==null||chain.length==0||key==null||!java.security.MessageDigest.isEqual(chain[0].getEncoded(),Base64.decode(publico,Base64.NO_WRAP)))throw new IOException("El certificado elegido ha cambiado. Selecciónalo de nuevo.");
            return new FirmasPdf.Identidad(key,chain);
        }
        String p12=call.getString("certificado","");
        if(p12.length()>350000)throw new IOException("El certificado supera 256 KB.");
        return FirmasPdf.abrir(Base64.decode(p12,Base64.NO_WRAP),call.getString("contrasena","").toCharArray());
    }
    @PluginMethod public void certificado(PluginCall call) {
        executor.execute(()->{
            try {
                String publico=call.getString("certificado_publico","");
                java.security.cert.X509Certificate cert;
                if(!publico.isEmpty()) {
                    if(publico.length()>350000)throw new IOException("El certificado supera 256 KB.");
                    cert=(java.security.cert.X509Certificate)java.security.cert.CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(Base64.decode(publico,Base64.NO_WRAP)));
                }else cert=identidad(call).cadena[0];
                call.resolve(new JSObject(FirmasPdf.certificado(cert).toString()));
            }catch(Exception e){call.reject("No se ha podido leer el certificado. Comprueba el archivo y la contraseña.");}
        });
    }
    @PluginMethod public void firmas(PluginCall call) {operacionFirma(call,"inspeccionar");}
    @PluginMethod public void firmar(PluginCall call) {operacionFirma(call,"firmar");}
    @PluginMethod public void tiempo(PluginCall call) {operacionFirma(call,"tiempo");}
    @PluginMethod public synchronized void autoridadTiempo(PluginCall call) { call.resolve(preferenciaTiempo()); }
    @PluginMethod public synchronized void guardarAutoridadTiempo(PluginCall call) {
        String propuesta = call.getString("url");
        if (propuesta == null) {
            call.reject("Introduce una URL o restablece la autoridad predeterminada.");
            return;
        }
        try {
            String url = propuesta.isEmpty() ? null : SellarPdf.validarAutoridad(propuesta).toASCIIString();
            var ajustes = ajustesTiempo();
            String anterior = ajustes.getString("url", null);
            if (!ajustes.edit().putString("url", url).commit()) {
                ajustes.edit().putString("url", anterior).apply();
                throw new IOException("No se ha podido guardar la autoridad de sellado.");
            }
            call.resolve(preferenciaTiempo());
        } catch (IOException error) {
            call.reject(error.getMessage());
        }
    }

    private SharedPreferences ajustesTiempo() {
        return getContext().getSharedPreferences("autoridad-tiempo", Context.MODE_PRIVATE);
    }

    private JSObject preferenciaTiempo() {
        String url = ajustesTiempo().getString("url", null);
        return new JSObject().put("predeterminada", BuildConfig.TSA_URL)
            .put("personalizada", url == null ? org.json.JSONObject.NULL : url);
    }

    private synchronized URI autoridadConfigurada() {
        return URI.create(ajustesTiempo().getString("url", BuildConfig.TSA_URL));
    }

    @PluginMethod public void metadatos(PluginCall call) {operacionFirma(call,"metadatos");}
    @PluginMethod public void office(PluginCall call) {operacionFirma(call,"office");}
    private void operacionFirma(PluginCall call, String modo) {
        ejecutarTrabajo(call, trabajo -> {
            File entrada = new File(trabajo.dir, "entrada.pdf");
            File salida = new File(trabajo.dir, "salida.pdf");
            if (modo.equals("office")) {
                MotorOffice.convertir(getContext(), trabajo.dir, call.getString("extension", ""), trabajo.cancelado);
                return new JSObject().put("size", salida.length());
            }
            if (modo.equals("metadatos")) {
                File librerias = new File(getContext().getApplicationInfo().nativeLibraryDir);
                JSObject ajustes = call.getObject("ajustes", new JSObject());
                return new JSObject(MotorMetadatos.ejecutar(librerias, trabajo.dir, ajustes, trabajo.cancelado).toString());
            }
            if (modo.equals("inspeccionar")) {
                return new JSObject().put("firmas", FirmasPdf.inspeccionar(entrada, trabajo.cancelado));
            }

            boolean sello = modo.equals("tiempo");
            boolean conTiempo = call.getBoolean("sello_tiempo", false);
            URI autoridad = sello || conTiempo ? autoridadConfigurada() : null;
            FirmasPdf.Identidad llave = sello ? null : identidad(call);
            String motivo = call.getString("motivo", "");
            String lugar = call.getString("lugar", "");
            if (motivo.length() > 120 || lugar.length() > 120) {
                throw new IOException("El motivo y el lugar admiten hasta 120 caracteres.");
            }
            float[] rectangulo = null;
            byte[] png = null;
            JSArray coordenadas = call.getArray("recuadro");
            if (coordenadas != null) {
                if (coordenadas.length() != 4) throw new IOException("El recuadro no es válido.");
                rectangulo = new float[4];
                for (int i = 0; i < rectangulo.length; i++) {
                    rectangulo[i] = (float) coordenadas.getDouble(i);
                }
                String apariencia = call.getString("apariencia", "");
                if (apariencia.length() > 14 * 1024 * 1024) throw new IOException("La apariencia es demasiado grande.");
                png = Base64.decode(apariencia, Base64.NO_WRAP);
            }
            SellarPdf.ejecutar(entrada, salida, llave, sello, conTiempo, motivo, lugar,
                call.getInt("pagina", 1) - 1, rectangulo, png, autoridad, trabajo.tiempo);
            return new JSObject().put("size", salida.length());
        });
    }
    private static class Trabajo {
        final File dir;
        final long limiteEntrada;
        final AtomicBoolean cancelado=new AtomicBoolean();
        final SellarPdf.ConexionTiempo tiempo = new SellarPdf.ConexionTiempo(cancelado);
        int estado = RECIBIENDO;
        Trabajo(File dir, long limiteEntrada){this.dir=dir;this.limiteEntrada=limiteEntrada;}
    }
    private final Map<String,Trabajo> trabajos=new ConcurrentHashMap<>();
    private final ExecutorService executor=Executors.newSingleThreadExecutor();
    private Trabajo obtener(PluginCall call) throws IOException {
        Trabajo t=trabajos.get(call.getString("id",""));
        if(t==null || t.cancelado.get())throw new IOException("La operación ya ha terminado o se ha cancelado.");
        return t;
    }
    @PluginMethod public synchronized void crear(PluginCall call) {
        if(!trabajos.isEmpty()){call.reject("Espera a que termine la operación actual.");return;}
        String id=UUID.randomUUID().toString();
        File root=new File(getContext().getCacheDir(),"ghostscript");
        // Una sesión anterior interrumpida no debe acumular documentos.
        MotorGhostscript.borrar(root);
        File dir=new File(root,id);
        if(!dir.mkdirs()){call.reject("No se ha podido reservar espacio temporal.");return;}
        String preparada = call.getString("entradaPreparada", "");
        long limiteEntrada = "grises".equals(preparada) || "linearizar".equals(preparada)
            ? MotorGhostscript.MAX_SALIDA : MotorGhostscript.MAX_ENTRADA;
        trabajos.put(id,new Trabajo(dir, limiteEntrada));
        JSObject result=new JSObject();result.put("id",id);call.resolve(result);
    }
    @PluginMethod public void escribir(PluginCall call) {
        try {
            Trabajo t=obtener(call);
            synchronized(t) {
                if(t.estado!=RECIBIENDO || t.cancelado.get())throw new IOException("La entrada ya está cerrada.");
                String data=call.getString("data","");
                if(data.length()>710000)throw new IOException("El bloque es demasiado grande.");
                byte[] bytes=Base64.decode(data,Base64.NO_WRAP);
                File file=new File(t.dir,"entrada.pdf");
                if(bytes.length>512*1024 || file.length()+bytes.length>t.limiteEntrada)
                    throw new IOException("El PDF supera " + t.limiteEntrada / (1024 * 1024) + " MB.");
                try(OutputStream out=new FileOutputStream(file,true)){out.write(bytes);}
            }
            call.resolve();
        } catch(Exception e){call.reject(e.getMessage());}
    }
    @PluginMethod public void grises(PluginCall call) { ejecutar(call, "grises"); }
    @PluginMethod public void linearizar(PluginCall call) { ejecutar(call, "web"); }
    @PluginMethod public void reconstruir(PluginCall call) { ejecutar(call, "reconstruir"); }
    @PluginMethod public void pdfa(PluginCall call) {
        String perfil=call.getString("perfil","2b");
        if(!perfil.equals("1b")&&!perfil.equals("2b")){call.reject("Perfil PDF/A no válido.");return;}
        ejecutar(call,perfil.equals("1b")?"pdfa1":"pdfa2");
    }
    private void ejecutar(PluginCall call, String modo) {
        ejecutarTrabajo(call, t -> {
                if(modo.startsWith("pdfa")) {
                    try(InputStream in=getContext().getAssets().open("public/assets/pdfa/srgb.icc");OutputStream out=new FileOutputStream(new File(t.dir,"srgb.icc"))) {
                        byte[] bytes=new byte[8192];int n;while((n=in.read(bytes))!=-1)out.write(bytes,0,n);
                    }
                    String path=new File(t.dir,"srgb.icc").getAbsolutePath().replace("\\","\\\\").replace("(","\\(").replace(")","\\)");
                    String ps="%!\n[/_objdef {icc} /type /stream /OBJ pdfmark\n[{icc} << /N 3 >> /PUT pdfmark\n[{icc} ("+path+") (r) file /PUT pdfmark\n[/_objdef {intent} /type /dict /OBJ pdfmark\n[{intent} << /Type /OutputIntent /S /GTS_PDFA1 /DestOutputProfile {icc} /OutputConditionIdentifier (sRGB) >> /PUT pdfmark\n[{Catalog} << /OutputIntents [ {intent} ] >> /PUT pdfmark\n";
                    try(OutputStream out=new FileOutputStream(new File(t.dir,"pdfa.ps"))){out.write(ps.getBytes(java.nio.charset.StandardCharsets.UTF_8));}
                }
                MotorGhostscript.convertir(new File(getContext().getApplicationInfo().nativeLibraryDir),t.dir,t.cancelado,modo);
                return new JSObject().put("size",new File(t.dir,"salida.pdf").length());
        });
    }

    @FunctionalInterface
    private interface Operacion {
        JSObject ejecutar(Trabajo trabajo) throws Exception;
    }

    private void ejecutarTrabajo(PluginCall call, Operacion operacion) {
        String id = call.getString("id", "");
        final Trabajo trabajo;
        try {
            trabajo = obtener(call);
            synchronized (trabajo) {
                if (trabajo.estado != RECIBIENDO || trabajo.cancelado.get()) throw new IOException("La entrada ya está cerrada.");
                trabajo.estado = EJECUTANDO;
            }
        } catch (IOException error) {
            call.reject(error.getMessage());
            return;
        }
        try {
            executor.execute(() -> {
                JSObject resultado = null;
                Throwable fallo = null;
                try {
                    if (!trabajo.cancelado.get()) resultado = operacion.ejecutar(trabajo);
                } catch (Throwable error) {
                    fallo = error;
                }
                // La promesa del motor avisa cuando ya se puede empezar otro trabajo.
                synchronized (trabajo) {
                    trabajo.estado = TERMINADO;
                    if (trabajo.cancelado.get() || fallo != null) descartar(id, trabajo);
                    if (trabajo.cancelado.get()) call.reject("Operación cancelada.", "CANCELADO");
                    else if (fallo != null) {
                        call.reject(fallo.getMessage() == null ? "El motor no ha podido terminar." : fallo.getMessage(),
                            null, null, Rastro.datos(fallo));
                    }
                    else call.resolve(resultado);
                }
            });
        } catch (RejectedExecutionException error) {
            synchronized (trabajo) { descartar(id, trabajo); }
            call.reject("El motor se ha cerrado.", error);
        }
    }

    private void descartar(String id, Trabajo trabajo) {
        MotorGhostscript.borrar(trabajo.dir);
        trabajos.remove(id, trabajo);
    }
    @PluginMethod public void leer(PluginCall call) {
        try {
            Trabajo t=obtener(call);
            synchronized(t){
                if(t.estado!=TERMINADO || t.cancelado.get())throw new IOException("El resultado no está disponible.");
                int offset=call.getInt("offset",-1);
                try(RandomAccessFile file=new RandomAccessFile(new File(t.dir,"salida.pdf"),"r")) {
                    if(offset<0 || offset>=file.length())throw new IOException("La posición no es válida.");
                    byte[] bytes=new byte[(int)Math.min(512*1024,file.length()-offset)];file.seek(offset);file.readFully(bytes);
                    JSObject result=new JSObject();result.put("data",Base64.encodeToString(bytes,Base64.NO_WRAP));call.resolve(result);
                }
            }
        }catch(Exception e){call.reject(e.getMessage());}
    }
    @PluginMethod public void liberar(PluginCall call) {
        String id = call.getString("id", "");
        Trabajo t = trabajos.get(id);
        if (t != null) {
            synchronized (t) {
                t.cancelado.set(true);
                if (t.estado != EJECUTANDO) descartar(id, t);
            }
            t.tiempo.cancelar();
        }
        call.resolve();
    }
    @Override protected void handleOnDestroy() {
        for (Trabajo t : trabajos.values()) {
            synchronized (t) {
                t.cancelado.set(true);
                if (t.estado != EJECUTANDO) MotorGhostscript.borrar(t.dir);
            }
            t.tiempo.cancelar();
        }
        trabajos.clear();executor.shutdown();
    }
}
