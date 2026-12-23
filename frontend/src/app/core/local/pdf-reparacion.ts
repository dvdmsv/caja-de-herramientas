import type { PDFDocument, PDFObject } from 'mupdf';

/** Corrige Count sólo si se puede verificar el árbol completo, conservando las referencias. */
export function corregirRecuento(doc: PDFDocument): boolean {
  const visitados = new Set<number>();
  const cambios: { nodo: PDFObject; total: number }[] = [];
  const contar = (nodo: PDFObject, profundidad: number): number | null => {
    const numero = nodo.asIndirect();
    if (!numero || visitados.has(numero) || profundidad > 256 || !nodo.isDictionary()) return null;
    visitados.add(numero);
    const objetoTipo = nodo.get('Type'), tipo = objetoTipo.asName();
    objetoTipo.destroy();
    if (tipo === 'Page') return 1;
    const hijos = nodo.get('Kids');
    let total = 0;
    try {
      if (tipo !== 'Pages' || !hijos.isArray()) return null;
      for (let i = 0; i < hijos.length; i++) {
        const hijo = hijos.get(i);
        try {
          const cantidad = contar(hijo, profundidad + 1);
          if (cantidad === null) return null;
          total += cantidad;
        } finally { hijo.destroy(); }
      }
    } finally { hijos.destroy(); }
    const cantidad = nodo.get('Count');
    try {
      if (!cantidad.isNumber() || cantidad.asNumber() !== total) cambios.push({ nodo: nodo.resolve(), total });
    } finally { cantidad.destroy(); }
    return total;
  };

  const trailer = doc.getTrailer(), raiz = trailer.get('Root', 'Pages');
  try {
    if (contar(raiz, 0) === null) return false;
    for (const { nodo, total } of cambios) nodo.put('Count', total);
    return cambios.length > 0;
  } finally {
    for (const { nodo } of cambios) nodo.destroy();
    raiz.destroy();
    trailer.destroy();
  }
}
