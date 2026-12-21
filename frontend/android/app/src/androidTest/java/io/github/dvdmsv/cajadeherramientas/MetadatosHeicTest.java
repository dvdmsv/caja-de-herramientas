package io.github.dvdmsv.cajadeherramientas;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;
import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 28)
public class MetadatosHeicTest {
    @Test public void decodificaHeicEnPngSinCambiarPixeles() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        File carpeta = Files.createTempDirectory(instrumentation.getTargetContext().getCacheDir().toPath(),
            "heic-png-").toFile();
        try {
            File original = new File(carpeta, "original.heic");
            try (InputStream entrada = instrumentation.getContext().getAssets().open("gps-fecha.heic")) {
                Files.copy(entrada, original.toPath());
            }
            File salida = new File(carpeta, "salida.png");
            ImagenesPlugin.convertir(original, salida, Bitmap.CompressFormat.PNG);
            Bitmap esperado = ImageDecoder.decodeBitmap(ImageDecoder.createSource(original),
                (decoder, info, fuente) -> decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE));
            Bitmap obtenido = BitmapFactory.decodeFile(salida.getAbsolutePath());
            try {
                assertNotNull(obtenido);
                assertTrue(esperado.sameAs(obtenido));
            } finally {
                esperado.recycle();
                if (obtenido != null) obtenido.recycle();
            }
        } finally { MotorGhostscript.borrar(carpeta); }
    }

    @Test public void gpsYFechaSoloEnElOriginal() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        var app = instrumentation.getTargetContext();
        File motores = new File(app.getApplicationInfo().nativeLibraryDir);
        File trabajo = new File(app.getCacheDir(), UUID.randomUUID().toString());
        assertTrue(trabajo.mkdirs());
        try {
            File original = new File(trabajo, "entrada.pdf"); // Ruta de intercambio del puente.
            try (InputStream entrada = instrumentation.getContext().getAssets().open("gps-fecha.heic")) {
                Files.copy(entrada, original.toPath());
            }
            JSONObject opciones = new JSONObject().put("inspeccionar", true);
            JSONObject informe = MotorMetadatos.ejecutar(motores, trabajo, opciones, new AtomicBoolean());
            assertTrue(informe.getBoolean("ubicacion"));
            JSONArray campos = informe.getJSONArray("campos");
            boolean fecha = false;
            for (int i = 0; i < campos.length(); i++) {
                fecha |= "2026:11:27 10:00:00".equals(campos.getJSONObject(i).getString("texto"));
            }
            assertTrue(fecha);
            File copia = new File(trabajo, "limpia.jpg");
            ImagenesPlugin.convertir(original, copia);
            Files.move(copia.toPath(), original.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            JSONObject limpio = MotorMetadatos.ejecutar(motores, trabajo, opciones, new AtomicBoolean());
            assertFalse(limpio.getBoolean("ubicacion"));
            assertFalse(limpio.getJSONArray("campos").toString().contains("2026:11:27"));
        } finally {
            MotorGhostscript.borrar(trabajo);
        }
    }

    @Test public void heicAPngEliminaGpsYConservaPixelesYFecha() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        var app = instrumentation.getTargetContext();
        File motores = new File(app.getApplicationInfo().nativeLibraryDir);
        File trabajo = Files.createTempDirectory(app.getCacheDir().toPath(), "heic-metadatos-").toFile();
        try {
            File original = new File(trabajo, "entrada.pdf");
            try (InputStream entrada = instrumentation.getContext().getAssets().open("gps-fecha.heic")) {
                Files.copy(entrada, original.toPath());
            }
            byte[] originales = Files.readAllBytes(original.toPath());
            JSONObject inspeccion = new JSONObject().put("inspeccionar", true);
            AtomicBoolean cancelado = new AtomicBoolean();
            JSONObject previo = MotorMetadatos.ejecutar(motores, trabajo, inspeccion, cancelado);
            assertEquals("40.41667, -3.66667", campo(previo, "gps").getString("valor"));

            JSONObject opciones = new JSONObject().put("heic_a_png", true)
                .put("seleccion", new JSONArray().put("gps"))
                .put("cambios", new JSONObject().put("exif:36867", "2026:12:05 10:30:00"));
            JSONObject resultado = MotorMetadatos.ejecutar(motores, trabajo, opciones, cancelado);
            assertEquals("image/png", resultado.getString("mime"));
            assertArrayEquals(originales, Files.readAllBytes(original.toPath()));

            File salida = new File(trabajo, "salida.pdf");
            Bitmap esperado = ImageDecoder.decodeBitmap(ImageDecoder.createSource(original),
                (decoder, info, fuente) -> decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE));
            Bitmap obtenido = BitmapFactory.decodeFile(salida.getAbsolutePath());
            try {
                assertNotNull(obtenido);
                assertTrue(esperado.sameAs(obtenido));
            } finally {
                esperado.recycle();
                if (obtenido != null) obtenido.recycle();
            }

            Files.move(salida.toPath(), original.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            JSONObject editado = MotorMetadatos.ejecutar(motores, trabajo, inspeccion, cancelado);
            assertFalse(editado.getBoolean("ubicacion"));
            assertNull(campo(editado, "gps"));
            assertEquals("2026:11:27 10:00:00", campo(editado, "exif:306").getString("texto"));
            assertEquals("2026:12:05 10:30:00", campo(editado, "exif:36867").getString("texto"));
        } finally { MotorGhostscript.borrar(trabajo); }
    }

    private static JSONObject campo(JSONObject informe, String clave) throws Exception {
        JSONArray campos = informe.getJSONArray("campos");
        for (int i = 0; i < campos.length(); i++) {
            JSONObject campo = campos.getJSONObject(i);
            if (clave.equals(campo.getString("clave"))) return campo;
        }
        return null;
    }
}
