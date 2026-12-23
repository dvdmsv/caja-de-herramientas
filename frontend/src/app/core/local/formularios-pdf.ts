import type { PDFDocument, PDFObject } from 'mupdf';
import { conservarRamas } from './pdf-destinos';

/** Conserva el formulario de las páginas retenidas. MuPDF descarta el AcroForm al seleccionar. */
export function seleccionarPaginas(doc: PDFDocument, paginas: number[]): void {
  conservarRamas(doc, paginas);
  const formulario = doc.getTrailer().get('Root', 'AcroForm');
  if (!formulario.isDictionary()) {
    doc.rearrangePages(paginas);
    return;
  }

  const campos = new Map<number, PDFObject>();
  for (const pagina of paginas) {
    const anotaciones = doc.findPage(pagina).get('Annots');
    if (!anotaciones.isArray()) continue;
    anotaciones.forEach(widget => {
      if (!widget.isDictionary() || widget.get('Subtype').asName() !== 'Widget') return;
      let campo = widget;
      while (campo.isIndirect() && campo.isDictionary() && !campos.has(campo.asIndirect())) {
        campos.set(campo.asIndirect(), campo);
        campo = campo.get('Parent');
      }
    });
  }

  // MuPDF también puede modificar las listas de hijos al eliminar páginas.
  const listas: { objeto: PDFObject; clave: string; referencias: PDFObject }[] = [];
  function guardarLista(objeto: PDFObject, clave: string): void {
    const original = objeto.get(clave);
    if (!original.isArray()) return;
    const referencias = doc.newArray();
    original.forEach(campo => {
      if (campo.isIndirect() && campos.has(campo.asIndirect())) referencias.push(campo);
    });
    listas.push({ objeto, clave, referencias });
  }
  if (campos.size) {
    for (const campo of campos.values()) guardarLista(campo, 'Kids');
    guardarLista(formulario, 'Fields');
    guardarLista(formulario, 'CO');
  }

  doc.rearrangePages(paginas);
  if (!campos.size) return;
  for (const { objeto, clave, referencias } of listas) objeto.put(clave, referencias);
  doc.getTrailer().get('Root').put('AcroForm', formulario);
}

const TOKEN_DA = /%[^\r\n]*|\/[^\x00\t\n\f\r ()<>\[\]{}%/]+|[^\x00\t\n\f\r ()<>\[\]{}%/]+/g;
const TAMANO_FUENTE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function ajustarFuentes(doc: PDFDocument, apariencia: PDFObject, alias: Map<string, string>): PDFObject {
  const original = Array.from(apariencia.asByteString(), n => String.fromCharCode(n)).join('');
  const tokens = [...original.matchAll(TOKEN_DA)].filter(t => !t[0].startsWith('%'));
  const salidas: string[] = [];
  let inicio = 0;
  for (let i = 0; i + 2 < tokens.length; i++) {
    const [nombre, tamano, operador] = tokens.slice(i, i + 3);
    if (operador[0] !== 'Tf' || !nombre[0].startsWith('/') || !TAMANO_FUENTE.test(tamano[0])) continue;
    const sinEscape = nombre[0].slice(1).replace(/#([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    const decodificado = new TextDecoder().decode(Uint8Array.from(sinEscape, c => c.charCodeAt(0)));
    const nuevo = alias.get(decodificado);
    if (nuevo === undefined) continue;
    const objeto = doc.newName(nuevo);
    salidas.push(original.slice(inicio, nombre.index), objeto.toString(true, true));
    objeto.destroy();
    inicio = nombre.index + nombre[0].length;
  }
  salidas.push(original.slice(inicio));
  return doc.newByteString(Uint8Array.from(salidas.join(''), c => c.charCodeAt(0)));
}

function nombreLibre(nombre: string, ocupado: (candidato: string) => boolean): string {
  let nuevo = nombre;
  for (let sufijo = 2; ocupado(nuevo); sufijo++) nuevo = `${nombre}_${sufijo}`;
  return nuevo;
}

function unirRecursos(salida: PDFDocument, destino: PDFObject, formulario: PDFObject, copiar: (objeto: PDFObject) => PDFObject): Map<string, string> {
  const renombres = new Map<string, string>();
  const recursos = formulario.get('DR');
  if (!recursos.isDictionary()) return renombres;
  let propios = destino.get('DR');
  if (propios.isNull()) {
    propios = salida.newDictionary();
    destino.put('DR', propios);
  }
  recursos.forEach((grupo, categoria) => {
    const clave = String(categoria);
    const existente = propios.get(clave);
    if (existente.isNull()) propios.put(clave, copiar(grupo));
    else if (existente.isDictionary() && grupo.isDictionary()) {
      grupo.forEach((recurso, nombre) => {
        const recursoAnterior = String(nombre);
        if (clave === 'Font') {
          const nuevo = nombreLibre(recursoAnterior, candidato => !existente.get(candidato).isNull());
          existente.put(nuevo, copiar(recurso));
          if (nuevo !== recursoAnterior) renombres.set(recursoAnterior, nuevo);
        } else if (existente.get(recursoAnterior).isNull()) existente.put(recursoAnterior, copiar(recurso));
      });
    }
  });
  return renombres;
}

/** Registra en un paso el mismo árbol que referencian los widgets ya copiados. */
export function unirFormulario(salida: PDFDocument, doc: PDFDocument, copiar: (objeto: PDFObject) => PDFObject,
                               nombres: Set<string>): void {
  const formulario = doc.getTrailer().get('Root', 'AcroForm');
  if (!formulario.isDictionary()) return;
  const campos = formulario.get('Fields');
  if (!campos.isArray() || !campos.length) return;
  const raiz = salida.getTrailer().get('Root');
  let destino = raiz.get('AcroForm');
  if (destino.isNull()) {
    destino = salida.addObject({ Fields: [] });
    raiz.put('AcroForm', destino);
  }
  const alias = unirRecursos(salida, destino, formulario, copiar);
  const original = formulario.get('DA');
  const apariencia = original.isString() ? (alias.size ? ajustarFuentes(salida, original, alias) : copiar(original)) : null;
  if (apariencia && destino.get('DA').isNull()) destino.put('DA', apariencia);
  const alineacion = formulario.get('Q');

  const copiados = new Set<number>();
  const todos = destino.get('Fields');
  campos.forEach(original => {
    if (!original.isDictionary()) return;
    const campo = copiar(original);
    const titulo = campo.get('T');
    if (titulo.isString()) {
      const nombre = titulo.asString();
      const nuevo = nombreLibre(nombre, candidato => nombres.has(candidato));
      if (nuevo !== nombre) campo.put('T', salida.newString(nuevo));
      nombres.add(nuevo);
    }
    if (campo.get('Q').isNull() && !alineacion.isNull()) campo.put('Q', copiar(alineacion));
    todos.push(campo);
    const pendientes = [campo];
    while (pendientes.length) {
      const hijo = pendientes.pop()!;
      const id = hijo.asIndirect();
      if (!hijo.isDictionary() || copiados.has(id)) continue;
      if (id) copiados.add(id);
      const propia = hijo.get('DA');
      if (alias.size && propia.isString()) hijo.put('DA', ajustarFuentes(salida, propia, alias));
      const hijos = hijo.get('Kids');
      if (hijos.isArray()) hijos.forEach(subcampo => pendientes.push(subcampo));
    }
    if (apariencia && campo.get('DA').isNull()) campo.put('DA', apariencia);
  });

  const orden = formulario.get('CO');
  if (orden.isArray()) {
    let nuevo = destino.get('CO');
    orden.forEach(campo => {
      if (!campo.isDictionary() || !campo.isIndirect()) return;
      const copia = copiar(campo);
      if (!copiados.has(copia.asIndirect())) return;
      if (nuevo.isNull()) {
        nuevo = salida.newArray();
        destino.put('CO', nuevo);
      }
      nuevo.push(copia);
    });
  }
  if (formulario.get('NeedAppearances').asBoolean()) destino.put('NeedAppearances', true);
  const banderas = formulario.get('SigFlags');
  if (banderas.isNumber()) destino.put('SigFlags', destino.get('SigFlags').asNumber() | banderas.asNumber());
}
