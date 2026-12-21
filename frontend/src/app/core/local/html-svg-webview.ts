import type { PresentacionSvgHtml } from './tipos';

const NS_SVG = 'http://www.w3.org/2000/svg';
const HEREDADAS = [
  'color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-opacity', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'clip-rule', 'visibility',
  'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'letter-spacing',
];
const PROPIAS = new Map([
  ['opacity', '1'], ['clip-path', 'none'], ['mask', 'none'], ['filter', 'none'], ['vector-effect', 'none'],
  ['mix-blend-mode', 'normal'], ['paint-order', 'normal'], ['stop-color', 'rgb(0, 0, 0)'], ['stop-opacity', '1'],
]);
const CAJA = ['display', 'visibility', 'vertical-align', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left'];

function puntosCss(valor: string): string {
  return /^-?\d+(?:\.\d+)?px$/.test(valor) ? `${parseFloat(valor) * 0.75}pt` : valor;
}

function cajaHtml(elemento: Element, exterior: CSSStyleDeclaration, svg?: SVGSVGElement): string {
  const caja = CAJA.map(propiedad => `${propiedad}:${puntosCss(exterior.getPropertyValue(propiedad))}`);
  const css = elemento.computedStyleMap();
  const medidas = ['width', 'height'];
  const indicada = (dimension: string) => {
    const valor = css.get(dimension)?.toString();
    return !!valor && valor !== 'auto';
  };
  for (const dimension of medidas) {
    if (svg ? !medidas.some(indicada) : !indicada(dimension)) continue;
    const valor = exterior.getPropertyValue(dimension);
    if (!/^(?:\d+(?:\.\d+)?)px$/.test(valor) || !parseFloat(valor)) continue;
    if (svg) {
      svg.setAttribute(dimension, valor);
      svg.style.setProperty(dimension, valor, 'important');
    }
    // El SVG conserva su sistema en píxeles. La caja que dibuja MuPDF se expresa en puntos.
    caja.push(`${dimension}:${puntosCss(valor)} !important`);
  }
  return caja.join(';');
}

/** Recoge los valores de impresión que el SVG perdería al salir del árbol HTML. */
export function svgDeImpresion(doc: Document, ventana: Window, marca: string): PresentacionSvgHtml[] {
  const resultados: PresentacionSvgHtml[] = [];
  for (const raiz of doc.querySelectorAll<SVGSVGElement>(`svg[${marca}]`)) {
    if (raiz.namespaceURI !== NS_SVG || raiz.ownerSVGElement) continue;
    const copia = raiz.cloneNode(true) as SVGSVGElement;
    const originales = [raiz, ...raiz.querySelectorAll<SVGElement>('*')];
    const copias = [copia, ...copia.querySelectorAll<SVGElement>('*')];
    const estilos = new Map<Element, CSSStyleDeclaration>();
    for (const [i, elemento] of originales.entries()) {
      const destino = copias[i];
      destino.removeAttribute(marca);
      if (elemento.namespaceURI !== NS_SVG) continue;
      const estilo = ventana.getComputedStyle(elemento);
      estilos.set(elemento, estilo);
      const padre = elemento.parentElement && estilos.get(elemento.parentElement);
      for (const propiedad of HEREDADAS) {
        const valor = estilo.getPropertyValue(propiedad);
        if (valor && valor !== padre?.getPropertyValue(propiedad)) destino.style.setProperty(propiedad, valor, 'important');
      }
      for (const [propiedad, inicial] of PROPIAS) {
        const valor = estilo.getPropertyValue(propiedad);
        if (valor && valor !== inicial) destino.style.setProperty(propiedad, valor, 'important');
      }
      if (estilo.display === 'none') destino.style.setProperty('display', 'none', 'important');
    }
    const estilo = cajaHtml(raiz, estilos.get(raiz)!, copia);
    const svg = new XMLSerializer().serializeToString(copia);
    resultados.push({ indice: Number(raiz.getAttribute(marca)), svg, estilo });
  }
  for (const imagen of doc.querySelectorAll(`img[${marca}][src]`)) {
    if (!/^data:image\/svg\+xml/i.test(imagen.getAttribute('src')!.trim())) continue;
    resultados.push({ indice: Number(imagen.getAttribute(marca)), estilo: cajaHtml(imagen, ventana.getComputedStyle(imagen)) });
  }
  return resultados;
}
