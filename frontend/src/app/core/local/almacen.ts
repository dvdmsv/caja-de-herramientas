import { avisoLimiteDeArchivo, LIMITES_LOCALES_DE_SERIE, MIB, sonLimitesLocales, type LimitesLocales } from './limites';
import type { EstadoEnHistorial, FinDeTrabajo, LoteReanudable, TrabajoRecuperado } from '../historial-trabajos';
import { ErrorMotor } from './tipos';
import { plazoEnSegundos, type RetencionTrabajo } from '../retencion-trabajo';

export const sinEspacio = (): ErrorMotor =>
  new ErrorMotor(507, 'No queda espacio para guardar los archivos en el teléfono. Libera espacio y vuelve a intentarlo.');

interface RetencionGuardada {
  retencion: RetencionTrabajo;
  actividad: number;
  proceso: string;
}

interface ConsultaDeSesion {
  ahora: number;
  proceso: string;
  comprobar: boolean;
  renovar: boolean;
  retencion?: RetencionTrabajo;
}

interface TrabajoLocalGuardado {
  id: string;
  herramienta: string;
  inicio: number;
  estado: EstadoEnHistorial;
  archivos: string[];
  reanudacion?: LoteReanudable;
}

export interface EstadoSesionLocal {
  usado: number;
  limites: LimitesLocales;
  retencion: RetencionTrabajo;
  caduca: number | null;
  vencida: boolean;
}

export interface ArchivoLocal {
  id: string;
  name: string;
  size: number;
  generated: boolean;
  blob: Blob;
  idCarpetaOriginal?: string;
}

interface RechazoLocal {
  indice: number;
  name: string;
  error: string;
  status: ErrorMotor['estado'];
}

interface PublicacionLocal {
  archivos: ArchivoLocal[];
  rechazados: RechazoLocal[];
}

type Entrada = { name: string; blob: Blob; idCarpetaOriginal?: string };
type PasoDeLote = { slug: string; entrada: string };

function limitesDe(valor: unknown): LimitesLocales {
  return sonLimitesLocales(valor) ? valor : LIMITES_LOCALES_DE_SERIE;
}

function comprobarArchivo(archivo: ArchivoLocal, ocupado: number, limites: LimitesLocales): ErrorMotor | undefined {
  if (!archivo.size) return new ErrorMotor(400, 'El archivo está vacío.');
  if (!archivo.generated && archivo.size > limites.archivo) {
    return new ErrorMotor(413, avisoLimiteDeArchivo(limites.archivo));
  }
  if (ocupado + archivo.size > limites.espacio) {
    return new ErrorMotor(413, `El espacio de trabajo supera ${limites.espacio / MIB} MB. Guarda tus resultados y libera espacio.`);
  }
  return undefined;
}

export function nombreSeguro(nombre: string): string {
  return nombre.replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '').trim().slice(0, 160) || 'archivo';
}

export function metadatos({ id, name, size, generated, idCarpetaOriginal }: ArchivoLocal) {
  return { id, name, size, generated, ...(idCarpetaOriginal && { idCarpetaOriginal }) };
}

/** Almacén privado del WebView. Una transacción publica todos los resultados o ninguno. */
export class AlmacenLocal {
  private apertura?: Promise<IDBDatabase>;

  private abrir(): Promise<IDBDatabase> {
    return this.apertura ??= new Promise((resolve, reject) => {
      const peticion = indexedDB.open('caja-android', 3);
      peticion.onupgradeneeded = evento => {
        const db = peticion.result;
        const archivos = evento.oldVersion === 0
          ? db.createObjectStore('archivos', { keyPath: 'id' })
          : peticion.transaction!.objectStore('archivos');
        if (evento.oldVersion < 2) {
          const cuota = db.createObjectStore('cuota');
          const cursor = archivos.openCursor();
          let usado = 0;
          cursor.onsuccess = () => {
            const actual = cursor.result;
            if (actual) {
              usado += actual.value.size;
              actual.continue();
            } else cuota.put(usado, 'usado');
          };
        }
        db.createObjectStore('trabajos', { keyPath: 'id' });
      };
      peticion.onsuccess = () => resolve(peticion.result);
      peticion.onerror = () => reject(new Error('No se puede abrir el almacenamiento del teléfono.'));
    });
  }

  async usado(): Promise<number> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const r = db.transaction('cuota').objectStore('cuota').get('usado');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  /** Comprueba el vencimiento y actualiza archivos, cuota y plazo en la misma transacción. */
  async sesion(consulta: ConsultaDeSesion): Promise<EstadoSesionLocal> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['archivos', 'cuota', 'trabajos'], 'readwrite');
      const cuota = tx.objectStore('cuota');
      const trabajos = tx.objectStore('trabajos');
      const medida = cuota.get('usado');
      const limite = cuota.get('limites');
      const cantidadTrabajos = trabajos.count();
      const preferencia = cuota.get('retencion');
      let resultado: EstadoSesionLocal;
      preferencia.onsuccess = () => {
        let usado: number = medida.result ?? 0;
        const anterior: RetencionGuardada | undefined = preferencia.result;
        const plazoAnterior = plazoEnSegundos(anterior?.retencion ?? null);
        const vencida = Boolean(consulta.comprobar && (usado || cantidadTrabajos.result) && anterior && (
          anterior.retencion === 'al_reiniciar' && anterior.proceso !== consulta.proceso ||
          plazoAnterior && anterior.actividad + plazoAnterior <= consulta.ahora
        ));
        if (vencida) {
          tx.objectStore('archivos').clear();
          trabajos.clear();
          cuota.put(0, 'usado');
          usado = 0;
        }
        const retencion = consulta.retencion === undefined ? anterior?.retencion ?? null : consulta.retencion;
        const actualizar = consulta.renovar || consulta.retencion !== undefined || vencida;
        const actividad = actualizar ? consulta.ahora : anterior?.actividad ?? consulta.ahora;
        if (actualizar) cuota.put({ retencion, actividad, proceso: consulta.proceso }, 'retencion');
        const plazo = plazoEnSegundos(retencion);
        resultado = { usado, limites: limitesDe(limite.result), retencion,
          caduca: !vencida && (usado || cantidadTrabajos.result) && plazo ? actividad + plazo : null, vencida };
      };
      tx.oncomplete = () => resolve(resultado);
      tx.onabort = () => reject(tx.error);
    });
  }

  async iniciarTrabajo(id: string, herramienta: string, signal?: AbortSignal, reanudacion?: LoteReanudable): Promise<void> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const tx = db.transaction('trabajos', 'readwrite');
      const trabajos = tx.objectStore('trabajos');
      const existente = trabajos.getKey(id);
      existente.onsuccess = () => {
        if (existente.result === undefined) {
          const trabajo: TrabajoLocalGuardado = { id, herramienta, inicio: Date.now(), estado: 'en-curso', archivos: [], reanudacion };
          trabajos.add(trabajo);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  async terminarTrabajo(id: string, estado: FinDeTrabajo): Promise<void> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trabajos', 'readwrite');
      const trabajos = tx.objectStore('trabajos');
      const consulta = trabajos.get(id);
      consulta.onsuccess = () => {
        const trabajo: TrabajoLocalGuardado | undefined = consulta.result;
        if (trabajo?.estado === 'en-curso') trabajos.put({ ...trabajo, estado, reanudacion: undefined });
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  async quitarTrabajo(id: string): Promise<void> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trabajos', 'readwrite');
      tx.objectStore('trabajos').delete(id);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  async recuperarTrabajos(): Promise<TrabajoRecuperado[]> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['trabajos', 'archivos']);
      const consulta = tx.objectStore('trabajos').getAll();
      const binarios = tx.objectStore('archivos');
      const resultado: TrabajoRecuperado[] = [];
      consulta.onsuccess = () => {
        const trabajos: TrabajoLocalGuardado[] = consulta.result;
        for (const trabajo of trabajos) {
          const recuperado = { ...trabajo, archivos: [] as TrabajoRecuperado['archivos'], tuvoArchivos: !!trabajo.archivos.length };
          resultado.push(recuperado);
          for (const id of trabajo.archivos) {
            const archivo = binarios.get(id);
            archivo.onsuccess = () => {
              if (archivo.result) recuperado.archivos.push(metadatos(archivo.result));
            };
          }
        }
      };
      tx.oncomplete = () => resolve(resultado.sort((a, b) => b.inicio - a.inicio));
      tx.onabort = () => reject(tx.error);
    });
  }

  async cambiarLimites(limites: unknown): Promise<void> {
    if (!sonLimitesLocales(limites)) {
      throw new ErrorMotor(422, 'Elige límites válidos. El máximo por archivo debe caber en el espacio de trabajo.');
    }
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('cuota', 'readwrite');
      tx.objectStore('cuota').put(limites, 'limites');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  async todos(): Promise<ArchivoLocal[]> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const r = db.transaction('archivos').objectStore('archivos').getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  async leer(id: string): Promise<ArchivoLocal> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const r = db.transaction('archivos').objectStore('archivos').get(id);
      r.onsuccess = () => r.result ? resolve(r.result)
        : reject(new ErrorMotor(404, 'El archivo ya no está disponible. Vuelve a elegirlo.'));
      r.onerror = () => reject(r.error);
    });
  }

  async guardar(entradas: Entrada[], generated: boolean, signal?: AbortSignal, seguimiento?: string,
    paso?: PasoDeLote, documentos: string[] = []): Promise<ArchivoLocal[]> {
    return (await this.publicar(entradas, generated, false, signal, seguimiento, paso, documentos)).archivos;
  }

  /** Conserva las entradas válidas, con un rechazo por cada posición que no pueda guardarse. */
  subir(entradas: Entrada[], signal: AbortSignal, seguimiento?: string): Promise<PublicacionLocal> {
    return this.publicar(entradas, false, true, signal, seguimiento);
  }

  private async publicar(entradas: Entrada[], generated: boolean, parcial: boolean, signal?: AbortSignal,
    seguimiento?: string, paso?: PasoDeLote, documentos: string[] = []): Promise<PublicacionLocal> {
    signal?.throwIfAborted();
    const nuevos: ArchivoLocal[] = entradas.map(({ name, blob }) => ({
      id: crypto.randomUUID().replaceAll('-', ''), name: nombreSeguro(name),
      size: blob.size, generated, blob,
    }));
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const tx = db.transaction(['archivos', 'cuota', 'trabajos'], 'readwrite');
      const store = tx.objectStore('archivos');
      const cuota = tx.objectStore('cuota');
      const medida = cuota.get('usado');
      const trabajos = tx.objectStore('trabajos');
      const consulta = seguimiento ? trabajos.get(seguimiento) : undefined;
      const origenes = documentos.map(id => store.get(id));
      const preferencia = cuota.get('limites');
      const publicacion: PublicacionLocal = { archivos: [], rechazados: [] };
      let fallo: ErrorMotor | undefined;
      const cancelar = () => {
        try { tx.abort(); }
        catch (causa) {
          // Si IndexedDB ya ha confirmado la transacción, gana el guardado.
          if (!(causa instanceof DOMException) || causa.name !== 'InvalidStateError') throw causa;
        }
      };
      const limpiar = () => signal?.removeEventListener('abort', cancelar);
      signal?.addEventListener('abort', cancelar, { once: true });
      preferencia.onsuccess = () => {
        const trabajo: TrabajoLocalGuardado | undefined = consulta?.result;
        const plan = trabajo?.reanudacion;
        if (paso && (trabajo?.estado !== 'en-curso' || plan?.slug !== paso.slug || !plan.pendientes.includes(paso.entrada))) {
          fallo = new ErrorMotor(409, 'El archivo ya no está pendiente en este lote.');
          tx.abort();
          return;
        }
        const limites = limitesDe(preferencia.result);
        const primeraCarpeta: string | undefined = origenes[0]?.result?.idCarpetaOriginal;
        const carpetaComun = primeraCarpeta && origenes.every(origen => origen.result?.idCarpetaOriginal === primeraCarpeta)
          ? primeraCarpeta : undefined;
        let peso: number = medida.result ?? 0;
        for (const [indice, archivo] of nuevos.entries()) {
          const error = comprobarArchivo(archivo, peso, limites);
          if (error) {
            if (!parcial) {
              fallo = error;
              tx.abort();
              return;
            }
            publicacion.rechazados.push({ indice, name: entradas[indice].name, error: error.message, status: error.estado });
            continue;
          }
          const carpeta = generated ? carpetaComun : entradas[indice].idCarpetaOriginal;
          if (carpeta) archivo.idCarpetaOriginal = carpeta;
          store.add(archivo);
          peso += archivo.size;
          publicacion.archivos.push(archivo);
        }
        if (publicacion.archivos.length) cuota.put(peso, 'usado');
        if (trabajo && (paso || publicacion.archivos.length)) {
          const actualizado = { ...trabajo, archivos: [...trabajo.archivos, ...publicacion.archivos.map(archivo => archivo.id)] };
          if (paso && plan) {
            // Si se cierra la aplicación tras confirmar, esa entrada no se repite al reanudar.
            const pendientes = plan.pendientes.filter(id => id !== paso.entrada);
            actualizado.reanudacion = pendientes.length ? { ...plan, pendientes } : undefined;
            if (!pendientes.length) actualizado.estado = 'completado';
          }
          trabajos.put(actualizado);
        }
      };
      tx.oncomplete = () => { limpiar(); resolve(publicacion); };
      tx.onabort = () => {
        limpiar();
        reject(signal?.aborted ? signal.reason : fallo ?? (
          tx.error?.name === 'QuotaExceededError'
            ? sinEspacio()
            : new Error('No se han podido guardar los archivos en el teléfono.')
        ));
      };
    });
  }

  async eliminar(id?: string): Promise<void> {
    const db = await this.abrir();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['archivos', 'cuota', 'trabajos'], 'readwrite');
      const store = tx.objectStore('archivos');
      const cuota = tx.objectStore('cuota');
      if (id) {
        const archivo = store.get(id);
        archivo.onsuccess = () => {
          if (!archivo.result) return;
          const total = cuota.get('usado');
          total.onsuccess = () => cuota.put(total.result - archivo.result.size, 'usado');
          store.delete(id);
        };
      } else {
        store.clear();
        tx.objectStore('trabajos').clear();
        cuota.put(0, 'usado');
      }
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  }

  async renombrar(id: string, nombre: string): Promise<ArchivoLocal> {
    const db = await this.abrir();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('archivos', 'readwrite');
      const store = tx.objectStore('archivos');
      const r = store.get(id);
      let archivo: ArchivoLocal;
      r.onsuccess = () => {
        archivo = r.result;
        if (!archivo) { tx.abort(); return; }
        const ext = /\.[^.]+$/.exec(archivo.name)?.[0] ?? '';
        const limpio = nombreSeguro(nombre);
        archivo.name = limpio.toLowerCase().endsWith(ext.toLowerCase()) ? limpio : limpio + ext;
        store.put(archivo);
      };
      tx.oncomplete = () => resolve(archivo);
      tx.onabort = tx.onerror = () => reject(new Error('No se ha podido renombrar el archivo.'));
    });
  }
}
