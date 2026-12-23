import { Component, ChangeDetectionStrategy, OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Subscription } from 'rxjs';

import { ArchivoEnCola, FileQueueComponent } from '../../../shared/file-queue/file-queue.component';
import { PaginaHerramienta } from '../../../shared/pagina-herramienta';
import { RecuadroComponent } from '../../../shared/recuadro/recuadro.component';
import { Recorte, RECORTE_COMPLETO, centradoCon, enFracciones,
         enPixeles } from '../../../shared/recuadro/recorte';
import { ResultListComponent } from '../../../shared/result-list/result-list.component';
import { ToolControlsComponent } from '../../../shared/tool-controls/tool-controls.component';
import { ToolPageComponent } from '../../../shared/tool-page/tool-page.component';
import { mensajeDeError } from '../../../shared/notify';

interface Proporcion {
  id: string;
  nombre: string;
  /** Ancho entre alto en píxeles, o `null` para recorte libre. */
  valor: number | null;
}

const PROPORCIONES: Proporcion[] = [
  { id: 'libre', nombre: 'Libre', valor: null },
  { id: 'cuadrada', nombre: '1:1', valor: 1 },
  { id: '43', nombre: '4:3', valor: 4 / 3 },
  { id: '169', nombre: '16:9', valor: 16 / 9 },
  { id: 'a4', nombre: 'A4', valor: 210 / 297 },
];

@Component({
  selector: 'app-editar-imagen',
  imports: [
    FormsModule,
    FileQueueComponent,
    RecuadroComponent,
    ResultListComponent,
    ToolControlsComponent,
    ToolPageComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './editar-imagen.component.html',
  styleUrl: './editar-imagen.component.css',
})
export class EditarImagenComponent extends PaginaHerramienta implements OnDestroy {
  protected readonly slug = 'editar-imagen';
  protected override get mensajeExito(): string {
    return 'Imagen editada';
  }

  readonly proporciones = PROPORCIONES;

  /** Vista reducida con la misma orientación que el motor usa al recortar. */
  vista = '';
  cargandoVista = false;
  errorVista = '';
  /** Medidas de la foto ya con la orientación de la cámara aplicada. */
  anchoReal = 0;
  altoReal = 0;

  recorte: Recorte = { ...RECORTE_COMPLETO };
  proporcion = 'libre';
  giro = 0;
  espejo = false;
  ladoMaximo = 0;
  calidad = 90;

  ngOnDestroy(): void {
    this.olvidarVista();
  }

  /** La proporción elegida, pasada a fracciones de la imagen. */
  get objetivo(): number | null {
    const elegida = PROPORCIONES.find(p => p.id === this.proporcion)?.valor ?? null;
    if (elegida === null || !this.anchoReal || !this.altoReal) {
      return null;
    }
    return enFracciones(elegida, this.anchoReal / this.altoReal);
  }

  /** Si la foto se está viendo de canto, con el ancho y el alto cambiados. */
  get girada(): boolean {
    return this.giro === 90 || this.giro === 270;
  }

  /**
   * El hueco que ocupa la foto ya girada.
   *
   * Girar con CSS no cambia el hueco que el elemento reserva en la página, así
   * que hay que reservarlo aquí: con 90° una foto apaisada pasa a ser vertical y
   * sin esto se saldría por encima de lo que venga debajo.
   */
  get estiloDelMarco(): Record<string, string> {
    if (!this.anchoReal || !this.altoReal) {
      return {};
    }
    const proporcion = this.anchoReal / this.altoReal;
    return { 'aspect-ratio': String(this.girada ? 1 / proporcion : proporcion) };
  }

  /**
   * La foto dentro del marco, girada y volteada.
   *
   * Cuando está de canto, el contenido conserva su proporción original y se
   * dimensiona **cruzado** respecto al marco: su ancho es el alto del marco y su
   * alto, el ancho. Así, una vez girado, encaja justo.
   */
  get estiloDelContenido(): Record<string, string> {
    const proporcion = this.anchoReal && this.altoReal ? this.anchoReal / this.altoReal : 1;
    const medidas = this.girada
      ? { width: `${proporcion * 100}%`, height: `${100 / proporcion}%` }
      : { width: '100%', height: '100%' };
    return {
      ...medidas,
      transform: `translate(-50%, -50%) rotate(${this.giro}deg)`
        + ` scaleX(${this.espejo ? -1 : 1})`,
    };
  }

  get medidasDelRecorte(): string {
    if (!this.anchoReal) {
      return '';
    }
    const [ancho, alto] = enPixeles(this.recorte, this.anchoReal, this.altoReal);
    const girado = this.giro === 90 || this.giro === 270;
    return `${girado ? alto : ancho} × ${girado ? ancho : alto} píxeles`;
  }

  get hayFoto(): boolean {
    return this.vista !== '';
  }

  override get listo(): boolean {
    return super.listo && !this.cargandoVista;
  }

  override get motivoBloqueo(): string | null {
    return this.cargandoVista ? 'Preparando la vista previa.' : super.motivoBloqueo;
  }

  override alAgregar(nuevos: ArchivoEnCola[]): void {
    super.alAgregar(nuevos);
    this.cargarVista();
  }

  alCambiarLaLista(): void {
    this.alCambiarLista();
    this.cargarVista();
  }

  protected override alTerminarSubida(): void {
    this.cargarVista();
  }

  protected override alReiniciar(): void {
    super.alReiniciar();
    this.olvidarVista();
    this.recorte = { ...RECORTE_COMPLETO };
    this.giro = 0;
    this.espejo = false;
    this.proporcion = 'libre';
  }

  elegirProporcion(id: string): void {
    this.proporcion = id;
    const objetivo = this.objetivo;
    if (objetivo !== null) {
      this.recorte = centradoCon(objetivo);
    }
    this.alCambiarLista();
  }

  alRecortar(recorte: Recorte): void {
    this.recorte = recorte;
    this.alCambiarLista();
  }

  girar(grados: number): void {
    this.giro = (this.giro + grados + 360) % 360;
    this.alCambiarLista();
  }

  alternarEspejo(): void {
    this.espejo = !this.espejo;
    this.alCambiarLista();
  }

  quitarRecorte(): void {
    this.recorte = { ...RECORTE_COMPLETO };
    this.proporcion = 'libre';
    this.alCambiarLista();
  }

  protected override opciones(): Record<string, unknown> {
    return {
      recorte: this.recorte,
      giro: this.giro,
      espejo: this.espejo,
      lado_maximo: this.ladoMaximo,
      calidad: this.calidad,
    };
  }

  private idVista?: string;
  private peticionVista?: Subscription;

  private cargarVista(): void {
    const id = this.archivos[0]?.id;
    if (id === this.idVista) return;
    this.olvidarVista();
    this.recorte = { ...RECORTE_COMPLETO };
    if (!id) return;
    this.idVista = id;
    this.cargandoVista = true;
    this.peticionVista = this.api.vistaParaRecortar(id).subscribe({
      next: ({ ancho, alto, imagen }) => {
        this.anchoReal = ancho;
        this.altoReal = alto;
        this.vista = 'data:image/png;base64,' + imagen;
        this.cargandoVista = false;
      },
      error: error => {
        this.cargandoVista = false;
        this.errorVista = mensajeDeError(error, 'No se ha podido preparar la vista previa.');
      },
    });
  }

  private olvidarVista(): void {
    this.peticionVista?.unsubscribe();
    this.peticionVista = undefined;
    this.idVista = undefined;
    this.vista = '';
    this.cargandoVista = false;
    this.errorVista = '';
    this.anchoReal = 0;
    this.altoReal = 0;
  }
}
