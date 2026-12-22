import type * as MuPDF from 'mupdf';
import { tacharEncima } from './anotaciones-tachadas';
import { estampar, numerosPdf, proyectarCuadro, proyectarPunto, rectDeCuadro } from './marca';
import { transformarContenido } from './ocr-contenido';
import { capas } from './texto-tachado-pdf';
import { ErrorMotor } from './tipos';

type Color = 'negro' | 'blanco';
type Marca = { rect: MuPDF.Rect; color: Color };
export interface CuadroOblicuo { cuadro: MuPDF.Quad; angulo: number }
type Modo = 'todo' | 'sin-imagenes' | 'solo-imagenes';

/**
 * Las formas sin recursos propios usan los de quien las contiene: se los copia.
 *
 * Es una forma antigua, pero válida, de escribir un PDF. Al tachar, MuPDF
 * reescribe cada forma con sus propios recursos, no encuentra lo heredado y lo
 * tira: la forma cambiaba de aspecto. Es `dar_recursos_a_las_formas` en Flask.
 */
export function darRecursosALasFormas(doc: MuPDF.PDFDocument, numero: number): void {
  const pagina = doc.findPage(numero), recursos = pagina.getInheritable('Resources');
  const vistos = new Set<number>();
  const visitar = (heredados: MuPDF.PDFObject) => {
    const lista = heredados.get('XObject');
    try {
      if (!lista.isDictionary()) return;
      lista.forEach(forma => {
        const numeroForma = forma.isIndirect() ? forma.asIndirect() : 0;
        if (!numeroForma || vistos.has(numeroForma)) return;
        vistos.add(numeroForma);
        const tipo = forma.get('Subtype'), propios = forma.get('Resources');
        try {
          if (!tipo.isName() || tipo.asName() !== 'Form') return;
          // Dentro de otra forma se heredan los de esa forma, no los de la página.
          if (propios.isNull()) forma.put('Resources', heredados);
          visitar(propios.isNull() ? heredados : propios);
        } finally { tipo.destroy(); propios.destroy(); }
      });
    } finally { lista.destroy(); }
  };
  try { if (recursos.isDictionary()) { pagina.put('Resources', recursos); visitar(recursos); } }
  finally { recursos.destroy(); pagina.destroy(); }
}

export function aplicarTachados(
  m: typeof MuPDF, doc: MuPDF.PDFDocument, numero: number,
  zonas: readonly Marca[], { pintar = true, modo = 'todo' }: { pintar?: boolean; modo?: Modo } = {},
): void {
  if (!zonas.length) return;
  darRecursosALasFormas(doc, numero);
  const pagina = doc.loadPage(numero);
  const anteriores = pagina.getAnnotations();
  const pendientes: MuPDF.PDFObject[] = [];
  try {
    // MuPDF aplica todos los Redact de la página. Conserva los objetos pendientes
    // con su apariencia y sus referencias mientras se aplican los recién elegidos.
    for (const anotacion of anteriores) {
      if (anotacion.getType() !== 'Redact') continue;
      const objeto = anotacion.getObject();
      pendientes.push(objeto);
      objeto.put('Subtype', 'Stamp');
    }
    for (const { rect } of zonas) {
      const anotacion = pagina.createAnnotation('Redact');
      try { anotacion.setRect(rect); anotacion.update(); }
      finally { anotacion.destroy(); }
    }
    pagina.applyRedactions(false,
      modo === 'sin-imagenes' ? m.PDFPage.REDACT_IMAGE_NONE : m.PDFPage.REDACT_IMAGE_PIXELS,
      modo === 'solo-imagenes' ? m.PDFPage.REDACT_LINE_ART_NONE : m.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
      modo === 'solo-imagenes' ? m.PDFPage.REDACT_TEXT_NONE : m.PDFPage.REDACT_TEXT_REMOVE);
  } finally {
    for (const pendiente of pendientes) {
      pendiente.put('Subtype', 'Redact');
      pendiente.destroy();
    }
    anteriores.forEach(anotacion => anotacion.destroy());
    pagina.destroy();
  }

  if (modo === 'todo') tacharEncima(doc, numero, zonas.map(zona => zona.rect));
  if (!pintar) return;
  const comandos = zonas.map(({ rect: [x0, y0, x1, y1], color }) =>
    `${color === 'blanco' ? 1 : 0} g ${numerosPdf([x0, y0, x1 - x0, y1 - y0])} re f`).join('\n');
  estampar(m, doc, numero, comandos, {});
}

interface Glifo { caracter: string; angulo: number; punto: MuPDF.Point }

function glifosVisibles(doc: MuPDF.PDFDocument, numero: number): Glifo[] {
  const pagina = doc.loadPage(numero);
  const salida: Glifo[] = [];
  try {
    const { lineas, literales } = capas(pagina);
    for (const linea of literales ?? lineas) {
      const angulo = Math.atan2(linea.direccion[1], linea.direccion[0]) * 180 / Math.PI;
      let i = 0;
      for (const caracter of linea.texto) {
        const caja = linea.cajas[i];
        if (caja) salida.push({ caracter, angulo, punto: [(caja[0] + caja[2]) / 2, (caja[1] + caja[3]) / 2] });
        i += caracter.length;
      }
    }
    return salida;
  } finally { pagina.destroy(); }
}

function comprobarGlifos(esperados: Glifo[], actuales: Glifo[]) {
  const celdas = new Map<string, MuPDF.Point[]>();
  const paso = 0.05;
  const clave = (caracter: string, x: number, y: number) => JSON.stringify([caracter, x, y]);
  for (const { caracter, punto } of actuales) {
    const id = clave(caracter, Math.floor(punto[0] / paso), Math.floor(punto[1] / paso));
    const vecinos = celdas.get(id) ?? [];
    vecinos.push(punto);
    celdas.set(id, vecinos);
  }
  function encontrar({ caracter, punto }: Glifo): boolean {
    const x = Math.floor(punto[0] / paso), y = Math.floor(punto[1] / paso);
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        const vecinos = celdas.get(clave(caracter, i, j));
        if (!vecinos) continue;
        const k = vecinos.findIndex(([a, b]) => Math.abs(a - punto[0]) <= paso && Math.abs(b - punto[1]) <= paso);
        if (k >= 0) { vecinos.splice(k, 1); return true; }
      }
    }
    return false;
  }
  if (esperados.length !== actuales.length || !esperados.every(encontrar)) {
    throw new ErrorMotor(422, 'El tachado oblicuo afecta a texto ajeno o deja parte del dato. No se ha guardado la copia.');
  }
}

function* bandasDelCuadro([x0, y0, x1, y1, x2, y2, x3, y3]: MuPDF.Quad): Generator<MuPDF.Rect> {
  const puntos: MuPDF.Point[] = [[x0, y0], [x1, y1], [x3, y3], [x2, y2]];
  const aristas = puntos.map((p, i) => [p, puntos[(i + 1) % puntos.length]]);
  function extremos(y: number) {
    const xs: number[] = [];
    for (const [[ax, ay], [bx, by]] of aristas) {
      if (y < Math.min(ay, by) || y > Math.max(ay, by)) continue;
      if (ay === by) xs.push(ax, bx);
      else xs.push(ax + (bx - ax) * (y - ay) / (by - ay));
    }
    return [Math.min(...xs), Math.max(...xs)];
  }
  const cortes = [...new Set(puntos.map(([, y]) => y))].sort((a, b) => a - b);
  for (let j = 1; j < cortes.length; j++) {
    const y0 = cortes[j - 1], y1 = cortes[j];
    const [a, b] = extremos(y0), [c, d] = extremos(y1);
    const pasos = Math.max(1, Math.ceil(Math.max(y1 - y0, Math.abs(a - c), Math.abs(b - d)) / 0.75));
    for (let i = 0; i < pasos; i++) {
      const inicio = i / pasos, final = (i + 1) / pasos;
      yield [Math.min(a + (c - a) * inicio, a + (c - a) * final), y0 + (y1 - y0) * inicio,
        Math.max(b + (d - b) * inicio, b + (d - b) * final), y0 + (y1 - y0) * final];
    }
  }
}

export function aplicarTachadosOblicuos(
  m: typeof MuPDF, doc: MuPDF.PDFDocument, numero: number, zonas: readonly (CuadroOblicuo & { color: Color })[],
): void {
  if (!zonas.length) return;
  const pagina = doc.loadPage(numero);
  let pdfAPagina: MuPDF.Matrix, caja: MuPDF.Rect;
  try { pdfAPagina = pagina.getTransform(); caja = pagina.getBounds(); }
  finally { pagina.destroy(); }
  const paginaAPdf = m.Matrix.invert(pdfAPagina);
  const x = (caja[0] + caja[2]) / 2, y = (caja[1] + caja[3]) / 2;
  const grupos = new Map<number, { giro: MuPDF.Matrix; marcas: Marca[] }>();
  const mascaras: string[] = [];
  for (const { cuadro, angulo, color } of zonas) {
    const redondeado = Math.round(angulo * 100000) / 100000;
    let grupo = grupos.get(redondeado);
    if (!grupo) {
      const giro = m.Matrix.concat(m.Matrix.concat(m.Matrix.translate(-x, -y), m.Matrix.rotate(-redondeado)),
        m.Matrix.translate(x, y));
      grupo = { giro, marcas: [] };
      grupos.set(redondeado, grupo);
    }
    grupo.marcas.push({ rect: rectDeCuadro(proyectarCuadro(cuadro, grupo.giro)), color });
    const [x0, y0, x1, y1, x2, y2, x3, y3] = cuadro;
    mascaras.push(`${color === 'blanco' ? 1 : 0} g ${numerosPdf([x0, y0])} m ${numerosPdf([x1, y1])} l `
      + `${numerosPdf([x3, y3])} l ${numerosPdf([x2, y2])} l h f`);
  }

  const esperados = glifosVisibles(doc, numero).filter(({ angulo, punto }) => {
    for (const [direccion, { giro, marcas }] of grupos) {
      if (Math.abs((angulo - direccion + 540) % 360 - 180) >= 0.01) continue;
      const [x, y] = proyectarPunto(punto, giro);
      if (marcas.some(({ rect: [a, b, c, d] }) => a <= x && x < c && b <= y && y < d)) return false;
    }
    return true;
  });
  for (const { giro, marcas } of grupos.values()) {
    const transformacion = m.Matrix.concat(m.Matrix.concat(pdfAPagina, giro), paginaAPdf);
    transformarContenido(doc, numero, transformacion);
    try { aplicarTachados(m, doc, numero, marcas, { pintar: false, modo: 'sin-imagenes' }); }
    finally { transformarContenido(doc, numero, m.Matrix.invert(transformacion)); }
  }

  // Las cajas de borrado de la imagen se proyectan en los ejes de sus píxeles.
  const conImagenes = doc.loadPage(numero);
  const imagenes: MuPDF.Rect[] = [];
  try {
    const contenido = conImagenes.toStructuredText('preserve-images');
    try {
      contenido.walk({ onImageBlock(rect, _matriz, imagen) { imagenes.push(rect); imagen.destroy(); } });
    } finally { contenido.destroy(); }
  } finally { conImagenes.destroy(); }
  const bandas: Marca[] = [];
  for (const { cuadro, color } of zonas) {
    const [a, b, c, d] = rectDeCuadro(cuadro);
    if (imagenes.some(([x0, y0, x1, y1]) => a < x1 && b < y1 && x0 < c && y0 < d)) {
      for (const rect of bandasDelCuadro(cuadro)) bandas.push({ rect, color });
    }
  }
  aplicarTachados(m, doc, numero, bandas, { pintar: false, modo: 'solo-imagenes' });
  tacharEncima(doc, numero, zonas.flatMap(({ cuadro }) => [...bandasDelCuadro(cuadro)]));
  comprobarGlifos(esperados, glifosVisibles(doc, numero));
  estampar(m, doc, numero, mascaras.join('\n'), {});
}
