package io.github.dvdmsv.cajadeherramientas;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class MetadatosAvifTest {
    @Test public void actualizaExifCompartidoYEliminaLosDatosAnteriores() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        var app = instrumentation.getTargetContext();
        File motores = new File(app.getApplicationInfo().nativeLibraryDir);
        File trabajo = Files.createTempDirectory(app.getCacheDir().toPath(), "avif-metadatos-").toFile();
        try {
            File original = new File(trabajo, "entrada.pdf");
            File salida = new File(trabajo, "salida.pdf");
            try (var muestra = instrumentation.getContext().getAssets().open("metadatos-animacion.avif")) {
                Files.copy(muestra, original.toPath());
            }
            byte[] originales = Files.readAllBytes(original.toPath());
            var cancelado = new AtomicBoolean();
            var inspeccion = new JSONObject().put("inspeccionar", true);
            var antes = MotorMetadatos.ejecutar(motores, trabajo, inspeccion, cancelado);
            assertEquals("40.41667, -3.66667", campo(antes, "gps").getString("valor"));
            assertEquals("Autor inicial", campo(antes, "exif:315").getString("texto"));
            assertNotNull(campo(antes, "xmp"));

            var ajustes = new JSONObject().put("seleccion", new JSONArray().put("gps"))
                .put("cambios", new JSONObject().put("exif:315", "Autor corregido"));
            var resultado = MotorMetadatos.ejecutar(motores, trabajo, ajustes, cancelado);
            assertEquals("image/avif", resultado.getString("mime"));
            assertTrue(resultado.getLong("size") <= originales.length + 256);
            assertArrayEquals(originales, Files.readAllBytes(original.toPath()));
            assertFalse(textoBinario(salida).contains("Autor inicial"));
            Files.move(salida.toPath(), original.toPath(), StandardCopyOption.REPLACE_EXISTING);

            var despues = MotorMetadatos.ejecutar(motores, trabajo, inspeccion, cancelado);
            assertNull(campo(despues, "gps"));
            assertEquals("Autor corregido", campo(despues, "exif:315").getString("texto"));
            assertEquals("2026:12:06 10:00:00", campo(despues, "exif:306").getString("texto"));
            assertNotNull(campo(despues, "xmp"));

            MotorMetadatos.ejecutar(motores, trabajo, new JSONObject(), cancelado);
            Files.move(salida.toPath(), original.toPath(), StandardCopyOption.REPLACE_EXISTING);
            var limpio = MotorMetadatos.ejecutar(motores, trabajo, inspeccion, cancelado);
            assertNull(campo(limpio, "exif:315"));
            assertNull(campo(limpio, "xmp"));
            assertFalse(textoBinario(original).contains("Autor corregido"));

            var añadir = new JSONObject().put("seleccion", new JSONArray())
                .put("cambios", new JSONObject().put("exif:315", "Autor añadido"));
            MotorMetadatos.ejecutar(motores, trabajo, añadir, cancelado);
            Files.move(salida.toPath(), original.toPath(), StandardCopyOption.REPLACE_EXISTING);
            var nuevo = MotorMetadatos.ejecutar(motores, trabajo, inspeccion, cancelado);
            assertEquals("Autor añadido", campo(nuevo, "exif:315").getString("texto"));
            assertNull(campo(nuevo, "gps"));
        } finally {
            MotorGhostscript.borrar(trabajo);
        }
    }

    private static String textoBinario(File archivo) throws Exception {
        return new String(Files.readAllBytes(archivo.toPath()), StandardCharsets.ISO_8859_1);
    }

    private static JSONObject campo(JSONObject informe, String clave) throws Exception {
        JSONArray campos = informe.getJSONArray("campos");
        for (int i = 0; i < campos.length(); ++i) {
            JSONObject campo = campos.getJSONObject(i);
            if (clave.equals(campo.getString("clave"))) return campo;
        }
        return null;
    }
}
