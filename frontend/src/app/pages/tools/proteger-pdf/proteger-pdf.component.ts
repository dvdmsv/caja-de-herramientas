
import { Component, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { FileQueueComponent } from '../../../shared/file-queue/file-queue.component';
import { PaginaHerramienta } from '../../../shared/pagina-herramienta';
import { ResultListComponent } from '../../../shared/result-list/result-list.component';
import { ToolControlsComponent } from '../../../shared/tool-controls/tool-controls.component';
import { ToolPageComponent } from '../../../shared/tool-page/tool-page.component';
import { SIN_SERVIDOR } from '../../../core/plataforma';
import { errorContrasenaNueva, LONGITUD_MAXIMA_PDF, LONGITUD_MINIMA_PDF } from '../../../shared/contrasena-pdf';

@Component({
  selector: 'app-proteger-pdf',
  imports: [FormsModule, FileQueueComponent, ResultListComponent, ToolControlsComponent, ToolPageComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './proteger-pdf.component.html',
})
export class ProtegerPdfComponent extends PaginaHerramienta {
  readonly local = SIN_SERVIDOR;
  readonly longitudMinima = LONGITUD_MINIMA_PDF;
  readonly longitudMaxima = LONGITUD_MAXIMA_PDF;
  protected readonly slug = 'proteger-pdf';
  protected override readonly unoPorUno = true;
  protected override get mensajeExito(): string {
    return this.accion === 'proteger' ? 'PDF protegido' : 'Contraseña quitada';
  }

  accion: 'proteger' | 'quitar' = 'proteger';
  password = '';
  repetida = '';
  passwordActual = '';

  get coinciden(): boolean {
    return this.password === this.repetida;
  }

  get errorContrasena(): string | null {
    return errorContrasenaNueva(this.password);
  }

  override get listo(): boolean {
    return super.listo && (this.accion === 'quitar' || (!this.errorContrasena && this.coinciden));
  }

  override get motivoBloqueo(): string | null {
    const motivo = super.motivoBloqueo;
    if (motivo || this.archivos.length === 0 || this.accion === 'quitar') {
      return motivo;
    }
    return this.errorContrasena ?? (this.coinciden ? null : 'Las dos contraseñas no coinciden.');
  }

  cambiarAccion(accion: 'proteger' | 'quitar'): void {
    this.accion = accion;
    this.alCambiarLista();
  }

  protected override opciones(): Record<string, unknown> {
    return this.accion === 'proteger'
      ? { accion: 'proteger', password: this.password, password_actual: this.passwordActual }
      : { accion: 'quitar', password_actual: this.passwordActual };
  }
}
