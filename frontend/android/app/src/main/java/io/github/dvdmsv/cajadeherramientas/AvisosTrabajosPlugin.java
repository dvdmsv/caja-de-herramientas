package io.github.dvdmsv.cajadeherramientas;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "AvisosTrabajos", permissions = {
    @Permission(alias = "notificaciones", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class AvisosTrabajosPlugin extends Plugin {
    private static final String CANAL = "trabajos";
    private static final String ABRIR_TRABAJOS = "io.github.dvdmsv.cajadeherramientas.ABRIR_TRABAJOS";
    private boolean activa = true;

    private NotificationManager notificaciones() {
        return getContext().getSystemService(NotificationManager.class);
    }

    @Override
    public void load() {
        recogerApertura(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        recogerApertura(intent);
    }

    @Override
    protected void handleOnResume() {
        activa = true;
    }

    @Override
    protected void handleOnPause() {
        activa = false;
    }

    private void recogerApertura(Intent intent) {
        if (intent != null && ABRIR_TRABAJOS.equals(intent.getAction())) {
            intent.setAction(null);
            notifyListeners("abrirTrabajos", new JSObject(), true);
        }
    }

    @PluginMethod
    public void permiso(PluginCall call) {
        NotificationManager gestor = notificaciones();
        NotificationChannel canal = gestor.getNotificationChannel(CANAL);
        boolean permitido = gestor.areNotificationsEnabled()
            && (canal == null || canal.getImportance() != NotificationManager.IMPORTANCE_NONE);
        call.resolve(new JSObject().put("permitido", permitido));
    }

    @PluginMethod
    public void pedirPermiso(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notificaciones") != PermissionState.GRANTED) {
            requestPermissionForAlias("notificaciones", call, "permisoRespondido");
        } else {
            permiso(call);
        }
    }

    @PermissionCallback
    private void permisoRespondido(PluginCall call) {
        permiso(call);
    }

    @PluginMethod
    public void abrirAjustes(PluginCall call) {
        Intent destino = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        try {
            getActivity().startActivity(destino);
            call.resolve();
        } catch (Exception error) {
            call.reject("No se han podido abrir los ajustes de notificaciones.", error);
        }
    }

    @PluginMethod
    public void avisar(PluginCall call) {
        String id = call.getString("id", "");
        String titulo = call.getString("titulo", "");
        String cuerpo = call.getString("cuerpo", "");
        getActivity().runOnUiThread(() -> {
            if (activa && getActivity().hasWindowFocus() || !notificaciones().areNotificationsEnabled()) {
                call.resolve();
                return;
            }
            NotificationManager gestor = notificaciones();
            gestor.createNotificationChannel(new NotificationChannel(CANAL, getContext().getString(R.string.canal_trabajos),
                NotificationManager.IMPORTANCE_DEFAULT));
            Intent destino = new Intent(getContext(), MainActivity.class).setAction(ABRIR_TRABAJOS)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent abrir = PendingIntent.getActivity(getContext(), 0, destino, PendingIntent.FLAG_IMMUTABLE);
            Notification aviso = new NotificationCompat.Builder(getContext(), CANAL)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(titulo)
                .setContentText(cuerpo)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(cuerpo))
                .setContentIntent(abrir)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .build();
            try {
                gestor.notify(id, 1, aviso);
                call.resolve();
            } catch (SecurityException error) {
                call.reject("Android desactivó el permiso de notificaciones.", error);
            }
        });
    }
}
