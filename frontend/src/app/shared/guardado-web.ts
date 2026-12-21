import { admiteDestinoDeCarpetaWeb, elegirDestinoDeCarpetaWeb, guardarEnCarpetaWeb } from './carpetas-web';
import { ErrorDeCarpetaDeGuardado, type CarpetaDeGuardado, type JuntoAlOriginal } from './preferencia-guardado';

type DirectorioConPermisos = FileSystemDirectoryHandle & {
  queryPermission(opciones: { mode: 'readwrite' }): Promise<PermissionState>;
  keys(): AsyncIterableIterator<string>;
};
type PreferenciaWeb = CarpetaDeGuardado | JuntoAlOriginal | { modo: 'descargas' };

const BASE = 'caja-guardado';
const ALMACEN = 'preferencias';
const CARPETA = 'carpeta';

export function admiteCarpetaHabitualWeb(): boolean {
  return admiteDestinoDeCarpetaWeb() && typeof indexedDB !== 'undefined' &&
    typeof FileSystemHandle !== 'undefined' && 'queryPermission' in FileSystemHandle.prototype;
}

/** Guarda el permiso que ofrece el navegador como un handle, sin acceder a rutas del sistema. */
async function operarCarpeta<T>(modo: IDBTransactionMode, usar: (almacen: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const apertura = indexedDB.open(BASE, 1);
    apertura.onupgradeneeded = () => apertura.result.createObjectStore(ALMACEN);
    apertura.onsuccess = () => resolve(apertura.result);
    apertura.onerror = () => reject(new Error('El navegador no permite abrir los ajustes de guardado.', { cause: apertura.error }));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaccion = db.transaction(ALMACEN, modo);
      const peticion = usar(transaccion.objectStore(ALMACEN));
      transaccion.oncomplete = () => resolve(peticion.result);
      transaccion.onabort = () => reject(new Error('El navegador no ha podido acceder a los ajustes de guardado.',
        { cause: transaccion.error }));
    });
  } finally {
    db.close();
  }
}

function leerCarpeta(): Promise<DirectorioConPermisos | 'junto' | undefined> {
  return operarCarpeta('readonly', almacen => almacen.get(CARPETA));
}

async function tienePermiso(carpeta: DirectorioConPermisos): Promise<boolean> {
  return await carpeta.queryPermission({ mode: 'readwrite' }) === 'granted';
}

function carpetaNoDisponible(error: unknown): boolean {
  return error instanceof DOMException && ['NotAllowedError', 'NotFoundError'].includes(error.name);
}

export async function leerPreferenciaDeGuardadoWeb(): Promise<PreferenciaWeb> {
  const carpeta = await leerCarpeta();
  if (!carpeta) return { modo: 'descargas' };
  if (carpeta === 'junto') return { modo: 'junto' };
  try {
    if (await tienePermiso(carpeta)) {
      // El permiso puede seguir vigente aunque la carpeta se haya borrado o movido.
      await carpeta.keys().next();
      return { modo: 'carpeta', disponible: true, nombre: carpeta.name };
    }
  } catch (error) {
    if (!carpetaNoDisponible(error)) throw error;
  }
  return { modo: 'carpeta', disponible: false };
}

export async function elegirCarpetaHabitualWeb(): Promise<PreferenciaWeb | null> {
  const carpeta = await elegirDestinoDeCarpetaWeb() as DirectorioConPermisos | null;
  if (!carpeta) return null;
  if (!await tienePermiso(carpeta)) {
    throw new Error('El navegador no ha concedido permiso de escritura en la carpeta elegida.');
  }
  await operarCarpeta('readwrite', almacen => almacen.put(carpeta, CARPETA));
  return { modo: 'carpeta', disponible: true, nombre: carpeta.name };
}

export async function usarDescargasDelNavegador(): Promise<PreferenciaWeb> {
  await operarCarpeta('readwrite', almacen => almacen.delete(CARPETA));
  return { modo: 'descargas' };
}

export async function usarCarpetaDelOriginalWeb(): Promise<PreferenciaWeb> {
  await operarCarpeta('readwrite', almacen => almacen.put('junto', CARPETA));
  return { modo: 'junto' };
}

export async function usaCarpetaDelOriginalWeb(): Promise<boolean> {
  return admiteCarpetaHabitualWeb() && await leerCarpeta() === 'junto';
}

/** Devuelve el nombre guardado o null si se usan las descargas del navegador. */
export async function guardarSegunPreferenciaWeb(blob: Blob, nombre: string, origen?: FileSystemDirectoryHandle): Promise<string | null> {
  if (!admiteCarpetaHabitualWeb()) return null;
  const preferencia = await leerCarpeta();
  const junto = preferencia === 'junto';
  const carpeta = junto ? origen as DirectorioConPermisos | undefined : preferencia;
  if (!carpeta) return null;
  const mensaje = 'La carpeta de guardado no está disponible. Vuelve a elegirla en Ajustes o usa las descargas del navegador.';
  try {
    if (!await tienePermiso(carpeta)) {
      if (junto) return null;
      throw new ErrorDeCarpetaDeGuardado(mensaje);
    }
    return await guardarEnCarpetaWeb(carpeta, nombre, blob);
  } catch (error) {
    if (carpetaNoDisponible(error)) {
      if (junto) return null;
      throw new ErrorDeCarpetaDeGuardado(mensaje, { cause: error });
    }
    throw error;
  }
}
