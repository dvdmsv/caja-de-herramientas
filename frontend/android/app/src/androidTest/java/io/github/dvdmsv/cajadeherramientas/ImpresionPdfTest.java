package io.github.dvdmsv.cajadeherramientas;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.file.Files;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class ImpresionPdfTest {
    @Test
    public void imprimeSoloLasPaginasElegidasEnElPapelConfigurado() throws Exception {
        var contexto = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File carpeta = Files.createTempDirectory(contexto.getCacheDir().toPath(), "impresion-").toFile();
        try {
            File imagenes = new File(carpeta, "paginas.zip");
            try (ZipOutputStream zip = new ZipOutputStream(new FileOutputStream(imagenes))) {
                pagina(zip, 0, Color.RED);
                pagina(zip, 1, Color.GREEN);
                pagina(zip, 2, Color.BLUE);
            }
            PrintAttributes atributos = new PrintAttributes.Builder()
                .setMediaSize(PrintAttributes.MediaSize.NA_LETTER.asLandscape())
                .setMinMargins(new PrintAttributes.Margins(500, 500, 500, 500)).build();
            File destino = new File(carpeta, "salida.pdf");
            PageRange[] elegidas = { new PageRange(0, 0), new PageRange(2, 2) };
            try (FileOutputStream salida = new FileOutputStream(destino)) {
                assertArrayEquals(elegidas, ImpresionPdf.escribir(carpeta, imagenes, 3, elegidas, atributos,
                    salida, new CancellationSignal()));
            }
            try (PdfRenderer pdf = new PdfRenderer(ParcelFileDescriptor.open(destino, ParcelFileDescriptor.MODE_READ_ONLY))) {
                assertEquals(2, pdf.getPageCount());
                compruebaPagina(pdf, 0, Color.RED);
                compruebaPagina(pdf, 1, Color.BLUE);
            }
        } finally { MotorGhostscript.borrar(carpeta); }
    }

    private static void pagina(ZipOutputStream zip, int numero, int color) throws Exception {
        Bitmap imagen = Bitmap.createBitmap(20, 10, Bitmap.Config.ARGB_8888);
        try {
            imagen.eraseColor(color);
            zip.putNextEntry(new ZipEntry(numero + ".png"));
            assertTrue(imagen.compress(Bitmap.CompressFormat.PNG, 100, zip));
            zip.closeEntry();
        } finally { imagen.recycle(); }
    }

    private static void compruebaPagina(PdfRenderer pdf, int numero, int color) {
        try (PdfRenderer.Page pagina = pdf.openPage(numero)) {
            assertEquals(792, pagina.getWidth());
            assertEquals(612, pagina.getHeight());
            Bitmap imagen = Bitmap.createBitmap(792, 612, Bitmap.Config.ARGB_8888);
            try {
                imagen.eraseColor(Color.WHITE);
                pagina.render(imagen, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT);
                assertEquals(color, imagen.getPixel(396, 306));
                assertEquals(Color.WHITE, imagen.getPixel(20, 306));
            } finally { imagen.recycle(); }
        }
    }
}
