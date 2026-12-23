import { Component, OnInit, computed, inject } from '@angular/core';

import { ActualizacionesAndroidService } from '../../../core/actualizaciones-android.service';
import type { PublicacionAndroid } from '../../../core/actualizaciones-android';
import { fechaLegible } from '../../../core/novedades';
import { avisoError, mensajeDeError } from '../../../shared/notify';
import { FilaAjusteComponent } from '../fila-ajuste.component';

@Component({
  selector: 'app-actualizaciones-android',
  imports: [FilaAjusteComponent],
  template: `
    <section aria-labelledby="actualizaciones-android">
      <h2 class="h4 mt-4 mb-3" id="actualizaciones-android">Actualizaciones</h2>
      <app-fila-ajuste titulo="Versión instalada" [detalle]="servicio.version() ?? ''">
        @if (servicio.canal()?.tipo === 'play') {
          <button type="button" class="btn btn-outline-primary" (click)="tienda()">Abrir Google Play</button>
        } @else {
          <button type="button" class="btn btn-outline-primary" [disabled]="servicio.buscando()" (click)="servicio.buscar()">
            {{ servicio.buscando() ? 'Buscando…' : 'Buscar ahora' }}
          </button>
        }
        @if (servicio.error()) {
          <p debajo class="small text-danger mt-1 mb-0" role="status">{{ servicio.error() }}</p>
        }
      </app-fila-ajuste>
      @if (servicio.canal()?.tipo === 'apk') {
        <app-fila-ajuste titulo="Buscar al abrir la aplicación" detalle="Consulta GitHub al abrir, como máximo una vez al día.">
          <div class="form-check form-switch">
            <input class="form-check-input" type="checkbox" role="switch" aria-label="Buscar al abrir la aplicación"
              [checked]="servicio.preferencias().alAbrir" (change)="cambiarAvisos($any($event.target))">
          </div>
        </app-fila-ajuste>
        @if (servicio.preferencias().saltada; as saltada) {
          <app-fila-ajuste titulo="Versión saltada" [detalle]="saltada">
            <button type="button" class="btn btn-outline-secondary" (click)="preferencia({saltada: null})">
              Volver a avisarme
            </button>
          </app-fila-ajuste>
        }
      }
      @if (servicio.resultado(); as consulta) {
        @if (consulta.nuevas[0]; as nueva) {
          <div class="card mt-3">
            <div class="card-body">
              <h3 class="h5" aria-live="polite">Android {{ nueva.version }} disponible</h3>
              @if (compatible()) {
                <p class="small text-body-secondary">El navegador descarga la APK y Android pide confirmación para instalarla.</p>
              }
              <div class="d-flex flex-wrap gap-2">
                @if (compatible(); as apk) {
                  <button type="button" class="btn btn-primary" (click)="abrir(apk, true)">
                    {{ apk === nueva ? 'Descargar APK' : 'Descargar APK ' + apk.version }}
                  </button>
                }
                <button type="button" class="btn btn-outline-secondary" (click)="abrir(nueva, false)">Ver publicación</button>
                @if (servicio.preferencias().saltada !== nueva.version) {
                  <button type="button" class="btn btn-outline-secondary" (click)="preferencia({saltada: nueva.version})">
                    Saltar esta versión
                  </button>
                }
              </div>
              @for (publicacion of consulta.nuevas; track publicacion.version) {
                <div class="border-top mt-3 pt-3">
                  <h4 class="h6">
                    Versión {{ publicacion.version }}
                    @if (fecha(publicacion.fecha); as fechaPublicacion) {
                      <small class="text-body-secondary">· {{ fechaPublicacion }}</small>
                    }
                  </h4>
                  @if (publicacion.novedades.length) {
                    <p class="mb-1">Novedades</p>
                    <ul>@for (nota of publicacion.novedades; track $index) { <li>{{ nota }}</li> }</ul>
                  }
                  @if (publicacion.arreglos.length) {
                    <p class="mb-1">Arreglos</p>
                    <ul>@for (nota of publicacion.arreglos; track $index) { <li>{{ nota }}</li> }</ul>
                  }
                </div>
              }
            </div>
          </div>
        } @else if (consulta.completa) {
          <p class="small text-body-secondary mt-2" role="status">Sin actualizaciones disponibles para esta instalación.</p>
        }
        @if (!consulta.completa) {
          <p class="small text-body-secondary mt-2" role="status">GitHub devolvió una lista parcial de publicaciones.</p>
        }
      }
    </section>
  `,
})
export class ActualizacionesAndroidComponent implements OnInit {
  readonly servicio = inject(ActualizacionesAndroidService);
  readonly fecha = fechaLegible;
  readonly compatible = computed(() => this.servicio.resultado()?.nuevas.find(publicacion => publicacion.apkCompatible));

  ngOnInit(): void {
    void this.servicio.cargar();
  }

  cambiarAvisos(control: HTMLInputElement): void {
    this.preferencia({ alAbrir: control.checked });
    control.checked = this.servicio.preferencias().alAbrir;
  }

  preferencia(cambio: { alAbrir?: boolean; saltada?: string | null }): void {
    try { this.servicio.cambiar(cambio); }
    catch { avisoError('No se ha podido guardar el ajuste de actualizaciones.'); }
  }

  abrir(publicacion: PublicacionAndroid, descargar: boolean): void {
    this.servicio.abrirPublicacion(publicacion, descargar).catch(error =>
      avisoError(mensajeDeError(error, 'No se ha podido abrir la publicación.')));
  }

  tienda(): void {
    this.servicio.abrirTienda().catch(error => avisoError(mensajeDeError(error, 'No se ha podido abrir Google Play.')));
  }
}
