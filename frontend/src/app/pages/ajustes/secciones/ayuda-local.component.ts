import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { ApiService } from '../../../core/api.service';
import { InformacionAplicacionService } from '../../../core/informacion-aplicacion.service';
import { avisoError, mensajeDeError } from '../../../shared/notify';
import { copiarAlPortapapeles } from '../../../shared/portapapeles';
import { FilaAjusteComponent } from '../fila-ajuste.component';

@Component({
  selector: 'app-ayuda-local',
  imports: [FilaAjusteComponent, RouterLink],
  template: `
    <section aria-labelledby="ajustes-ayuda">
      <h2 class="h4 mt-4 mb-3" id="ajustes-ayuda">Ayuda y diagnóstico</h2>
      <app-fila-ajuste titulo="Información para soporte" detalle="Versión, entorno y fallos recientes de esta sesión.">
        <div class="d-flex flex-wrap gap-2">
          <button type="button" class="btn btn-outline-primary" [disabled]="!datos() || ocupada()" (click)="copiar()">
            Copiar para soporte
          </button>
          <button type="button" class="btn btn-outline-secondary" [disabled]="!datos() || ocupada()" (click)="guardar()">
            Guardar diagnóstico
          </button>
        </div>
        @if (copiada()) {
          <p debajo class="small text-success mt-1 mb-0" role="status">Información copiada.</p>
        }
      </app-fila-ajuste>
      <app-fila-ajuste titulo="Informar de un fallo">
        <a class="btn btn-outline-secondary" href="https://github.com/dvdmsv/caja-de-herramientas/issues"
          target="_blank" rel="noopener">Abrir GitHub</a>
      </app-fila-ajuste>
      <app-fila-ajuste titulo="Acerca de" [detalle]="datos()?.[0] ?? ''">
        <a class="btn btn-outline-secondary" routerLink="/acerca-de">Ver versión y licencias</a>
      </app-fila-ajuste>
    </section>
  `,
})
export class AyudaLocalComponent implements OnInit {
  private readonly informacion = inject(InformacionAplicacionService);
  private readonly api = inject(ApiService);
  readonly datos = signal<string[] | null>(null);
  readonly copiada = signal(false);
  readonly ocupada = signal(false);

  ngOnInit(): void {
    void this.informacion.datosDeSoporte().then(datos => this.datos.set(datos)).catch(() =>
      avisoError('No se ha podido leer la información de soporte.'));
  }

  copiar(): Promise<void> {
    return this.aplicar(async texto => {
      await copiarAlPortapapeles(texto);
      this.copiada.set(true);
    }, 'No se ha podido copiar el diagnóstico.');
  }

  guardar(): Promise<void> {
    return this.aplicar(texto => this.api.guardarArchivo(
      new Blob([texto], { type: 'text/plain;charset=utf-8' }), 'diagnostico-caja-de-herramientas.txt'),
    'No se ha podido guardar el diagnóstico.');
  }

  private async aplicar(accion: (texto: string) => Promise<void>, errorDeRespaldo: string): Promise<void> {
    const datos = this.datos();
    if (!datos || this.ocupada()) return;
    this.ocupada.set(true);
    this.copiada.set(false);
    try {
      await accion(this.informacion.diagnostico(datos));
    } catch (error) {
      avisoError(mensajeDeError(error, errorDeRespaldo));
    } finally {
      this.ocupada.set(false);
    }
  }
}
