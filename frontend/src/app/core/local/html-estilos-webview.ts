import { isTokenFunction, isTokenString, isTokenURL, tokenize } from '@csstools/css-tokenizer';
import { list } from 'postcss';
import { estilosDeCapas } from './html-capas-webview';
import { contenidoConContadores, contenidoVisible } from './html-contadores';
import { bloquesDeAlturaFija, conZoomDeMedicion, limitesDePagina } from './html-paginacion-webview';
import { tablasDeImpresion } from './html-tablas-webview';
import { svgDeImpresion } from './html-svg-webview';
import { cadenasDeImpresion } from './html-cadenas-webview';
import { elementosDeMargen } from './html-elementos-margen-webview';
import { flotantesDeImpresion } from './html-flotantes-webview';
import { parrafosDeImpresion } from './html-parrafos-webview';
import type { ConsultaEstilosHtml, ContenidoGeneradoHtml, EstilosHtml, FondoHtml } from './tipos';

function urlIncrustada(capa: string): string | undefined {
  const [primero, cadena] = tokenize({ css: capa });
  const url = isTokenURL(primero) ? primero[4].value
    : isTokenFunction(primero) && primero[4].value.toLowerCase() === 'url' && isTokenString(cadena) ? cadena[4].value : undefined;
  if (url && /^data:image\/[a-z0-9.+-]+[;,]/i.test(url)) return url;
  return undefined;
}

function fondosDeImpresion(doc: Document, ventana: Window, marca: string, basesDeTabla: Map<number, string[]>): FondoHtml[] {
  const fondos: FondoHtml[] = [];
  const medirBordes: { elemento: Element; fondo: FondoHtml; proporcion: number }[] = [];
  const estiloRaiz = ventana.getComputedStyle(doc.documentElement);
  const propagaCuerpo = estiloRaiz.backgroundImage === 'none'
    && ['transparent', 'rgba(0, 0, 0, 0)'].includes(estiloRaiz.backgroundColor);
  const transparente = (color: string) => color === 'transparent' || /^rgba\(.*?,\s*0\s*\)$/.test(color);
  for (const elemento of doc.querySelectorAll(`[${marca}]`)) {
    const estilo = ventana.getComputedStyle(elemento);
    if (estilo.display === 'none') continue;
    const [tamanos, x, y, repeticiones, origenes, recortes, anclajes] = [estilo.backgroundSize, estilo.backgroundPositionX || '0%',
      estilo.backgroundPositionY || '0%', estilo.backgroundRepeat, estilo.backgroundOrigin, estilo.backgroundClip,
      estilo.backgroundAttachment || 'scroll'].map(list.comma);
    const capas = list.comma(estilo.backgroundImage).flatMap((capa, i) => {
      const url = urlIncrustada(capa);
      const fuente = url ? { url } : /^(?:repeating-)?(?:linear|radial)-gradient\(/i.test(capa) ? { degradado: capa } : undefined;
      if (!fuente) return [];
      return [{ ...fuente, tamano: tamanos[i % tamanos.length], x: x[i % x.length], y: y[i % y.length],
        repeticion: repeticiones[i % repeticiones.length], origen: origenes[i % origenes.length], recorte: recortes[i % recortes.length],
        anclaje: anclajes[i % anclajes.length] }];
    });
    const puntos = (valor: string) => (parseFloat(valor) || 0) * 0.75;
    const lienzo = elemento === doc.documentElement || elemento === doc.body && propagaCuerpo;
    const recorteBase = recortes.at(-1) ?? 'border-box';
    const relleno: FondoHtml['relleno'] = [puntos(estilo.paddingTop), puntos(estilo.paddingRight), puntos(estilo.paddingBottom), puntos(estilo.paddingLeft)];
    const estilosBorde = [estilo.borderTopStyle, estilo.borderRightStyle, estilo.borderBottomStyle, estilo.borderLeftStyle];
    const tieneBorde = estilosBorde.some(valor => valor !== 'none' && valor !== 'hidden');
    const caja = ['block', 'inline-block', 'list-item', 'table', 'table-cell'].includes(estilo.display);
    const tabla = estilo.display === 'table-cell' ? elemento.closest('table') : undefined;
    const colapsado = tabla && ventana.getComputedStyle(tabla).borderCollapse === 'collapse';
    const esquinas: NonNullable<FondoHtml['radios']> = [estilo.borderTopLeftRadius, estilo.borderTopRightRadius,
      estilo.borderBottomRightRadius, estilo.borderBottomLeftRadius];
    const radios = caja && !lienzo && !colapsado && esquinas.some(radio => radio !== '0px') ? esquinas : undefined;
    const reponerBase = !transparente(estilo.backgroundColor) && caja && ['border-box', 'padding-box', 'content-box'].includes(recorteBase)
      && (lienzo || radios !== undefined || estilo.backgroundColor.startsWith('rgba(')
      || recorteBase === 'border-box' && tieneBorde || recorteBase === 'content-box' && relleno.some(Boolean));
    const coloresBorde = [estilo.borderTopColor, estilo.borderRightColor, estilo.borderBottomColor, estilo.borderLeftColor];
    const [estiloBorde] = estilosBorde, [colorBorde] = coloresBorde;
    const bordePintado = caja && !lienzo && !colapsado && estilo.borderImageSource === 'none' && !transparente(colorBorde)
      && (estiloBorde === 'solid' && (radios !== undefined || colorBorde.startsWith('rgba('))
        || (estiloBorde === 'dashed' || estiloBorde === 'dotted') && !radios)
      && estilosBorde.every(valor => valor === estiloBorde) && coloresBorde.every(color => color === colorBorde)
      ? { estilo: estiloBorde, color: colorBorde } as const : undefined;
    const indice = Number(elemento.getAttribute(marca)), baseTabla = basesDeTabla.get(indice);
    if (!capas.length && !reponerBase && !bordePintado && !baseTabla) continue;
    const fondo: FondoHtml = { indice, lienzo, base: estilo.backgroundColor, recorteBase,
      reponerBase, baseTabla, bordePintado, radios, capas, bordes: [0, 0, 0, 0], relleno };
    fondos.push(fondo);
    if (tieneBorde) medirBordes.push({ elemento, fondo, proporcion: colapsado ? 0.5 : 1 });
  }
  if (medirBordes.length) conZoomDeMedicion(doc, ventana, 24, () => {
    for (const { elemento, fondo, proporcion } of medirBordes) {
      const estilo = ventana.getComputedStyle(elemento);
      fondo.bordes = [estilo.borderTopWidth, estilo.borderRightWidth, estilo.borderBottomWidth, estilo.borderLeftWidth]
        .map(ancho => (parseFloat(ancho) || 0) * 0.75 * proporcion) as FondoHtml['bordes'];
      if (fondo.bordePintado && fondo.bordePintado.estilo !== 'solid'
        && (!fondo.bordes[0] || !fondo.bordes.every(ancho => ancho === fondo.bordes[0]))) {
        delete fondo.bordePintado;
      }
    }
  });
  return fondos;
}

function contenidoDeImpresion(doc: Document, ventana: Window, marca: string): ContenidoGeneradoHtml[] {
  const contenidos: ContenidoGeneradoHtml[] = [];
  for (const elemento of doc.querySelectorAll(`[${marca}]`)) {
    const antes = contenidoVisible(ventana.getComputedStyle(elemento, '::before'));
    const despues = contenidoVisible(ventana.getComputedStyle(elemento, '::after'));
    if (antes !== undefined || despues !== undefined) contenidos.push({ indice: Number(elemento.getAttribute(marca)), antes, despues });
  }
  return contenidos;
}

/** Consulta los estilos en un marco local que no ejecuta scripts ni descarga los recursos del HTML. */
export async function consultarEstilos(html: string, marca: string, consulta: ConsultaEstilosHtml,
                                       signal: AbortSignal): Promise<EstilosHtml | null> {
  if (signal.aborted) return null;
  const marco = document.createElement('iframe');
  marco.setAttribute('sandbox', 'allow-same-origin');
  marco.setAttribute('aria-hidden', 'true');
  marco.tabIndex = -1;
  marco.style.cssText = 'position:fixed;left:-2000px;top:0;width:800px;height:1px;visibility:hidden;border:0';
  const imagenes = consulta.anchoFlotantes === undefined && consulta.anchoSvg === undefined
    && consulta.anchoTablas === undefined ? '' : ' img-src data:;';
  const politica = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';${imagenes} base-uri 'none'; form-action 'none'">`;
  marco.srcdoc = `<!doctype html>${politica}${html}`;
  const cancelacion = new AbortController();
  try {
    const listo = await new Promise<boolean>(resolve => {
      marco.addEventListener('load', () => resolve(true), { once: true, signal: cancelacion.signal });
      signal.addEventListener('abort', () => resolve(false), { once: true, signal: cancelacion.signal });
      document.body.appendChild(marco);
    });
    const doc = marco.contentDocument, ventana = marco.contentWindow;
    if (!listo || !doc?.body || !ventana) return null;
    const ancho = consulta.anchoTablas ?? consulta.anchoSvg ?? consulta.anchoBloques ?? consulta.anchoFlotantes ?? consulta.anchoParrafos;
    if (ancho !== undefined) marco.style.width = `${ancho}px`;
    const pistas = consulta.pistas && doc.querySelector(`style[${consulta.pistas}]`);
    if (pistas) pistas.textContent = `@layer ${consulta.pistas}{${pistas.textContent}}`;
    if (consulta.anchoFlotantes !== undefined) {
      // WeasyPrint rodea la caja del flotante aunque el HTML declare una forma CSS.
      const formas = [...doc.querySelectorAll<HTMLElement>(`[${marca}]`)].filter(elemento => {
        const css = ventana.getComputedStyle(elemento);
        return css.cssFloat !== 'none' && css.shapeOutside && css.shapeOutside !== 'none';
      });
      for (const elemento of formas) elemento.style.setProperty('shape-outside', 'none', 'important');
    }
    const tablas = consulta.anchoTablas === undefined ? undefined : tablasDeImpresion(doc, ventana, marca);
    const tablasEspaciadas = new Set((tablas ?? []).filter(tabla => tabla.espaciadoEjes || tabla.espaciadoDeContinuacion)
      .flatMap(tabla => [...doc.querySelectorAll(`[${marca}="${tabla.indice}"]`)]));
    const capas = consulta.capas || tablasEspaciadas.size ? estilosDeCapas(doc, ventana, marca, tablasEspaciadas) : undefined;
    const margenes = consulta.elementosMargen ? elementosDeMargen(doc, ventana, marca) : undefined;
    const fueraDelFlujo = margenes?.fueraDelFlujo;
    const cadenas = consulta.cadenas ? cadenasDeImpresion(doc, ventana, marca, consulta.contadores, fueraDelFlujo) : undefined;
    const basesDeTabla = new Map<number, string[]>();
    for (const tabla of tablas ?? []) {
      for (const celda of tabla.cuadricula?.celdas ?? []) if (celda.baseTabla) basesDeTabla.set(celda.indice, celda.baseTabla);
    }
    const estilos: EstilosHtml = { paginacion: consulta.saltos || consulta.paginasNombradas
      ? limitesDePagina(doc, ventana, marca, fueraDelFlujo, consulta.paginasNombradas) : undefined,
      fondos: consulta.fondos || basesDeTabla.size ? fondosDeImpresion(doc, ventana, marca, basesDeTabla) : undefined,
      capas,
      contenido: consulta.contadores ? cadenas?.contenido ?? contenidoConContadores(doc, ventana, marca, undefined, fueraDelFlujo)
        : consulta.contenido || capas?.sustituirPseudos ? contenidoDeImpresion(doc, ventana, marca) : undefined,
      cadenas: cadenas?.cadenas, elementosMargen: margenes?.elementos, tablas };
    if (consulta.anchoSvg !== undefined) estilos.svg = svgDeImpresion(doc, ventana, marca);
    if (consulta.anchoBloques !== undefined) estilos.bloques = bloquesDeAlturaFija(doc, ventana, marca, fueraDelFlujo);
    if (consulta.anchoFlotantes !== undefined) Object.assign(estilos, flotantesDeImpresion(doc, ventana, marca, fueraDelFlujo));
    if (consulta.anchoParrafos !== undefined) estilos.parrafos = parrafosDeImpresion(doc, ventana, marca, fueraDelFlujo);
    return estilos;
  } finally { cancelacion.abort(); marco.remove(); }
}
