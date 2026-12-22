import type * as MuPDF from 'mupdf';
import type { Coincidencia } from './patrones-python';
import { ErrorMotor } from './tipos';

/** Datos personales que no están en ninguna página. Es `datos_del_documento.py` en Flask. */
const BORRADO = '[borrado]';
const CAMPOS = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer'];

type Buscar = (texto: string) => Coincidencia[];

function sinDatos(texto: string, buscar: Buscar): string {
  let salida = '', desde = 0;
  for (const { inicio, fin } of buscar(texto)) {
    salida += texto.slice(desde, inicio) + BORRADO;
    desde = fin;
  }
  return salida + texto.slice(desde);
}

/** Recorre los títulos del índice. Una lista en bucle no se recorre dos veces. */
function recorrerIndice(doc: MuPDF.PDFDocument, visitar: (marcador: MuPDF.PDFObject) => void): void {
  const vistos = new Set<number>();
  const trailer = doc.getTrailer();
  const pendientes = [trailer.get('Root', 'Outlines', 'First')];
  trailer.destroy();
  while (pendientes.length) {
    const marcador = pendientes.pop()!;
    try {
      const numero = marcador.isIndirect() ? marcador.asIndirect() : 0;
      if (!marcador.isDictionary() || vistos.has(numero)) continue;
      vistos.add(numero);
      visitar(marcador);
      pendientes.push(marcador.get('Next'), marcador.get('First'));
    } finally { marcador.destroy(); }
  }
}

function xmp(doc: MuPDF.PDFDocument): string {
  const trailer = doc.getTrailer(), flujo = trailer.get('Root', 'Metadata');
  try {
    if (!flujo.isStream()) return '';
    const bytes = flujo.readStream();
    try { return bytes.asString(); }
    finally { bytes.destroy(); }
  } finally { flujo.destroy(); trailer.destroy(); }
}

const metadatos = (doc: MuPDF.PDFDocument, buscar: Buscar) => CAMPOS.map(clave => ({ clave: `info:${clave}`,
  texto: doc.getMetaData(`info:${clave}`) ?? '' })).filter(({ texto }) => texto && buscar(texto).length);

/** En qué sitios fuera de las páginas aparece algo de lo que se busca. */
export function dondeEnElDocumento(doc: MuPDF.PDFDocument, buscar: Buscar): string[] {
  const lugares: string[] = [];
  if (metadatos(doc, buscar).length || buscar(xmp(doc)).length) lugares.push('metadatos');
  let enIndice = false;
  recorrerIndice(doc, marcador => {
    const titulo = marcador.get('Title');
    try { enIndice ||= titulo.isString() && buscar(titulo.asString()).length > 0; }
    finally { titulo.destroy(); }
  });
  if (enIndice) lugares.push('índice');
  return lugares;
}

export function borrarDelDocumento(doc: MuPDF.PDFDocument, buscar: Buscar): void {
  for (const { clave, texto } of metadatos(doc, buscar)) doc.setMetaData(clave, sinDatos(texto, buscar));
  if (buscar(xmp(doc)).length) {
    // Es XML y repite lo de arriba: recortarlo a trozos puede dejarlo roto.
    const trailer = doc.getTrailer(), raiz = trailer.get('Root');
    try { raiz.delete('Metadata'); }
    finally { raiz.destroy(); trailer.destroy(); }
  }
  recorrerIndice(doc, marcador => {
    const titulo = marcador.get('Title');
    try {
      if (!titulo.isString()) return;
      const texto = titulo.asString(), limpio = sinDatos(texto, buscar);
      if (limpio !== texto) marcador.put('Title', doc.newString(limpio));
    } finally { titulo.destroy(); }
  });
  if (dondeEnElDocumento(doc, buscar).length) {
    throw new ErrorMotor(422, 'No se han podido borrar los datos del título o del índice. No se ha guardado la copia.');
  }
}

/** Lo que lleva el PDF y no se mira, igual que `sin_revisar` en `datos_del_documento.py`. */
export function sinRevisar(doc: MuPDF.PDFDocument): { adjuntos: string[]; firmas: number } {
  const adjuntos = new Set<string>();
  const anadir = (archivo: MuPDF.PDFObject, reserva: string) => {
    const nombre = [archivo.get('UF'), archivo.get('F')].find(valor => valor.isString())?.asString();
    adjuntos.add(nombre || reserva);
  };
  for (const [nombre, archivo] of Object.entries(doc.getEmbeddedFiles())) anadir(archivo, nombre);
  for (let n = 0; n < doc.countPages(); n++) {
    const anotaciones = doc.findPage(n).get('Annots');
    for (let i = 0; i < anotaciones.length; i++) {
      const anotacion = anotaciones.get(i);
      if (String(anotacion.get('Subtype')) === '/FileAttachment') anadir(anotacion.get('FS'), 'archivo sin nombre');
    }
  }
  let firmas = 0;
  for (let n = 1; n < doc.countObjects(); n++) {
    const objeto = doc.newIndirect(n);
    if (objeto.get('ByteRange').isArray() && String(objeto.get('SubFilter')) !== '/ETSI.RFC3161') firmas++;
  }
  return { adjuntos: [...adjuntos], firmas };
}
