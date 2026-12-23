package io.github.dvdmsv.cajadeherramientas;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Se porta como un proveedor en la nube: lista a medias mientras carga, no
 * declara tamaños y entrega los documentos por una tubería. En `llena` sólo
 * caben 1024 bytes por documento.
 */
public class NubeDePrueba extends ContentProvider {
    static final Uri RAIZ = Uri.parse("content://io.github.dvdmsv.cajadeherramientas.nube");
    private int consultas;

    @Override public boolean onCreate() { return true; }

    @Override
    public Cursor query(Uri uri, String[] columnas, String filtro, String[] argumentos, String orden) {
        String carpeta = uri.getLastPathSegment();
        boolean cargando = "eterna".equals(carpeta) || "lenta".equals(carpeta) && consultas++ == 0;
        MatrixCursor cursor = new MatrixCursor(new String[]{ Document.COLUMN_DISPLAY_NAME });
        Bundle extras = new Bundle();
        extras.putBoolean(DocumentsContract.EXTRA_LOADING, cargando);
        if ("rota".equals(carpeta)) extras.putString(DocumentsContract.EXTRA_ERROR, "Sin conexión");
        cursor.setExtras(extras);
        cursor.setNotificationUri(getContext().getContentResolver(), uri);
        cursor.addRow(new Object[]{ "uno.pdf" });
        if (!cargando) for (String nombre : new String[]{ "dos.pdf", "tres.pdf" }) cursor.addRow(new Object[]{ nombre });
        else new Handler(Looper.getMainLooper()).postDelayed(
            () -> getContext().getContentResolver().notifyChange(uri, null), 700);
        return cursor;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String modo) throws FileNotFoundException {
        File archivo = new File(getContext().getCacheDir(), uri.getLastPathSegment());
        long cabe = uri.getPathSegments().contains("llena") ? 1024 : Long.MAX_VALUE;
        try {
            ParcelFileDescriptor[] tubo = ParcelFileDescriptor.createReliablePipe();
            boolean escribe = modo.contains("w");
            new Thread(() -> {
                try {
                    if (escribe) recibir(tubo[0], archivo, cabe);
                    else try (InputStream entrada = new FileInputStream(archivo);
                              OutputStream salida = new ParcelFileDescriptor.AutoCloseOutputStream(tubo[1])) {
                        pasar(entrada, salida, Long.MAX_VALUE);
                    }
                } catch (IOException ignorada) { }
            }).start();
            return escribe ? tubo[1] : tubo[0];
        } catch (IOException e) { throw new FileNotFoundException(e.toString()); }
    }

    private static void recibir(ParcelFileDescriptor tubo, File archivo, long cabe) throws IOException {
        InputStream entrada = new FileInputStream(tubo.getFileDescriptor());
        try (OutputStream salida = new FileOutputStream(archivo)) {
            if (pasar(entrada, salida, cabe)) tubo.close();
            else tubo.closeWithError("No queda espacio");
        }
    }

    private static boolean pasar(InputStream entrada, OutputStream salida, long cabe) throws IOException {
        byte[] bloque = new byte[4096];
        int leidos;
        while ((leidos = entrada.read(bloque)) != -1) {
            salida.write(bloque, 0, (int) Math.min(leidos, cabe));
            if (leidos > cabe) return false;
            cabe -= leidos;
        }
        return true;
    }

    @Override public String getType(Uri uri) { return "application/pdf"; }
    @Override public Uri insert(Uri uri, ContentValues valores) { return null; }
    @Override public int delete(Uri uri, String filtro, String[] argumentos) { return 0; }
    @Override public int update(Uri uri, ContentValues valores, String filtro, String[] argumentos) { return 0; }
}
