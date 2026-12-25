import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { avisoError, mensajeDeError } from '../../../shared/notify';
import { FilaAjusteComponent } from '../fila-ajuste.component';
import { InformeAjusteComponent } from './informe-ajuste.component';
import { SeccionAjustes } from './seccion';

/** Para cuando algo no va bien: lo que hace falta mandar para que se pueda arreglar. */
@Component({
  selector: 'app-ajustes-ayuda',
  imports: [FilaAjusteComponent, InformeAjusteComponent, RouterLink],
  template: `
    <div class="card tarjeta-ajustes">
      <app-informe-ajuste></app-informe-ajuste>
      <app-fila-ajuste titulo="Registros" detalle="La carpeta con lo que apunta la aplicación mientras trabaja. Puede llevar nombres de archivos: míralo antes de mandarlo.">
        <button type="button" class="btn btn-outline-secondary" (click)="abrir()">
          <i class="bi bi-folder2-open me-1" aria-hidden="true"></i>Abrir la carpeta
        </button>
      </app-fila-ajuste>
      <app-fila-ajuste titulo="Contar un fallo o pedir algo"
        detalle="En GitHub, donde se desarrolla. Lo que escribas ahí es público.">
        <a class="btn btn-outline-secondary" href="https://github.com/dvdmsv/caja-de-herramientas/issues"
          target="_blank" rel="noopener">
          <i class="bi bi-box-arrow-up-right me-1" aria-hidden="true"></i>Abrir GitHub
        </a>
      </app-fila-ajuste>
      <app-fila-ajuste titulo="Acerca de" detalle="Quién la hace, con qué y con qué licencia.">
        <a class="btn btn-outline-secondary" routerLink="/acerca-de">Ver</a>
      </app-fila-ajuste>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class AjustesAyudaComponent extends SeccionAjustes {
  abrir(): void {
    this.escritorio.abrirCarpetaDeDatos().catch(error => avisoError(mensajeDeError(error, 'No se ha podido abrir.')));
  }
}
