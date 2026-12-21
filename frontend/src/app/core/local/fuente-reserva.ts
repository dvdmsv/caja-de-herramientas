import type * as MuPDF from 'mupdf';

// MuPDF trae letra para estas escrituras; las pide con su código y no con su nombre.
const CON_LETRA_PROPIA = new Set(['TC', 'SC', 'JP', 'KR']);
let instalada: Promise<void> | undefined;

/**
 * Letra para lo que no traen las de MuPDF.WASM: casillas, flechas, marcos,
 * subíndices, vietnamita, hebreo o árabe. Sin ella no salía un cuadro vacío:
 * el carácter desaparecía sin avisar.
 */
export function instalarFuenteDeReserva(m: typeof MuPDF): Promise<void> {
  return instalada ??= (async () => {
    const respuesta = await fetch(new URL('/assets/fuentes/DejaVuSans.ttf', self.location.origin));
    if (!respuesta.ok) throw new Error('No se ha podido cargar la letra de reserva.');
    // La referencia vive lo mismo que el módulo: MuPDF la guarda entre documentos.
    const fuente = new m.Font('DejaVu Sans', new Uint8Array(await respuesta.arrayBuffer()));
    m.installLoadFontFunction((nombre: string, escritura: string) =>
      nombre === 'undefined' && escritura !== 'undefined' && !CON_LETRA_PROPIA.has(escritura) ? fuente : null);
  })().catch(error => {
    instalada = undefined;
    throw error;
  });
}
