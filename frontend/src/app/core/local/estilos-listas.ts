import { isTokenIdent, isTokenString, isTokenURL } from '@csstools/css-tokenizer';
import { parse, type ChildNode, type Container } from 'postcss';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { tokensCss } from './html-impresion';

type Nodo = DefaultTreeAdapterTypes.Node;
type Elemento = DefaultTreeAdapterTypes.Element;

/**
 * Numeración de listas que un EPUB declara en sus hojas de estilo.
 *
 * El worker no tiene DOM, así que los selectores se comparan aquí: etiqueta,
 * clase, identificador y atributo, con sus combinadores. Flask admite los
 * mismos en `api/estilos_listas.py`, para que los dos numeren igual.
 */
export const TIPOS_CSS = new Map([
  ['decimal', 'decimal'], ['decimal-leading-zero', 'decimal-leading-zero'], ['lower-alpha', 'lower-alpha'],
  ['upper-alpha', 'upper-alpha'], ['lower-latin', 'lower-alpha'], ['upper-latin', 'upper-alpha'],
  ['lower-roman', 'lower-roman'], ['upper-roman', 'upper-roman'],
]);

const NOMBRE = String.raw`-?[A-Za-z_\u0080-\uffff][\w\u0080-\uffff-]*`;
const ATRIBUTO = String.raw`\[\s*${NOMBRE}\s*(?:[~|^$*]?=\s*(?:"[^"\\]*"|'[^'\\]*'|[\w-]+)\s*)?\]`;
const SIMPLE = new RegExp(`(\\*|${NOMBRE})|#(${NOMBRE})|\\.(${NOMBRE})|(${ATRIBUTO})`, 'g');
const SELECTOR = new RegExp(`^(?:(?:\\*|${NOMBRE})?(?:[#.]${NOMBRE}|${ATRIBUTO})*(?:\\s*[>+~]\\s*|\\s+|$))+$`);
const COMPUESTO = new RegExp(`(\\s*[>+~]\\s*|\\s+|^)((?:\\*|${NOMBRE}|[#.]${NOMBRE}|${ATRIBUTO})+)`, 'g');
const PARTES_ATRIBUTO = new RegExp(`^\\[\\s*(${NOMBRE})\\s*(?:([~|^$*]?=)\\s*("[^"]*"|'[^']*'|[\\w-]+)\\s*)?\\]$`);

export interface TipoLista { tipo: string; importante: boolean }
export type LeerHoja = (enlace: string, origen: string) => { ruta: string; css: string } | undefined;

const atributo = (elemento: Elemento, nombre: string) => elemento.attrs.find(a => a.name === nombre)?.value;
const esElemento = (nodo: Nodo | null | undefined): nodo is Elemento => !!nodo && 'tagName' in nodo;

function tipoDeclarado(bloque: Container): TipoLista | undefined {
  let elegida: TipoLista | undefined;
  bloque.each(nodo => {
    if (nodo.type !== 'decl' || !/^list-style(?:-type)?$/i.test(nodo.prop)) return;
    const tipo = tokensCss(nodo.value).flatMap(t => (isTokenIdent(t) && TIPOS_CSS.get(t[4].value.toLowerCase())) || [])[0];
    if (tipo && (!elegida || nodo.important || !elegida.importante)) elegida = { tipo, importante: !!nodo.important };
  });
  return elegida;
}

export function tipoEnLinea(elemento: Elemento): TipoLista | undefined {
  const estilo = atributo(elemento, 'style');
  if (!estilo) return undefined;
  try { return tipoDeclarado(parse(estilo)); }
  catch { return undefined; }
}

const medioDePantalla = (medios: string) => !medios.trim()
  || medios.split(',').some(medio => /^(?:only\s+)?(?:all|screen)$/i.test(medio.trim()));

function* recorrerReglas(nodos: ChildNode[], origen: string, leer: LeerHoja, vistas: ReadonlySet<string>): Generator<{ selector: string; tipo: TipoLista }> {
  for (const nodo of nodos) {
    if (nodo.type === 'rule') {
      const tipo = tipoDeclarado(nodo);
      if (tipo) yield { selector: nodo.selector.replace(/\/\*[^]*?\*\//g, ''), tipo };
    } else if (nodo.type === 'atrule' && nodo.name.toLowerCase() === 'media' && nodo.nodes) {
      if (medioDePantalla(nodo.params)) yield* recorrerReglas(nodo.nodes, origen, leer, vistas);
    } else if (nodo.type === 'atrule' && nodo.name.toLowerCase() === 'import' && !nodo.nodes) {
      const partes = /^\s*(url\(\s*(?:"[^"]*"|'[^']*'|[^)'"\s]*)\s*\)|"[^"]*"|'[^']*')([^]*)$/i.exec(nodo.params);
      const enlace = partes && tokensCss(partes[1]).find(t => isTokenString(t) || isTokenURL(t));
      if (!enlace || !medioDePantalla(partes[2])) continue;
      const hoja = leer((enlace[4] as { value: string }).value, origen);
      if (hoja && !vistas.has(hoja.ruta)) yield* leerReglas(hoja.css, hoja.ruta, leer, new Set([...vistas, hoja.ruta]));
    }
  }
}

function* leerReglas(css: string, origen: string, leer: LeerHoja, vistas: ReadonlySet<string>) {
  let nodos: ChildNode[];
  try { nodos = parse(css).nodes; }
  catch { return; }
  yield* recorrerReglas(nodos, origen, leer, vistas);
}

function cumpleAtributo(elemento: Elemento, prueba: string): boolean {
  const [, nombre, operador, entre] = PARTES_ATRIBUTO.exec(prueba)!;
  const valor = atributo(elemento, nombre.toLowerCase());
  if (valor === undefined || !operador) return valor !== undefined;
  const pedido = /^["']/.test(entre) ? entre.slice(1, -1) : entre;
  switch (operador) {
    case '=': return valor === pedido;
    case '~=': return !!pedido && valor.split(/\s+/).includes(pedido);
    case '|=': return valor === pedido || valor.startsWith(pedido + '-');
    case '^=': return !!pedido && valor.startsWith(pedido);
    case '$=': return !!pedido && valor.endsWith(pedido);
    default: return !!pedido && valor.includes(pedido);
  }
}

function cumpleCompuesto(elemento: Elemento, compuesto: string): boolean {
  return [...compuesto.matchAll(SIMPLE)].every(([, etiqueta, id, clase, prueba]) =>
    etiqueta ? etiqueta === '*' || etiqueta.toLowerCase() === elemento.tagName.toLowerCase()
      : id ? atributo(elemento, 'id') === id
        : clase ? (atributo(elemento, 'class') ?? '').split(/\s+/).includes(clase) : cumpleAtributo(elemento, prueba));
}

function anterior(elemento: Elemento): Elemento | undefined {
  const hermanos = (elemento.parentNode?.childNodes ?? []).filter(esElemento);
  return hermanos[hermanos.indexOf(elemento) - 1];
}

function cumple(elemento: Elemento, partes: { enlace: string; compuesto: string }[], indice = partes.length - 1): boolean {
  const { enlace, compuesto } = partes[indice];
  if (!cumpleCompuesto(elemento, compuesto)) return false;
  if (!indice) return true;
  const siguiente = (actual: Elemento) => /^[+~]$/.test(enlace) ? anterior(actual)
    : esElemento(actual.parentNode) ? actual.parentNode : undefined;
  let candidato = siguiente(elemento);
  if (enlace === '>' || enlace === '+') return !!candidato && cumple(candidato, partes, indice - 1);
  for (; candidato; candidato = siguiente(candidato)) if (cumple(candidato, partes, indice - 1)) return true;
  return false;
}

function especificidad(selector: string): number[] {
  const cuentas = [0, 0, 0];
  for (const [, etiqueta, id, clase, prueba] of selector.matchAll(SIMPLE)) {
    if (id) cuentas[0]++;
    else if (clase || prueba) cuentas[1]++;
    else if (etiqueta !== '*') cuentas[2]++;
  }
  return cuentas;
}

function comparar(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

const textoDe = (nodo: Nodo): string => 'value' in nodo ? nodo.value : 'childNodes' in nodo ? nodo.childNodes.map(textoDe).join('') : '';

/** El tipo que las hojas del capítulo dan a cada `ol`, `ul` y `li`. */
export function tiposDeLista(documento: Nodo, ruta: string, leer: LeerHoja): Map<Elemento, TipoLista> {
  const elementos: Elemento[] = [], hojas: Elemento[] = [];
  const recorrer = (nodo: Nodo): void => {
    if (esElemento(nodo)) {
      if (['ol', 'ul', 'li'].includes(nodo.tagName)) elementos.push(nodo);
      else if (nodo.tagName === 'style' || nodo.tagName === 'link') hojas.push(nodo);
    }
    if ('childNodes' in nodo) nodo.childNodes.forEach(recorrer);
  };
  recorrer(documento);
  const ganadoras = new Map<Elemento, { clave: number[]; tipo: TipoLista }>();
  if (!elementos.length) return new Map();
  let orden = 0;
  for (const nodo of hojas) {
    if (!medioDePantalla(atributo(nodo, 'media') ?? '')) continue;
    let hoja = nodo.tagName === 'style' ? { ruta, css: textoDe(nodo) } : undefined;
    const vistas = new Set<string>();
    if (!hoja) {
      const rel = (atributo(nodo, 'rel') ?? '').toLowerCase().split(/\s+/);
      hoja = rel.includes('stylesheet') && !rel.includes('alternate') ? leer(atributo(nodo, 'href') ?? '', ruta) : undefined;
      if (!hoja) continue;
      vistas.add(hoja.ruta);
    }
    for (const { selector: lista, tipo } of leerReglas(hoja.css, hoja.ruta, leer, vistas)) {
      orden++;
      const selectores = lista.split(',').map(selector => selector.trim());
      if (!selectores.every(selector => selector && SELECTOR.test(selector))) continue;
      for (const selector of selectores) {
        const partes = [...selector.matchAll(COMPUESTO)].map(([, enlace, compuesto]) => ({ enlace: enlace.trim(), compuesto }));
        const clave = [Number(tipo.importante), ...especificidad(selector), orden];
        for (const elemento of elementos) {
          const previa = ganadoras.get(elemento);
          if (cumple(elemento, partes) && (!previa || comparar(clave, previa.clave) >= 0)) ganadoras.set(elemento, { clave, tipo });
        }
      }
    }
  }
  return new Map([...ganadoras].map(([elemento, { tipo }]) => [elemento, tipo]));
}
