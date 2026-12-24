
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
import { LienzoFirmaComponent } from '../../../shared/firma/lienzo-firma.component';
import { PizarraComponent } from '../../../shared/firma/pizarra.component';
import { BovedaService } from '../../../core/boveda.service';
import { ElegirFirmaComponent } from '../../../shared/boveda/elegir-firma.component';
import { GuardarFirmaComponent } from '../../../shared/boveda/guardar-firma.component';
import {
  FirmaColocada, MAXIMO_FIRMAS, copiarImagen, dondeNace, nuevaFirma, paraEnviar, queFalta,
} from './firma-colocada';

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

  /** Una o dos, cada una con su cola: la heredada `archivos` lleva el documento. */
  firmas: FirmaColocada[] = [nuevaFirma(1)];
  /** Cuál se está editando: a ella van la imagen, la página y el tamaño. */
  activa = 0;
  protected readonly maximoFirmas = MAXIMO_FIRMAS;
  protected readonly boveda = inject(BovedaService);

  paginas = 0;
  /** La página que se ve, que es la de la firma elegida salvo que vaya en todas. */
  paginaActual = 1;
  /** Se calcula al abrir el documento: un getter daría un array nuevo cada vez. */
  numerosDePagina: number[] = [];

  /** Página del documento, como URL para el `<img>`. */
  fondo = '';
  preparandoFondo = false;

  private documento: DocumentoPdf | null = null;
  private generacionFondo = 0;
  private idImagen?: string;
  private solicitudFondo?: Subscription;
  private falloFondo = false;
  private destruido = false;
  private readonly pdf = inject(PdfService);

  ngOnDestroy(): void {
    this.destruido = true;
    this.cancelarDocumento();
    this.firmas.forEach(firma => this.cancelarFirma(firma));
  }

  get firma(): FirmaColocada {
    return this.firmas[this.activa];
  }

  // --- documento --------------------------------------------------------

  alAgregarDocumento(nuevos: ArchivoEnCola[]): void {
    const archivo = nuevos[0]?.file;
    if (archivo) {
      this.cancelarDocumento();
      this.firmas.forEach((firma, indice) => {
        firma.colocacion = dondeNace(indice ? this.firmas[0].colocacion : undefined);
        firma.todas = false;
      });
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
    this.firmas.forEach(firma => (firma.pagina = this.paginaActual));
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
    this.firma.pagina = this.paginaActual;
    this.alCambiarLista();
    await this.renderizar();
  }

  /** Al dejar de ir en todas se queda en la página que se está viendo. */
  alCambiarTodas(): void {
    this.firma.pagina = this.paginaActual;
    this.alCambiarLista();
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

  // --- las firmas -------------------------------------------------------

  /** Pasa a editar otra firma y enseña su página. */
  elegir(indice: number): void {
    this.activa = indice;
    if (!this.firma.todas && this.firma.pagina !== this.paginaActual) {
      this.paginaActual = this.firma.pagina;
      void this.renderizar();
    }
  }

  anadirFirma(): void {
    if (this.firmas.length >= MAXIMO_FIRMAS) return;
    this.firmas.push(nuevaFirma(this.paginaActual, this.firmas[0].colocacion));
    this.elegir(this.firmas.length - 1);
    this.alCambiarLista();
    this.enfocar('firma-elegida');
  }

  quitarFirma(): void {
    if (this.firmas.length < 2) return;
    this.cancelarFirma(this.firma);
    this.firmas.splice(this.activa, 1);
    this.elegir(0);
    this.alCambiarLista();
    this.enfocar('tu-firma');
  }

  /** El botón pulsado desaparece: sin esto, el foco del teclado volvería al principio de la página. */
  private enfocar(id: string): void {
    setTimeout(() => document.getElementById(id)?.focus());
  }

  usarLaMisma(): void {
    copiarImagen(this.firmas[this.activa ? 0 : 1], this.firma);
    this.alCambiarLista();
    this.prepararFirma(this.firma);
  }

  alAgregarFirma(nuevos: ArchivoEnCola[], deLaBoveda = false): void {
    const firma = this.firma;
    firma.deLaBoveda = deLaBoveda;
    this.cancelarFirma(firma);
    this.alCambiarLista();
    this.subir(nuevos, () => {
      if (nuevos.includes(firma.cola[0])) this.prepararFirma(firma);
    });
  }

  alQuitarFirma(): void {
    this.alCambiarLista();
    if (this.firma.cola.length === 0) {
      this.cancelarFirma(this.firma);
    }
  }

  /** La firma dibujada entra por el mismo camino que una subida. */
  alDibujar(archivo: File): void {
    // Un trazo dibujado ya es transparente: no hay fondo que recortar.
    this.firma.quitarFondo = false;
    this.alAgregarFirma(this.ponerEnCola(archivo));
  }

  /**
   * Una de la bóveda entra como una dibujada. Se guardó tal como entró, así
   * que el fondo se quita igual que entonces: una foto (JPEG) lo trae, y un
   * PNG dibujado ya es transparente.
   */
  alElegirDeLaBoveda(archivo: File): void {
    this.firma.quitarFondo = archivo.type !== 'image/png';
    this.alAgregarFirma(this.ponerEnCola(archivo), true);
  }

  private ponerEnCola(archivo: File): ArchivoEnCola[] {
    const nuevos = aCola([archivo]);
    this.firma.cola.splice(0, this.firma.cola.length, ...nuevos);
    return nuevos;
  }

  alCambiarFondo(): void {
    const firma = this.firma;
    this.alCambiarLista();
    this.cancelarFirma(firma);
    if (!firma.cola[0]?.id) return;
    firma.preparando = true;
    firma.temporizador = setTimeout(() => this.prepararFirma(firma), ESPERA_UMBRAL);
  }

  private prepararFirma(firma: FirmaColocada): void {
    const id = firma.cola[0]?.id;
    // Se ha podido quitar mientras se subía.
    if (this.destruido || !id || !this.firmas.includes(firma)) {
      return;
    }
    firma.preparando = true;
    firma.solicitud = this.api.prepararFirma(id, firma.quitarFondo, firma.umbral).subscribe({
      next: url => {
        firma.preparando = false;
        this.olvidarFirma(firma);
        firma.imagen = url;
      },
      error: err => {
        firma.preparando = false;
        firma.fallo = true;
        avisoError(mensajeDeError(err, 'No se ha podido preparar la firma.'));
      },
    });
  }

  // --- ejecución --------------------------------------------------------

  override get listo(): boolean {
    return super.listo && !this.preparandoFondo && !!this.fondo && !queFalta(this.firmas);
  }

  override get motivoBloqueo(): string | null {
    if (super.motivoBloqueo || this.archivos.length === 0) {
      return super.motivoBloqueo;
    }
    if (this.preparandoFondo || !this.fondo) {
      return this.falloFondo ? 'Elige un documento que pueda previsualizarse.' : 'Preparando la vista del documento…';
    }
    return queFalta(this.firmas);
  }

  protected override opciones(): Record<string, unknown> {
    return { firmas: this.firmas.map(paraEnviar) };
  }

  protected override alReiniciar(): void {
    super.alReiniciar();
    this.firmas.forEach(firma => this.cancelarFirma(firma));
    this.firmas = [nuevaFirma(1)];
    this.activa = 0;
    this.contarPaginas(0);
    this.cancelarDocumento();
  }

  centrar(): void {
    this.firma.colocacion = dondeNace(this.activa ? this.firmas[0].colocacion : undefined);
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

  private cancelarFirma(firma: FirmaColocada): void {
    clearTimeout(firma.temporizador);
    firma.solicitud?.unsubscribe();
    firma.solicitud = undefined;
    firma.preparando = false;
    firma.fallo = false;
    this.olvidarFirma(firma);
  }

  private olvidarFondo(): void {
    if (this.fondo.startsWith('blob:')) {
      URL.revokeObjectURL(this.fondo);
    }
    this.fondo = '';
  }

  private olvidarFirma(firma: FirmaColocada): void {
    if (firma.imagen) {
      URL.revokeObjectURL(firma.imagen);
      firma.imagen = '';
    }
  }
}
