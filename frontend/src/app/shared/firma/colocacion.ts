/** Dónde va la firma sobre la página, en fracciones para no depender del zoom. */
export interface Colocacion {
  /** Centro de la firma, de 0 a 1 sobre el ancho y el alto de la página. */
  x: number;
  y: number;
  /** Anchura de la firma en fracción del ancho de la página. */
  ancho: number;
  /** Giro en grados, en sentido horario, como el `rotate()` de CSS. */
  rotacion: number;
}

/** Una firma (o un sello) sobre la página que se está viendo. */
export interface Estampa {
  /** Vista previa ya preparada; vacía mientras no la haya. */
  imagen?: string;
  colocacion: Colocacion;
  /** En qué página va, si no es siempre la que se ve. */
  pagina?: number;
  todas?: boolean;
}

export function seVe(estampa: Estampa, pagina: number): boolean {
  return !!estampa.imagen && (!!estampa.todas || estampa.pagina === undefined || estampa.pagina === pagina);
}

export const COLOCACION_INICIAL: Colocacion = { x: 0.5, y: 0.8, ancho: 0.25, rotacion: 0 };

export const ANCHO_MINIMO = 0.05;
export const ANCHO_MAXIMO = 1;

export function entre(valor: number, minimo: number, maximo: number): number {
  return Math.max(minimo, Math.min(maximo, valor));
}
