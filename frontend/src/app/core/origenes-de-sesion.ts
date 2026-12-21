import type { OrigenArchivo } from './origen-archivo';

type Referencia = { origen: OrigenArchivo; desde: number };
type Plataforma = OrigenArchivo['plataforma'];

/** Los resultados se pueden recuperar sin trasladar sus carpetas a la API. */
export class OrigenesDeSesion {
  private readonly actuales = new Map<string, Referencia>();
  private readonly prefijo: string;
  revision = 0;

  constructor(sesion: string, private readonly plataforma: Plataforma) {
    this.prefijo = `caja-origen:${sesion}:`;
  }

  async leer(ids: string[]): Promise<(OrigenArchivo | undefined)[]> {
    const faltan = ids.filter(id => !this.actuales.has(id));
    const recuperados = new Map<string, OrigenArchivo>();
    try {
      if (faltan.length && this.plataforma === 'web') {
        await this.operarWeb('readonly', almacen => {
          for (const id of faltan) {
            const peticion = almacen.get(this.prefijo + id);
            peticion.onsuccess = () => {
              const referencia: Referencia | undefined = peticion.result;
              if (referencia?.origen.plataforma === 'web') recuperados.set(id, referencia.origen);
            };
          }
        });
      } else if (faltan.length && this.plataforma === 'windows') {
        for (const id of faltan) {
          const referencia = this.leerDeVentana(this.prefijo + id);
          if (referencia) recuperados.set(id, referencia.origen);
        }
      }
    } catch { /* En modo privado puede quedar disponible sólo la memoria de la página. */ }
    return ids.map(id => this.actuales.get(id)?.origen ?? recuperados.get(id));
  }

  async guardar(origenes: [string, OrigenArchivo][]): Promise<void> {
    const desde = Date.now();
    const entradas = origenes.map(([id, origen]) => [id, { origen, desde }] as const);
    for (const [id, referencia] of entradas) this.actuales.set(id, referencia);
    const persistentes = entradas.filter(([, ref]) => ref.origen.plataforma === this.plataforma);
    if (!persistentes.length) return;
    try {
      if (this.plataforma === 'web') {
        await this.operarWeb('readwrite', almacen => {
          for (const [id, referencia] of persistentes) almacen.put(referencia, this.prefijo + id);
        });
      } else if (this.plataforma === 'windows') {
        // El permiso nativo vive en Tauri, que vuelve a comprobarlo en esta ventana.
        for (const [id, referencia] of persistentes) sessionStorage.setItem(this.prefijo + id, JSON.stringify(referencia));
      }
    } catch { /* Si el navegador no puede persistir la referencia, aún sirve en la página activa. */ }
  }

  async eliminar(id: string): Promise<void> {
    this.actuales.delete(id);
    try {
      if (this.plataforma === 'web') await this.operarWeb('readwrite', almacen => almacen.delete(this.prefijo + id));
      else if (this.plataforma === 'windows') sessionStorage.removeItem(this.prefijo + id);
    } catch { /* El archivo ya se eliminó de la sesión. */ }
  }

  async limpiar(antes = Infinity, vaciado = true): Promise<void> {
    if (vaciado) this.revision++;
    for (const [id, referencia] of this.actuales) {
      if (referencia.desde < antes) this.actuales.delete(id);
    }
    try {
      if (this.plataforma === 'web') {
        await this.operarWeb('readwrite', almacen => {
          const cursor = almacen.openCursor(IDBKeyRange.bound(this.prefijo, this.prefijo + '\uffff'));
          cursor.onsuccess = () => {
            const entrada = cursor.result;
            if (!entrada) return;
            const referencia: Referencia = entrada.value;
            if (referencia.desde < antes) entrada.delete();
            entrada.continue();
          };
        });
      } else if (this.plataforma === 'windows') {
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const clave = sessionStorage.key(i);
          if (!clave?.startsWith(this.prefijo)) continue;
          if ((this.leerDeVentana(clave)?.desde ?? -Infinity) < antes) sessionStorage.removeItem(clave);
        }
      }
    } catch { /* La limpieza de referencias es independiente del espacio de trabajo. */ }
  }

  private leerDeVentana(clave: string): Referencia | undefined {
    const texto = sessionStorage.getItem(clave);
    const ref: Referencia | null = texto ? JSON.parse(texto) : null;
    return ref?.origen.plataforma === 'windows' && typeof ref.origen.ruta === 'string' ? ref : undefined;
  }

  private async operarWeb(modo: IDBTransactionMode, usar: (almacen: IDBObjectStore) => void): Promise<void> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const peticion = indexedDB.open('caja-origenes', 1);
      peticion.onupgradeneeded = () => peticion.result.createObjectStore('archivos');
      peticion.onsuccess = () => resolve(peticion.result);
      peticion.onerror = () => reject(peticion.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('archivos', modo);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        try { usar(tx.objectStore('archivos')); }
        catch (error) {
          tx.abort();
          reject(error);
        }
      });
    } finally { db.close(); }
  }
}
