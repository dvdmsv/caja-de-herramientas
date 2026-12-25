package io.github.dvdmsv.cajadeherramientas;

import android.app.ActivityManager;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.WebView;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Locale;

/** Datos de la compilación instalada y del entorno donde se ejecuta. */
@CapacitorPlugin(name = "Soporte")
public class SoportePlugin extends Plugin {
    @PluginMethod
    @SuppressWarnings("deprecation")  // La sobrecarga con banderas enteras también funciona desde Android 8.
    public void entorno(PluginCall call) {
        String version = BuildConfig.VERSION_NAME;
        long compilacion = BuildConfig.VERSION_CODE;
        try {
            PackageInfo paquete = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            version = paquete.versionName;
            compilacion = PackageInfoCompat.getLongVersionCode(paquete);
        } catch (PackageManager.NameNotFoundException ignorada) { }
        JSObject datos = new JSObject()
            .put("version", version)
            .put("compilacion", compilacion)
            .put("revision", BuildConfig.REVISION)
            .put("modelo", modelo())
            .put("android", Build.VERSION.RELEASE)
            .put("sdk", Build.VERSION.SDK_INT)
            .put("arquitectura", System.getProperty("os.arch", ""))
            .put("nucleos", Runtime.getRuntime().availableProcessors());
        PackageInfo webView = WebView.getCurrentWebViewPackage();
        if (webView != null) datos.put("webView", webView.versionName);
        ActivityManager actividad = getContext().getSystemService(ActivityManager.class);
        if (actividad != null) {
            ActivityManager.MemoryInfo memoria = new ActivityManager.MemoryInfo();
            actividad.getMemoryInfo(memoria);
            datos.put("memoriaMiB", memoria.totalMem / (1024 * 1024));
        }
        call.resolve(datos);
    }

    /** «OnePlus ONEPLUS A6003»; el número de serie y los identificadores no se piden. */
    private static String modelo() {
        String marca = Build.MANUFACTURER, modelo = Build.MODEL;
        return modelo.toLowerCase(Locale.ROOT).startsWith(marca.toLowerCase(Locale.ROOT)) ? modelo : marca + " " + modelo;
    }

    @PluginMethod
    public void cierre(PluginCall call) {
        call.resolve(Cierres.ultimo(getContext()));
    }

    /** La hoja de compartir con el informe como texto: quien lo recibe lo elige la persona. */
    @PluginMethod
    public void compartir(PluginCall call) {
        Intent envio = new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, "Informe de fallos")
            .putExtra(Intent.EXTRA_TEXT, call.getString("texto", ""));
        try {
            getActivity().startActivity(Intent.createChooser(envio, null));
            call.resolve();
        } catch (RuntimeException e) { call.reject("No se ha podido compartir el informe.", e); }
    }
}
