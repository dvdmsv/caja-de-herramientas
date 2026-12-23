package io.github.dvdmsv.cajadeherramientas;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.print.PdfDeImpresion;
import android.print.PrintAttributes;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Map;

/**
 * HTML a PDF con el motor de impresión del WebView, que maqueta como un navegador:
 * columnas, `flex`, `grid` y cajas de margen de `@page`. MuPDF no entiende nada de eso.
 *
 * El documento viene de fuera, así que se abre en un WebView aparte sin
 * JavaScript, sin archivos y sin red: sólo ve lo que trae incrustado.
 */
@CapacitorPlugin(name = "HtmlPdf")
public class HtmlPdfPlugin extends Plugin {
    /** Desde aquí Chromium escribe los pies y cabeceras de `@page`. */
    private static final int VERSION_MINIMA = 131;
    private static final long PLAZO_MS = 120_000;
    private static final String NO_DISPONIBLE = "HTML_NO_DISPONIBLE";

    /**
     * Dirección inventada con la que se pide el documento, y que contesta el propio
     * plugin. `loadDataWithBaseURL` parecía lo natural, pero con más de 20 MB —unas
     * cuantas fotos incrustadas— carga una página en blanco sin dar error.
     */
    private static final String DIRECCION = "https://documento.invalid/";
    private static final String SOLO_INCRUSTADO =
        "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; form-action 'none'";

    private Conversion actual;

    @PluginMethod
    public void convertir(PluginCall call) {
        if (versionDelWebView() < VERSION_MINIMA) {
            call.reject("El WebView de este teléfono no puede maquetar el documento.", NO_DISPONIBLE);
            return;
        }
        getBridge().execute(() -> {
            try {
                File carpeta = new File(getContext().getCacheDir(), "exportaciones").getCanonicalFile();
                File origen = new File(Uri.parse(call.getString("ruta", "")).getPath()).getCanonicalFile();
                if (!carpeta.equals(origen.getParentFile()) || !origen.isFile()) throw new IOException("Origen no válido.");
                byte[] html = Files.readAllBytes(origen.toPath());
                File destino = new File(carpeta, origen.getName() + ".pdf");
                PrintAttributes atributos = new PrintAttributes.Builder()
                    .setMediaSize(new PrintAttributes.MediaSize("caja", "caja", milesimas(call, "ancho"), milesimas(call, "alto")))
                    .setResolution(new PrintAttributes.Resolution("caja", "caja", 300, 300))
                    // El margen va en `@page`; aquí se sumaría al suyo.
                    .setMinMargins(PrintAttributes.Margins.NO_MARGINS).build();
                getActivity().runOnUiThread(() -> {
                    if (actual != null) actual.terminar("sustituida");
                    actual = new Conversion(call, destino, atributos);
                    actual.empezar(html);
                });
            } catch (IOException | RuntimeException e) {
                call.reject("No se ha podido maquetar el documento.", NO_DISPONIBLE, e);
            }
        });
    }

    @PluginMethod
    public void cancelar(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (actual != null) actual.terminar("cancelada");
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (actual != null) actual.terminar("cerrada");
    }

    private static int milesimas(PluginCall call, String lado) {
        Double mm = call.getDouble(lado);
        if (mm == null || mm < 50 || mm > 1000) throw new IllegalArgumentException("Tamaño de página no válido.");
        return (int) Math.round(mm / 25.4 * 1000);
    }

    private static int versionDelWebView() {
        PackageInfo paquete = WebView.getCurrentWebViewPackage();
        try { return paquete == null ? 0 : Integer.parseInt(paquete.versionName.split("\\.")[0]); }
        catch (NumberFormatException e) { return 0; }
    }

    /** Una conversión, siempre en el hilo de la interfaz. */
    private final class Conversion extends WebViewClient implements PdfDeImpresion.Aviso {
        private final PluginCall call;
        private final File destino;
        private final PrintAttributes atributos;
        private final CancellationSignal cancelar = new CancellationSignal();
        private final Handler reloj = new Handler(Looper.getMainLooper());
        private volatile byte[] html;
        private WebView vista;
        private ParcelFileDescriptor salida;
        private boolean cargada;

        Conversion(PluginCall call, File destino, PrintAttributes atributos) {
            this.call = call;
            this.destino = destino;
            this.atributos = atributos;
        }

        void empezar(byte[] html) {
            this.html = html;
            vista = new WebView(enClaro(getContext()));
            WebSettings ajustes = vista.getSettings();
            ajustes.setJavaScriptEnabled(false);
            ajustes.setBlockNetworkLoads(true);
            ajustes.setAllowFileAccess(false);
            ajustes.setAllowContentAccess(false);
            // La letra ampliada del sistema es para leer la pantalla, no para el documento.
            ajustes.setTextZoom(100);
            // La letra de un documento que no elige ninguna, como en la Web y Windows.
            ajustes.setStandardFontFamily("serif");
            vista.setWebViewClient(this);
            reloj.postDelayed(() -> terminar("plazo"), PLAZO_MS);
            vista.loadUrl(DIRECCION);
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest peticion) {
            if ("data".equals(peticion.getUrl().getScheme())) return null;
            byte[] datos = peticion.isForMainFrame() && html != null ? html : new byte[0];
            return new WebResourceResponse("text/html", "utf-8", 200, "OK",
                Map.of("Content-Security-Policy", SOLO_INCRUSTADO), new ByteArrayInputStream(datos));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest peticion) { return true; }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detalle) {
            terminar("memoria");
            return true;
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest peticion, WebResourceError error) {
            if (peticion.isForMainFrame()) terminar("carga " + error.getErrorCode());
        }

        @Override
        public void onPageFinished(WebView v, String url) {
            if (cargada || vista == null) return;
            cargada = true;
            try {
                salida = ParcelFileDescriptor.open(destino, ParcelFileDescriptor.MODE_READ_WRITE
                    | ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE);
                PdfDeImpresion.escribir(v.createPrintDocumentAdapter("documento"), atributos, salida, cancelar, this);
            } catch (IOException | RuntimeException | LinkageError e) { terminar(e.toString()); }
        }

        @Override
        public void terminado() {
            if (vista == null) return;
            soltar();
            call.resolve(new JSObject().put("ruta", Uri.fromFile(destino).toString()));
        }

        @Override
        public void fallo(String motivo) { terminar(motivo); }

        void terminar(String motivo) {
            if (vista == null) return;
            cancelar.cancel();
            soltar();
            destino.delete();
            call.reject("No se ha podido maquetar el documento: " + motivo, NO_DISPONIBLE);
        }

        private void soltar() {
            reloj.removeCallbacksAndMessages(null);
            WebView cerrada = vista;
            vista = null;
            html = null;
            actual = null;
            try { if (salida != null) salida.close(); } catch (IOException ignorada) { /* Ya se ha leído o se descarta. */ }
            // Fuera del aviso que lo ha llamado: el WebView aún está dentro de él.
            reloj.post(cerrada::destroy);
        }
    }

    /** Sin el tema oscuro del teléfono, o `prefers-color-scheme` cambiaría los colores del papel. */
    private static Context enClaro(Context contexto) {
        Configuration configuracion = new Configuration(contexto.getResources().getConfiguration());
        configuracion.uiMode = (configuracion.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | Configuration.UI_MODE_NIGHT_NO;
        configuracion.fontScale = 1;
        return contexto.createConfigurationContext(configuracion);
    }
}
