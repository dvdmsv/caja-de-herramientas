package io.github.dvdmsv.cajadeherramientas;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class InspeccionFirmasTest {
    @Test public void compruebaLasFirmasConElMotorInstalado() throws Exception {
        comprobar("original", "todo", "nada");
        comprobar("formulario", "revision", "campos de formulario rellenados");
        comprobar("sello", "revision", "datos de validación");
        comprobar("dss", "revision", "datos de validación");
        comprobar("contenido", "revision", "cambios en el contenido");
        comprobar("anotacion", "revision", "cambios en el contenido");
        comprobar("varias", "revision", "cambios en el contenido");
        comprobar("revertida", "revision", "cambios en el contenido");
        comprobar("formulario-revertido", "revision", "campos de formulario rellenados");
        comprobar("dss-ampliado", "revision", "datos de validación");
        comprobar("xref-flujo", "revision", "cambios en el contenido");
    }

    private static void comprobar(String caso, String cobertura, String cambios) throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        File ruta = File.createTempFile("revision-", ".pdf", instrumentation.getTargetContext().getCacheDir());
        try {
            try (InputStream datos = instrumentation.getContext().getAssets().open("revision-" + caso + ".pdf")) {
                Files.copy(datos, ruta.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            }
            JSONArray firmas = FirmasPdf.inspeccionar(ruta, new AtomicBoolean());
            JSONObject primera = firmas.getJSONObject(0);
            assertTrue(caso, primera.getBoolean("intacta"));
            assertEquals(caso, cobertura, primera.getString("cobertura"));
            assertEquals(caso, cambios, primera.getString("cambios"));
            if ("sello".equals(caso)) {
                JSONObject sello = firmas.getJSONObject(1);
                assertTrue(sello.getBoolean("intacta"));
                assertEquals("sello_tiempo", sello.getString("tipo"));
                assertEquals("todo", sello.getString("cobertura"));
            }
        } finally { Files.deleteIfExists(ruta.toPath()); }
    }
}
