export const COPIA_MAXIMA = 32 * 1024 * 1024;
const ALMACEN = 'copias-cifradas';
const CLAVE = 'boveda';

/** Guarda el mismo sobre cifrado que Windows, con escritura condicional por transacción. */
export class AlmacenBovedaLocal {
  private apertura?: Promise<IDBDatabase>;

  private conectar(): Promise<IDBDatabase> {
    return this.apertura ??= new Promise<IDBDatabase>((resolve, reject) => {
      const solicitud = indexedDB.open('caja-boveda', 1);
      solicitud.onupgradeneeded = () => solicitud.result.createObjectStore(ALMACEN);
      solicitud.onsuccess = () => {
        const base = solicitud.result;
        base.onversionchange = () => { base.close(); this.apertura = undefined; };
        resolve(base);
      };
      solicitud.onerror = () => reject(solicitud.error);
    }).catch(error => {
      this.apertura = undefined;
      throw error;
    });
  }

  async leer(): Promise<string | null> {
    const base = await this.conectar();
    return new Promise((resolve, reject) => {
      const peticion = base.transaction(ALMACEN, 'readonly').objectStore(ALMACEN).get(CLAVE);
      peticion.onsuccess = () => resolve(peticion.result ?? null);
      peticion.onerror = () => reject(peticion.error);
    });
  }

  async reemplazar(contenido: string | null, anterior: string | null): Promise<boolean> {
    if (contenido !== null && new Blob([contenido]).size > COPIA_MAXIMA) {
      throw new Error('La bóveda no cabe: quita algún certificado o alguna firma.');
    }
    const base = await this.conectar();
    return new Promise((resolve, reject) => {
      const transaccion = base.transaction(ALMACEN, 'readwrite');
      const almacen = transaccion.objectStore(ALMACEN);
      const peticion = almacen.get(CLAVE);
      let modificado = false;
      peticion.onsuccess = () => {
        if ((peticion.result ?? null) !== anterior) return;
        if (contenido === null) almacen.delete(CLAVE);
        else almacen.put(contenido, CLAVE);
        modificado = true;
      };
      transaccion.oncomplete = () => resolve(modificado);
      transaccion.onabort = () => reject(transaccion.error ?? new Error('No se ha podido guardar la bóveda.'));
    });
  }
}
