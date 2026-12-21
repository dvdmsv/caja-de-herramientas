package io.github.dvdmsv.cajadeherramientas;

import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDSignatureField;
import org.junit.Test;

import java.io.InputStream;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.Assert.assertEquals;

public class CambiosFirmaPdfTest {
    @Test public void reconoceCambiosDeUnaRevision() throws Exception {
        comprobar("formulario", "campos de formulario rellenados");
        comprobar("sello", "datos de validación");
        comprobar("dss", "datos de validación");
        comprobar("contenido", "cambios en el contenido");
        comprobar("anotacion", "cambios en el contenido");
    }

    @Test public void tomaElCambioMasSignificativoDeCadaRevision() throws Exception {
        comprobar("varias", "cambios en el contenido");
        comprobar("revertida", "cambios en el contenido");
        comprobar("formulario-revertido", "campos de formulario rellenados");
        comprobar("dss-ampliado", "datos de validación");
        comprobar("xref-flujo", "cambios en el contenido");
    }

    private static void comprobar(String nombre, String esperado) throws Exception {
        byte[] bytes = muestra(nombre);
        try (PDDocument actual = PDDocument.load(bytes)) {
            PDSignatureField campo = CertificacionPdf.campos(actual.getDocumentCatalog().getAcroForm(null))
                    .values().stream().filter(f -> f instanceof PDSignatureField)
                    .map(f -> (PDSignatureField) f).filter(f -> f.getSignature() != null).findFirst().orElseThrow();
            int[] rango = campo.getSignature().getByteRange();
            int finFirmado = rango[2] + rango[3];
            assertEquals(nombre, esperado, CambiosFirmaPdf.deRevisiones(actual, bytes, finFirmado,
                    CambiosFirmaPdf.Bloqueo.de(campo.getSignature()), new AtomicBoolean()));
        }
    }

    private static byte[] muestra(String nombre) throws Exception {
        try (InputStream entrada = CambiosFirmaPdfTest.class.getResourceAsStream("/revision-" + nombre + ".pdf")) {
            return java.util.Objects.requireNonNull(entrada).readAllBytes();
        }
    }
}
