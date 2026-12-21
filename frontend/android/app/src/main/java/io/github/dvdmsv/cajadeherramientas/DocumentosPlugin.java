package io.github.dvdmsv.cajadeherramientas;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Process;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileInputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.UUID;

/** Storage Access Framework: el usuario elige el destino, sin acceso general al disco. */
@CapacitorPlugin(name = "Documentos")
public class DocumentosPlugin extends Plugin {
    private static final String INICIO_DE_APLICACION = UUID.randomUUID().toString();
    private static final String CLAVE_CARPETA = "carpeta";
    private static final String CLAVE_JUNTO = "junto";
    private static final int ACCESO_CARPETA = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private volatile Uri carpetaDeGuardado;

    @PluginMethod
    public void inicioDeAplicacion(PluginCall call) {
        call.resolve(new JSObject().put("id", INICIO_DE_APLICACION));
    }

    @PluginMethod
    public void espacioLibre(PluginCall call) {
        call.resolve(new JSObject().put("bytes", getContext().getFilesDir().getUsableSpace()));
    }

    private SharedPreferences ajustes() {
        return ajustes(getContext());
    }

    private static SharedPreferences ajustes(Context context) {
        return context.getSharedPreferences("guardado", Context.MODE_PRIVATE);
    }

    static boolean guardarJunto(Context context) {
        return ajustes(context).getBoolean(CLAVE_JUNTO, false);
    }

    private Uri carpetaPreferida() {
        String arbol = ajustes().getString(CLAVE_CARPETA, null);
        return arbol == null ? null : Uri.parse(arbol);
    }

    private boolean permisoVigente(Uri arbol) {
        for (UriPermission permiso : getContext().getContentResolver().getPersistedUriPermissions()) {
            if (arbol.equals(permiso.getUri()) && permiso.isReadPermission() && permiso.isWritePermission()) return true;
        }
        return false;
    }

    private Uri documentoDelArbol(Uri arbol) {
        return DocumentsContract.buildDocumentUriUsingTree(arbol, DocumentsContract.getTreeDocumentId(arbol));
    }

    private String nombreVisible(Uri uri, String respaldo) {
        String columna = DocumentsContract.Document.COLUMN_DISPLAY_NAME;
        try (Cursor cursor = getContext().getContentResolver().query(uri, new String[]{ columna }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String nombre = cursor.getString(0);
                if (nombre != null && !nombre.trim().isEmpty()) return nombre;
            }
        } catch (Exception ignorada) { }
        return respaldo;
    }

    private JSObject preferenciaDeGuardado() {
        Uri arbol = carpetaPreferida();
        if (arbol == null) return new JSObject().put("modo", guardarJunto(getContext()) ? "junto" : "preguntar");
        String nombre = permisoVigente(arbol) ? nombreVisible(documentoDelArbol(arbol), null) : null;
        return nombre == null
            ? new JSObject().put("modo", "carpeta").put("disponible", false)
            : new JSObject().put("modo", "carpeta").put("disponible", true).put("nombre", nombre);
    }

    @PluginMethod
    public void leerPreferenciaDeGuardado(PluginCall call) {
        call.resolve(preferenciaDeGuardado());
    }

    @PluginMethod
    public void elegirCarpetaPreferida(PluginCall call) {
        abrirSelectorDeCarpeta(call, "carpetaPreferidaElegida", ACCESO_CARPETA | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
    }

    @ActivityCallback
    private void carpetaPreferidaElegida(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(new JSObject().put("elegida", false));
            return;
        }
        Uri nueva = data.getData();
        if (!"content".equals(nueva.getScheme()) || !DocumentsContract.isTreeUri(nueva) ||
            (data.getFlags() & ACCESO_CARPETA) != ACCESO_CARPETA) {
            call.reject("El proveedor no concede acceso de lectura y escritura a esta carpeta.");
            return;
        }
        getBridge().execute(() -> {
            Uri anterior = carpetaPreferida();
            boolean juntoAnterior = guardarJunto(getContext());
            try {
                getContext().getContentResolver().takePersistableUriPermission(nueva, ACCESO_CARPETA);
                if (nombreVisible(documentoDelArbol(nueva), null) == null)
                    throw new IllegalStateException("El proveedor no ha devuelto la carpeta.");
                if (!ajustes().edit().putString(CLAVE_CARPETA, nueva.toString()).remove(CLAVE_JUNTO).commit()) {
                    restaurarPreferencia(anterior, juntoAnterior);
                    throw new IllegalStateException("No se ha podido guardar el ajuste.");
                }
            } catch (Exception e) {
                if (!nueva.equals(anterior)) revocarAcceso(nueva);
                call.reject("No se ha podido conservar el acceso a la carpeta.", e);
                return;
            }
            if (!nueva.equals(anterior)) revocarAcceso(anterior);
            call.resolve(new JSObject().put("elegida", true));
        });
    }

    @PluginMethod
    public void preguntarSiempreAlGuardar(PluginCall call) {
        cambiarModo(call, false);
    }

    @PluginMethod
    public void guardarJuntoAlOriginal(PluginCall call) {
        cambiarModo(call, true);
    }

    private void cambiarModo(PluginCall call, boolean junto) {
        Uri anterior = carpetaPreferida();
        boolean juntoAnterior = guardarJunto(getContext());
        if (!ajustes().edit().remove(CLAVE_CARPETA).putBoolean(CLAVE_JUNTO, junto).commit()) {
            restaurarPreferencia(anterior, juntoAnterior);
            call.reject("No se ha podido cambiar el ajuste de guardado.");
            return;
        }
        revocarAcceso(anterior);
        call.resolve();
    }

    private void restaurarPreferencia(Uri carpeta, boolean junto) {
        ajustes().edit().putString(CLAVE_CARPETA, carpeta == null ? null : carpeta.toString())
            .putBoolean(CLAVE_JUNTO, junto).apply();
    }

    private void revocarAcceso(Uri arbol) {
        if (arbol == null) return;
        try { getContext().getContentResolver().releasePersistableUriPermission(arbol, ACCESO_CARPETA); }
        catch (SecurityException ignorada) { }
    }

    private File origen(PluginCall call) throws Exception {
        String ruta = call.getString("ruta", "");
        Uri uri = Uri.parse(ruta);
        if (!"file".equals(uri.getScheme())) throw new Exception("Origen no válido.");
        File archivo = new File(uri.getPath()).getCanonicalFile();
        File carpeta = new File(getContext().getCacheDir(), "exportaciones").getCanonicalFile();
        if (!archivo.getParentFile().equals(carpeta) || !archivo.isFile())
            throw new Exception("El archivo temporal ya no está disponible.");
        return archivo;
    }

    private String nombreSeguro(PluginCall call) {
        String nombre = call.getString("nombre", "documento")
            .replaceAll("[\\x00-\\x1f\\x7f/\\\\:*?\"<>|]", "").trim();
        return nombre.isEmpty() || nombre.equals(".") || nombre.equals("..") ? "documento" : nombre;
    }

    private void copiar(File origen, Uri destino) throws Exception {
        try (FileInputStream entrada = new FileInputStream(origen);
             OutputStream salida = getContext().getContentResolver().openOutputStream(destino, "wt")) {
            if (salida == null) throw new Exception("No se puede escribir en el destino.");
            byte[] bloque = new byte[64 * 1024];
            int leidos;
            while ((leidos = entrada.read(bloque)) != -1) salida.write(bloque, 0, leidos);
        }
    }

    /**
     * La hoja de compartir de Android. El archivo se copia a `compartir/` con su
     * nombre (la app que lo recibe enseña ése) y se ofrece por FileProvider con
     * permiso de lectura sólo para quien lo reciba. No se borra al volver: la
     * otra app puede leerlo más tarde; se borra en el siguiente arranque.
     */
    @PluginMethod
    public void compartir(PluginCall call) {
        try {
            File archivo = origen(call);
            File dir = new File(new File(getContext().getCacheDir(), "compartir"), UUID.randomUUID().toString());
            if (!dir.mkdirs()) throw new Exception("Sin espacio en la caché.");
            File copia = new File(dir, nombreSeguro(call));
            Files.copy(archivo.toPath(), copia.toPath());
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", copia);
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType(call.getString("tipo", "application/octet-stream"));
            intent.putExtra(Intent.EXTRA_STREAM, uri);
            intent.setClipData(android.content.ClipData.newRawUri(copia.getName(), uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(intent, null));
            call.resolve();
        } catch (Exception e) { call.reject("No se ha podido compartir el archivo.", e); }
    }

    @PluginMethod
    public void imprimir(PluginCall call) {
        try {
            File paginas = origen(call);
            int total = call.getInt("paginas", 0);
            if (total < 1) throw new Exception("No hay páginas que imprimir.");
            String nombre = nombreSeguro(call);
            Activity actividad = getActivity();
            actividad.runOnUiThread(() -> {
                try {
                    if (actividad.isFinishing() || actividad.isDestroyed())
                        throw new IllegalStateException("La actividad ya no está disponible.");
                    PrintManager gestor = actividad.getSystemService(PrintManager.class);
                    if (gestor == null) throw new IllegalStateException("Servicio de impresión no disponible.");
                    PrintAttributes atributos = new PrintAttributes.Builder()
                        .setColorMode(PrintAttributes.COLOR_MODE_COLOR).build();
                    ImpresionPdf documento = new ImpresionPdf(paginas.getParentFile(), paginas, nombre, total, call::resolve);
                    if (gestor.print(nombre, documento, atributos) == null)
                        call.reject("El servicio de impresión no ha aceptado el documento.");
                } catch (Exception e) { call.reject("No se ha podido abrir el servicio de impresión.", e); }
            });
        } catch (Exception e) { call.reject("No se han podido preparar las páginas para imprimir.", e); }
    }

    @PluginMethod
    public void guardar(PluginCall call) {
        Uri arbol = carpetaPreferida();
        if (arbol != null) {
            if (!permisoVigente(arbol) || nombreVisible(documentoDelArbol(arbol), null) == null) {
                call.reject("La carpeta de guardado no está disponible.", "CARPETA_GUARDADO_NO_DISPONIBLE");
                return;
            }
            guardarDocumentoNuevo(call, arbol);
            return;
        }
        if (guardarJunto(getContext())) {
            Uri original = carpetaDelOriginal(call.getString("idCarpetaOriginal"));
            if (original != null) {
                guardarDocumentoNuevo(call, original);
                return;
            }
        }
        try {
            origen(call);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(call.getString("tipo", "application/octet-stream"));
            intent.putExtra(Intent.EXTRA_TITLE, call.getString("nombre", "documento.pdf"));
            startActivityForResult(call, intent, "destinoElegido");
        } catch (Exception e) { call.reject("No se ha podido abrir el selector de archivos.", e); }
    }

    private Uri carpetaDelOriginal(String id) {
        if (id == null) return null;
        PluginHandle puente = getBridge().getPlugin("Llegadas");
        if (puente == null || !(puente.getInstance() instanceof LlegadasPlugin llegadas)) return null;
        Uri original = llegadas.carpetaParaGuardar(id);
        if (original == null ||
            getContext().checkUriPermission(original, Process.myPid(), Process.myUid(),
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED) return null;
        try (Cursor cursor = getContext().getContentResolver().query(documentoDelArbol(original),
                new String[]{ DocumentsContract.Document.COLUMN_FLAGS }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() &&
                (cursor.getInt(0) & DocumentsContract.Document.FLAG_DIR_SUPPORTS_CREATE) != 0) return original;
        } catch (Exception ignorada) { }
        return null;
    }

    @ActivityCallback
    private void destinoElegido(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.resolve(new JSObject().put("guardado", false));
            return;
        }
        Uri destino = result.getData().getData();
        getBridge().execute(() -> {
            try {
                guardarCopia(call, origen(call), destino);
            } catch (Exception e) {
                // ACTION_CREATE_DOCUMENT entrega un documento nuevo, también cuando el nombre ya existe.
                rechazarGuardado(call, destino, e);
            }
        });
    }

    @PluginMethod
    public void elegirCarpetaDeGuardado(PluginCall call) {
        carpetaDeGuardado = null;
        abrirSelectorDeCarpeta(call, "carpetaDeGuardadoElegida", ACCESO_CARPETA);
    }

    private void abrirSelectorDeCarpeta(PluginCall call, String callback, int acceso) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(acceso);
            startActivityForResult(call, intent, callback);
        } catch (Exception e) { call.reject("No se ha podido abrir el selector de carpetas.", e); }
    }

    @ActivityCallback
    private void carpetaDeGuardadoElegida(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(new JSObject().put("elegida", false));
            return;
        }
        Uri arbol = data.getData();
        if (!"content".equals(arbol.getScheme()) || !DocumentsContract.isTreeUri(arbol)
            || (data.getFlags() & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) {
            call.reject("El proveedor no permite escribir en la carpeta elegida.");
            return;
        }
        carpetaDeGuardado = arbol;
        call.resolve(new JSObject().put("elegida", true));
    }

    @PluginMethod
    public void guardarEnCarpeta(PluginCall call) {
        Uri arbol = carpetaDeGuardado;
        if (arbol == null) {
            call.reject("Vuelve a elegir la carpeta de destino.");
            return;
        }
        guardarDocumentoNuevo(call, arbol);
    }

    private void guardarDocumentoNuevo(PluginCall call, Uri arbol) {
        getBridge().execute(() -> {
            Uri nuevo = null;
            try {
                File archivo = origen(call);
                Uri carpeta = documentoDelArbol(arbol);
                // createDocument pide un documento nuevo al proveedor, incluso si hay un nombre igual.
                nuevo = DocumentsContract.createDocument(getContext().getContentResolver(), carpeta,
                    call.getString("tipo", "application/octet-stream"), nombreSeguro(call));
                if (nuevo == null) throw new Exception("El proveedor no ha creado el documento.");
                guardarCopia(call, archivo, nuevo);
            } catch (Exception e) {
                rechazarGuardado(call, nuevo, e);
            }
        });
    }

    private void guardarCopia(PluginCall call, File origen, Uri destino) throws Exception {
        copiar(origen, destino);
        call.resolve(new JSObject().put("guardado", true).put("nombre", nombreVisible(destino, nombreSeguro(call))));
    }

    private void rechazarGuardado(PluginCall call, Uri destinoNuevo, Exception fallo) {
        boolean retirado = destinoNuevo == null;
        if (destinoNuevo != null) {
            try { retirado = DocumentsContract.deleteDocument(getContext().getContentResolver(), destinoNuevo); }
            catch (Exception limpieza) { fallo.addSuppressed(limpieza); }
        }
        call.reject(retirado
            ? "No se ha podido guardar el archivo. Comprueba la carpeta y el espacio disponible."
            : "No se ha podido guardar el archivo completo. El proveedor no ha podido retirarlo de la carpeta.",
            retirado ? "GUARDADO_FALLIDO" : "GUARDADO_INCOMPLETO", fallo);
    }

    @PluginMethod
    public void cerrarCarpetaDeGuardado(PluginCall call) {
        carpetaDeGuardado = null;
        call.resolve();
    }
}
