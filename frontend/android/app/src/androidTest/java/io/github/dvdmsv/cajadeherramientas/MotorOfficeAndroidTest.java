package io.github.dvdmsv.cajadeherramientas;

import android.content.Context;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class MotorOfficeAndroidTest {
    @Test
    public void cancelaUnaConversionActivaYArrancaLaSiguiente() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File primera = preparar(context);
        File siguiente = preparar(context);
        var executor = Executors.newSingleThreadExecutor();
        try {
            AtomicBoolean cancelada = new AtomicBoolean();
            var ejecucion = executor.submit(() -> {
                MotorOffice.convertir(context, primera, "rtf", cancelada);
                return null;
            });
            File recibida = new File(primera, "documento.rtf");
            long hasta = SystemClock.elapsedRealtime() + 15_000;
            while (!recibida.isFile() && !ejecucion.isDone() && SystemClock.elapsedRealtime() < hasta) {
                SystemClock.sleep(10);
            }
            assertTrue("Office debe haber recibido el documento", recibida.isFile());
            cancelada.set(true);
            var error = assertThrows(ExecutionException.class, () -> ejecucion.get(15, TimeUnit.SECONDS));
            assertEquals("Operación cancelada.", error.getCause().getMessage());
            comprobarCache(context);

            MotorOffice.convertir(context, siguiente, "rtf", new AtomicBoolean());
            byte[] pdf = Files.readAllBytes(new File(siguiente, "salida.pdf").toPath());
            assertEquals("%PDF", new String(pdf, 0, 4, StandardCharsets.US_ASCII));
            comprobarCache(context);
        } finally {
            executor.shutdownNow();
            MotorGhostscript.borrar(primera);
            MotorGhostscript.borrar(siguiente);
        }
    }

    private void comprobarCache(Context context) {
        assertArrayEquals(new String[0], context.getCacheDir().list((dir, nombre) ->
                nombre.startsWith("lu") && nombre.endsWith(".tmp")));
    }

    private File preparar(Context context) throws Exception {
        File trabajo = new File(context.getCacheDir(), "ghostscript/test-office-" + UUID.randomUUID());
        assertTrue(trabajo.mkdirs());
        byte[] texto = "{\\rtf1\\ansi Documento de prueba\\par}".getBytes(StandardCharsets.US_ASCII);
        Files.write(new File(trabajo, "entrada.pdf").toPath(), texto);
        return trabajo;
    }
}
