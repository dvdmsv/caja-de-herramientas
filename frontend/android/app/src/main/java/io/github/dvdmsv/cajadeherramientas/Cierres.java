package io.github.dvdmsv.cajadeherramientas;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.text.TextUtils;
import com.getcapacitor.JSObject;
import java.util.Arrays;

/**
 * Cómo acabó la aplicación la vez anterior, para el aviso de cierre inesperado.
 *
 * Desde Android 11 lo dice el sistema; de su informe sólo se mira el motivo, ni la
 * descripción ni la traza, que pueden llevar datos. En Android 8 a 10 sólo se
 * sabe de los errores de Java, que se apuntan al ocurrir. Todo queda en el
 * teléfono: `core/registro-soporte.ts` lo suma al informe que la persona puede enviar.
 */
final class Cierres {
    private static final String AJUSTES = "cierres", VISTO = "visto", TIPO = "tipo", PUNTOS = "puntos";
    private static boolean vigilando;

    private static SharedPreferences ajustes(Context contexto) {
        return contexto.getSharedPreferences(AJUSTES, Context.MODE_PRIVATE);
    }

    static synchronized void vigilar(Context contexto) {
        if (vigilando) return;
        vigilando = true;
        Context aplicacion = contexto.getApplicationContext();
        Thread.UncaughtExceptionHandler anterior = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((hilo, error) -> {
            try {
                Rastro rastro = Rastro.de(error);
                // `commit` y no `apply`: el proceso está a punto de morir.
                ajustes(aplicacion).edit().putString(TIPO, rastro.tipo)
                    .putString(PUNTOS, TextUtils.join("\n", rastro.puntos)).commit();
            } catch (Throwable ignorado) { /* Que apuntarlo no tape el error de verdad. */ }
            if (anterior != null) anterior.uncaughtException(hilo, error);
        });
    }

    /** Se contesta una sola vez por cierre. */
    static synchronized JSObject ultimo(Context contexto) {
        SharedPreferences ajustes = ajustes(contexto);
        String tipo = ajustes.getString(TIPO, null);
        String puntos = ajustes.getString(PUNTOS, "");
        long visto = ajustes.getLong(VISTO, 0);
        String motivo = tipo != null ? "error" : null;
        if (Build.VERSION.SDK_INT >= 30 && visto > 0 && motivo == null) motivo = segunElSistema(contexto, visto);
        ajustes.edit().remove(TIPO).remove(PUNTOS).putLong(VISTO, System.currentTimeMillis()).apply();
        JSObject cierre = new JSObject();
        if (motivo == null) return cierre;
        cierre.put("cierre", "aplicacion").put("motivo", motivo);
        if (tipo != null) {
            cierre.put("causa", new Rastro(tipo, Arrays.asList(puntos.split("\n"))).json());
        }
        return cierre;
    }

    @androidx.annotation.RequiresApi(30)
    private static String segunElSistema(Context contexto, long visto) {
        ActivityManager actividad = contexto.getSystemService(ActivityManager.class);
        if (actividad == null) return null;
        for (ApplicationExitInfo salida : actividad.getHistoricalProcessExitReasons(contexto.getPackageName(), 0, 10)) {
            // Office va en su proceso y se cierra a propósito; sus fallos ya los cuenta la conversión.
            if (salida.getTimestamp() <= visto || !contexto.getPackageName().equals(salida.getProcessName())) continue;
            return motivo(salida.getReason(), salida.getImportance());
        }
        return null;
    }

    /** Quedarse sin memoria en segundo plano es lo normal en Android, no un fallo. */
    static String motivo(int razon, int importancia) {
        switch (razon) {
            case ApplicationExitInfo.REASON_CRASH:
            case ApplicationExitInfo.REASON_CRASH_NATIVE:
                return "error";
            case ApplicationExitInfo.REASON_ANR:
                return "bloqueo";
            case ApplicationExitInfo.REASON_LOW_MEMORY:
                return importancia <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ? "memoria" : null;
            default:
                return null;
        }
    }
}
