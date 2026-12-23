import type * as MuPDF from 'mupdf';
import { abrirPdf, base } from './pdf';
import { markdownEstructurado } from './estructura-pdf';
import { capitulosEpub, construirEpub } from './epub-paquete';
import { estructuraParaEpub } from './ilustraciones-epub';
import { CUOTA_LOCAL, MAXIMO_PIXELES } from './catalogo';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

const ANCHO_PORTADA = 1200;
const MAXIMO_METADATO = 300;
const ESCANEADO = 'Este PDF no tiene texto: es un escaneado, y lo que parecen letras son una imagen. Pásalo antes por «PDF con OCR» y vuelve aquí.';

function metadato(valor: unknown, campo: string): string {
  if (valor == null) return '';
  if (typeof valor !== 'string') throw new ErrorMotor(400, `El campo «${campo}» no es válido.`);
  return [...valor.trim().replace(/\s+/g, ' ')].slice(0, MAXIMO_METADATO).join('');
}

function tieneTexto(doc: MuPDF.PDFDocument): boolean {
  for (let i = 0; i < doc.countPages(); i++) {
    const pagina = doc.loadPage(i);
    try {
      const texto = pagina.toStructuredText('');
      try { if (texto.asText().trim()) return true; }
      finally { texto.destroy(); }
    } finally { pagina.destroy(); }
  }
  return false;
}

function portadaJpeg(m: typeof MuPDF, doc: MuPDF.PDFDocument): Uint8Array<ArrayBuffer> {
  const pagina = doc.loadPage(0);
  try {
    const [x0, y0, x1, y1] = pagina.getBounds();
    const escala = ANCHO_PORTADA / Math.max(x1 - x0, 1);
    if ((x1 - x0) * (y1 - y0) * escala ** 2 > MAXIMO_PIXELES) {
      throw new ErrorMotor(413, 'La portada supera 20 megapíxeles.');
    }
    const pix = pagina.toPixmap(m.Matrix.scale(escala, escala), m.ColorSpace.DeviceRGB, false);
    try { return new Uint8Array(pix.asJPEG(85)); }
    finally { pix.destroy(); }
  } finally { pagina.destroy(); }
}

export async function pdfEpub(m: typeof MuPDF, peticion: PeticionMotor,
                              avance: (n: number, total: number) => void): Promise<ResultadoMotor> {
  const { archivos: [entrada], slug, opciones } = peticion;
  if (!entrada) throw new ErrorMotor(400, 'Selecciona un PDF.');
  if (!/\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, `«${entrada.name}» no es un PDF.`);
  const doc = await abrirPdf(m, entrada);
  try {
    const total = doc.countPages();
    if (!total) throw new ErrorMotor(422, `«${entrada.name}» no tiene páginas.`);
    const nombre = base(entrada.name);
    const tituloDetectado = doc.getMetaData('info:Title')?.trim() || nombre.replace(/[_-]/g, ' ').trim().replace(/\s+/g, ' ') || 'Sin título';
    if (slug.endsWith('/inspeccionar')) {
      return { archivos: [], datos: { titulo: tituloDetectado, autor: doc.getMetaData('info:Author')?.trim() ?? '',
        paginas: total, con_texto: tieneTexto(doc) } };
    }

    const titulo = metadato(opciones['titulo'], 'titulo') || tituloDetectado;
    const autor = metadato(opciones['autor'], 'autor');
    const portada = opciones['portada'] === undefined ? true : opciones['portada'];
    if (typeof portada !== 'boolean') throw new ErrorMotor(400, 'La opción de portada no es válida.');
    const paginas = estructuraParaEpub(m, doc, avance);
    if (!paginas.some(pagina => pagina.lineas.length)) throw new ErrorMotor(422, ESCANEADO);
    const { texto, imagenes } = markdownEstructurado(paginas);
    const capitulos = capitulosEpub(texto, titulo);
    if (!capitulos.length) throw new ErrorMotor(422, ESCANEADO);
    const datos = construirEpub(titulo, autor, capitulos, imagenes, portada ? portadaJpeg(m, doc) : undefined);
    if (datos.byteLength > CUOTA_LOCAL) throw new ErrorMotor(413, 'El EPUB supera 250 MB.');
    return { archivos: [{ name: `${nombre}.epub`, blob: new Blob([datos], { type: 'application/epub+zip' }) }] };
  } finally { doc.destroy(); }
}
