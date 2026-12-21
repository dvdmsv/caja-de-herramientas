import { isTokenDelim, tokenize } from '@csstools/css-tokenizer';
import { list } from 'postcss';
import { pixelsCssAPuntos } from './html-impresion';
import type { CapasHtml, EstiloEnCapaHtml } from './tipos';

type Pseudo = 'antes' | 'despues';
type Propiedades = { elemento: Set<string>; antes: Set<string>; despues: Set<string> };
type Regla = { selector: string; propiedades: string[]; capa: boolean; variables: boolean };
const PSEUDO = /::?(before|after)\s*$/i;
const POSICION_TABLA = /:(?:nth-|first-|last-|only-|empty\b|has\()|[+~]|\[\s*(?:rowspan|colspan)\b/i;

function selectorAnidado(selector: string, padre: string): string {
  const padreConAgrupacion = `:is(${padre})`;
  return list.comma(selector).map(parte => {
    let tienePadre = false;
    const expandido = tokenize({ css: parte }).map(token => {
      if (!isTokenDelim(token) || token[4].value !== '&') return token[1];
      tienePadre = true;
      return padreConAgrupacion;
    }).join('');
    return tienePadre ? expandido : `${padreConAgrupacion} ${expandido}`;
  }).join(', ');
}

function reglasActivas(reglas: CSSRuleList, ventana: Window, resultado: Regla[], capa = false, padre = ''): void {
  for (const regla of reglas) {
    if (regla.type === CSSRule.MEDIA_RULE && !ventana.matchMedia((regla as CSSMediaRule).conditionText).matches) continue;
    if (regla.type === CSSRule.SUPPORTS_RULE && !CSS.supports((regla as CSSSupportsRule).conditionText)) continue;
    if (regla.type === CSSRule.STYLE_RULE) {
      const estilo = regla as CSSStyleRule;
      const selector = padre ? selectorAnidado(estilo.selectorText, padre) : estilo.selectorText;
      if (estilo.style.length) resultado.push({ selector, propiedades: Array.from(estilo.style), capa,
        variables: /\bvar\(/i.test(estilo.style.cssText) });
      if (estilo.cssRules) reglasActivas(estilo.cssRules, ventana, resultado, capa, selector);
    } else if ('cssRules' in regla) {
      const tipo = regla.constructor.name;
      if (tipo === 'CSSLayerBlockRule' || tipo === 'CSSMediaRule' || tipo === 'CSSSupportsRule') {
        reglasActivas((regla as CSSGroupingRule).cssRules, ventana, resultado, capa || tipo === 'CSSLayerBlockRule', padre);
      }
    }
  }
}

function localizar(doc: Document, reglas: Regla[], incluir: (regla: Regla, pseudo: Pseudo | undefined) => boolean,
                   encontrados: Map<Element, Propiedades>): boolean {
  let tienePseudos = false;
  for (const regla of reglas) {
    for (const selector of list.comma(regla.selector)) {
      const coincidencia = PSEUDO.exec(selector);
      const pseudo = coincidencia ? coincidencia[1].toLowerCase() === 'before' ? 'antes' : 'despues' : undefined;
      if (!incluir(regla, pseudo)) continue;
      let elementos: NodeListOf<Element>;
      try { elementos = doc.querySelectorAll(coincidencia ? selector.slice(0, coincidencia.index) || '*' : selector); }
      catch { continue; }
      for (const elemento of elementos) {
        const propiedades = encontrados.get(elemento) ?? { elemento: new Set<string>(), antes: new Set<string>(), despues: new Set<string>() };
        encontrados.set(elemento, propiedades);
        for (const propiedad of regla.propiedades) propiedades[pseudo ?? 'elemento'].add(propiedad);
        tienePseudos ||= pseudo !== undefined;
      }
    }
  }
  return tienePseudos;
}

export function declaracionesDeImpresion(ventana: Window, elemento: Element, propiedades: Set<string>, pseudo?: string): string | undefined {
  if (!propiedades.size) return;
  const estilo = ventana.getComputedStyle(elemento, pseudo);
  const tipado = pseudo ? undefined : elemento.computedStyleMap();
  const candidatas = propiedades.has('all') ? Array.from(estilo) : [...propiedades];
  const css = candidatas.flatMap(propiedad => {
    if (propiedad.startsWith('--') || propiedad === 'content' || propiedad === 'all') return [];
    // CSSOM conserva auto y porcentajes en los elementos. La variante de los pseudos solo expone valores resueltos.
    const nombre = propiedad === 'break-after' ? 'page-break-after' : propiedad;
    const valor = tipado?.get(nombre)?.toString() || estilo.getPropertyValue(nombre);
    return valor ? [`${nombre}:${pixelsCssAPuntos(valor)} !important`] : [];
  });
  return css.length ? css.join(';') : undefined;
}

export function estilosDeCapas(doc: Document, ventana: Window, marca: string, tablasEspaciadas?: ReadonlySet<Element>): CapasHtml {
  const reglas: Regla[] = [], encontrados = new Map<Element, Propiedades>();
  for (const hoja of doc.styleSheets) leerHoja(hoja, ventana, reglas);
  const variables = reglas.some(regla => regla.capa && regla.propiedades.some(propiedad => propiedad.startsWith('--')));
  let sustituirPseudos = localizar(doc, reglas, regla => regla.capa || variables && regla.variables, encontrados);
  if (tablasEspaciadas?.size) {
    // Los separadores que recibe MuPDF no son filas ni celdas del HTML de autor.
    // Fijamos el resultado de los selectores que dependen de su posición original.
    const sensibles = reglas.filter(regla => POSICION_TABLA.test(regla.selector));
    const directas = sensibles.filter(regla => list.comma(regla.selector).some(selector => !PSEUDO.test(selector)));
    const propiedades = new Set(directas.flatMap(regla => regla.propiedades));
    if (propiedades.size) {
      const posibles = directas.some(regla => /:has\(/i.test(regla.selector)) ? doc.querySelectorAll(`[${marca}]`)
        : new Set([...tablasEspaciadas].flatMap(tabla => [tabla, ...tabla.querySelectorAll(`[${marca}]`)]));
      for (const elemento of posibles) {
        const captura = encontrados.get(elemento) ?? { elemento: new Set<string>(), antes: new Set<string>(), despues: new Set<string>() };
        for (const propiedad of propiedades) captura.elemento.add(propiedad);
        encontrados.set(elemento, captura);
      }
    }
    sustituirPseudos ||= sensibles.some(regla => list.comma(regla.selector).some(selector => PSEUDO.test(selector)));
  }
  if (sustituirPseudos) localizar(doc, reglas, (regla, pseudo) => !!pseudo && !regla.capa, encontrados);
  if (variables) {
    for (const elemento of doc.querySelectorAll<HTMLElement>(`[${marca}][style]`)) {
      if (!/\bvar\(/i.test(elemento.style.cssText)) continue;
      const propiedades = encontrados.get(elemento) ?? { elemento: new Set<string>(), antes: new Set<string>(), despues: new Set<string>() };
      for (const propiedad of Array.from(elemento.style)) propiedades.elemento.add(propiedad);
      encontrados.set(elemento, propiedades);
    }
  }
  const elementos: EstiloEnCapaHtml[] = [];
  for (const [elemento, propiedades] of encontrados) {
    const indice = elemento.getAttribute(marca);
    if (indice === null) continue;
    const estilo = declaracionesDeImpresion(ventana, elemento, propiedades.elemento);
    const antes = declaracionesDeImpresion(ventana, elemento, propiedades.antes, '::before');
    const despues = declaracionesDeImpresion(ventana, elemento, propiedades.despues, '::after');
    if (estilo || antes || despues) elementos.push({ indice: Number(indice), estilo, antes, despues });
  }
  return { elementos, sustituirPseudos };
}

function leerHoja(hoja: CSSStyleSheet, ventana: Window, reglas: Regla[]): void {
  if (hoja.disabled || hoja.href) return;
  reglasActivas(hoja.cssRules, ventana, reglas);
}
