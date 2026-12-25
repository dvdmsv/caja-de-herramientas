package io.github.dvdmsv.cajadeherramientas;

import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/**
 * HEIC/HEIF a un formato que lee el WebView. Android decodifica desde la 9
 * (`ImageDecoder`, que además aplica la orientación EXIF). Entra y sale por la
 * carpeta de exportaciones de la caché, como lo que se guarda.
 */
@CapacitorPlugin(name = "Imagenes")
public class ImagenesPlugin extends Plugin {
    /** Resolución de la conversión para las herramientas que reducen fotos grandes. */
    private static final long MAXIMO_PIXELES = 20_000_000L;
    private static final long MAXIMO_PIXELES_COMPLETO = 40_000_000L;
    private static final String ERROR_DECODIFICACION = "HEIC_DECODIFICACION";
    private static final String MENSAJE_DECODIFICACION =
        "No se ha podido abrir la foto HEIC. Puede estar dañada o usar una variante que este teléfono no lee.";

    private static final class ImagenDemasiadoGrande extends IllegalArgumentException {
        ImagenDemasiadoGrande() { super("La imagen supera 40 megapíxeles. Redúcela antes de abrirla."); }
    }

    private static final class DecodificacionHeic extends IOException {
        DecodificacionHeic(Exception causa) { super(MENSAJE_DECODIFICACION, causa); }
    }

    @PluginMethod
    public void heicAJpeg(PluginCall call) {
        decodificar(call, Bitmap.CompressFormat.JPEG, ".jpg", false);
    }

    @PluginMethod
    public void heicAPng(PluginCall call) {
        decodificar(call, Bitmap.CompressFormat.PNG, ".png", Boolean.TRUE.equals(call.getBoolean("conservarTamano", false)));
    }

    private void decodificar(PluginCall call, Bitmap.CompressFormat formato, String extension, boolean conservarTamano) {
        if (Build.VERSION.SDK_INT < 28) {
            call.reject("Para abrir fotos HEIC hace falta Android 9 o posterior. Conviértela a JPG antes.", ERROR_DECODIFICACION);
            return;
        }
        getBridge().execute(() -> {
            try {
                File carpeta = new File(getContext().getCacheDir(), "exportaciones").getCanonicalFile();
                File origen = new File(Uri.parse(call.getString("ruta", "")).getPath()).getCanonicalFile();
                if (!carpeta.equals(origen.getParentFile()) || !origen.isFile()) throw new Exception("Origen no válido.");
                File destino = new File(carpeta, origen.getName() + extension);
                if (conservarTamano) convertir(origen, destino, formato, MAXIMO_PIXELES_COMPLETO, false);
                else convertir(origen, destino, formato);
                call.resolve(new JSObject().put("ruta", Uri.fromFile(destino).toString()));
            } catch (ImagenDemasiadoGrande e) {
                call.reject(e.getMessage(), "413");
            } catch (DecodificacionHeic e) {
                call.reject(e.getMessage(), ERROR_DECODIFICACION, e, Rastro.datos(e));
            } catch (Exception e) {
                call.reject(MENSAJE_DECODIFICACION, null, e, Rastro.datos(e));
            }
        });
    }

    static void convertir(File origen, File destino) throws IOException {
        convertir(origen, destino, Bitmap.CompressFormat.JPEG);
    }

    static void convertir(File origen, File destino, Bitmap.CompressFormat formato) throws IOException {
        convertir(origen, destino, formato, MAXIMO_PIXELES, true);
    }

    static void convertirParaMetadatos(File origen, File destino) throws IOException {
        if (Build.VERSION.SDK_INT < 28) {
            throw new IOException("Para editar fotos HEIC hace falta Android 9 o posterior.");
        }
        convertir(origen, destino, Bitmap.CompressFormat.PNG, MAXIMO_PIXELES_COMPLETO, false);
    }

    private static void convertir(File origen, File destino, Bitmap.CompressFormat formato,
                                  long maximoPixeles, boolean reducir) throws IOException {
        Bitmap imagen = abrirHeic(origen, maximoPixeles, reducir);
        try {
            try (FileOutputStream salida = new FileOutputStream(destino)) {
                if (!imagen.compress(formato, 92, salida)) throw new IOException("No se ha podido escribir la imagen.");
            }
        } catch (IOException | RuntimeException e) {
            if (destino.exists()) destino.delete();
            throw e;
        } finally { imagen.recycle(); }
    }

    private static Bitmap abrirHeic(File origen, long maximoPixeles, boolean reducir) throws IOException {
        ImageDecoder.Source fuente = ImageDecoder.createSource(origen);
        try {
            return ImageDecoder.decodeBitmap(fuente, (decoder, info, src) -> {
                long pixeles = (long) info.getSize().getWidth() * info.getSize().getHeight();
                if (pixeles > maximoPixeles) {
                    if (!reducir) throw new ImagenDemasiadoGrande();
                    double escala = Math.sqrt((double) maximoPixeles / pixeles);
                    decoder.setTargetSize(Math.max(1, (int) (info.getSize().getWidth() * escala)),
                        Math.max(1, (int) (info.getSize().getHeight() * escala)));
                }
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            });
        } catch (ImagenDemasiadoGrande e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            throw new DecodificacionHeic(e);
        }
    }
}
