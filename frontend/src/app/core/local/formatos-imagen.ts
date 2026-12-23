import { Zlib, zlibSync } from 'fflate';
import { ErrorMotor } from './tipos';
import { pngConPaleta, pngDesdeRgba, UMBRAL_PALETA_PNG, type FranjaRaster } from './paleta-png';

export const FORMATOS_CONVERSION = [
  { id: 'JPEG', nombre: 'JPG', extension: '.jpg', tipo: 'image/jpeg', calidad: true },
  { id: 'PNG', nombre: 'PNG', extension: '.png', tipo: 'image/png', calidad: false },
  { id: 'WEBP', nombre: 'WebP', extension: '.webp', tipo: 'image/webp', calidad: true },
  { id: 'AVIF', nombre: 'AVIF', extension: '.avif', tipo: 'image/avif', calidad: true },
  { id: 'TIFF', nombre: 'TIFF', extension: '.tiff', tipo: 'image/tiff', calidad: false },
  { id: 'BMP', nombre: 'BMP', extension: '.bmp', tipo: 'image/bmp', calidad: false },
  { id: 'PDF', nombre: 'PDF', extension: '.pdf', tipo: 'application/pdf', calidad: false },
] as const;

export type FormatoImagenLocal = (typeof FORMATOS_CONVERSION)[number];

interface DatosRaster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  canales?: 3 | 4;
}

export function formatoImagen(id: unknown): FormatoImagenLocal | undefined {
  return FORMATOS_CONVERSION.find(formato => formato.id === id);
}

export async function codificarImagen(canvas: OffscreenCanvas, formato: FormatoImagenLocal, calidad: number): Promise<Blob> {
  const contexto = canvas.getContext('2d')!;
  if (formato.id === 'PNG') return guardarPng(contexto, canvas.width, canvas.height, calidad);
  if (formato.id === 'AVIF') return guardarAvif(contexto.getImageData(0, 0, canvas.width, canvas.height), calidad);
  if (formato.id === 'BMP' || formato.id === 'TIFF') {
    const pixeles = contexto.getImageData(0, 0, canvas.width, canvas.height);
    return formato.id === 'BMP' ? guardarBmp(pixeles) : guardarTiff(pixeles);
  }
  if (formato.id === 'JPEG' || formato.id === 'PDF') {
    contexto.save();
    contexto.globalCompositeOperation = 'destination-over';
    contexto.fillStyle = '#fff';
    contexto.fillRect(0, 0, canvas.width, canvas.height);
    contexto.restore();
  }
  // El PDF incorpora la imagen JPEG ya comprimida.
  const tipo = formato.id === 'PDF' ? 'image/jpeg' : formato.tipo;
  const blob = await canvas.convertToBlob({ type: tipo, quality: calidad / 100 });
  if (blob.type !== tipo) throw new ErrorMotor(422, 'Este formato no está disponible en el WebView de tu teléfono.');
  return blob;
}

function* franjasPng(ancho: number, alto: number, leer: (inicio: number, filas: number) => Uint8ClampedArray):
    Iterable<FranjaRaster> {
  const paso = ancho * 4;
  const maximoFilas = Math.max(1, Math.floor(1024 * 1024 / paso));
  for (let inicio = 0; inicio < alto; inicio += maximoFilas) {
    const filas = Math.min(maximoFilas, alto - inicio);
    yield { filas, paso, datos: leer(inicio, filas) };
  }
}

function guardarPng(contexto: OffscreenCanvasRenderingContext2D, ancho: number, alto: number, calidad: number): Blob {
  const franjas = () => franjasPng(ancho, alto, (inicio, filas) => contexto.getImageData(0, inicio, ancho, filas).data);
  if (calidad < UMBRAL_PALETA_PNG) {
    const indexado = pngConPaleta(contexto.getImageData(0, 0, ancho, alto), calidad);
    if (indexado) return indexado;
    return pngDesdeRgba(ancho, alto, franjas(), 4);
  }
  for (const { datos } of franjas()) {
    for (let i = 3; i < datos.length; i += 4) {
      if (datos[i] !== 255) return pngDesdeRgba(ancho, alto, franjas(), 4);
    }
  }
  return pngDesdeRgba(ancho, alto, franjas(), 3);
}

export function guardarPngGris({ width, height, data }: Pick<ImageData, 'width' | 'height' | 'data'>): Blob {
  const paso = width * 4;
  return pngDesdeRgba(width, height, franjasPng(width, height, (inicio, filas) =>
    data.subarray(inicio * paso, (inicio + filas) * paso)), 1);
}

/** Conserva los píxeles de un JPG ya codificado y fija su resolución JFIF. */
export async function jpegConPpp(blob: Blob, ppp: number): Promise<Blob> {
  const inicial = new Uint8Array(await blob.slice(0, 20).arrayBuffer());
  if (inicial[0] !== 0xff || inicial[1] !== 0xd8) throw new ErrorMotor(422, 'La imagen JPG no es válida.');
  const jfif = inicial[2] === 0xff && inicial[3] === 0xe0
    && String.fromCharCode(...inicial.subarray(6, 11)) === 'JFIF\0';
  const desde = jfif ? 4 + (inicial[4] << 8) + inicial[5] : 2;
  const cabecera = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0);
  const vista = new DataView(cabecera.buffer);
  vista.setUint16(14, ppp);
  vista.setUint16(16, ppp);
  return new Blob([cabecera, blob.slice(desde)], { type: 'image/jpeg' });
}

let codificadorAvif: Promise<import('@jsquash/avif/codec/enc/avif_enc.js').AVIFModule> | undefined;

export async function guardarAvif({ width, height, data }: Pick<ImageData, 'width' | 'height' | 'data'>,
                                 calidad: number): Promise<Blob> {
  try {
    // La variante de un solo hilo funciona sin aislamiento entre orígenes.
    // El WASM viaja con la APK; el WebView lo carga desde sus propios assets.
    const codificador = await (codificadorAvif ??= import('@jsquash/avif/codec/enc/avif_enc.js')
      .then(({ default: iniciar }) => iniciar({ locateFile: (nombre: string) => `/assets/avif/${nombre}` })));
    const { defaultOptions } = await import('@jsquash/avif/meta.js');
    const bytes = codificador.encode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      width, height, { ...defaultOptions, quality: calidad, qualityAlpha: 100, speed: 8 });
    if (bytes?.length) return new Blob([new Uint8Array(bytes)], { type: 'image/avif' });
  } catch (causa) {
    throw new Error('No se ha podido codificar la imagen como AVIF.', { cause: causa });
  }
  throw new ErrorMotor(422, 'No se ha podido codificar la imagen como AVIF.');
}

const CABECERA_BMP = 54;

function cabeceraBmp(width: number, height: number, fila: number, ppp: number): Uint8Array<ArrayBuffer> {
  const cabecera = new Uint8Array(CABECERA_BMP);
  const vista = new DataView(cabecera.buffer);
  const longitud = fila * Math.abs(height);
  cabecera.set([0x42, 0x4d]);
  vista.setUint32(2, CABECERA_BMP + longitud, true);
  vista.setUint32(10, CABECERA_BMP, true);
  vista.setUint32(14, 40, true);
  vista.setInt32(18, width, true);
  vista.setInt32(22, height, true);
  vista.setUint16(26, 1, true);
  vista.setUint16(28, 24, true);
  vista.setUint32(34, longitud, true);
  const pixelesPorMetro = Math.round(ppp / .0254);
  vista.setInt32(38, pixelesPorMetro, true);
  vista.setInt32(42, pixelesPorMetro, true);
  return cabecera;
}

/** BMP de 24 bits, con filas BGR alineadas a 4 bytes y alfa sobre blanco. */
export function guardarBmp({ width, height, data, canales = 4 }: DatosRaster, ppp = 96): Blob {
  const fila = Math.ceil(width * 3 / 4) * 4;
  const bytes = new Uint8Array(fila * height);
  for (let y = 0; y < height; y++) {
    let destino = (height - y - 1) * fila;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * canales;
      const alfa = canales === 4 ? data[i + 3] / 255 : 1, blanco = 255 * (1 - alfa);
      bytes[destino++] = Math.round(data[i + 2] * alfa + blanco);
      bytes[destino++] = Math.round(data[i + 1] * alfa + blanco);
      bytes[destino++] = Math.round(data[i] * alfa + blanco);
    }
  }
  return new Blob([cabeceraBmp(width, height, fila, ppp), bytes], { type: 'image/bmp' });
}

export function bmpRgbPorFranjas(ancho: number, alto: number, ppp: number, franjas: Iterable<FranjaRaster>): Blob {
  const filaBmp = Math.ceil(ancho * 3 / 4) * 4;
  // La altura negativa indica que las filas empiezan arriba.
  const partes: BlobPart[] = [cabeceraBmp(ancho, -alto, filaBmp, ppp)];
  for (const { filas, datos, paso } of franjas) {
    const bytes = new Uint8Array(filaBmp * filas);
    for (let y = 0; y < filas; y++) {
      let origen = y * paso, destino = y * filaBmp;
      for (let x = 0; x < ancho; x++, origen += 3) {
        bytes[destino++] = datos[origen + 2];
        bytes[destino++] = datos[origen + 1];
        bytes[destino++] = datos[origen];
      }
    }
    partes.push(new Blob([bytes]));
  }
  return new Blob(partes, { type: 'image/bmp' });
}

function cabeceraTiff(width: number, height: number, canales: number, longitud: number,
                      ppp?: number): Uint8Array<ArrayBuffer> {
  const etiquetas = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, canales, 0],
    [259, 3, 1, 8], [262, 3, 1, 2], [273, 4, 1, 0],
    [277, 3, 1, canales], [278, 4, 1, height], [279, 4, 1, longitud],
    [284, 3, 1, 1],
  ];
  if (ppp !== undefined) etiquetas.push([282, 5, 1, 0], [283, 5, 1, 0], [296, 3, 1, 2]);
  if (canales === 4) etiquetas.push([338, 3, 1, 2]);
  const ifd = 8;
  const profundidad = ifd + 2 + 12 * etiquetas.length + 4;
  const resolucion = profundidad + 2 * canales;
  const pixeles = resolucion + (ppp === undefined ? 0 : 8);
  const offsets = new Map([[258, profundidad], [273, pixeles], [282, resolucion], [283, resolucion]]);
  const cabecera = new Uint8Array(pixeles);
  const vista = new DataView(cabecera.buffer);
  vista.setUint16(0, 0x4949);
  vista.setUint16(2, 42, true);
  vista.setUint32(4, ifd, true);
  vista.setUint16(ifd, etiquetas.length, true);
  etiquetas.forEach(([etiqueta, tipo, cantidad, valor], i) => {
    const offset = ifd + 2 + i * 12;
    vista.setUint16(offset, etiqueta, true);
    vista.setUint16(offset + 2, tipo, true);
    vista.setUint32(offset + 4, cantidad, true);
    vista.setUint32(offset + 8, offsets.get(etiqueta) ?? valor, true);
  });
  for (let i = 0; i < canales; i++) vista.setUint16(profundidad + 2 * i, 8, true);
  if (ppp !== undefined) {
    vista.setUint32(resolucion, ppp, true);
    vista.setUint32(resolucion + 4, 1, true);
  }
  return cabecera;
}

/** TIFF RGB en una tira Deflate. Si hay alfa, se escribe sin premultiplicar. */
export function guardarTiff({ width, height, data, canales = 4 }: DatosRaster, ppp?: number): Blob {
  const comprimido = zlibSync(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return new Blob([cabeceraTiff(width, height, canales, comprimido.length, ppp), new Uint8Array(comprimido)],
    { type: 'image/tiff' });
}

export function tiffRgbPorFranjas(ancho: number, alto: number, ppp: number, franjas: Iterable<FranjaRaster>): Blob {
  const partes: Blob[] = [];
  let longitud = 0;
  const comprimir = new Zlib({ level: 6 }, bloque => {
    if (!bloque.length) return;
    longitud += bloque.length;
    partes.push(new Blob([new Uint8Array(bloque)]));
  });
  const fila = ancho * 3;
  for (const { filas, datos, paso } of franjas) {
    if (paso === fila) comprimir.push(new Uint8Array(datos.buffer, datos.byteOffset, filas * paso));
    else for (let y = 0; y < filas; y++) {
      comprimir.push(new Uint8Array(datos.buffer, datos.byteOffset + y * paso, fila));
    }
  }
  comprimir.push(new Uint8Array(), true);
  return new Blob([cabeceraTiff(ancho, alto, 3, longitud, ppp), ...partes], { type: 'image/tiff' });
}
