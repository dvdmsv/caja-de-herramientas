import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { avisoError, mensajeDeError } from '../notify';
import { InformeService } from '../informe/informe.service';

/**
 * La franja de después de un cierre inesperado. No bloquea ni quita el foco: la
 * persona ha vuelto a por lo suyo, y contarlo es opcional. Sale una vez.
 */
@Component({
  selector: 'app-aviso-cierre',
  template: `
    <div role="status">
      @if (cierre() === 'motor' || (cierre() && !completa())) {
        <div class="franja border-bottom" [class.franja--motor]="cierre() === 'motor'">
          <div class="container franja__contenido">
            <p class="mb-0">{{ texto() }}</p>
            <div class="franja__botones">
              @if (cierre() === 'motor') {
                <button type="button" class="btn btn-sm btn-primary" (click)="reiniciar()">Reiniciar</button>
              }
              <button type="button" class="btn btn-sm btn-outline-primary" (click)="ver()">Ver informe</button>
              <button type="button" class="btn btn-sm btn-outline-secondary" (click)="informe.cierre.set(null)">Ahora no</button>
            </div>
          </div>
        </div>
      }
    </div>
  `,
  styleUrl: './aviso-cierre.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AvisoCierreComponent {
  /** En el visor, que ocupa toda la pantalla, espera a que se salga de él. */
  readonly completa = input(false);
  readonly informe = inject(InformeService);
  readonly cierre = this.informe.cierre.asReadonly();
  readonly texto = computed(() => ({
    aplicacion: 'La aplicación se cerró de forma inesperada.',
    pestana: 'Esta página se cerró de forma inesperada mientras trabajaba.',
    motor: 'La parte que procesa los archivos se ha detenido. Reinicia la aplicación para seguir.',
  })[this.cierre() ?? 'aplicacion']);

  ver(): void {
    // Con el motor caído hace falta seguir teniendo a mano «Reiniciar».
    if (this.cierre() !== 'motor') this.informe.cierre.set(null);
    void this.informe.abrir();
  }

  reiniciar(): void {
    this.informe.reiniciar().catch(error => avisoError(mensajeDeError(error, 'Cierra la aplicación y vuelve a abrirla.')));
  }
}
