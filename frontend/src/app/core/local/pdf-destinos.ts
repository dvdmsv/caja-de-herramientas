import type * as MuPDF from 'mupdf';

/**
 * En MuPDF.js una clave que falta devuelve el null de PDF, y pedirle a ése otra
 * clave lanza. Esto baja clave a clave y se para en lo primero que no sea un
 * diccionario; quien lo usa mira después si es lo que esperaba.
 */
export function bajar(obj: MuPDF.PDFObject, ...claves: string[]): MuPDF.PDFObject {
  let actual = obj;
  for (const clave of claves) {
    if (!actual.isDictionary()) return actual;
    actual = actual.get(clave);
  }
  return actual;
}

/** Busca un destino con nombre en el árbol `Names/Dests` (PDF 1.2+) o en el diccionario `Dests` (1.1). */
function destinoConNombre(doc: MuPDF.PDFDocument, objeto: MuPDF.PDFObject): MuPDF.PDFObject | null {
  const raiz = doc.getTrailer().get('Root');
  const esCadena = objeto.isString();
  const nombre = esCadena ? objeto.asString() : objeto.asName();
  const legado = () => {
    const antiguo = raiz.get('Dests');
    const destino = antiguo.isDictionary() ? antiguo.get(nombre) : null;
    return destino && !destino.isNull() ? destino : null;
  };
  const buscar = (nodo: MuPDF.PDFObject, profundidad: number): MuPDF.PDFObject | null => {
    if (!nodo.isDictionary() || profundidad > 32) return null;
    const nombres = nodo.get('Names');
    for (let k = 0; nombres.isArray() && k + 1 < nombres.length; k += 2) {
      if (nombres.get(k).asString() === nombre) return nombres.get(k + 1);
    }
    const hijos = nodo.get('Kids');
    for (let k = 0; hijos.isArray() && k < hijos.length; k++) {
      const hallado = buscar(hijos.get(k), profundidad + 1);
      if (hallado) return hallado;
    }
    return null;
  };
  const moderno = () => buscar(bajar(raiz, 'Names', 'Dests'), 0);
  return esCadena ? moderno() ?? legado() : legado() ?? moderno();
}

/** Los nombres de destino pertenecen al catálogo del original; hay que resolverlos antes de copiar. */
export function resolverDestino(doc: MuPDF.PDFDocument, objeto: MuPDF.PDFObject): MuPDF.PDFObject | null {
  let destino: MuPDF.PDFObject | null = objeto;
  if (objeto.isString() || objeto.isName()) {
    destino = destinoConNombre(doc, objeto);
  }
  if (destino?.isDictionary()) destino = destino.get('D');
  return destino?.isArray() && destino.length ? destino : null;
}

export function paginasPorReferencia(doc: MuPDF.PDFDocument): Map<number, number> {
  const numeroDe = new Map<number, number>();
  for (let n = 0; n < doc.countPages(); n++) {
    const pagina = doc.findPage(n);
    try { numeroDe.set(pagina.asIndirect(), n); }
    finally { pagina.destroy(); }
  }
  return numeroDe;
}

type DestinoNombrado = { nombre: string; referencia: MuPDF.PDFObject; moderno: boolean };

/** Reúne también los destinos que sólo se abren desde fuera del PDF. */
export function destinosNombrados(doc: MuPDF.PDFDocument): DestinoNombrado[] {
  const raiz = doc.getTrailer().get('Root');
  const destinos: DestinoNombrado[] = [];
  const visitados = new Set<number>();
  const visitar = (nodo: MuPDF.PDFObject, profundidad: number) => {
    if (!nodo.isDictionary() || profundidad > 32) return;
    const referencia = nodo.asIndirect();
    if (referencia && visitados.has(referencia)) return;
    if (referencia) visitados.add(referencia);
    const nombres = nodo.get('Names');
    for (let i = 0; nombres.isArray() && i + 1 < nombres.length; i += 2) {
      const clave = nombres.get(i);
      if (clave.isString()) destinos.push({ nombre: clave.asString(), referencia: nombres.get(i + 1), moderno: true });
    }
    const hijos = nodo.get('Kids');
    if (hijos.isArray()) hijos.forEach(hijo => visitar(hijo, profundidad + 1));
  };
  visitar(bajar(raiz, 'Names', 'Dests'), 0);
  const legado = raiz.get('Dests');
  if (legado.isDictionary()) {
    legado.forEach((referencia, nombre) => destinos.push({ nombre: String(nombre), referencia, moderno: false }));
  }
  return destinos;
}

export function escribirDestinosNombrados(doc: MuPDF.PDFDocument, destinos: Map<string, MuPDF.PDFObject>): void {
  if (!destinos.size) return;
  const entradas = [...destinos].map(([nombre, destino]) => {
    const clave = doc.newString(nombre);
    return { clave, bytes: clave.asByteString(), destino };
  });
  entradas.sort(({ bytes: a }, { bytes: b }) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  });
  const nombres = doc.newArray();
  for (const { clave, destino } of entradas) {
    nombres.push(clave);
    nombres.push(destino);
  }
  doc.getTrailer().get('Root').put('Names', { Dests: { Names: nombres } });
}

/** Sitúa las ramas con hijos vigentes como encabezados si se elimina su propio destino. */
export function conservarRamas(doc: MuPDF.PDFDocument, paginas: number[]): void {
  const trailer = doc.getTrailer(), raiz = trailer.get('Root'), indice = raiz.get('Outlines');
  try {
    if (!indice.isDictionary()) return;
    const retenidas = new Set(paginas), numeroDe = paginasPorReferencia(doc), visitados = new Set<number>();
    const recorrer = (primero: MuPDF.PDFObject, profundidad: number): boolean => {
      let conserva = false;
      for (let nodo = primero; profundidad <= 256 && nodo.isDictionary(); nodo = nodo.get('Next')) {
        const xref = nodo.asIndirect();
        if (xref && visitados.has(xref)) break;
        if (xref) visitados.add(xref);
        const hijos = recorrer(nodo.get('First'), profundidad + 1);
        const accion = nodo.get('A');
        const destino = resolverDestino(doc, accion.isDictionary() && accion.get('S').asName() === 'GoTo'
          ? accion.get('D') : nodo.get('Dest'));
        const pagina = destino?.get(0);
        const eliminado = pagina?.isIndirect() && !retenidas.has(numeroDe.get(pagina.asIndirect()) ?? -1);
        if (eliminado && hijos) {
          nodo.delete('Dest');
          nodo.delete('A');
        }
        conserva ||= !eliminado || hijos;
      }
      return conserva;
    };
    recorrer(indice.get('First'), 1);
  } finally { indice.destroy(); raiz.destroy(); trailer.destroy(); }
}
