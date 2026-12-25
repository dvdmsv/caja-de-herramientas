package io.github.dvdmsv.cajadeherramientas;

import com.getcapacitor.BridgeActivity;
import android.os.Bundle;
import java.io.File;

public class MainActivity extends BridgeActivity {
    private static boolean cachePreparada;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        Cierres.vigilar(this);
        prepararCacheDeProceso(getCacheDir());
        registerPlugin(DocumentosPlugin.class);
        registerPlugin(CertificadosPlugin.class);
        registerPlugin(GhostscriptPlugin.class);
        registerPlugin(LlegadasPlugin.class);
        registerPlugin(AtajosPlugin.class);
        registerPlugin(ImagenesPlugin.class);
        registerPlugin(HtmlPdfPlugin.class);
        registerPlugin(PortapapelesPlugin.class);
        registerPlugin(SoportePlugin.class);
        registerPlugin(ActualizacionesPlugin.class);
        registerPlugin(AvisosTrabajosPlugin.class);
        super.onCreate(savedInstanceState);
    }

    private static synchronized void prepararCacheDeProceso(File cache) {
        if (cachePreparada) return;
        // Las copias pendientes de otro proceso ya no tienen un trabajo que pueda retirarlas.
        // Recrear la actividad dentro del mismo proceso puede dejar un selector o un trabajo activo.
        for (String carpeta : new String[]{ "llegadas", "exportaciones", "compartir", "ghostscript" }) {
            MotorGhostscript.borrar(new File(cache, carpeta));
        }
        cachePreparada = true;
    }
}
