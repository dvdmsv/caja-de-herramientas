import type * as MuPDF from 'mupdf';
import type { ColorTexto } from '../../pages/visor/tipografia';
import { estampar } from './marca';
import { ErrorMotor, type OpcionesMotor } from './tipos';
import { canales, giro, lista, numeroPagina, proporcion, tinta, type Entrada } from './visor-validacion';

type Forma = 'linea' | 'flecha' | 'rectangulo' | 'elipse';
type Base = { pagina: number; color: ColorTexto };
type Anotacion = Base & (
  | { tipo: 'forma'; figura: Forma; desde: MuPDF.Point; hasta: MuPDF.Point; ancho: number }
  | { tipo: 'trazo'; trazos: MuPDF.Point[][]; ancho: number }
  | { tipo: 'nota'; punto: MuPDF.Point; texto: string }
  | { tipo: 'sello'; rect: MuPDF.Rect; texto: string; rotacion: number }
  | { tipo: 'imagen'; rect: MuPDF.Rect; bytes: Uint8Array; rotacion: number }
);
const MAXIMO_PUNTOS = 100_000;

function coordenadas(valor: unknown, longitud: 2): MuPDF.Point;
function coordenadas(valor: unknown, longitud: 4): MuPDF.Rect;
function coordenadas(valor: unknown, longitud: number): number[] {
  if (!Array.isArray(valor) || valor.length !== longitud || !valor.every(proporcion)) {
    throw new ErrorMotor(400, 'Hay una anotación con coordenadas fuera de la página.');
  }
  return valor;
}

function rectangulo(valor: unknown): MuPDF.Rect {
  const rect = coordenadas(valor, 4);
  if (rect[0] >= rect[2] || rect[1] >= rect[3]) throw new ErrorMotor(400, 'Hay una anotación sin tamaño.');
  return rect;
}

function grosor(item: Entrada): number {
  const valor = item['grosor'] === undefined ? 2 : item['grosor'];
  if (typeof valor !== 'number' || !Number.isFinite(valor)) throw new ErrorMotor(400, 'El grosor no es válido.');
  return Math.min(24, Math.max(.5, valor));
}

function leerTexto(item: Entrada, maximo: number): string {
  const texto = item['texto'] === undefined ? '' : item['texto'];
  if (typeof texto !== 'string') throw new ErrorMotor(400, 'El texto de la anotación no es válido.');
  if ([...texto].length > maximo) throw new ErrorMotor(413, `La anotación supera los ${maximo} caracteres.`);
  return texto;
}

function imagen(valor: unknown): Uint8Array {
  const cabecera = typeof valor === 'string' ? /^data:image\/(png|jpeg);base64,/.exec(valor) : null;
  if (!cabecera || typeof valor !== 'string') throw new ErrorMotor(400, 'La imagen debe ser PNG o JPEG.');
  if (valor.length > 4 * 1024 * 1024 + 64) throw new ErrorMotor(413, 'La imagen es demasiado grande.');
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(valor.slice(cabecera[0].length)), c => c.charCodeAt(0)); }
  catch { throw new ErrorMotor(400, 'No se puede leer una de las imágenes.'); }
  const firma = cabecera[1] === 'png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  if (!firma.every((byte, i) => byte === bytes[i])) throw new ErrorMotor(400, 'La imagen debe ser PNG o JPEG.');
  if (bytes.length > 3 * 1024 * 1024) throw new ErrorMotor(413, 'La imagen es demasiado grande.');
  return bytes;
}

export function leerAnotaciones(opciones: OpcionesMotor, total: number): Anotacion[] {
  function base(item: Entrada): Base {
    const color = item['color'] === undefined ? 'negro' : item['color'];
    if (!tinta(color)) throw new ErrorMotor(400, 'El color de la anotación no es válido.');
    return { pagina: numeroPagina(item['pagina'], total), color };
  }
  const formas = lista(opciones['formas'], 'formas', 500).map((item): Anotacion => {
    const figura = item['figura'];
    if (figura !== 'linea' && figura !== 'flecha' && figura !== 'rectangulo' && figura !== 'elipse') {
      throw new ErrorMotor(400, 'La figura no es válida.');
    }
    return { ...base(item), tipo: 'forma', figura, desde: coordenadas(item['desde'], 2),
      hasta: coordenadas(item['hasta'], 2), ancho: grosor(item) };
  });
  let cantidad = 0;
  const trazos = lista(opciones['trazos'], 'dibujos', 500).map((item): Anotacion => {
    const lineas = item['trazos'];
    if (!Array.isArray(lineas) || !lineas.length) throw new ErrorMotor(400, 'Hay un dibujo vacío.');
    const puntos = lineas.map(linea => {
      if (!Array.isArray(linea) || !linea.length) throw new ErrorMotor(400, 'Hay un dibujo vacío.');
      cantidad += linea.length;
      if (cantidad > MAXIMO_PUNTOS) throw new ErrorMotor(413, 'Los dibujos tienen demasiados puntos.');
      return linea.map(punto => coordenadas(punto, 2));
    });
    return { ...base(item), tipo: 'trazo', trazos: puntos, ancho: grosor(item) };
  });
  const notas = lista(opciones['notas'], 'notas', 500).map((item): Anotacion => ({
    ...base(item), tipo: 'nota', punto: coordenadas([item['x'], item['y']], 2), texto: leerTexto(item, 4000),
  }));
  const sellos = lista(opciones['sellos'], 'sellos', 200).map((item): Anotacion => {
    const texto = leerTexto(item, 80).trim();
    if (!texto) throw new ErrorMotor(400, 'Hay un sello sin texto.');
    return { ...base(item), tipo: 'sello', texto, rect: rectangulo(item['rect']), rotacion: giro(item['rotacion']) };
  });
  const imagenes = lista(opciones['imagenes'], 'imágenes', 30).map((item): Anotacion => ({
    ...base(item), tipo: 'imagen', rect: rectangulo(item['rect']), rotacion: giro(item['rotacion']),
    bytes: imagen(item['datos']),
  }));
  return [...formas, ...trazos, ...notas, ...sellos, ...imagenes];
}

function puntoEn([x0, y0, x1, y1]: MuPDF.Rect, [x, y]: MuPDF.Point): MuPDF.Point {
  return [x0 + x * (x1 - x0), y0 + y * (y1 - y0)];
}

function rectEn(bounds: MuPDF.Rect, desde: MuPDF.Point, hasta: MuPDF.Point): MuPDF.Rect {
  const [x0, y0] = puntoEn(bounds, desde), [x1, y1] = puntoEn(bounds, hasta);
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

function crear(pagina: MuPDF.PDFPage, tipo: MuPDF.PDFAnnotationType, color: ColorTexto,
               preparar: (anotacion: MuPDF.PDFAnnotation) => void): void {
  const anotacion = pagina.createAnnotation(tipo);
  try {
    if (tipo !== 'FreeText') anotacion.setColor(canales(color));
    preparar(anotacion);
    anotacion.update();
  } finally { anotacion.destroy(); }
}

function insertarImagen(m: typeof MuPDF, doc: MuPDF.PDFDocument, numero: number, bytes: Uint8Array,
                        [x0, y0, x1, y1]: MuPDF.Rect, rotacion: number): void {
  const ancho = x1 - x0, alto = y1 - y0;
  const matrices: Record<number, MuPDF.Matrix> = {
    0: [ancho, 0, 0, -alto, x0, y1],
    90: [0, -alto, -ancho, 0, x1, y1],
    180: [-ancho, 0, 0, alto, x1, y0],
    270: [0, alto, ancho, 0, x0, y0],
  };
  let imagen: MuPDF.Image;
  try { imagen = new m.Image(bytes); }
  catch { throw new ErrorMotor(400, 'No se puede leer una de las imágenes.'); }
  try {
    const referencia = doc.addImage(imagen);
    try {
      const matriz = matrices[rotacion].map(valor => valor.toFixed(6)).join(' ');
      estampar(m, doc, numero, `q ${matriz} cm /Im Do Q`, { XObject: { Im: referencia } });
    } finally { referencia.destroy(); }
  } finally { imagen.destroy(); }
}

export function escribirAnotaciones(m: typeof MuPDF, doc: MuPDF.PDFDocument, anotaciones: Anotacion[]): void {
  for (const item of anotaciones) {
    const numero = item.pagina - 1;
    const pagina = doc.loadPage(numero);
    try {
      const bounds = pagina.getBounds();
      if (item.tipo === 'nota') {
        if (!item.texto.trim()) continue;
        const [x, y] = puntoEn(bounds, item.punto);
        crear(pagina, 'Text', item.color, a => {
          a.setRect([x, y, x + 18, y + 18]);
          a.setIcon('Comment');
          a.setContents(item.texto);
        });
      } else if (item.tipo === 'trazo') {
        crear(pagina, 'Ink', item.color, a => {
          a.setInkList(item.trazos.map(trazo => trazo.map(punto => puntoEn(bounds, punto))));
          a.setBorderWidth(item.ancho);
        });
      } else if (item.tipo === 'forma') {
        if (item.figura === 'linea' || item.figura === 'flecha') {
          crear(pagina, 'Line', item.color, a => {
            a.setLine(puntoEn(bounds, item.desde), puntoEn(bounds, item.hasta));
            if (item.figura === 'flecha') a.setLineEndingStyles('None', 'OpenArrow');
            a.setBorderWidth(item.ancho);
          });
        } else {
          const rect = rectEn(bounds, item.desde, item.hasta);
          if (rect[0] === rect[2] || rect[1] === rect[3]) continue;
          crear(pagina, item.figura === 'rectangulo' ? 'Square' : 'Circle', item.color, a => {
            a.setRect(rect);
            a.setBorderWidth(item.ancho);
          });
        }
      } else {
        const [x0, y0, x1, y1] = item.rect;
        const rect = rectEn(bounds, [x0, y0], [x1, y1]);
        if (item.tipo === 'imagen') insertarImagen(m, doc, numero, item.bytes, rect, item.rotacion);
        else {
          const objetoPagina = doc.findPage(numero);
          const entradaGiro = objetoPagina.getInheritable('Rotate');
          const rotacion = ((entradaGiro.asNumber() + item.rotacion) % 360 + 360) % 360;
          entradaGiro.destroy();
          objetoPagina.destroy();
          const alto = item.rotacion % 180 ? rect[2] - rect[0] : rect[3] - rect[1];
          crear(pagina, 'FreeText', item.color, a => {
            a.setRect(rect);
            a.setContents(item.texto);
            a.setDefaultAppearance('Helv', Math.max(4, Math.round(alto * 5) / 10), canales(item.color));
            a.setQuadding(1);
            a.setBorderWidth(2);
            const objeto = a.getObject();
            try { objeto.put('Rotate', rotacion); }
            finally { objeto.destroy(); }
          });
        }
      }
    } finally { pagina.destroy(); }
  }
}
