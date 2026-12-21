import type { BloqueDeAlturaFijaHtml, MarcaDePaginaHtml, PaginacionHtml, SaltoDePagina, SaltoHtml } from './tipos';

const BLOQUES = new Set([
  'block', 'flow-root', 'list-item', 'flex', 'grid', 'table', 'table-row', 'table-row-group', 'table-header-group',
  'table-footer-group', 'table-caption',
]);
const REEMPLAZADOS = new Set(['IMG', 'SVG', 'MATH', 'HR', 'BR', 'CANVAS']);
const SIN_FLUJO = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'HEAD']);

export function salto(valor: string, direccion: string): SaltoDePagina | undefined {
  if (valor === 'page' || valor === 'always') return 'always';
  if (valor === 'left' || valor === 'right') return valor;
  if (valor === 'recto') return direccion === 'rtl' ? 'left' : 'right';
  if (valor === 'verso') return direccion === 'rtl' ? 'right' : 'left';
  return undefined;
}

export function bloquesDeAlturaFija(doc: Document, ventana: Window, marca: string,
                                    fueraDelFlujo?: ReadonlySet<Element>): BloqueDeAlturaFijaHtml[] {
  const bloques: BloqueDeAlturaFijaHtml[] = [];
  const conBordes: { elemento: Element; bloque: BloqueDeAlturaFijaHtml; contenido: boolean }[] = [];
  const pendientes = [...doc.body.children].reverse();
  const puntos = (valor: string) => (parseFloat(valor) || 0) * 0.75;
  while (pendientes.length) {
    const elemento = pendientes.pop()!;
    if (fueraDelFlujo?.has(elemento) || REEMPLAZADOS.has(elemento.tagName) || SIN_FLUJO.has(elemento.tagName)) continue;
    const estilo = ventana.getComputedStyle(elemento);
    if (!['block', 'flow-root', 'contents'].includes(estilo.display) || estilo.cssFloat !== 'none'
      || ['absolute', 'fixed', 'sticky'].includes(estilo.position) || estilo.columnCount !== 'auto' || estilo.columnWidth !== 'auto') continue;
    const altura = elemento.computedStyleMap?.().get('height');
    const id = elemento.getAttribute(marca);
    if (id !== null && estilo.display === 'block' && estilo.transform === 'none' && estilo.writingMode === 'horizontal-tb'
      && altura && 'unit' in altura && altura.unit === 'px'
      && elemento.scrollHeight <= elemento.clientHeight + 1) {
      const relleno = puntos(estilo.paddingTop), superior = puntos(estilo.borderTopWidth), inferior = puntos(estilo.borderBottomWidth);
      const contenido = estilo.boxSizing === 'content-box';
      const declarado = puntos(altura.toString()), usado = puntos(estilo.height);
      const dimension = Math.abs(declarado - usado) < 1 / 64 ? declarado : usado;
      const alto = dimension + (contenido ? relleno + puntos(estilo.paddingBottom) + superior + inferior : 0);
      if (alto > 0) {
        const bloque: BloqueDeAlturaFijaHtml = { indice: Number(id), alto, inicio: relleno + superior,
          margenSuperior: puntos(estilo.marginTop),
          antes: !!salto(estilo.breakBefore, estilo.direction), despues: !!salto(estilo.breakAfter, estilo.direction) };
        bloques.push(bloque);
        if (superior || inferior) {
          bloque.bordes = [superior, inferior];
          conBordes.push({ elemento, bloque, contenido });
        }
        continue;
      }
    }
    for (let i = elemento.children.length - 1; i >= 0; i--) pendientes.push(elemento.children[i]);
  }
  if (conBordes.length) conZoomDeMedicion(doc, ventana, 12, () => {
    // El WebView redondea el borde al píxel. Medir a mayor escala conserva los grosores de impresión.
    for (const { elemento, bloque, contenido } of conBordes) {
      const caja = ventana.getComputedStyle(elemento);
      const superior = puntos(caja.borderTopWidth), inferior = puntos(caja.borderBottomWidth);
      const [anteriorSuperior, anteriorInferior] = bloque.bordes!;
      bloque.inicio += superior - anteriorSuperior;
      if (contenido) bloque.alto += superior + inferior - anteriorSuperior - anteriorInferior;
      bloque.bordes = [superior, inferior];
    }
  });
  return bloques;
}

export function conZoomDeMedicion<T>(doc: Document, ventana: Window, factor: number, medir: () => T): T {
  const raiz = doc.documentElement;
  const previo = raiz.getAttribute('style');
  const zoom = parseFloat(ventana.getComputedStyle(raiz).getPropertyValue('zoom')) || 1;
  try {
    raiz.style.setProperty('zoom', String(factor * zoom), 'important');
    return medir();
  } finally {
    if (previo === null) raiz.removeAttribute('style');
    else raiz.setAttribute('style', previo);
  }
}

function combinar(primero: SaltoHtml | undefined, siguiente: SaltoHtml): SaltoHtml {
  // En un límite compartido, el último valor forzado manda. Una cara concreta prevalece sobre un salto genérico.
  return primero && siguiente.valor === 'always' && primero.valor !== 'always'
    ? { ...siguiente, valor: primero.valor } : siguiente;
}

export function limitesDePagina(doc: Document, ventana: Window, marca: string, fueraDelFlujo?: ReadonlySet<Element>,
                               nombradas = false): PaginacionHtml {
  type Bloque = { indice: number; inicio: number; nombre: string; grupo: number; cuerpo: boolean; propio: boolean };
  type Cierre = { indice: number; inicio: number; despues?: SaltoDePagina; bloque?: Bloque };
  type Limite = { antes?: SaltoHtml; despues?: SaltoHtml };
  const pendientes: (Node | Cierre)[] = [doc.body];
  const puntos = new Map<number, Limite>(), despues = new Set<number>();
  const bloques: Bloque[] = [], marcas: { posicion: number; marca: MarcaDePaginaHtml }[] = [];
  let posicion = 0, previo: { indice: number; fin: number } | undefined;
  const registrarPagina = () => {
    const bloque = bloques.at(-1), anterior = marcas.at(-1)?.marca;
    if (!bloque || (anterior?.nombre === bloque.nombre && anterior.grupo === bloque.grupo)) return;
    const inicio = bloques.find(b => b.inicio === posicion && b.nombre === bloque.nombre && b.grupo === bloque.grupo);
    const ancla = inicio ?? (previo?.fin === posicion ? previo : undefined);
    if (!ancla) return;
    const lugar = inicio ? inicio.cuerpo ? 'dentro' : 'antes' : 'despues';
    const padre = bloques[bloques.indexOf(inicio ?? bloque) - 1];
    marcas.push({ posicion, marca: { indice: ancla.indice, lugar, nombre: bloque.nombre, grupo: bloque.grupo,
      padre: padre?.nombre ?? '', grupoPadre: padre?.grupo ?? -1 } });
    if (posicion > 0 && bloque.nombre && bloque.nombre !== anterior?.nombre) {
      const punto = puntos.get(posicion) ?? {};
      if (!punto.antes) {
        punto.antes = previo?.fin === posicion ? { indice: previo.indice, lugar: 'despues', valor: 'always' }
          : { indice: ancla.indice, lugar: lugar === 'despues' ? 'despues' : 'antes', valor: 'always' };
      }
      puntos.set(posicion, punto);
    }
  };
  while (pendientes.length) {
    const item = pendientes.pop()!;
    if ('indice' in item) {
      if (item.bloque) {
        if (item.bloque.propio && item.inicio === posicion && item.bloque.nombre !== marcas.at(-1)?.marca.nombre) {
          registrarPagina();
          posicion++;
        }
        bloques.pop();
      }
      if (item.despues) {
        const punto = puntos.get(posicion) ?? {};
        punto.despues = combinar(punto.despues, { indice: item.indice, lugar: 'despues', valor: item.despues });
        puntos.set(posicion, punto);
        despues.add(item.indice);
      }
      if (item.inicio < posicion) previo = { indice: item.indice, fin: posicion };
      continue;
    }
    if (item.nodeType === Node.TEXT_NODE) {
      if (item.textContent?.trim()) {
        registrarPagina();
        posicion++;
      }
      continue;
    }
    if (item.nodeType !== Node.ELEMENT_NODE) continue;
    const elemento = item as Element;
    const etiqueta = elemento.tagName.toUpperCase();
    if (SIN_FLUJO.has(etiqueta)) continue;
    if (fueraDelFlujo?.has(elemento)) {
      // Un salto antes del siguiente bloque debe quedar después de esta asignación.
      previo = undefined;
      continue;
    }
    const estilo = ventana.getComputedStyle(elemento);
    if (estilo.display === 'none' || ['fixed', 'absolute'].includes(estilo.position)) continue;
    const id = elemento.getAttribute(marca);
    let bloque: Bloque | undefined;
    if (nombradas && id !== null && BLOQUES.has(estilo.display) && estilo.cssFloat === 'none') {
      const padre = bloques.at(-1), valor = estilo.getPropertyValue('page').trim();
      const propio = valor !== '' && valor.toLowerCase() !== 'auto';
      const raiz = !padre ? ventana.getComputedStyle(doc.documentElement).getPropertyValue('page').trim() : '';
      bloque = { indice: Number(id), inicio: posicion, propio, cuerpo: elemento === doc.body,
        nombre: propio ? valor : padre?.nombre ?? (raiz.toLowerCase() === 'auto' ? '' : raiz),
        grupo: propio ? Number(id) : padre?.grupo ?? -1 };
      bloques.push(bloque);
    }
    if (id !== null && elemento !== doc.body && BLOQUES.has(estilo.display) && estilo.cssFloat === 'none') {
      const indice = Number(id);
      const antes = salto(estilo.breakBefore || estilo.pageBreakBefore, estilo.direction);
      if (antes && posicion > 0) {
        const punto = puntos.get(posicion) ?? {};
        const destino: SaltoHtml = punto.antes ?? (previo?.fin === posicion
          ? { indice: previo.indice, lugar: 'despues', valor: antes } : { indice, lugar: 'antes', valor: antes });
        punto.antes = combinar(punto.antes, { ...destino, valor: antes });
        puntos.set(posicion, punto);
      }
      pendientes.push({ indice, inicio: posicion, despues: salto(estilo.breakAfter || estilo.pageBreakAfter, estilo.direction), bloque });
    } else if (bloque) {
      pendientes.push({ indice: bloque.indice, inicio: posicion, bloque });
    }
    // Los límites entre filas pertenecen al paginador de tablas. Un separador de bloque no cabe dentro de una fila.
    if (REEMPLAZADOS.has(etiqueta) || etiqueta === 'TABLE') {
      registrarPagina();
      posicion++;
    }
    else for (let i = elemento.childNodes.length - 1; i >= 0; i--) pendientes.push(elemento.childNodes[i]);
  }
  const nombres = marcas.map(({ posicion, marca }) => {
    const punto = puntos.get(posicion);
    const salto = punto?.antes ? combinar(punto.despues, punto.antes).valor : punto?.despues?.valor;
    return { ...marca, salto };
  });
  if (![...puntos.values()].some(punto => punto.antes)) return { saltos: [], anular: [], nombres };
  const saltos: SaltoHtml[] = [];
  for (const [pos, punto] of puntos) {
    if (pos === 0 || pos === posicion) continue;
    const { antes, despues } = punto;
    if (antes && despues) saltos.push({ ...despues, valor: combinar(despues, antes).valor });
    else if (antes) saltos.push(antes);
    else if (despues) saltos.push(despues);
  }
  const forzados = new Set(saltos.filter(s => s.lugar === 'despues').map(s => s.indice));
  return { saltos, anular: [...despues].filter(indice => !forzados.has(indice)), nombres };
}
