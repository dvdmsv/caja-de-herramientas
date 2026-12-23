package io.github.dvdmsv.cajadeherramientas;

import android.content.ContentResolver;
import android.content.res.AssetFileDescriptor;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Lo que un proveedor de la nube hace distinto del almacenamiento del teléfono.
 * Se llama siempre fuera del hilo principal.
 */
final class Saf {
    static final long PLAZO_LISTA = 30_000;
    private static final int COMPROBACIONES = 6;

    private Saf() {}

    /**
     * Los documentos de una carpeta, cuando están **todos**. Un proveedor en red
     * contesta enseguida con lo que tiene y `EXTRA_LOADING`, y avisa por la URI de
     * notificación al llegar el resto: usar la primera respuesta importaría media
     * carpeta sin decirlo.
     */
    static Cursor hijos(ContentResolver proveedor, Uri carpeta, String[] columnas, long plazo) throws Exception {
        long limite = SystemClock.elapsedRealtime() + plazo;
        while (true) {
            Cursor cursor = proveedor.query(carpeta, columnas, null, null, null);
            if (cursor == null) throw new IOException("El proveedor no ha devuelto los archivos de la carpeta.");
            CountDownLatch cambio = new CountDownLatch(1);
            ContentObserver aviso = new ContentObserver(new Handler(Looper.getMainLooper())) {
                @Override public void onChange(boolean propio) { cambio.countDown(); }
            };
            boolean lista = false;
            try {
                cursor.registerContentObserver(aviso);
                Bundle extras = cursor.getExtras();
                if (extras.getString(DocumentsContract.EXTRA_ERROR) != null)
                    throw new IOException(extras.getString(DocumentsContract.EXTRA_ERROR));
                lista = !extras.getBoolean(DocumentsContract.EXTRA_LOADING);
                if (lista) return cursor;
                long queda = limite - SystemClock.elapsedRealtime();
                if (queda <= 0) throw new IOException("La carpeta sigue cargándose.");
                // Se vuelve a mirar cada poco: el aviso pudo llegar antes de registrarse.
                cambio.await(Math.min(queda, 2_000), TimeUnit.MILLISECONDS);
            } finally {
                cursor.unregisterContentObserver(aviso);
                if (!lista) cursor.close();
            }
        }
    }

    /**
     * Copia un archivo en un documento. Si el proveedor lo recibe por una tubería,
     * un fallo suyo con lo último que cabe en ella no llega a quien escribe: se
     * vuelve a leer para no dar por guardado un documento cortado.
     */
    static void escribir(ContentResolver proveedor, File origen, Uri destino) throws Exception {
        boolean corriente;
        try (AssetFileDescriptor documento = proveedor.openAssetFileDescriptor(destino, "wt")) {
            if (documento == null) throw new IOException("No se puede escribir en el destino.");
            corriente = OsConstants.S_ISREG(Os.fstat(documento.getFileDescriptor()).st_mode);
            try (FileInputStream entrada = new FileInputStream(origen); OutputStream salida = documento.createOutputStream()) {
                byte[] bloque = new byte[64 * 1024];
                int leidos;
                while ((leidos = entrada.read(bloque)) != -1) salida.write(bloque, 0, leidos);
            }
        }
        if (corriente) return;
        long escrito = -1;
        for (int i = 0; i < COMPROBACIONES; i++) {
            if (i > 0) Thread.sleep(500);
            escrito = longitud(proveedor, destino);
            // Si no se deja leer, no hay nada que comprobar.
            if (escrito < 0 || escrito == origen.length()) return;
        }
        throw new IOException("El proveedor sólo ha guardado " + escrito + " de " + origen.length() + " bytes.");
    }

    private static long longitud(ContentResolver proveedor, Uri documento) {
        try (InputStream entrada = proveedor.openInputStream(documento)) {
            if (entrada == null) return -1;
            byte[] bloque = new byte[64 * 1024];
            long total = 0;
            int leidos;
            while ((leidos = entrada.read(bloque)) != -1) total += leidos;
            return total;
        } catch (Exception ignorada) { return -1; }
    }
}
