import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { tap } from 'rxjs';
import { buscarPorSlug } from './tools';

const MAXIMO_FALLOS = 15;

interface FalloDeSoporte {
  fecha: string;
  operacion: string;
  estado: number;
}

@Injectable({ providedIn: 'root' })
export class RegistroSoporte {
  private readonly fallos: FalloDeSoporte[] = [];

  anotar(url: string, estado: number): void {
    if (estado === 409 || (estado !== 0 && (estado < 400 || estado > 599)) || !Number.isInteger(estado)) return;
    const ruta = url.split(/[?#]/, 1)[0];
    const slug = /^\/api\/tools\/([a-z0-9-]+)(?:\/|$)/.exec(ruta)?.[1];
    const nombre = slug === 'visor' ? 'Visor de PDF' : slug ? buscarPorSlug(slug)?.nombre : undefined;
    const operacion = nombre ?? (/^\/api\/files(?:\/|$)/.test(ruta) ? 'Archivos' : undefined);
    if (!operacion) return;
    if (this.fallos.length === MAXIMO_FALLOS) this.fallos.shift();
    this.fallos.push({ fecha: new Date().toISOString(), operacion, estado });
  }

  recientes(): string[] {
    return this.fallos.map(({ fecha, operacion, estado }) =>
      `${fecha} · ${operacion} · ${estado === 0 ? 'Sin respuesta' : `HTTP ${estado}`}`);
  }
}

/** Registra sólo la operación y el estado. Los cuerpos de petición y error no llegan al informe. */
export const registroSoporteInterceptor: HttpInterceptorFn = (req, next) => {
  const registro = inject(RegistroSoporte);
  return next(req).pipe(tap({
    error: error => {
      if (error instanceof HttpErrorResponse) registro.anotar(req.url, error.status);
    },
  }));
};
