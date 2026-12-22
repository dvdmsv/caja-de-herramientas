import { Component, OnInit, inject, signal } from '@angular/core';

import { TrabajosService } from '../../core/trabajos.service';
import { ResultListComponent } from '../../shared/result-list/result-list.component';
import { avisoError, mensajeDeError } from '../../shared/notify';

@Component({
  imports: [ResultListComponent],
  template: `
    <h1 class="h2 mb-4">Trabajos</h1>
    @if (error() || servicio.trabajos().some(interrumpido)) {
      <button type="button" class="btn btn-outline-secondary mb-3"
        [disabled]="servicio.recuperando()" (click)="recuperar()">Actualizar trabajos</button>
    }
    @if (error()) {
      <p class="text-body-secondary" role="status">No se ha podido consultar el historial de trabajos.</p>
    }
    @for (trabajo of servicio.trabajos(); track trabajo.id) {
      <article class="card mb-3">
        <div class="card-body">
          <div class="d-flex flex-wrap gap-2 justify-content-between align-items-start">
            <h2 class="h5 mb-1">{{ trabajo.herramienta }}</h2>
            @if (trabajo.estado !== 'en-curso') {
              <div class="d-flex flex-wrap gap-2">
                @if (trabajo.estado === 'interrumpido' && trabajo.reanudacion; as plan) {
                  <button type="button" class="btn btn-sm btn-primary" (click)="reanudar(trabajo.id)">
                    Reanudar ({{ plan.pendientes.length }} {{ plan.pendientes.length === 1 ? 'pendiente' : 'pendientes' }})
                  </button>
                }
                <button type="button" class="btn btn-sm btn-outline-secondary" (click)="quitar(trabajo.id)">
                  Quitar de la lista
                </button>
              </div>
            }
          </div>
          <div class="small text-body-secondary" role="status">
            @switch (trabajo.estado) {
              @case ('en-curso') {
                {{ trabajo.cancelando ? 'Cancelando…' : (trabajo.avance?.etapa || 'En curso') }}
              }
              @case ('completado') { Completado }
              @case ('parcial') { Completado con incidencias }
              @case ('fallido') { No se ha podido completar }
              @case ('cancelado') { Cancelado }
              @case ('interrumpido') { Seguimiento interrumpido }
            }
          </div>
          @if (trabajo.avance; as avance) {
            @if (!avance.indeterminado) {
              <progress class="w-100" [value]="avance.porcentaje" max="100" [attr.aria-label]="trabajo.herramienta"></progress>
            }
            @if (!trabajo.cancelando && avance.detalle) {
              <p class="small text-body-secondary mb-0">{{ avance.detalle }}</p>
            }
          }
          @if (trabajo.cancelable && !trabajo.cancelando) {
            <button type="button" class="btn btn-sm btn-outline-danger mt-2" (click)="servicio.cancelar(trabajo.id)">
              Cancelar trabajo
            </button>
          }
          @if (trabajo.mensaje) {
            <p class="small mt-2 mb-0">{{ trabajo.mensaje }}</p>
          }
          @if (trabajo.archivos.length) {
            <app-result-list [archivos]="trabajo.archivos"></app-result-list>
          } @else if (trabajo.tuvoArchivos) {
            <p class="small text-body-secondary mt-2 mb-0">Los archivos de este trabajo ya no están disponibles.</p>
          }
        </div>
      </article>
    } @empty {
      @if (servicio.recuperando()) {
        <p class="text-body-secondary" role="status">Cargando trabajos…</p>
      } @else if (!error()) {
        <p class="text-body-secondary">Todavía no hay trabajos en esta sesión.</p>
      }
    }
    @if (servicio.sesionesAnteriores(); as anteriores) {
      @if (anteriores.length) {
        <section class="mt-4" aria-labelledby="sesiones-anteriores">
          <h2 class="h5" id="sesiones-anteriores">Trabajos de sesiones anteriores</h2>
          <ul class="list-group mb-3">
            @for (sesion of anteriores; track sesion.id) {
              <li class="list-group-item d-flex justify-content-between align-items-center gap-2 flex-wrap">
                <div>
                  <p class="mb-0">{{ sesion.herramienta }}</p>
                  <p class="small text-body-secondary mb-0">
                    {{ fecha(sesion.inicio) }} · {{ sesion.trabajos }} {{ sesion.trabajos === 1 ? 'trabajo' : 'trabajos' }}
                    · Caduca {{ fecha(sesion.caduca * 1000) }}
                  </p>
                </div>
                <button type="button" class="btn btn-sm btn-outline-primary" [disabled]="abriendoAnterior()"
                  (click)="abrirAnterior(sesion.id)">Abrir sesión</button>
              </li>
            }
          </ul>
        </section>
      }
    }
  `,
})
export class TrabajosComponent implements OnInit {
  readonly servicio = inject(TrabajosService);
  readonly error = signal(false);
  readonly abriendoAnterior = signal(false);
  readonly interrumpido = (trabajo: { estado: string }) => trabajo.estado === 'interrumpido';

  /** Con el locale escrito: el `date` de Angular saldría en formato estadounidense. */
  readonly fecha = (cuando: string | number | Date): string =>
    new Date(cuando).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });

  ngOnInit(): void {
    void this.recuperar();
  }

  async recuperar(): Promise<void> {
    const [recuperado] = await Promise.all([this.servicio.recuperar(), this.servicio.consultarSesionesAnteriores()]);
    this.error.set(!recuperado);
  }

  quitar(id: string): void {
    void this.servicio.quitar(id).catch(() => avisoError('No se ha podido quitar el trabajo de la lista.'));
  }

  reanudar(id: string): void {
    void this.servicio.reanudar(id).catch(() => avisoError('No se ha podido reanudar el lote. Comprueba los trabajos en curso.'));
  }

  async abrirAnterior(id: string): Promise<void> {
    this.abriendoAnterior.set(true);
    try { await this.servicio.abrirSesionAnterior(id); }
    catch (error) {
      void this.servicio.consultarSesionesAnteriores();
      avisoError(mensajeDeError(error, 'No se ha podido abrir la sesión anterior.'));
    } finally { this.abriendoAnterior.set(false); }
  }
}
