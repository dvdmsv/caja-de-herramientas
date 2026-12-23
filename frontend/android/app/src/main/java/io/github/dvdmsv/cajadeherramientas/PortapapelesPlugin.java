package io.github.dvdmsv.cajadeherramientas;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.view.ViewTreeObserver;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.UUID;

@CapacitorPlugin(name = "Portapapeles")
public final class PortapapelesPlugin extends Plugin {
    private static final long DURACION = 30_000L;
    private static final String MARCA = "io.github.dvdmsv.cajadeherramientas.secreto";
    private static final String SENSIBLE = "android.content.extra.IS_SENSITIVE";
    private final Handler reloj = new Handler(Looper.getMainLooper());
    private String pendiente;
    private long vence;
    private final Runnable limpiar = this::limpiarVencido;
    private final ViewTreeObserver.OnWindowFocusChangeListener alEnfocar = enfocada -> {
        if (enfocada) limpiarVencido();
    };

    @Override public void load() {
        getActivity().runOnUiThread(() -> getActivity().getWindow().getDecorView()
            .getViewTreeObserver().addOnWindowFocusChangeListener(alEnfocar));
    }

    @PluginMethod
    public void copiarSecreto(PluginCall call) {
        String secreto = call.getString("texto");
        if (secreto == null) { call.reject("No hay ningún secreto que copiar."); return; }
        getActivity().runOnUiThread(() -> {
            try {
                ClipboardManager portapapeles = getContext().getSystemService(ClipboardManager.class);
                if (portapapeles == null) throw new IllegalStateException("Portapapeles no disponible.");
                ClipData copia = ClipData.newPlainText("Bóveda", secreto);
                String marca = UUID.randomUUID().toString();
                PersistableBundle datos = new PersistableBundle();
                datos.putBoolean(SENSIBLE, true);
                datos.putString(MARCA, marca);
                copia.getDescription().setExtras(datos);
                portapapeles.setPrimaryClip(copia);
                pendiente = marca;
                vence = SystemClock.elapsedRealtime() + DURACION;
                reloj.removeCallbacks(limpiar);
                reloj.postDelayed(limpiar, DURACION);
                call.resolve();
            } catch (Exception e) { call.reject("No se ha podido copiar el secreto.", e); }
        });
    }

    private void limpiarVencido() {
        if (pendiente == null || SystemClock.elapsedRealtime() < vence || !getActivity().hasWindowFocus()) return;
        try {
            ClipboardManager portapapeles = getContext().getSystemService(ClipboardManager.class);
            if (portapapeles == null) return;
            ClipDescription actual = portapapeles.getPrimaryClipDescription();
            PersistableBundle datos = actual == null ? null : actual.getExtras();
            // Una copia posterior, aunque tenga el mismo texto, pertenece a quien la puso.
            if (datos != null && pendiente.equals(datos.getString(MARCA))) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) portapapeles.clearPrimaryClip();
                else portapapeles.setPrimaryClip(ClipData.newPlainText("", ""));
            }
        } catch (SecurityException e) {
            // El sistema puede retirar el permiso de lectura al cambiar de foco.
            return;
        }
        pendiente = null;
    }

    @Override protected void handleOnDestroy() {
        reloj.removeCallbacks(limpiar);
        ViewTreeObserver observador = getActivity().getWindow().getDecorView().getViewTreeObserver();
        if (observador.isAlive()) observador.removeOnWindowFocusChangeListener(alEnfocar);
    }
}
