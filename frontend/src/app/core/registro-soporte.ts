import { HttpErrorResponse, HttpResponse, type HttpInterceptorFn } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { finalize, tap } from 'rxjs';

import { CierresService } from './cierres';
import {
  CLAVE_FALLOS, anotarFallo, aproximar, causaValida, leerFallos, textoDelInforme,
  type ArchivosAproximados, type Fallo,
} from './informe-fallos';
import { buscarPorSlug } from './tools';

/** Cuántos archivos se recuerdan (extensión y tamaño, en memoria) para decir con qué se falló. */
const MAXIMO_ARCHIVOS = 500;

export function nombreDeOperacion(slug: string): string | undefined {
  return { visor: 'Visor de PDF', archivos: 'Archivos' }[slug] ?? buscarPorSlug(slug)?.nombre;
}

/** La herramienta de una ruta de la API, si es de las que se cuentan. */
export function operacionDe(url: string): string | undefined {
  const ruta = url.split(/[?#]/, 1)[0];
  const slug = /^\/api\/tools\/([a-z0-9-]+)(?:\/|$)/.exec(ruta)?.[1] ?? (/^\/api\/files(?:\/|$)/.test(ruta) ? 'archivos' : undefined);
  return slug && nombreDeOperacion(slug) ? slug : undefined;
}

/**
 * Los últimos fallos, en este navegador y en ningún otro sitio: sólo salen de
 * aquí si la persona envía el informe (`shared/informe/`).
 */
@Injectable({ providedIn: 'root' })
export class RegistroSoporte {
  /** Si no hay almacenamiento (navegación privada), al menos los de esta visita. */
  private memoria: Fallo[] = [];
  private readonly conocidos = new Map<string, { name: string; size: number }>();

  fallos(): Fallo[] {
    try {
      const guardado = localStorage.getItem(CLAVE_FALLOS);
      if (guardado !== null) return leerFallos(guardado);
    } catch { /* Sin almacenamiento. */ }
    return this.memoria;
  }

  anotar(fallo: Omit<Fallo, 'fecha'> & { fecha?: number }): void {
    this.memoria = anotarFallo(this.fallos(), { fecha: Date.now(), ...fallo });
    try { localStorage.setItem(CLAVE_FALLOS, JSON.stringify(this.memoria)); } catch { /* Quedan en memoria. */ }
  }

  anotarRespuesta(url: string, estado: number, causa?: unknown, archivos?: ArchivosAproximados): void {
    const operacion = operacionDe(url);
    if (!operacion || estado === 409 || (estado !== 0 && (estado < 400 || estado > 599))) return;
    this.anotar({ operacion, estado, causa: causaValida(causa), archivos });
  }

  borrar(): void {
    this.memoria = [];
    try { localStorage.removeItem(CLAVE_FALLOS); } catch { /* No había nada guardado. */ }
  }

  conocer(archivos: unknown): void {
    if (!Array.isArray(archivos)) return;
    for (const { id, name, size } of archivos) {
      if (typeof id !== 'string' || typeof name !== 'string') continue;
      if (this.conocidos.size >= MAXIMO_ARCHIVOS) this.conocidos.delete(this.conocidos.keys().next().value!);
      this.conocidos.set(id, { name, size });
    }
  }

  archivosDe(cuerpo: unknown): ArchivosAproximados | undefined {
    const datos = cuerpo as { file_ids?: unknown; file_id?: unknown } | null;
    const ids = Array.isArray(datos?.file_ids) ? datos.file_ids : [datos?.file_id];
    return aproximar(ids.flatMap(id => this.conocidos.get(id as string) ?? []));
  }

  texto(entorno: string[]): string {
    return textoDelInforme(entorno, this.fallos(), nombreDeOperacion);
  }
}

/** Apunta la operación, el estado y la causa. Los mensajes y las opciones no llegan al informe. */
export const registroSoporteInterceptor: HttpInterceptorFn = (req, next) => {
  const registro = inject(RegistroSoporte);
  const operacion = req.method === 'POST' && req.url.startsWith('/api/tools/') ? operacionDe(req.url) : undefined;
  const archivos = operacion ? registro.archivosDe(req.body) : undefined;
  const acabar = operacion ? inject(CierresService).empezar({ operacion, archivos }) : undefined;
  return next(req).pipe(
    tap({
      next: evento => {
        if (evento instanceof HttpResponse) registro.conocer((evento.body as { files?: unknown } | null)?.files);
      },
      error: error => {
        if (error instanceof HttpErrorResponse) registro.anotarRespuesta(req.url, error.status, error.error?.causa, archivos);
      },
    }),
    finalize(() => acabar?.()),
  );
};
