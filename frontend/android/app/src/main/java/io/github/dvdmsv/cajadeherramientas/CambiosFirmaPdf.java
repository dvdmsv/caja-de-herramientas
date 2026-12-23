package io.github.dvdmsv.cajadeherramientas;

import com.tom_roush.pdfbox.cos.COSBase;
import com.tom_roush.pdfbox.cos.COSArray;
import com.tom_roush.pdfbox.cos.COSDictionary;
import com.tom_roush.pdfbox.cos.COSName;
import com.tom_roush.pdfbox.cos.COSObject;
import com.tom_roush.pdfbox.cos.COSStream;
import com.tom_roush.pdfbox.cos.COSString;
import com.tom_roush.pdfbox.pdmodel.PDDocument;
import com.tom_roush.pdfbox.pdmodel.PDPage;
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotation;
import com.tom_roush.pdfbox.pdmodel.interactive.annotation.PDAnnotationWidget;
import com.tom_roush.pdfbox.pdmodel.interactive.digitalsignature.PDSignature;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDAcroForm;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDField;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDNonTerminalField;
import com.tom_roush.pdfbox.pdmodel.interactive.form.PDSignatureField;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/** Describe los cambios en cada revisión posterior a una firma. */
final class CambiosFirmaPdf {
    static final String DESCONOCIDOS = "cambios desconocidos";
    static final String CAMBIO_CONTENIDO = "cambios en el contenido";
    static final String SIN_CAMBIOS = "nada";
    private enum Cambio {
        VALIDACION("datos de validación"), FORMULARIO("campos de formulario rellenados"),
        DESCONOCIDO(DESCONOCIDOS), CONTENIDO(CAMBIO_CONTENIDO);

        final String texto;
        Cambio(String texto) { this.texto = texto; }
    }

    // Los prefijos se abren de uno en uno. El presupuesto también acota el
    // trabajo cuando el historial contiene muchos cambios sobre un PDF grande.
    private static final long LIMITE_LECTURA = 512L * 1024 * 1024;
    private static final byte[] STARTXREF = "startxref".getBytes(StandardCharsets.US_ASCII);
    private static final byte[] EOF = "%%EOF".getBytes(StandardCharsets.US_ASCII);
    private static final COSName DSS = COSName.getPDFName("DSS");
    private static final COSName EXTENSIONES = COSName.getPDFName("Extensions");
    // Lo que un programa de firma actualiza en el catálogo sin tocar el documento.
    // Son las mismas claves que admite pyHanko en Web y Windows.
    private static final COSName[] SERVICIO = {EXTENSIONES, COSName.METADATA, COSName.MARK_INFO, COSName.VERSION};
    private static final Set<String> ENLACE_A_PAGINA = Collections.singleton("P");
    private static final Set<String> CLAVES_DSS = new HashSet<>(Arrays.asList("Type", "Certs", "OCSPs", "CRLs", "VRI"));

    /** Los campos que quien firmó dejó bloqueados (`FieldMDP`). */
    static final class Bloqueo {
        private final String accion;
        private final Set<String> campos;

        private Bloqueo(String accion, Set<String> campos) {
            this.accion = accion;
            this.campos = campos;
        }

        static Bloqueo de(PDSignature firma) {
            COSArray referencias = firma.getCOSObject().getCOSArray(COSName.getPDFName("Reference"));
            for (int i = 0; referencias != null && i < referencias.size(); i++) {
                COSBase referencia = referencias.getObject(i);
                if (!(referencia instanceof COSDictionary) || !"FieldMDP".equals(
                        ((COSDictionary) referencia).getNameAsString(COSName.TRANSFORM_METHOD))) continue;
                COSDictionary ajustes = ((COSDictionary) referencia).getCOSDictionary(COSName.TRANSFORM_PARAMS);
                if (ajustes == null) continue;
                Set<String> campos = new HashSet<>();
                COSArray nombres = ajustes.getCOSArray(COSName.FIELDS);
                for (int j = 0; nombres != null && j < nombres.size(); j++) campos.add(nombres.getString(j));
                return new Bloqueo(ajustes.getNameAsString(COSName.getPDFName("Action"), "All"), campos);
            }
            return new Bloqueo("", Collections.emptySet());
        }

        boolean afecta(String nombre) {
            if (accion.isEmpty()) return false;
            boolean nombrado = campos.stream().anyMatch(c -> nombre.equals(c) || nombre.startsWith(c + "."));
            return "Include".equals(accion) ? nombrado : !"Exclude".equals(accion) || !nombrado;
        }
    }

    static String deRevisiones(PDDocument actual, byte[] archivo, int finFirmado, Bloqueo bloqueo,
                               AtomicBoolean cancelado) {
        if (finFirmado <= 0 || finFirmado >= archivo.length || cancelado.get()) return DESCONOCIDOS;
        PDDocument nueva = actual;
        try {
            long xrefFirmado;
            try (PDDocument firmada = abrir(archivo, finFirmado)) {
                xrefFirmado = firmada.getDocument().getStartXref();
                if (xrefFirmado <= 0 || xrefFirmado >= finFirmado) return DESCONOCIDOS;
                // Bytes sueltos al final, sin una revisión nueva que los use.
                if (actual.getDocument().getStartXref() == xrefFirmado) return SIN_CAMBIOS;
                if (xrefAnterior(actual) == xrefFirmado) {
                    if (actual.getDocument().getStartXref() < finFirmado) return DESCONOCIDOS;
                    return comparar(firmada, actual, bloqueo).texto;
                }
            }

            Cambio acumulado = Cambio.VALIDACION;
            long leidos = finFirmado;
            long xrefNueva = actual.getDocument().getStartXref();
            if (xrefNueva < finFirmado || xrefNueva >= archivo.length) return DESCONOCIDOS;
            while (!cancelado.get()) {
                long xref = xrefAnterior(nueva);
                if (xref < xrefFirmado || xref >= xrefNueva || (xref != xrefFirmado && xref < finFirmado)) {
                    return DESCONOCIDOS;
                }
                int fin = xref == xrefFirmado ? finFirmado
                        : finDeRevision(archivo, (int) xref, (int) xrefNueva, cancelado);
                if (fin <= xref || (leidos += fin) > LIMITE_LECTURA || cancelado.get()) return DESCONOCIDOS;
                if (xref == xrefFirmado) {
                    try (PDDocument anterior = abrir(archivo, fin)) {
                        return acumular(acumulado, anterior, nueva, bloqueo).texto;
                    }
                }
                PDDocument anterior = abrir(archivo, fin);
                try {
                    if (anterior.getDocument().getStartXref() != xref) return DESCONOCIDOS;
                    acumulado = acumular(acumulado, anterior, nueva, bloqueo);
                    if (nueva != actual) nueva.close();
                    nueva = anterior;
                } finally {
                    if (nueva != anterior) anterior.close();
                }
                xrefNueva = xref;
            }
        } catch (Exception e) {
            return DESCONOCIDOS;
        } finally {
            if (nueva != actual) try { nueva.close(); } catch (IOException ignored) {}
        }
        return DESCONOCIDOS;
    }

    private static Cambio acumular(Cambio acumulado, PDDocument anterior, PDDocument actual,
                                   Bloqueo bloqueo) throws Exception {
        if (acumulado == Cambio.CONTENIDO) return acumulado;
        Cambio diferencia = comparar(anterior, actual, bloqueo);
        return diferencia.ordinal() > acumulado.ordinal() ? diferencia : acumulado;
    }

    private static PDDocument abrir(byte[] archivo, int fin) throws IOException {
        return PDDocument.load(new ByteArrayInputStream(archivo, 0, fin));
    }

    private static long xrefAnterior(PDDocument documento) {
        return documento.getDocument().getTrailer().getLong(COSName.PREV, -1);
    }

    // La zona comprendida entre dos tablas de referencias contiene el
    // cierre de la primera revisión. Las zonas visitadas no se solapan.
    private static int finDeRevision(byte[] archivo, int xref, int hasta, AtomicBoolean cancelado) {
        int fin = -1;
        for (int i = xref + 1; i + STARTXREF.length < hasta; i++) {
            if ((i & 65535) == 0 && cancelado.get()) return -1;
            if (!espacio(archivo[i - 1]) || !coincide(archivo, i, hasta, STARTXREF)) continue;
            int j = i + STARTXREF.length;
            if (!espacio(archivo[j])) continue;
            j = saltarEspacios(archivo, j, hasta);
            int inicial = j;
            long valor = 0;
            while (j < hasta && archivo[j] >= '0' && archivo[j] <= '9' && valor <= xref) {
                valor = valor * 10 + archivo[j++] - '0';
            }
            if (j == inicial || valor != xref || j == hasta || !espacio(archivo[j])) continue;
            j = saltarEspacios(archivo, j, hasta);
            if (!coincide(archivo, j, hasta, EOF)) continue;
            int cierre = j + EOF.length;
            if (cierre < hasta && !espacio(archivo[cierre])) continue;
            if (fin != -1) return -1;
            fin = saltarEspacios(archivo, cierre, hasta);
            i = cierre - 1;
        }
        return fin;
    }

    private static boolean coincide(byte[] archivo, int inicio, int hasta, byte[] texto) {
        if (inicio + texto.length > hasta) return false;
        for (int i = 0; i < texto.length; i++) if (archivo[inicio + i] != texto[i]) return false;
        return true;
    }

    private static int saltarEspacios(byte[] archivo, int inicio, int hasta) {
        while (inicio < hasta && espacio(archivo[inicio])) inicio++;
        return inicio;
    }

    private static boolean espacio(byte valor) {
        return valor == 0 || valor == ' ' || valor == '\t' || valor == '\r' || valor == '\n' || valor == '\f';
    }

    private static Cambio comparar(PDDocument anterior, PDDocument actual, Bloqueo bloqueo) throws Exception {
        if (anterior.getNumberOfPages() != actual.getNumberOfPages()) return Cambio.CONTENIDO;
        PDAcroForm formAnterior = anterior.getDocumentCatalog().getAcroForm(null);
        PDAcroForm formActual = actual.getDocumentCatalog().getAcroForm(null);
        Map<String, PDField> previos = CertificacionPdf.campos(formAnterior);
        Map<String, PDField> nuevos = CertificacionPdf.campos(formActual);
        Set<COSDictionary> widgetsPrevios = widgets(previos);
        Set<COSDictionary> widgetsNuevos = widgets(nuevos);
        for (int i = 0; i < anterior.getNumberOfPages(); i++) {
            PDPage a = anterior.getPage(i), b = actual.getPage(i);
            if (!mismaPagina(a, b) ||
                    !mismasAnotaciones(a, b, widgetsPrevios, widgetsNuevos)) return Cambio.CONTENIDO;
        }
        COSDictionary raizAnterior = anterior.getDocumentCatalog().getCOSObject();
        COSDictionary raizActual = actual.getDocumentCatalog().getCOSObject();
        if (!iguales(sin(sin(raizAnterior, COSName.PAGES, COSName.ACRO_FORM, DSS), SERVICIO),
                     sin(sin(raizActual, COSName.PAGES, COSName.ACRO_FORM, DSS), SERVICIO))
                || !iguales(formulario(formAnterior), formulario(formActual))) return Cambio.CONTENIDO;

        boolean formulario = false;
        COSBase dssPrevio = raizAnterior.getDictionaryObject(DSS);
        COSBase dssActual = raizActual.getDictionaryObject(DSS);
        boolean validacion = !iguales(dssPrevio, dssActual);
        if (validacion && !actualizaDss(dssPrevio, dssActual)) return Cambio.CONTENIDO;
        for (COSName clave : SERVICIO) {
            validacion |= !iguales(raizAnterior.getDictionaryObject(clave), raizActual.getDictionaryObject(clave));
        }
        validacion |= !iguales(anterior.getDocument().getTrailer().getDictionaryObject(COSName.INFO),
                actual.getDocument().getTrailer().getDictionaryObject(COSName.INFO));

        for (Map.Entry<String, PDField> registro : previos.entrySet()) {
            PDField a = registro.getValue(), b = nuevos.get(registro.getKey());
            if (b == null || !a.getClass().equals(b.getClass())) return Cambio.CONTENIDO;
            if (iguales(a.getCOSObject(), b.getCOSObject())) continue;
            // Un nodo que sólo agrupa campos cambia con ellos, y a ellos se los mira aparte.
            if (a instanceof PDNonTerminalField && iguales(sin(a.getCOSObject(), COSName.KIDS),
                    sin(b.getCOSObject(), COSName.KIDS))) continue;
            // Firmar una casilla que ya estaba preparada es rellenarla; cambiar una firma, no.
            if (a instanceof PDSignatureField && ((PDSignatureField) a).getSignature() != null) return Cambio.CONTENIDO;
            if (!soloCambioElValor(a, b) || bloqueo.afecta(registro.getKey())) return Cambio.CONTENIDO;
            formulario = true;
        }

        for (Map.Entry<String, PDField> registro : nuevos.entrySet()) {
            if (previos.containsKey(registro.getKey())) continue;
            if (!(registro.getValue() instanceof PDSignatureField)) return Cambio.CONTENIDO;
            PDSignatureField campo = (PDSignatureField) registro.getValue();
            PDSignature firma = campo.getSignature();
            if (firma != null && "ETSI.RFC3161".equals(firma.getSubFilter()) &&
                    "DocTimeStamp".equals(firma.getCOSObject().getNameAsString(COSName.TYPE))) {
                if (esVisible(campo)) return Cambio.CONTENIDO;
                validacion = true;
            } else {
                if ((firma != null || esVisible(campo)) && bloqueo.afecta(registro.getKey())) return Cambio.CONTENIDO;
                formulario = true;
            }
        }
        if (formulario) return Cambio.FORMULARIO;
        return validacion ? Cambio.VALIDACION : Cambio.DESCONOCIDO;
    }

    private static boolean actualizaDss(COSBase previo, COSBase actual) throws Exception {
        if (!esDiccionario(actual) || (previo != null && !esDiccionario(previo))) return false;
        COSDictionary a = previo == null ? new COSDictionary() : (COSDictionary) previo;
        COSDictionary b = (COSDictionary) actual;
        for (COSName clave : b.keySet()) if (!CLAVES_DSS.contains(clave.getName())) return false;
        if (!sonFlujosDer(b, "Certs", "CRLs", "OCSPs")) return false;
        COSName vri = COSName.getPDFName("VRI");
        COSBase antes = a.getDictionaryObject(vri), despues = b.getDictionaryObject(vri);
        if (antes == null && despues == null) return true;
        if (!esDiccionario(despues) || (antes != null && !esDiccionario(antes))) return false;
        COSDictionary entradasPrevias = antes == null ? new COSDictionary() : (COSDictionary) antes;
        COSDictionary entradas = (COSDictionary) despues;
        for (COSName huella : entradasPrevias.keySet()) {
            if (!iguales(entradasPrevias.getDictionaryObject(huella), entradas.getDictionaryObject(huella))) return false;
        }
        for (COSName huella : entradas.keySet()) {
            if (!entradasPrevias.containsKey(huella) &&
                    (!huella.getName().matches("[0-9A-F]{40}") || !esEntradaVri(entradas.getDictionaryObject(huella)))) {
                return false;
            }
        }
        return true;
    }

    private static boolean esEntradaVri(COSBase objeto) {
        if (!esDiccionario(objeto)) return false;
        COSDictionary entrada = (COSDictionary) objeto;
        for (COSName clave : entrada.keySet()) {
            switch (clave.getName()) {
                case "Type": case "Cert": case "CRL": case "OCSP":
                    break;
                case "TU":
                    if (!(entrada.getDictionaryObject(clave) instanceof COSString)) return false;
                    break;
                case "TS":
                    if (!(entrada.getItem(clave) instanceof COSObject)
                            || !(entrada.getDictionaryObject(clave) instanceof COSStream)) return false;
                    break;
                default: return false;
            }
        }
        return sonFlujosDer(entrada, "Cert", "CRL", "OCSP");
    }

    private static boolean sonFlujosDer(COSDictionary diccionario, String... nombres) {
        for (String nombre : nombres) {
            COSBase objeto = diccionario.getDictionaryObject(COSName.getPDFName(nombre));
            if (objeto == null) continue;
            if (!(objeto instanceof COSArray)) return false;
            for (COSBase elemento : (COSArray) objeto) {
                if (!(elemento instanceof COSObject) || !(((COSObject) elemento).getObject() instanceof COSStream)) return false;
            }
        }
        return true;
    }

    private static boolean esDiccionario(COSBase objeto) {
        return objeto instanceof COSDictionary && !(objeto instanceof COSStream);
    }

    private static boolean esVisible(PDSignatureField campo) {
        for (PDAnnotationWidget widget : campo.getWidgets()) {
            if (widget.getRectangle() != null && (widget.getRectangle().getWidth() != 0
                    || widget.getRectangle().getHeight() != 0)) return true;
        }
        return false;
    }

    private static boolean soloCambioElValor(PDField a, PDField b) throws Exception {
        if (iguales(a.getCOSObject().getDictionaryObject(COSName.V), b.getCOSObject().getDictionaryObject(COSName.V))
                || !iguales(sin(a.getCOSObject(), COSName.V, COSName.AS, COSName.AP, COSName.KIDS),
                           sin(b.getCOSObject(), COSName.V, COSName.AS, COSName.AP, COSName.KIDS))) return false;
        List<PDAnnotationWidget> aa = a.getWidgets(), bb = b.getWidgets();
        if (aa.size() != bb.size()) return false;
        for (int i = 0; i < aa.size(); i++) {
            if (!iguales(sin(aa.get(i).getCOSObject(), COSName.V, COSName.AS, COSName.AP),
                         sin(bb.get(i).getCOSObject(), COSName.V, COSName.AS, COSName.AP))) return false;
        }
        return true;
    }

    private static COSDictionary formulario(PDAcroForm form) {
        return form == null ? new COSDictionary() : sin(form.getCOSObject(), COSName.FIELDS, COSName.SIG_FLAGS);
    }

    private static boolean mismaPagina(PDPage a, PDPage b) throws Exception {
        return a.getRotation() == b.getRotation()
                && a.getMediaBox().toString().equals(b.getMediaBox().toString())
                && a.getCropBox().toString().equals(b.getCropBox().toString())
                && iguales(a.getResources() == null ? null : a.getResources().getCOSObject(),
                           b.getResources() == null ? null : b.getResources().getCOSObject())
                && iguales(sin(a.getCOSObject(), COSName.ANNOTS, COSName.RESOURCES),
                           sin(b.getCOSObject(), COSName.ANNOTS, COSName.RESOURCES));
    }

    private static Set<COSDictionary> widgets(Map<String, PDField> campos) {
        Set<COSDictionary> registrados = new HashSet<>();
        for (PDField campo : campos.values()) {
            for (PDAnnotationWidget widget : campo.getWidgets()) registrados.add(widget.getCOSObject());
        }
        return registrados;
    }

    private static List<COSDictionary> otrasAnotaciones(PDPage pagina, Set<COSDictionary> widgets) throws Exception {
        List<COSDictionary> anotaciones = new ArrayList<>();
        for (PDAnnotation anotacion : pagina.getAnnotations()) {
            if (!widgets.contains(anotacion.getCOSObject())) anotaciones.add(anotacion.getCOSObject());
        }
        return anotaciones;
    }

    private static boolean mismasAnotaciones(PDPage a, PDPage b, Set<COSDictionary> widgetsA,
                                            Set<COSDictionary> widgetsB) throws Exception {
        List<COSDictionary> aa = otrasAnotaciones(a, widgetsA), bb = otrasAnotaciones(b, widgetsB);
        if (aa.size() != bb.size()) return false;
        for (int i = 0; i < aa.size(); i++) if (!iguales(aa.get(i), bb.get(i))) return false;
        return true;
    }

    private static COSDictionary sin(COSDictionary original, COSName... claves) {
        COSDictionary copia = new COSDictionary(original);
        for (COSName clave : claves) copia.removeItem(clave);
        return copia;
    }

    private static boolean iguales(COSBase a, COSBase b) throws Exception {
        return Arrays.equals(CertificacionPdf.hash(a, ENLACE_A_PAGINA),
                             CertificacionPdf.hash(b, ENLACE_A_PAGINA));
    }
}
