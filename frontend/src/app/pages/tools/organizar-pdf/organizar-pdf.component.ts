import { LiveAnnouncer } from '@angular/cdk/a11y';
import { CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';

import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, OnDestroy, inject, viewChild, viewChildren } from '@angular/core';

import { ANCHO_MINIATURA, DocumentoPdf, PdfService } from '../../../core/pdf.service';
import { ArchivoEnCola, FileQueueComponent } from '../../../shared/file-queue/file-queue.component';
import { PaginaHerramienta } from '../../../shared/pagina-herramienta';
import { ResultListComponent } from '../../../shared/result-list/result-list.component';
import { ToolControlsComponent } from '../../../shared/tool-controls/tool-controls.component';
import { ToolPageComponent } from '../../../shared/tool-page/tool-page.component';
import { avisoError } from '../../../shared/notify';

/** Una página del documento tal y como quedará al guardar. */
interface PaginaOrganizada {
  numero: number;
  rotacion: number;
  miniatura: string;
}

/**
 * A partir de aquí no se pintan miniaturas.
 *
 * No es un tope de la herramienta: organizar un documento de mil páginas es
 * gratis —el backend sólo hace un `select`— y lo que cuesta es rasterizar en el
 * navegador, una a una. Antes esto era un rechazo que **impedía abrir** el
 * documento, y dejaba sin herramienta justo a quien más falta le hace. Ahora se
 * organiza igual, por número de página, y lo único que se pierde es la imagen.
 *
 * Es el mismo trato que ya hace "Dividir PDF" con `MAXIMO_MINIATURAS`.
 */
const MAXIMO_MINIATURAS = 200;

@Component({
  selector: 'app-organizar-pdf',
  imports: [DragDropModule, FileQueueComponent, ResultListComponent, ToolControlsComponent, ToolPageComponent],
  templateUrl: './organizar-pdf.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './organizar-pdf.component.css',
})
export class OrganizarPdfComponent extends PaginaHerramienta implements OnDestroy {
  protected readonly slug = 'organizar-pdf';
  protected override get mensajeExito(): string {
    return 'Documento organizado';
  }

  paginas: PaginaOrganizada[] = [];
  originales = 0;
  cargando = false;
  /** Si se están rellenando las miniaturas por detrás, con la lista ya usable. */
  pintando = false;
  /** Si el documento es tan largo que no se pintan. */
  demasiadasParaVerlas = false;

  private documento: DocumentoPdf | null = null;
  /**
   * Qué documento está abierto. Pintar miniaturas es un bucle con `await`, y sin
   * esto seguiría rellenando la lista de un documento que ya se ha cerrado.
   */
  private generacion = 0;
  private readonly pdf = inject(PdfService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly locutor = inject(LiveAnnouncer);
  private readonly filas = viewChildren<ElementRef<HTMLLIElement>>('filaPagina');
  private readonly botonesQuitar = viewChildren<ElementRef<HTMLButtonElement>>('quitarPagina');
  private readonly botonDeshacer = viewChild<ElementRef<HTMLButtonElement>>('deshacerCambios');

  ngOnDestroy(): void {
    this.cerrar();
  }

  get eliminadas(): number {
    return this.originales - this.paginas.length;
  }

  get hayCambios(): boolean {
    return this.eliminadas > 0
      || this.paginas.some((pagina, indice) => pagina.numero !== indice + 1 || pagina.rotacion !== 0);
  }

  alAgregarDocumento(nuevos: ArchivoEnCola[]): void {
    this.alAgregar(nuevos);
    if (nuevos[0]?.file) {
      this.abrir(nuevos[0].file);
    }
  }

  alQuitarDocumento(): void {
    this.alCambiarLista();
    if (this.archivos.length === 0) {
      this.cerrar();
    }
  }

  private async abrir(archivo: File): Promise<void> {
    this.cerrar();
    this.cargando = true;
    const mia = this.generacion;
    try {
      const documento = await this.pdf.abrir(archivo);
      if (mia !== this.generacion) {
        documento.cerrar();
        return;
      }
      this.documento = documento;
      this.originales = documento.paginas;
      this.paginas = Array.from({ length: this.originales }, (_, i) => ({
        numero: i + 1,
        rotacion: 0,
        miniatura: '',
      }));
      this.demasiadasParaVerlas = this.originales > MAXIMO_MINIATURAS;
    } catch (err) {
      if (mia !== this.generacion) return;
      console.error('pdf.js no ha podido abrir el documento:', err);
      avisoError('No se ha podido leer el PDF. Puede estar dañado o protegido con contraseña.');
      this.cerrar();
      return;
    } finally {
      // La lista ya se puede usar: se puede reordenar, girar y borrar por
      // número. Las imágenes son una comodidad y llegan detrás.
      if (mia === this.generacion) this.cargando = false;
    }
    if (!this.demasiadasParaVerlas) {
      await this.pintarMiniaturas(mia);
    }
  }

  /** Rellena las miniaturas con la lista ya en pantalla. */
  private async pintarMiniaturas(mia: number): Promise<void> {
    const documento = this.documento;
    if (!documento) return;
    this.pintando = true;
    try {
      for (let numero = 1; numero <= documento.paginas; numero++) {
        const miniatura = await documento.imagen(numero, ANCHO_MINIATURA);
        if (mia !== this.generacion) return;
        const pagina = this.paginas.find(p => p.numero === numero);
        if (pagina) pagina.miniatura = miniatura;
      }
    } catch (err) {
      // Quedarse sin miniaturas no impide organizar: se sigue por número.
      if (mia === this.generacion) console.warn('No se han podido pintar todas las miniaturas:', err);
    } finally {
      if (mia === this.generacion) {
        this.pintando = false;
      }
    }
  }

  // --- edición ----------------------------------------------------------

  reordenar(evento: CdkDragDrop<PaginaOrganizada[]>): void {
    this.moverPagina(evento.previousIndex, evento.currentIndex);
  }

  cambiarPosicion(indice: number, paso: -1 | 1, boton: HTMLButtonElement): void {
    const destino = indice + paso;
    const pagina = this.paginas[indice];
    if (!pagina || !this.moverPagina(indice, destino)) return;
    this.cd.detectChanges();
    boton.focus();
    void this.locutor.announce(`Página ${pagina.numero}, posición ${destino + 1} de ${this.paginas.length}.`);
  }

  private moverPagina(origen: number, destino: number): boolean {
    if (this.ocupado || origen === destino || destino < 0 || destino >= this.paginas.length) return false;
    moveItemInArray(this.paginas, origen, destino);
    this.alCambiarLista();
    return true;
  }

  girar(pagina: PaginaOrganizada): void {
    if (this.ocupado) return;
    pagina.rotacion = (pagina.rotacion + 90) % 360;
    this.alCambiarLista();
    void this.locutor.announce(`Página ${pagina.numero}, giro de ${pagina.rotacion} grados.`);
  }

  quitar(indice: number): void {
    if (this.ocupado || !this.paginas[indice]) return;
    const pagina = this.paginas[indice];
    this.paginas.splice(indice, 1);
    this.alCambiarLista();
    this.cd.detectChanges();
    const siguiente = this.botonesQuitar()[Math.min(indice, this.paginas.length - 1)] ?? this.botonDeshacer();
    siguiente?.nativeElement.focus();
    void this.locutor.announce(this.paginas.length
      ? `Página ${pagina.numero} quitada. Quedan ${this.paginas.length} páginas.`
      : `Página ${pagina.numero} quitada. No quedan páginas.`);
  }

  restablecer(): void {
    this.paginas = Array.from({ length: this.originales }, (_, i) => ({
      numero: i + 1,
      rotacion: 0,
      miniatura: this.paginas.find(p => p.numero === i + 1)?.miniatura ?? '',
    }));
    this.alCambiarLista();
    this.cd.detectChanges();
    this.filas()[0]?.nativeElement.focus();
    void this.locutor.announce('Se ha restablecido el orden original.');
  }

  // --- ejecución --------------------------------------------------------

  override get listo(): boolean {
    return super.listo && this.paginas.length > 0 && this.hayCambios;
  }

  override get motivoBloqueo(): string | null {
    if (super.motivoBloqueo || this.archivos.length === 0) {
      return super.motivoBloqueo;
    }
    if (this.paginas.length === 0) {
      return this.originales ? 'No queda ninguna página en el documento.' : 'Cargando las páginas…';
    }
    return this.hayCambios ? null : 'Mueve, gira o quita alguna página para poder guardar.';
  }

  protected override opciones(): Record<string, unknown> {
    return {
      paginas: this.paginas.map(({ numero, rotacion }) => ({ numero, rotacion })),
    };
  }

  protected override alReiniciar(): void {
    super.alReiniciar();
    this.cerrar();
  }

  private cerrar(): void {
    // Invalida el bucle de miniaturas que pueda estar en marcha.
    this.generacion++;
    this.cargando = false;
    this.pintando = false;
    this.documento?.cerrar();
    this.documento = null;
    this.paginas = [];
    this.originales = 0;
    this.pintando = false;
    this.demasiadasParaVerlas = false;
  }
}
