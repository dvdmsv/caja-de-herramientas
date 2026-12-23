package io.github.dvdmsv.cajadeherramientas;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.Random;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class SafAndroidTest {
    private final Context contexto = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final ContentResolver proveedor = contexto.getContentResolver();

    private static Uri en(String... partes) {
        Uri.Builder uri = NubeDePrueba.RAIZ.buildUpon();
        for (String parte : partes) uri.appendPath(parte);
        return uri.build();
    }

    private File archivo(int bytes) throws IOException {
        byte[] datos = new byte[bytes];
        new Random(bytes).nextBytes(datos);
        File archivo = File.createTempFile("saf", ".pdf", contexto.getCacheDir());
        archivo.deleteOnExit();
        Files.write(archivo.toPath(), datos);
        return archivo;
    }

    @Test
    public void esperaAQueElProveedorTermineDeListar() throws Exception {
        try (Cursor cursor = Saf.hijos(proveedor, en("lenta"), null, 20_000)) {
            assertEquals(3, cursor.getCount());
        }
    }

    @Test
    public void noDaPorBuenaUnaListaQueNoTerminaNiUnaConError() {
        // La primera respuesta trae un archivo: devolverla sería perder el resto en silencio.
        try (Cursor cursor = proveedor.query(en("eterna"), null, null, null, null)) {
            assertEquals(1, cursor.getCount());
            assertTrue(cursor.getExtras().getBoolean(DocumentsContract.EXTRA_LOADING));
        }
        assertThrows(IOException.class, () -> Saf.hijos(proveedor, en("eterna"), null, 1_500));
        assertThrows(IOException.class, () -> Saf.hijos(proveedor, en("rota"), null, 1_500));
    }

    @Test
    public void escribeEnElAlmacenamientoDelTelefono() throws Exception {
        File origen = archivo(300_000);
        ContentValues datos = new ContentValues();
        datos.put(MediaStore.MediaColumns.DISPLAY_NAME, "saf-prueba.pdf");
        Uri destino = proveedor.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, datos);
        try {
            Saf.escribir(proveedor, origen, destino);
            try (InputStream copia = proveedor.openInputStream(destino)) {
                assertArrayEquals(Files.readAllBytes(origen.toPath()), copia.readAllBytes());
            }
        } finally { proveedor.delete(destino, null, null); }
    }

    @Test
    public void escribePorUnaTuberiaSinPerderNada() throws Exception {
        for (int bytes : new int[]{ 3_000, 300_000 }) {
            File origen = archivo(bytes);
            Uri destino = en("amplia", "copia-" + bytes + ".pdf");
            Saf.escribir(proveedor, origen, destino);
            try (InputStream copia = proveedor.openInputStream(destino)) {
                assertArrayEquals(Files.readAllBytes(origen.toPath()), copia.readAllBytes());
            }
        }
    }

    @Test
    public void avisaCuandoElProveedorSeQuedaSinSitio() throws Exception {
        File pequeno = archivo(3_000);
        // Escribiendo sin más no hay ningún error: cabe en la tubería.
        try (OutputStream salida = proveedor.openOutputStream(en("llena", "sin-comprobar.pdf"), "wt")) {
            salida.write(Files.readAllBytes(pequeno.toPath()));
        }
        assertThrows(IOException.class, () -> Saf.escribir(proveedor, pequeno, en("llena", "pequeno.pdf")));
        assertThrows(IOException.class, () -> Saf.escribir(proveedor, archivo(300_000), en("llena", "grande.pdf")));
    }
}
