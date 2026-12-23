import { defaultTreeAdapter as arbolHtml, html, serializeOuter, type DefaultTreeAdapterMap } from 'parse5';
import type { AnclaDeAsignacion } from './html-cadenas';
import { textoConContadores } from './html-contadores';
import type { formatoDeContador } from './html-estilos-contador';
import type { ElementoMargenHtml, EstiloDeElementoMargenHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Pseudo = NonNullable<EstiloDeElementoMargenHtml['antes']>;
type Regla = { selector: string; pseudo: Pseudo };
export type FragmentoMargen = { html: string; reglas: Regla[] };

export function prepararElementosMargen(elementos: Elemento[], bloques: ElementoMargenHtml[]) {
  const marca = `data-elemento-margen-${crypto.randomUUID()}`;
  return bloques.map(({ indice, nombre, enLinea, estilos }) => {
    const reglas: Regla[] = [];
    for (const { indice: i, estilo, antes, despues } of estilos) {
      const nodo = elementos[i], previo = nodo.attrs.find(a => a.name === 'style');
      if (previo) previo.value = estilo;
      else nodo.attrs.push({ name: 'style', value: estilo });
      if (!antes && !despues) continue;
      nodo.attrs.push({ name: marca, value: String(i) });
      const selector = `[${marca}="${i}"]`;
      if (antes) reglas.push({ selector: selector + ':before', pseudo: antes });
      if (despues) reglas.push({ selector: selector + ':after', pseudo: despues });
    }
    return { nodo: elementos[indice], nombre, enLinea, reglas, id: `${marca}-${indice}` };
  });
}

/** Conserva un destino de altura cero en la posición que tenía el elemento antes de paginar. */
export function extraerElementosMargen(bloques: ReturnType<typeof prepararElementosMargen>): AnclaDeAsignacion<FragmentoMargen>[] {
  return bloques.flatMap(({ nodo, nombre, enLinea, reglas, id }) => {
    if (!nodo.parentNode) return [];
    const ancla = arbolHtml.createElement('span', html.NS.HTML, [
      { name: 'id', value: nodo.attrs.find(a => a.name === 'id')?.value || id },
      { name: 'style', value: `display:${enLinea ? 'inline' : 'block'}!important;height:0!important;margin:0!important;padding:0!important;border:0!important;font-size:0!important;line-height:0!important` },
    ]);
    arbolHtml.insertBefore(nodo.parentNode, ancla, nodo);
    arbolHtml.detachNode(nodo);
    return [{ uri: '#' + ancla.attrs[0].value, valores: [[nombre, { html: serializeOuter(nodo), reglas }]] }];
  });
}

export function estilosDeFragmento(fragmentos: FragmentoMargen[], cuenta: ReadonlyMap<string, readonly number[]>,
                                   formato: ReturnType<typeof formatoDeContador>): string {
  return fragmentos.flatMap(fragmento => fragmento.reglas.map(({ selector, pseudo }) => {
    const texto = textoConContadores(pseudo.contenido, cuenta, formato);
    const contenido = texto === undefined ? pseudo.contenido
      : '"' + texto.replace(/["\\\u0000-\u001f\u007f]/g, c => `\\${c.charCodeAt(0).toString(16)} `) + '"';
    return `${selector}{${pseudo.estilo};content:${contenido}}`;
  })).join('\n').replace(/<\/style/gi, c => '\\3c ' + c.slice(1));
}
