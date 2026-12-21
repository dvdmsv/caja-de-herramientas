import { Component, HostListener, OnInit, inject, signal } from '@angular/core';

import { ESPERAS_DE_AVISO, textoDeEspera } from '../../../core/ajustes-escritorio';
import { AvisosTrabajosService } from '../../../core/avisos-trabajos.service';
import { avisoError } from '../../../shared/notify';
import { FilaAjusteComponent } from '../fila-ajuste.component';

@Component({
  selector: 'app-avisos-trabajos',
  imports: [FilaAjusteComponent],
  template: `
    <section aria-labelledby="avisos-trabajos">
      <h2 class="h4 mt-4 mb-3" id="avisos-trabajos">Avisos de trabajos</h2>
      @if (servicio.disponible) {
        <app-fila-ajuste titulo="Avisar al terminar" detalle="Recibe una notificación cuando termine un trabajo y estés usando otra aplicación o pestaña.">
          <div class="form-check form-switch">
            <input class="form-check-input" type="checkbox" role="switch" aria-label="Avisar al terminar"
              [checked]="servicio.preferencia().activa && !sinPermiso()" [disabled]="ocupada()"
              (change)="activar($any($event.target))">
          </div>
          @if (sinPermiso()) {
            <p debajo class="small text-body-secondary mt-2 mb-0" role="status">
              {{ servicio.android
                ? 'Android bloquea las notificaciones de la aplicación.'
                : 'Concede permiso para las notificaciones en los ajustes de este sitio en el navegador.' }}
            </p>
          }
          @if (sinPermiso() && servicio.android) {
            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="abrirAjustes()">Abrir ajustes de Android</button>
          }
        </app-fila-ajuste>
        <app-fila-ajuste titulo="A partir de" detalle="Duración mínima del trabajo para enviar el aviso.">
          <select class="form-select" aria-label="A partir de cuánto tiempo"
            [value]="servicio.preferencia().desde" [disabled]="!servicio.preferencia().activa || sinPermiso() || ocupada()"
            (change)="cambiarEspera($any($event.target))">
            @for (segundos of esperas; track segundos) {
              <option [value]="segundos">{{ texto(segundos) }}</option>
            }
          </select>
        </app-fila-ajuste>
      } @else {
        <p class="small text-body-secondary">Las notificaciones requieren un navegador compatible y una conexión segura.</p>
      }
    </section>
  `,
})
export class AvisosTrabajosComponent implements OnInit {
  readonly servicio = inject(AvisosTrabajosService);
  readonly esperas = ESPERAS_DE_AVISO;
  readonly texto = textoDeEspera;
  readonly ocupada = signal(false);
  readonly sinPermiso = signal(false);

  ngOnInit(): void {
    void this.refrescarPermiso();
  }

  @HostListener('window:focus')
  async refrescarPermiso(): Promise<void> {
    if (this.servicio.preferencia().activa || this.sinPermiso()) {
      this.sinPermiso.set(!await this.servicio.permitido().catch(() => false));
    }
  }

  async activar(control: HTMLInputElement): Promise<void> {
    this.ocupada.set(true);
    try {
      this.sinPermiso.set(!await this.servicio.activar(control.checked));
    } catch {
      avisoError('No se ha podido cambiar el ajuste de avisos.');
    } finally {
      control.checked = this.servicio.preferencia().activa && !this.sinPermiso();
      this.ocupada.set(false);
    }
  }

  cambiarEspera(control: HTMLSelectElement): void {
    try { this.servicio.cambiarEspera(Number(control.value)); }
    catch {
      control.value = String(this.servicio.preferencia().desde);
      avisoError('No se ha podido guardar la duración mínima.');
    }
  }

  abrirAjustes(): void {
    void this.servicio.abrirAjustesAndroid().catch(() => avisoError('No se han podido abrir los ajustes de Android.'));
  }
}
