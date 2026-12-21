import { contenidoVisible } from './html-contadores';
import type { ParrafoDeTablaHtml } from './tipos';

const puntos = (valor: string) => (parseFloat(valor) || 0) * 0.75;
const CONTENEDORES = new Set(['block', 'flow-root', 'contents']);
const SIN_FLUJO = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);

export function parrafosDeImpresion(doc: Document, ventana: Window, marca: string,
                                    fueraDelFlujo?: ReadonlySet<Element>): ParrafoDeTablaHtml[] {
  const pendientes = [...doc.body.children].reverse(), parrafos: ParrafoDeTablaHtml[] = [];
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if (fueraDelFlujo?.has(nodo) || SIN_FLUJO.has(nodo.tagName)) continue;
    const css = ventana.getComputedStyle(nodo);
    if (!CONTENEDORES.has(css.display) || css.cssFloat !== 'none' || css.position !== 'static'
      || css.writingMode !== 'horizontal-tb' || css.transform !== 'none'
      || css.columnCount !== 'auto' || css.columnWidth !== 'auto') continue;
    const hijos = [...nodo.children];
    if (hijos.some(hijo => CONTENEDORES.has(ventana.getComputedStyle(hijo).display))) {
      for (let i = hijos.length - 1; i >= 0; i--) pendientes.push(hijos[i]);
      continue;
    }
    const indice = nodo.getAttribute(marca);
    const huerfanas = Math.max(1, parseInt(css.orphans, 10) || 2), viudas = Math.max(1, parseInt(css.widows, 10) || 2);
    if (indice === null || huerfanas + viudas <= 2 || css.display === 'contents' || css.breakInside.startsWith('avoid')
        || !['normal', 'pre-line'].includes(css.whiteSpace) || css.overflowX !== 'visible'
        || nodo.computedStyleMap().get('height')?.toString() !== 'auto' || !nodo.textContent?.trim()
        || nodo.querySelector('img,svg,math,hr,table') || contenidoVisible(ventana.getComputedStyle(nodo, '::before'))
        || contenidoVisible(ventana.getComputedStyle(nodo, '::after'))
        || hijos.some(hijo => !ventana.getComputedStyle(hijo).display.startsWith('inline'))) continue;
    const interlineado = puntos(css.lineHeight) || puntos(css.fontSize) * 1.2;
    parrafos.push({
      indice: Number(indice), interlineado, huerfanas, viudas, justificar: css.textAlign === 'justify',
      inicio: puntos(css.marginTop) + puntos(css.paddingTop) + puntos(css.borderTopWidth),
      fin: puntos(css.marginBottom) + puntos(css.paddingBottom) + puntos(css.borderBottomWidth),
      saltosDeLinea: css.whiteSpace === 'pre-line',
    });
  }
  return parrafos;
}
