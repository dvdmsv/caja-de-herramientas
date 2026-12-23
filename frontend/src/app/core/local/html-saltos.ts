import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { MarcaDePaginaHtml, PaginacionHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
export function forzarDespues(nodo: Elemento, valor: string): void {
  const estilo = nodo.attrs.find(a => a.name === 'style');
  const propiedad = `page-break-after:${valor} !important`;
  if (!estilo) nodo.attrs.push({ name: 'style', value: propiedad });
  else {
    const previo = estilo.value.trimEnd();
    estilo.value = previo + (previo && !previo.endsWith(';') ? ';' : '') + propiedad;
  }
}

export function separadorDePagina(valor: string): Elemento {
  const separador = arbolHtml.createElement('salto-pagina', html.NS.HTML, [
    { name: 'style', value: 'display:block !important; height:0; margin:0; padding:0; border:0' },
  ]);
  forzarDespues(separador, valor);
  return separador;
}

/** MuPDF aplica page-break-after. La cascada del WebView sitúa cada salto anterior en el límite equivalente. */
export function adaptarSaltosAnteriores(elementos: Elemento[], paginacion: PaginacionHtml): void {
  for (const indice of paginacion.anular) forzarDespues(elementos[indice], 'auto');
  for (const salto of paginacion.saltos) {
    const nodo = elementos[salto.indice];
    if (salto.lugar === 'despues') forzarDespues(nodo, salto.valor);
    else if (nodo.parentNode) arbolHtml.insertBefore(nodo.parentNode, separadorDePagina(salto.valor), nodo);
  }
}

export function anclarPaginasHtml(elementos: Elemento[], nombres: MarcaDePaginaHtml[]) {
  if (!nombres.length) return [];
  const prefijo = `pagina-${crypto.randomUUID()}`;
  return nombres.flatMap((marca, i) => {
    const nodo = elementos[marca.indice];
    const padre = marca.lugar === 'dentro' ? nodo : nodo.parentNode;
    if (!padre) return [];
    const id = `${prefijo}-${i}`;
    const punto = arbolHtml.createElement('marca-pagina', html.NS.HTML, [
      { name: 'id', value: id },
      { name: 'style', value: 'display:block !important; height:0 !important; margin:0 !important; padding:0 !important; border:0 !important' },
    ]);
    const siguiente = marca.lugar === 'dentro' ? nodo.childNodes[0] : marca.lugar === 'antes' ? nodo
      : padre.childNodes[padre.childNodes.indexOf(nodo) + 1];
    if (siguiente) arbolHtml.insertBefore(padre, punto, siguiente);
    else arbolHtml.appendChild(padre, punto);
    return [{ ...marca, uri: '#' + id }];
  });
}
