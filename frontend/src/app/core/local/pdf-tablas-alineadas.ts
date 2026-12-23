import type * as MuPDF from 'mupdf';
import type { LineaPdf } from './estructura-pdf';

interface GrupoAlineado {
  renglones: RenglonAlineado[];
  cajas: MuPDF.Rect[];
  filas: string[][];
  cabecera: boolean;
}

interface FragmentoAlineado { caja: MuPDF.Rect; lineas: LineaPdf[] }
interface RenglonAlineado { caja: MuPDF.Rect; celdas: FragmentoAlineado[] }

const VALOR_NUMERICO = /^[-+−]?\s*[€$£]?\s*[0-9]+(?:[.,\s][0-9]+)*\s*[€$£%]?$/u;
export function esValorNumerico(valor: string): boolean {
  const texto = valor.trim();
  return VALOR_NUMERICO.test(texto.startsWith('(') && texto.endsWith(')') ? texto.slice(1, -1).trim() : texto);
}
const HUECO_ENTRE_CELDAS = 0.7;

/** Un importe, una fecha o un código: lo que da a una columna su aspecto de datos. */
function esDato(valor: string): boolean {
  const letras = valor.match(/[\p{L}\p{Nd}]/gu)?.length ?? 0;
  return esValorNumerico(valor) || (letras > 0 && (valor.match(/\p{Nd}/gu)?.length ?? 0) >= letras * 0.6);
}

export const centroVertical = (caja: MuPDF.Rect) => (caja[1] + caja[3]) / 2;

function abarcar(a: MuPDF.Rect, b: MuPDF.Rect): MuPDF.Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function renglonesAlineados(lineas: LineaPdf[]): RenglonAlineado[] {
  const ordenadas = [...lineas].sort((a, b) => centroVertical(a.caja) - centroVertical(b.caja) || a.caja[0] - b.caja[0]);
  const renglones: RenglonAlineado[] = [];
  for (const linea of ordenadas) {
    const fila = renglones.at(-1), fragmento = { caja: linea.caja, lineas: [linea] };
    const tolerancia = Math.min(3, (linea.caja[3] - linea.caja[1]) / 4);
    if (fila && Math.abs(centroVertical(fila.caja) - centroVertical(linea.caja)) <= tolerancia) {
      fila.caja = abarcar(fila.caja, linea.caja);
      fila.celdas.push(fragmento);
    } else renglones.push({ caja: linea.caja, celdas: [fragmento] });
  }
  for (const fila of renglones) {
    const unidas: FragmentoAlineado[] = [];
    for (const fragmento of fila.celdas.sort((a, b) => a.caja[0] - b.caja[0])) {
      const anterior = unidas.at(-1);
      // MuPDF ya deja en la misma línea lo que está a un espacio normal.
      const espacio = Math.max(5, fragmento.lineas[0].tramos[0].tamano * HUECO_ENTRE_CELDAS);
      if (anterior && fragmento.caja[0] - anterior.caja[2] <= espacio) {
        anterior.caja = abarcar(anterior.caja, fragmento.caja);
        anterior.lineas.push(...fragmento.lineas);
      } else unidas.push(fragmento);
    }
    fila.celdas = unidas;
  }
  return renglones;
}

const textoDeCelda = (celda: FragmentoAlineado) => celda.lineas
  .map(linea => linea.tramos.map(tramo => tramo.texto).join('').trim()).join(' ');

/** Los renglones de una columna que son una frase que sigue, y no datos sueltos. */
const textoCorrido = (celdas: string[]) => celdas.slice(1).filter(celda => /^\p{Ll}/u.test(celda)).length >= (celdas.length - 1) * .4;

/**
 * Tarjetas de cifras, «Cliente / Entrega» y otros datos en columnas, con las mismas
 * condiciones que `_tabla_sin_rejilla` de Flask. Celdas cortas: dos columnas de
 * frases son una maquetación, no una tabla.
 */
function sonDatosEnColumnas(filas: string[][], columnas: number): boolean {
  if (filas.length < 2 || filas.some(fila => fila.some(celda => !celda || celda.length > 45))) return false;
  if (columnas > 2) return true;
  return !filas.every(([etiqueta]) => etiqueta.endsWith(':')) && ![0, 1].every(i => textoCorrido(filas.map(fila => fila[i])));
}

export function agruparCeldasAlineadas(lineas: LineaPdf[], cortas = false) {
  const renglones = renglonesAlineados(lineas), grupos: GrupoAlineado[] = [];
  const consumidas = new Set<LineaPdf>();
  for (let inicio = 0; inicio < renglones.length;) {
    const primera = renglones[inicio], columnas = primera.celdas.length;
    let fin = inicio + 1;
    if (columnas < 2) { inicio = fin; continue; }
    let cajas = primera.celdas.map(celda => celda.caja);
    for (; fin < renglones.length; fin++) {
      const fila = renglones[fin], anterior = renglones[fin - 1];
      if (fila.celdas.length !== columnas || fila.caja[1] - anterior.caja[3] > 2 * (fila.caja[3] - fila.caja[1])) break;
      const coincide = fila.celdas.every(({ caja }, i) => caja[0] <= cajas[i][2] + 2 && caja[2] >= cajas[i][0] - 2);
      if (!coincide) break;
      const ampliadas = fila.celdas.map(({ caja }, i) => abarcar(caja, cajas[i]));
      if (ampliadas.some((caja, i) => i > 0 && caja[0] - ampliadas[i - 1][2] < 6)) break;
      cajas = ampliadas;
    }
    const grupo = renglones.slice(inicio, fin);
    inicio = fin;

    const filas = grupo.map(fila => fila.celdas.map(textoDeCelda));
    const negrita = (fila: RenglonAlineado) => fila.celdas.every(celda =>
      celda.lineas.every(linea => linea.tramos.every(tramo => !tramo.texto.trim() || tramo.negrita)));
    const cabecera = negrita(primera) && grupo.slice(1).some(fila => !negrita(fila));
    const numericas = cajas.some((_, i) => i > 0 && filas.slice(1).filter(fila => esDato(fila[i])).length >=
      Math.max(2, Math.ceil((filas.length - 1) / 2)));
    // Los canales entre párrafos también se alinean. Exige una columna de
    // datos o una cabecera diferenciada con celdas cortas en tres columnas.
    if (!(numericas && grupo.length >= 3) && !(cortas && sonDatosEnColumnas(filas, columnas)) && !(grupo.length >= 3 && columnas >= 3 && cabecera && filas.every(fila => fila.every(texto => texto.length <= 45)))) continue;

    for (const fila of grupo) for (const celda of fila.celdas) for (const linea of celda.lineas) consumidas.add(linea);
    grupos.push({ renglones: grupo, cajas, filas, cabecera });
  }
  return { grupos, consumidas };
}
