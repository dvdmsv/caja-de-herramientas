package io.github.dvdmsv.cajadeherramientas;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Dónde ha fallado algo, sin decir con qué: la clase del error y los puntos del
 * código por los que pasó. **Nunca el mensaje**, que puede llevar el nombre del
 * archivo o su ruta. Es la misma forma que `backend/api/rastro.py`, y la página
 * vuelve a validar cada campo (`core/informe-fallos.ts`).
 */
final class Rastro {
    private static final int MAXIMO_PUNTOS = 6;
    private static final String NUESTRO = "io.github.dvdmsv.cajadeherramientas.";
    /** Las que lanza nuestro código para decirle algo a la persona. */
    private static final Set<String> DE_AVISO = new HashSet<>(Arrays.asList("java.lang.Exception",
        "java.io.IOException", "java.lang.IllegalArgumentException", "java.lang.IllegalStateException"));

    final String tipo;
    final List<String> puntos;

    Rastro(String tipo, List<String> puntos) {
        this.tipo = tipo;
        this.puntos = puntos;
    }

    /** Un motor nativo que ha acabado mal. Su mensaje es para la persona; el informe lleva `rastro`. */
    static final class MotorFallido extends IOException {
        final Rastro rastro;

        MotorFallido(String tipo, String mensaje) { this(new Rastro(tipo, new ArrayList<>()), mensaje); }

        MotorFallido(Rastro rastro, String mensaje) {
            super(mensaje);
            this.rastro = rastro;
        }
    }

    /** La clase y los puntos de cualquier excepción, también las no capturadas. */
    static Rastro de(Throwable error) {
        if (error instanceof MotorFallido) return ((MotorFallido) error).rastro;
        String clase = error.getClass().getName();
        List<String> puntos = new ArrayList<>();
        for (StackTraceElement marco : error.getStackTrace()) {
            if (puntos.size() == MAXIMO_PUNTOS) break;
            if (marco.getLineNumber() <= 0) continue;
            puntos.add(corta(marco.getClassName()) + ":" + marco.getLineNumber() + " " + marco.getMethodName());
        }
        return new Rastro(clase.substring(clase.lastIndexOf('.') + 1), puntos);
    }

    /**
     * Lo que merece ir en un informe, o `null` si no hay nada que arreglar: un
     * aviso nuestro, la contraseña, la red o el sitio que queda en el teléfono.
     */
    static Rastro interno(Throwable error) {
        Throwable origen = error;
        for (int i = 0; i < 8; i++) {
            if (origen instanceof MotorFallido) return ((MotorFallido) origen).rastro;
            String clase = origen.getClass().getName();
            String mensaje = String.valueOf(origen.getMessage());
            if (clase.contains("Password") || clase.startsWith("java.net.") || clase.startsWith("javax.net.")
                || mensaje.contains("ENOSPC")) return null;
            if (origen.getCause() == null || origen.getCause() == origen) break;
            origen = origen.getCause();
        }
        StackTraceElement[] marcos = origen.getStackTrace();
        boolean nuestra = marcos.length > 0 && marcos[0].getClassName().startsWith(NUESTRO);
        String clase = origen.getClass().getName();
        if (nuestra && (DE_AVISO.contains(clase) || clase.startsWith(NUESTRO))) return null;
        return de(origen);
    }

    private static String corta(String clase) {
        if (clase.startsWith(NUESTRO)) return clase.substring(NUESTRO.length());
        String[] partes = clase.split("\\.");
        return partes.length < 2 ? clase : partes[partes.length - 2] + "." + partes[partes.length - 1];
    }

    JSObject json() {
        JSArray lista = new JSArray();
        for (String punto : puntos) lista.put(punto);
        return new JSObject().put("tipo", tipo).put("puntos", lista);
    }

    /** Lo que acompaña a un rechazo de Capacitor, o `null` si no hay nada que contar. */
    static JSObject datos(Throwable error) {
        Rastro rastro = interno(error);
        return rastro == null ? null : new JSObject().put("causa", rastro.json());
    }
}
