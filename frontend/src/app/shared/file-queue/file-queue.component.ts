import { CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';

import { Component, ChangeDetectorRef, EventEmitter, Input, OnInit, Output, ViewChild, ElementRef, ChangeDetectionStrategy, inject, signal } from '@angular/core';

import { AsyncPipe } from '@angular/common';

import { UsoSesion } from '../../core/api.service';
import { EntradaArchivo } from '../../core/traspaso.service';
import { UsoService } from '../../core/uso.service';
import { EscritorioService } from '../../core/escritorio.service';
import { CarpetasDeEntradaService } from '../../core/carpetas-de-entrada.service';
import { SIN_SERVIDOR } from '../../core/plataforma';
import { PesoPipe } from '../peso.pipe';
import { nivelDeUso } from '../uso';
import { avisoError, avisoInfo } from '../notify';
import { destinosPara } from '../../core/tools';
import { ColaReceptora, MARCO_HERRAMIENTA } from '../marco-herramienta';
import { encaja, explicarRechazo } from '../tipos-archivo';
import { admiteEntradaDeCarpetaWeb, archivosDeCarpetaWeb } from '../carpetas-web';
import { ayudaTactil } from '../tactil';

export type EstadoArchivo = 'local' | 'subiendo' | 'subido' | 'error';

/** Un archivo elegido por el usuario y su estado respecto al servidor. */
export interface ArchivoEnCola extends EntradaArchivo {
  estado: EstadoArchivo;
}

export function aCola(archivos: File[]): ArchivoEnCola[] {
  return archivos.map(file => ({ file, name: file.name, size: file.size, estado: 'local' as const }));
}

/**
 * Selector de archivos reutilizable: arrastrar y soltar, lista con estado y,
 * opcionalmente, reordenación. Lo comparten todas las herramientas.
 *
 * El componente sólo gestiona la selección y el orden; subir los archivos es
 * responsabilidad de la herramienta que lo usa.
 */
@Component({
  selector: 'app-file-queue',
  imports: [AsyncPipe, DragDropModule, PesoPipe],
  templateUrl: './file-queue.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './file-queue.component.css',
})
export class FileQueueComponent implements OnInit, ColaReceptora {
  @ViewChild('entrada') entrada!: ElementRef<HTMLInputElement>;
  @ViewChild('entradaCarpeta') entradaCarpeta?: ElementRef<HTMLInputElement>;

  /** Lista de archivos. El componente la modifica en sitio y avisa por `itemsChange`. */
  @Input() items: ArchivoEnCola[] = [];
  /**
   * Filtro del selector nativo, p. ej. `.pdf` o `image/*`. Si no se da, se usa
   * el `acepta` de la herramienta en el catálogo: sólo lo declaran a mano las
   * colas secundarias, como la de la imagen de la firma.
   */
  @Input() accept = '';
  @Input() multiple = true;
  /** Permite arrastrar para cambiar el orden (relevante en "unir PDF"). */
  @Input() ordenable = false;
  @Input() deshabilitado = false;
  @Input() ayuda = 'Arrastra tus archivos aquí o haz clic para elegirlos';

  /** La misma ayuda para una pantalla táctil, donde no hay nada que arrastrar. */
  get ayudaParaElDedo(): string {
    return ayudaTactil(this.ayuda);
  }

  @Output() itemsChange = new EventEmitter<ArchivoEnCola[]>();
  /** Se emite sólo con los archivos recién añadidos. */
  @Output() agregados = new EventEmitter<ArchivoEnCola[]>();

  arrastrando = false;

  private readonly marco = inject(MARCO_HERRAMIENTA, { optional: true });

  private readonly escritorio = inject(EscritorioService);
  private readonly carpetas = inject(CarpetasDeEntradaService);
  readonly carpetaWeb = !SIN_SERVIDOR && !this.escritorio.activo && admiteEntradaDeCarpetaWeb();
  private readonly guardarJunto = signal(false);
  leyendoCarpeta = false;

  /**
   * «Añadir una carpeta» usa el selector del sistema en las colas que admiten varios archivos.
   */
  get admiteCarpeta(): boolean {
    return (this.multiple || this.guardarJunto()) &&
      (this.escritorio.activo || this.carpetas.androidNativo || this.carpetaWeb);
  }

  async anadirCarpeta(): Promise<void> {
    if (!this.admiteCarpeta || this.deshabilitado || this.leyendoCarpeta) {
      return;
    }
    this.leyendoCarpeta = true;
    try {
      if (this.carpetaWeb && !(await this.carpetas.guardaJuntoAlOriginal().catch(() => false))) {
        this.entradaCarpeta?.nativeElement.click();
        return;
      }
      const archivos = this.escritorio.activo
        ? await this.escritorio.archivosDeCarpeta(this.aceptados)
        : await this.carpetas.leer(this.aceptados, this.multiple);
      if (!this.deshabilitado && archivos.length > 0) {
        this.incorporar(archivos);
      }
    } catch (error) {
      avisoError(error instanceof Error ? error.message : 'No se ha podido leer la carpeta.');
    } finally {
      this.leyendoCarpeta = false;
    }
  }

  alSeleccionarCarpeta(input: HTMLInputElement): void {
    const seleccion = Array.from(input.files ?? []);
    input.value = '';
    if (this.deshabilitado || !this.multiple) return;
    const { archivos, sobran } = archivosDeCarpetaWeb(seleccion, this.aceptados);
    if (archivos.length === 0) {
      avisoInfo('La carpeta no contiene archivos compatibles.');
      return;
    }
    if (sobran) {
      avisoInfo(`Quedan ${sobran} archivos fuera del límite de 500 por carpeta.`);
    }
    this.incorporar(archivos);
  }

  /** Lo que ocupa la sesión; lo actualizan las páginas al subir o al terminar. */
  readonly uso = inject(UsoService).uso;

  /** Se avisa aquí también, junto a lo que se sube, cuando se va llenando. */
  apurado(ocupacion: UsoSesion): boolean {
    return nivelDeUso(ocupacion.usado, ocupacion.tope) !== 'normal';
  }

  ngOnInit(): void {
    this.marco?.registrarCola(this);
    if (!this.multiple && (this.carpetas.androidNativo || this.carpetaWeb)) {
      void this.carpetas.guardaJuntoAlOriginal().then(junto => this.guardarJunto.set(junto)).catch(() => undefined);
    }
  }

  /** Lo que admite de verdad: lo declarado o, si no, lo del catálogo. */
  get aceptados(): string {
    return this.accept || this.marco?.herramienta?.acepta || '';
  }

  /** Archivos que llegan de otra herramienta: como si se hubieran soltado aquí. */
  recibir(entradas: EntradaArchivo[]): void {
    if (this.deshabilitado) return;
    if (entradas.every(entrada => entrada.id)) {
      const admitidas = this.multiple ? entradas : entradas.slice(0, 1);
      const nuevos = admitidas.map(entrada => ({ ...entrada, estado: 'subido' as const }));
      if (!this.multiple) this.items.length = 0;
      this.items.push(...nuevos);
      this.itemsChange.emit(this.items);
      this.agregados.emit(nuevos);
      return;
    }
    this.incorporar(entradas.flatMap(entrada => entrada.file ? [entrada.file] : []));
  }

  /**
   * Con archivos ya elegidos, la zona se encoge a una franja. Grande no aporta
   * nada, y en el móvil empujaba el botón principal fuera de la pantalla.
   */
  get compacta(): boolean {
    return this.items.length > 0;
  }

  /**
   * `accept` viene sin espacios (".pdf,.docx,…") y el navegador lo trata como
   * una sola palabra: con muchos formatos se sale de la caja en el móvil.
   */
  get formatosLegibles(): string {
    return this.aceptados.split(',').map(formato => formato.trim()).join(', ');
  }

  abrirSelector(): void {
    if (!this.deshabilitado) {
      this.entrada.nativeElement.click();
    }
  }

  alSeleccionar(evento: Event): void {
    const input = evento.target as HTMLInputElement;
    this.incorporar(Array.from(input.files ?? []));
    // Permite volver a elegir el mismo archivo tras quitarlo de la lista.
    input.value = '';
  }

  alArrastrarEncima(evento: DragEvent): void {
    evento.preventDefault();
    if (!this.deshabilitado) {
      this.arrastrando = true;
    }
  }

  alSalirArrastre(evento: DragEvent): void {
    evento.preventDefault();
    this.arrastrando = false;
  }

  alSoltar(evento: DragEvent): void {
    evento.preventDefault();
    this.arrastrando = false;
    if (!this.deshabilitado) {
      this.incorporar(Array.from(evento.dataTransfer?.files ?? []));
    }
  }

  private readonly cd = inject(ChangeDetectorRef);

  mover(indice: number, paso: number, boton: HTMLButtonElement): void {
    const destino = indice + paso;
    if (this.deshabilitado || destino < 0 || destino >= this.items.length) return;
    moveItemInArray(this.items, indice, destino);
    this.itemsChange.emit(this.items);
    this.cd.detectChanges();
    boton.focus();
  }

  quitar(indice: number): void {
    this.items.splice(indice, 1);
    this.itemsChange.emit(this.items);
  }

  reordenar(evento: CdkDragDrop<ArchivoEnCola[]>): void {
    moveItemInArray(this.items, evento.previousIndex, evento.currentIndex);
    this.itemsChange.emit(this.items);
  }

  /**
   * Añade sólo lo que encaja con `accept` y no estaba ya en la lista, y avisa
   * de lo que se queda fuera: descartarlo en silencio hacía creer que la
   * página no respondía.
   */
  private incorporar(archivos: File[]): void {
    const aceptados = this.aceptados;
    const noAdmitidos = archivos.filter(file => !encaja(file, aceptados));
    const repetidos = archivos.filter(file => encaja(file, aceptados) && this.yaEsta(file));
    const admitidos = archivos.filter(file => encaja(file, aceptados) && !this.yaEsta(file));
    const conservados = this.multiple ? admitidos : admitidos.slice(0, 1);

    const aviso = explicarRechazo({
      noAdmitidos: noAdmitidos.map(file => file.name),
      repetidos: repetidos.map(file => file.name),
      conservado: admitidos.length > 1 && !this.multiple ? conservados[0].name : undefined,
      // Sólo en la cola principal tiene sentido proponer otra herramienta.
      sugerencias: this.accept ? [] : destinosPara(noAdmitidos, this.marco?.herramienta?.slug)
        .slice(0, 3).map(h => h.nombre),
    }, aceptados);
    if (aviso) {
      avisoInfo(aviso);
    }

    if (conservados.length === 0) {
      return;
    }
    const nuevos = aCola(conservados);
    if (!this.multiple) {
      this.items.length = 0;
    }
    this.items.push(...nuevos);
    this.itemsChange.emit(this.items);
    this.agregados.emit(nuevos);
  }

  private yaEsta(file: File): boolean {
    return this.items.some(item => item.name === file.name && item.size === file.size);
  }
}
