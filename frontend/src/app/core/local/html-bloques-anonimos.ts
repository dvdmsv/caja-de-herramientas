import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { BloqueAnonimoFlotanteHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
export const CAJA_ANONIMA_FLOTANTE = 'all:unset!important;display:block!important;margin:0!important;padding:0!important;border:0!important';

export function insertarBloquesAnonimos(elementos: Elemento[], bloques: BloqueAnonimoFlotanteHtml[]): void {
  // Los tramos se devuelven en orden de origen. Empezar por el último conserva los índices de hermanos.
  for (const { indice, padre, desde, cantidad } of [...bloques].reverse()) {
    const contenedor = elementos[padre];
    const hijos = contenedor.childNodes.slice(desde, desde + cantidad);
    const bloque = arbolHtml.createElement('banda-anonima', html.NS.HTML, [{ name: 'style', value: CAJA_ANONIMA_FLOTANTE }]);
    arbolHtml.insertBefore(contenedor, bloque, hijos[0]);
    for (const hijo of hijos) {
      arbolHtml.detachNode(hijo);
      arbolHtml.appendChild(bloque, hijo);
    }
    elementos[indice] = bloque;
  }
}
