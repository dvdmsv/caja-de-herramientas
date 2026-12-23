import type * as MuPDF from 'mupdf';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';
import { abrirPdf, guardarPdf, base } from './pdf';
import { MAXIMO_PIXELES, CUOTA_LOCAL, PASOS_COMPRESION_PDF as pasos } from './catalogo';
import { recorrerImagenes } from './imagenes-pdf';

type Ajuste = readonly [calidad: number, ladoMaximo: number];
const niveles: Record<string, Ajuste | null> = { ninguno: null, suave: [85, 2200], media: [70, 1600], fuerte: [45, 1100] };
const MINIMO_BYTES = 20 * 1024;
const MINIMO_LADO = 80;

function mascarasReferenciadas(doc: MuPDF.PDFDocument): Set<number> {
  const mascaras = new Set<number>();
  for (let i = 1; i < doc.countObjects(); i++) {
    const objeto = doc.newIndirect(i);
    try {
      if (!objeto.isDictionary()) continue;
      for (const clave of ['SMask', 'Mask']) {
        const mascara = objeto.get(clave);
        try { if (mascara.isIndirect()) mascaras.add(mascara.asIndirect()); }
        finally { mascara.destroy(); }
      }
    } finally { objeto.destroy(); }
  }
  return mascaras;
}

function tieneMascara(imagen: MuPDF.PDFObject): boolean {
  const alfa = imagen.get('SMaskInData'), stencil = imagen.get('ImageMask');
  try {
    if (alfa.asNumber() !== 0 || stencil.asBoolean()) return true;
    return ['SMask', 'Mask'].some(clave => {
      const mascara = imagen.get(clave);
      try { return !mascara.isNull() && mascara.asName() !== 'None'; }
      finally { mascara.destroy(); }
    });
  } finally { alfa.destroy(); stencil.destroy(); }
}

function jpegCoincide(m: typeof MuPDF, datos: MuPDF.Buffer, ancho: number, alto: number): boolean {
  const cabecera = new m.Image(datos);
  try { return cabecera.getWidth() === ancho && cabecera.getHeight() === alto; }
  finally { cabecera.destroy(); }
}

function recomprimir(m: typeof MuPDF, doc: MuPDF.PDFDocument, obj: MuPDF.PDFObject, ajuste: Ajuste) {
  const w = obj.get('Width'), h = obj.get('Height'), filtro = obj.get('Filter'), color = obj.get('ColorSpace');
  try {
    const ancho = w.asNumber(), alto = h.asNumber();
    if (Math.min(ancho, alto) < MINIMO_LADO) return;
    const grande = ancho * alto > MAXIMO_PIXELES;
    const codec = filtro.asName();
    const esJpeg = codec === 'DCTDecode' || codec === 'DCT';
    const escala = Math.min(1, ajuste[1] / Math.max(ancho, alto));
    if (grande) {
      // DCT y Flate pueden reducir durante la lectura de la imagen.
      if (!esJpeg && codec !== 'FlateDecode' && codec !== 'Fl') return;
      const divisor = escala <= 1 / 8 ? 8 : escala <= 1 / 4 ? 4 : escala <= 1 / 2 ? 2 : 1;
      if (Math.ceil(ancho / divisor) * Math.ceil(alto / divisor) > MAXIMO_PIXELES) return;
    }
    const bruto = obj.readRawStream();
    try {
      if (bruto.length < MINIMO_BYTES || (grande && esJpeg && !jpegCoincide(m, bruto, ancho, alto))) return;
      const imagen = doc.loadImage(obj);
      try {
        const mascara = imagen.getMask();
        if (mascara) { mascara.destroy(); return; }
        const anchura = Math.max(1, Math.round(ancho * escala)), altura = Math.max(1, Math.round(alto * escala));
        const gris = color.asName() === 'DeviceGray';
        const pix = new m.Pixmap(gris ? m.ColorSpace.DeviceGray : m.ColorSpace.DeviceRGB,
          [0, 0, anchura, altura], false);
        try {
          pix.clear(255);
          const dispositivo = new m.DrawDevice(m.Matrix.identity, pix);
          try {
            // Entrega el tamaño final al descodificador y aplica /Decode antes
            // de sustituir el recurso original por el JPEG nuevo.
            dispositivo.fillImage(imagen, m.Matrix.scale(anchura, altura), 1);
            dispositivo.close();
          } finally { dispositivo.destroy(); }
          const jpeg = pix.asJPEG(ajuste[0]);
          if (jpeg.length < bruto.length) {
            return { jpeg: jpeg.slice(), ancho: anchura, alto: altura, color: gris ? 'DeviceGray' : 'DeviceRGB' };
          }
        } finally { pix.destroy(); }
      } finally {
        imagen.destroy();
        if (grande) m.emptyStore();
      }
    } finally { bruto.destroy(); }
  } finally { w.destroy(); h.destroy(); filtro.destroy(); color.destroy(); }
  return undefined;
}

function recomprimirImagenes(m: typeof MuPDF, doc: MuPDF.PDFDocument, ajuste: Ajuste,
                             avance: (n: number, total: number) => void): void {
  const mascaras = mascarasReferenciadas(doc);
  recorrerImagenes(doc, obj => {
    if (mascaras.has(obj.asIndirect()) || !obj.isStream() || tieneMascara(obj)) return;
    let candidata: ReturnType<typeof recomprimir>;
    try { candidata = recomprimir(m, doc, obj, ajuste); }
    catch (error) {
      if (error instanceof Error && /malloc|realloc|out of memory|cannot allocate/i.test(error.message)) {
        throw new ErrorMotor(413, 'No hay memoria suficiente para recomprimir una imagen del PDF.');
      }
      return; // Conserva los bytes de una imagen que el motor no pueda leer.
    }
    if (!candidata) return;
    obj.writeRawStream(candidata.jpeg);
    obj.put('Width', candidata.ancho);
    obj.put('Height', candidata.alto);
    obj.put('BitsPerComponent', 8);
    obj.put('ColorSpace', candidata.color);
    obj.put('Filter', 'DCTDecode');
    obj.delete('Decode');
    obj.delete('DecodeParms');
  }, avance);
}

/** Compresión local. LocalService añade la linearización mediante el puente qpdf. */
export async function comprimirPdf(m: typeof MuPDF, peticion: PeticionMotor,
                                   avance: (n: number, total: number) => void): Promise<ResultadoMotor> {
  const [entrada] = peticion.archivos;
  if (!entrada || !/\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, 'Selecciona un PDF.');
  const opciones = peticion.opciones;
  const nivel = opciones['nivel'] === undefined ? 'media' : opciones['nivel'];
  const objetivo = opciones['objetivo_mb'] === undefined ? 0 : opciones['objetivo_mb'];
  if (typeof nivel !== 'string' || !Object.hasOwn(niveles, nivel)) {
    throw new ErrorMotor(400, 'El nivel de compresión no es válido.');
  }
  if ((typeof objetivo !== 'number' && typeof objetivo !== 'boolean'
      && (typeof objetivo !== 'string' || !objetivo.trim())) || !Number.isFinite(Number(objetivo))
      || Number(objetivo) < 0 || Number(objetivo) > 1000) {
    throw new ErrorMotor(400, 'El tamaño objetivo no es válido.');
  }
  if (opciones['web'] !== undefined && typeof opciones['web'] !== 'boolean') {
    throw new ErrorMotor(400, 'La opción web no es válida.');
  }
  if (opciones['web']) throw new ErrorMotor(503, 'La optimización para web requiere el puente qpdf.');

  // También se valida cuando el original ya cabe y se va a devolver intacto.
  const validar = await abrirPdf(m, entrada);
  validar.destroy();
  const pasada = async (ajuste: Ajuste | null): Promise<Blob> => {
    const doc = await abrirPdf(m, entrada);
    try {
      if (ajuste) recomprimirImagenes(m, doc, ajuste, avance);
      const blob = guardarPdf(doc, {
        encrypt: 'keep', 'compress-images': true, 'compress-fonts': true, 'regenerate-id': false,
      });
      if (blob.size > CUOTA_LOCAL) throw new ErrorMotor(413, 'El resultado supera 250 MB.');
      return blob;
    } finally { doc.destroy(); }
  };
  const nombre = base(entrada.name) + '-comprimido.pdf';
  if (peticion.slug.endsWith('/paso')) {
    const paso = opciones['paso'];
    if (paso !== undefined && (typeof paso !== 'number' || !Number.isInteger(paso) || paso < 0 || paso >= pasos.length)) {
      throw new ErrorMotor(400, 'El paso de compresión no es válido.');
    }
    // El servicio mide el peso después de linearizar; recibe siempre la pasada.
    return { archivos: [{ name: nombre, blob: await pasada(paso === undefined ? niveles[nivel] : pasos[paso]) }] };
  }
  const minimo = peticion.slug.endsWith('/minimo');
  const objetivoMb = Number(objetivo);
  const porTamano = objetivoMb > 0;
  const bytes = Math.floor(objetivoMb * 1024 * 1024);
  let blob = entrada.blob;
  if (minimo || porTamano) {
    if (minimo || blob.size > bytes) {
      for (const [indice, ajuste] of pasos.entries()) {
        const candidato = await pasada(ajuste);
        if (candidato.size < blob.size) blob = candidato;
        avance(indice + 1, pasos.length);
        if (!minimo && candidato.size <= bytes) break;
      }
    }
  } else {
    const candidato = await pasada(niveles[nivel]);
    if (candidato.size < blob.size) blob = candidato;
  }
  if (minimo) return { archivos: [], datos: { minimo: blob.size, original: entrada.blob.size } };
  return {
    archivos: [{ name: nombre, blob }], resumen: { antes: entrada.blob.size, despues: blob.size },
    ...(porTamano ? { objetivo: { bytes, logrado: blob.size <= bytes } } : {}),
  };
}
