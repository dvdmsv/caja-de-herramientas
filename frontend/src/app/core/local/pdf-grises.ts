import type * as MuPDF from 'mupdf';
import { abrirPdf, guardarPdf } from './pdf';
import { ErrorMotor, type EntradaMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

type Medida = [number, number];
type Apariencia = { flujo: MuPDF.PDFObject; recursos: MuPDF.PDFObject; caja: MuPDF.Rect; escala: number; medida: Medida };
const NUMERO = '[+-]?(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)';
const COLOR_DA = new RegExp(`(^|\\s)(${NUMERO}(?:\\s+${NUMERO}){2,3})\\s+(rg|RG|k|K)(?=\\s|$)`, 'g');

function sobreAnotaciones(doc: MuPDF.PDFDocument, visitar: (pagina: MuPDF.PDFObject, a: MuPDF.PDFObject) => void): void {
  for (let n = 0; n < doc.countPages(); n++) {
    const pagina = doc.findPage(n), anotaciones = pagina.get('Annots');
    try {
      for (let i = 0; anotaciones.isArray() && i < anotaciones.length; i++) {
        const anotacion = anotaciones.get(i);
        try { if (anotacion.isDictionary()) visitar(pagina, anotacion); }
        finally { anotacion.destroy(); }
      }
    } finally { anotaciones.destroy(); pagina.destroy(); }
  }
}

function numeros(objeto: MuPDF.PDFObject): number[] {
  const valores: number[] = [];
  for (let i = 0; objeto.isArray() && i < objeto.length; i++) {
    const valor = objeto.get(i);
    try { valores.push(valor.isNumber() ? valor.asNumber() : NaN); }
    finally { valor.destroy(); }
  }
  return valores;
}

function apariencias(doc: MuPDF.PDFDocument): Apariencia[] {
  const distintas = new Map<number, Apariencia>();
  sobreAnotaciones(doc, (pagina, anotacion) => {
    const estilos = anotacion.get('AP');
    const registrar = (flujo: MuPDF.PDFObject) => {
      const xref = flujo.asIndirect();
      if (!flujo.isStream() || !xref || distintas.has(xref)) return;
      const bbox = flujo.get('BBox'), valores = numeros(bbox);
      bbox.destroy();
      if (valores.length !== 4 || !valores.every(Number.isFinite)) return;
      const [x0, y0, x1, y1] = valores;
      const caja: MuPDF.Rect = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
      const ancho = caja[2] - caja[0], alto = caja[3] - caja[1];
      if (!ancho || !alto) return;
      const escala = Math.min(1, 14400 / Math.max(ancho, alto));
      let recursos = flujo.get('Resources');
      if (recursos.isNull()) {
        recursos.destroy();
        recursos = pagina.getInheritable('Resources');
      }
      distintas.set(xref, { flujo: doc.newIndirect(xref), recursos, caja, escala,
        medida: [Math.max(8, ancho * escala), Math.max(8, alto * escala)] });
    };
    try {
      if (!estilos.isDictionary()) return;
      for (const tipo of ['N', 'R', 'D']) {
        const estado = estilos.get(tipo);
        try {
          if (estado.isStream()) registrar(estado);
          else if (estado.isDictionary()) estado.forEach(f => { try { registrar(f); } finally { f.destroy(); } });
        } finally { estado.destroy(); }
      }
    } finally { estilos.destroy(); }
  });
  return [...distintas.values()];
}

function liberar(apariencias: Apariencia[]): void {
  for (const a of apariencias) { a.flujo.destroy(); a.recursos.destroy(); }
}

const numerosPdf = (valores: readonly number[]) => valores.map(v => v.toFixed(10)).join(' ');

async function preparar(m: typeof MuPDF, archivo: EntradaMotor): Promise<EntradaMotor> {
  const doc = await abrirPdf(m, archivo);
  const estilos = apariencias(doc);
  try {
    if (!estilos.length) return archivo;
    for (const { flujo, recursos, caja, escala, medida } of estilos) {
      const datos = flujo.readStream(), grupo = flujo.get('Group');
      try {
        const forma = doc.addStream(datos, { Type: 'XObject', Subtype: 'Form', BBox: caja,
          ...(recursos.isNull() ? {} : { Resources: recursos }), ...(grupo.isNull() ? {} : { Group: grupo }) });
        const matriz = numerosPdf([escala, 0, 0, escala, -caja[0] * escala, -caja[1] * escala]);
        try {
          const pagina = doc.addPage([0, 0, ...medida], 0, { XObject: { A: forma } }, `q ${matriz} cm /A Do Q\n`);
          try { doc.insertPage(-1, pagina); }
          finally { pagina.destroy(); }
        } finally { forma.destroy(); }
      } finally { datos.destroy(); grupo.destroy(); }
    }
    return { name: archivo.name, blob: guardarPdf(doc, { garbage: 2 }) };
  } finally { liberar(estilos); doc.destroy(); }
}

function copiarDibujo(m: typeof MuPDF, doc: MuPDF.PDFDocument, injerto: MuPDF.PDFGraftMap, desde: MuPDF.PDFObject,
                      hacia: MuPDF.PDFObject, matriz: MuPDF.Matrix): void {
  const contenido = desde.get('Contents'), datos = new m.Buffer(`\nq ${numerosPdf(matriz)} cm\n`);
  const copiarFlujo = (flujo: MuPDF.PDFObject) => {
    if (!flujo.isStream()) return;
    const bytes = flujo.readStream();
    try { datos.writeBuffer(bytes); datos.write('\n'); }
    finally { bytes.destroy(); }
  };
  try {
    if (contenido.isArray()) contenido.forEach(f => { try { copiarFlujo(f); } finally { f.destroy(); } });
    else copiarFlujo(contenido);
    datos.write('Q\n');
    if (hacia.isStream()) hacia.writeStream(datos);
    else {
      const flujo = doc.addStream(datos, {});
      try { hacia.put('Contents', flujo); }
      finally { flujo.destroy(); }
    }
    for (const clave of ['Resources', 'Group']) {
      const valor = clave === 'Resources' ? desde.getInheritable(clave) : desde.get(clave);
      try {
        if (valor.isNull()) hacia.delete(clave);
        else {
          const copia = injerto.graftObject(valor);
          try { hacia.put(clave, copia); }
          finally { copia.destroy(); }
        }
      } finally { valor.destroy(); }
    }
  } finally { contenido.destroy(); datos.destroy(); }
}

function gris(valores: number[]): number {
  let rgb = valores.map(v => Math.min(1, Math.max(0, v)));
  if (rgb.length === 4) rgb = rgb.slice(0, 3).map(c => 1 - Math.min(1, c + rgb[3]));
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

function convertirTinta(objeto: MuPDF.PDFObject, claves: string[]): void {
  for (const clave of claves) {
    const color = objeto.get(clave), valores = numeros(color);
    color.destroy();
    if ((valores.length === 3 || valores.length === 4) && valores.every(Number.isFinite)) {
      objeto.put(clave, [Number(gris(valores).toFixed(8))]);
    }
  }
}

function convertirDa(doc: MuPDF.PDFDocument, objeto: MuPDF.PDFObject): void {
  const da = objeto.get('DA');
  try {
    if (!da.isString()) return;
    const original = da.asString();
    const convertida = original.replace(COLOR_DA, (coincide, prefijo: string, cifras: string, operador: string) => {
      const valores = cifras.split(/\s+/).map(Number);
      if (valores.length !== (operador.toLowerCase() === 'rg' ? 3 : 4)) return coincide;
      return `${prefijo}${gris(valores).toFixed(8)} ${operador === operador.toLowerCase() ? 'g' : 'G'}`;
    });
    if (convertida !== original) {
      const valor = doc.newString(convertida);
      try { objeto.put('DA', valor); }
      finally { valor.destroy(); }
    }
  } finally { da.destroy(); }
}

function convertirTintas(doc: MuPDF.PDFDocument): void {
  sobreAnotaciones(doc, (_, anotacion) => {
    convertirTinta(anotacion, ['C', 'IC']);
    const aspecto = anotacion.get('MK');
    try { if (aspecto.isDictionary()) convertirTinta(aspecto, ['BC', 'BG']); }
    finally { aspecto.destroy(); }
    convertirDa(doc, anotacion);
  });
  const formulario = doc.getTrailer().get('Root', 'AcroForm'), visitados = new Set<number>();
  const recorrer = (campo: MuPDF.PDFObject, clave: 'Fields' | 'Kids') => {
    const numero = campo.asIndirect();
    if (!campo.isDictionary() || (numero && visitados.has(numero))) return;
    if (numero) visitados.add(numero);
    convertirDa(doc, campo);
    const hijos = campo.get(clave);
    try { if (hijos.isArray()) hijos.forEach(hijo => { try { recorrer(hijo, 'Kids'); } finally { hijo.destroy(); } }); }
    finally { hijos.destroy(); }
  };
  try { recorrer(formulario, 'Fields'); }
  finally { formulario.destroy(); }
}

function matrizDeDibujo(m: typeof MuPDF, gris: MuPDF.PDFPage, medida: Medida, visual: MuPDF.Matrix): MuPDF.Matrix {
  const [x0, y0, x1, y1] = gris.getBounds();
  if (Math.max(Math.abs(x1 - x0 - medida[0]), Math.abs(y1 - y0 - medida[1])) > 0.1) {
    throw new ErrorMotor(422, 'El motor cambió las dimensiones de una página o anotación.');
  }
  return m.Matrix.concat(gris.getTransform(), m.Matrix.invert(visual));
}

async function reintegrar(m: typeof MuPDF, archivo: EntradaMotor, convertido: EntradaMotor): Promise<EntradaMotor> {
  const doc = await abrirPdf(m, archivo);
  try {
    const gris = await abrirPdf(m, convertido), injerto = doc.newGraftMap(), estilos = apariencias(doc);
    try {
      const total = doc.countPages();
      if (gris.countPages() !== total + estilos.length) {
        throw new ErrorMotor(422, 'El motor cambió el número de páginas durante la conversión.');
      }
      for (let n = 0; n < total; n++) {
        const origen = doc.loadPage(n), procesada = gris.loadPage(n), hacia = doc.findPage(n), desde = gris.findPage(n);
        try {
          const [x0, y0, x1, y1] = origen.getBounds();
          const matriz = matrizDeDibujo(m, procesada, [x1 - x0, y1 - y0], origen.getTransform());
          copiarDibujo(m, doc, injerto, desde, hacia, matriz);
          hacia.delete('Thumb');
        } finally { origen.destroy(); procesada.destroy(); hacia.destroy(); desde.destroy(); }
      }
      for (const [i, a] of estilos.entries()) {
        const procesada = gris.loadPage(total + i), desde = gris.findPage(total + i);
        try {
          const [x0, y0] = a.caja, e = a.escala;
          const visual: MuPDF.Matrix = [e, 0, 0, -e, -x0 * e, a.medida[1] + y0 * e];
          copiarDibujo(m, doc, injerto, desde, a.flujo, matrizDeDibujo(m, procesada, a.medida, visual));
        } finally { procesada.destroy(); desde.destroy(); }
      }
      convertirTintas(doc);
      return { name: convertido.name, blob: guardarPdf(doc, { garbage: 2 }) };
    } finally { liberar(estilos); injerto.destroy(); gris.destroy(); }
  } finally { doc.destroy(); }
}

export async function grisesPdf(m: typeof MuPDF, peticion: PeticionMotor): Promise<ResultadoMotor> {
  const { archivos, slug, recursos } = peticion;
  if (slug.endsWith('/validar')) {
    for (const archivo of archivos) {
      if (!/\.pdf$/i.test(archivo.name)) throw new ErrorMotor(400, `"${archivo.name}" no es un PDF.`);
      (await abrirPdf(m, archivo)).destroy();
    }
    return { archivos: [] };
  }
  const [entrada] = archivos;
  if (slug.endsWith('/preparar')) return { archivos: [await preparar(m, entrada)] };
  const original = recursos?.['original'];
  if (!original) throw new ErrorMotor(422, 'Falta el PDF original para conservar su estructura.');
  return { archivos: [await reintegrar(m, original, entrada)] };
}
