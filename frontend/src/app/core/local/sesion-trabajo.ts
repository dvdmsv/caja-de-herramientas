import { Capacitor } from '@capacitor/core';
import { Subject } from 'rxjs';
import type { RetencionTrabajo } from '../retencion-trabajo';
import { AlmacenLocal, type EstadoSesionLocal } from './almacen';

const BLOQUEO = 'caja-android-archivos-en-uso';
const CLAVE_INICIO = 'caja-inicio-de-la-aplicacion';

export const vencimientoLocal = new Subject<void>();

async function inicioDeAplicacion(): Promise<string> {
  if (Capacitor.getPlatform() === 'android') {
    try {
      const { leerInicioDeAplicacionAndroid } = await import('./android');
      return await leerInicioDeAplicacionAndroid();
    } catch { /* La compilación también se ejecuta en Chromium sin el puente. */ }
  }
  const nuevo = crypto.randomUUID();
  try {
    const inicio = sessionStorage.getItem(CLAVE_INICIO);
    if (inicio) return inicio;
    sessionStorage.setItem(CLAVE_INICIO, nuevo);
  } catch { /* El proceso sigue pudiendo gestionar plazos por tiempo. */ }
  return nuevo;
}

export class SesionTrabajoLocal {
  private readonly proceso = inicioDeAplicacion();
  private actividades = 0;
  private inicioActividad?: Promise<EstadoSesionLocal>;
  private temporizador?: ReturnType<typeof setTimeout>;

  constructor(private readonly almacen: AlmacenLocal) {}

  async consultar(renovar = false, retencion?: RetencionTrabajo, comprobar = this.actividades === 0): Promise<EstadoSesionLocal> {
    const proceso = await this.proceso;
    const leer = (libre: boolean) => this.almacen.sesion({ ahora: Date.now() / 1000, proceso, comprobar: libre, renovar, retencion });
    const locks = globalThis.navigator?.locks;
    const estado = comprobar && locks
      ? await locks.request(BLOQUEO, { mode: 'exclusive', ifAvailable: true }, bloqueo => leer(!!bloqueo))
      : await leer(comprobar);
    if (estado.vencida) vencimientoLocal.next();
    this.programar(estado.caduca);
    return estado;
  }

  async ejecutar<T>(tarea: () => Promise<T>): Promise<T> {
    if (this.actividades++ === 0) this.inicioActividad = this.consultar(true, undefined, true);
    let terminada = false;
    const ejecutar = async () => {
      try {
        return await tarea();
      } finally {
        // Renueva antes de ceder el bloqueo a otra ventana que compruebe el plazo.
        terminada = true;
        await this.terminarActividad();
      }
    };
    try {
      await this.inicioActividad;
      const locks = globalThis.navigator?.locks;
      return await (locks ? locks.request(BLOQUEO, { mode: 'shared' }, ejecutar) : ejecutar());
    } finally {
      if (!terminada) await this.terminarActividad();
    }
  }

  private async terminarActividad(): Promise<void> {
    if (--this.actividades === 0) await this.consultar(true, undefined, false).catch(() => undefined);
  }

  private programar(caduca: number | null): void {
    clearTimeout(this.temporizador);
    if (caduca === null || this.actividades) return;
    const espera = caduca * 1000 - Date.now();
    this.temporizador = setTimeout(() => { void this.consultar().catch(() => undefined); },
      espera > 0 ? Math.max(1000, espera) : 60_000);
  }
}
