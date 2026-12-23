import { Component, OnInit, signal } from '@angular/core';

import { FirmasAndroid, type PreferenciaAutoridadTiempo } from '../../../core/local/firmas-digitales';
import { FilaAjusteComponent } from '../fila-ajuste.component';

@Component({
  selector: 'app-autoridad-tiempo-android',
  imports: [FilaAjusteComponent],
  template: `
    <section aria-labelledby="ajustes-sello-tiempo">
      <h2 class="h4 mt-4 mb-3" id="ajustes-sello-tiempo">Sello de tiempo</h2>
      <app-fila-ajuste titulo="Autoridad de sellado"
        detalle="Se usa en Marca de tiempo y en Firmar con certificado cuando activas el sello criptográfico.">
        @if (preferencia(); as actual) {
          <form (submit)="guardar($event, url)" class="d-grid gap-2">
            <label for="autoridad-tiempo-url" class="visually-hidden">URL de la autoridad de sellado</label>
            <input #url type="url" class="form-control" id="autoridad-tiempo-url"
              autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="300"
              [value]="actual.personalizada ?? ''" [placeholder]="actual.predeterminada" [disabled]="ocupada()"
              [attr.aria-describedby]="error() ? 'autoridad-tiempo-error' : null"
              [attr.aria-invalid]="error() ? 'true' : null" required>
            <div class="d-flex flex-wrap gap-2">
              <button type="submit" class="btn btn-outline-primary" [disabled]="ocupada()">Guardar autoridad</button>
              @if (actual.personalizada) {
                <button type="button" class="btn btn-outline-secondary" [disabled]="ocupada()" (click)="cambiar('', url)">
                  Restablecer autoridad
                </button>
              }
            </div>
          </form>
        } @else if (ocupada()) {
          <span role="status">Cargando autoridad de sellado…</span>
        } @else {
          <button type="button" class="btn btn-outline-secondary" (click)="cargar()">Volver a cargar</button>
        }
        @if (error()) {
          <p debajo class="small text-danger mt-1 mb-0" id="autoridad-tiempo-error" role="alert">{{ error() }}</p>
        }
        @if (aviso()) {
          <p debajo class="small mt-1 mb-0" role="status">{{ aviso() }}</p>
        }
      </app-fila-ajuste>
    </section>
  `,
})
export class AutoridadTiempoAndroidComponent implements OnInit {
  readonly preferencia = signal<PreferenciaAutoridadTiempo | null>(null);
  readonly ocupada = signal(false);
  readonly error = signal('');
  readonly aviso = signal('');

  ngOnInit(): void { void this.cargar(); }

  async cargar(): Promise<void> {
    this.ocupada.set(true);
    this.error.set('');
    try {
      this.preferencia.set(await FirmasAndroid.autoridadTiempo());
    } catch (error) {
      this.error.set(error instanceof Error && error.message || 'No se ha podido leer la autoridad de sellado.');
    } finally {
      this.ocupada.set(false);
    }
  }

  guardar(evento: SubmitEvent, campo: HTMLInputElement): void {
    evento.preventDefault();
    void this.cambiar(campo.value.trim(), campo);
  }

  async cambiar(url: string, campo: HTMLInputElement): Promise<void> {
    if (this.ocupada()) return;
    this.ocupada.set(true);
    this.error.set('');
    this.aviso.set('');
    try {
      const actual = await FirmasAndroid.guardarAutoridadTiempo({ url });
      this.preferencia.set(actual);
      campo.value = actual.personalizada ?? '';
      this.aviso.set(actual.personalizada ? 'Autoridad guardada.' : 'Autoridad predeterminada restablecida.');
    } catch (error) {
      this.error.set(error instanceof Error && error.message || 'No se ha podido guardar la autoridad de sellado.');
    } finally {
      this.ocupada.set(false);
    }
  }
}
