import { limpiarEscaneo } from './escaneo';
import type * as MuPDF from 'mupdf';
import { ErrorMotor, type EntradaMotor, type OpcionesMotor, type PeticionMotor, type ResultadoMotor } from './tipos';
import { base, guardarPdf } from './pdf';
import { MAXIMO_PIXELES, MAXIMO_PIXELES_IMAGEN } from './catalogo';
import { comprobarPixeles, validarLoteImagenPdf } from './limites';
import { codificarImagen, formatoImagen, guardarPngGris, type FormatoImagenLocal } from './formatos-imagen';
import { UMBRAL_PALETA_PNG } from './paleta-png';
import { numerosPdf } from './marca';
import type { BloqueTiff, BloquesTiff } from './metadatos-tiff';

const PAGINAS = { a4: [595.28, 841.89], carta: [612, 792] } as const;
const PPP_PREDETERMINADOS = 96;
const LADO_MAXIMO_PT = 2000;

/** Decodifica con la orientación EXIF. MuPDF cubre TIFF cuando el WebView no lo abre. */
export async function lienzo(blob: Blob, m?: typeof MuPDF,
                             esTiff = /image\/(?:tiff|x-tiff)/i.test(blob.type),
                             maximoPixeles = MAXIMO_PIXELES): Promise<OffscreenCanvas> {
  let imagen: ImageBitmap;
  let tiffDecodificado = false;
  try { imagen = await createImageBitmap(blob); }
  catch {
    if (!m || !esTiff) {
      throw new ErrorMotor(422, 'Android no puede leer esta imagen.');
    }
    imagen = await decodificarTiff(m, blob, maximoPixeles);
    tiffDecodificado = true;
  }
  try {
    const ancho = imagen.width, alto = imagen.height;
    comprobarPixeles(ancho, alto, maximoPixeles);
    // createImageBitmap ya respeta EXIF. MuPDF entrega los píxeles TIFF antes del giro.
    let orientacion = 1;
    if (tiffDecodificado) {
      const { geometriaJpegOTiff } = await import('./metadatos-tiff');
      ({ orientacion } = await geometriaJpegOTiff(blob, false));
    }
    return dibujarBitmap(imagen, orientacion);
  } finally { imagen.close(); }
}

function dibujarBitmap(imagen: ImageBitmap, orientacion: number): OffscreenCanvas {
  const { canvas, contexto } = lienzoOrientado(imagen.width, imagen.height, orientacion);
  contexto.drawImage(imagen, 0, 0);
  contexto.resetTransform();
  return canvas;
}

/**
 * El lienzo donde dibujar una imagen de `ancho` × `alto`. Sin memoria para él, el
 * navegador no da ningún error: dibuja en la nada y la imagen sale vacía. Por eso
 * se escribe un punto y se lee antes de usarlo.
 */
function lienzoOrientado(ancho: number, alto: number, orientacion: number):
    { canvas: OffscreenCanvas; contexto: OffscreenCanvasRenderingContext2D } {
  const intercambiar = orientacion >= 5;
  const canvas = new OffscreenCanvas(intercambiar ? alto : ancho, intercambiar ? ancho : alto);
  const contexto = canvas.getContext('2d');
  contexto?.fillRect(0, 0, 1, 1);
  if (contexto?.getImageData(0, 0, 1, 1).data[3] !== 255) {
    throw new ErrorMotor(413, 'No hay memoria para una imagen tan grande. Redúcela o cierra otras aplicaciones.');
  }
  contexto.clearRect(0, 0, 1, 1);
  if (orientacion !== 1) transformarOrientacion(contexto, orientacion, ancho, alto);
  return { canvas, contexto };
}

async function leerCabeceraImagen(blob: Blob): Promise<{ ancho: number; alto: number; jpeg?: true } | undefined> {
  const cabecera = new DataView(await blob.slice(0, 30).arrayBuffer());
  if (cabecera.byteLength < 10) return;
  const firma = cabecera.getUint32(0);
  if (firma === 0x89504e47 && cabecera.byteLength >= 24
      && cabecera.getUint32(4) === 0x0d0a1a0a && cabecera.getUint32(12) === 0x49484452) {
    return { ancho: cabecera.getUint32(16), alto: cabecera.getUint32(20) };
  } else if (firma === 0x47494638 && [0x3761, 0x3961].includes(cabecera.getUint16(4))) {
    return { ancho: cabecera.getUint16(6, true), alto: cabecera.getUint16(8, true) };
  } else if (cabecera.getUint16(0) === 0x424d && cabecera.byteLength >= 26) {
    const dib = cabecera.getUint32(14, true);
    if (dib === 12) return { ancho: cabecera.getUint16(18, true), alto: cabecera.getUint16(20, true) };
    if (dib >= 40) return { ancho: cabecera.getInt32(18, true), alto: Math.abs(cabecera.getInt32(22, true)) };
  } else if (cabecera.getUint16(0) === 0xffd8) {
    for (let offset = 2; offset + 4 <= blob.size;) {
      const segmento = new DataView(await blob.slice(offset, offset + 9).arrayBuffer());
      const marca = segmento.getUint8(1);
      if (segmento.getUint8(0) !== 0xff || marca === 0xda || marca === 0xd9) break;
      if (marca === 0xff) { offset++; continue; }
      if (marca === 1 || (marca >= 0xd0 && marca <= 0xd8)) { offset += 2; continue; }
      const longitud = segmento.getUint16(2);
      if (longitud < 2) break;
      if (segmento.byteLength === 9 && longitud >= 7 && marca >= 0xc0 && marca <= 0xcf
          && ![0xc4, 0xc8, 0xcc].includes(marca)) {
        return { ancho: segmento.getUint16(7), alto: segmento.getUint16(5), jpeg: true };
      }
      offset += 2 + longitud;
    }
  }
  return undefined;
}

function transformarOrientacion(ctx: OffscreenCanvasRenderingContext2D, orientacion: number,
                                     ancho: number, alto: number): void {
  switch (orientacion) {
    case 2: ctx.setTransform(-1, 0, 0, 1, ancho, 0); break;
    case 3: ctx.setTransform(-1, 0, 0, -1, ancho, alto); break;
    case 4: ctx.setTransform(1, 0, 0, -1, 0, alto); break;
    case 5: ctx.setTransform(0, 1, 1, 0, 0, 0); break;
    case 6: ctx.setTransform(0, 1, -1, 0, alto, 0); break;
    case 7: ctx.setTransform(0, -1, -1, 0, alto, ancho); break;
    case 8: ctx.setTransform(0, -1, 1, 0, 0, ancho); break;
  }
}

async function decodificarTiff(m: typeof MuPDF, blob: Blob, maximo: number): Promise<ImageBitmap> {
  try {
    const { leerTiffFlotante } = await import('./tiff-flotante');
    const flotante = await leerTiffFlotante(blob, maximo);
    if (flotante) return await createImageBitmap(flotante);
    const { leerBloquesTiff, vistaTiffClasica, vistasDeBloques } = await import('./metadatos-tiff');
    const bloques = await leerBloquesTiff(blob);
    if (bloques) return await decodificarBloquesTiff(m, bloques, vistasDeBloques(blob, bloques), maximo);
    return await bitmapMuPdf(m, await vistaTiffClasica(blob), maximo);
  } catch (error) {
    if (error instanceof ErrorMotor) throw error;
    throw new ErrorMotor(422, 'No se ha podido abrir el TIFF.', error);
  }
}

/** Sin perfil, los colores de un CMYK se calculan igual que en Flask y que en un JPEG. */
function cmykSinPerfil(origen: Uint8ClampedArray, ancho: number, alto: number, paso: number): ImageData {
  const salida = new ImageData(ancho, alto);
  for (let y = 0, j = 0; y < alto; y++) {
    for (let i = y * paso, fin = i + ancho * 4; i < fin; i += 4, j += 4) {
      const luz = 255 - origen[i + 3];
      for (let canal = 0; canal < 3; canal++) salida.data[j + canal] = (255 - origen[i + canal]) * luz / 255;
      salida.data[j + 3] = 255;
    }
  }
  return salida;
}

async function bitmapMuPdf(m: typeof MuPDF, blob: Blob, maximo: number): Promise<ImageBitmap> {
  const imagen = new m.Image(await blob.arrayBuffer());
  let png: Blob;
  try {
    comprobarPixeles(imagen.getWidth(), imagen.getHeight(), maximo);
    const mapa = imagen.toPixmap();
    try {
      const cmyk = mapa.getNumberOfComponents() === 4 && !mapa.getAlpha() && mapa.getColorSpace()?.getName() === 'DeviceCMYK';
      if (cmyk) return await createImageBitmap(cmykSinPerfil(mapa.getPixels(), mapa.getWidth(), mapa.getHeight(), mapa.getStride()));
      png = new Blob([new Uint8Array(mapa.asPNG())], { type: 'image/png' });
    } finally { mapa.destroy(); }
  } finally { imagen.destroy(); }
  return createImageBitmap(png);
}

/**
 * Lo decodifica MuPDF y se pasa al lienzo por franjas. Entero y por un PNG eran
 * varias copias de 160 MB a la vez: en un WebView de 32 bits tumbaban la aplicación
 * o dejaban la imagen negra, y además tardaba más de un minuto.
 */
async function lienzoJpegGrande(m: typeof MuPDF, blob: Blob, maximo: number): Promise<OffscreenCanvas> {
  const { geometriaJpegOTiff } = await import('./metadatos-tiff');
  const { orientacion } = await geometriaJpegOTiff(blob, true);
  const imagen = new m.Image(await blob.arrayBuffer());
  let mapa: MuPDF.Pixmap;
  try {
    comprobarPixeles(imagen.getWidth(), imagen.getHeight(), maximo);
    mapa = imagen.toPixmap();
  } finally { imagen.destroy(); }
  try {
    const ancho = mapa.getWidth(), alto = mapa.getHeight();
    const { canvas, contexto } = lienzoOrientado(ancho, alto, orientacion);
    const filas = Math.max(1, Math.floor(FRANJA_JPEG / ancho));
    for (let y = 0; y < alto; y += filas) {
      const franja = await franjaDeMapa(m, mapa, y, Math.min(filas, alto - y));
      try { contexto.drawImage(franja, 0, y); }
      finally { franja.close(); }
    }
    contexto.resetTransform();
    return canvas;
  } finally { mapa.destroy(); }
}

/** Píxeles por franja: 8 MB en RGBA. */
const FRANJA_JPEG = 2_000_000;

async function franjaDeMapa(m: typeof MuPDF, mapa: MuPDF.Pixmap, desde: number, filas: number): Promise<ImageBitmap> {
  const ancho = mapa.getWidth(), paso = mapa.getStride(), canales = mapa.getNumberOfComponents();
  const espacio = mapa.getColorSpace(), nombre = espacio?.getName();
  const trozo = () => mapa.getPixels().subarray(desde * paso, (desde + filas) * paso);
  if (nombre === 'DeviceCMYK' && canales === 4) return createImageBitmap(cmykSinPerfil(trozo(), ancho, filas, paso));
  if (nombre === 'DeviceRGB' && canales === 3 || nombre === 'DeviceGray' && canales === 1) {
    const origen = trozo(), salida = new ImageData(ancho, filas);
    for (let y = 0, j = 0; y < filas; y++) {
      for (let i = y * paso, fin = i + ancho * canales; i < fin; i += canales, j += 4) {
        salida.data[j] = origen[i];
        salida.data[j + 1] = origen[canales === 3 ? i + 1 : i];
        salida.data[j + 2] = origen[canales === 3 ? i + 2 : i];
        salida.data[j + 3] = 255;
      }
    }
    return createImageBitmap(salida);
  }
  if (!espacio) throw new ErrorMotor(422, 'No se han podido leer los colores de la imagen.');
  // Con perfil de color, lo interpreta el navegador: la franja va en un PNG que lo lleva.
  const parte = new m.Pixmap(espacio, [0, 0, ancho, filas], false);
  try {
    const pasoParte = parte.getStride(), origen = trozo(), destino = parte.getPixels();
    for (let y = 0; y < filas; y++) destino.set(origen.subarray(y * paso, y * paso + ancho * canales), y * pasoParte);
    return await createImageBitmap(new Blob([new Uint8Array(parte.asPNG())], { type: 'image/png' }));
  } finally { parte.destroy(); }
}

async function decodificarBloquesTiff(m: typeof MuPDF, tiff: BloquesTiff,
                                      vistas: Iterable<BloqueTiff>, maximo: number): Promise<ImageBitmap> {
  comprobarPixeles(tiff.ancho, tiff.alto, maximo);
  comprobarPixeles(tiff.anchoBloque, tiff.altoBloque, maximo);
  const canvas = new OffscreenCanvas(tiff.ancho, tiff.alto);
  const contexto = canvas.getContext('2d')!;
  for (const bloque of vistas) {
    const blob = tiff.salida ? await intercalarPlanosTiff(m, tiff, bloque) : bloque.fuentes[0];
    const imagen = await bitmapMuPdf(m, blob, maximo);
    try { contexto.drawImage(imagen, bloque.x, bloque.y); }
    finally { imagen.close(); }
  }
  return canvas.transferToImageBitmap();
}

export async function intercalarPlanosTiff(m: typeof MuPDF, tiff: BloquesTiff, bloque: BloqueTiff): Promise<Blob> {
  const { archivoDeBloque } = await import('./metadatos-tiff');
  const { ancho, alto, fuentes } = bloque;
  const canales = fuentes.length;
  const muestras = new Uint8Array(ancho * alto * canales);
  for (const [canal, fuente] of fuentes.entries()) {
    const imagen = new m.Image(await fuente.arrayBuffer());
    try {
      const mapa = imagen.toPixmap();
      try {
        if (mapa.getNumberOfComponents() !== 1 || mapa.getWidth() !== ancho || mapa.getHeight() !== alto) {
          throw new ErrorMotor(422, 'Un canal del TIFF tiene dimensiones o componentes incoherentes.');
        }
        const pixeles = mapa.getPixels();
        const paso = mapa.getStride();
        for (let y = 0; y < alto; y++) {
          for (let x = 0; x < ancho; x++) {
            muestras[(y * ancho + x) * canales + canal] = pixeles[y * paso + x];
          }
        }
      } finally { mapa.destroy(); }
    } finally { imagen.destroy(); }
  }
  return archivoDeBloque(tiff.salida!, alto, muestras, tiff.littleEndian);
}

export function liberarLienzo(canvas: OffscreenCanvas): void {
  canvas.width = 0;
  canvas.height = 0;
}

function reducir(original: OffscreenCanvas, factor: number, liberarOriginal = false): OffscreenCanvas {
  if (factor >= 1) return original;
  const canvas = redimensionarLienzo(original, Math.round(original.width * factor), Math.round(original.height * factor));
  if (liberarOriginal) liberarLienzo(original);
  return canvas;
}

function redimensionarLienzo(original: OffscreenCanvas, ancho: number, alto: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(Math.max(1, ancho), Math.max(1, alto));
  const contexto = canvas.getContext('2d')!;
  contexto.imageSmoothingQuality = 'high';
  contexto.drawImage(original, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Elige las mismas dimensiones que Image.thumbnail de Pillow. */
export function miniatura(original: OffscreenCanvas, lado: number): OffscreenCanvas {
  const { width, height } = original;
  if (Math.max(width, height) <= lado) return original;
  const aspecto = width / height;
  const horizontal = width > height;
  const otroLado = horizontal ? lado / aspecto : lado * aspecto;
  const inferior = Math.max(1, Math.floor(otroLado)), superior = Math.ceil(otroLado);
  const error = (n: number) => Math.abs(aspecto - (horizontal ? lado / n : n / lado));
  const ajustado = error(inferior) <= error(superior) ? inferior : superior;
  return redimensionarLienzo(original, horizontal ? lado : ajustado, horizontal ? ajustado : lado);
}

function numero(o: OpcionesMotor, clave: string, defecto: number, min: number, max: number, entero = false): number {
  const entrada = o[clave] === undefined ? defecto : o[clave];
  const valido = typeof entrada === 'number' || typeof entrada === 'boolean'
    || (typeof entrada === 'string' && entrada.trim() && (!entero || /^[+-]?\d+$/.test(entrada.trim())));
  const n = valido ? Number(entrada) : NaN;
  if (!Number.isFinite(n)) throw new ErrorMotor(400, `El valor de «${clave}» no es un número.`);
  return Math.min(max, Math.max(min, entero ? Math.trunc(n) : n));
}

function ladoMaximo(o: OpcionesMotor): number {
  return o['lado_maximo'] ? numero(o, 'lado_maximo', 0, 320, 8000, true) : 0;
}

export function redondear(n: number): number {
  const entero = Math.floor(n);
  return n - entero === .5 ? entero + entero % 2 : Math.round(n);
}

function editar(original: OffscreenCanvas, o: OpcionesMotor, nombre: string): OffscreenCanvas {
  const giro = o['giro'] ?? 0;
  const espejo = o['espejo'] === undefined ? false : o['espejo'];
  if (giro !== 0 && giro !== 90 && giro !== 180 && giro !== 270) {
    throw new ErrorMotor(400, 'El giro sólo puede ser 0, 90, 180 o 270 grados.');
  }
  if (typeof espejo !== 'boolean') throw new ErrorMotor(400, 'El valor de «espejo» debe ser verdadero o falso.');
  let izquierda = 0, arriba = 0, ancho = original.width, alto = original.height;
  const recorte = o['recorte'];
  if (recorte != null) {
    if (typeof recorte !== 'object' || Array.isArray(recorte)) throw new ErrorMotor(400, 'El recorte no es válido.');
    if (Object.keys(recorte).length) {
      const r = recorte as OpcionesMotor;
      const x = numero(r, 'x', 0, 0, 1), y = numero(r, 'y', 0, 0, 1);
      const w = Math.min(numero(r, 'ancho', 1, 0, 1), 1 - x);
      const h = Math.min(numero(r, 'alto', 1, 0, 1), 1 - y);
      if (w <= 0 || h <= 0) throw new ErrorMotor(400, 'El recorte se queda fuera de la imagen.');
      izquierda = redondear(x * ancho);
      arriba = redondear(y * alto);
      ancho = redondear((x + w) * ancho) - izquierda;
      alto = redondear((y + h) * alto) - arriba;
      if (ancho < 8 || alto < 8) throw new ErrorMotor(400, `El recorte de «${nombre}» no llega a 8 píxeles de lado.`);
    }
  }
  let salida = original;
  if (giro || espejo || ancho !== original.width || alto !== original.height) {
    salida = new OffscreenCanvas(giro % 180 ? alto : ancho, giro % 180 ? ancho : alto);
    const ctx = salida.getContext('2d')!;
    ctx.translate(salida.width / 2, salida.height / 2);
    ctx.rotate(giro * Math.PI / 180);
    ctx.scale(espejo ? -1 : 1, 1);
    ctx.drawImage(original, izquierda, arriba, ancho, alto, -ancho / 2, -alto / 2, ancho, alto);
    // El fondo blanco del JPG se pinta después sobre este contexto: girado, dejaba en negro lo transparente.
    ctx.resetTransform();
    liberarLienzo(original);
  }
  const lado = ladoMaximo(o);
  return lado ? reducir(salida, lado / Math.max(salida.width, salida.height), true) : salida;
}

export function tipoOriginal(nombre: string): string {
  const ext = nombre.split('.').at(-1)?.toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'jpe' || ext === 'jfif') return 'JPEG';
  if (ext === 'tif' || ext === 'tiff') return 'TIFF';
  return ext?.toUpperCase() ?? '';
}

export function lienzoDeEntrada(m: typeof MuPDF, entrada: EntradaMotor,
                                maximo = MAXIMO_PIXELES): Promise<OffscreenCanvas> {
  return lienzo(entrada.blob, m, tipoOriginal(entrada.name) === 'TIFF'
    || /image\/(?:tiff|x-tiff)/i.test(entrada.blob.type), maximo);
}

export async function lienzoImagenCompleta(m: typeof MuPDF, archivo: EntradaMotor,
                                          preparada: EntradaMotor | null): Promise<OffscreenCanvas> {
  const maximo = MAXIMO_PIXELES_IMAGEN;
  if (!preparada) {
    const { lienzoHeic } = await import('./heic-local');
    return lienzoHeic(m, archivo.blob, maximo);
  }
  const cabecera = await leerCabeceraImagen(preparada.blob);
  if (cabecera) {
    comprobarPixeles(cabecera.ancho, cabecera.alto, maximo);
    if (cabecera.jpeg && cabecera.ancho * cabecera.alto > MAXIMO_PIXELES) {
      // WebView puede reducir JPEG grandes en la propia decodificación.
      return lienzoJpegGrande(m, preparada.blob, maximo);
    }
  }
  return lienzoDeEntrada(m, preparada, maximo);
}

async function pppPng(blob: Blob): Promise<number> {
  for (let offset = 8; offset + 8 <= blob.size;) {
    const vista = new DataView(await blob.slice(offset, offset + 17).arrayBuffer());
    const longitud = vista.getUint32(0);
    const tipo = vista.getUint32(4);
    if (tipo === 0x49444154 || tipo === 0x49454e44) break; // IDAT / IEND
    if (tipo === 0x70485973 && longitud === 9 && vista.byteLength === 17) { // pHYs
      return vista.getUint8(16) === 1 ? vista.getUint32(8) * .0254 : PPP_PREDETERMINADOS;
    }
    offset += longitud + 12;
  }
  return PPP_PREDETERMINADOS;
}

async function resolucion(entrada: EntradaMotor): Promise<number> {
  const tipo = tipoOriginal(entrada.origen?.name ?? entrada.name);
  let ppp: number;
  if (tipo === 'PNG') ppp = await pppPng(entrada.blob);
  else if (tipo === 'BMP') {
    const vista = new DataView(await entrada.blob.slice(0, 46).arrayBuffer());
    ppp = vista.byteLength >= 46 && vista.getUint32(14, true) >= 40 ? vista.getInt32(38, true) * .0254 : PPP_PREDETERMINADOS;
  } else if (tipo === 'JPEG' || tipo === 'TIFF') {
    const { geometriaJpegOTiff } = await import('./metadatos-tiff');
    const geometria = await geometriaJpegOTiff(entrada.blob, tipo === 'JPEG');
    ppp = geometria.ppp ?? PPP_PREDETERMINADOS;
  } else ppp = PPP_PREDETERMINADOS;
  return ppp >= 50 && ppp <= 1200 ? ppp : PPP_PREDETERMINADOS;
}

async function medidasPagina(canvas: OffscreenCanvas, entrada: EntradaMotor,
                             o: OpcionesMotor): Promise<[number, number, number]> {
  const papel = o['pagina'] ?? 'a4';
  const orientacion = o['orientacion'] ?? 'auto';
  if (orientacion !== 'auto' && orientacion !== 'vertical' && orientacion !== 'horizontal') {
    throw new ErrorMotor(400, 'La orientación no es válida.');
  }
  if (papel === 'ajustada') {
    const ppp = await resolucion(entrada);
    const escala = Math.min(72 / ppp, LADO_MAXIMO_PT / Math.max(canvas.width, canvas.height));
    return [canvas.width * escala, canvas.height * escala, 0];
  }
  if (papel !== 'a4' && papel !== 'carta') throw new ErrorMotor(400, 'El tamaño de página no es válido.');
  const [ancho, alto] = PAGINAS[papel];
  const horizontal = orientacion === 'horizontal' || (orientacion === 'auto' && canvas.width > canvas.height);
  const margen = numero(o, 'margen', 10, 0, 30, true) * 72 / 25.4;
  return horizontal ? [alto, ancho, margen] : [ancho, alto, margen];
}

async function insertarImagen(m: typeof MuPDF, pdf: MuPDF.PDFDocument, canvas: OffscreenCanvas,
                              [ancho, alto, margen]: [number, number, number], calidad: number): Promise<void> {
  const jpeg = await codificarImagen(canvas, formatoImagen('JPEG')!, calidad);
  const imagen = new m.Image(await jpeg.arrayBuffer());
  try {
    const escala = Math.min((ancho - 2 * margen) / canvas.width, (alto - 2 * margen) / canvas.height);
    const w = canvas.width * escala, h = canvas.height * escala;
    const ref = pdf.addImage(imagen);
    try {
      const matriz = numerosPdf([w, 0, 0, h, (ancho - w) / 2, (alto - h) / 2]);
      const pagina = pdf.addPage([0, 0, ancho, alto], 0, { XObject: { Im: ref } }, `q ${matriz} cm /Im Do Q`);
      try { pdf.insertPage(-1, pagina); } finally { pagina.destroy(); }
    } finally { ref.destroy(); }
  } finally { imagen.destroy(); }
}

async function hastaTamano(canvas: OffscreenCanvas, formato: FormatoImagenLocal, objetivo: number): Promise<Blob> {
  let menor: Blob | undefined;
  async function probar(calidad: number, escala = 1): Promise<Blob> {
    const candidata = reducir(canvas, escala);
    try {
      const blob = await codificarImagen(candidata, formato, calidad);
      if (!menor || blob.size < menor.size) menor = blob;
      return blob;
    } finally {
      if (candidata !== canvas) liberarLienzo(candidata);
    }
  }
  const inicial = await probar(formato.calidad ? 60 : 95);
  if (inicial.size <= objetivo) {
    if (!formato.calidad) return inicial;
    let mejor = inicial, inferior = 13, superior = 19; // calidad 65 a 95, de cinco en cinco
    while (inferior <= superior) {
      const medio = Math.floor((inferior + superior) / 2);
      const candidato = await probar(medio * 5);
      if (candidato.size <= objetivo) { mejor = candidato; inferior = medio + 1; }
      else superior = medio - 1;
    }
    return mejor;
  }
  const calidadAlReducir = formato.id === 'PNG' ? UMBRAL_PALETA_PNG - 1 : 75;
  if (formato.id === 'PNG') {
    const indexado = await probar(calidadAlReducir);
    if (indexado.size <= objetivo) return indexado;
  }
  let inferior = .1, superior = 1;
  let mejor = await probar(calidadAlReducir, inferior);
  if (mejor.size > objetivo) return menor!;
  for (let vuelta = 0; vuelta < 6; vuelta++) {
    const escala = (inferior + superior) / 2;
    const candidato = await probar(calidadAlReducir, escala);
    if (candidato.size <= objetivo) { mejor = candidato; inferior = escala; }
    else superior = escala;
  }
  return mejor;
}

export async function ejecutarImagen(m: typeof MuPDF, { slug, archivos, opciones: o, indicesHeic }: PeticionMotor,
                                     avance: (hechos: number, total: number) => void,
                                     solicitarHeic: (indice: number) => Promise<EntradaMotor | null>): Promise<ResultadoMotor> {
  if (!archivos.length) throw new ErrorMotor(400, 'Elige una imagen.');
  if (slug === 'imagen-a-pdf') validarLoteImagenPdf(archivos.length);
  const resultado: ResultadoMotor = { archivos: [] };
  const pdf = slug === 'imagen-a-pdf' ? new m.PDFDocument() : null;
  const comprimiendo = slug === 'comprimir-imagen';
  const objetivo = comprimiendo ? Math.trunc(numero(o, 'objetivo_kb', 0, 0, 100 * 1024) * 1024) : 0;
  const noAlcanzadas: string[] = [];
  try {
    for (const [i, archivo] of archivos.entries()) {
      const heic = indicesHeic?.includes(i) ?? false;
      const preparada = heic ? await solicitarHeic(i) : archivo;
      const entrada = preparada ?? archivo;
      const origen = entrada.origen?.name ?? entrada.name;
      const original = tipoOriginal(origen);
      if (original === 'PDF') throw new ErrorMotor(400, `«${origen}» es un PDF, elige una imagen.`);
      let canvas = await lienzoImagenCompleta(m, archivo, preparada).catch(error => {
        if (!(error instanceof ErrorMotor) || error.estado !== 422) throw error;
        throw new ErrorMotor(422, `No se ha podido leer "${origen}". ${error.message}`, error.cause);
      });
      try {
        if (slug === 'editar-imagen/previsualizar') {
          const { width: ancho, height: alto } = canvas;
          const vista = miniatura(canvas, 700);
          if (vista !== canvas) liberarLienzo(canvas);
          canvas = vista;
          resultado.datos = { ancho, alto };
          resultado.archivos.push({ name: 'vista.png', blob: await canvas.convertToBlob({ type: 'image/png' }) });
          break;
        }
        if (slug === 'efecto-escaner' || slug === 'efecto-escaner/previsualizar') {
          const previa = slug.endsWith('/previsualizar');
          if (previa) canvas = reducir(canvas, 700 / canvas.width, true);
          const ctx = canvas.getContext('2d')!, datos = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const modo = String(o['modo'] ?? 'blanco-y-negro');
          const intensidad = numero(o, 'intensidad', 50, 0, 100, true);
          limpiarEscaneo(datos.data, canvas.width, canvas.height, modo, intensidad, datos.data);
          const formato = formatoImagen(previa || modo === 'color' ? 'JPEG' : 'PNG')!;
          let blob: Blob;
          if (formato.id === 'PNG') {
            liberarLienzo(canvas);
            blob = guardarPngGris(datos);
          } else {
            ctx.putImageData(datos, 0, 0);
            blob = await codificarImagen(canvas, formato, previa ? 85 : 90);
          }
          resultado.archivos.push({ name: `${base(origen)}-escaneado${formato.extension}`, blob });
          avance(i + 1, archivos.length);
          if (previa) break;
          continue;
        }
        if (pdf) {
          await insertarImagen(m, pdf, canvas, await medidasPagina(canvas, entrada, o), numero(o, 'calidad', 85, 20, 100, true));
        } else if (slug === 'convertir-imagen') {
          const formato = formatoImagen(o['formato'] === undefined ? 'JPEG' : o['formato']);
          if (!formato) throw new ErrorMotor(400, 'Elige un formato válido.');
          const calidad = numero(o, 'calidad', 85, 20, 100, true);
          let salida: Blob;
          if (formato.id === 'PDF') {
            const documento = new m.PDFDocument();
            try {
              await insertarImagen(m, documento, canvas, [canvas.width, canvas.height, 0], calidad);
              salida = guardarPdf(documento);
            } finally { documento.destroy(); }
          } else salida = await codificarImagen(canvas, formato, calidad);
          resultado.archivos.push({ name: `${base(origen)}${formato.extension}`, blob: salida });
        } else if (slug === 'editar-imagen') {
          const formato = formatoImagen(heic ? 'JPEG' : original === 'GIF' ? 'PNG' : original) ?? formatoImagen('PNG')!;
          canvas = editar(canvas, o, origen);
          const calidad = numero(o, 'calidad', 90, 20, 100, true);
          resultado.archivos.push({ name: `${base(origen)}-editada${formato.extension}`,
            blob: await codificarImagen(canvas, formato, calidad) });
        } else {
          const formato = formatoImagen(original === 'GIF' ? 'PNG'
            : ['PNG', 'WEBP', 'AVIF'].includes(original) ? original : 'JPEG')!;
          let salida: Blob;
          if (!objetivo) {
            const lado = ladoMaximo(o);
            if (lado) canvas = reducir(canvas, lado / Math.max(canvas.width, canvas.height), true);
            salida = await codificarImagen(canvas, formato, numero(o, 'calidad', 75, 20, 95, true));
          } else if (!heic && entrada.blob.size <= objetivo && formato.id === original) {
            salida = entrada.blob;
          } else salida = await hastaTamano(canvas, formato, objetivo);
          if (objetivo && salida.size > objetivo) noAlcanzadas.push(origen);
          resultado.archivos.push({ name: `${base(origen)}-comprimida${formato.extension}`, blob: salida });
        }
        avance(i + 1, archivos.length);
      } finally { liberarLienzo(canvas); }
    }
    if (pdf) resultado.archivos.push({ name: archivos.length === 1
      ? `${base(archivos[0].origen?.name ?? archivos[0].name)}.pdf` : 'imagenes.pdf',
      blob: guardarPdf(pdf) });
  } finally { pdf?.destroy(); }
  if (comprimiendo) resultado.resumen = {
    antes: archivos.reduce((suma, a) => suma + (a.origen?.size ?? a.blob.size), 0),
    despues: resultado.archivos.reduce((suma, a) => suma + a.blob.size, 0),
  };
  if (objetivo) resultado.objetivo = { bytes: objetivo, logrado: noAlcanzadas.length === 0, no_alcanzadas: noAlcanzadas };
  return resultado;
}
