package io.github.dvdmsv.cajadeherramientas;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Iterator;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** El mismo corpus y los mismos resultados que comprueba Flask en `test_firmas_corpus.py`. */
public class InspeccionCorpusTest {
    private static final String[] CAMPOS = {"campo", "tipo", "firmante", "emisor", "autofirmado", "intacta",
            "cobertura", "cambios", "vigente_al_firmar"};

    @Test public void diceLoMismoQueLaWeb() throws Exception {
        JSONObject esperado = new JSONObject(new String(leer("esperado.json"), StandardCharsets.UTF_8));
        assertTrue(esperado.length() > 50);
        for (Iterator<String> nombres = esperado.keys(); nombres.hasNext();) {
            String nombre = nombres.next();
            File archivo = File.createTempFile("firma", ".pdf");
            try {
                Files.write(archivo.toPath(), leer(nombre));
                JSONArray firmas = FirmasPdf.inspeccionar(archivo, new AtomicBoolean()), otras = esperado.getJSONArray(nombre);
                assertEquals(nombre, otras.length(), firmas.length());
                for (int i = 0; i < otras.length(); i++) {
                    JSONObject firma = firmas.getJSONObject(i), otra = otras.getJSONObject(i);
                    String donde = nombre + " · " + otra.getString("campo");
                    assertEquals(donde + " · error", otra.getBoolean("con_error"), !firma.isNull("error"));
                    assertEquals(donde + " · intacta", otra.get("intacta"), firma.get("intacta"));
                    // De una firma que no se puede leer, cada motor sabe decir unas cosas.
                    if (otra.getBoolean("con_error")) continue;
                    for (String campo : CAMPOS) assertEquals(donde + " · " + campo, otra.get(campo), firma.get(campo));
                    assertEquals(donde + " · sello", otra.getBoolean("sellada"), !firma.isNull("sello_tiempo"));
                }
            } finally { Files.delete(archivo.toPath()); }
        }
    }

    private static byte[] leer(String nombre) throws Exception {
        try (InputStream entrada = InspeccionCorpusTest.class.getResourceAsStream("/" + nombre)) {
            return java.util.Objects.requireNonNull(entrada, nombre).readAllBytes();
        }
    }
}
