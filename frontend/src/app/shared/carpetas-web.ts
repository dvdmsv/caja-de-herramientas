import { anotarOrigen } from '../core/origen-archivo';
import { encaja } from './tipos-archivo';
import { avisoInfo, elegirArchivoDeCarpeta, mensajeDeError } from './notify';

const MAXIMO_CARPETA = 500;

type VentanaConCarpetas = Window & {
  showDirectoryPicker?: (opciones: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
};

export function admiteEntradaDeCarpetaWeb(): boolean {
  return typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input');
}

export function archivosDeCarpetaWeb(archivos: File[], acepta: string): { archivos: File[]; sobran: number } {
  const compatibles = archivos
    .filter(archivo => /^[^/]+\/[^/]+$/.test(archivo.webkitRelativePath) && encaja(archivo, acepta))
    .sort((a, b) => compararNombres(a.name.toLowerCase(), b.name.toLowerCase()) || compararNombres(a.name, b.name));
  return { archivos: compatibles.slice(0, MAXIMO_CARPETA), sobran: Math.max(0, compatibles.length - MAXIMO_CARPETA) };
}

function compararNombres(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function leerCarpetaDeOrigenWeb(acepta: string, multiple: boolean): Promise<File[]> {
  const carpeta = await elegirDestinoDeCarpetaWeb();
  if (!carpeta) return [];
  const entradas = carpeta as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
  const compatibles: File[] = [];
  let fallidos = 0;
  for await (const entrada of entradas.values()) {
    if (entrada.kind !== 'file') continue;
    try {
      const archivo = await (entrada as FileSystemFileHandle).getFile();
      if (encaja(archivo, acepta)) compatibles.push(archivo);
    } catch { fallidos++; }
  }
  compatibles.sort((a, b) => compararNombres(a.name.toLowerCase(), b.name.toLowerCase()) || compararNombres(a.name, b.name));
  const archivos = compatibles.slice(0, MAXIMO_CARPETA);
  const sobran = compatibles.length - archivos.length;
  const avisos = [
    !compatibles.length && 'La carpeta no contiene archivos compatibles.',
    sobran && `Quedan ${sobran} archivos fuera del límite de 500 por carpeta.`,
    fallidos && `No se han podido leer ${fallidos} archivos.`,
  ].filter(Boolean);
  const indice = multiple ? null : await elegirArchivoDeCarpeta(archivos.map(archivo => archivo.name));
  const elegidos = multiple ? archivos : indice === null ? [] : [archivos[indice]];
  const origen = { plataforma: 'web' as const, carpeta };
  for (const archivo of elegidos) anotarOrigen(archivo, origen);
  if (avisos.length) avisoInfo(avisos.join(' '));
  return elegidos;
}

export function admiteDestinoDeCarpetaWeb(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext &&
    typeof (window as VentanaConCarpetas).showDirectoryPicker === 'function';
}

export async function elegirDestinoDeCarpetaWeb(): Promise<FileSystemDirectoryHandle | null> {
  if (!admiteDestinoDeCarpetaWeb()) return null;
  try {
    // El selector necesita la activación del botón, antes de leer el primer resultado.
    return await (window as VentanaConCarpetas).showDirectoryPicker!({ mode: 'readwrite' });
  } catch (error) {
    if (tieneNombre(error, 'AbortError')) return null;
    throw error;
  }
}

export async function guardarTodosEnWeb(archivos: { nombre: string; contenido: () => Promise<Blob> }[]): Promise<number> {
  if (!archivos.length) return 0;
  const carpeta = await elegirDestinoDeCarpetaWeb();
  if (!carpeta) return 0;

  return conBloqueoDeGuardado(async () => {
    let guardados = 0;
    for (const { nombre, contenido } of archivos) {
      try {
        await guardarArchivo(carpeta, nombre, await contenido());
        guardados++;
      } catch (error) {
        const detalle = mensajeDeError(error, error instanceof Error ? error.message : 'Error de escritura.');
        throw new Error(`Se han guardado ${guardados} de ${archivos.length}. No se ha podido guardar «${nombre}». ${detalle}`,
          { cause: error });
      }
    }
    return guardados;
  });
}

function conBloqueoDeGuardado<T>(guardar: () => Promise<T>): Promise<T> {
  // Las pestañas del mismo origen comparten el bloqueo de la reserva de nombres.
  return navigator.locks ? navigator.locks.request('caja-guardar-en-carpeta', guardar) : guardar();
}

export function guardarEnCarpetaWeb(carpeta: FileSystemDirectoryHandle, nombre: string, blob: Blob): Promise<string> {
  return conBloqueoDeGuardado(() => guardarArchivo(carpeta, nombre, blob));
}

async function guardarArchivo(carpeta: FileSystemDirectoryHandle, solicitado: string, blob: Blob): Promise<string> {
  const nombre = solicitado.split(/[\\/]/).at(-1)?.replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
    .trim().replace(/[. ]+$/, '') || 'resultado';
  const punto = nombre.lastIndexOf('.');
  const base = punto > 0 ? nombre.slice(0, punto) : nombre;
  const extension = punto > 0 ? nombre.slice(punto) : '';

  for (let numero = 0; numero < 1000; numero++) {
    const candidato = numero === 0 ? nombre : `${base} (${numero})${extension}`;
    try {
      await carpeta.getFileHandle(candidato);
      continue;
    } catch (error) {
      if (tieneNombre(error, 'TypeMismatchError')) continue;
      if (!tieneNombre(error, 'NotFoundError')) throw error;
    }
    let archivo: FileSystemFileHandle;
    try {
      archivo = await carpeta.getFileHandle(candidato, { create: true });
    } catch (error) {
      if (tieneNombre(error, 'TypeMismatchError')) continue;
      throw error;
    }
    let salida: FileSystemWritableFileStream | undefined;
    try {
      salida = await archivo.createWritable();
      if ((await archivo.getFile()).size > 0) {
        await salida.abort();
        continue;
      }
      await salida.write(blob);
      await salida.close();
      return candidato;
    } catch (error) {
      await salida?.abort().catch(() => undefined);
      await retirarArchivoVacio(carpeta, archivo).catch(() => undefined);
      throw error;
    }
  }
  throw new Error('Hay demasiados archivos con ese nombre.');
}

async function retirarArchivoVacio(carpeta: FileSystemDirectoryHandle, archivo: FileSystemFileHandle): Promise<void> {
  const actual = await carpeta.getFileHandle(archivo.name);
  if (await archivo.isSameEntry(actual) && (await actual.getFile()).size === 0) {
    await carpeta.removeEntry(archivo.name);
  }
}

function tieneNombre(error: unknown, nombre: string): boolean {
  return error instanceof DOMException && error.name === nombre;
}
