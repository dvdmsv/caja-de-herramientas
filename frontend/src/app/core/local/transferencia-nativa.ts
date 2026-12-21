const BLOQUE = 512 * 1024;

export interface TransferenciaNativa {
  crear(): Promise<{ id: string }>;
  escribir(opciones: { id: string; data: string }): Promise<void>;
  leer(opciones: { id: string; offset: number }): Promise<{ data: string }>;
  liberar(opciones: { id: string }): Promise<void>;
}

export type FaseNativa = 'entrada' | 'motor' | 'salida' | 'limpieza';
export type InformarFaseNativa = (fase: FaseNativa, hechos?: number, total?: number) => void;

function comprobar(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Operación cancelada.');
}

export async function base64(blob: Blob): Promise<string> {
  return bytesBase64(new Uint8Array(await blob.arrayBuffer()));
}

export function bytesBase64(bytes: Uint8Array): string {
  let binario = '';
  for (let inicio = 0; inicio < bytes.length; inicio += 8192) {
    binario += String.fromCharCode(...bytes.subarray(inicio, inicio + 8192));
  }
  return btoa(binario);
}

/** El puente conserva la entrada y la salida sólo mientras se usa su identificador. */
export async function conTransferenciaNativa<T>(
  motor: TransferenciaNativa, entrada: Blob, signal: AbortSignal,
  operar: (id: string) => Promise<T>, informar?: InformarFaseNativa,
): Promise<T> {
  comprobar(signal);
  const total = Math.ceil(entrada.size / BLOQUE);
  informar?.('entrada', 0, total);
  const { id } = await motor.crear();
  let liberacion: Promise<void> | undefined;
  const liberar = () => liberacion ??= motor.liberar({ id });
  const cancelar = () => { void liberar().catch(() => undefined); };
  signal.addEventListener('abort', cancelar, { once: true });
  let fallo = false;
  try {
    for (let offset = 0; offset < entrada.size; offset += BLOQUE) {
      comprobar(signal);
      const data = await base64(entrada.slice(offset, offset + BLOQUE));
      comprobar(signal);
      await motor.escribir({ id, data });
      comprobar(signal);
      informar?.('entrada', offset / BLOQUE + 1, total);
    }
    comprobar(signal);
    informar?.('motor');
    const resultado = await operar(id);
    comprobar(signal);
    return resultado;
  } catch (error) {
    fallo = true;
    comprobar(signal);
    throw error;
  } finally {
    signal.removeEventListener('abort', cancelar);
    if (!signal.aborted && !fallo) informar?.('limpieza');
    await liberar().catch(error => {
      if (!fallo && !signal.aborted) throw error;
    });
    if (!fallo) comprobar(signal);
  }
}

export async function leerSalidaNativa(
  motor: TransferenciaNativa, id: string, size: number, tipo: string, signal: AbortSignal,
  informar?: InformarFaseNativa,
): Promise<Blob> {
  const total = Math.ceil(size / BLOQUE);
  const bloques: Uint8Array<ArrayBuffer>[] = [];
  informar?.('salida', 0, total);
  for (let offset = 0; offset < size;) {
    comprobar(signal);
    const { data } = await motor.leer({ id, offset });
    comprobar(signal);
    const bytes = Uint8Array.from(atob(data), caracter => caracter.charCodeAt(0));
    if (!bytes.length || bytes.length > BLOQUE || offset + bytes.length > size) {
      throw new Error('No se ha podido leer el resultado completo.');
    }
    bloques.push(bytes);
    offset += bytes.length;
    informar?.('salida', offset === size ? total : Math.floor(offset / BLOQUE), total);
  }
  return new Blob(bloques, { type: tipo });
}
