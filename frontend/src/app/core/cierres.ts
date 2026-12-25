import { Injectable } from '@angular/core';

import { nuevoId } from './ids';
import type { ArchivosAproximados, Fallo } from './informe-fallos';

export interface EnMarcha {
  operacion: string;
  archivos?: ArchivosAproximados;
}

interface Marca {
  pagina: string;
  visible: boolean;
  marcha: EnMarcha[];
}

/** Lo que sabe la parte nativa (Windows, Android) del cierre anterior. */
export type CierreNativo = Pick<Fallo, 'cierre' | 'motivo' | 'causa'> | null;

const CLAVE = 'caja-en-marcha';
const CANAL = 'caja-paginas';
/** Lo que se espera a que otra pestaña conteste que sigue viva. */
const ESPERA = 300;

/**
 * Saber que la aplicación se cerró sola, sin mandar nada a ninguna parte.
 *
 * Al empezar un trabajo se deja una marca con la herramienta, que se quita al
 * acabar y al salir con normalidad (`pagehide`). Si al abrir sigue ahí, la
 * pestaña se cayó. Va en `sessionStorage`, que sobrevive a la caída y no a
 * cerrar la pestaña. No cuenta si estaba en segundo plano: que un móvil
 * descarte una pestaña que nadie mira no es un fallo.
 *
 * En Windows y Android quien lo sabe es la parte nativa, porque ahí se cae la
 * aplicación entera y `sessionStorage` con ella; la copia de `localStorage`
 * sólo dice qué se estaba haciendo.
 */
@Injectable({ providedIn: 'root' })
export class CierresService {
  private readonly pagina = nuevoId();
  private marcha: EnMarcha[] = [];
  private nativa = false;
  private canal?: BroadcastChannel;

  empezar(trabajo: EnMarcha): () => void {
    this.marcha = [...this.marcha, trabajo];
    this.guardar();
    return () => {
      this.marcha = this.marcha.filter(otro => otro !== trabajo);
      this.guardar();
    };
  }

  /** Lo que se lleva haciendo ahora, para cuando se cae el motor y la página no. */
  enMarcha(): EnMarcha | undefined {
    return this.marcha.at(-1);
  }

  /** Mira si la vez anterior acabó mal. Se llama una vez, al arrancar. */
  async recuperar(preguntarNativo?: () => Promise<CierreNativo>): Promise<Omit<Fallo, 'fecha'> | undefined> {
    this.nativa = !!preguntarNativo;
    const anterior = leer(sessionStorageSeguro(), CLAVE);
    this.escuchar();
    this.guardar();

    const nativo = await preguntarNativo?.().catch(() => null);
    const restos = await this.restosDeOtras();
    if (nativo?.cierre) return { ...nativo, ...(restos.at(-1)?.marcha.at(-1) ?? anterior?.marcha.at(-1)) };
    // Duplicar una pestaña copia su `sessionStorage`: si la original contesta, no se cayó nada.
    if (anterior?.visible && anterior.marcha.length && !(await this.vive(anterior.pagina))) {
      return { cierre: 'pestana', ...anterior.marcha.at(-1)! };
    }
    return undefined;
  }

  private escuchar(): void {
    globalThis.addEventListener?.('pagehide', () => this.olvidar());
    globalThis.addEventListener?.('pageshow', evento => { if ((evento as PageTransitionEvent).persisted) this.guardar(); });
    globalThis.document?.addEventListener('visibilitychange', () => this.guardar());
    if (typeof BroadcastChannel !== 'function') return;
    this.canal = new BroadcastChannel(CANAL);
    this.canal.addEventListener('message', ({ data }) => {
      if (data?.pregunta === this.pagina) this.canal!.postMessage({ respuesta: this.pagina });
    });
  }

  private vive(pagina: string): Promise<boolean> {
    if (!this.canal) return Promise.resolve(false);
    return new Promise(resolver => {
      const acabar = (viva: boolean) => {
        clearTimeout(plazo);
        this.canal!.removeEventListener('message', oir);
        resolver(viva);
      };
      const oir = ({ data }: MessageEvent) => { if (data?.respuesta === pagina) acabar(true); };
      const plazo = setTimeout(() => acabar(false), ESPERA);
      this.canal!.addEventListener('message', oir);
      this.canal!.postMessage({ pregunta: pagina });
    });
  }

  /** Lo que dejaron a medias otras ventanas que ya no están; se retira al leerlo. */
  private async restosDeOtras(): Promise<Marca[]> {
    const almacen = this.nativa ? localStorageSeguro() : undefined;
    if (!almacen) return [];
    const claves = Array.from({ length: almacen.length }, (_, i) => almacen.key(i)!)
      .filter(clave => clave?.startsWith(CLAVE + ':') && clave !== `${CLAVE}:${this.pagina}`);
    const restos = await Promise.all(claves.map(async clave => {
      const marca = leer(almacen, clave);
      if (marca && await this.vive(marca.pagina)) return [];
      almacen.removeItem(clave);
      return marca?.marcha.length ? [marca] : [];
    }));
    return restos.flat();
  }

  private guardar(): void {
    if (!this.marcha.length) { this.olvidar(); return; }
    const marca: Marca = { pagina: this.pagina, visible: globalThis.document?.visibilityState !== 'hidden', marcha: this.marcha };
    escribir(sessionStorageSeguro(), CLAVE, marca);
    if (this.nativa) escribir(localStorageSeguro(), `${CLAVE}:${this.pagina}`, marca);
  }

  private olvidar(): void {
    escribir(sessionStorageSeguro(), CLAVE);
    if (this.nativa) escribir(localStorageSeguro(), `${CLAVE}:${this.pagina}`);
  }
}

function sessionStorageSeguro(): Storage | undefined {
  try { return globalThis.sessionStorage; } catch { return undefined; }
}

function localStorageSeguro(): Storage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function escribir(almacen: Storage | undefined, clave: string, marca?: Marca): void {
  try {
    if (marca) almacen?.setItem(clave, JSON.stringify(marca));
    else almacen?.removeItem(clave);
  } catch { /* Sin sitio no hay marca; el trabajo sigue igual. */ }
}

function leer(almacen: Storage | undefined, clave: string): Marca | undefined {
  try {
    const marca = JSON.parse(almacen?.getItem(clave) ?? 'null') as Partial<Marca> | null;
    return typeof marca?.pagina === 'string' && Array.isArray(marca.marcha)
      ? { pagina: marca.pagina, visible: marca.visible === true, marcha: marca.marcha } : undefined;
  } catch { return undefined; }
}
