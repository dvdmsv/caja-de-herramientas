import { Component, OnInit, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import {
  abrirPdfRecibidoEnPortada, elegirCarpetaPreferidaAndroid, elegirDestinoPdfRecibido,
  guardarJuntoAlOriginalEnAndroid, leerPreferenciaDeGuardadoAndroid, preguntarSiempreAlGuardarEnAndroid,
} from '../../core/local/android';
import { SIN_SERVIDOR } from '../../core/plataforma';
import {
  admiteCarpetaHabitualWeb, elegirCarpetaHabitualWeb, leerPreferenciaDeGuardadoWeb,
  usarCarpetaDelOriginalWeb, usarDescargasDelNavegador,
} from '../../shared/guardado-web';
import { avisoError, mensajeDeError } from '../../shared/notify';
import type { PreferenciaDeGuardado } from '../../shared/preferencia-guardado';
import { FilaAjusteComponent } from './fila-ajuste.component';
import { AyudaLocalComponent } from './secciones/ayuda-local.component';
import { EspacioLocalComponent } from './secciones/espacio-local.component';
import { ActualizacionesAndroidComponent } from './secciones/actualizaciones-android.component';
import { ActualizacionesWebComponent } from './secciones/actualizaciones-web.component';
import { AvisosTrabajosComponent } from './secciones/avisos-trabajos.component';
import { AutoridadTiempoAndroidComponent } from './secciones/autoridad-tiempo-android.component';

@Component({
  imports: [
    FilaAjusteComponent, AyudaLocalComponent, EspacioLocalComponent, ActualizacionesAndroidComponent,
    ActualizacionesWebComponent, AvisosTrabajosComponent, AutoridadTiempoAndroidComponent,
  ],
  template: `
    <h1 class="h2 mb-4">Ajustes</h1>
    @if (admiteGuardado) {
      <section aria-labelledby="ajustes-guardado">
        <h2 class="h4 mb-3" id="ajustes-guardado">Guardado</h2>
        @if (preferencia(); as actual) {
          <app-fila-ajuste titulo="Destino de los archivos" [detalle]="detalle(actual)">
            <div class="d-flex flex-wrap gap-2">
              <button type="button" class="btn btn-outline-primary" [disabled]="ocupada()" (click)="elegir()">
                {{ actual.modo === 'carpeta' ? 'Cambiar carpeta' : 'Elegir carpeta' }}
              </button>
              @if (actual.modo !== 'junto') {
                <button type="button" class="btn btn-outline-secondary" [disabled]="ocupada()" (click)="guardarJunto()">
                  Guardar junto al original
                </button>
              }
              @if (actual.modo === 'carpeta' || actual.modo === 'junto') {
                <button type="button" class="btn btn-outline-secondary" [disabled]="ocupada()" (click)="restablecer()">
                  {{ botonPredeterminado }}
                </button>
              }
            </div>
          </app-fila-ajuste>
        } @else if (ocupada()) {
          <p role="status">Cargando ajustes de guardado…</p>
        } @else {
          <button type="button" class="btn btn-outline-secondary" (click)="cargar()">Volver a cargar</button>
        }
      </section>
    }
    <app-espacio-local></app-espacio-local>
    @if (androidNativo || !local) {
      <app-avisos-trabajos></app-avisos-trabajos>
    }
    @if (androidNativo) {
      <section aria-labelledby="apertura-android">
        <h2 class="h4 mt-4 mb-3" id="apertura-android">Apertura de archivos</h2>
        <app-fila-ajuste titulo="Al abrir un PDF desde otra aplicación"
          detalle="Si el visor ya está abierto, añade el PDF a sus pestañas.">
          <select class="form-select" aria-label="Al abrir un PDF desde otra aplicación"
            [value]="pdfEnPortada() ? 'portada' : 'visor'" (change)="cambiarDestinoPdf($any($event.target))">
            <option value="visor">Ir al visor PDF</option>
            <option value="portada">Elegir herramienta en Inicio</option>
          </select>
        </app-fila-ajuste>
      </section>
      <app-autoridad-tiempo-android></app-autoridad-tiempo-android>
      <app-actualizaciones-android></app-actualizaciones-android>
    } @else if (!local) {
      <app-actualizaciones-web></app-actualizaciones-web>
    }
    <app-ayuda-local></app-ayuda-local>
  `,
})
export class AjustesLocalComponent implements OnInit {
  readonly preferencia = signal<PreferenciaDeGuardado | null>(null);
  readonly ocupada = signal(false);
  readonly local = SIN_SERVIDOR;
  readonly androidNativo = SIN_SERVIDOR && Capacitor.getPlatform() === 'android';
  readonly pdfEnPortada = signal(this.androidNativo && abrirPdfRecibidoEnPortada());
  readonly admiteGuardado = SIN_SERVIDOR ? this.androidNativo : admiteCarpetaHabitualWeb();
  readonly botonPredeterminado = SIN_SERVIDOR ? 'Preguntar siempre' : 'Usar descargas del navegador';

  ngOnInit(): void {
    if (this.admiteGuardado) void this.cargar();
  }

  cambiarDestinoPdf(control: HTMLSelectElement): void {
    const portada = control.value === 'portada';
    try {
      elegirDestinoPdfRecibido(portada);
      this.pdfEnPortada.set(portada);
    } catch {
      control.value = this.pdfEnPortada() ? 'portada' : 'visor';
      avisoError('No se ha podido guardar el destino de los PDF recibidos.');
    }
  }

  detalle(actual: PreferenciaDeGuardado): string {
    if (actual.modo === 'preguntar') return 'Preguntar cada vez que guardes un archivo.';
    if (actual.modo === 'descargas') return 'Guardar según la configuración de descargas del navegador.';
    if (actual.modo === 'junto') {
      return 'Elige los archivos desde una carpeta con permiso de escritura para guardar allí los resultados.';
    }
    return actual.disponible
      ? `Guardar en «${actual.nombre}» sin reemplazar archivos existentes.`
      : 'La carpeta ha dejado de estar disponible. Vuelve a elegirla o restablece el destino predeterminado.';
  }

  cargar(): Promise<void> {
    return this.aplicar(SIN_SERVIDOR ? leerPreferenciaDeGuardadoAndroid : leerPreferenciaDeGuardadoWeb);
  }

  elegir(): Promise<void> {
    return this.aplicar(SIN_SERVIDOR ? elegirCarpetaPreferidaAndroid : elegirCarpetaHabitualWeb);
  }

  restablecer(): Promise<void> {
    return this.aplicar(SIN_SERVIDOR ? preguntarSiempreAlGuardarEnAndroid : usarDescargasDelNavegador);
  }

  guardarJunto(): Promise<void> {
    return this.aplicar(SIN_SERVIDOR ? guardarJuntoAlOriginalEnAndroid : usarCarpetaDelOriginalWeb);
  }

  private async aplicar(accion: () => Promise<PreferenciaDeGuardado | null>): Promise<void> {
    if (this.ocupada()) return;
    this.ocupada.set(true);
    try {
      const actual = await accion();
      if (actual) this.preferencia.set(actual);
    } catch (error) {
      avisoError(mensajeDeError(error, error instanceof Error ? error.message : 'No se ha podido cambiar el ajuste de guardado.'));
    } finally {
      this.ocupada.set(false);
    }
  }
}
