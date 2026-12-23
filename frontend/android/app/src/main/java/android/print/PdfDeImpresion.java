package android.print;

import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;

/**
 * Pide a un adaptador de impresión su PDF sin pasar por el diálogo del sistema.
 * Está en `android.print` porque los constructores de los dos avisos que hay que
 * heredar sólo son visibles dentro de ese paquete.
 */
public final class PdfDeImpresion {
    public interface Aviso {
        void terminado();
        void fallo(String motivo);
    }

    private PdfDeImpresion() { }

    public static void escribir(PrintDocumentAdapter adaptador, PrintAttributes atributos, ParcelFileDescriptor destino,
                                CancellationSignal cancelar, Aviso aviso) {
        adaptador.onStart();
        adaptador.onLayout(null, atributos, cancelar, new PrintDocumentAdapter.LayoutResultCallback() {
            @Override
            public void onLayoutFinished(PrintDocumentInfo info, boolean cambiado) {
                adaptador.onWrite(new PageRange[] { PageRange.ALL_PAGES }, destino, cancelar,
                    new PrintDocumentAdapter.WriteResultCallback() {
                        @Override
                        public void onWriteFinished(PageRange[] paginas) {
                            adaptador.onFinish();
                            aviso.terminado();
                        }

                        @Override
                        public void onWriteFailed(CharSequence error) { terminar(error); }

                        @Override
                        public void onWriteCancelled() { terminar("cancelado"); }
                    });
            }

            @Override
            public void onLayoutFailed(CharSequence error) { terminar(error); }

            @Override
            public void onLayoutCancelled() { terminar("cancelado"); }

            private void terminar(CharSequence motivo) {
                adaptador.onFinish();
                aviso.fallo(String.valueOf(motivo));
            }
        }, null);
    }
}
