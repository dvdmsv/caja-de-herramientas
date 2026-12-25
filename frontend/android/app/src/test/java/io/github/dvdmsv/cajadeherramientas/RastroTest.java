package io.github.dvdmsv.cajadeherramientas;

import static org.junit.Assert.*;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import java.io.FileInputStream;
import java.io.IOException;
import org.junit.Test;

public class RastroTest {
    private static final String NOMBRE = "/data/user/0/NOMINA-JUAN-12345678Z.pdf: at Clave.secreta(Juan.java:3)";

    private static Throwable alHacer(java.util.concurrent.Callable<?> algo) {
        try { algo.call(); } catch (Throwable error) { return error; }
        throw new AssertionError("Tenía que fallar.");
    }

    @Test
    public void unErrorDeBibliotecaDiceDondeYNoConQue() {
        for (Throwable error : new Throwable[]{
            alHacer(() -> new FileInputStream(NOMBRE)), alHacer(() -> Integer.parseInt(NOMBRE)),
            new IOException(NOMBRE, alHacer(() -> Integer.parseInt(NOMBRE))) }) {
            Rastro rastro = Rastro.interno(error);
            assertNotNull(rastro);
            assertFalse(rastro.puntos.isEmpty());
            String todo = rastro.tipo + rastro.puntos;
            assertFalse(todo, todo.matches("(?is).*(nomina|juan|12345678|/data|secreta).*"));
            for (String punto : rastro.puntos) assertTrue(punto, punto.matches("[\\w$.]+:\\d+ [\\w$<>]+"));
        }
    }

    @Test
    public void loQuePuedeArreglarLaPersonaNoVa() {
        assertNull(Rastro.interno(new IOException("Selecciona un PDF.")));
        assertNull(Rastro.interno(new IllegalArgumentException("Perfil no válido.")));
        assertNull(Rastro.interno(new IOException("write failed: ENOSPC (No space left on device)")));
        assertNull(Rastro.interno(new IOException("Sin red", new java.net.UnknownHostException("tsa"))));
        assertNull(Rastro.interno(alHacer(() -> {
            byte[] cifrado;
            try (com.tom_roush.pdfbox.pdmodel.PDDocument pdf = new com.tom_roush.pdfbox.pdmodel.PDDocument()) {
                pdf.addPage(new com.tom_roush.pdfbox.pdmodel.PDPage());
                pdf.protect(new com.tom_roush.pdfbox.pdmodel.encryption.StandardProtectionPolicy("a", "b",
                    new com.tom_roush.pdfbox.pdmodel.encryption.AccessPermission()));
                java.io.ByteArrayOutputStream salida = new java.io.ByteArrayOutputStream();
                pdf.save(salida);
                cifrado = salida.toByteArray();
            }
            return com.tom_roush.pdfbox.pdmodel.PDDocument.load(cifrado, "otra");
        })));
    }

    @Test
    public void unErrorDeProgramaVaAunqueSaltaraEnNuestroCodigo() {
        Rastro rastro = Rastro.interno(alHacer(() -> { String nada = null; return nada.length(); }));
        assertEquals("NullPointerException", rastro.tipo);
        assertTrue(rastro.puntos.get(0).startsWith("RastroTest:"));
    }

    @Test
    public void unMotorCuentaCualYConQueCodigo() {
        Rastro rastro = Rastro.interno(new RuntimeException(new Rastro.MotorFallido("gs.codigo1", NOMBRE)));
        assertEquals("gs.codigo1", rastro.tipo);
        assertTrue(rastro.puntos.isEmpty());
    }

    @Test
    public void soloCuentanLosCierresQueSonUnFallo() {
        int delante = ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND;
        int detras = ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED;
        assertEquals("error", Cierres.motivo(ApplicationExitInfo.REASON_CRASH, detras));
        assertEquals("error", Cierres.motivo(ApplicationExitInfo.REASON_CRASH_NATIVE, delante));
        assertEquals("bloqueo", Cierres.motivo(ApplicationExitInfo.REASON_ANR, delante));
        assertEquals("memoria", Cierres.motivo(ApplicationExitInfo.REASON_LOW_MEMORY, delante));
        assertNull(Cierres.motivo(ApplicationExitInfo.REASON_LOW_MEMORY, detras));
        assertNull(Cierres.motivo(ApplicationExitInfo.REASON_USER_REQUESTED, delante));
        assertNull(Cierres.motivo(ApplicationExitInfo.REASON_EXIT_SELF, delante));
    }
}
