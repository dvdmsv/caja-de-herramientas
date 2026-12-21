import { declaracionesDeImpresion } from './html-capas-webview';
import { CAJA_ANONIMA_FLOTANTE } from './html-bloques-anonimos';
import { contenidoVisible } from './html-contadores';
import { salto } from './html-paginacion-webview';
import type { BandaFlotanteHtml, BandaInicialFlotanteHtml, BloqueAnonimoFlotanteHtml, FlujoFlotanteHtml, FragmentacionFlotanteHtml,
  LateralFlotanteHtml, NotaFlotanteHtml, ParrafoDeTablaHtml, TramoFlotanteHtml } from './tipos';

const ESTILOS = new Set([
  'display', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'color', 'background-color', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant',
  'line-height', 'letter-spacing', 'word-spacing', 'white-space', 'direction', 'vertical-align',
  'text-align', 'text-indent', 'text-decoration-line', 'text-transform',
  ...['top', 'right', 'bottom', 'left'].flatMap(lado =>
    [`margin-${lado}`, `padding-${lado}`, ...['width', 'style', 'color'].map(parte => `border-${lado}-${parte}`)]),
]);
const SIN_CAJA = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);
const TEXTO = /[^\t\n\f\r ]/;
const TOLERANCIA = 0.75;
// Las coordenadas de las cajas en Chromium se cuantizan en fracciones de un píxel CSS.
const TOLERANCIA_DE_LINEA = 1 / 32;
const px = (valor: string) => parseFloat(valor) || 0;
const pt = (valor: number) => valor * 0.75;

function ladoFisico(valor: string, direccion: string): string {
  if (valor === 'inline-start') return direccion === 'rtl' ? 'right' : 'left';
  if (valor === 'inline-end') return direccion === 'rtl' ? 'left' : 'right';
  return valor;
}

/** Localiza el primer texto que la maqueta de impresión coloca por debajo del flotante. */
function cortarTexto(bloque: Element, ventana: Window, marca: string,
                     fondo: number): TramoFlotanteHtml['corte'] | null {
  const doc = bloque.ownerDocument, css = ventana.getComputedStyle(bloque);
  if (bloque.computedStyleMap().get('height')?.toString() !== 'auto'
      || bloque.querySelector('img,svg,math,br,table,hr')
      || contenidoVisible(ventana.getComputedStyle(bloque, '::before'))
      || contenidoVisible(ventana.getComputedStyle(bloque, '::after'))) return null;
  const cursor = doc.createTreeWalker(bloque, NodeFilter.SHOW_TEXT), rango = doc.createRange();
  const inicio = bloque.getBoundingClientRect().top + px(css.borderTopWidth) + px(css.paddingTop);
  let umbral: number | undefined, hayTextoAntes = false;
  const centro = (caja: DOMRect) => (caja.top + caja.bottom) / 2;
  while (cursor.nextNode()) {
    const texto = cursor.currentNode as Text;
    if (!TEXTO.test(texto.data) || !texto.parentElement) continue;
    rango.selectNodeContents(texto);
    const cajas = [...rango.getClientRects()].filter(caja => caja.width > 0);
    if (!cajas.length) continue;
    umbral ??= fondo + centro(cajas[0]) - inicio - TOLERANCIA_DE_LINEA;
    if (centro(cajas.at(-1)!) < umbral) {
      hayTextoAntes = true;
      continue;
    }
    let desde = 0, hasta = texto.length;
    while (desde < hasta) {
      const medio = Math.floor((desde + hasta) / 2);
      rango.setStart(texto, medio);
      rango.setEnd(texto, medio + 1);
      if (centro(rango.getBoundingClientRect()) >= umbral) hasta = medio;
      else desde = medio + 1;
    }
    if (desde === texto.length) continue;
    const posicion = texto.data.slice(desde).search(TEXTO);
    if (posicion < 0) continue;
    if (!hayTextoAntes && !TEXTO.test(texto.data.slice(0, desde))) return null;
    const padre = texto.parentElement, indice = padre.getAttribute(marca);
    if (indice === null) return null;
    const textos = [...padre.childNodes].filter(nodo => nodo.nodeType === Node.TEXT_NODE);
    return { padre: Number(indice), texto: textos.indexOf(texto), posicion: desde + posicion };
  }
  return undefined;
}

function cajaNormal(css: CSSStyleDeclaration): boolean {
  return css.display === 'block' && css.position === 'static' && css.cssFloat === 'none'
    && css.writingMode === 'horizontal-tb' && css.transform === 'none' && css.overflowX === 'visible'
    && css.columnCount === 'auto' && css.columnWidth === 'auto';
}

type Lateral = { elemento: Element; lado: LateralFlotanteHtml['lado']; desde: number; reserva: number; arriba: number; fondo: number; ancho: number };

function medirLateral(flotante: Element, css: CSSStyleDeclaration, izquierda: number, derecha: number): Lateral | undefined {
  const lado = ladoFisico(css.cssFloat, css.direction);
  if ((lado !== 'left' && lado !== 'right')
      || css.position !== 'static' || css.transform !== 'none'
      || css.writingMode !== 'horizontal-tb' || flotante.namespaceURI !== 'http://www.w3.org/1999/xhtml'
      || salto(css.breakAfter, css.direction) || flotante.querySelector('table') || flotante.closest('table')) return;
  const caja = flotante.getBoundingClientRect();
  const izqFlotante = caja.left - px(css.marginLeft), derFlotante = caja.right + px(css.marginRight);
  const reserva = derFlotante - izqFlotante, arriba = caja.top - px(css.marginTop), fondo = caja.bottom + px(css.marginBottom);
  const desde = lado === 'left' ? izqFlotante - izquierda : derecha - derFlotante;
  if (caja.width <= 0 || reserva <= 0 || desde < -TOLERANCIA || derecha - izquierda - desde - reserva <= 1 || fondo <= arriba) return;
  const horizontal = px(css.paddingLeft) + px(css.paddingRight) + px(css.borderLeftWidth) + px(css.borderRightWidth);
  return { elemento: flotante, lado, desde: Math.max(0, desde), reserva, arriba, fondo, ancho: caja.width - horizontal };
}

function mismoCorte(a: NonNullable<TramoFlotanteHtml['corte']>, b: TramoFlotanteHtml['corte']): boolean {
  return a.padre === b?.padre && a.texto === b.texto && a.posicion === b.posicion;
}

type BandaMedida = BandaFlotanteHtml & { limite: number; fin: number; contenido?: number };
type BandaLateral = BandaMedida & { lateral: Lateral; reservaLateral: number; anteriores: Lateral[] };
type BandaInicial = BandaMedida & { desde: number; izquierda: number; derecha: number };
type MedicionFlotante = { flujo: FlujoFlotanteHtml; fuente: Element[]; fondo: number };

function ordenarBandas(laterales: Lateral[]): BandaLateral[] {
  const lados = { left: [] as Lateral[][], right: [] as Lateral[][] };
  for (const lateral of laterales) {
    const lado = lados[lateral.lado];
    const banda = lado.find(([primera]) => Math.abs(primera.desde - lateral.desde) <= TOLERANCIA);
    if (banda) banda.push(lateral);
    else lado.push([lateral]);
  }
  const bandas: BandaLateral[] = [];
  for (const lado of Object.values(lados)) {
    lado.sort(([a], [b]) => a.desde - b.desde);
    let limite = -Infinity, siguiente: number | undefined;
    for (const notas of lado.reverse()) {
      const lateral = notas.at(-1)!;
      // La columna se conserva hasta que termina la última nota interior de este margen.
      limite = Math.max(lateral.fondo, limite);
      const reservaLateral = siguiente === undefined ? lateral.reserva : siguiente - notas[0].desde;
      bandas.push({ lateral, reservaLateral, anteriores: notas.slice(0, -1), limite, fin: limite, texto: [], inicioTexto: 0 });
      siguiente = notas[0].desde;
    }
  }
  return bandas.reverse().sort((a, b) => b.limite - a.limite);
}

function espacioOcupado(laterales: Lateral[], altura: number) {
  const reserva = { left: 0, right: 0 };
  for (const { lado, desde, arriba, fondo, reserva: anchura } of laterales) {
    if (arriba <= altura + TOLERANCIA && fondo > altura + TOLERANCIA) {
      reserva[lado] = Math.max(reserva[lado], desde + anchura);
    }
  }
  return reserva;
}

function bandasIniciales(laterales: Lateral[]): BandaInicial[] {
  const ultima = Math.max(...laterales.map(lateral => lateral.arriba));
  const alturas = laterales.flatMap(({ arriba, fondo }) => fondo < ultima - TOLERANCIA ? [arriba, fondo] : [arriba])
    .sort((a, b) => a - b).filter((y, i, todas) => i === 0 || y > todas[i - 1] + TOLERANCIA);
  const fases: BandaInicial[] = [];
  for (let i = 1; i < alturas.length; i++) {
    const desde = alturas[i - 1], limite = alturas[i], reserva = espacioOcupado(laterales, desde);
    fases.push({ desde, limite, fin: limite, texto: [], inicioTexto: 0, izquierda: reserva.left, derecha: reserva.right });
  }
  return fases;
}

function registrarBloque(bloque: Element, css: CSSStyleDeclaration, caja: DOMRect, inicio: number,
                         bandas: BandaMedida[], ventana: Window, marca: string): boolean {
  const indice = Number(bloque.getAttribute(marca));
  let anterior: TramoFlotanteHtml['corte'];
  let inferior = inicio;
  for (const banda of bandas) {
    const inicioTexto = inferior;
    inferior = Math.max(inferior, banda.fin);
    if (inicioTexto >= banda.limite - TOLERANCIA_DE_LINEA || caja.top >= banda.limite - TOLERANCIA_DE_LINEA) continue;
    const corte = caja.bottom > banda.limite + TOLERANCIA_DE_LINEA
      ? cortarTexto(bloque, ventana, marca, banda.limite) : undefined;
    if (corte === null) return false;
    if (anterior && mismoCorte(anterior, corte)) continue;
    if (!anterior && !banda.texto.length) banda.inicioTexto = pt(caja.top - inicioTexto);
    banda.texto.push({ indice, corte });
    if (!corte) {
      banda.contenido = caja.bottom + px(css.marginBottom);
      banda.fin = Math.max(banda.fin, banda.contenido);
      break;
    }
    banda.contenido = banda.limite;
    anterior = corte;
  }
  return true;
}

function bloquesDelLateral(flotante: Element, ventana: Window, marca: string): Element[] | undefined {
  const estilo = ventana.getComputedStyle(flotante);
  if (estilo.overflowX !== 'visible' || estilo.breakInside.startsWith('avoid')
      || estilo.getPropertyValue('box-decoration-break') === 'clone'
      || flotante.computedStyleMap().get('height')?.toString() !== 'auto'
      || contenidoVisible(ventana.getComputedStyle(flotante, '::before'))
      || contenidoVisible(ventana.getComputedStyle(flotante, '::after'))) return;
  const visibles = [...flotante.children].filter(hijo => ventana.getComputedStyle(hijo).display !== 'none');
  const bloques = visibles.filter(hijo => cajaNormal(ventana.getComputedStyle(hijo)));
  if (bloques.length && (bloques.length !== visibles.length || [...flotante.childNodes]
    .some(nodo => nodo.nodeType === Node.TEXT_NODE && TEXTO.test(nodo.nodeValue ?? '')))) return;
  if (bloques.some(bloque => !bloque.hasAttribute(marca) || bloque.querySelector('table'))) return;
  return bloques.length ? bloques : [flotante];
}

function fragmentacion(flotantes: Element[], texto: Element[], ventana: Window, marca: string): FragmentacionFlotanteHtml | undefined {
  const indice = (elemento: Element) => Number(elemento.getAttribute(marca));
  const columnas = flotantes.map(flotante => bloquesDelLateral(flotante, ventana, marca));
  const parrafos = [...columnas.flatMap(columna => columna ?? []), ...texto].flatMap((elemento): ParrafoDeTablaHtml[] => {
    const css = ventana.getComputedStyle(elemento);
    if (css.breakInside.startsWith('avoid') || css.getPropertyValue('box-decoration-break') === 'clone'
        || !['normal', 'pre-line'].includes(css.whiteSpace) || elemento.computedStyleMap().get('height')?.toString() !== 'auto'
        || [...elemento.children].some(hijo => !ventana.getComputedStyle(hijo).display.startsWith('inline'))
        || elemento.querySelector('img,svg,math,hr') || contenidoVisible(ventana.getComputedStyle(elemento, '::before'))
        || contenidoVisible(ventana.getComputedStyle(elemento, '::after'))) return [];
    return [{ indice: indice(elemento), inicio: pt(px(css.marginTop) + px(css.paddingTop) + px(css.borderTopWidth)),
      fin: pt(px(css.marginBottom) + px(css.paddingBottom) + px(css.borderBottomWidth)),
      interlineado: pt(px(css.lineHeight) || px(css.fontSize) * 1.2), huerfanas: Math.max(1, px(css.orphans) || 2),
      viudas: Math.max(1, px(css.widows) || 2), justificar: css.textAlign === 'justify',
      saltosDeLinea: css.whiteSpace === 'pre-line' }];
  });
  const porIndice = new Map(parrafos.map(parrafo => [parrafo.indice, parrafo]));
  const dividibles = columnas.map(columna => {
    if (!columna) return false;
    if (columna.length > 1) return true;
    const unico = columna[0], parrafo = porIndice.get(indice(unico));
    return !!parrafo && pt(unico.getBoundingClientRect().height) + pt(TOLERANCIA)
      >= parrafo.interlineado * (parrafo.huerfanas + parrafo.viudas - 1);
  });
  if (!dividibles.some(Boolean)) return;
  const laterales = flotantes.map((flotante, i) => {
    const bloques = dividibles[i] ? columnas[i]! : [flotante];
    const estilo = ventana.getComputedStyle(flotante);
    const fin = bloques.includes(flotante) ? 0
      : pt(px(estilo.marginBottom) + px(estilo.paddingBottom) + px(estilo.borderBottomWidth));
    return { indice: indice(flotante), bloques: bloques.map(indice), fin, divisible: dividibles[i] };
  });
  return { laterales, parrafos };
}

function medirFlotante(flotante: Element, doc: Document, ventana: Window, marca: string,
                       fueraDelFlujo?: ReadonlySet<Element>, hasta?: Element): MedicionFlotante | undefined {
  const padre = flotante.parentElement;
  if (!padre) return;
  const padreCss = ventana.getComputedStyle(padre);
  if (!['block', 'flow-root'].includes(padreCss.display) || padreCss.writingMode !== 'horizontal-tb'
      || padreCss.columnCount !== 'auto' || padreCss.columnWidth !== 'auto') return;
  const cajaPadre = padre.getBoundingClientRect();
  const izquierda = cajaPadre.left + px(padreCss.borderLeftWidth) + px(padreCss.paddingLeft);
  const derecha = cajaPadre.right - px(padreCss.borderRightWidth) - px(padreCss.paddingRight);
  const ancho = derecha - izquierda;
  const primero = medirLateral(flotante, ventana.getComputedStyle(flotante), izquierda, derecha);
  if (!primero || primero.desde > TOLERANCIA) return;
  const indice = (elemento: Element) => Number(elemento.getAttribute(marca));
  const bloques: { elemento: Element; normal: CSSStyleDeclaration; caja: DOMRect }[] = [];
  const laterales = [primero];
  let largo = primero, finBloque = primero.arriba;
  for (let hermano = flotante.nextSibling; hermano && hermano !== hasta; hermano = hermano.nextSibling) {
    if (hermano.nodeType === Node.TEXT_NODE && TEXTO.test(hermano.nodeValue ?? '')) return;
    if (hermano.nodeType !== Node.ELEMENT_NODE) continue;
    const bloque = hermano as Element, normal = ventana.getComputedStyle(bloque);
    if (fueraDelFlujo?.has(bloque) || normal.display === 'none' || SIN_CAJA.has(bloque.tagName)) continue;
    if (ladoFisico(normal.clear, normal.direction) === largo.lado || normal.clear === 'both' || salto(normal.breakBefore, normal.direction)) break;
    const siguiente = bloque.getBoundingClientRect();
    if (siguiente.top - px(normal.marginTop) >= largo.fondo - TOLERANCIA && normal.cssFloat !== 'none') break;
    if (normal.cssFloat !== 'none') {
      if (!bloque.hasAttribute(marca)) return;
      const nuevo = medirLateral(bloque, normal, izquierda, derecha);
      if (!nuevo || nuevo.arriba < primero.arriba - TOLERANCIA) return;
      if (nuevo.arriba < finBloque - TOLERANCIA) return;
      const reserva = espacioOcupado([...laterales, nuevo], nuevo.arriba);
      if (ancho - reserva.left - reserva.right <= 1) return;
      if (nuevo.desde > TOLERANCIA && !laterales.some(lateral => lateral.lado === nuevo.lado && lateral.desde <= TOLERANCIA)) return;
      laterales.push(nuevo);
      if (nuevo.fondo > largo.fondo) largo = nuevo;
      continue;
    }
    if (siguiente.top >= largo.fondo - TOLERANCIA_DE_LINEA) break;
    if (!cajaNormal(normal) || !bloque.hasAttribute(marca) || bloque.querySelector('table')
        || salto(normal.breakAfter, normal.direction) || siguiente.top < primero.arriba - TOLERANCIA) return;
    bloques.push({ elemento: bloque, normal, caja: siguiente });
    finBloque = siguiente.bottom;
    if (siguiente.bottom > largo.fondo + TOLERANCIA_DE_LINEA) break;
  }
  if (!bloques.length && !hasta && padre !== doc.body && padreCss.display !== 'flow-root' && padreCss.overflowX === 'visible') return;
  const iniciales = bandasIniciales(laterales), bandas = ordenarBandas(laterales);
  // Las dos posiciones históricas más interiores pueden ocupar el mismo eje en tiempos distintos.
  // Su contenido conserva su ancho aunque la tabla necesite una columna más estrecha para cada una.
  let exceso = bandas.reduce((total, { reservaLateral }) => total + reservaLateral, 0) - ancho + 1;
  for (const lado of ['left', 'right'] as const) {
    if (exceso <= 0) break;
    const interior = bandas.filter(({ lateral }) => lateral.lado === lado).at(-1);
    if (!interior) continue;
    const reducir = Math.min(exceso, Math.max(0, interior.reservaLateral - 1));
    interior.reservaLateral -= reducir;
    exceso -= reducir;
  }
  if (exceso > TOLERANCIA) return;
  const fases = [...iniciales, ...[...bandas].reverse()];
  for (const { elemento, normal, caja } of bloques) {
    if (!registrarBloque(elemento, normal, caja, primero.arriba, fases, ventana, marca)) return;
  }
  let fin = primero.arriba;
  const antes = iniciales.map((banda): BandaInicialFlotanteHtml => {
    fin = Math.max(fin, banda.contenido ?? banda.desde);
    const hueco = Math.max(0, banda.limite - fin);
    fin += hueco;
    const ocupantes = laterales.filter(lateral =>
      lateral.arriba <= banda.desde + TOLERANCIA && lateral.fondo > banda.desde + TOLERANCIA);
    return { texto: banda.texto, inicioTexto: banda.inicioTexto, hueco: pt(hueco), ocupantes: ocupantes.map(lateral => indice(lateral.elemento)),
      izquierda: pt(banda.izquierda), derecha: pt(banda.derecha) };
  });
  const texto = bloques.map(({ elemento }) => elemento);
  const nodos = laterales.map(({ elemento }) => elemento);
  const estilos = [...nodos, ...texto]
    .flatMap(elemento => [elemento, ...elemento.querySelectorAll(`[${marca}]`)]).flatMap(elemento => {
    if (elemento.namespaceURI !== 'http://www.w3.org/1999/xhtml') return [];
    const estilo = declaracionesDeImpresion(ventana, elemento, ESTILOS);
    return estilo ? [{ indice: indice(elemento), estilo }] : [];
  });
  for (const lado of laterales) estilos.push({ indice: indice(lado.elemento),
    estilo: `float:none!important;box-sizing:content-box!important;min-width:0!important;max-width:none!important;width:${pt(lado.ancho)}pt!important` });
  const datos = ({ elemento, reserva, arriba, fondo }: Lateral): NotaFlotanteHtml => {
    const fase = iniciales.findIndex(({ limite }) => Math.abs(limite - arriba) <= TOLERANCIA);
    return { indice: indice(elemento), reserva: pt(reserva), altura: pt(fondo - primero.arriba),
      arranque: fase < 0 ? undefined : { fase, altura: pt(arriba - primero.arriba) } };
  };
  const columnas: LateralFlotanteHtml[] = bandas.map(({ lateral, reservaLateral, anteriores }) =>
    ({ ...datos(lateral), lado: lateral.lado, reserva: pt(reservaLateral),
      reservaDeNota: Math.abs(reservaLateral - lateral.reserva) > TOLERANCIA ? pt(lateral.reserva) : undefined,
      anteriores: anteriores.length ? anteriores.map(datos) : undefined }));
  const ultimoInicio = iniciales.at(-1)?.limite ?? primero.arriba;
  const geometria = bandas.map(({ texto, inicioTexto }, i): BandaFlotanteHtml => {
    const desde = Math.max(ultimoInicio, bandas[i + 1]?.limite ?? ultimoInicio);
    const { left, right } = espacioOcupado(laterales, desde);
    return { texto, inicioTexto, reserva: { izquierda: pt(left), derecha: pt(right) } };
  });
  return { fuente: laterales.map(({ elemento }) => elemento), fondo: largo.fondo,
    flujo: { indice: indice(flotante), ancho: pt(ancho), laterales: columnas,
      antes: antes.length ? antes : undefined, bandas: geometria,
      estilos, fragmentacion: fragmentacion(nodos, texto, ventana, marca) } };
}

function medirReubicaciones({ flujo, fuente }: MedicionFlotante, doc: Document, ventana: Window, marca: string,
                           fueraDelFlujo?: ReadonlySet<Element>): FlujoFlotanteHtml['reubicaciones'] {
  if (fuente.length < 2) return;
  const orden = new Map(flujo.laterales.flatMap((lateral) => [...(lateral.anteriores ?? []), lateral]
    .map(nota => [nota.indice, nota] as const)));
  const deOrigen = fuente.map(nodo => orden.get(Number(nodo.getAttribute(marca)))!);
  const candidatos: { i: number; alturaPrevia: number; alturaSiguiente: number; previo: FlujoFlotanteHtml }[] = [];
  let alturaPrevia = 0;
  for (let i = 1; i < fuente.length; i++) {
    alturaPrevia = Math.max(alturaPrevia, deOrigen[i - 1].altura);
    const siguiente = deOrigen[i];
    if (siguiente.altura <= alturaPrevia + pt(TOLERANCIA) || flujo.fragmentacion?.laterales[i].divisible) continue;
    const previo = medirFlotante(fuente[0], doc, ventana, marca, fueraDelFlujo, fuente[i]);
    if (previo?.fuente.length === i) candidatos.push({ i, alturaPrevia, alturaSiguiente: siguiente.altura, previo: previo.flujo });
  }
  const reubicaciones: NonNullable<FlujoFlotanteHtml['reubicaciones']> = [];
  const estilos = new Map<Element, string | null>();
  try {
    for (const { i, alturaPrevia, alturaSiguiente, previo } of candidatos) {
      for (let j = estilos.size; j < i; j++) {
        const nodo = fuente[j] as HTMLElement;
        estilos.set(nodo, nodo.getAttribute('style'));
        nodo.style.setProperty('display', 'none', 'important');
      }
      const resto = medirFlotante(fuente[i], doc, ventana, marca, fueraDelFlujo);
      if (resto?.fuente.length === fuente.length - i && resto.fuente.every((nodo, j) => fuente[i + j] === nodo)) {
        reubicaciones.push({ alturaPrevia, alturaSiguiente, previo, resto: resto.flujo });
      }
    }
  } finally {
    for (const [nodo, estilo] of estilos) {
      if (estilo === null) nodo.removeAttribute('style');
      else nodo.setAttribute('style', estilo);
    }
  }
  return reubicaciones.length ? reubicaciones : undefined;
}

function tramosEnLinea(padre: Element, ventana: Window, marca: string, fueraDelFlujo?: ReadonlySet<Element>) {
  const tramos: { desde: number; nodos: ChildNode[] }[] = [];
  const hijos = [...padre.childNodes];
  let trasNota = false, desde = 0, visible = false;
  for (const [i, nodo] of hijos.entries()) {
    const elemento = nodo.nodeType === Node.ELEMENT_NODE ? nodo as Element : undefined;
    const css = elemento && ventana.getComputedStyle(elemento);
    if (css?.display === 'none' && elemento && !SIN_CAJA.has(elemento.tagName)) continue;
    if (elemento && css && (css.cssFloat !== 'none' || !css.display.startsWith('inline') || css.position !== 'static'
      || fueraDelFlujo?.has(elemento) || SIN_CAJA.has(elemento.tagName)
      || elemento.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !elemento.hasAttribute(marca))) {
      if (trasNota && visible) tramos.push({ desde, nodos: hijos.slice(desde, i) });
      trasNota ||= css.cssFloat !== 'none';
      desde = i + 1;
      visible = false;
    } else if (css || nodo.nodeType === Node.TEXT_NODE && TEXTO.test(nodo.nodeValue ?? '')) {
      visible = true;
    }
  }
  if (trasNota && visible) tramos.push({ desde, nodos: hijos.slice(desde) });
  return tramos;
}

function medirRectangulos(cajas: Iterable<DOMRect>): number[] {
  return Array.from(cajas).flatMap(({ left, top, right, bottom }) => [left, top, right, bottom]);
}

function envolverTextoAnonimo(padre: Element, ventana: Window, marca: string,
                              fueraDelFlujo?: ReadonlySet<Element>) {
  const css = ventana.getComputedStyle(padre);
  if (!['block', 'flow-root'].includes(css.display) || padre.closest('table') || css.writingMode !== 'horizontal-tb') return [];
  const tramos = tramosEnLinea(padre, ventana, marca, fueraDelFlujo);
  if (!tramos.length) return [];
  const doc = padre.ownerDocument, rango = doc.createRange();
  const posicion = (nodos: ChildNode[]) => {
    rango.setStartBefore(nodos[0]);
    rango.setEndAfter(nodos.at(-1)!);
    return medirRectangulos(rango.getClientRects());
  };
  const hermanos = [...padre.children];
  const geometria = () => [
    ...hermanos.map(hermano => medirRectangulos(hermano.getClientRects())),
    ...tramos.map(({ nodos }) => posicion(nodos)),
  ];
  const enLinea = tramos.flatMap(({ nodos }) => nodos.flatMap(nodo => nodo.nodeType === Node.ELEMENT_NODE
    ? [nodo as Element, ...(nodo as Element).querySelectorAll(`[${marca}]`)] : []));
  const estilos = () => enLinea.map(elemento => declaracionesDeImpresion(ventana, elemento, ESTILOS));
  const estilosOriginales = estilos();
  const original = geometria();
  const envueltos = tramos.map(({ desde, nodos }) => {
    const caja = doc.createElement('banda-anonima');
    caja.style.cssText = CAJA_ANONIMA_FLOTANTE;
    padre.insertBefore(caja, nodos[0]);
    caja.append(...nodos);
    return { caja, desde, cantidad: nodos.length };
  });
  const envuelta = geometria();
  if (envuelta.every((cajas, i) => cajas.length === original[i].length
      && cajas.every((valor, j) => Math.abs(valor - original[i][j]) <= 1 / 64))
      && estilos().every((valor, i) => valor === estilosOriginales[i])) return envueltos;
  // Los selectores de hijos y hermanos pueden cambiar al hacer visible la caja anónima.
  for (const { caja } of envueltos) caja.replaceWith(...caja.childNodes);
  return [];
}

export function flotantesDeImpresion(doc: Document, ventana: Window, marca: string,
                                    fueraDelFlujo?: ReadonlySet<Element>) {
  const originales = [...doc.querySelectorAll(`[${marca}]`)];
  let siguienteIndice = originales.reduce((siguiente, elemento) => Math.max(siguiente, Number(elemento.getAttribute(marca)) + 1), 0);
  const padres = new Set(originales.flatMap(elemento => {
    if (!elemento.parentElement?.hasAttribute(marca) || fueraDelFlujo?.has(elemento)) return [];
    const css = ventana.getComputedStyle(elemento);
    return css.cssFloat !== 'none' && css.display !== 'none' ? [elemento.parentElement] : [];
  }));
  const anonimos: BloqueAnonimoFlotanteHtml[] = [];
  for (const padre of padres) {
    for (const { caja, desde, cantidad } of envolverTextoAnonimo(padre, ventana, marca, fueraDelFlujo)) {
      const indice = siguienteIndice++;
      caja.setAttribute(marca, String(indice));
      anonimos.push({ indice, padre: Number(padre.getAttribute(marca)), desde, cantidad });
    }
  }
  const salida: FlujoFlotanteHtml[] = [];
  const ocupados = new Set<Element>();
  const fondos = new Map<Element, number>();
  for (const elemento of doc.body.querySelectorAll(`[${marca}]`)) {
    if (ocupados.has(elemento) || fueraDelFlujo?.has(elemento) || !elemento.parentElement) continue;
    const css = ventana.getComputedStyle(elemento);
    if (css.cssFloat === 'none' || css.display === 'none') continue;
    const caja = elemento.getBoundingClientRect(), previo = fondos.get(elemento.parentElement) ?? -Infinity;
    fondos.set(elemento.parentElement, Math.max(previo, caja.bottom + px(css.marginBottom)));
    if (caja.top - px(css.marginTop) < previo - TOLERANCIA) continue;
    const medidas = medirFlotante(elemento, doc, ventana, marca, fueraDelFlujo);
    if (!medidas) continue;
    medidas.flujo.reubicaciones = medirReubicaciones(medidas, doc, ventana, marca, fueraDelFlujo);
    salida.push(medidas.flujo);
    for (const raiz of medidas.fuente) {
      ocupados.add(raiz);
      for (const descendiente of raiz.querySelectorAll('*')) ocupados.add(descendiente);
    }
    fondos.set(elemento.parentElement, Math.max(previo, medidas.fondo));
  }
  const usados = new Set<number>();
  const registrar = (flujo: FlujoFlotanteHtml) => {
    for (const { indice } of flujo.estilos) usados.add(indice);
    for (const { previo, resto } of flujo.reubicaciones ?? []) {
      registrar(previo);
      registrar(resto);
    }
  };
  if (anonimos.length) for (const flujo of salida) registrar(flujo);
  return { flotantes: salida, bloquesAnonimos: anonimos.filter(({ indice }) => usados.has(indice)) };
}
