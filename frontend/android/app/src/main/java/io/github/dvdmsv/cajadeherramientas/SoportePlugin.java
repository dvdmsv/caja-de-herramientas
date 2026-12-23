package io.github.dvdmsv.cajadeherramientas;

import android.app.ActivityManager;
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
}
