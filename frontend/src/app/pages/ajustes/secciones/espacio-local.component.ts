import { AsyncPipe } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { firstValueFrom } from 'rxjs';

import { PLAZOS } from '../../../core/ajustes-escritorio';
import { ApiService } from '../../../core/api.service';
import { LIMITES_LOCALES_DE_SERIE, MIB } from '../../../core/local/limites';
import { SIN_SERVIDOR } from '../../../core/plataforma';
import { esRetencionTrabajo, type RetencionTrabajo } from '../../../core/retencion-trabajo';
import { UsoService } from '../../../core/uso.service';
import { avisoError, confirmar, mensajeDeError } from '../../../shared/notify';
import { PesoPipe } from '../../../shared/peso.pipe';
import { duracionDelPlazo } from '../../../shared/uso';
import { FilaAjusteComponent } from '../fila-ajuste.component';

@Component({
  selector: 'app-espacio-local',
  imports: [AsyncPipe, FilaAjusteComponent, PesoPipe],
  template: `
    <section aria-labelledby="ajustes-espacio">
      <h2 class="h4 mt-4 mb-3" id="ajustes-espacio">Espacio de trabajo</h2>
      @if (uso | async; as ocupacion) {
        <app-fila-ajuste titulo="Archivos de trabajo" [detalle]="(ocupacion.usado | peso) + ' de ' + (ocupacion.tope | peso)">
          <button type="button" class="btn btn-outline-danger" [disabled]="ocupada() || !ocupacion.usado" (click)="vaciar()">
            Vaciar espacio de trabajo
          </button>
          @if (vaciada()) {
            <p debajo role="status" class="small text-success mt-1 mb-0">Espacio de trabajo vacío.</p>
          }
        </app-fila-ajuste>
        @if (local) {
          @if (espacioLibre() !== null) {
            <app-fila-ajuste titulo="Almacenamiento del teléfono"
              [detalle]="(espacioLibre() | peso) + ' disponibles en el dispositivo.'">
            </app-fila-ajuste>
          }
          @if (ocupacion.archivo_maximo; as archivo) {
            <form (submit)="$event.preventDefault(); guardarLimites(maximo.valueAsNumber, espacio.valueAsNumber)">
              <app-fila-ajuste titulo="Tamaño máximo por archivo" [detalle]="'Entre 1 y ' + maximos.archivo / mib + ' MB.'">
                <input #maximo class="form-control" type="number" step="1" min="1" [max]="maximos.archivo / mib"
                  aria-label="Tamaño máximo por archivo, en MB" [value]="archivo / mib" [disabled]="ocupada()" required>
              </app-fila-ajuste>
              <app-fila-ajuste titulo="Límite del espacio de trabajo"
                [detalle]="'Entre 1 y ' + maximos.espacio / mib + ' MB, incluidas las salidas.'">
                <input #espacio class="form-control" type="number" step="1" min="1" [max]="maximos.espacio / mib"
                  aria-label="Límite del espacio de trabajo, en MB" [value]="ocupacion.tope / mib" [disabled]="ocupada()" required>
              </app-fila-ajuste>
              <div class="d-flex flex-wrap gap-2 mx-3 mb-2">
                <button type="submit" class="btn btn-outline-primary" [disabled]="ocupada()">Guardar límites</button>
                <button type="button" class="btn btn-outline-secondary" [disabled]="ocupada()"
                  (click)="restablecerLimites(maximo, espacio)">Restablecer límites</button>
              </div>
              @if (limitesGuardados()) {
                <p class="small text-success mx-3 mb-2" role="status">Límites guardados.</p>
              }
              @if (ocupacion.usado > ocupacion.tope) {
                <p class="small text-body-secondary mx-3 mb-2">Libera espacio para volver a añadir archivos o generar resultados.</p>
              }
            </form>
          }
          <app-fila-ajuste titulo="Borrar los archivos de trabajo"
            detalle="Al abrir, subir o generar un archivo, el plazo de inactividad vuelve a empezar.">
            <select class="form-select" aria-label="Borrar los archivos de trabajo" [disabled]="ocupada()"
              (change)="cambiar($any($event.target), ocupacion.retencion ?? null)">
              @for (opcion of plazos; track opcion.valor) {
                <option [value]="opcion.valor ?? ''" [selected]="(ocupacion.retencion ?? null) === opcion.valor">
                  {{ opcion.texto }}
                </option>
              }
            </select>
          </app-fila-ajuste>
        } @else {
          @if (ocupacion.peticion_maxima; as peticion) {
            <app-fila-ajuste titulo="Tamaño máximo por subida" [detalle]="(peticion | peso) + ' por petición, según el servidor.'">
            </app-fila-ajuste>
          }
          @if (ocupacion.plazo) {
            <app-fila-ajuste titulo="Conservación" [detalle]="duracion(ocupacion.plazo) + ' de inactividad, según el servidor.'">
            </app-fila-ajuste>
          }
        }
        @if (ocupacion.imagen_maxima; as pixeles) {
          <app-fila-ajuste titulo="Procesamiento de imágenes"
            [detalle]="'Hasta ' + (pixeles / 1000000) + ' megapíxeles en operaciones de rasterizado.'">
          </app-fila-ajuste>
        }
      } @else {
        <button type="button" class="btn btn-outline-secondary" (click)="refrescar()">Consultar espacio</button>
      }
    </section>
  `,
})
export class EspacioLocalComponent implements OnInit {
  private readonly servicio = inject(UsoService);
  private readonly api = inject(ApiService);
  readonly uso = this.servicio.uso;
  readonly local = SIN_SERVIDOR;
  readonly ocupada = signal(false);
  readonly vaciada = signal(false);
  readonly limitesGuardados = signal(false);
  readonly espacioLibre = signal<number | null>(null);
  readonly mib = MIB;
  readonly maximos = LIMITES_LOCALES_DE_SERIE;
  readonly duracion = duracionDelPlazo;
  readonly plazos: { valor: RetencionTrabajo; texto: string }[] = [
    { valor: null, texto: 'Al vaciar el espacio' },
    { valor: 'al_reiniciar', texto: 'Al reiniciar la aplicación' },
    ...PLAZOS.filter(opcion => opcion.valor !== null),
  ];

  ngOnInit(): void {
    this.refrescar();
  }

  refrescar(): void {
    this.servicio.refrescar();
    if (this.local && Capacitor.getPlatform() === 'android') {
      void import('../../../core/local/android').then(m => m.leerEspacioLibreAndroid())
        .then(bytes => this.espacioLibre.set(Number.isFinite(bytes) && bytes >= 0 ? bytes : null))
        .catch(() => this.espacioLibre.set(null));
    }
  }

  async cambiar(selector: HTMLSelectElement, anterior: RetencionTrabajo): Promise<void> {
    if (this.ocupada()) return;
    const plazo = selector.value || null;
    if (!esRetencionTrabajo(plazo)) return;
    this.ocupada.set(true);
    try {
      await firstValueFrom(this.api.cambiarRetencionLocal(plazo));
      this.refrescar();
    } catch (error) {
      selector.value = anterior ?? '';
      avisoError(mensajeDeError(error, 'No se ha podido cambiar el plazo.'));
    } finally {
      this.ocupada.set(false);
    }
  }

  async restablecerLimites(archivo: HTMLInputElement, espacio: HTMLInputElement): Promise<void> {
    if (await this.guardarLimites(this.maximos.archivo / MIB, this.maximos.espacio / MIB)) {
      archivo.valueAsNumber = this.maximos.archivo / MIB;
      espacio.valueAsNumber = this.maximos.espacio / MIB;
    }
  }

  async guardarLimites(archivo: number, espacio: number): Promise<boolean> {
    if (this.ocupada()) return false;
    this.ocupada.set(true);
    this.limitesGuardados.set(false);
    try {
      await firstValueFrom(this.api.cambiarLimitesLocales(archivo * MIB, espacio * MIB));
      this.limitesGuardados.set(true);
      this.refrescar();
      return true;
    } catch (error) {
      avisoError(mensajeDeError(error, 'No se han podido cambiar los límites.'));
      return false;
    } finally {
      this.ocupada.set(false);
    }
  }

  async vaciar(): Promise<void> {
    if (this.ocupada()) return;
    this.ocupada.set(true);
    this.vaciada.set(false);
    try {
      if (await confirmar('¿Vaciar el espacio de trabajo?', 'Se borrarán los archivos de esta sesión, incluidos los resultados pendientes de guardar.', 'Vaciar espacio')) {
        await firstValueFrom(this.servicio.vaciar());
        this.vaciada.set(true);
      }
    } catch (error) {
      avisoError(mensajeDeError(error, 'No se ha podido vaciar el espacio de trabajo.'));
    } finally {
      this.ocupada.set(false);
    }
  }
}
