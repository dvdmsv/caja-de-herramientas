import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';

import { ApiService, type ArchivoServidor, type SesionAnterior } from './api.service';
import { AvisosTrabajosService } from './avisos-trabajos.service';
import type { EstadoEnHistorial, FinDeTrabajo, LoteReanudable, TrabajoRecuperado } from './historial-trabajos';
import { nuevoId } from './ids';
import { SessionService } from './session.service';
import { UsoService } from './uso.service';
import { conEsperaDeLote } from '../shared/lote';
import { mensajeDeError } from '../shared/notify';
import type { AvanceTrabajo } from '../shared/progreso';

interface TrabajoEnSesion extends Omit<TrabajoRecuperado, 'estado'> {
  estado: EstadoEnHistorial | 'interrumpido';
  avance?: AvanceTrabajo;
  cancelable: boolean;
  cancelando: boolean;
  mensaje?: string;
}

function reconstruir(trabajo: TrabajoRecuperado): TrabajoEnSesion {
  return { ...trabajo, estado: trabajo.estado === 'en-curso' ? 'interrumpido' : trabajo.estado,
    cancelable: false, cancelando: false };
}

@Injectable({ providedIn: 'root' })
export class TrabajosService {
  private readonly avisos = inject(AvisosTrabajosService);
  private readonly uso = inject(UsoService);
  private readonly api = inject(ApiService);
  private readonly sesion = inject(SessionService);
  private readonly anteriores = signal<SesionAnterior[]>([]);
  private readonly items = signal<TrabajoEnSesion[]>([]);
  private readonly cancelarTrabajo = new Map<string, () => void>();
  private readonly registros = new Map<string, Promise<boolean>>();
  private readonly propios = new Set<string>();
  private generacion = 0;
  private recuperacion?: Promise<boolean>;
  readonly trabajos = this.items.asReadonly();
  readonly sesionesAnteriores = this.anteriores.asReadonly();
  readonly enCurso = computed(() => this.items().filter(item => item.estado === 'en-curso').length);
  readonly recuperando = signal(false);

  constructor() {
    this.uso.vaciada.pipe(takeUntilDestroyed()).subscribe(motivo => {
      // Si una primera operación encuentra el espacio caducado al empezar,
      // su inscripción se hará en el espacio nuevo tras el borrado.
      const conservados = motivo === 'caducidad' ? this.items().filter(item => item.estado === 'en-curso') : [];
      const ids = new Set(conservados.map(item => item.id));
      for (const id of this.propios) {
        if (ids.has(id)) continue;
        this.cancelarTrabajo.delete(id);
        this.registros.delete(id);
        this.propios.delete(id);
      }
      this.items.set(conservados);
      this.generacion++;
    });
  }

  iniciar(herramienta: string, cancelar?: () => void, reanudacion?: LoteReanudable, id = nuevoId()): string {
    if (cancelar) this.cancelarTrabajo.set(id, cancelar);
    this.propios.add(id);
    this.registros.set(id, firstValueFrom(this.api.iniciarHistorial(id, herramienta, reanudacion)).then(() => true, () => false));
    this.items.update(items => [
      { id, herramienta, inicio: Date.now(), estado: 'en-curso', cancelable: false, cancelando: false,
        archivos: [], tuvoArchivos: false },
      ...items,
    ]);
    return id;
  }

  async seguimientoDuradero(id: string): Promise<string | undefined> {
    const registro = this.registros.get(id);
    const guardado = await registro;
    if (!registro || this.registros.get(id) !== registro) throw new HttpErrorResponse({ status: 409 });
    return guardado ? id : undefined;
  }

  recuperar(): Promise<boolean> {
    if (this.recuperacion) return this.recuperacion;
    this.recuperando.set(true);
    const generacion = this.generacion;
    const presentes = new Set(this.items().map(item => item.id));
    this.recuperacion = firstValueFrom(this.api.historialDeTrabajos()).then(trabajos => {
      if (generacion !== this.generacion) return false;
      this.items.update(actuales => {
        const deEstaVista = actuales.filter(item => this.propios.has(item.id));
        const noRestaurar = new Set(deEstaVista.map(item => item.id));
        // Si un trabajo se quitó durante la consulta, la respuesta anterior no lo repone.
        const idsActuales = new Set(actuales.map(item => item.id));
        for (const id of presentes) if (!idsActuales.has(id)) noRestaurar.add(id);
        const anteriores = trabajos.filter(trabajo => !noRestaurar.has(trabajo.id)).map(reconstruir);
        return [...deEstaVista, ...anteriores].sort((a, b) => b.inicio - a.inicio);
      });
      return true;
    }).catch(() => false).finally(() => {
      this.recuperando.set(false);
      this.recuperacion = undefined;
    });
    return this.recuperacion;
  }

  async consultarSesionesAnteriores(): Promise<void> {
    if (this.sesion.permiteRecuperar()) {
      await firstValueFrom(this.api.sesionesAnteriores())
        .then(sesiones => this.anteriores.set(sesiones), () => undefined);
    }
  }

  async abrirSesionAnterior(id: string): Promise<void> {
    if (!this.sesion.permiteRecuperar() || !this.anteriores().some(sesion => sesion.id === id)) return;
    const respuesta = await firstValueFrom(this.api.abrirSesionAnterior(id));
    this.sesion.abrirEnVentana(respuesta.id);
    globalThis.location.reload();
  }

  avanzar(id: string, avance: AvanceTrabajo, cancelable: boolean, cancelando: boolean): void {
    this.items.update(items => items.map(item => item.id === id && item.estado === 'en-curso'
      ? { ...item, avance, cancelable, cancelando } : item));
  }

  cancelar(id: string): void {
    if (this.items().some(item => item.id === id && item.cancelable && !item.cancelando)) {
      this.cancelarTrabajo.get(id)?.();
    }
  }

  conLoteExclusivo<T>(id: string, ejecutar: () => Promise<T>): Promise<T> {
    return navigator.locks.request(`caja-lote-${id}`, { ifAvailable: true }, bloqueo => {
      if (!bloqueo) throw new Error('Este lote ya está en curso.');
      return ejecutar();
    });
  }

  async reanudar(id: string): Promise<void> {
    if (!navigator.locks || !this.items().some(item => item.id === id && item.estado === 'interrumpido' && item.reanudacion)) return;
    await this.conLoteExclusivo(id, async () => {
      const generacion = this.generacion;
      const historial = await firstValueFrom(this.api.historialDeTrabajos());
      const trabajo = historial.find(item => item.id === id);
      if (generacion !== this.generacion || !trabajo || trabajo.estado !== 'en-curso' || !trabajo.reanudacion) {
        await this.recuperar();
        return;
      }
      await this.procesarPendientes(trabajo, trabajo.reanudacion);
    });
  }

  private async procesarPendientes(trabajo: TrabajoRecuperado, plan: LoteReanudable): Promise<void> {
    const { id } = trabajo;
    const { slug, opciones, pendientes } = plan;
    let trabajoActivo: string | undefined;
    let cancelando = false;
    let detenido = false;
    const archivos = [...trabajo.archivos];
    const fallos: string[] = [];
    const inicio = Date.now();
    this.propios.add(id);
    this.registros.set(id, Promise.resolve(true));
    this.items.update(items => items.map(item => item.id === id ? {
      ...reconstruir(trabajo), estado: 'en-curso', cancelable: true, cancelando: false,
    } : item));
    this.cancelarTrabajo.set(id, () => {
      cancelando = true;
      this.items.update(items => items.map(item => item.id === id ? { ...item, cancelando: true } : item));
      if (trabajoActivo) void firstValueFrom(this.api.cancelarTrabajo(trabajoActivo)).catch(() => undefined);
    });

    for (const [indice, entrada] of pendientes.entries()) {
      if (!this.registros.has(id)) return;
      if (cancelando) {
        detenido = true;
        break;
      }
      const clave = nuevoId();
      trabajoActivo = clave;
      this.avanzar(id, { etapa: `Procesando archivo ${indice + 1} de ${pendientes.length}`,
        porcentaje: 0, indeterminado: true, detalle: '' }, true, false);
      try {
        const resultado = await conEsperaDeLote(
          () => firstValueFrom(this.api.ejecutar(slug, { ...opciones, file_ids: [entrada] }, clave, id, entrada)),
          () => cancelando || !this.registros.has(id),
          () => this.avanzar(id, { etapa: 'Esperando a que el servidor termine el archivo',
            porcentaje: 0, indeterminado: true, detalle: '' }, true, false),
        );
        archivos.push(...resultado.files);
        this.items.update(items => items.map(item => item.id === id ? { ...item, archivos: [...archivos],
          tuvoArchivos: !!archivos.length || trabajo.tuvoArchivos } : item));
      } catch (error) {
        const estado = (error as { status?: number })?.status;
        if (estado === 423) {
          this.registros.delete(id);
          this.cancelarTrabajo.delete(id);
          this.propios.delete(id);
          this.items.update(items => items.map(item => item.id === id ? { ...item, estado: 'interrumpido',
            avance: undefined, cancelable: false, cancelando: false } : item));
          await this.recuperar();
          return;
        }
        if (cancelando || estado === 409) {
          detenido = true;
          break;
        }
        fallos.push(`Archivo ${indice + 1}: ${mensajeDeError(error, 'No se ha podido completar.')}`);
      }
    }
    // La confirmación del último archivo gana si el motor ya publicó antes de recibir la cancelación.
    const estado = detenido ? 'cancelado' : !fallos.length ? 'completado' : archivos.length ? 'parcial' : 'fallido';
    await this.finalizar(id, estado, archivos, fallos.join(' '), inicio);
    this.uso.refrescar();
  }

  async finalizar(id: string, estado: FinDeTrabajo, archivos: ArchivoServidor[], mensaje?: string, inicio?: number): Promise<void> {
    const trabajo = this.items().find(item => item.id === id && item.estado === 'en-curso');
    if (!trabajo) return;
    this.cancelarTrabajo.delete(id);
    const registro = this.registros.get(id);
    this.registros.delete(id);
    this.items.update(items => items.map(item => item.id === id ? {
      ...item, estado, archivos: [...archivos], tuvoArchivos: item.tuvoArchivos || !!archivos.length, mensaje,
      avance: undefined, reanudacion: undefined,
      cancelable: false, cancelando: false,
    } : item));
    if (estado !== 'cancelado') {
      void this.avisos.avisar(id, trabajo.herramienta, estado, Date.now() - (inicio ?? trabajo.inicio)).catch(() => undefined);
    }
    await registro?.then(async guardado => {
      if (guardado) await firstValueFrom(this.api.terminarHistorial(id, estado));
    }).catch(() => undefined);
  }

  async quitar(id: string): Promise<void> {
    const item = this.items().find(item => item.id === id && item.estado !== 'en-curso');
    if (!item) return;
    const quitar = async () => {
      await firstValueFrom(this.api.quitarDelHistorial(id));
      this.propios.delete(id);
      this.items.update(items => items.filter(item => item.id !== id));
    };
    await (item.reanudacion && navigator.locks ? this.conLoteExclusivo(id, quitar) : quitar());
  }
}
