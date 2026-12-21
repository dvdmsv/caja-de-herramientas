import type * as MuPDF from 'mupdf';
import type { anclarPaginasHtml } from './html-saltos';

export interface PaginaNombradaHtml {
  nombre: string;
  ordinal: number;
}
type Grupo = { nombre: string; id: number };

export function paginaSinContenido(pagina: MuPDF.Page): boolean {
  const texto = pagina.toStructuredText('preserve-images');
  try { return (JSON.parse(texto.asJSON()) as { blocks: unknown[] }).blocks.length === 0; }
  finally { texto.destroy(); }
}

/** Localiza las transiciones en el documento ya paginado, incluidos los saltos a una cara concreta. */
export function paginasNombradasHtml(documento: MuPDF.Document, anclas: ReturnType<typeof anclarPaginasHtml>,
                                    total: number, altoContenido: number): PaginaNombradaHtml[] {
  if (!anclas.length) return [];
  const cambios = new Map<number, Grupo>(), intercaladas = new Map<number, Grupo>();
  for (const [i, ancla] of anclas.entries()) {
    const destino = documento.resolveLinkDestination(ancla.uri);
    if (destino.page < 0 || !Number.isFinite(destino.y)) continue;
    // WeasyPrint deja que el contenido sin nombre continúe una página nombrada ya abierta.
    // MuPDF puede dejar el destino vacío en el borde inferior de la página anterior.
    const alFinal = destino.y >= altoContenido - 0.25;
    const nueva = i === 0 || ancla.salto || destino.y < 0.25 || alFinal;
    const pagina = destino.page + (alFinal || !nueva ? 1 : 0);
    cambios.set(pagina, { nombre: ancla.nombre, id: ancla.grupo });
    if (pagina > 0 && (ancla.salto === 'left' || ancla.salto === 'right')) {
      intercaladas.set(pagina - 1, { nombre: ancla.padre, id: ancla.grupoPadre });
    }
  }
  let grupo: Grupo = { nombre: '', id: -1 };
  const contadores = new Map<number, number>();
  return Array.from({ length: total }, (_, numero) => {
    grupo = cambios.get(numero) ?? grupo;
    let aplicado = grupo;
    const candidata = intercaladas.get(numero);
    if (candidata && !cambios.has(numero)) {
      const pagina = documento.loadPage(numero);
      try { if (paginaSinContenido(pagina)) aplicado = candidata; }
      finally { pagina.destroy(); }
    }
    const ordinal = (contadores.get(aplicado.id) ?? 0) + 1;
    contadores.set(aplicado.id, ordinal);
    return { nombre: aplicado.nombre, ordinal };
  });
}
