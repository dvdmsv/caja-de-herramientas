
import { Component, OnDestroy, inject, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Subscription } from 'rxjs';

import { DocumentoPdf, PdfService } from '../../../core/pdf.service';
import { IMAGENES_PARA_FIRMA } from '../../../core/tools';
import { ArchivoEnCola, FileQueueComponent, aCola } from '../../../shared/file-queue/file-queue.component';
import { PaginaHerramienta } from '../../../shared/pagina-herramienta';
import { ResultListComponent } from '../../../shared/result-list/result-list.component';
import { ToolControlsComponent } from '../../../shared/tool-controls/tool-controls.component';
import { ToolPageComponent } from '../../../shared/tool-page/tool-page.component';
import { avisoError, mensajeDeError } from '../../../shared/notify';
import { COLOCACION_INICIAL, Colocacion } from '../../../shared/firma/colocacion';
import { LienzoFirmaComponent } from '../../../shared/firma/lienzo-firma.component';
import { PizarraComponent } from '../../../shared/firma/pizarra.component';
import { BovedaService } from '../../../core/boveda.service';
import { ElegirFirmaComponent } from '../../../shared/boveda/elegir-firma.component';
import { GuardarFirmaComponent } from '../../../shared/boveda/guardar-firma.component';

/** Espera antes de repreparar la firma mientras se mueve el umbral. */
const ESPERA_UMBRAL = 350;

@Component({
  selector: 'app-firmar',
  imports: [
    FormsModule,
    FileQueueComponent,
    ResultListComponent,
    ToolControlsComponent,
    ToolPageComponent,
    LienzoFirmaComponent,
    PizarraComponent,
    ElegirFirmaComponent,
    GuardarFirmaComponent,
],
  templateUrl: './firmar.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './firmar.component.css',
})
export class FirmarComponent extends PaginaHerramienta implements OnDestroy {
  protected readonly slug = 'firmar';
  protected readonly aceptaFirma = IMAGENES_PARA_FIRMA;
  protected override get mensajeExito(): string {
    return 'Documento firmado';
  }

  /** Cola propia: la heredada `archivos` lleva el documento. */
  firmas: ArchivoEnCola[] = [];
  modoFirma: 'subir' | 'dibujar' | 'boveda' = 'subir';
  /** La firma de la cola salió de la bóveda: no se ofrece volver a guardarla. */
  firmaDeLaBoveda = false;
  protected readonly boveda = inject(BovedaService);

  colocacion: Colocacion = { ...COLOCACION_INICIAL };
  paginas = 0;
  paginaActual = 1;
  /** Se calcula al abrir el documento: un getter daría un array nuevo cada vez. */
  numerosDePagina: number[] = [];
  todas = false;
  quitarFondo = true;
  umbral = 240;

  /** Página del documento y firma ya procesada, como URL para los `<img>`. */
  fondo = '';
  firmaPreparada = '';
  preparando = false;
  preparandoFondo = false;

  private documento: DocumentoPdf | null = null;
  private generacionFondo = 0;
  private idImagen?: string;
  private solicitudFondo?: Subscription;
  private solicitudFirma?: Subscription;
  private temporizador?: ReturnType<typeof setTimeout>;
  private falloFondo = false;
  private falloFirma = false;
  private destruido = false;
  private readonly pdf = inject(PdfService);

  ngOnDestroy(): void {
    this.destruido = true;
    this.cancelarDocumento();
    this.cancelarFirma();
  }

  // --- documento --------------------------------------------------------

  alAgregarDocumento(nuevos: ArchivoEnCola[]): void {
    const archivo = nuevos[0]?.file;
    if (archivo) {
      this.cancelarDocumento();
      this.colocacion = { ...COLOCACION_INICIAL };
      this.todas = false;
      this.contarPaginas(0);
      if (archivo.name.toLowerCase().endsWith('.pdf')) void this.abrirDocumento(archivo);
    }
    this.alAgregar(nuevos);
  }

  alQuitarDocumento(): void {
    this.alCambiarLista();
    if (this.archivos.length === 0) {
      this.cancelarDocumento();
      this.contarPaginas(0);
    }
  }

  /** El documento se previsualiza desde el archivo local, sin esperar al servidor. */
  private async abrirDocumento(archivo: File): Promise<void> {
    const generacion = ++this.generacionFondo;
    this.preparandoFondo = true;
    try {
      const documento = await this.pdf.abrir(archivo);
      if (generacion !== this.generacionFondo) {
        documento.cerrar();
        return;
      }
      this.documento = documento;
      // Se empieza por la última página, que es donde se firma casi siempre.
      this.contarPaginas(this.documento.paginas);
      await this.renderizar();
    } catch (err) {
      if (generacion === this.generacionFondo) this.errorDeFondo(this.porQueNoAbre(err));
    }
  }

  protected override alTerminarSubida(): void {
    const archivo = this.archivos[0];
    if (this.destruido || !archivo?.id || archivo.id === this.idImagen || /\.pdf$/i.test(archivo.name)) return;
    this.idImagen = archivo.id;
    this.preparandoFondo = true;
    this.falloFondo = false;
    this.solicitudFondo = this.api.previsualizar(this.slug, { file_ids: [archivo.id] }).subscribe({
      next: url => {
        this.fondo = url;
        this.preparandoFondo = false;
        this.contarPaginas(1);
      },
      error: err => this.errorDeFondo(mensajeDeError(err, 'No se ha podido preparar la vista previa de la imagen.')),
    });
  }

  private contarPaginas(total: number): void {
    this.paginas = total;
    this.paginaActual = Math.max(1, total);
    this.numerosDePagina = Array.from({ length: total }, (_, i) => i + 1);
  }

  private porQueNoAbre(err: unknown): string {
    const fallo = err as { name?: string; message?: string };
    if (fallo?.name === 'PasswordException') {
      return 'El PDF está protegido con contraseña.';
    }
    if (fallo?.name === 'InvalidPDFException') {
      return 'El archivo no es un PDF válido o está dañado.';
    }
    const detalle = fallo?.message ? ` (${fallo.message})` : '';
    return `No se ha podido preparar la vista previa del PDF${detalle}. Mira la consola del navegador para el detalle.`;
  }

  async cambiarPagina(numero: number): Promise<void> {
    this.paginaActual = Number(numero);
    this.alCambiarLista();
    await this.renderizar();
  }

  private async renderizar(): Promise<void> {
    if (!this.documento) return;
    const generacion = ++this.generacionFondo;
    this.preparandoFondo = true;
    this.falloFondo = false;
    try {
      const fondo = await this.documento.imagen(this.paginaActual);
      if (generacion === this.generacionFondo) {
        this.fondo = fondo;
        this.preparandoFondo = false;
      }
    } catch (err) {
      if (generacion === this.generacionFondo) this.errorDeFondo(this.porQueNoAbre(err));
    }
  }

  private errorDeFondo(mensaje: string): void {
    this.preparandoFondo = false;
    this.falloFondo = true;
    this.olvidarFondo();
    avisoError(mensaje);
  }

  // --- firma ------------------------------------------------------------

  alAgregarFirma(nuevos: ArchivoEnCola[], deLaBoveda = false): void {
    this.firmaDeLaBoveda = deLaBoveda;
    this.cancelarFirma();
    this.olvidarResultadoDeFirma();
    this.subir(nuevos, () => {
      if (nuevos.includes(this.firmas[0])) this.prepararFirma();
    });
  }

  alQuitarFirma(): void {
    this.olvidarResultadoDeFirma();
    if (this.firmas.length === 0) {
      this.cancelarFirma();
    }
  }

  /** La firma dibujada entra por el mismo camino que una subida. */
  alDibujar(archivo: File): void {
    this.firmas.length = 0;
    const nuevos = aCola([archivo]);
    this.firmas.push(...nuevos);
    // Un trazo dibujado ya es transparente: no hay fondo que recortar.
    this.quitarFondo = false;
    this.alAgregarFirma(nuevos);
  }

  /**
   * Una de la bóveda entra como una dibujada. Se guardó tal como entró, así
   * que el fondo se quita igual que entonces: una foto (JPEG) lo trae, y un
   * PNG dibujado ya es transparente.
   */
  alElegirDeLaBoveda(archivo: File): void {
    this.firmas.length = 0;
    const nuevos = aCola([archivo]);
    this.firmas.push(...nuevos);
    this.quitarFondo = archivo.type !== 'image/png';
    this.alAgregarFirma(nuevos, true);
  }

  alCambiarFondo(): void {
    this.alCambiarLista();
    this.cancelarFirma();
    if (!this.firmas[0]?.id) return;
    this.preparando = true;
    this.temporizador = setTimeout(() => this.prepararFirma(), ESPERA_UMBRAL);
  }

  private prepararFirma(): void {
    const id = this.firmas[0]?.id;
    if (this.destruido || !id) {
      return;
    }
    this.preparando = true;
    this.solicitudFirma = this.api.prepararFirma(id, this.quitarFondo, this.umbral).subscribe({
      next: url => {
        this.preparando = false;
        this.olvidarFirma();
        this.firmaPreparada = url;
      },
      error: err => {
        this.preparando = false;
        this.falloFirma = true;
        avisoError(mensajeDeError(err, 'No se ha podido preparar la firma.'));
      },
    });
  }

  // --- ejecución --------------------------------------------------------

  override get listo(): boolean {
    return super.listo && !this.preparandoFondo && !!this.fondo && !!this.firmas[0]?.id && !!this.firmaPreparada;
  }

  override get motivoBloqueo(): string | null {
    if (super.motivoBloqueo || this.archivos.length === 0) {
      return super.motivoBloqueo;
    }
    if (this.preparandoFondo || !this.fondo) {
      return this.falloFondo ? 'Elige un documento que pueda previsualizarse.' : 'Preparando la vista del documento…';
    }
    if (!this.firmas[0]?.id) {
      return 'Añade tu firma: dibújala o sube una foto de ella.';
    }
    return this.firmaPreparada ? null : this.falloFirma
      ? 'Ajusta el recorte del fondo o elige otra firma.' : 'Preparando la firma…';
  }

  protected override opciones(): Record<string, unknown> {
    return {
      firma_id: this.firmas[0]?.id,
      x: this.colocacion.x,
      y: this.colocacion.y,
      ancho: this.colocacion.ancho,
      rotacion: this.colocacion.rotacion,
      pagina: this.paginaActual,
      todas: this.todas,
      quitar_fondo: this.quitarFondo,
      umbral: this.umbral,
    };
  }

  protected override alReiniciar(): void {
    super.alReiniciar();
    this.firmas = [];
    this.contarPaginas(0);
    this.cancelarDocumento();
    this.cancelarFirma();
  }

  centrar(): void {
    this.colocacion = { ...COLOCACION_INICIAL };
    this.alCambiarLista();
  }

  private olvidarResultadoDeFirma(): void {
    this.alCambiarLista();
  }

  private cancelarDocumento(): void {
    this.generacionFondo++;
    this.solicitudFondo?.unsubscribe();
    this.solicitudFondo = undefined;
    this.idImagen = undefined;
    this.preparandoFondo = false;
    this.falloFondo = false;
    this.documento?.cerrar();
    this.documento = null;
    this.olvidarFondo();
  }

  private cancelarFirma(): void {
    clearTimeout(this.temporizador);
    this.solicitudFirma?.unsubscribe();
    this.solicitudFirma = undefined;
    this.preparando = false;
    this.falloFirma = false;
    this.olvidarFirma();
  }

  private olvidarFondo(): void {
    if (this.fondo.startsWith('blob:')) {
      URL.revokeObjectURL(this.fondo);
    }
    this.fondo = '';
  }

  private olvidarFirma(): void {
    if (this.firmaPreparada) {
      URL.revokeObjectURL(this.firmaPreparada);
      this.firmaPreparada = '';
    }
  }
}
