import { defaultTreeAdapter as arbolHtml, html, serializeOuter, type DefaultTreeAdapterMap } from 'parse5';
import { parse } from 'postcss';
import { CUOTA_LOCAL } from './catalogo';
import type { VectoresSvgHtml } from './html-svg-pdf';
import { base64 } from './transferencia-nativa';
import { ErrorMotor, type RasterizarSvg, type PresentacionSvgHtml, type VectorizarSvg } from './tipos';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];
const DATA_SVG = /^data:image\/svg\+xml((?:;[^,]*)?),/i;

function svgEnLinea(nodo: Elemento): string {
  const attrs = [...nodo.attrs];
  if (!attrs.some(a => a.name === 'xmlns')) attrs.push({ name: 'xmlns', value: html.NS.SVG });
  if (!attrs.some(a => a.name === 'xlink' && a.prefix === 'xmlns')) {
    attrs.push({ name: 'xlink', prefix: 'xmlns', namespace: html.NS.XMLNS, value: html.NS.XLINK });
  }
  return serializeOuter({ ...nodo, attrs });
}

function datosSvg(origen: string): Blob | undefined {
  if (origen.startsWith('<')) return new Blob([origen], { type: 'image/svg+xml' });
  const cabecera = DATA_SVG.exec(origen);
  if (!cabecera) return;
  try {
    const texto = decodeURIComponent(origen.slice(cabecera[0].length));
    const datos = /(?:^|;)base64(?:;|$)/i.test(cabecera[1]) ? Uint8Array.from(atob(texto), c => c.charCodeAt(0)) : texto;
    return new Blob([datos], { type: 'image/svg+xml' });
  } catch { return; }
}

function aplicarEstilo(attrs: Elemento['attrs'], css?: string): void {
  if (!css) return;
  const estilo = attrs.find(a => a.name === 'style');
  if (!estilo) {
    attrs.push({ name: 'style', value: css });
    return;
  }
  const anterior = estilo.value.trimEnd();
  try {
    const original = parse(`a{${anterior}}`);
    const calculado = parse(`a{${css}}`);
    const regla = original.first;
    if (original.nodes.length === 1 && regla?.type === 'rule' && calculado.first?.type === 'rule') {
      // El WebView ya resolvió la prioridad de las propiedades que se trasladan al PDF.
      const propiedades = new Set(calculado.first.nodes.flatMap(nodo => nodo.type === 'decl' ? [nodo.prop.toLowerCase()] : []));
      regla.walkDecls(declaracion => {
        if (propiedades.has(declaracion.prop.toLowerCase())) declaracion.remove();
      });
      regla.append(calculado.first.nodes.map(nodo => nodo.clone()));
      estilo.value = regla.toString().slice(2, -1);
      return;
    }
  } catch { /* Conserva lo que MuPDF pueda recuperar de un estilo no válido. */ }
  estilo.value = anterior + (anterior && !anterior.endsWith(';') ? ';' : '') + css;
}

function reemplazar(nodo: Elemento, fuente: string | undefined, presentacion?: PresentacionSvgHtml): Elemento | undefined {
  const padre = nodo.parentNode;
  if (!padre) return;
  const titulo = nodo.childNodes.find((hijo): hijo is Elemento => arbolHtml.isElementNode(hijo) && hijo.tagName === 'title');
  const alternativo = nodo.attrs.find(a => a.name === 'alt' || a.name === 'aria-label')?.value
    ?? titulo?.childNodes.filter(arbolHtml.isTextNode).map(hijo => hijo.value).join('') ?? '';
  const attrs = nodo.attrs.filter(a => ['class', 'id', 'style', 'title', 'lang', 'dir'].includes(a.name)).map(a => ({ ...a }));
  aplicarEstilo(attrs, presentacion?.estilo);
  if (fuente) {
    // Las dimensiones fijas del SVG ya están en la imagen de reserva o en el PNG.
    attrs.push(...nodo.attrs.filter(a => ['width', 'height'].includes(a.name) && a.value.trim().endsWith('%')));
    attrs.push({ name: 'src', value: fuente }, { name: 'alt', value: alternativo });
  }
  const imagen = arbolHtml.createElement(fuente ? 'img' : 'span', html.NS.HTML, attrs);
  arbolHtml.insertBefore(padre, imagen, nodo);
  arbolHtml.detachNode(nodo);
  if (!fuente && alternativo) arbolHtml.insertText(imagen, alternativo);
  return imagen;
}

export async function adaptarSvgHtml(raiz: Nodo, longitud: number, lotes: VectoresSvgHtml,
                                      presentaciones: Map<Elemento, PresentacionSvgHtml>,
                                      puentes: { rasterizar?: RasterizarSvg; vectorizar?: VectorizarSvg },
                                      alReemplazar?: (anterior: Elemento, reemplazo: Elemento) => void): Promise<number> {
  const imagenes = new Map<string, Elemento[]>();
  const pendientes = [raiz];
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if (arbolHtml.isElementNode(nodo)) {
      const svg = nodo.namespaceURI === html.NS.SVG && nodo.tagName === 'svg';
      const origen = svg ? presentaciones.get(nodo)?.svg ?? svgEnLinea(nodo)
        : nodo.tagName === 'img' ? nodo.attrs.find(a => a.name === 'src')?.value.trim() : undefined;
      if (origen && (svg || DATA_SVG.test(origen))) {
        const repetidas = imagenes.get(origen) ?? [];
        repetidas.push(nodo);
        imagenes.set(origen, repetidas);
        continue;
      }
    }
    if ('childNodes' in nodo) for (const hijo of nodo.childNodes) pendientes.push(hijo);
  }
  for (const [origen, nodos] of imagenes) {
    const datos = datosSvg(origen);
    let fuente: string | undefined;
    if (datos) {
      const grafico = await puentes.vectorizar?.(datos);
      if (grafico) fuente = await lotes.reservar(grafico);
      if (!fuente) {
        const png = await puentes.rasterizar?.(datos);
        if (png) fuente = 'data:image/png;base64,' + await base64(png);
      }
    }
    longitud += (fuente?.length ?? 0) * nodos.length;
    if (longitud > CUOTA_LOCAL) throw new ErrorMotor(413, 'Las imágenes del documento superan el límite de almacenamiento.');
    for (const nodo of nodos) {
      const fuenteOriginal = nodo.tagName === 'img' && nodo.attrs.find(a => a.name === 'src');
      if (fuente && fuenteOriginal) {
        fuenteOriginal.value = fuente;
        aplicarEstilo(nodo.attrs, presentaciones.get(nodo)?.estilo);
      }
      else {
        const reemplazo = reemplazar(nodo, fuente, presentaciones.get(nodo));
        if (reemplazo) alReemplazar?.(nodo, reemplazo);
      }
    }
  }
  return longitud;
}
