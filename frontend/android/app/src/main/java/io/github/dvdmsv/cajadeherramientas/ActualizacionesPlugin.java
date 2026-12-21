package io.github.dvdmsv.cajadeherramientas;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Actualizaciones")
public class ActualizacionesPlugin extends Plugin {
    private static final String REPOSITORIO = "https://github.com/dvdmsv/caja-de-herramientas/releases";
    private static final String GOOGLE_PLAY = "com.android.vending";

    @SuppressWarnings("deprecation")  // API de Android 8 a 10.
    private boolean deGooglePlay() {
        String paquete = getContext().getPackageName();
        PackageManager gestor = getContext().getPackageManager();
        try {
            String instalador = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? gestor.getInstallSourceInfo(paquete).getInstallingPackageName()
                : gestor.getInstallerPackageName(paquete);
            return GOOGLE_PLAY.equals(instalador);
        } catch (PackageManager.NameNotFoundException | IllegalArgumentException ignorada) {
            return false;
        }
    }

    private String abiPublicada() {
        String[] compatibles = Process.is64Bit() ? Build.SUPPORTED_64_BIT_ABIS : Build.SUPPORTED_32_BIT_ABIS;
        if (compatibles.length == 0) return null;
        String abi = compatibles[0];
        return "arm64-v8a".equals(abi) || "armeabi-v7a".equals(abi) ? abi : null;
    }

    @PluginMethod
    public void canal(PluginCall call) {
        call.resolve(new JSObject().put("tipo", deGooglePlay() ? "play" : "apk").put("abi", abiPublicada()));
    }

    @PluginMethod
    public void abrirTienda(PluginCall call) {
        String destino = "details?id=" + getContext().getPackageName();
        try {
            Intent tienda = new Intent(Intent.ACTION_VIEW, Uri.parse("market://" + destino));
            tienda.setPackage(GOOGLE_PLAY);
            getActivity().startActivity(tienda);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            abrir(call, "https://play.google.com/store/apps/" + destino);
        }
    }

    @PluginMethod
    public void abrirPublicacion(PluginCall call) {
        String version = call.getString("version", "");
        if (!version.matches("[0-9]{1,5}\\.[0-9]{1,2}\\.[0-9]{1,2}")) {
            call.reject("La versión de Android no es válida.");
            return;
        }
        String etiqueta = "android-v" + version;
        String abi = abiPublicada();
        if (Boolean.TRUE.equals(call.getBoolean("apk")) && !deGooglePlay() && abi != null) {
            abrir(call, REPOSITORIO + "/download/" + etiqueta + "/CajaDeHerramientas-" + version + "-" + abi + ".apk");
        } else {
            abrir(call, REPOSITORIO + "/tag/" + etiqueta);
        }
    }

    private void abrir(PluginCall call, String destino) {
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(destino)));
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Hace falta un navegador para abrir esta versión de Android.", e);
        }
    }
}
