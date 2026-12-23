import { COLORES_CSS, type ColorTexto } from '../../pages/visor/tipografia';
import { ErrorMotor } from './tipos';

export type Entrada = Record<string, unknown>;

export function lista(valor: unknown, nombre: string, maximo: number): Entrada[] {
  if (valor == null) return [];
  if (!Array.isArray(valor) || valor.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new ErrorMotor(400, `La lista de ${nombre} no es válida.`);
  }
  if (valor.length > maximo) throw new ErrorMotor(413, `Hay demasiados elementos en ${nombre}: el máximo son ${maximo}.`);
  return valor;
}

export function numeroPagina(valor: unknown, total: number): number {
  if (typeof valor !== 'number' || !Number.isInteger(valor) || valor < 1 || valor > total) {
    throw new ErrorMotor(400, `El PDF tiene ${total} páginas y se ha pedido la ${valor}.`);
  }
  return valor;
}

export function giro(valor: unknown): number {
  if (valor === undefined) return 0;
  if (typeof valor !== 'number' || ![0, 90, 180, 270].includes(valor)) {
    throw new ErrorMotor(400, 'El giro sólo puede ser de 0, 90, 180 o 270 grados.');
  }
  return valor;
}

export function proporcion(valor: unknown): valor is number {
  return typeof valor === 'number' && valor >= 0 && valor <= 1;
}

export function tinta(valor: unknown): valor is ColorTexto {
  return typeof valor === 'string' && Object.hasOwn(COLORES_CSS, valor);
}

export function canales(color: ColorTexto): [number, number, number] {
  const hex = COLORES_CSS[color].slice(1);
  return [0, 2, 4].map(posicion => parseInt(hex.slice(posicion, posicion + 2), 16) / 255) as [number, number, number];
}
