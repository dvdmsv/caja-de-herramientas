
import { Component, ElementRef, EventEmitter, Input, Output, ViewChild, ChangeDetectionStrategy } from '@angular/core';

import { ANCHO_MAXIMO, ANCHO_MINIMO, Colocacion, Estampa, entre, seVe } from './colocacion';

type Modo = 'mover' | 'escalar' | 'rotar';

interface Gesto {
  modo: Modo;
  colocacion: Colocacion;
  /** Caja del lienzo en píxeles de pantalla, congelada al empezar el gesto. */
  caja: DOMRect;
  centro: { x: number; y: number };
  inicio: Colocacion;
  puntero: { x: number; y: number };
  distancia: number;
  angulo: number;
}

/**
 * La página con la firma encima —o las dos—, colocable con el ratón, el dedo o el lápiz.
 *
 * Todo se guarda en fracciones de la página (centro, anchura y giro), así que
 * lo que se ve aquí es exactamente lo que compone el servidor, sin importar a
 * qué tamaño se esté viendo la vista previa.
 */
@Component({
  selector: 'app-lienzo-firma',
  imports: [],
  templateUrl: './lienzo-firma.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './lienzo-firma.component.css',
})
export class LienzoFirmaComponent {
  @ViewChild('lienzo') lienzoRef!: ElementRef<HTMLElement>;

  /** Página del documento ya renderizada. */
  @Input({ required: true }) fondo!: string;
  @Input({ required: true }) estampas!: Estampa[];
  /** La que lleva los tiradores; las demás se ven, y al tocarlas se eligen. */
  @Input() activa = 0;
  /** La página que se ve: las estampas de otra no se pintan. */
  @Input() pagina = 1;
  @Input() deshabilitado = false;
  /**
   * Si se puede girar la estampa. Un campo de firma de un PDF va siempre
   * alineado con la página, así que "Firmar con certificado" lo apaga.
   */
  @Input() giratorio = true;

  /** Se emite al soltar: la colocación cambió y el resultado anterior ya no vale. */
  @Output() colocada = new EventEmitter<void>();

  /** Se ha tocado otra. Quien escucha cambia `activa`; el arrastre ya ha empezado. */
  @Output() elegida = new EventEmitter<number>();

  protected readonly seVe = seVe;
  readonly esquinas = ['no', 'ne', 'so', 'se'];

  private gesto: Gesto | null = null;

  empezar(evento: PointerEvent, modo: Modo, indice: number): void {
    if (this.deshabilitado) {
      return;
    }
    evento.preventDefault();
    evento.stopPropagation();
    (evento.target as Element).setPointerCapture(evento.pointerId);

    const { colocacion } = this.estampas[indice];
    const caja = this.lienzoRef.nativeElement.getBoundingClientRect();
    if (indice !== this.activa) {
      this.sinMoverLaPagina(caja.top);
      this.elegida.emit(indice);
    }
    const centro = {
      x: caja.left + colocacion.x * caja.width,
      y: caja.top + colocacion.y * caja.height,
    };
    const dx = evento.clientX - centro.x;
    const dy = evento.clientY - centro.y;

    this.gesto = {
      modo,
      colocacion,
      caja,
      centro,
      inicio: { ...colocacion },
      puntero: { x: evento.clientX, y: evento.clientY },
      distancia: Math.hypot(dx, dy) || 1,
      angulo: Math.atan2(dy, dx),
    };
  }

  /**
   * Lo que hay encima del lienzo es de la firma elegida, y al cambiarla puede
   * medir otra cosa: sin esto, la página saltaba bajo el dedo a mitad del
   * arrastre. El ajuste propio del navegador se apaga ese instante, porque no
   * todos lo tienen y con los dos se corregiría el doble.
   */
  private sinMoverLaPagina(antes: number): void {
    const raiz = document.documentElement;
    raiz.style.setProperty('overflow-anchor', 'none');
    requestAnimationFrame(() => {
      window.scrollBy({ top: this.lienzoRef.nativeElement.getBoundingClientRect().top - antes, behavior: 'instant' });
      raiz.style.removeProperty('overflow-anchor');
    });
  }

  mover(evento: PointerEvent): void {
    const gesto = this.gesto;
    if (!gesto) {
      return;
    }
    evento.preventDefault();
    const { colocacion } = gesto;

    if (gesto.modo === 'mover') {
      colocacion.x = entre(
        gesto.inicio.x + (evento.clientX - gesto.puntero.x) / gesto.caja.width, 0, 1);
      colocacion.y = entre(
        gesto.inicio.y + (evento.clientY - gesto.puntero.y) / gesto.caja.height, 0, 1);
      return;
    }

    if (gesto.modo === 'escalar') {
      // Se escala por la distancia al centro: así funciona igual con la firma girada.
      const distancia = Math.hypot(evento.clientX - gesto.centro.x, evento.clientY - gesto.centro.y);
      colocacion.ancho = entre(
        gesto.inicio.ancho * (distancia / gesto.distancia), ANCHO_MINIMO, ANCHO_MAXIMO);
      return;
    }

    const angulo = Math.atan2(evento.clientY - gesto.centro.y, evento.clientX - gesto.centro.x);
    const grados = gesto.inicio.rotacion + ((angulo - gesto.angulo) * 180) / Math.PI;
    // Normalizado a [-180, 180], que es el rango que admite el servidor.
    colocacion.rotacion = Math.round((((grados + 180) % 360) + 360) % 360 - 180);
  }

  soltar(): void {
    if (this.gesto) {
      this.gesto = null;
      this.colocada.emit();
    }
  }

  transformacion({ rotacion }: Colocacion): string {
    return `translate(-50%, -50%) rotate(${rotacion}deg)`;
  }
}
