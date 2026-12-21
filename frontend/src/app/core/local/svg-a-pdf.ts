import { jsPDF } from 'jspdf';
import { svg2pdf } from 'svg2pdf.js';
import { svgLocal } from './svg-a-png';
import type { GraficoSvg } from './tipos';

const IMAGEN_DE_DATOS = /^data:image\/(?:png|jpe?g);base64,/i;
function efectosRaster(css: string): boolean {
  return [...css.matchAll(/(?:^|[;{])\s*(?:filter|mask|mix-blend-mode|vector-effect)\s*:\s*([^;}]+)/gi)]
    .some(([, valor]) => !/^(?:none|normal)(?:\s*!important)?$/i.test(valor.trim()));
}

/** Convierte cada ilustración en una página auxiliar que se incorpora al flujo del HTML. */
export async function svgAPdf(archivo: Blob, signal: AbortSignal): Promise<GraficoSvg | null> {
  const preparado = await svgLocal(archivo);
  if (!preparado || signal.aborted) return null;
  const { svg, ancho, alto } = preparado;
  for (const nodo of [svg, ...svg.querySelectorAll('*')]) {
    if (['filter', 'mask', 'vector-effect'].some(propiedad => {
      const valor = nodo.getAttribute(propiedad);
      return valor && valor !== 'none';
    }) || efectosRaster(nodo.getAttribute('style') ?? '')
      || nodo.localName === 'style' && efectosRaster(nodo.textContent ?? '')) return null;
    if (nodo.localName === 'image') {
      const origen = nodo.getAttribute('href') ?? nodo.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
      if (origen && !IMAGEN_DE_DATOS.test(origen)) return null;
    }
    if (nodo.parentElement && ['text', 'tspan', 'textPath'].includes(nodo.localName)
      && /[^\u0000-\u00ff]/u.test(nodo.textContent ?? '')) return null;
  }
  const documento = new jsPDF({ unit: 'pt', format: [ancho, alto], orientation: ancho >= alto ? 'landscape' : 'portrait',
    compress: true, putOnlyUsedFonts: true, precision: 8 });
  await svg2pdf(svg, documento, { width: ancho, height: alto, loadExternalStyleSheets: false, loadImages: IMAGEN_DE_DATOS });
  return signal.aborted ? null : { pdf: documento.output('blob'), ancho, alto };
}
