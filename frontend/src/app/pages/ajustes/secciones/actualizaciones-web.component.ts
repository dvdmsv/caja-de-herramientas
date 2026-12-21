import { Component, inject } from '@angular/core';

import { ActualizacionesWebService } from '../../../core/actualizaciones-web.service';
import { avisoError } from '../../../shared/notify';
import { FilaAjusteComponent } from '../fila-ajuste.component';

@Component({
  selector: 'app-actualizaciones-web',
  imports: [FilaAjusteComponent],
  template: `
    <section aria-labelledby="actualizaciones-web">
      <h2 class="h4 mt-4 mb-3" id="actualizaciones-web">Actualizaciones</h2>
      @if (servicio.admiteConsulta) {
        <app-fila-ajuste titulo="Versión web">
          <button type="button" class="btn btn-outline-primary" [disabled]="servicio.buscando()" (click)="servicio.buscar()">
            {{ servicio.buscando() ? 'Buscando…' : 'Buscar ahora' }}
          </button>
          <div debajo class="small mt-1" role="status">
            @switch (servicio.resultado()) {
              @case ('al-dia') { <p class="mb-0">Estás usando la versión web publicada.</p> }
              @case ('disponible') { <p class="mb-0">Hay una nueva versión web disponible.</p> }
              @case ('error') {
                <p class="text-danger mb-0">No se ha podido comprobar si hay una actualización. Inténtalo de nuevo.</p>
              }
            }
          </div>
          @if (servicio.resultado() === 'disponible') {
            <button type="button" class="btn btn-primary" (click)="servicio.recargar()">Recargar con la nueva versión</button>
          }
        </app-fila-ajuste>
        <app-fila-ajuste titulo="Buscar al abrir la aplicación" detalle="Consulta al servidor de esta aplicación al abrir la página.">
          <div class="form-check form-switch">
            <input class="form-check-input" type="checkbox" role="switch" aria-label="Buscar al abrir la aplicación"
              [checked]="servicio.alAbrir()" (change)="cambiarAvisos($any($event.target))">
          </div>
        </app-fila-ajuste>
      } @else {
        <p class="small text-body-secondary">La búsqueda de actualizaciones requiere una compilación de producción.</p>
      }
    </section>
  `,
})
export class ActualizacionesWebComponent {
  readonly servicio = inject(ActualizacionesWebService);

  cambiarAvisos(control: HTMLInputElement): void {
    try { this.servicio.cambiarAlAbrir(control.checked); }
    catch {
      control.checked = this.servicio.alAbrir();
      avisoError('No se ha podido guardar el ajuste de actualizaciones.');
    }
  }

}
