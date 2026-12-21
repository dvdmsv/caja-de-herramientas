import { Zip, ZipDeflate } from 'fflate';
import type { EntradaMotor, ResultadoMotor } from './tipos';

const TAMANO_BLOQUE = 256 * 1024;

export async function crearZip(entradas: EntradaMotor[], nombre: string): Promise<ResultadoMotor> {
  if (!entradas.length) throw new Error('Elige los archivos que quieres guardar en el ZIP.');
  const partes: Blob[] = [];
  const paquete = new Zip((error, bloque) => {
    if (error) throw error;
    partes.push(new Blob([bloque]));
  });
  const usados = new Set<string>();
  for (const archivo of entradas) {
    let nombreEntrada = archivo.name;
    const punto = nombreEntrada.lastIndexOf('.');
    const base = punto > 0 ? nombreEntrada.slice(0, punto) : nombreEntrada;
    const extension = punto > 0 ? nombreEntrada.slice(punto) : '';
    let copia = 2;
    while (usados.has(nombreEntrada.toLowerCase())) nombreEntrada = `${base}-${copia++}${extension}`;
    usados.add(nombreEntrada.toLowerCase());

    const entrada = new ZipDeflate(nombreEntrada, { level: 1 });
    paquete.add(entrada);
    for (let inicio = 0; inicio < archivo.blob.size; inicio += TAMANO_BLOQUE) {
      const datos = await archivo.blob.slice(inicio, inicio + TAMANO_BLOQUE).arrayBuffer();
      entrada.push(new Uint8Array(datos));
    }
    entrada.push(new Uint8Array(), true);
  }
  paquete.end();
  return { archivos: [{ name: nombre.replace(/(?:\.zip)?$/i, '.zip'),
    blob: new Blob(partes, { type: 'application/zip' }) }] };
}
