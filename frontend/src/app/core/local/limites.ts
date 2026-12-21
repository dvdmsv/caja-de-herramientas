import { CUOTA_LOCAL, MAXIMO_ARCHIVO } from './catalogo';
import { ErrorMotor } from './tipos';

export const MIB = 1024 * 1024;

export interface LimitesLocales {
  archivo: number;
  espacio: number;
}

export const LIMITES_LOCALES_DE_SERIE: Readonly<LimitesLocales> = {
  archivo: MAXIMO_ARCHIVO,
  espacio: CUOTA_LOCAL,
};

function enteroEnRango(valor: unknown, maximo: number): valor is number {
  return typeof valor === 'number' && Number.isSafeInteger(valor) &&
    valor >= MIB && valor <= maximo && valor % MIB === 0;
}

export function sonLimitesLocales(valor: unknown): valor is LimitesLocales {
  if (!valor || typeof valor !== 'object') return false;
  const { archivo, espacio } = valor as Partial<LimitesLocales>;
  return enteroEnRango(archivo, MAXIMO_ARCHIVO) && enteroEnRango(espacio, CUOTA_LOCAL) && archivo <= espacio;
}

export function avisoLimiteDeArchivo(bytes: number): string {
  return `En Android puedes abrir archivos de hasta ${bytes / MIB} MB.`;
}

export function validarLoteImagenPdf(cantidad: number): void {
  if (cantidad > 200) throw new ErrorMotor(413, 'Se pueden unir hasta 200 imágenes de una vez.');
}

export function validarFormatoTablas(formato: unknown): string {
  if (formato === undefined) return 'xlsx';
  if (typeof formato !== 'string' || !['csv', 'json', 'markdown', 'xlsx'].includes(formato)) {
    throw new ErrorMotor(400, 'Opción no válida para "formato". Admitidas: csv, json, markdown, xlsx.');
  }
  return formato;
}

export function comprobarPixeles(ancho: number, alto: number, maximo: number, sujeto = 'La imagen'): void {
  if (ancho * alto > maximo) {
    throw new ErrorMotor(413, `${sujeto} supera ${maximo / 1_000_000} megapíxeles. Redúcela antes de abrirla.`);
  }
}
