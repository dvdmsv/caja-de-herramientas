import { conZoomDeMedicion, salto } from './html-paginacion-webview';
import { longitudCss } from './html-medidas-fondo';
import type { CeldaExtendidaHtml, CeldaPaginableHtml, FilaHtml, TablaHtml } from './tipos';

function columnasDeTabla(tabla: HTMLTableElement, filas: HTMLTableRowElement[], ventana: Window, marca: string): TablaHtml['medidas'] {
  if (tabla.querySelector(':scope > colgroup, :scope > col')) return;
  const total = filas.reduce((maximo, fila) =>
    Math.max(maximo, [...fila.cells].reduce((columnas, celda) => columnas + celda.colSpan, 0)), 0);
  const regular = filas.find(fila => fila.cells.length === total && [...fila.cells].every(celda => celda.colSpan === 1));
  if (!regular || !total) return;
  const ancho = tabla.getBoundingClientRect().width * 0.75;
  if (ancho <= 0) return;
  const celdas = filas.flatMap(fila => {
    let columna = 0;
    return [...fila.cells].map(celda => {
      const css = ventana.getComputedStyle(celda), extension = celda.colSpan;
      columna += extension;
      return { indice: Number(celda.getAttribute(marca) ?? NaN), columna: columna - extension, extension,
        relleno: ((parseFloat(css.paddingLeft) || 0) + (parseFloat(css.paddingRight) || 0)) * 0.75 };
    });
  });
  return celdas.every(({ indice }) => Number.isInteger(indice))
    ? { ancho, regular: [...regular.cells].map(celda => Number(celda.getAttribute(marca))), celdas } : undefined;
}

function titulosDeTabla(tabla: HTMLTableElement, ventana: Window, marca: string): TablaHtml['titulos'] {
  const estilo = ventana.getComputedStyle(tabla);
  if (estilo.cssFloat !== 'none' || ['fixed', 'absolute'].includes(estilo.position)) return;
  const arriba: number[] = [], abajo: number[] = [];
  for (const hijo of tabla.children) {
    if (hijo.tagName !== 'CAPTION' || !hijo.hasAttribute(marca)) continue;
    const css = ventana.getComputedStyle(hijo);
    if (css.display === 'none') continue;
    (css.captionSide === 'bottom' ? abajo : arriba).push(Number(hijo.getAttribute(marca)));
  }
  if (!arriba.length && !abajo.length) return;
  const ancho = tabla.getBoundingClientRect().width * 0.75;
  const puntos = (valor: string) => (parseFloat(valor) || 0) * 0.75;
  return ancho > 0 ? { arriba, abajo, ancho, izquierda: puntos(estilo.marginLeft), derecha: puntos(estilo.marginRight),
    margenInferior: abajo.length ? 0 : puntos(estilo.marginBottom) } : undefined;
}

function alturaDeContenido(celda: HTMLTableCellElement, css: CSSStyleDeclaration): number | undefined {
  // El marco no carga imágenes. Sus cajas y las tablas anidadas se conservan unidas.
  if (celda.querySelector('img,svg,math,table,canvas,video')) return;
  const rango = celda.ownerDocument.createRange();
  rango.selectNodeContents(celda);
  const caja = rango.getBoundingClientRect();
  const linea = parseFloat(css.lineHeight) || (parseFloat(css.fontSize) || 0) * 1.2;
  const relleno = [css.paddingTop, css.paddingBottom]
    .reduce((total, valor) => total + (parseFloat(valor) || 0), 0);
  const tabla = celda.closest('table');
  const colapsados = tabla && celda.ownerDocument.defaultView?.getComputedStyle(tabla).borderCollapse === 'collapse';
  const bordes = (parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth)) * (colapsados ? 0.5 : 1);
  let alto = 0;
  if (caja.height > 0) {
    alto = caja.height <= linea ? linea : Math.max(caja.height + (linea - (parseFloat(css.fontSize) || 0)), linea);
  }
  return (alto + relleno + bordes) * 0.75;
}

function ubicarCeldas(fila: HTMLTableRowElement, ventana: Window, marca: string, indiceFila: number, finGrupo: number,
                      ocupadas: number[], extensiones?: CeldaExtendidaHtml[]): { celdas: NonNullable<FilaHtml['celdas']>; columnas: number } {
  let columna = 0;
  const celdas: NonNullable<FilaHtml['celdas']> = [];
  for (const celda of fila.cells) {
    const atributo = celda.getAttribute(marca), css = ventana.getComputedStyle(celda);
    if (atributo === null || css.display !== 'table-cell') continue;
    while ((ocupadas[columna] ?? 0) > indiceFila) columna++;
    const indice = Number(atributo), columnas = celda.colSpan;
    const hasta = Math.min(finGrupo, celda.rowSpan ? indiceFila + celda.rowSpan : finGrupo);
    celdas.push({ indice, columna });
    if (hasta > indiceFila + 1 || celda.rowSpan !== 1) {
      extensiones?.push({ indice, desde: indiceFila, hasta, columna, columnas, alturaContenido: alturaDeContenido(celda, css) });
      for (let i = columna; i < columna + columnas; i++) ocupadas[i] = hasta;
    }
    columna += columnas;
  }
  return { celdas, columnas: columna };
}

function medirColumnas(tabla: HTMLTableElement, filas: HTMLTableRowElement[], ventana: Window, marca: string): number[] | undefined {
  const grupos = tabla.querySelectorAll<HTMLTableColElement>(':scope > colgroup, :scope > col');
  let total = [...grupos].reduce((suma, grupo) => suma + ([...grupo.querySelectorAll<HTMLTableColElement>(':scope > col')]
    .reduce((cantidad, col) => cantidad + col.span, 0) || grupo.span), 0);
  let anterior: HTMLElement | null = null, ocupadas: number[] = [];
  for (const [i, fila] of filas.entries()) {
    if (fila.parentElement !== anterior) {
      anterior = fila.parentElement;
      ocupadas = [];
    }
    total = Math.max(total, ubicarCeldas(fila, ventana, marca, i, filas.length, ocupadas).columnas);
  }
  const grupo = tabla.ownerDocument.createElement('tbody'), fila = grupo.insertRow();
  grupo.style.setProperty('display', 'table-row-group', 'important');
  fila.style.setProperty('display', 'table-row', 'important');
  for (let i = 0; i < total; i++) {
    const celda = fila.insertCell();
    celda.style.cssText = 'display:table-cell!important;visibility:hidden!important;height:0!important;width:auto!important;padding:0!important;border:0!important';
  }
  tabla.append(grupo);
  try {
    const anchos = [...fila.cells].map(celda => celda.getBoundingClientRect().width * 0.75);
    return anchos.length && anchos.every(ancho => ancho > 0) ? anchos : undefined;
  } finally { grupo.remove(); }
}

function cuadriculaDeTabla(tabla: HTMLTableElement, filas: HTMLTableRowElement[], ventana: Window, marca: string,
                           fijarColumnas: boolean): TablaHtml['cuadricula'] {
  const factorBorde = ventana.getComputedStyle(tabla).borderCollapse === 'collapse' ? 0.5 : 1;
  const celdas = filas.flatMap(fila => [...fila.cells].flatMap(celda => {
    const atributo = celda.getAttribute(marca), css = ventana.getComputedStyle(celda);
    if (atributo === null || css.display !== 'table-cell') return [];
    const borde = factorBorde * (parseFloat(css.borderLeftWidth) + parseFloat(css.borderRightWidth));
    const extra = css.boxSizing === 'border-box' ? parseFloat(css.paddingLeft) + parseFloat(css.paddingRight) + borde : 0;
    const ancho = (parseFloat(css.width) - extra) * 0.75;
    return Number.isFinite(ancho) && ancho > 0 ? [{ indice: Number(atributo), ancho, rellenoSuperior: parseFloat(css.paddingTop) * 0.75 }] : [];
  }));
  const ancho = tabla.getBoundingClientRect().width * 0.75;
  return ancho > 0 && celdas.length
    ? { ancho, celdas, columnas: fijarColumnas ? medirColumnas(tabla, filas, ventana, marca) : undefined } : undefined;
}

const CONTENEDORES = new Set(['ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'HEADER', 'MAIN', 'SECTION']);
const puntos = (valor: string) => (parseFloat(valor) || 0) * 0.75;

const anchoDeclarado = (elemento: HTMLElement) => elemento.computedStyleMap?.().get('width')?.toString() ?? 'auto';
const visible = (color: string) => color !== 'transparent' && !/^rgba\(.*?,\s*0\s*\)$/.test(color);
const colorRgb = (color: string) => /^rgba?\(/.test(color);

function bordeHorizontal(css: CSSStyleDeclaration): number {
  return puntos(css.borderLeftWidth) + puntos(css.borderRightWidth);
}

function anchoDeBordeUniforme(tabla: HTMLTableElement, ventana: Window): number | undefined {
  const lados = (css: CSSStyleDeclaration) =>
    [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth].map(puntos);
  let ancho: number | undefined;
  for (const fila of tabla.rows) for (const celda of fila.cells) {
    const estilo = ventana.getComputedStyle(celda);
    if (estilo.display !== 'table-cell') continue;
    const bordes = lados(estilo);
    ancho ??= bordes[0];
    if (bordes.some(borde => borde !== ancho)) return;
  }
  const cajas = [tabla, ...tabla.rows, ...tabla.querySelectorAll(':scope > :is(thead,tbody,tfoot,colgroup,col), :scope > colgroup > col')];
  if (cajas.some(caja => lados(ventana.getComputedStyle(caja)).some(Boolean))) return;
  return ancho;
}

function cuadriculaFija(tabla: HTMLTableElement, filas: HTMLTableRowElement[], ventana: Window, marca: string,
                       anchoCss: string, separacion: number, bordes: Map<Element, number>, colapsado?: number): TablaHtml['cuadricula'] {
  const estilo = ventana.getComputedStyle(tabla);
  const restringida = estilo.maxWidth !== 'none' || puntos(estilo.minWidth) > 0;
  const absoluto = restringida || anchoCss.includes('%') ? undefined : longitudCss(anchoCss, 0);
  const anchoUsado = absoluto ?? puntos(estilo.width);
  const extrasTabla = colapsado ?? ((bordes.get(tabla) ?? 0) + puntos(estilo.paddingLeft) + puntos(estilo.paddingRight));
  const ancho = anchoUsado - (estilo.boxSizing === 'border-box' ? extrasTabla : 0);
  if (ancho <= 0) return;
  const columnas: (number | undefined)[] = [];
  const coloresDeColumna: string[][] = [];
  const gruposDeColumna = tabla.querySelectorAll<HTMLTableColElement>(':scope > colgroup, :scope > col');
  for (const grupo of gruposDeColumna) {
    const estiloGrupo = ventana.getComputedStyle(grupo);
    if (estiloGrupo.display === 'none') continue;
    const hijas = [...grupo.querySelectorAll<HTMLTableColElement>(':scope > col')];
    for (const col of hijas.length ? hijas : [grupo]) {
      const estiloCol = ventana.getComputedStyle(col);
      if (estiloCol.display === 'none') continue;
      const colores = (col === grupo ? [estiloGrupo.backgroundColor]
        : [estiloGrupo.backgroundColor, estiloCol.backgroundColor]).filter(visible);
      const medida = longitudCss(anchoDeclarado(col), ancho);
      for (let i = 0; i < col.span; i++) {
        columnas.push(medida);
        coloresDeColumna.push(colores);
      }
    }
  }
  const conFondos = coloresDeColumna.some(colores => colores.length);
  const fondosTrasladados = new Set<number>();
  const fondosDeFila = new Map<Element, string>();
  if (conFondos) {
    const gruposDeFila = new Set(filas.map(fila => fila.parentElement!));
    for (const caja of [...gruposDeFila, ...filas]) {
      const css = ventana.getComputedStyle(caja);
      if (css.backgroundImage !== 'none' || css.visibility !== 'visible' || css.opacity !== '1') return;
      if (!visible(css.backgroundColor)) continue;
      if (!colorRgb(css.backgroundColor) || !caja.hasAttribute(marca)) return;
      fondosDeFila.set(caja, css.backgroundColor);
      fondosTrasladados.add(Number(caja.getAttribute(marca)));
    }
  }
  const celdas: {
    indice: number; columna: number; extension: number; extras: number; rellenoSuperior: number; baseTabla?: string[];
  }[] = [];
  const primeras: { columna: number; extension: number; exterior: number }[] = [];
  let anterior: HTMLElement | null = null, ocupadas: number[] = [];
  const finDeGrupo = new Map<HTMLElement | null, number>();
  for (const [i, fila] of filas.entries()) finDeGrupo.set(fila.parentElement, i + 1);
  let total = columnas.length;
  for (const [i, fila] of filas.entries()) {
    if (fila.parentElement !== anterior) {
      anterior = fila.parentElement;
      ocupadas = [];
    }
    const posiciones = ubicarCeldas(fila, ventana, marca, i, finDeGrupo.get(anterior)!, ocupadas);
    if (!i) total = Math.max(total, posiciones.columnas);
    else if (posiciones.columnas > total) return;
    const posicionesPorCelda = new Map(posiciones.celdas.map(celda => [celda.indice, celda]));
    for (const celda of fila.cells) {
      if (!celda.hasAttribute(marca)) continue;
      const posicion = posicionesPorCelda.get(Number(celda.getAttribute(marca)));
      if (!posicion) continue;
      const css = ventana.getComputedStyle(celda);
      // Cada celda ocupa la mitad de cada borde compartido.
      const extras = (colapsado ?? bordes.get(celda) ?? 0) + puntos(css.paddingLeft) + puntos(css.paddingRight);
      let baseTabla: string[] | undefined;
      if (conFondos) {
        if (css.visibility !== 'visible' || css.opacity !== '1' || css.emptyCells === 'hide' || !colorRgb(css.backgroundColor)) return;
        // La referencia asigna todo el fondo a la columna donde comienza la celda combinada.
        const colores = [...(coloresDeColumna[posicion.columna] ?? []), fondosDeFila.get(fila.parentElement!), fondosDeFila.get(fila)]
          .filter((color): color is string => color !== undefined);
        if (colores.length) baseTabla = colores;
      }
      celdas.push({ ...posicion, extension: celda.colSpan, extras, rellenoSuperior: puntos(css.paddingTop), baseTabla });
      if (!i) {
        const medida = longitudCss(anchoDeclarado(celda), ancho);
        if (medida !== undefined) primeras.push({ columna: posicion.columna, extension: celda.colSpan,
          exterior: css.boxSizing === 'border-box' ? Math.max(medida, extras) : medida + extras });
      }
    }
  }
  if (!total || !celdas.length) return;
  // CSS 2.1: mandan las columnas declaradas, después las celdas de la primera fila.
  while (columnas.length < total) columnas.push(undefined);
  for (const { columna, extension, exterior } of primeras) {
    const pendientes: number[] = [];
    let restante = exterior - separacion * (extension - 1);
    for (let j = columna; j < columna + extension; j++) {
      const asignado = columnas[j];
      if (asignado === undefined) pendientes.push(j);
      else restante -= asignado;
    }
    for (const j of pendientes) columnas[j] = Math.max(0, restante / pendientes.length);
  }
  const huecos = separacion * (total + 1);
  const suma = columnas.reduce<number>((total, columna) => total + (columna ?? 0), 0);
  const libres = columnas.filter(columna => columna === undefined).length;
  const espacio = Math.max(0, ancho - suma - huecos);
  const anchos = columnas.map(columna => libres ? columna ?? espacio / libres : columna! + espacio / total);
  const medidas = celdas.map(({ indice, columna, extension, extras, rellenoSuperior, baseTabla }) => ({
    indice, rellenoSuperior, baseTabla,
    ancho: anchos.slice(columna, columna + extension).reduce((suma, medida) => suma + medida, separacion * (extension - 1)) - extras,
  }));
  if (medidas.some(celda => celda.ancho <= 0)) return;
  return { ancho: Math.max(ancho, suma + huecos), celdas: medidas, fija: true, anchosFijos: anchos,
    fondosTrasladados: fondosTrasladados.size ? [...fondosTrasladados] : undefined };
}
const seCorta = (css: CSSStyleDeclaration) => css.getPropertyValue('box-decoration-break') !== 'clone';

function contenidoPaginable(celda: HTMLTableCellElement, ventana: Window, marca: string,
                           proporcion: number): CeldaPaginableHtml | undefined {
  const tablas: number[] = [], bloques: number[] = [];
  const cajas: CeldaPaginableHtml['cajas'] = [], parrafos: CeldaPaginableHtml['parrafos'] = [];
  const cajaCelda = ventana.getComputedStyle(celda);
  const visitar = (contenedor: Element): boolean => {
    let paginable = false, bloquesPropios = 0;
    for (const hijo of contenedor.children) {
      const identificador = hijo.getAttribute(marca), estilo = ventana.getComputedStyle(hijo);
      if (identificador === null || estilo.display === 'none') continue;
      const indice = Number(identificador);
      if (hijo.tagName === 'TABLE') {
        if (hijo.getClientRects().length) {
          tablas.push(indice);
          paginable = true;
        }
        continue;
      }
      if (estilo.display === 'contents' || estilo.display.startsWith('inline')) continue;
      bloques.push(indice);
      bloquesPropios++;
      const normal = estilo.display === 'block' && estilo.cssFloat === 'none' && estilo.position === 'static'
        && !estilo.breakInside.startsWith('avoid') && estilo.columnCount === 'auto' && estilo.columnWidth === 'auto';
      if (!normal) continue;
      const contenedorNormal = CONTENEDORES.has(hijo.tagName)
        && estilo.overflowX === 'visible' && estilo.overflowY === 'visible'
        && hijo.computedStyleMap?.().get('height')?.toString() === 'auto';
      const parrafo = hijo.tagName === 'P' || (contenedorNormal && [...hijo.children].every(descendiente =>
        ventana.getComputedStyle(descendiente).display.startsWith('inline')));
      if (parrafo && seCorta(estilo) && ['normal', 'pre-line'].includes(estilo.whiteSpace)) {
        const inicio = puntos(estilo.marginTop) + puntos(estilo.paddingTop) + puntos(estilo.borderTopWidth);
        const fin = puntos(estilo.marginBottom) + puntos(estilo.paddingBottom) + puntos(estilo.borderBottomWidth);
        const interlineado = (parseFloat(estilo.lineHeight) || parseFloat(estilo.fontSize) * 1.2) * 0.75;
        const huerfanas = Math.max(1, parseInt(estilo.orphans, 10) || 2), viudas = Math.max(1, parseInt(estilo.widows, 10) || 2);
        parrafos.push({ indice, inicio, fin, interlineado, huerfanas, viudas, justificar: estilo.textAlign === 'justify' });
        paginable ||= hijo.getBoundingClientRect().height * 0.75 >= interlineado * (huerfanas + viudas - 1);
      } else if (contenedorNormal && visitar(hijo)) {
        cajas.push({ indice, recortar: seCorta(estilo) });
        paginable = true;
      }
    }
    return paginable || bloquesPropios > 1;
  };
  if (!visitar(celda)) return;
  const arriba = puntos(cajaCelda.paddingTop) + proporcion * puntos(cajaCelda.borderTopWidth);
  const abajo = puntos(cajaCelda.paddingBottom) + proporcion * puntos(cajaCelda.borderBottomWidth);
  // La cabecera o el pie repetidos pueden mantener el borde común después del corte.
  const recortar = seCorta(cajaCelda), colapsado = proporcion === 0.5;
  return { indice: Number(celda.getAttribute(marca)),
    inicio: recortar ? colapsado ? puntos(cajaCelda.paddingTop) : arriba : 0,
    fin: recortar ? colapsado ? puntos(cajaCelda.paddingBottom) : abajo : 0,
    total: arriba + abajo, tablas, bloques, cajas, parrafos };
}

function continuacionDeFila(fila: HTMLTableRowElement, ventana: Window, marca: string,
                            proporcion: number): FilaHtml['continuacion'] {
  const celdas: CeldaPaginableHtml[] = [], recortadas: number[] = [], hermanas: HTMLTableCellElement[] = [];
  for (const celda of fila.cells) {
    if (!celda.hasAttribute(marca)) continue;
    const css = ventana.getComputedStyle(celda);
    if (css.display !== 'table-cell') continue;
    if (seCorta(css)) recortadas.push(Number(celda.getAttribute(marca)));
    const contenido = contenidoPaginable(celda, ventana, marca, proporcion);
    if (contenido) celdas.push(contenido);
    else hermanas.push(celda);
  }
  if (!celdas.length) return;
  let altoHermanas = 0;
  for (const hermana of hermanas) {
    const alto = alturaDeContenido(hermana, ventana.getComputedStyle(hermana));
    if (alto === undefined) return;
    altoHermanas = Math.max(altoHermanas, alto);
  }
  return { celdas, recortadas, altoHermanas };
}

export function tablasDeImpresion(doc: Document, ventana: Window, marca: string): TablaHtml[] {
  const resultados: TablaHtml[] = [];
  const indice = (elemento: Element) => Number(elemento.getAttribute(marca));
  const primeraVisible = (fila: HTMLTableRowElement) =>
    [...fila.cells].find(celda => celda.hasAttribute(marca) && ventana.getComputedStyle(celda).display === 'table-cell');
  const tablas = [...doc.querySelectorAll<HTMLTableElement>(`table[${marca}]`)].filter(tabla => tabla.getClientRects().length);
  const padres = new Map(tablas.map(tabla => [tabla, tabla.parentElement?.closest('table')]));
  const contenedoras = new Set(padres.values());
  const separadas = tablas.filter(tabla => ventana.getComputedStyle(tabla).borderCollapse !== 'collapse');
  const candidatasFijas = new Map(tablas.flatMap(tabla => {
    const ancho = anchoDeclarado(tabla);
    if (ventana.getComputedStyle(tabla).tableLayout !== 'fixed' || ancho === 'auto') return [];
    const columnas = tabla.querySelectorAll(':scope > col, :scope > colgroup, :scope > colgroup > col');
    const incompatibles = [...columnas].some(columna => {
      const estilo = ventana.getComputedStyle(columna);
      return estilo.backgroundImage !== 'none' || !colorRgb(estilo.backgroundColor)
        || estilo.visibility !== 'visible' || estilo.opacity !== '1' || bordeHorizontal(estilo) > 0
        || puntos(estilo.borderTopWidth) > 0 || puntos(estilo.borderBottomWidth) > 0;
    });
    return incompatibles ? [] : [[tabla, ancho] as const];
  }));
  const bordesFijos = new Map<Element, number>();
  const bordesColapsadosFijos = new Map<Element, number>();
  // El WebView ajusta border-spacing al píxel físico antes de devolver los dos valores.
  const espaciados = separadas.length || candidatasFijas.size ? conZoomDeMedicion(doc, ventana, 24,
    () => {
      for (const tabla of candidatasFijas.keys()) {
        const estilo = ventana.getComputedStyle(tabla);
        if (estilo.borderCollapse === 'collapse') {
          const ancho = anchoDeBordeUniforme(tabla, ventana);
          if (ancho !== undefined) bordesColapsadosFijos.set(tabla, ancho);
          continue;
        }
        bordesFijos.set(tabla, bordeHorizontal(estilo));
        for (const fila of tabla.rows) for (const celda of fila.cells) bordesFijos.set(celda, bordeHorizontal(ventana.getComputedStyle(celda)));
      }
      return new Map(separadas.map(tabla => {
        const [horizontal, vertical = horizontal] = ventana.getComputedStyle(tabla).borderSpacing.split(/\s+/).map(puntos);
        return [tabla, { horizontal, vertical }];
      }));
    }) : undefined;
  for (const tabla of tablas) {
    const anidada = !!padres.get(tabla), contieneAnidadas = contenedoras.has(tabla);
    let cabecera: number | undefined, pie: number | undefined, primeraFilaPie: HTMLTableRowElement | undefined;
    let rellenoSuperiorCabecera: number[] | undefined, rellenoSuperiorPie: number[] | undefined;
    let rellenoInferiorPie: number[] | undefined;
    const estiloTabla = ventana.getComputedStyle(tabla);
    const bordesColapsados = estiloTabla.borderCollapse === 'collapse';
    const ejes = espaciados?.get(tabla);
    const independiente = !!ejes && ejes.horizontal !== ejes.vertical;
    const espaciadoSuperior = ejes?.horizontal ?? 0;
    const rellenoSuperior = (fila: HTMLTableRowElement, grupo: Element): number[] | undefined => {
      if (!contieneAnidadas || anidada || !espaciadoSuperior || grupo.firstElementChild !== fila) return;
      const rellenos = [...fila.cells].map(celda => puntos(ventana.getComputedStyle(celda).paddingTop));
      return rellenos.length && rellenos.every(relleno => relleno >= espaciadoSuperior) ? rellenos : undefined;
    };
    const proporcion = bordesColapsados ? 0.5 : 1;
    const filas: FilaHtml[] = [];
    const nodosFilas: HTMLTableRowElement[] = [];
    const extensiones: CeldaExtendidaHtml[] = [];
    const visiblesTotales: HTMLTableRowElement[] = [];
    for (const grupo of tabla.children) {
      if (!['THEAD', 'TBODY', 'TFOOT'].includes(grupo.tagName)) continue;
      const estilo = ventana.getComputedStyle(grupo);
      if (estilo.display === 'none') continue;
      const visibles = [...grupo.children].filter((fila): fila is HTMLTableRowElement =>
        fila.tagName === 'TR' && fila.hasAttribute(marca) && ventana.getComputedStyle(fila).display === 'table-row');
      if (!visibles.length) continue;
      visiblesTotales.push(...visibles);
      if (estilo.display === 'table-header-group' && cabecera === undefined) {
        cabecera = indice(grupo);
        rellenoSuperiorCabecera = rellenoSuperior(visibles[0], grupo);
        continue;
      }
      if (estilo.display === 'table-footer-group' && pie === undefined) {
        pie = indice(grupo);
        primeraFilaPie = visibles[0];
        rellenoSuperiorPie = rellenoSuperior(primeraFilaPie, grupo);
        rellenoInferiorPie = [...visibles.at(-1)!.cells].map(celda => puntos(ventana.getComputedStyle(celda).paddingBottom));
        continue;
      }
      const inicio = filas.length, finGrupo = inicio + visibles.length;
      const hayExtensiones = visibles.some(fila => [...fila.cells].some(celda => celda.hasAttribute('rowspan')));
      const ocupadas: number[] = [];
      for (const fila of visibles) {
        const css = ventana.getComputedStyle(fila);
        const continuacion = continuacionDeFila(fila, ventana, marca, proporcion);
        nodosFilas.push(fila);
        filas.push({ indice: indice(fila), antes: salto(css.breakBefore, css.direction), continuacion,
          despues: salto(css.breakAfter, css.direction),
          celdas: hayExtensiones ? ubicarCeldas(fila, ventana, marca, filas.length, finGrupo, ocupadas, extensiones).celdas : undefined });
      }
      const primera = filas[filas.length - visibles.length], ultima = filas.at(-1)!;
      primera.antes ??= salto(estilo.breakBefore, estilo.direction);
      ultima.despues ??= salto(estilo.breakAfter, estilo.direction);
    }
    const titulos = titulosDeTabla(tabla, ventana, marca);
    const tieneContinuaciones = filas.some(fila => fila.continuacion);
    if (contieneAnidadas || tieneContinuaciones) {
      for (const [i, fila] of nodosFilas.entries()) {
        const celda = primeraVisible(fila);
        if (celda) filas[i].primeraCelda = indice(celda);
      }
    }
    const fijarCuadricula = anidada || contieneAnidadas || tieneContinuaciones || extensiones.length > 0 || independiente;
    const anchoFijo = candidatasFijas.get(tabla);
    const primeraFila = cabecera === undefined ? nodosFilas[0] : visiblesTotales.find(fila => indice(fila.parentElement!) === cabecera);
    const posPrimera = primeraFila ? visiblesTotales.indexOf(primeraFila) : 0;
    const ordenadas = posPrimera > 0 ? visiblesTotales.slice(posPrimera).concat(visiblesTotales.slice(0, posPrimera)) : visiblesTotales;
    const bordeFijo = bordesColapsadosFijos.get(tabla);
    const fija = anchoFijo && !fijarCuadricula && (!bordesColapsados || bordeFijo !== undefined)
      ? cuadriculaFija(tabla, ordenadas, ventana, marca, anchoFijo, ejes?.horizontal ?? 0, bordesFijos, bordeFijo) : undefined;
    if (filas.length && (titulos || fija || fijarCuadricula || cabecera !== undefined || pie !== undefined || filas.some(fila => fila.antes || fila.despues))) {
      const celdaPie = primeraFilaPie && (contieneAnidadas || tieneContinuaciones) ? primeraVisible(primeraFilaPie) : undefined;
      const espaciar = independiente || extensiones.some(extension => extension.hasta - extension.desde > 1);
      const cuadricula = fija ?? (fijarCuadricula ? cuadriculaDeTabla(tabla, visiblesTotales, ventana, marca,
        (contieneAnidadas || tieneContinuaciones) && extensiones.length > 0 || espaciar && !!ejes?.horizontal) : undefined);
      const espaciadoEjes = espaciar && (!ejes?.horizontal || cuadricula?.columnas)
        ? { horizontal: ejes?.horizontal ?? 0, vertical: ejes?.vertical ?? 0, columnas: cuadricula?.columnas } : undefined;
      const espaciadoDeContinuacion = ejes?.vertical && fija?.anchosFijos ? { ...ejes, columnas: fija.anchosFijos } : undefined;
      const cajasOcultas = espaciadoEjes || espaciadoDeContinuacion ? [...tabla.querySelectorAll(`:scope > :is(thead,tbody,tfoot)[${marca}],`
        + `:scope > :is(thead,tbody,tfoot) > tr[${marca}],:scope > :is(thead,tbody,tfoot) > tr > :is(th,td)[${marca}]`)]
        .filter(caja => ventana.getComputedStyle(caja).display === 'none').map(indice) : undefined;
      resultados.push({ indice: indice(tabla), bordesColapsados, espaciadoSuperior: espaciadoSuperior || undefined,
        espaciadoEjes, espaciadoDeContinuacion, cajasOcultas, anidada, contieneAnidadas, cabecera, pie, filas,
        primeraFilaPie: primeraFilaPie ? indice(primeraFilaPie) : undefined, primeraCeldaPie: celdaPie ? indice(celdaPie) : undefined,
        rellenoSuperiorCabecera, rellenoSuperiorPie, rellenoInferiorPie,
        medidas: fijarCuadricula || fija ? undefined : columnasDeTabla(tabla, visiblesTotales, ventana, marca),
        titulos, extensiones: extensiones.length ? extensiones : undefined,
        cuadricula });
    }
  }
  return resultados;
}
