import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { InformacionAplicacionService, versionVisible } from '../../../core/informacion-aplicacion.service';
import { FilaAjusteComponent } from '../fila-ajuste.component';
import { InformeAjusteComponent } from './informe-ajuste.component';

@Component({
  selector: 'app-ayuda-local',
  imports: [FilaAjusteComponent, InformeAjusteComponent, RouterLink],
  template: `
    <section aria-labelledby="ajustes-ayuda">
      <h2 class="h4 mt-4 mb-3" id="ajustes-ayuda">Ayuda y diagnóstico</h2>
      <app-informe-ajuste></app-informe-ajuste>
      <app-fila-ajuste titulo="Contar un fallo o pedir algo" detalle="En GitHub, donde se desarrolla. Lo que escribas ahí es público.">
        <a class="btn btn-outline-secondary" href="https://github.com/dvdmsv/caja-de-herramientas/issues"
          target="_blank" rel="noopener">Abrir GitHub</a>
      </app-fila-ajuste>
      <app-fila-ajuste titulo="Acerca de" [detalle]="version()">
        <a class="btn btn-outline-secondary" routerLink="/acerca-de">Ver versión y licencias</a>
      </app-fila-ajuste>
    </section>
  `,
})
export class AyudaLocalComponent implements OnInit {
  private readonly informacion = inject(InformacionAplicacionService);
  readonly version = signal('');

  ngOnInit(): void {
    void this.informacion.identidad()
      .then(identidad => this.version.set(`Caja de herramientas · ${versionVisible(identidad) ?? identidad.plataforma}`))
      .catch(() => undefined);
  }
}
