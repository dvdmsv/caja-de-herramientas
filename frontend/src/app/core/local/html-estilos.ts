import { defaultTreeAdapter as arbolHtml, html, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { adaptarCapasHtml, adaptarContenidoGenerado } from './html-contenido';
import { localizarCadenasHtml, type CadenaDeImpresion } from './html-cadenas';
import { adaptarSaltosAnteriores, anclarPaginasHtml } from './html-saltos';
import { insertarBloquesAnonimos } from './html-bloques-anonimos';
import type { BloqueDeAlturaFijaHtml, ConsultarEstilosHtml, ElementoMargenHtml, FlujoFlotanteHtml, FondoHtml, ParrafoDeTablaHtml,
  PresentacionSvgHtml, TablaHtml } from './tipos';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];
const ANTES = /(?:^|[^-\w])(?:page-)?break-before\b/i;
const FONDO_CSS = /data:image\/|\b(?:repeating-)?(?:linear|radial)-gradient\(|(?:^|[^-\w])(?:background(?:-color|-clip)?|border(?:-(?:top|right|bottom|left))?(?:-color|-style)?|border(?:-(?:top|bottom)-(?:left|right))?-radius)\s*:/i;
const ATRIBUTO_CSS = /\battr\(/i;
const CONTADOR_CSS = /\bcounters?\(/i;
const CAPA_CSS = /@layer\b/i;
const CADENA_CSS = /\bstring-set\s*:/i;
const ELEMENTO_MARGEN_CSS = /\brunning\(/i;
const PAGINAS_NOMBRADAS_CSS = /(?:^|[^-\w])page\s*:/i;
const ALTURA_CSS = /(?:^|[^-\w])(?:height|block-size)\s*:/i;
const FLOTANTE_CSS = /(?:^|[^-\w])float\s*:/i;

export async function prepararEstilosHtml(raiz: DefaultTreeAdapterMap['parentNode'], consultar: ConsultarEstilosHtml,
                                          ancho: number, pistas?: string, cssMarkdown?: string):
  Promise<{ elementos: Elemento[]; fondos: FondoHtml[]; tablas: TablaHtml[]; svg: PresentacionSvgHtml[];
    bloques: BloqueDeAlturaFijaHtml[]; flotantes: FlujoFlotanteHtml[]; cadenas: CadenaDeImpresion[]; elementosMargen: ElementoMargenHtml[];
    parrafos: ParrafoDeTablaHtml[]; paginas: ReturnType<typeof anclarPaginasHtml> } | undefined> {
  const pendientes: { nodo: Nodo; dentroDeTabla: boolean }[] = [{ nodo: raiz, dentroDeTabla: false }];
  const elementos: Elemento[] = [];
  const rasteres: Elemento['attrs'] = [];
  const consulta: Parameters<ConsultarEstilosHtml>[2] = {
    saltos: false, fondos: false, contenido: false, contadores: false, anchoParrafos: cssMarkdown ? undefined : ancho,
  };
  while (pendientes.length) {
    const { nodo, dentroDeTabla } = pendientes.pop()!;
    const esTabla = arbolHtml.isElementNode(nodo) && nodo.tagName === 'table';
    if ('childNodes' in nodo) {
      for (const hijo of nodo.childNodes) pendientes.push({ nodo: hijo, dentroDeTabla: dentroDeTabla || esTabla });
    }
    if (!arbolHtml.isElementNode(nodo)) continue;
    elementos.push(nodo);
    const svgEnLinea = nodo.tagName === 'svg' && nodo.namespaceURI === html.NS.SVG;
    const imagen = nodo.tagName === 'img' ? nodo.attrs.find(a => a.name === 'src') : undefined;
    const svgEnDatos = imagen && /^data:image\/svg\+xml/i.test(imagen.value.trim());
    if (svgEnLinea || svgEnDatos) consulta.anchoSvg = ancho;
    if (esTabla) consulta.anchoTablas = ancho;
    if (cssMarkdown) {
      if (!dentroDeTabla && imagen && !svgEnDatos && /^data:image\//i.test(imagen.value.trim())) rasteres.push(imagen);
      continue;
    }
    if (consulta.saltos && consulta.fondos && consulta.contadores && consulta.capas && consulta.cadenas
        && consulta.elementosMargen && consulta.paginasNombradas && consulta.anchoBloques !== undefined
        && consulta.anchoFlotantes !== undefined) continue;
    const css = nodo.tagName === 'style' ? nodo.childNodes.filter(arbolHtml.isTextNode).map(hijo => hijo.value).join('')
      : nodo.attrs.find(a => a.name === 'style')?.value ?? '';
    consulta.saltos ||= ANTES.test(css);
    consulta.fondos ||= FONDO_CSS.test(css) || nodo.attrs.some(a => a.name === 'background' && FONDO_CSS.test(a.value));
    consulta.contadores ||= CONTADOR_CSS.test(css);
    consulta.contenido ||= consulta.contadores || ATRIBUTO_CSS.test(css);
    consulta.capas ||= CAPA_CSS.test(css);
    consulta.cadenas ||= CADENA_CSS.test(css);
    consulta.elementosMargen ||= ELEMENTO_MARGEN_CSS.test(css);
    consulta.paginasNombradas ||= PAGINAS_NOMBRADAS_CSS.test(css);
    if (consulta.anchoBloques === undefined && ALTURA_CSS.test(css)) consulta.anchoBloques = ancho;
    if (consulta.anchoFlotantes === undefined && FLOTANTE_CSS.test(css)) consulta.anchoFlotantes = ancho;
  }
  if (cssMarkdown && consulta.anchoSvg === undefined && consulta.anchoTablas === undefined) return;
  const marca = `data-impresion-${crypto.randomUUID()}`;
  for (const [indice, nodo] of elementos.entries()) nodo.attrs.push({ name: marca, value: String(indice) });
  try {
    if (consulta.capas && pistas) consulta.pistas = pistas;
    // Los rásteres ajenos a las tablas no intervienen en estas mediciones.
    const fuentes = rasteres.map(atributo => atributo.value);
    let html: string;
    try {
      rasteres.forEach(atributo => { atributo.value = atributo.value.split(',', 1)[0] + ','; });
      html = serialize(raiz);
    } finally {
      rasteres.forEach((atributo, i) => { atributo.value = fuentes[i]; });
    }
    const estilos = await consultar(cssMarkdown ? `<style>${cssMarkdown}</style>${html}` : html, marca, consulta);
    const cadenas = estilos?.cadenas ? localizarCadenasHtml(elementos, estilos.cadenas) : [];
    if (estilos?.capas) adaptarCapasHtml(elementos, estilos.capas);
    const originales = estilos?.contenido && estilos.bloquesAnonimos?.length ? elementos.slice() : elementos;
    if (estilos?.bloquesAnonimos?.length) insertarBloquesAnonimos(elementos, estilos.bloquesAnonimos);
    if (estilos?.paginacion) adaptarSaltosAnteriores(elementos, estilos.paginacion);
    if (estilos?.contenido) adaptarContenidoGenerado(originales, estilos.contenido);
    return { elementos, fondos: estilos?.fondos ?? [], tablas: estilos?.tablas ?? [], bloques: estilos?.bloques ?? [], svg: estilos?.svg ?? [],
      flotantes: estilos?.flotantes ?? [],
      parrafos: estilos?.parrafos ?? [],
      cadenas, elementosMargen: estilos?.elementosMargen ?? [],
      paginas: anclarPaginasHtml(elementos, estilos?.paginacion?.nombres ?? []) };
  } finally {
    elementos.forEach(nodo => { nodo.attrs = nodo.attrs.filter(a => a.name !== marca); });
  }
}
