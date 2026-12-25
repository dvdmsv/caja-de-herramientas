import { Component, inject, signal } from '@angular/core';

import { InformeService } from '../../../shared/informe/informe.service';
import { FilaAjusteComponent } from '../fila-ajuste.component';

/** El informe de fallos en Ajustes, igual en la Web, Windows y Android. */
@Component({
  selector: 'app-informe-ajuste',
  imports: [FilaAjusteComponent],
  template: `
    <app-fila-ajuste titulo="Informe de fallos"
      detalle="La versión, el equipo y los fallos de los últimos siete días. Lo ves antes y lo envías tú: no lleva tus archivos ni sus nombres, y no se manda solo.">
      <div class="d-flex flex-wrap gap-2">
        <button type="button" class="btn btn-outline-primary" (click)="ver()">Ver informe</button>
        <button type="button" class="btn btn-outline-secondary" (click)="borrar()">Borrar fallos</button>
      </div>
      <p debajo class="small text-success mt-1 mb-0" role="status">{{ borrados() ? 'Fallos borrados.' : '' }}</p>
    </app-fila-ajuste>
  `,
})
export class InformeAjusteComponent {
  private readonly informe = inject(InformeService);
  readonly borrados = signal(false);

  ver(): void {
    this.borrados.set(false);
    void this.informe.abrir();
  }

  borrar(): void {
    this.informe.borrar();
    this.borrados.set(true);
  }
}
