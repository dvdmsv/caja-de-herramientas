import { isTokenColon, isTokenIdent, isTokenWhiteSpaceOrComment, tokenize } from '@csstools/css-tokenizer';
import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import { parse, type Declaration, type Rule } from 'postcss';
import type { CapasHtml, ContenidoGeneradoHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];

function contenidoDePseudoelemento(selector: string): boolean {
  const tokens = tokenize({ css: selector }).filter(t => !isTokenWhiteSpaceOrComment(t));
  return tokens.some((token, i) => {
    const siguiente = tokens[i + 1];
    return isTokenColon(token) && isTokenIdent(siguiente) && ['before', 'after'].includes(siguiente[4].value.toLowerCase());
  });
}

function retirarDePseudos(css: string, coincide: (declaracion: Declaration) => boolean): string {
  try {
    const hoja = parse(css);
    const reglas: Rule[] = [];
    hoja.walkRules(regla => { reglas.push(regla); });
    for (const regla of reglas) {
      if (!regla.nodes.some(n => n.type === 'decl' && coincide(n))) continue;
      const pseudos: string[] = [], elementos: string[] = [];
      for (const selector of regla.selectors) (contenidoDePseudoelemento(selector) ? pseudos : elementos).push(selector);
      if (!pseudos.length) continue;
      // Conserva las declaraciones de las reglas compartidas con elementos o con otros pseudoelementos.
      if (elementos.length) regla.cloneBefore({ selector: elementos.join(', ') });
      regla.selectors = pseudos;
      regla.each(nodo => {
        if (nodo.type === 'decl' && coincide(nodo)) nodo.remove();
      });
    }
    return hoja.toString();
  } catch { return css; }
}

function actualizarHojas(elementos: Elemento[], coincide: (declaracion: Declaration) => boolean): void {
  for (const hoja of elementos) {
    if (hoja.tagName !== 'style' || hoja.namespaceURI !== html.NS.HTML) continue;
    for (const nodo of hoja.childNodes) {
      if (arbolHtml.isTextNode(nodo)) nodo.value = retirarDePseudos(nodo.value, coincide);
    }
  }
}

function insertarHoja(cabeza: Elemento, css: string): void {
  const hoja = arbolHtml.createElement('style', html.NS.HTML, []);
  arbolHtml.insertText(hoja, css.replace(/<\/style/gi, c => '\\3c ' + c.slice(1)));
  arbolHtml.appendChild(cabeza, hoja);
}

export function adaptarCapasHtml(elementos: Elemento[], capas: CapasHtml): void {
  const marca = `data-capas-${crypto.randomUUID()}`, reglas: string[] = [];
  if (capas.sustituirPseudos) actualizarHojas(elementos, declaracion => declaracion.prop.toLowerCase() !== 'content');
  for (const { indice, estilo, antes, despues } of capas.elementos) {
    const elemento = elementos[indice];
    if (estilo) {
      const actual = elemento.attrs.find(a => a.name === 'style');
      if (!actual) elemento.attrs.push({ name: 'style', value: estilo });
      else {
        const previo = actual.value.trimEnd();
        actual.value = previo + (previo && !previo.endsWith(';') ? ';' : '') + estilo;
      }
    }
    if (!antes && !despues) continue;
    elemento.attrs.push({ name: marca, value: String(indice) });
    const selector = `[${marca}="${indice}"]`;
    if (antes) reglas.push(`${selector}:before{${antes}}`);
    if (despues) reglas.push(`${selector}:after{${despues}}`);
  }
  const cabeza = elementos.find(nodo => nodo.tagName === 'head' && nodo.namespaceURI === html.NS.HTML);
  if (cabeza && reglas.length) insertarHoja(cabeza, reglas.join('\n'));
}

/** Entrega a MuPDF el texto de ::before y ::after resuelto con la cascada de impresión. */
export function adaptarContenidoGenerado(elementos: Elemento[], contenidos: ContenidoGeneradoHtml[]): void {
  const cabeza = elementos.find(nodo => nodo.tagName === 'head' && nodo.namespaceURI === html.NS.HTML);
  if (!cabeza) return;
  actualizarHojas(elementos, declaracion => declaracion.prop.toLowerCase() === 'content');
  if (!contenidos.length) return;
  const marca = `data-contenido-${crypto.randomUUID()}`;
  const reglas = new Map<string, { numero: number; antes?: string; despues?: string }>();
  for (const { indice, antes, despues } of contenidos) {
    const clave = JSON.stringify([antes, despues]);
    const regla = reglas.get(clave) ?? { numero: reglas.size, antes, despues };
    reglas.set(clave, regla);
    elementos[indice].attrs.push({ name: marca, value: String(regla.numero) });
  }
  const css = [...reglas.values()].flatMap(({ numero, antes, despues }) => {
    const selector = `[${marca}="${numero}"]`;
    return [antes ? `${selector}:before{content:${antes};}` : '', despues ? `${selector}:after{content:${despues};}` : ''];
  }).join('\n');
  insertarHoja(cabeza, css);
}
