package io.github.dvdmsv.cajadeherramientas;

import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.OperationCanceledException;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import com.tom_roush.pdfbox.io.MemoryUsageSetting;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.PDPage;
import com.tom_roush.pdfbox.pdmodel.PDPageContentStream;
import com.tom_roush.pdfbox.pdmodel.common.PDRectangle;
import com.tom_roush.pdfbox.pdmodel.graphics.image.PDImageXObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Volcado de las páginas que pide el servicio de impresión, al papel y márgenes elegidos. */
final class ImpresionPdf extends PrintDocumentAdapter {
    private final File cache, paginas;
    private final String nombre;
    private final int total;
    private final Runnable finalizar;
    private final ExecutorService escritor = Executors.newSingleThreadExecutor();
    private PrintAttributes atributos;

    ImpresionPdf(File cache, File paginas, String nombre, int total, Runnable finalizar) {
        this.cache = cache;
        this.paginas = paginas;
        this.nombre = nombre;
        this.total = total;
        this.finalizar = finalizar;
    }

    @Override
    public void onLayout(PrintAttributes anteriores, PrintAttributes nuevos, CancellationSignal cancelar,
                         LayoutResultCallback resultado, Bundle extras) {
        if (cancelar.isCanceled()) { resultado.onLayoutCancelled(); return; }
        atributos = nuevos;
        PrintDocumentInfo info = new PrintDocumentInfo.Builder(nombre + ".pdf")
            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).setPageCount(total).build();
        resultado.onLayoutFinished(info, !nuevos.equals(anteriores));
    }

    @Override
    public void onWrite(PageRange[] solicitadas, ParcelFileDescriptor destino, CancellationSignal cancelar,
                        WriteResultCallback resultado) {
        PrintAttributes configuracion = atributos;
        escritor.execute(() -> {
            try {
                PageRange[] escritas;
                try (OutputStream salida = new ParcelFileDescriptor.AutoCloseOutputStream(destino)) {
                    escritas = escribir(cache, paginas, total, solicitadas, configuracion, salida, cancelar);
                }
                cancelar.throwIfCanceled();
                resultado.onWriteFinished(escritas);
            } catch (OperationCanceledException e) { resultado.onWriteCancelled(); }
            catch (Exception e) { resultado.onWriteFailed("No se han podido preparar las páginas para imprimir."); }
        });
    }

    @Override
    public void onFinish() {
        // El puente conserva la copia hasta que termina el servicio del sistema.
        escritor.execute(finalizar);
        escritor.shutdown();
    }

    static PageRange[] escribir(File cache, File paginas, int total, PageRange[] solicitadas,
                                PrintAttributes atributos, OutputStream salida, CancellationSignal cancelar) throws IOException {
        cancelar.throwIfCanceled();
        BitSet elegidas = new BitSet(total);
        for (PageRange rango : solicitadas) {
            int inicio = rango.getStart();
            if (inicio < total) elegidas.set(inicio, Math.min(total - 1, rango.getEnd()) + 1);
        }
        if (elegidas.isEmpty()) throw new IOException("No hay páginas seleccionadas.");
        PrintAttributes.MediaSize papel = atributos.getMediaSize();
        PrintAttributes.Margins margenes = atributos.getMinMargins();
        if (papel == null) throw new IOException("Falta el tamaño de papel.");
        float ancho = puntos(papel.getWidthMils()), alto = puntos(papel.getHeightMils());
        float izquierda = margenes == null ? 0 : puntos(margenes.getLeftMils());
        float abajo = margenes == null ? 0 : puntos(margenes.getBottomMils());
        float anchoUtil = ancho - izquierda - (margenes == null ? 0 : puntos(margenes.getRightMils()));
        float altoUtil = alto - abajo - (margenes == null ? 0 : puntos(margenes.getTopMils()));
        if (anchoUtil <= 0 || altoUtil <= 0) throw new IOException("Los márgenes ocupan todo el papel.");

        try (ZipFile imagenes = new ZipFile(paginas);
             PDDocument pdf = new PDDocument(MemoryUsageSetting.setupTempFileOnly().setTempDir(cache))) {
            for (int numero = elegidas.nextSetBit(0); numero >= 0; numero = elegidas.nextSetBit(numero + 1)) {
                cancelar.throwIfCanceled();
                PDPage pagina = new PDPage(new PDRectangle(ancho, alto));
                pdf.addPage(pagina);
                PDImageXObject imagen = PDImageXObject.createFromByteArray(pdf, leer(imagenes, numero, cancelar),
                    (numero + 1) + ".png");
                float escala = Math.min(anchoUtil / imagen.getWidth(), altoUtil / imagen.getHeight());
                float w = imagen.getWidth() * escala, h = imagen.getHeight() * escala;
                try (PDPageContentStream contenido = new PDPageContentStream(pdf, pagina)) {
                    contenido.drawImage(imagen, izquierda + (anchoUtil - w) / 2, abajo + (altoUtil - h) / 2, w, h);
                }
            }
            pdf.save(new FilterOutputStream(salida) {
                @Override public void write(int valor) throws IOException {
                    cancelar.throwIfCanceled();
                    out.write(valor);
                }
                @Override public void write(byte[] bloque, int desde, int tamano) throws IOException {
                    cancelar.throwIfCanceled();
                    out.write(bloque, desde, tamano);
                }
            });
        }
        List<PageRange> escritas = new ArrayList<>();
        for (int inicio = elegidas.nextSetBit(0); inicio >= 0;) {
            int fin = elegidas.nextClearBit(inicio);
            escritas.add(new PageRange(inicio, fin - 1));
            inicio = elegidas.nextSetBit(fin);
        }
        return escritas.toArray(new PageRange[0]);
    }

    private static float puntos(int milesimas) { return (float) (milesimas * 72.0 / 1000); }

    private static byte[] leer(ZipFile imagenes, int numero, CancellationSignal cancelar) throws IOException {
        ZipEntry entrada = imagenes.getEntry(numero + ".png");
        if (entrada == null) throw new IOException("Falta una página para imprimir.");
        try (InputStream datos = imagenes.getInputStream(entrada);
             ByteArrayOutputStream salida = new ByteArrayOutputStream()) {
            byte[] bloque = new byte[64 * 1024];
            int leidos;
            while ((leidos = datos.read(bloque)) != -1) {
                cancelar.throwIfCanceled();
                salida.write(bloque, 0, leidos);
            }
            return salida.toByteArray();
        }
    }
}
