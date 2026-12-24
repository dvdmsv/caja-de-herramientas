import type { Subscription } from 'rxjs';

import { COLOCACION_INICIAL, Colocacion, Estampa } from '../../../shared/firma/colocacion';
import type { ArchivoEnCola } from '../../../shared/file-queue/file-queue.component';

export const MAXIMO_FIRMAS = 2;

/** Una de las firmas del documento: su imagen, cómo se recorta y dónde va. */
export interface FirmaColocada extends Estampa {
  /** Su cola de subida; lleva un archivo como mucho. */
  cola: ArchivoEnCola[];
  modo: 'subir' | 'dibujar' | 'boveda';
  /** Salió de la bóveda: no se ofrece volver a guardarla. */
  deLaBoveda: boolean;
  quitarFondo: boolean;
  umbral: number;
  imagen: string;
  pagina: number;
  todas: boolean;
  preparando: boolean;
  fallo: boolean;
  /** Cada una con su petición y su espera: preparar una no cancela la otra. */
  solicitud?: Subscription;
  temporizador?: ReturnType<typeof setTimeout>;
}

/** Dónde nace una firma. La segunda, al lado de la otra, para que no se tapen. */
export function dondeNace(otra?: Colocacion): Colocacion {
  return otra ? { ...COLOCACION_INICIAL, x: otra.x > 0.5 ? 0.2 : 0.8, y: otra.y } : { ...COLOCACION_INICIAL };
}

export function nuevaFirma(pagina: number, otra?: Colocacion): FirmaColocada {
  return {
    cola: [], modo: 'subir', deLaBoveda: false, quitarFondo: true, umbral: 240,
    imagen: '', colocacion: dondeNace(otra), pagina, todas: false, preparando: false, fallo: false,
  };
}

/** La misma imagen en otro sitio: comparte el archivo ya subido y cómo se recorta, no dónde va. */
export function copiarImagen(de: FirmaColocada, a: FirmaColocada): void {
  a.cola = de.cola.map(archivo => ({ ...archivo }));
  a.deLaBoveda = de.deLaBoveda;
  a.quitarFondo = de.quitarFondo;
  a.umbral = de.umbral;
  a.colocacion.ancho = de.colocacion.ancho;
}

/** Qué le falta a la lista para poder firmar; `null` si nada. */
export function queFalta(firmas: FirmaColocada[]): string | null {
  const cual = ['primera', 'segunda'];
  for (const [indice, firma] of firmas.entries()) {
    if (!firma.cola[0]?.id) {
      return firmas.length > 1
        ? `Añade la ${cual[indice]} firma o quítala.`
        : 'Añade tu firma: dibújala o sube una foto de ella.';
    }
    if (!firma.imagen) {
      return firma.fallo ? 'Ajusta el recorte del fondo o elige otra firma.' : 'Preparando la firma…';
    }
  }
  return null;
}

/** Lo que se manda al servidor de cada una. */
export function paraEnviar(firma: FirmaColocada): Record<string, unknown> {
  return {
    firma_id: firma.cola[0]?.id,
    x: firma.colocacion.x,
    y: firma.colocacion.y,
    ancho: firma.colocacion.ancho,
    rotacion: firma.colocacion.rotacion,
    pagina: firma.pagina,
    todas: firma.todas,
    quitar_fondo: firma.quitarFondo,
    umbral: firma.umbral,
  };
}
