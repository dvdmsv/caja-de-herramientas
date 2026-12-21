package io.github.dvdmsv.cajadeherramientas;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Lo que llega de otras apps por «Abrir con» o «Compartir». Se copia a la caché
 * enseguida, mientras dura el permiso de lectura que Android da con el intent,
 * y la página lo recoge con `tomar()` cuando se le avisa con «llegada».
 */
@CapacitorPlugin(name = "Llegadas")
public class LlegadasPlugin extends Plugin {
    /** El mismo tope que un archivo elegido dentro de la app (`MAXIMO_ARCHIVO`). */
    private static final long MAXIMO = 50L * 1024 * 1024;
    /** Tope del espacio de trabajo Android (`CUOTA_LOCAL`), también para las copias aún pendientes. */
    private static final long MAXIMO_LLEGADAS = 250L * 1024 * 1024;
    private static final int MAXIMO_CARPETA = 500;
    /** Para no recoger dos veces el intent con que se abrió la actividad. */
    private static final String RECOGIDO = "io.github.dvdmsv.cajadeherramientas.RECOGIDO";
    private final List<JSArray> pendientes = new ArrayList<>();
    private volatile List<Documento> carpetaElegida = Collections.emptyList();
    private final Map<Uri, String> carpetasEscribibles = new HashMap<>();

    private record Documento(Uri uri, String nombre, String tipo, long tamano) {}
    private record DatosRecibidos(String nombre, long tamano) {}

    private File carpeta() { return new File(getContext().getCacheDir(), "llegadas"); }

    @Override
    public void load() {
        recoger(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        recoger(intent);
    }

    static List<Uri> uris(Intent intent) {
        Set<Uri> lista = new LinkedHashSet<>();
        String accion = intent.getAction();
        if (Intent.ACTION_VIEW.equals(accion)) {
            agregarUri(lista, intent.getData());
        } else if (Intent.ACTION_SEND.equals(accion)) {
            agregarUri(lista, IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class));
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(accion)) {
            List<?> varias = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (varias != null) {
                for (Object entrada : varias) {
                    if (entrada instanceof Uri uri) agregarUri(lista, uri);
                }
            }
        } else {
            return Collections.emptyList();
        }
        // Algunos remitentes sólo dan los archivos mediante ClipData. El mismo
        // URI suele estar también en EXTRA_STREAM para compatibilidad.
        ClipData datos = intent.getClipData();
        if (datos != null) {
            for (int i = 0; i < datos.getItemCount(); i++) agregarUri(lista, datos.getItemAt(i).getUri());
        }
        return new ArrayList<>(lista);
    }

    private static void agregarUri(Set<Uri> lista, Uri uri) {
        if (uri != null && ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) lista.add(uri);
    }

    private void recoger(Intent intent) {
        if (intent == null || intent.getBooleanExtra(RECOGIDO, false)) return;
        List<Uri> lista = uris(intent);
        if (lista.isEmpty()) return;
        intent.putExtra(RECOGIDO, true);
        getBridge().execute(() -> {
            JSArray nuevos = new JSArray();
            long libres = libresParaLlegadas();
            for (Uri uri : lista) {
                DatosRecibidos datos = datosRecibidos(uri);
                try {
                    JSObject copia = copiarRecibido(uri, datos, intent.getType(), libres);
                    nuevos.put(copia);
                    libres -= copia.optLong("tamano", 0);
                } catch (Exception e) {
                    nuevos.put(new JSObject().put("nombre", datos.nombre()).put("error", true));
                }
            }
            synchronized (pendientes) { pendientes.add(nuevos); }
            notifyListeners("llegada", new JSObject(), true);
        });
    }

    private long libresParaLlegadas() {
        long libres = MAXIMO_LLEGADAS;
        File[] carpetas = carpeta().listFiles();
        if (carpetas != null) {
            for (File directorio : carpetas) {
                File[] archivos = directorio.listFiles();
                if (archivos == null) continue;
                for (File archivo : archivos) libres -= archivo.length();
            }
        }
        return Math.max(0, libres);
    }

    private JSObject copiarRecibido(Uri uri, DatosRecibidos datos, String tipoDeEnvio, long libres) throws IOException {
        String nombre = datos.nombre();
        String tipo = getContext().getContentResolver().getType(uri);
        if (tipo == null || tipo.equals("application/octet-stream")) tipo = tipoDeEnvio;
        if ("application/pdf".equalsIgnoreCase(tipo) && !nombre.toLowerCase(Locale.ROOT).endsWith(".pdf")) {
            nombre += ".pdf";
        }
        if (datos.tamano() > MAXIMO) return new JSObject().put("nombre", nombre).put("grande", true);
        if (libres <= 0 || datos.tamano() > libres) return sinCuota(nombre);
        long limite = Math.min(MAXIMO, libres);
        JSObject copia = copiar(uri, nombre, tipo, limite);
        return limite < MAXIMO && copia.optBoolean("grande") ? sinCuota(nombre) : copia;
    }

    private static JSObject sinCuota(String nombre) {
        return new JSObject().put("nombre", nombre).put("sinCuota", true);
    }

    private JSObject copiar(Uri uri, String nombre, String tipo, long limite) throws IOException {
        long disponible = getContext().getCacheDir().getUsableSpace();
        if (disponible <= 0) return new JSObject().put("nombre", nombre).put("sinEspacio", true);
        File dir = new File(carpeta(), UUID.randomUUID().toString());
        if (!dir.mkdirs()) throw new IOException("Sin espacio en la caché.");
        File destino = new File(dir, nombre);
        long total = 0;
        boolean completa = false;
        try {
            try (InputStream entrada = getContext().getContentResolver().openInputStream(uri);
                 OutputStream salida = new FileOutputStream(destino)) {
                if (entrada == null) throw new IOException("No se puede leer.");
                byte[] bloque = new byte[64 * 1024];
                int leidos;
                while ((leidos = entrada.read(bloque)) != -1) {
                    total += leidos;
                    if (total > limite) return new JSObject().put("nombre", nombre).put("grande", true);
                    if (total > disponible) return new JSObject().put("nombre", nombre).put("sinEspacio", true);
                    salida.write(bloque, 0, leidos);
                }
            }
            completa = true;
            return new JSObject().put("ruta", Uri.fromFile(destino).toString()).put("nombre", nombre)
                .put("tipo", tipo == null ? "" : tipo).put("tamano", total);
        } finally {
            if (!completa) MotorGhostscript.borrar(dir);
        }
    }

    /** El nombre y el tamaño declarado. La copia comprueba el límite aunque el tamaño no sea fiable. */
    private DatosRecibidos datosRecibidos(Uri uri) {
        String nombre = null;
        long tamano = -1;
        String[] columnas = { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        try (Cursor cursor = getContext().getContentResolver().query(uri, columnas, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int campoNombre = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int campoTamano = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (campoNombre >= 0) nombre = cursor.getString(campoNombre);
                if (campoTamano >= 0 && !cursor.isNull(campoTamano)) tamano = cursor.getLong(campoTamano);
            }
        } catch (Exception ignorado) { }
        if (nombre == null) nombre = uri.getLastPathSegment();
        return new DatosRecibidos(nombreSeguro(nombre), tamano);
    }

    private static String nombreSeguro(String nombre) {
        nombre = nombre == null ? "" : nombre.replaceAll("[\\x00-\\x1f\\x7f/\\\\:*?\"<>|]", "").trim();
        if (nombre.length() > 160) nombre = nombre.substring(nombre.length() - 160);
        return nombre.isEmpty() || nombre.equals(".") || nombre.equals("..") ? "archivo" : nombre;
    }

    @PluginMethod
    public void elegirCarpetaDeEntrada(PluginCall call) {
        carpetaElegida = Collections.emptyList();
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (DocumentosPlugin.guardarJunto(getContext())) intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            startActivityForResult(call, intent, "carpetaDeEntradaElegida");
        } catch (Exception e) { call.reject("No se ha podido abrir el selector de carpetas.", e); }
    }

    @ActivityCallback
    private void carpetaDeEntradaElegida(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(new JSObject().put("elegida", false));
            return;
        }
        Uri arbol = data.getData();
        if (!ContentResolver.SCHEME_CONTENT.equals(arbol.getScheme()) || !DocumentsContract.isTreeUri(arbol)) {
            call.reject("La carpeta elegida no está disponible.");
            return;
        }
        boolean permiteGuardar = DocumentosPlugin.guardarJunto(getContext()) &&
            (data.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0;
        getBridge().execute(() -> listarCarpeta(call, arbol, permiteGuardar));
    }

    private void listarCarpeta(PluginCall call, Uri arbol, boolean permiteGuardar) {
        try {
            JSArray admitidas = call.getArray("extensiones", new JSArray());
            Set<String> extensiones = new HashSet<>();
            for (int i = 0; i < admitidas.length(); i++) extensiones.add(admitidas.getString(i));
            Uri hijos = DocumentsContract.buildChildDocumentsUriUsingTree(arbol, DocumentsContract.getTreeDocumentId(arbol));
            String[] columnas = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE };
            List<Documento> lista = new ArrayList<>();
            try (Cursor cursor = getContext().getContentResolver().query(hijos, columnas, null, null, null)) {
                if (cursor == null) throw new IOException("El proveedor no ha devuelto los archivos de la carpeta.");
                while (cursor.moveToNext()) {
                    String tipo = cursor.getString(2);
                    if (DocumentsContract.Document.MIME_TYPE_DIR.equals(tipo) || cursor.isNull(0)) continue;
                    String nombre = nombreSeguro(cursor.getString(1));
                    int punto = nombre.lastIndexOf('.');
                    if (punto < 1 || !extensiones.contains(nombre.substring(punto + 1).toLowerCase(Locale.ROOT))) continue;
                    Uri uri = DocumentsContract.buildDocumentUriUsingTree(arbol, cursor.getString(0));
                    lista.add(new Documento(uri, nombre, tipo, cursor.isNull(3) ? -1 : cursor.getLong(3)));
                }
            }
            lista.sort(Comparator.comparing(Documento::nombre, String.CASE_INSENSITIVE_ORDER).thenComparing(Documento::nombre));
            List<Documento> seleccion = new ArrayList<>(lista.subList(0, Math.min(lista.size(), MAXIMO_CARPETA)));
            JSArray archivos = new JSArray();
            for (int id = 0; id < seleccion.size(); id++) {
                Documento archivo = seleccion.get(id);
                archivos.put(new JSObject().put("id", id).put("nombre", archivo.nombre()).put("tamano", archivo.tamano()));
            }
            carpetaElegida = seleccion;
            JSObject resultado = new JSObject().put("elegida", true).put("archivos", archivos)
                .put("sobran", lista.size() - seleccion.size());
            if (permiteGuardar && !seleccion.isEmpty()) {
                synchronized (carpetasEscribibles) {
                    resultado.put("idCarpetaOriginal", carpetasEscribibles.computeIfAbsent(arbol, ruta -> UUID.randomUUID().toString()));
                }
            }
            call.resolve(resultado);
        } catch (Exception e) { call.reject("No se ha podido leer la carpeta elegida.", e); }
    }

    /** Sólo los árboles autorizados desde el selector pueden ser destinos junto al original. */
    Uri carpetaParaGuardar(String id) {
        synchronized (carpetasEscribibles) {
            for (Map.Entry<Uri, String> entrada : carpetasEscribibles.entrySet()) {
                if (entrada.getValue().equals(id)) return entrada.getKey();
            }
        }
        return null;
    }

    @PluginMethod
    public void copiarDeCarpeta(PluginCall call) {
        int id = call.getInt("id", -1);
        List<Documento> seleccion = carpetaElegida;
        if (id < 0 || id >= seleccion.size()) {
            call.reject("Vuelve a elegir la carpeta de entrada.");
            return;
        }
        Documento archivo = seleccion.get(id);
        long limite = Math.max(0, Math.min(MAXIMO, call.getInt("maximo", (int) MAXIMO)));
        getBridge().execute(() -> {
            try { call.resolve(copiar(archivo.uri(), archivo.nombre(), archivo.tipo(), limite)); }
            catch (Exception e) { call.reject("No se ha podido leer el archivo de la carpeta.", e); }
        });
    }

    @PluginMethod
    public void cerrarCarpetaDeEntrada(PluginCall call) {
        carpetaElegida = Collections.emptyList();
        call.resolve();
    }

    @PluginMethod
    public void tomar(PluginCall call) {
        JSArray llegadas = new JSArray();
        synchronized (pendientes) {
            for (JSArray llegada : pendientes) llegadas.put(llegada);
            pendientes.clear();
        }
        call.resolve(new JSObject().put("llegadas", llegadas));
    }

    /** Borra las copias ya leídas por la página. */
    @PluginMethod
    public void soltar(PluginCall call) {
        try {
            File raiz = carpeta().getCanonicalFile();
            JSArray rutas = call.getArray("rutas", new JSArray());
            for (int i = 0; i < rutas.length(); i++) {
                Uri uri = Uri.parse(rutas.getString(i));
                if (!"file".equals(uri.getScheme())) continue;
                File dir = new File(uri.getPath()).getCanonicalFile().getParentFile();
                if (dir != null && raiz.equals(dir.getParentFile())) MotorGhostscript.borrar(dir);
            }
            call.resolve();
        } catch (Exception e) { call.reject("No se han podido borrar las copias.", e); }
    }
}
