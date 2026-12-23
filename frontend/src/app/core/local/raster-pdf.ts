import type * as MuPDF from 'mupdf';
import { codificarImagen, guardarAvif, jpegConPpp, type FormatoImagenLocal } from './formatos-imagen';
import type { FranjaRaster } from './paleta-png';

export const MAXIMO_PIXELES_POR_FRANJAS = 40_000_000;

/** Copia el raster RGB opaco en un lienzo para los códecs que MuPDF no escribe. */
export function lienzoDePix(pix: MuPDF.Pixmap): OffscreenCanvas {
  const ancho = pix.getWidth(), alto = pix.getHeight();
  const canvas = new OffscreenCanvas(ancho, alto), contexto = canvas.getContext('2d')!;
  pintarFranjaRgb(contexto, ancho, 0, { filas: alto, paso: pix.getStride(), datos: pix.getPixels() });
  return canvas;
}

function pintarFranjaRgb(contexto: OffscreenCanvasRenderingContext2D, ancho: number, fila: number,
                         franja: FranjaRaster): void {
  const imagen = contexto.createImageData(ancho, franja.filas);
  copiarRgbOpaco(ancho, franja, imagen.data, 0);
  contexto.putImageData(imagen, 0, fila);
}

function copiarRgbOpaco(ancho: number, { filas, paso, datos }: FranjaRaster,
                        rgba: Uint8ClampedArray, filaInicial: number): void {
  for (let y = 0; y < filas; y++) {
    let origen = y * paso, destino = (filaInicial + y) * ancho * 4;
    for (let x = 0; x < ancho; x++) {
      rgba[destino++] = datos[origen++];
      rgba[destino++] = datos[origen++];
      rgba[destino++] = datos[origen++];
      rgba[destino++] = 255;
    }
  }
}

export async function codificarLienzoPorFranjas(ancho: number, alto: number, ppp: number, formato: FormatoImagenLocal,
                                         calidad: number, franjas: Iterable<FranjaRaster>): Promise<Blob> {
  const canvas = new OffscreenCanvas(ancho, alto);
  let fila = 0;
  try {
    const contexto = canvas.getContext('2d', { alpha: false })!;
    for (const franja of franjas) {
      pintarFranjaRgb(contexto, ancho, fila, franja);
      fila += franja.filas;
    }
    const blob = await codificarImagen(canvas, formato, calidad);
    return formato.id === 'JPEG' ? await jpegConPpp(blob, ppp) : blob;
  } finally { canvas.width = canvas.height = 0; }
}

export function codificarAvifPorFranjas(ancho: number, alto: number, calidad: number, franjas: Iterable<FranjaRaster>): Promise<Blob> {
  // El códec necesita RGBA. Se completa directamente sin un lienzo del mismo tamaño.
  const rgba = new Uint8ClampedArray(ancho * alto * 4);
  let fila = 0;
  for (const franja of franjas) {
    copiarRgbOpaco(ancho, franja, rgba, fila);
    fila += franja.filas;
  }
  return guardarAvif({ width: ancho, height: alto, data: rgba }, calidad);
}

export function cajaRasterDePagina(m: typeof MuPDF, pagina: MuPDF.PDFPage, matriz: MuPDF.Matrix): MuPDF.Rect {
  const [x0, y0, x1, y1] = m.Rect.transform(pagina.getBounds(), matriz).map(Math.fround);
  // MuPDF redondea la caja a píxeles antes de reservar el mapa.
  return [Math.floor(x0 + .001), Math.floor(y0 + .001), Math.ceil(x1 - .001), Math.ceil(y1 - .001)];
}

/** Dibuja tramos de una página y conserva un margen alrededor de cada corte. */
export function* franjasDePagina(m: typeof MuPDF, pagina: MuPDF.PDFPage, matriz: MuPDF.Matrix,
                                 [izquierda, arriba, derecha, abajo]: MuPDF.Rect, alfa = false) {
  const lista = pagina.toDisplayList(true);
  const filasPorFranja = Math.max(1, Math.floor(1_000_000 / (derecha - izquierda)));
  try {
    for (let y = arriba; y < abajo; y += filasPorFranja) {
      const final = Math.min(abajo, y + filasPorFranja);
      const inicioDibujo = Math.max(arriba, y - 2);
      const finDibujo = Math.min(abajo, final + 2);
      const raster = new m.Pixmap(m.ColorSpace.DeviceRGB, [izquierda, inicioDibujo, derecha, finDibujo], alfa);
      try {
        if (alfa) raster.clear();
        else raster.clear(255);
        const dibujo = new m.DrawDevice(matriz, raster);
        try { lista.run(dibujo, m.Matrix.identity); dibujo.close(); }
        finally { dibujo.destroy(); }
        const paso = raster.getStride();
        yield { filas: final - y, paso, datos: raster.getPixels().subarray((y - inicioDibujo) * paso) };
      } finally { raster.destroy(); }
    }
  } finally { lista.destroy(); m.emptyStore(); }
}
