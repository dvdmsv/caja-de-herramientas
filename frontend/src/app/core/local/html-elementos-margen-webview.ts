import { isTokenCloseParen, isTokenFunction, isTokenIdent } from '@csstools/css-tokenizer';
import { contenidoVisible } from './html-contadores';
import { pixelsCssAPuntos, tokensCss } from './html-impresion';
import { reflejarPropiedadImpresion } from './html-propiedad-webview';
import type { ElementoMargenHtml, EstiloDeElementoMargenHtml } from './tipos';

const TIPOGRAFIA = [
  'color', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'line-height', 'letter-spacing',
  'word-spacing', 'direction', 'text-align', 'text-indent', 'text-decoration-line', 'text-transform',
  'white-space', 'vertical-align', 'visibility',
];
const CAJA = [
  'display', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'background-color',
  'border-collapse', 'border-spacing', 'table-layout', 'list-style-type', 'list-style-position', 'float',
  ...['top', 'right', 'bottom', 'left'].flatMap(lado =>
    [`margin-${lado}`, `padding-${lado}`, ...['width', 'style', 'color'].map(sufijo => `border-${lado}-${sufijo}`)]),
];

function nombreMargen(valor: string): string | undefined {
  const [funcion, nombre, cierre, extra] = tokensCss(valor);
  return isTokenFunction(funcion) && funcion[4].value.toLowerCase() === 'running'
    && isTokenIdent(nombre) && isTokenCloseParen(cierre) && !extra ? nombre[4].value : undefined;
}

function estilosDeElemento(elemento: Element, ventana: Window, raiz: boolean, indice: number): EstiloDeElementoMargenHtml {
  const normal = ventana.getComputedStyle(elemento), tipado = elemento.computedStyleMap();
  const copiar = (estilo: CSSStyleDeclaration, propiedades: string[], tipado?: StylePropertyMapReadOnly) =>
    propiedades.flatMap(propiedad => {
      const valor = tipado?.get(propiedad)?.toString() || estilo.getPropertyValue(propiedad);
      return valor ? [`${propiedad}:${pixelsCssAPuntos(valor)}`] : [];
    }).join(';');
  const estilo = copiar(normal, [...TIPOGRAFIA, ...CAJA], tipado) + (raiz
    ? ';position:relative;float:none' : ';position:' + normal.position);
  const pseudo = (nombre: '::before' | '::after') => {
    const css = ventana.getComputedStyle(elemento, nombre), contenido = contenidoVisible(css);
    return contenido === undefined ? undefined : { contenido, estilo: copiar(css, TIPOGRAFIA) };
  };
  return { indice, estilo, antes: pseudo('::before'), despues: pseudo('::after') };
}

export function elementosDeMargen(doc: Document, ventana: Window, marca: string):
  { elementos: ElementoMargenHtml[]; fueraDelFlujo: Set<Element> } {
  const propiedad = `--${marca}-posicion`;
  reflejarPropiedadImpresion(doc, 'position', propiedad);
  const elementos: ElementoMargenHtml[] = [], fueraDelFlujo = new Set<Element>();
  const visitar = (elemento: Element, bloque?: ElementoMargenHtml) => {
    if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(elemento.tagName)) return;
    const css = ventana.getComputedStyle(elemento);
    if (css.display === 'none' && !bloque) return;
    const valor = elemento.getAttribute(marca), indice = Number(valor);
    let raiz = false;
    if (valor !== null && !bloque && elemento !== doc.body) {
      const nombre = nombreMargen(css.getPropertyValue(propiedad));
      if (nombre) {
        bloque = { indice, nombre, enLinea: css.display.startsWith('inline'), estilos: [] };
        elementos.push(bloque);
        fueraDelFlujo.add(elemento);
        raiz = true;
      }
    }
    if (bloque && valor !== null && elemento.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      bloque.estilos.push(estilosDeElemento(elemento, ventana, raiz, indice));
    }
    for (const hijo of elemento.children) visitar(hijo, bloque);
  };
  visitar(doc.body);
  return { elementos, fueraDelFlujo };
}
