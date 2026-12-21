import type * as MuPDF from 'mupdf';
import { COLORES_TEXTO, TAMANO_MAXIMO, TAMANO_MINIMO, type Fuente } from '../../pages/visor/tipografia';
import { estampar, numerosPdf } from './marca';
import { ErrorMotor, type OpcionesMotor } from './tipos';
import { canales } from './visor-validacion';

const FUENTES: Record<Fuente, string> = { sans: 'Helvetica', serif: 'Times-Roman', mono: 'Courier' };

function entero(valor: unknown, min: number, max: number, mensaje: string): number {
  const numero = typeof valor === 'string' && /^[+-]?[0-9]+$/.test(valor.trim()) ? Number(valor) : valor;
  if (typeof numero !== 'number' || !Number.isInteger(numero) || numero < min || numero > max) {
    throw new ErrorMotor(400, mensaje);
  }
  return numero;
}

export function paginaParaNumerar(opciones: OpcionesMotor, total: number): number {
  return entero(opciones['pagina'] === undefined ? 1 : opciones['pagina'], 1, total, 'La página no existe.');
}

/** Escribe la numeración o fecha visible en las coordenadas de la página mostrada. */
export function numerar(m: typeof MuPDF, doc: MuPDF.PDFDocument, o: OpcionesMotor, solo?: number, textoFijo?: string): void {
  const enteroDe = (clave: string, defecto: number, min: number, max: number) => entero(
    o[clave] === undefined ? defecto : o[clave], min, max, `El valor de "${clave}" no es válido.`);
  const elegir = <T extends string>(clave: string, defecto: T, posibles: readonly T[]): T => {
    const valor = o[clave] === undefined ? defecto : o[clave];
    if (typeof valor !== 'string') throw new ErrorMotor(400, `El valor de "${clave}" no es válido.`);
    const admitido = posibles.find(opcion => opcion === valor);
    if (admitido === undefined) {
      throw new ErrorMotor(400, `Opción no válida para "${clave}". Admitidas: ${[...posibles].sort().join(', ')}.`);
    }
    return admitido;
  };
  const desde = enteroDe('desde', 1, 1, 100000), inicio = enteroDe('empezar_en', 1, 1, 100000);
  const tamano = enteroDe('tamano', 10, TAMANO_MINIMO, TAMANO_MAXIMO), margen = enteroDe('margen', 15, 5, 30) * 72 / 25.4;
  const borde = elegir('borde', 'abajo', ['arriba', 'abajo']);
  const alineacion = elegir('alineacion', 'centro', ['izquierda', 'centro', 'derecha']);
  const formato = elegir('formato', 'numero', ['numero', 'de-total', 'pagina-de-total']);
  const familia = elegir('fuente', 'sans', ['sans', 'serif', 'mono']);
  const color = elegir('color', 'negro', COLORES_TEXTO);
  const totalPaginas = doc.countPages();
  if (desde > totalPaginas) throw new ErrorMotor(400, 'La primera página numerada no existe.');
  if (solo !== undefined && solo < desde) return;

  const fuente = new m.Font(FUENTES[familia]);
  const rgb = numerosPdf(canales(color));
  const total = totalPaginas - desde + inicio;
  try {
    const referencia = doc.addSimpleFont(fuente);
    try {
      for (let n = solo ?? desde; n <= (solo ?? totalPaginas); n++) {
        const numero = n - desde + inicio;
        const texto = textoFijo ?? (formato === 'numero' ? `${numero}` : `${formato === 'pagina-de-total' ? 'Página ' : ''}${numero} de ${total}`);
        const pagina = doc.loadPage(n - 1), medida = new m.Text();
        try {
          const ancho = medida.showString(fuente, [tamano, 0, 0, -tamano, 0, 0], texto)[4];
          // null indica texto sin trazo. MuPDF añade un punto alrededor de la tinta.
          const [, tintaArriba, , tintaAbajo] = medida.getBounds(null!, m.Matrix.identity);
          const [x0, y0, x1, y1] = pagina.getBounds();
          const y = borde === 'arriba' ? y0 + margen + tamano : y1 - margen;
          if (ancho > x1 - x0 - 2 * margen || y + tintaArriba + 1 < y0 || y + tintaAbajo - 1 > y1) {
            throw new ErrorMotor(400, 'El texto no cabe en la página. Reduce el tamaño o el margen.');
          }
          const x = alineacion === 'izquierda' ? x0 + margen : alineacion === 'derecha' ? x1 - margen - ancho : (x0 + x1 - ancho) / 2;
          const hex = [...texto].map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
          const contenido = `BT /CajaTexto ${tamano} Tf ${rgb} rg 1 0 0 -1 ${numerosPdf([x, y])} Tm <${hex}> Tj ET`;
          estampar(m, doc, n - 1, contenido, { Font: { CajaTexto: referencia } });
        } finally { medida.destroy(); pagina.destroy(); }
      }
    } finally { referencia.destroy(); }
  } finally { fuente.destroy(); }
}
