import type { PDFDocument, PDFObject } from 'mupdf';
import { seleccionarPaginas } from './formularios-pdf';
import { ErrorMotor } from './tipos';

const GIROS = [0, 90, 180, 270];
const HEREDABLES = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
const CAMPOS = ['FT', 'T', 'TU', 'TM', 'Ff', 'V', 'DV', 'DA', 'DR', 'Q', 'DS', 'RV', 'Opt',
  'MaxLen', 'TI', 'I', 'Lock', 'SV', 'Kids', 'Parent'];
const ATRIBUTOS_WIDGET = ['Type', 'Subtype', 'Rect', 'P', 'Contents', 'NM', 'M', 'F', 'AP', 'AS', 'Border',
  'C', 'StructParent', 'OC', 'H', 'MK', 'A', 'BS'];

export function organizarPaginas(doc: PDFDocument, valor: unknown): boolean {
  if (!Array.isArray(valor)) throw new ErrorMotor(400, 'La lista de páginas no es válida.');
  if (!valor.length) throw new ErrorMotor(400, 'No queda ninguna página en el documento.');
  const total = doc.countPages();
  const entradas = valor.map((entrada: unknown) => {
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) {
      throw new ErrorMotor(400, 'La lista de páginas no es válida.');
    }
    const { numero, rotacion = 0 } = entrada as { numero?: unknown; rotacion?: unknown };
    if (typeof numero !== 'number' || !Number.isInteger(numero) || numero < 1 || numero > total) {
      throw new ErrorMotor(400, `La selección no es válida. El PDF tiene ${total} páginas y se ha pedido la ${numero}.`);
    }
    if (typeof rotacion !== 'number' || !GIROS.includes(rotacion)) {
      throw new ErrorMotor(400, 'Las páginas sólo pueden girar 90, 180 o 270 grados.');
    }
    return { original: numero - 1, rotacion };
  });
  const usadas = new Set<number>();
  const paginas = entradas.map(({ original }) => {
    if (usadas.has(original)) return duplicarPagina(doc, original);
    usadas.add(original);
    return original;
  });
  seleccionarPaginas(doc, paginas);
  entradas.forEach(({ rotacion }, n) => {
    if (!rotacion) return;
    const pagina = doc.findPage(n), previo = pagina.getInheritable('Rotate');
    try { pagina.put('Rotate', ((previo.asNumber() + rotacion) % 360 + 360) % 360); }
    finally { previo.destroy(); pagina.destroy(); }
  });
  return usadas.size !== paginas.length;
}

function copiarDiccionario(doc: PDFDocument, fuente: PDFObject): PDFObject {
  const objeto = doc.newDictionary();
  fuente.forEach((v, k) => {
    const copia = copiarValor(doc, v);
    try { objeto.put(String(k), copia); }
    finally { if (copia !== v) copia.destroy(); }
  });
  return objeto;
}

function copiarValor(doc: PDFDocument, valor: PDFObject): PDFObject {
  if (valor.isIndirect()) return valor;
  if (valor.isDictionary()) return copiarDiccionario(doc, valor);
  if (!valor.isArray()) return valor;
  const copia = doc.newArray();
  valor.forEach(item => {
    const contenido = copiarValor(doc, item);
    try { copia.push(contenido); }
    finally { if (contenido !== item) contenido.destroy(); }
  });
  return copia;
}

function duplicarPagina(doc: PDFDocument, numero: number): number {
  const original = doc.findPage(numero), objeto = copiarDiccionario(doc, original);
  try {
    for (const clave of HEREDABLES) {
      const valor = original.getInheritable(clave);
      const heredado = copiarValor(doc, valor);
      try { if (!heredado.isNull()) objeto.put(clave, heredado); }
      finally {
        if (heredado !== valor) heredado.destroy();
        valor.destroy();
      }
    }
    const copia = doc.addObject(objeto), posicion = doc.countPages();
    const anotaciones = original.get('Annots');
    try {
      doc.insertPage(-1, copia);
      if (anotaciones.isArray()) duplicarAnotaciones(doc, original, copia, anotaciones);
      return posicion;
    } finally { copia.destroy(); anotaciones.destroy(); }
  } finally { objeto.destroy(); original.destroy(); }
}

function duplicarAnotaciones(doc: PDFDocument, original: PDFObject, copia: PDFObject, anotaciones: PDFObject): void {
  const originales = doc.newArray(), nuevas = doc.newArray();
  const referencias = new Map<number, PDFObject>();
  try {
    for (let i = 0; i < anotaciones.length; i++) {
      const anotacion = anotaciones.get(i);
      if (!anotacion.isDictionary()) { originales.push(anotacion); continue; }
      const xref = anotacion.asIndirect(), widget = anotacion.get('Subtype').asName() === 'Widget';
      const origen = widget ? widgetSeparado(doc, original, anotacion) : anotacion;
      originales.push(origen);
      const diccionario = copiarDiccionario(doc, origen);
      diccionario.put('P', copia);
      const nueva = doc.addObject(diccionario);
      diccionario.destroy();
      nuevas.push(nueva);
      if (widget) {
        const padre = origen.get('Parent');
        let hijos = padre.get('Kids');
        if (!hijos.isArray()) {
          hijos = doc.newArray();
          hijos.push(origen);
          padre.put('Kids', hijos);
        }
        hijos.push(nueva);
      }
      if (xref) referencias.set(xref, nueva);
      else nueva.destroy();
    }

    for (const nueva of referencias.values()) {
      const claves = nueva.get('Subtype').asName() === 'Popup' ? ['Popup', 'IRT', 'Parent'] : ['Popup', 'IRT'];
      for (const clave of claves) {
        const destino = referencias.get(nueva.get(clave).asIndirect());
        if (destino) nueva.put(clave, destino);
      }
    }
    original.put('Annots', originales);
    copia.put('Annots', nuevas);
  } finally {
    for (const objeto of referencias.values()) objeto.destroy();
    originales.destroy(); nuevas.destroy();
  }
}

function widgetSeparado(doc: PDFDocument, pagina: PDFObject, fusionado: PDFObject): PDFObject {
  if (fusionado.get('Parent').isDictionary() && fusionado.get('FT').isNull() && fusionado.get('T').isNull()) return fusionado;
  // Mantener el objeto del campo en Fields, Kids y CO. La página recibe
  // un widget independiente y las dos copias comparten el valor del campo.
  const objeto = copiarDiccionario(doc, fusionado);
  for (const clave of CAMPOS) objeto.delete(clave);
  objeto.put('P', pagina);
  objeto.put('Parent', fusionado);
  const widget = doc.addObject(objeto);
  for (const clave of ATRIBUTOS_WIDGET) fusionado.delete(clave);
  fusionado.put('Kids', [widget]);
  objeto.destroy();
  return widget;
}
