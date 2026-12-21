
import { Component, ElementRef, Input, OnChanges, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Capacitor } from '@capacitor/core';

import { ApiService, ArchivoServidor, ResumenTamano } from '../../core/api.service';
import { EscritorioService } from '../../core/escritorio.service';
import { SIN_SERVIDOR } from '../../core/plataforma';
import { PesoPipe } from '../peso.pipe';
import { UsarEnComponent } from '../usar-en/usar-en.component';
import { VistaPreviaComponent } from '../vista-previa/vista-previa.component';
import { tipoDeVistaPrevia } from '../tipos-archivo';
import { porcentajeAhorro, sinAhorro } from '../ahorro';
import { avisoError, avisoExito, mensajeDeError } from '../notify';
import { admiteDestinoDeCarpetaWeb, guardarTodosEnWeb } from '../carpetas-web';

/**
 * Resultados de una herramienta: verlos y renombrarlos antes de descargar,
 * descarga individual, descarga de todo en un ZIP y, si la herramienta lo
 * aporta, cuánto se ha ahorrado.
 *
 * Al ser común a todas las herramientas, lo que se añada aquí lo tienen todas.
 */
@Component({
  selector: 'app-result-list',
  imports: [FormsModule, PesoPipe, UsarEnComponent, VistaPreviaComponent],
  templateUrl: './result-list.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './result-list.component.css',
})
export class ResultListComponent implements OnChanges {
  private readonly api = inject(ApiService);
  readonly escritorio = inject(EscritorioService);
  private readonly androidNativo = SIN_SERVIDOR && Capacitor.getPlatform() === 'android';
  readonly guardadoEnCarpeta = this.escritorio.activo || this.androidNativo || (!SIN_SERVIDOR && admiteDestinoDeCarpetaWeb());
  guardandoTodo = false;

  @ViewChild('entradaNombre') entradaNombre?: ElementRef<HTMLInputElement>;

  @Input() archivos: ArchivoServidor[] = [];
  @Input() resumen: ResumenTamano | null = null;
  @Input() devuelveOriginalSinAhorro = true;
  /** Nombre propuesto para el ZIP cuando hay varios archivos. */
  @Input() nombreZip = 'resultados.zip';

  empaquetando = false;

  /** Id del archivo que se está renombrando, si hay alguno. */
  editando: string | null = null;
  borrador = '';
  guardando = false;

  /** Nombre del ZIP, sin la extensión: el usuario puede cambiarlo. */
  nombreDelZip = '';

  /** Archivo que se está viendo en la ventana de vista previa, si hay alguno. */
  viendo: ArchivoServidor | null = null;
  /** El ojo que la abrió, para devolverle el foco al cerrar. */
  private abrioLaVista: HTMLElement | null = null;

  /** Cada tanda de resultados vuelve a proponer el nombre de su herramienta. */
  ngOnChanges(): void {
    this.nombreDelZip = sinExtension(this.nombreZip);
    this.editando = null;
    this.viendo = null;
  }

  // --- vista previa -----------------------------------------------------

  /** Si el navegador sabe enseñar este resultado; si no, no se ofrece el ojo. */
  sePuedeVer(archivo: ArchivoServidor): boolean {
    return tipoDeVistaPrevia(archivo.name) !== null;
  }

  ver(archivo: ArchivoServidor, evento: Event): void {
    this.abrioLaVista = evento.currentTarget as HTMLElement;
    this.viendo = archivo;
  }

  cerrarVista(): void {
    this.viendo = null;
    // Quien navegue con el teclado vuelve al botón que abrió la ventana.
    this.abrioLaVista?.focus();
    this.abrioLaVista = null;
  }

  /** Porcentaje ahorrado; null si no hubo ahorro o no hay datos. */
  get ahorro(): number | null {
    return porcentajeAhorro(this.resumen);
  }

  /** La herramienta prometía aligerar y no ha conseguido nada. */
  get yaOptimizado(): boolean {
    return this.devuelveOriginalSinAhorro && sinAhorro(this.resumen);
  }

  // --- renombrado -------------------------------------------------------

  extensionDe(archivo: ArchivoServidor): string {
    const punto = archivo.name.lastIndexOf('.');
    return punto > 0 ? archivo.name.slice(punto) : '';
  }

  editar(archivo: ArchivoServidor): void {
    this.editando = archivo.id;
    // Sólo se edita el nombre: la extensión la decide la herramienta.
    this.borrador = sinExtension(archivo.name);
    setTimeout(() => this.entradaNombre?.nativeElement.select());
  }

  cancelar(): void {
    this.editando = null;
  }

  confirmar(archivo: ArchivoServidor): void {
    const nombre = this.borrador.trim();
    if (!nombre || nombre === sinExtension(archivo.name)) {
      this.cancelar();
      return;
    }
    this.guardando = true;
    this.api.renombrar(archivo.id, nombre).subscribe({
      next: renombrado => {
        // El servidor devuelve el nombre ya saneado: es el que vale.
        archivo.name = renombrado.name;
        this.guardando = false;
        this.editando = null;
      },
      error: err => {
        this.guardando = false;
        avisoError(mensajeDeError(err, 'No se ha podido cambiar el nombre.'));
      },
    });
  }

  // --- descarga ---------------------------------------------------------

  descargar(archivo: ArchivoServidor): void {
    this.api.descargar(archivo).subscribe({
      error: err => avisoError(mensajeDeError(err, 'No se ha podido descargar el archivo.')),
    });
  }

  /** Sólo en Android: la hoja de compartir del sistema. */
  readonly local = SIN_SERVIDOR;
  compartiendo = false;

  async compartir(archivo: ArchivoServidor): Promise<void> {
    this.compartiendo = true;
    try {
      const [{ compartirEnAndroid }, contenido] = await Promise.all([
        import('../../core/local/android'), firstValueFrom(this.api.contenido(archivo))]);
      await compartirEnAndroid(contenido, archivo.name);
    } catch (err) {
      avisoError(mensajeDeError(err, 'No se ha podido compartir el archivo.'));
    } finally {
      this.compartiendo = false;
    }
  }

  descargarTodo(): void {
    this.empaquetando = true;
    const ids = this.archivos.map(archivo => archivo.id);

    this.api.empaquetar(ids, `${this.nombreDelZip.trim() || 'resultados'}.zip`).subscribe({
      next: zip => {
        this.empaquetando = false;
        this.descargar(zip);
      },
      error: err => {
        this.empaquetando = false;
        avisoError(mensajeDeError(err, 'No se ha podido preparar el ZIP.'));
      },
    });
  }

  /** Cada resultado suelto en la carpeta que se elija, con su nombre. */
  async guardarTodo(): Promise<void> {
    if (this.guardandoTodo || !this.guardadoEnCarpeta) return;
    this.guardandoTodo = true;
    try {
      const archivos = this.archivos.map(archivo => ({
        nombre: archivo.name,
        contenido: () => firstValueFrom(this.api.contenido(archivo)),
      }));
      if (this.escritorio.activo) {
        await this.escritorio.guardarTodos(archivos);
      } else if (this.androidNativo) {
        const { guardarTodosEnAndroid } = await import('../../core/local/android');
        const guardados = await guardarTodosEnAndroid(archivos);
        if (guardados) avisoExito(`Guardados ${guardados} archivos`);
      } else {
        const guardados = await guardarTodosEnWeb(archivos);
        if (guardados) avisoExito(`Guardados ${guardados} archivos`);
      }
    } catch (error) {
      avisoError(mensajeDeError(error, error instanceof Error ? error.message : 'No se han podido guardar los archivos.'));
    } finally {
      this.guardandoTodo = false;
    }
  }
}

function sinExtension(nombre: string): string {
  const punto = nombre.lastIndexOf('.');
  return punto > 0 ? nombre.slice(0, punto) : nombre;
}
