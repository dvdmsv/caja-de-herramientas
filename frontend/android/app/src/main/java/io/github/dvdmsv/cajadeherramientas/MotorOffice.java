package io.github.dvdmsv.cajadeherramientas;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;

import java.io.File;
import java.io.IOException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;

final class MotorOffice {
    static final int INICIAR = 1;
    static final int DETENER = 2;
    static final int RESULTADO = 3;

    static void convertir(Context context, File dir, String extension, AtomicBoolean cancelado) throws Exception {
        if (cancelado.get()) throw new IOException("Operación cancelada.");
        Intent destino = new Intent(context, OfficeService.class);
        Conexion conexion = new Conexion(dir, extension, cancelado);
        if (!context.bindService(destino, conexion, Context.BIND_AUTO_CREATE)) {
            throw new Rastro.MotorFallido("office.iniciar", "No se ha podido iniciar Office.");
        }
        try (conexion) {
            long desde = System.nanoTime();
            File salida = new File(dir, "salida.pdf");
            while (!conexion.resultado.isDone()) {
                if (cancelado.get()) throw new IOException("Operación cancelada.");
                if (System.nanoTime() - desde > TimeUnit.MINUTES.toNanos(5)) {
                    throw new IOException("La conversión Office ha superado cinco minutos.");
                }
                if (salida.length() > MotorGhostscript.MAX_SALIDA) throw new IOException("El PDF supera 250 MB.");
                try {
                    conexion.resultado.get(100, TimeUnit.MILLISECONDS);
                } catch (TimeoutException ignorado) { /* vuelve a comprobar la cancelación */ }
            }
            if (cancelado.get()) throw new IOException("Operación cancelada.");
            IOException error = conexion.resultado.get();
            if (error != null) throw error;
        } finally {
            context.unbindService(conexion);
            if (conexion.sinProcesoActivo()) limpiarTemporales(context);
        }
    }

    static void limpiarTemporales(Context context) {
        File[] restos = context.getCacheDir().listFiles((dir, nombre) -> nombre.startsWith("lu") && nombre.endsWith(".tmp"));
        if (restos != null) {
            for (File resto : restos) MotorGhostscript.borrar(resto);
        }
    }

    /** Lo que contesta el otro proceso: el texto para la persona y, si es un fallo de dentro, dónde. */
    private static IOException fallo(Bundle datos) {
        String mensaje = datos.getString("error"), tipo = datos.getString("tipo");
        if (mensaje == null) return null;
        java.util.List<String> puntos = datos.getStringArrayList("puntos");
        return tipo == null ? new IOException(mensaje)
            : new Rastro.MotorFallido(new Rastro(tipo, puntos == null ? new java.util.ArrayList<>() : puntos), mensaje);
    }

    private static final class Conexion implements ServiceConnection, AutoCloseable {
        private final File directorio;
        private final String extension;
        private final AtomicBoolean cancelado;
        private final CompletableFuture<IOException> resultado = new CompletableFuture<>();
        private final CompletableFuture<Void> procesoCerrado = new CompletableFuture<>();
        private final Handler recepcion = new Handler(Looper.getMainLooper(), mensaje -> {
            if (mensaje.what == RESULTADO) resultado.complete(fallo(mensaje.getData()));
            return true;
        });
        private final IBinder.DeathRecipient muerte = () -> {
            procesoCerrado.complete(null);
            // Una respuesta que ya está en la cola principal precede al cierre.
            recepcion.post(() -> resultado.complete(
                new Rastro.MotorFallido("office.cerrado", "El motor Office se ha cerrado antes de terminar.")));
        };
        private final Messenger respuesta = new Messenger(recepcion);
        private IBinder remoto;
        private boolean cerrando;

        private Conexion(File directorio, String extension, AtomicBoolean cancelado) {
            this.directorio = directorio;
            this.extension = extension;
            this.cancelado = cancelado;
        }

        @Override
        public synchronized void onServiceConnected(ComponentName nombre, IBinder binder) {
            if (cerrando || remoto != null) return;
            remoto = binder;
            try {
                binder.linkToDeath(muerte, 0);
                Message orden = Message.obtain(null, cancelado.get() ? DETENER : INICIAR);
                orden.replyTo = respuesta;
                Bundle datos = new Bundle();
                datos.putString("directorio", directorio.getAbsolutePath());
                datos.putString("extension", extension);
                orden.setData(datos);
                new Messenger(binder).send(orden);
            } catch (RemoteException error) {
                resultado.complete(new Rastro.MotorFallido("office.iniciar", "No se ha podido iniciar Office."));
                if (!binder.isBinderAlive()) procesoCerrado.complete(null);
            }
        }

        @Override
        public void onServiceDisconnected(ComponentName nombre) {
            muerte.binderDied();
        }

        @Override
        public void onNullBinding(ComponentName nombre) {
            resultado.complete(new Rastro.MotorFallido("office.iniciar", "No se ha podido iniciar Office."));
        }

        synchronized boolean sinProcesoActivo() {
            return remoto == null || procesoCerrado.isDone() || !remoto.isBinderAlive();
        }

        @Override
        public void close() throws IOException, InterruptedException {
            IBinder binder;
            synchronized (this) {
                if (cerrando) return;
                cerrando = true;
                binder = remoto;
            }
            if (binder == null || !binder.isBinderAlive()) return;
            try {
                new Messenger(binder).send(Message.obtain(null, DETENER));
                // El siguiente documento sólo debe llegar a un proceso nuevo.
                procesoCerrado.get(5, TimeUnit.SECONDS);
            } catch (RemoteException error) {
                if (binder.isBinderAlive()) throw new IOException("No se ha podido cerrar el motor Office.", error);
            } catch (java.util.concurrent.ExecutionException | TimeoutException error) {
                throw new IOException("No se ha podido confirmar el cierre del motor Office.", error);
            } finally {
                binder.unlinkToDeath(muerte, 0);
            }
        }
    }
}
