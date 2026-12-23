import { MAXIMO_PIXELES_IMAGEN } from './catalogo';
import { sinDoctypeSimple } from './xml-office';

const NS_SVG = 'http://www.w3.org/2000/svg';
const OMITIDAS = new Set(['script', 'foreignObject', 'iframe', 'object', 'embed', 'animate', 'animateMotion', 'animateTransform', 'set', 'discard']);
const FRAGMENTO = /^#[\w.:-]+$/u;
const RASTER = /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+=*$/i;

function cssLocal(valor: string): boolean {
  if (/[\\@]/.test(valor)) return false;
  return [...valor.matchAll(/\burl\s*\(([^)]*)\)/gi)].every(([, enlace]) =>
    FRAGMENTO.test(enlace.trim().replace(/^(['"])(.*)\1$/, '$2')));
}

function dimension(valor: string | null): number | undefined {
  const medida = /^\s*(\d*\.?\d+)(px|pt|pc|mm|cm|in)?\s*$/i.exec(valor ?? '');
  if (!medida) return;
  const escala = { px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
  const unidad = (medida[2]?.toLowerCase() ?? 'px') as keyof typeof escala;
  const numero = Number(medida[1]) * escala[unidad];
  return Number.isFinite(numero) && numero > 0 ? numero : undefined;
}

function dimensiones(svg: Element): [number, number] {
  const caja = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number) ?? [];
  const cajaValida = caja.length === 4 && caja.every(Number.isFinite) && caja[2] > 0 && caja[3] > 0;
  let ancho = dimension(svg.getAttribute('width'));
  let alto = dimension(svg.getAttribute('height'));
  if (cajaValida) {
    ancho ??= alto === undefined ? caja[2] : alto * caja[2] / caja[3];
    alto ??= ancho * caja[3] / caja[2];
  }
  return [Math.max(1, Math.round(ancho ?? 300)), Math.max(1, Math.round(alto ?? 150))];
}

/** Prepara un SVG autónomo y limita sus recursos a fragmentos internos e imágenes de datos. */
export async function svgLocal(archivo: Blob): Promise<{ svg: SVGSVGElement; ancho: number; alto: number } | null> {
  const texto = sinDoctypeSimple(await archivo.text());
  if (/<!DOCTYPE|<!ENTITY/i.test(texto)) return null;
  const svg = new DOMParser().parseFromString(texto, 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg' || svg.namespaceURI !== NS_SVG) return null;
  const [ancho, alto] = dimensiones(svg);
  if (ancho * alto > MAXIMO_PIXELES_IMAGEN) return null;
  svg.setAttribute('width', String(ancho));
  svg.setAttribute('height', String(alto));
  for (const nodo of [svg, ...svg.querySelectorAll('*')]) {
    if (nodo.namespaceURI !== NS_SVG || OMITIDAS.has(nodo.localName) || (nodo.localName === 'style' && !cssLocal(nodo.textContent ?? ''))) {
      nodo.remove();
      continue;
    }
    for (const atributo of [...nodo.attributes]) {
      const { localName, value } = atributo;
      if (atributo.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
      const enlace = value.trim();
      if (localName === 'href' && (FRAGMENTO.test(enlace) || (nodo.localName === 'image' && RASTER.test(enlace)))) continue;
      if (/^on/i.test(localName) || ['base', 'href', 'src'].includes(localName) || !cssLocal(value)) nodo.removeAttributeNode(atributo);
    }
  }
  return { svg: svg as unknown as SVGSVGElement, ancho, alto };
}

export async function svgAPng(archivo: Blob, signal: AbortSignal): Promise<Blob | null> {
  const preparado = await svgLocal(archivo);
  if (!preparado || signal.aborted) return null;
  const { svg, ancho, alto } = preparado;
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  const imagen = new Image();
  const cancelar = () => imagen.removeAttribute('src');
  signal.addEventListener('abort', cancelar, { once: true });
  try {
    imagen.src = url;
    await imagen.decode();
    if (signal.aborted) return null;
    const canvas = new OffscreenCanvas(ancho, alto);
    try {
      canvas.getContext('2d')!.drawImage(imagen, 0, 0, ancho, alto);
      return await canvas.convertToBlob({ type: 'image/png' });
    } finally { canvas.width = canvas.height = 0; }
  } catch { return null; }
  finally {
    signal.removeEventListener('abort', cancelar);
    URL.revokeObjectURL(url);
  }
}
