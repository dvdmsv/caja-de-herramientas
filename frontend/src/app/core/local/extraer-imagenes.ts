import type * as MuPDF from 'mupdf';
import { ErrorMotor, type EntradaMotor, type OpcionesMotor } from './tipos';
import { CUOTA_LOCAL, MAXIMO_PIXELES } from './catalogo';
import { imagenesDelPdf, originalComprimido, tieneMascara } from './imagenes-pdf';
import { pngPorFranjas } from './paleta-png';
import { codificarLienzoPorFranjas, franjasDePagina, MAXIMO_PIXELES_POR_FRANJAS } from './raster-pdf';
import { formatoImagen } from './formatos-imagen';

type Formato = 'original' | 'PNG' | 'JPEG';
interface ImagenExtraida { ext: string; blob: Blob }
const MAXIMO_IMAGENES = 300;
const JPEG = formatoImagen('JPEG')!;

async function convertirImagen(m: typeof MuPDF, doc: MuPDF.PDFDocument, obj: MuPDF.PDFObject, recursos: MuPDF.PDFObject,
                               ancho: number, alto: number, formato: Formato): Promise<ImagenExtraida> {
  const png = formato !== 'JPEG';
  if (ancho * alto > MAXIMO_PIXELES_POR_FRANJAS) throw new ErrorMotor(413, 'Una imagen supera 40 megapíxeles.');
  const espacios = recursos.get('ColorSpace');
  const color = obj.get('ColorSpace');
  const alias = color.isName() && espacios.isDictionary() ? espacios.get(color.asName()) : undefined;
  const resolverAlias = alias && !alias.isNull();
  const numero = doc.countPages();
  let referencia: MuPDF.PDFObject | undefined;
  let pagina: MuPDF.PDFPage | undefined;
  let pix: MuPDF.Pixmap | undefined;
  let insertada = false;
  try {
    // Resuelve la paleta nombrada antes de que MuPDF cargue el XObject por su referencia.
    if (resolverAlias) obj.put('ColorSpace', alias);
    referencia = doc.addPage([0, 0, ancho, alto], 0, { XObject: { Im: obj }, ColorSpace: espacios },
      `q ${ancho} 0 0 ${alto} 0 0 cm /Im Do Q`);
    doc.insertPage(numero, referencia);
    insertada = true;
    pagina = doc.loadPage(numero);
    if (ancho * alto > MAXIMO_PIXELES) {
      const franjas = franjasDePagina(m, pagina, m.Matrix.identity, [0, 0, ancho, alto], png);
      if (png) return { ext: 'png', blob: pngPorFranjas(ancho, alto, 96, franjas, 4) };
      return { ext: 'jpg', blob: await codificarLienzoPorFranjas(ancho, alto, 96, JPEG, 90, franjas) };
    }
    pix = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, png, false);
    const datos = new Uint8Array(png ? pix.asPNG() : pix.asJPEG(90));
    return png ? { ext: 'png', blob: new Blob([datos], { type: 'image/png' }) }
      : { ext: 'jpg', blob: new Blob([datos], { type: 'image/jpeg' }) };
  } finally {
    pix?.destroy(); pagina?.destroy(); referencia?.destroy();
    if (resolverAlias) obj.put('ColorSpace', color);
    alias?.destroy(); color.destroy(); espacios.destroy();
    if (insertada) doc.deletePage(numero);
  }
}

/** Recorre recursos de páginas y formularios XObject sin duplicar imágenes compartidas. */
export async function extraerImagenes(m: typeof MuPDF, entrada: EntradaMotor | undefined,
                                      opciones: OpcionesMotor, avance: (hechos: number, total: number) => void): Promise<EntradaMotor[]> {
  if (!entrada) throw new ErrorMotor(400, 'Selecciona un PDF.');
  const formato = opciones['formato'] === undefined ? 'original' : opciones['formato'];
  if (formato !== 'original' && formato !== 'PNG' && formato !== 'JPEG') throw new ErrorMotor(400, 'Elige formato original, PNG o JPG.');
  const valor = opciones['lado_minimo'] === undefined ? 100 : opciones['lado_minimo'];
  if ((typeof valor !== 'number' && typeof valor !== 'boolean' && (typeof valor !== 'string' || !/^[+-]?\d+$/.test(valor.trim())))
      || !Number.isFinite(Number(valor))) throw new ErrorMotor(400, 'El tamaño mínimo debe ser un número entero.');
  const minimo = Math.max(0, Math.min(2000, Math.trunc(Number(valor))));
  const { name: nombre, blob } = entrada;
  if (!/\.pdf$/i.test(nombre)) throw new ErrorMotor(400, `"${nombre}" no es un PDF.`);
  const datos = await blob.arrayBuffer();
  let doc: MuPDF.PDFDocument;
  try { doc = new m.PDFDocument(datos); }
  catch (error) { throw new ErrorMotor(422, `No se ha podido abrir "${nombre}".`, error); }
  try {
    if (doc.needsPassword()) throw new ErrorMotor(422, `"${nombre}" está protegido con contraseña. Quítasela primero.`);
    return await extraerRecursos(m, doc, nombre, formato, minimo, avance);
  } finally { doc.destroy(); }
}

async function extraerRecursos(m: typeof MuPDF, doc: MuPDF.PDFDocument, nombre: string, formato: Formato, minimo: number,
                               avance: (hechos: number, total: number) => void): Promise<EntradaMotor[]> {
  const extraidas: ImagenExtraida[] = [];
  let bytes = 0;

  for (const { imagen: obj, recursos } of imagenesDelPdf(doc, avance)) {
    const w = obj.get('Width'), h = obj.get('Height');
    const ancho = w.asNumber(), alto = h.asNumber();
    w.destroy(); h.destroy();
    if (ancho <= 0 || alto <= 0 || Math.min(ancho, alto) < minimo) continue;
    let imagen: ImagenExtraida;
    try {
      const original = formato === 'original' && !tieneMascara(obj) ? originalComprimido(m, obj) : undefined;
      imagen = original ? { ext: original.ext, blob: new Blob([original.datos], { type: original.tipo }) }
        : await convertirImagen(m, doc, obj, recursos, ancho, alto, formato);
    } catch (error) {
      if (error instanceof ErrorMotor) throw error;
      // Una imagen dañada no debe impedir la extracción del resto del documento.
      continue;
    }
    bytes += imagen.blob.size;
    if (bytes > CUOTA_LOCAL) throw new ErrorMotor(413, 'Las imágenes extraídas superan 250 MB.');
    extraidas.push(imagen);
    if (extraidas.length >= MAXIMO_IMAGENES) break;
  }
  if (!extraidas.length) throw new ErrorMotor(422, 'No se ha encontrado ninguna imagen de ese tamaño. Prueba a bajar el tamaño mínimo.');
  const ancho = String(extraidas.length).length, base = nombre.replace(/\.[^.]+$/, '');
  return extraidas.map(({ ext, blob }, i) => ({ name: `${base}-imagen-${String(i + 1).padStart(ancho, '0')}.${ext}`, blob }));
}
