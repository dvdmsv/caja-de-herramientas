import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type * as MuPDF from 'mupdf';
import { limiteTrazado } from './html-fondos';
import { forzarDespues, separadorDePagina } from './html-saltos';
import { copiarTramoParrafo, marcarParrafo, terminaParrafo, tramoDeParrafo, type ParrafoMedido, type TramoParrafo } from './html-parrafos-tabla';
import type { EspaciadoDeTabla, TablaConEspaciado } from './html-espaciado-tablas';
import type { CeldaExtendidaHtml, FilaHtml, ParrafoDeTablaHtml, SaltoDePagina, TablaHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Hijo = DefaultTreeAdapterMap['childNode'];
type DocumentoMuPdf = MuPDF.Document;
type AbrirHtml = (alto: number) => DocumentoMuPdf;
type Fila = FilaHtml & { nodo: Elemento; grupo: Elemento; celdasClonadas?: Map<number, Elemento>;
  estilosDeCeldas?: Map<Elemento, string | undefined> };
type Fragmento = { desde: number; hasta: number; salto?: SaltoDePagina; espacio?: number; sinPie?: boolean;
  rellenarFila?: boolean; filaPartida?: boolean };
type MedidaCelda = NonNullable<TablaHtml['cuadricula']>['celdas'][number];
type DetalleExtendido = { celda: Elemento; apoyo: Elemento; filaApoyo: number; ancho: number; altura: number;
  inicio?: { celda: Elemento; relleno: number } };
type FragmentoConDetalles = { tabla: Elemento; salto?: SaltoDePagina; detalles: DetalleExtendido[] };
type PieDeFragmento = { tabla: Elemento; padre: NonNullable<Elemento['parentNode']>; titulo?: Elemento;
  espacio: number; celdas: Elemento[]; rellenos: number[]; filaPartida?: Elemento };
type GeometriaDetalles = { celdas: Map<number, MedidaCelda>; alturas: Map<Elemento, number> };
type Medidas = { cabecera: number; pie: number; titulo: number; tituloInferior: number; filas: number[]; espacioInicial?: number };
type Plan = { mover: boolean; fragmentos: Fragmento[]; espacioInicial?: number };
type LimiteFila = { pagina: number; inicio: number; fin: number };
type LimitesDeFilas = Map<Elemento, LimiteFila>;
type TrabajoTabla = {
  tabla: Elemento; filas: Fila[]; cabecera?: Elemento; pie?: Elemento; primeraFilaPie?: Elemento; medidaColumnas?: Elemento;
  bordesColapsados: boolean; espaciadoSuperior: number;
  medirBordesDeFila: boolean; espaciadoDeContinuacion?: EspaciadoDeTabla;
  espaciadoEjes?: EspaciadoDeTabla; marcaOcultos?: string; tablasEspaciadas?: WeakMap<Elemento, TablaConEspaciado>;
  final: Elemento; arriba?: Elemento; abajo?: Elemento; titulos?: TablaHtml['titulos']; columnas?: TablaHtml['medidas'];
  cuadriculaCeldas?: Map<number, MedidaCelda>;
  extensiones: CeldaExtendidaHtml[]; principio: string; idsFilas: string[]; idPie?: string; fin: string;
  titulo?: string; finInferior?: string; anidada: boolean;
  rellenoSuperiorCabecera?: number[]; rellenoSuperiorPie?: number[]; rellenoInferiorPie?: number[];
};
type Interior = {
  trabajo: TrabajoTabla; medidas: Medidas; alturaOriginal: number;
  interiores: Map<Elemento, CeldaInterior[]>; extensionesPorFila: Map<number, CeldaExtendidaHtml[]>;
};
type BloqueInterior = { nodos: Hijo[]; altura: number; parrafo?: ParrafoMedido };
type CajaInterior = { caja: Elemento; contenidos: ContenidoInterior[]; altura: number; inicio: number; fin: number; recortar: boolean };
type ContenidoInterior = Interior | BloqueInterior | CajaInterior;
type CeldaInterior = { nodo: Elemento; contenidos: ContenidoInterior[]; extra: number; inicio: number; fin: number };
type MuestraContenido = Elemento | { nodos: Hijo[]; desde: string; hasta: string; interior?: {
  nodo: Elemento; desde: string; hasta: string; partes: MuestraContenido[]; recortar: boolean;
} };
type ContenidoMedido = Elemento | BloqueInterior | { caja: Elemento; contenidos: ContenidoMedido[]; altura: number;
  inicio: number; fin: number; recortar: boolean };
type CursorTabla = { fila: number; celdas?: CursorInterior[] };
type CursorInterior = CursorTabla & { contenido: number; caja?: CursorInterior };
type TramoInterior = {
  interior: Interior; desde: CursorTabla; hasta: CursorTabla; unidades: (Fila | FilaPartida)[];
  altura: number; salto?: SaltoDePagina;
};
type TramoCaja = { caja: CajaInterior; tramos: TramoContenido[]; primera: boolean; ultima: boolean; altura: number };
type TramoContenido = TramoInterior | TramoParrafo | BloqueInterior | TramoCaja;
type TramosDeCelda = { tramos: TramoContenido[]; cursor: CursorInterior; altura: number; salto?: SaltoDePagina };
type FilaPartida = { fila: Fila; celdas: CeldaInterior[]; partes: TramosDeCelda[]; primera: boolean; ultima: boolean };

const ALTURA_DE_MEDICION = 1_000_000;
const TOLERANCIA = 0.1;
const PRECISION_DEL_FOLIO = 0.001;
const PIXEL_CSS_PT = 0.75;
const REDONDEO_CONTINUACION_PT = 0.25;

function copiarElemento(nodo: Elemento): Elemento {
  return arbolHtml.createElement(nodo.tagName, nodo.namespaceURI, nodo.attrs.map(a => ({ ...a })));
}

function copiarNodo(nodo: Hijo): Hijo {
  if (arbolHtml.isElementNode(nodo)) {
    const copia = copiarElemento(nodo);
    if (nodo.tagName === 'template' && nodo.namespaceURI === html.NS.HTML) {
      const contenido = arbolHtml.createDocumentFragment();
      for (const hijo of arbolHtml.getTemplateContent(nodo as DefaultTreeAdapterMap['template']).childNodes) {
        arbolHtml.appendChild(contenido, copiarNodo(hijo));
      }
      arbolHtml.setTemplateContent(copia as DefaultTreeAdapterMap['template'], contenido);
    } else for (const hijo of nodo.childNodes) arbolHtml.appendChild(copia, copiarNodo(hijo));
    return copia;
  }
  if (arbolHtml.isTextNode(nodo)) return arbolHtml.createTextNode(nodo.value);
  return arbolHtml.createCommentNode(arbolHtml.isCommentNode(nodo) ? nodo.data : '');
}

function agregarEstilo(nodo: Elemento, css: string): void {
  const estilo = nodo.attrs.find(attr => attr.name === 'style');
  if (estilo) estilo.value = `${estilo.value};${css}`;
  else nodo.attrs.push({ name: 'style', value: css });
}

function colocarTitulos(tabla: Elemento, elementos: Elemento[], titulos: TablaHtml['titulos']) {
  const padre = tabla.parentNode;
  if (!titulos || !padre) return {};
  const caja = `width:${titulos.ancho}pt!important;margin-left:${titulos.izquierda}pt!important;margin-right:${titulos.derecha}pt!important`;
  const crear = (indices: number[], superior: boolean) => {
    if (!indices.length) return;
    // La caja sin filas conserva los selectores y la apariencia del caption original.
    const titulo = copiarElemento(tabla);
    const marco = arbolHtml.createElement('div', html.NS.HTML, [
      { name: 'style', value: `display:block!important;${caja};margin-top:0!important;margin-bottom:0!important;padding:0!important;border:0!important` },
    ]);
    const ajuste = superior ? 'margin-bottom:0!important;page-break-after:auto!important' : 'margin-top:0!important';
    agregarEstilo(titulo, `width:100%!important;margin-left:0!important;margin-right:0!important;${ajuste};border:0!important;padding:0!important;background:transparent!important;height:auto!important;min-height:0!important`);
    for (const indice of indices) {
      const nodo = elementos[indice];
      arbolHtml.detachNode(nodo);
      arbolHtml.appendChild(titulo, nodo);
    }
    arbolHtml.appendChild(marco, titulo);
    return marco;
  };
  const arriba = crear(titulos.arriba, true), abajo = crear(titulos.abajo, false);
  agregarEstilo(tabla, caja);
  if (arriba) {
    agregarEstilo(tabla, 'margin-top:0!important;page-break-before:auto!important');
    arbolHtml.insertBefore(padre, arriba, tabla);
  }
  if (abajo) {
    agregarEstilo(tabla, 'margin-bottom:0!important;page-break-after:auto!important');
    const siguiente = padre.childNodes[padre.childNodes.indexOf(tabla) + 1];
    if (siguiente) arbolHtml.insertBefore(padre, abajo, siguiente);
    else arbolHtml.appendChild(padre, abajo);
  }
  return { arriba, abajo };
}

/**
 * Los bordes de cada columna tal y como las reparte MuPDF con la tabla entera.
 * El contenido decide los anchos: cada fragmento por separado daría otros.
 */
function medirColumnas(m: typeof MuPDF, abrirContinuo: () => DocumentoMuPdf, fila: Elemento[]): [number, number][] | undefined {
  const colores = new Map<number, number>(), atributos = fila.map(celda => celda.attrs);
  const cajas = new Map<number, [number, number, number]>();
  for (const [i, celda] of fila.entries()) {
    let marca: number;
    do { marca = crypto.getRandomValues(new Uint32Array(1))[0] & 0xffffff; } while (marca === 0 || marca === 0xffffff || colores.has(marca));
    colores.set(marca, i);
    celda.attrs = celda.attrs.map(atributo => ({ ...atributo }));
    agregarEstilo(celda, `background-color:#${marca.toString(16).padStart(6, '0')}!important`);
  }
  let documento: DocumentoMuPdf;
  try { documento = abrirContinuo(); }
  finally { fila.forEach((celda, i) => { celda.attrs = atributos[i]; }); }
  try {
    for (let pagina = 0; pagina < documento.countPages() && cajas.size < fila.length; pagina++) {
      const folio = documento.loadPage(pagina);
      const dispositivo = new m.Device({
        fillPath: (ruta, _regla, matriz, espacio, canales) => {
          try {
            const columna = espacio.isRGB() ? colores.get(canales.reduce((rgb, canal) => (rgb << 8) | Math.round(canal * 255), 0)) : undefined;
            if (columna === undefined) return;
            const [x0, y0, x1, y1] = limiteTrazado(ruta, matriz), area = (x1 - x0) * (y1 - y0);
            if (area > (cajas.get(columna)?.[2] ?? 0)) cajas.set(columna, [x0, x1, area]);
          } finally { ruta.destroy(); espacio.destroy(); }
        },
      });
      try { folio.run(dispositivo, m.Matrix.identity); dispositivo.close(); }
      finally { dispositivo.destroy(); folio.destroy(); }
    }
  } finally { documento.destroy(); }
  const columnas = fila.map((_, i) => cajas.get(i));
  return columnas.every(caja => caja !== undefined) ? columnas.map(([x0, x1]) => [x0, x1]) : undefined;
}

/** MuPDF no atiende al ancho de `<col>`: se fija el del contenido de cada celda. */
function fijarColumnas(tabla: Elemento, medidas: NonNullable<TablaHtml['medidas']>, columnas: [number, number][], elementos: Elemento[]): () => void {
  const previos = [tabla, ...medidas.celdas.map(({ indice }) => elementos[indice])].map(nodo => [nodo, nodo.attrs] as const);
  for (const [nodo, attrs] of previos) nodo.attrs = attrs.map(atributo => ({ ...atributo }));
  agregarEstilo(tabla, `width:${medidas.ancho}pt !important`);
  for (const { indice, columna, extension, relleno } of medidas.celdas) {
    const ultima = columnas[Math.min(columna + extension, columnas.length) - 1], primera = columnas[columna];
    if (primera && ultima) agregarEstilo(elementos[indice], `width:${Math.max(1, ultima[1] - primera[0] - relleno)}pt !important`);
  }
  return () => { for (const [nodo, attrs] of previos) nodo.attrs = attrs; };
}

function fijarCuadricula(tabla: Elemento, columnas: number[]): Elemento {
  const estilo = 'height:0!important;min-height:0!important;line-height:0!important;padding:0!important;border:0!important;visibility:hidden!important';
  const grupo = arbolHtml.createElement('thead', html.NS.HTML, [{ name: 'style', value: estilo }]);
  const fila = arbolHtml.createElement('tr', html.NS.HTML, [{ name: 'style', value: estilo }]);
  arbolHtml.appendChild(grupo, fila);
  for (const ancho of columnas) {
    arbolHtml.appendChild(fila, arbolHtml.createElement('td', html.NS.HTML, [
      { name: 'style', value: `${estilo};width:${ancho}pt!important` },
    ]));
  }
  // MuPDF vuelve a repartir el ancho de col entre las celdas combinadas de cada fragmento.
  // Una fila sin altura fija las columnas ya resueltas por el WebView.
  const primerGrupo = tabla.childNodes.find(hijo => arbolHtml.isElementNode(hijo) && ['thead', 'tbody', 'tfoot'].includes(hijo.tagName));
  if (primerGrupo) arbolHtml.insertBefore(tabla, grupo, primerGrupo);
  else arbolHtml.appendChild(tabla, grupo);
  return grupo;
}

function saltoEntre(filas: Fila[], limite: number): SaltoDePagina | undefined {
  const antes = filas[limite]?.antes, despues = filas[limite - 1]?.despues;
  return antes === 'always' ? despues ?? antes : antes ?? despues;
}

function cortesDeCeldas(alturas: number[], extensiones: CeldaExtendidaHtml[]): Uint8Array {
  const acumuladas = [0];
  for (const altura of alturas) acumuladas.push(acumuladas.at(-1)! + altura);
  const cambios = new Int32Array(acumuladas.length), bloqueados = new Uint8Array(acumuladas.length);
  for (const { desde, hasta, alturaContenido } of extensiones) {
    let inicio = desde + 1, fin = hasta;
    if (alturaContenido !== undefined) {
      const necesario = acumuladas[desde] + alturaContenido - TOLERANCIA;
      while (inicio < fin) {
        const medio = (inicio + fin) >>> 1;
        if (acumuladas[medio] < necesario) inicio = medio + 1;
        else fin = medio;
      }
    } else inicio = hasta;
    cambios[desde + 1]++;
    cambios[inicio]--;
  }
  let total = 0;
  for (let i = 1; i < cambios.length; i++) {
    total += cambios[i];
    bloqueados[i] = total > 0 ? 1 : 0;
  }
  return bloqueados;
}

function fragmentosDeTabla(filas: Fila[], medidas: Medidas, posicion: number, pagina: number, extensiones: CeldaExtendidaHtml[],
                           espaciadoContinuacion = 0):
  Plan | undefined {
  const fragmentos: Fragmento[] = [];
  const bloqueados = cortesDeCeldas(medidas.filas, extensiones);
  let disponible = pagina - posicion, mover = false, desde = 0;
  while (desde < filas.length) {
    const hueco = medidas.espacioInicial ?? espaciadoContinuacion;
    let altura = medidas.cabecera + medidas.pie + (desde === 0 ? medidas.titulo : -hueco), hasta = desde;
    for (let i = desde; i < filas.length; i++) {
      altura += medidas.filas[i];
      if (altura > disponible + TOLERANCIA) break;
      if (bloqueados[i + 1]) continue;
      hasta = i + 1;
      if (saltoEntre(filas, hasta)) break;
    }
    if (hasta === desde) {
      if (disponible >= pagina - TOLERANCIA) return;
      mover = true;
      disponible = pagina;
      continue;
    }
    fragmentos.push({ desde, hasta, salto: saltoEntre(filas, hasta) });
    desde = hasta;
    disponible = pagina;
  }
  return { mover, fragmentos, espacioInicial: medidas.espacioInicial };
}

function quitarHuecoDeGrupo(grupo: Elemento, rellenos: number[], espaciado: number): void {
  const fila = grupo.childNodes.find(hijo => arbolHtml.isElementNode(hijo) && hijo.tagName === 'tr');
  if (!fila || !arbolHtml.isElementNode(fila)) return;
  const celdas = fila.childNodes.filter(arbolHtml.isElementNode).filter(celda => celda.tagName === 'td' || celda.tagName === 'th');
  if (rellenos.length !== celdas.length) return;
  for (const [i, celda] of celdas.entries()) agregarEstilo(celda, `padding-top:${rellenos[i] - espaciado}pt!important`);
}

function armarTabla(trabajo: TrabajoTabla, hijos: Hijo[], grupos: Set<Elemento | null>, filas: Fila[],
                    primera: boolean, ultima: boolean, { sinPie = false, filaPartida = false, recortarEspacioInicial = false } = {}): Elemento {
  const { tabla, cabecera, pie, medidaColumnas } = trabajo;
  const fragmento = copiarElemento(tabla);
  const seleccion = new Map<Elemento, Elemento[]>();
  let copiaPie: Elemento | undefined, copiaMedida: Elemento | undefined;
  for (const { nodo, grupo } of filas) {
    const contenido = seleccion.get(grupo) ?? [];
    contenido.push(nodo);
    seleccion.set(grupo, contenido);
  }
  for (const hijo of hijos) {
    if (!arbolHtml.isElementNode(hijo) || (sinPie && hijo === pie)) continue;
    const contenido = seleccion.get(hijo);
    if (contenido) {
      const grupo = copiarElemento(hijo);
      for (const fila of contenido) {
        arbolHtml.detachNode(fila);
        arbolHtml.appendChild(grupo, fila);
      }
      arbolHtml.appendChild(fragmento, grupo);
    } else if (hijo === pie || hijo === cabecera || hijo === medidaColumnas || hijo.tagName === 'colgroup' || hijo.tagName === 'col'
      || (hijo.tagName === 'caption' ? ultima : primera && !grupos.has(hijo))) {
      const copia = copiarNodo(hijo) as Elemento;
      if (hijo === pie) copiaPie = copia;
      if (hijo === medidaColumnas) copiaMedida = copia;
      const rellenos = hijo === cabecera && !primera ? trabajo.rellenoSuperiorCabecera
        : hijo === pie && filaPartida ? trabajo.rellenoSuperiorPie : undefined;
      if (rellenos) quitarHuecoDeGrupo(copia, rellenos, trabajo.espaciadoSuperior);
      arbolHtml.appendChild(fragmento, copia);
    }
  }
  const espaciado = recortarEspacioInicial ? trabajo.espaciadoDeContinuacion ?? trabajo.espaciadoEjes : trabajo.espaciadoEjes;
  if (espaciado) trabajo.tablasEspaciadas?.set(fragmento, {
    espaciado, continua: !primera, filaPartida, pie: copiaPie,
    medidaColumnas: copiaMedida, marcaOcultos: trabajo.marcaOcultos,
  });
  return fragmento;
}

function sinIdentificador(nodo: Elemento): Elemento {
  const copia = copiarElemento(nodo);
  copia.attrs = copia.attrs.filter(atributo => atributo.name !== 'id');
  return copia;
}

function contenidoDeCelda(celda: Elemento, tablas: Set<Elemento>, bloques: Set<Elemento>,
                          omitir: (nodo: Elemento) => boolean): (Elemento | Hijo[])[] {
  const contenido: (Elemento | Hijo[])[] = [];
  let enLinea: Hijo[] = [];
  const agregarEnLinea = () => {
    if (enLinea.some(nodo => arbolHtml.isElementNode(nodo) || (arbolHtml.isTextNode(nodo) && nodo.value.trim()))) contenido.push(enLinea);
    enLinea = [];
  };
  for (const hijo of celda.childNodes) {
    if (arbolHtml.isElementNode(hijo)) {
      if (omitir(hijo)) continue;
      if (tablas.has(hijo)) {
        agregarEnLinea();
        contenido.push(hijo);
        continue;
      }
      if (bloques.has(hijo)) {
        agregarEnLinea();
        contenido.push([hijo]);
        continue;
      }
    }
    enLinea.push(hijo);
  }
  agregarEnLinea();
  return contenido;
}

function colocarTramoInterior(tramo: TramoInterior, destino: Elemento, elementos: Elemento[],
                              fragmentosConDetalles: FragmentoConDetalles[]): void {
  const { interior: { trabajo }, desde, hasta, unidades } = tramo;
  const primera = desde.fila === 0 && !desde.celdas, ultima = hasta.fila === trabajo.filas.length;
  const inicio = desde.fila, fin = inicio + unidades.length;
  const extendidas = new Set(trabajo.extensiones.map(extension => elementos[extension.indice]));
  const alturas = new Map<Elemento, number>();
  const filas = unidades.map(unidad => 'partes' in unidad
    ? partirFilaInterior(unidad, elementos, extendidas, fragmentosConDetalles, alturas) : unidad);
  const empiezaAntes = (extension: CeldaExtendidaHtml) => extension.desde < inicio
    || (extension.desde === inicio && desde.celdas !== undefined);
  const continuas = trabajo.extensiones.filter(extension => empiezaAntes(extension) && extension.hasta > inicio)
    .sort((a, b) => a.columna - b.columna);
  continuarCeldas(filas[0], continuas, elementos, inicio, fin);
  for (const extension of trabajo.extensiones) {
    if (!empiezaAntes(extension) && extension.desde < fin && extension.hasta > fin) {
      fijarExtension(elementos[extension.indice], fin - extension.desde);
    }
  }
  const hijos = [...trabajo.tabla.childNodes], grupos = new Set(hijos.filter(arbolHtml.isElementNode)
    .filter(nodo => ['thead', 'tbody', 'tfoot'].includes(nodo.tagName)));
  const tabla = armarTabla(trabajo, hijos, grupos, filas, primera, ultima, { filaPartida: !!hasta.celdas });
  if (!primera) {
    tabla.attrs = tabla.attrs.filter(atributo => atributo.name !== 'id');
    // En el folio siguiente se repite la cabecera sin el hueco anterior a la primera fila.
    if (trabajo.espaciadoSuperior && !trabajo.espaciadoEjes) agregarEstilo(tabla, `margin-top:${-trabajo.espaciadoSuperior}pt!important`);
  }
  agregarEstilo(tabla, 'page-break-before:auto!important;page-break-after:auto!important');
  if (primera && trabajo.arriba) arbolHtml.appendChild(destino, trabajo.arriba);
  arbolHtml.appendChild(destino, tabla);
  if (ultima && trabajo.abajo) arbolHtml.appendChild(destino, trabajo.abajo);
  if (trabajo.cuadriculaCeldas && alturas.size) {
    const detalles = detallesDelFragmento(filas, inicio, trabajo.extensiones, elementos, { celdas: trabajo.cuadriculaCeldas, alturas });
    if (detalles.length) fragmentosConDetalles.push({ tabla, detalles });
  }
}

function colocarContenido(tramos: TramoContenido[], destino: Elemento, elementos: Elemento[],
                          fragmentosConDetalles: FragmentoConDetalles[]): void {
  for (const tramo of tramos) {
    if ('nodos' in tramo) {
      for (const nodo of tramo.nodos) {
        arbolHtml.detachNode(nodo);
        arbolHtml.appendChild(destino, nodo);
      }
    } else if ('parrafo' in tramo) arbolHtml.appendChild(destino, copiarTramoParrafo(tramo));
    else if ('caja' in tramo) {
      const { caja, primera, ultima } = tramo;
      const contenedor = primera ? copiarElemento(caja.caja) : sinIdentificador(caja.caja);
      if (caja.recortar && !primera) agregarEstilo(contenedor, 'margin-top:0!important;padding-top:0!important;border-top-width:0!important');
      if (caja.recortar && !ultima) agregarEstilo(contenedor, 'margin-bottom:0!important;padding-bottom:0!important;border-bottom-width:0!important');
      arbolHtml.appendChild(destino, contenedor);
      colocarContenido(tramo.tramos, contenedor, elementos, fragmentosConDetalles);
    } else colocarTramoInterior(tramo, destino, elementos, fragmentosConDetalles);
  }
}

function partirFilaInterior({ fila, celdas, partes, primera, ultima }: FilaPartida,
                            elementos: Elemento[], celdasExtendidas: Set<Elemento>, fragmentosConDetalles: FragmentoConDetalles[],
                            alturasDetalles: Map<Elemento, number>): Fila {
  const nodo = primera ? fila.nodo : sinIdentificador(fila.nodo);
  const celdasRecortadas = new Set(fila.continuacion?.recortadas.map(indice => elementos[indice]));
  const porCelda = new Map(celdas.map((celda, i) => [celda.nodo, partes[i].tramos]));
  const originales = new Map(fila.celdas?.map(({ indice }) => [elementos[indice], indice]));
  const celdasClonadas = new Map<number, Elemento>();
  if (primera) {
    for (const celda of celdas) {
      for (const contenido of celda.contenidos) {
        if ('nodos' in contenido) {
          for (const nodo of contenido.nodos) arbolHtml.detachNode(nodo);
          continue;
        }
        if ('caja' in contenido) {
          arbolHtml.detachNode(contenido.caja);
          continue;
        }
        const { trabajo } = contenido;
        arbolHtml.detachNode(trabajo.tabla);
        if (trabajo.arriba) arbolHtml.detachNode(trabajo.arriba);
        if (trabajo.abajo) arbolHtml.detachNode(trabajo.abajo);
      }
    }
  }
  for (const hija of fila.nodo.childNodes) {
    if (!arbolHtml.isElementNode(hija)) continue;
    const extendida = celdasExtendidas.has(hija);
    const tramos = porCelda.get(hija);
    if (!primera && extendida && !tramos) continue;
    const destino = primera ? hija : sinIdentificador(hija);
    if (extendida && tramos?.length) alturasDetalles.set(destino, tramos.reduce((suma, tramo) => suma + tramo.altura, 0));
    if ((!extendida || tramos) && celdasRecortadas.has(hija)) {
      // La composición de filas con rowspan restaura su propio espacio al situar las celdas extendidas.
      if (!celdasExtendidas.size && primera && !ultima) {
        (fila.estilosDeCeldas ??= new Map()).set(hija, hija.attrs.find(atributo => atributo.name === 'style')?.value);
      } else if (!primera && fila.estilosDeCeldas?.has(hija)) {
        // El recorte de la primera copia no debe afectar al borde inferior del último fragmento.
        const estilo = fila.estilosDeCeldas.get(hija);
        destino.attrs = destino.attrs.filter(atributo => atributo.name !== 'style');
        if (estilo !== undefined) destino.attrs.push({ name: 'style', value: estilo });
      }
      if (!primera) agregarEstilo(destino, 'padding-top:0!important;border-top-width:0!important');
      if (!ultima) agregarEstilo(destino, 'padding-bottom:0!important;border-bottom-width:0!important');
    }
    if (tramos) colocarContenido(tramos, destino, elementos, fragmentosConDetalles);
    if (!primera) {
      arbolHtml.appendChild(nodo, destino);
      const indice = originales.get(hija);
      if (indice !== undefined) celdasClonadas.set(indice, destino);
    }
  }
  return primera ? fila : { ...fila, nodo, celdasClonadas };
}

function tramosEnCelda(celda: CeldaInterior, desde: CursorInterior, espacio: number,
                       primera: boolean, recortarFin: boolean): TramosDeCelda {
  const altura = celda.extra - (primera ? 0 : celda.inicio) - (recortarFin ? celda.fin : 0);
  return tramosDeContenido(celda.contenidos, desde, espacio, altura);
}

function tramosDeCaja(caja: CajaInterior, espacio: number, previo?: CursorInterior) {
  const primera = !previo, desde = previo ?? { contenido: 0, fila: 0 };
  const inicio = primera || !caja.recortar ? caja.inicio : 0;
  let reservada = caja.recortar ? 0 : caja.fin;
  let resultado = tramosDeContenido(caja.contenidos, desde, espacio - reservada, inicio);
  if (resultado.cursor.contenido === caja.contenidos.length && resultado.altura + caja.fin > espacio + TOLERANCIA) {
    reservada = caja.fin;
    resultado = tramosDeContenido(caja.contenidos, desde, espacio - reservada, inicio);
  }
  if (!resultado.tramos.length) return;
  const ultima = resultado.cursor.contenido === caja.contenidos.length;
  const altura = resultado.altura + (ultima ? caja.fin : reservada);
  const tramo: TramoContenido = primera && ultima
    ? { nodos: [caja.caja], altura }
    : { caja, tramos: resultado.tramos, primera, ultima, altura };
  return { tramo, ultima, cursor: resultado.cursor, salto: resultado.salto };
}

function saltoAntesDelContenido(contenido: ContenidoInterior): SaltoDePagina | undefined {
  if ('trabajo' in contenido) return contenido.trabajo.filas[0].antes;
  if ('caja' in contenido) return saltoAntesDelContenido(contenido.contenidos[0]);
  return undefined;
}

function tramosDeContenido(contenidos: ContenidoInterior[], desde: CursorInterior, espacio: number, altura: number): TramosDeCelda {
  const tramos: TramoContenido[] = [];
  const cursor = { ...desde };
  let salto: SaltoDePagina | undefined;
  while (cursor.contenido < contenidos.length) {
    const contenido = contenidos[cursor.contenido];
    if (tramos.length && (salto = saltoAntesDelContenido(contenido))) break;
    if ('nodos' in contenido) {
      if (!cursor.fila && altura + contenido.altura <= espacio + TOLERANCIA) {
        tramos.push(contenido);
        altura += contenido.altura;
      } else {
        const tramo = contenido.parrafo && tramoDeParrafo(contenido.parrafo, cursor.fila, espacio - altura);
        if (!tramo) break;
        tramos.push(tramo);
        altura += tramo.altura;
        if (!terminaParrafo(tramo)) {
          cursor.fila = tramo.hasta;
          break;
        }
      }
    } else if ('caja' in contenido) {
      const resultado = tramosDeCaja(contenido, espacio - altura, cursor.caja);
      if (!resultado) break;
      tramos.push(resultado.tramo);
      altura += resultado.tramo.altura;
      salto = resultado.salto;
      if (!resultado.ultima) {
        cursor.caja = resultado.cursor;
        break;
      }
    } else {
      const tramo = tramoEnPagina(contenido, { fila: cursor.fila, celdas: cursor.celdas }, espacio - altura);
      if (!tramo) break;
      tramos.push(tramo);
      altura += tramo.altura;
      salto = tramo.salto;
      if (tramo.hasta.fila < contenido.trabajo.filas.length) {
        cursor.fila = tramo.hasta.fila;
        cursor.celdas = tramo.hasta.celdas;
        break;
      }
    }
    cursor.contenido++;
    cursor.fila = 0;
    cursor.celdas = undefined;
    cursor.caja = undefined;
    if (salto) break;
  }
  return { tramos, cursor, altura: tramos.length ? altura : 0, salto };
}

function tramoEnPagina(interior: Interior, desde: CursorTabla, alto: number, reservarTituloInferior = true,
                        sinPie = false): TramoInterior | undefined {
  const { trabajo, medidas, interiores, extensionesPorFila } = interior;
  const primera = desde.fila === 0 && !desde.celdas;
  const huecoInicial = trabajo.anidada || trabajo.rellenoSuperiorCabecera || trabajo.espaciadoEjes ? trabajo.espaciadoSuperior : 0;
  const huecoAntesDelPie = trabajo.espaciadoEjes || (!sinPie && trabajo.rellenoSuperiorPie) ? trabajo.espaciadoSuperior : 0;
  let altura = medidas.cabecera + (sinPie ? 0 : medidas.pie) + (primera ? medidas.titulo : -huecoInicial);
  const unidades: (Fila | FilaPartida)[] = [];
  const cursor = { ...desde };
  let pendientes: { hasta: number; finDelContenido: number }[] = [];
  let corte: { unidades: number; hasta: CursorTabla; altura: number; salto?: SaltoDePagina } | undefined;
  while (cursor.fila < trabajo.filas.length) {
    const fila = trabajo.filas[cursor.fila], hijas = interiores.get(fila.nodo);
    const tituloFinal = reservarTituloInferior && cursor.fila + 1 === trabajo.filas.length ? medidas.tituloInferior : 0;
    let salto: SaltoDePagina | undefined;
    if (!cursor.celdas) {
      for (const extension of extensionesPorFila.get(cursor.fila) ?? []) {
        pendientes.push({ hasta: extension.hasta, finDelContenido: altura + (extension.alturaContenido ?? Infinity) });
      }
    }
    if (!hijas) {
      const altoFila = medidas.filas[cursor.fila] + tituloFinal;
      if (altura + altoFila > alto + TOLERANCIA) break;
      altura += altoFila;
      unidades.push(fila);
    } else {
      const primeraFila = !cursor.celdas;
      const arranques = cursor.celdas ?? hijas.map(() => ({ contenido: 0, fila: 0 }));
      const completo = (partes: TramosDeCelda[]) => partes.every(({ cursor }, i) => cursor.contenido === hijas[i].contenidos.length);
      const tomar = (espacio: number, recortar: boolean) =>
        hijas.map((hija, i) => tramosEnCelda(hija, arranques[i], espacio, primeraFila, recortar));
      let espacio = alto - altura;
      let partes = tomar(espacio, false);
      if (tituloFinal && completo(partes) && Math.max(...partes.map(parte => parte.altura)) + tituloFinal > espacio + TOLERANCIA) {
        espacio -= tituloFinal;
        partes = tomar(espacio, false);
      }
      const ultima = completo(partes);
      if (!ultima) {
        // Si la fila continúa, el espacio entre su borde inferior y el pie no se repite.
        const recortados = tomar(espacio + huecoAntesDelPie, true);
        if (!completo(recortados)) partes = recortados;
      }
      const altoFila = Math.max(...partes.map(parte => parte.altura));
      if (!partes.some(parte => parte.tramos.length) || (primeraFila && altoFila < (fila.continuacion?.altoHermanas ?? 0))) break;
      unidades.push(primeraFila && ultima ? fila : { fila, celdas: hijas, partes, primera: primeraFila, ultima });
      altura += altoFila + (ultima ? tituloFinal : -huecoAntesDelPie);
      if (!ultima) {
        cursor.celdas = partes.map(parte => parte.cursor);
        const saltos = partes.map(parte => parte.salto);
        salto = saltos.filter(valor => valor === 'left' || valor === 'right').at(-1) ?? saltos.find(Boolean);
      } else cursor.celdas = undefined;
    }
    if (!cursor.celdas) {
      salto = saltoEntre(trabajo.filas, ++cursor.fila);
      const siguiente = trabajo.filas[cursor.fila];
      salto ??= siguiente && interiores.get(siguiente.nodo)?.map(hija => saltoAntesDelContenido(hija.contenidos[0])).find(Boolean);
    }
    pendientes = pendientes.filter(pendiente => pendiente.hasta > cursor.fila && pendiente.finDelContenido > altura + TOLERANCIA);
    // Las celdas extendidas pueden retrasar el corte hasta que su contenido tenga espacio suficiente.
    if (!pendientes.length) corte = { unidades: unidades.length, hasta: { ...cursor }, altura, salto };
    if (cursor.celdas || (salto && corte?.unidades === unidades.length)) break;
  }
  if (!corte) return;
  return { interior, desde, hasta: corte.hasta, unidades: unidades.slice(0, corte.unidades), altura: corte.altura, salto: corte.salto };
}

function tablaPartida(contenidos: ContenidoInterior[], cursor: CursorInterior): Interior | undefined {
  const contenido = contenidos[cursor.contenido];
  if (!contenido) return;
  if ('trabajo' in contenido) return cursor.fila > 0 || cursor.celdas ? contenido : undefined;
  if ('caja' in contenido && cursor.caja) return tablaPartida(contenido.contenidos, cursor.caja);
  return undefined;
}

function medirContinuacionConPie(tramo: TramoInterior, elementos: Elemento[], abrir: AbrirHtml): number | undefined {
  const { trabajo } = tramo.interior;
  const { tabla, filas } = trabajo;
  const padre = tabla.parentNode!;
  const hermanos = [...padre.childNodes];
  const estados: { nodo: Elemento; atributos: Elemento['attrs']; hijos: Hijo[] }[] = [];
  for (const pendientes = [tabla]; pendientes.length;) {
    const nodo = pendientes.pop()!;
    estados.push({ nodo, atributos: nodo.attrs.map(a => ({ ...a })), hijos: [...nodo.childNodes] });
    for (const hijo of nodo.childNodes) if (arbolHtml.isElementNode(hijo)) pendientes.push(hijo);
  }
  const prefijo = `continuacion-${crypto.randomUUID()}`;
  const ancla = (lado: string) => arbolHtml.createElement('marca-tabla', html.NS.HTML, [
    { name: 'id', value: `${prefijo}-${lado}` },
    { name: 'style', value: 'display:block!important;height:0!important;margin:0!important;padding:0!important;border:0!important' },
  ]);
  let documento: DocumentoMuPdf | undefined;
  try {
    const detalles: FragmentoConDetalles[] = [], extendidas = new Set<Elemento>(), alturas = new Map<Elemento, number>();
    const unidades = tramo.unidades.map(unidad => 'partes' in unidad
      ? partirFilaInterior(unidad, elementos, extendidas, detalles, alturas) : unidad);
    if (detalles.length) return;
    const fragmento = armarTabla(trabajo, [...tabla.childNodes], new Set(filas.map(fila => fila.grupo)),
      unidades, false, false, { filaPartida: !!tramo.hasta.celdas });
    if (tramo.interior.trabajo.titulos) agregarEstilo(fragmento, 'margin-top:0!important;margin-bottom:0!important');
    agregarEstilo(fragmento, 'page-break-before:auto!important;page-break-after:auto!important');
    arbolHtml.insertBefore(padre, ancla('inicio'), tabla);
    arbolHtml.insertBefore(padre, fragmento, tabla);
    arbolHtml.insertBefore(padre, ancla('fin'), tabla);
    arbolHtml.detachNode(tabla);
    documento = abrir(ALTURA_DE_MEDICION);
    const inicio = documento.resolveLinkDestination(`#${prefijo}-inicio`), fin = documento.resolveLinkDestination(`#${prefijo}-fin`);
    const altura = fin.y - inicio.y;
    if (inicio.page >= 0 && inicio.page === fin.page && Number.isFinite(altura)) return altura;
  } catch {
    // Si la prueba de altura falla, se conserva el fragmento con el pie repetido.
  } finally {
    documento?.destroy();
    // Los nodos de la prueba pueden ocupar otras filas. Restauramos su contenido y sus padres.
    for (const { nodo, atributos, hijos } of estados) {
      nodo.attrs = atributos;
      nodo.childNodes = hijos;
      for (const hijo of hijos) hijo.parentNode = nodo;
    }
    padre.childNodes = hermanos;
    for (const hermano of hermanos) hermano.parentNode = padre;
  }
  return undefined;
}

function terminarFilaSinPie(interior: Interior, desde: CursorTabla, tramo: TramoInterior, espacio: number,
                            elementos: Elemento[], abrir: AbrirHtml): TramoInterior | undefined {
  if (!interior.trabajo.pie || interior.trabajo.extensiones.length || !desde.celdas
    || tramo.salto || tramo.hasta.fila !== desde.fila || !tramo.hasta.celdas) return;
  const celdas = interior.interiores.get(interior.trabajo.filas[desde.fila].nodo);
  let margenCierre = 0;
  for (const [i, celda] of (celdas ?? []).entries()) {
    if (tablaPartida(celda.contenidos, tramo.hasta.celdas[i])) margenCierre = Math.max(margenCierre, celda.fin);
  }
  if (margenCierre <= TOLERANCIA) return;
  const sinPie = tramoEnPagina(interior, desde, espacio, false, true);
  if (!sinPie || sinPie.hasta.fila === desde.fila || sinPie.hasta.fila === interior.trabajo.filas.length) return;
  // El pie se puede omitir si la tabla interior cabe y sólo desborda al cerrar la celda.
  const altura = medirContinuacionConPie(sinPie, elementos, abrir);
  const desborde = altura === undefined ? 0 : altura - espacio;
  if (desborde > TOLERANCIA && desborde <= Math.min(margenCierre + TOLERANCIA, interior.medidas.pie)) return sinPie;
  return undefined;
}

function tablaInteriorDominante(tramo: TramoInterior): Interior | undefined {
  const fila = tramo.unidades.at(-1);
  if (!fila || !('partes' in fila) || fila.ultima) return;
  const altura = Math.max(...fila.partes.map(parte => parte.altura));
  // El borde sólo limita el corte cuando la tabla interior determina la altura de la fila.
  for (const [i, parte] of fila.partes.entries()) {
    if (parte.altura < altura - PRECISION_DEL_FOLIO) continue;
    const tabla = tablaPartida(fila.celdas[i].contenidos, parte.cursor);
    if (tabla) return tabla;
  }
  return undefined;
}

function planificarInteriores(interior: Interior, posicion: number, alto: number, elementos: Elemento[], abrir: AbrirHtml):
  { plan: Plan; unidades: (Fila | FilaPartida)[] } | undefined {
  if (!interior.interiores.size) return;
  const unidades: (Fila | FilaPartida)[] = [], fragmentos: Fragmento[] = [];
  let disponible = alto - posicion, mover = false, cursor: CursorTabla = { fila: 0 };
  const rellenos = interior.trabajo.rellenoInferiorPie;
  const pieAjustable = !!rellenos?.length && rellenos.every(relleno => relleno > PIXEL_CSS_PT);
  while (cursor.fila < interior.trabajo.filas.length) {
    // Los bordes de una fila continuada se redondean al recomponer el fragmento.
    // Se mide el desborde efectivo antes de ajustar el espacio bajo el pie repetido.
    const holgura = cursor.celdas && pieAjustable ? REDONDEO_CONTINUACION_PT : 0;
    let tramo = tramoEnPagina(interior, cursor, disponible + holgura, false);
    const ejes = interior.trabajo.espaciadoEjes;
    const acabaConEspaciado = ejes && ejes.horizontal !== ejes.vertical && tramo?.hasta.fila === interior.trabajo.filas.length;
    if (tramo && tramo.altura > disponible + PRECISION_DEL_FOLIO
      && (acabaConEspaciado || tablaInteriorDominante(tramo)?.trabajo.bordesColapsados)) {
      // Una fila final o un borde compartido pueden rebasar el folio por debajo de la tolerancia de medición.
      const ajustado = tramoEnPagina(interior, cursor, disponible - TOLERANCIA + PRECISION_DEL_FOLIO, false);
      if (ajustado || disponible < alto - TOLERANCIA) tramo = ajustado;
    } else if (holgura && tramo?.hasta.fila === interior.trabajo.filas.length && tramo.altura > disponible + TOLERANCIA) {
      tramo = tramoEnPagina(interior, cursor, disponible, false);
    }
    const sinPie = tramo && disponible === alto ? terminarFilaSinPie(interior, cursor, tramo, disponible, elementos, abrir) : undefined;
    if (sinPie) tramo = sinPie;
    if (!tramo) {
      if (disponible >= alto - TOLERANCIA) return;
      mover = true;
    } else {
      const rellenarFila = !sinPie && !!interior.trabajo.pie && !interior.trabajo.extensiones.length && !!tablaInteriorDominante(tramo);
      fragmentos.push({ desde: unidades.length, hasta: unidades.length + tramo.unidades.length, salto: tramo.salto,
        espacio: rellenarFila || disponible - tramo.altura < PIXEL_CSS_PT ? disponible : undefined,
        sinPie: !!sinPie, rellenarFila, filaPartida: !!tramo.hasta.celdas });
      unidades.push(...tramo.unidades);
      cursor = tramo.hasta;
    }
    disponible = alto;
  }
  return unidades.some(unidad => 'partes' in unidad) ? { plan: { mover, fragmentos }, unidades } : undefined;
}

function fijarExtension(celda: Elemento, filas: number): void {
  const anterior = celda.attrs.find(a => a.name === 'rowspan');
  if (anterior) anterior.value = String(filas);
  else celda.attrs.push({ name: 'rowspan', value: String(filas) });
}

function continuarCeldas(fila: Fila, extensiones: CeldaExtendidaHtml[], elementos: Elemento[], desde: number, hasta: number): void {
  for (const extension of extensiones) {
    const resto = Math.min(extension.hasta, hasta) - desde;
    const continuada = fila.celdasClonadas?.get(extension.indice);
    if (continuada) {
      fijarExtension(continuada, resto);
      continue;
    }
    const vacia = arbolHtml.createElement('td', html.NS.HTML, [
      { name: 'colspan', value: String(extension.columnas) }, { name: 'rowspan', value: String(resto) },
      { name: 'style', value: 'border:0!important;padding:0!important;background:transparent!important' },
    ]);
    const siguiente = fila.celdas?.find(celda => celda.columna > extension.columna
      && (!fila.celdasClonadas || fila.celdasClonadas.has(celda.indice)));
    if (siguiente) arbolHtml.insertBefore(fila.nodo, vacia, fila.celdasClonadas?.get(siguiente.indice) ?? elementos[siguiente.indice]);
    else arbolHtml.appendChild(fila.nodo, vacia);
  }
}

function remapearExtensiones(extensiones: CeldaExtendidaHtml[], unidades: (Fila | FilaPartida)[]): CeldaExtendidaHtml[] {
  if (!extensiones.length) return extensiones;
  const indices = [0];
  for (const [i, unidad] of unidades.entries()) {
    if (!('partes' in unidad) || unidad.ultima) indices.push(i + 1);
  }
  return extensiones.map(extension => ({ ...extension, desde: indices[extension.desde], hasta: indices[extension.hasta] }));
}

function detallesDelFragmento(filas: Fila[], desde: number, extensiones: CeldaExtendidaHtml[], elementos: Elemento[],
                              geometria: GeometriaDetalles): DetalleExtendido[] {
  const detalles: DetalleExtendido[] = [];
  const hasta = desde + filas.length;
  for (const extension of extensiones) {
    const primera = Math.max(desde, extension.desde), ultima = Math.min(hasta, extension.hasta) - 1;
    if (primera >= ultima) continue;
    const filaInicial = filas[primera - desde], filaFinal = filas[ultima - desde];
    const celda = filaInicial.celdasClonadas?.get(extension.indice) ?? elementos[extension.indice];
    const altura = geometria.alturas.get(celda), ancho = geometria.celdas.get(extension.indice)?.ancho;
    if (celda.parentNode !== filaInicial.nodo || !altura || !ancho) continue;
    const apoyo = filaFinal.nodo.childNodes.find((hijo): hijo is Elemento => arbolHtml.isElementNode(hijo)
      && ['td', 'th'].includes(hijo.tagName) && !hijo.attrs.some(a => a.name === 'rowspan' && a.value !== '1'));
    if (!apoyo) continue;
    const vacia = [...(filaInicial.celdasClonadas?.entries() ?? [])].find(([, candidata]) =>
      !candidata.childNodes.length && !candidata.attrs.some(a => a.name === 'rowspan' && a.value !== '1'));
    const relleno = vacia && geometria.celdas.get(vacia[0])?.rellenoSuperior;
    detalles.push({ celda, apoyo, filaApoyo: ultima, ancho, altura,
      inicio: vacia && relleno ? { celda: vacia[1], relleno } : undefined });
  }
  return detalles;
}

function reemplazarTabla(trabajo: TrabajoTabla, filas: Fila[], plan: Plan, elementos: Elemento[], extensiones: CeldaExtendidaHtml[],
                         geometria?: GeometriaDetalles, pieAjustable?: { rellenos: number[]; fragmentos: PieDeFragmento[] }): FragmentoConDetalles[] {
  const { tabla, pie, arriba, titulos } = trabajo;
  const padre = tabla.parentNode;
  if (!padre) return [];
  if (plan.mover) arbolHtml.insertBefore(padre, separadorDePagina('always'), arriba ?? tabla);
  if (plan.fragmentos.length < 2) return [];
  const hijos = [...tabla.childNodes];
  const grupos = new Set(filas.map(fila => fila.grupo));
  const fragmentosConDetalles: FragmentoConDetalles[] = [];
  let cursor = 0, continuas: CeldaExtendidaHtml[] = [];
  for (const [pagina, { desde, hasta, salto, espacio, sinPie, rellenarFila, filaPartida }] of plan.fragmentos.entries()) {
    const ultima = pagina === plan.fragmentos.length - 1;
    continuas = continuas.filter(extension => extension.hasta > desde).sort((a, b) => a.columna - b.columna);
    continuarCeldas(filas[desde], continuas, elementos, desde, hasta);
    const extensionesDelFragmento = geometria ? [...continuas] : undefined;
    while (cursor < extensiones.length && extensiones[cursor].desde < hasta) {
      const extension = extensiones[cursor++];
      extensionesDelFragmento?.push(extension);
      if (extension.hasta <= hasta) continue;
      fijarExtension(elementos[extension.indice], hasta - extension.desde);
      continuas.push(extension);
    }
    const tramo = filas.slice(desde, hasta);
    const fragmento = armarTabla(trabajo, hijos, grupos, tramo, pagina === 0, ultima,
      { sinPie, filaPartida, recortarEspacioInicial: pagina > 0 && !!plan.espacioInicial });
    if (titulos && pagina > 0) agregarEstilo(fragmento, 'margin-top:0!important');
    if (!ultima) {
      if (titulos) agregarEstilo(fragmento, 'margin-bottom:0!important');
      forzarDespues(fragmento, salto ?? 'always');
    }
    arbolHtml.insertBefore(padre, fragmento, tabla);
    if (!ultima && !sinPie && espacio !== undefined && pieAjustable && pie
        && (rellenarFila || pieAjustable.rellenos.every(relleno => relleno > 0))) {
      const grupoPie = fragmento.childNodes.at(-1);
      const filaPie = grupoPie && arbolHtml.isElementNode(grupoPie)
        ? grupoPie.childNodes.filter(hijo => arbolHtml.isElementNode(hijo) && hijo.tagName === 'tr').at(-1) : undefined;
      const celdas = filaPie && arbolHtml.isElementNode(filaPie)
        ? filaPie.childNodes.filter(arbolHtml.isElementNode).filter(celda => celda.tagName === 'td' || celda.tagName === 'th') : [];
      if (celdas.length && celdas.length === pieAjustable.rellenos.length) {
        pieAjustable.fragmentos.push({ tabla: fragmento, padre, titulo: pagina === 0 ? arriba : undefined,
          espacio, celdas, rellenos: pieAjustable.rellenos, filaPartida: rellenarFila ? tramo.at(-1)?.nodo : undefined });
      }
    }
    if (geometria && extensionesDelFragmento) {
      const detalles = detallesDelFragmento(tramo, desde, extensionesDelFragmento, elementos, geometria);
      if (detalles.length) fragmentosConDetalles.push({ tabla: fragmento, detalles, salto: ultima ? undefined : salto ?? 'always' });
    }
  }
  arbolHtml.detachNode(tabla);
  return fragmentosConDetalles;
}

function ajustarEspacioDelPie(fragmentos: PieDeFragmento[], abrir: AbrirHtml): void {
  if (!fragmentos.length) return;
  const prefijo = `pie-${crypto.randomUUID()}`;
  const limites = fragmentos.map(({ tabla, padre, titulo, espacio, celdas, rellenos, filaPartida }, i) => {
    const contenedor = tabla.parentNode;
    const marco = contenedor && contenedor !== padre && arbolHtml.isElementNode(contenedor) ? contenedor : tabla;
    const marca = (lado: string) => arbolHtml.createElement('marca-tabla', html.NS.HTML, [
      { name: 'id', value: `${prefijo}-${i}-${lado}` },
      { name: 'style', value: 'display:block!important;height:0!important;margin:0!important;padding:0!important;border:0!important' },
    ]);
    const desde = marca('inicio'), hasta = marca('fin'), posterior = padre.childNodes[padre.childNodes.indexOf(marco) + 1];
    arbolHtml.insertBefore(padre, desde, titulo ?? marco);
    if (posterior) arbolHtml.insertBefore(padre, hasta, posterior);
    else arbolHtml.appendChild(padre, hasta);
    const estiloOriginal = marco.attrs.find(atributo => atributo.name === 'style')?.value;
    forzarDespues(marco, 'auto');
    const huecos = filaPartida?.childNodes.filter(arbolHtml.isElementNode).filter(celda => ['td', 'th'].includes(celda.tagName))
      .map((celda, j) => {
        const punto = marca(`celda-${j}`);
        arbolHtml.appendChild(celda, punto);
        return punto;
      }) ?? [];
    return { marco, desde, hasta, estiloOriginal, espacio, celdas, rellenos, huecos, conservado: undefined as Elemento | undefined };
  });
  let documento: DocumentoMuPdf | undefined;
  try {
    documento = abrir(ALTURA_DE_MEDICION);
    for (const limite of limites) {
      const { desde, hasta, espacio, celdas, rellenos, huecos } = limite;
      const inicio = documento.resolveLinkDestination('#' + desde.attrs[0].value);
      const fin = documento.resolveLinkDestination('#' + hasta.attrs[0].value);
      const exceso = fin.y - inicio.y - espacio;
      if (inicio.page < 0 || fin.page !== inicio.page || !Number.isFinite(exceso)) continue;
      if (exceso < -TOLERANCIA && huecos.length) {
        // La celda partida se extiende hasta el pie. La tabla que contiene conserva su altura.
        let fondo = -Infinity;
        for (const hueco of huecos) {
          const punto = documento.resolveLinkDestination('#' + hueco.attrs[0].value);
          if (punto.page !== inicio.page || !Number.isFinite(punto.y) || punto.y <= fondo) continue;
          limite.conservado = hueco;
          fondo = punto.y;
        }
        if (limite.conservado) {
          limite.conservado.attrs = limite.conservado.attrs.filter(atributo => atributo.name !== 'id');
          agregarEstilo(limite.conservado, `height:${-exceso - TOLERANCIA}pt!important`);
        }
      } else if (exceso > 0 && exceso <= PIXEL_CSS_PT) {
        // El pie puede pasar a una página nueva por un exceso subpíxel.
        const ajuste = exceso + TOLERANCIA;
        if (rellenos.every(relleno => relleno >= ajuste)) {
          for (const [i, celda] of celdas.entries()) agregarEstilo(celda, `padding-bottom:${rellenos[i] - ajuste}pt!important`);
        }
      }
    }
  } finally {
    documento?.destroy();
    for (const { marco, desde, hasta, estiloOriginal, huecos, conservado } of limites) {
      const estilo = marco.attrs.find(atributo => atributo.name === 'style');
      if (estilo && estiloOriginal !== undefined) estilo.value = estiloOriginal;
      else if (estilo) marco.attrs = marco.attrs.filter(atributo => atributo !== estilo);
      arbolHtml.detachNode(desde);
      arbolHtml.detachNode(hasta);
      for (const hueco of huecos) if (hueco !== conservado) arbolHtml.detachNode(hueco);
    }
  }
}

function situarDetallesExtendidos(fragmentos: FragmentoConDetalles[], abrir: AbrirHtml): void {
  const celdasConDetalles = new Set<Elemento>();
  // La tabla exterior se mide después de ajustar los detalles interiores que contiene.
  for (const grupo of agruparTablasPorNivel(fragmentos, fragmento => fragmento.tabla).reverse()) {
    ajustarDetallesExtendidos(grupo, abrir, celdasConDetalles);
    for (const { tabla } of grupo) {
      let padre = tabla.parentNode;
      while (padre && arbolHtml.isElementNode(padre)) {
        if (padre.tagName === 'td' || padre.tagName === 'th') celdasConDetalles.add(padre);
        padre = padre.parentNode;
      }
    }
  }
}

function agruparTablasPorNivel<T>(entradas: T[], tablaDe: (entrada: T) => Elemento): T[][] {
  const tablas = new Set(entradas.map(tablaDe));
  const grupos: T[][] = [];
  for (const entrada of entradas) {
    let padre = tablaDe(entrada).parentNode;
    let nivel = 0;
    while (padre && arbolHtml.isElementNode(padre)) {
      if (tablas.has(padre)) nivel++;
      padre = padre.parentNode;
    }
    (grupos[nivel] ??= []).push(entrada);
  }
  return grupos;
}

function ajustarDetallesExtendidos(fragmentos: FragmentoConDetalles[], abrir: AbrirHtml, celdasConDetalles: Set<Elemento>): void {
  const ns = html.NS.HTML, prefijo = `detalle-${crypto.randomUUID()}`;
  let secuencia = 0;
  const marcas = new Set<Elemento>();
  const anclar = (contenedor: Elemento, horizontal = false, alFinal = false) => {
    const id = `${prefijo}-${secuencia++}`;
    const marca = arbolHtml.createElement('marca-tabla', ns, [
      { name: 'id', value: id },
      { name: 'style', value: 'display:block!important;height:0!important;margin:0!important;padding:0!important;border:0!important' },
    ]);
    const texto = horizontal ? id.replaceAll('-', '') : undefined;
    if (texto) {
      agregarEstilo(marca, 'font-size:0.1pt!important;line-height:0!important;text-align:left!important;text-indent:0!important;'
        + 'text-transform:none!important;letter-spacing:0!important;white-space:nowrap!important');
      arbolHtml.insertText(marca, texto);
    }
    const primero = alFinal ? undefined : contenedor.childNodes[0];
    if (primero) arbolHtml.insertBefore(contenedor, marca, primero);
    else arbolHtml.appendChild(contenedor, marca);
    marcas.add(marca);
    return { nodo: marca, uri: '#' + id, texto };
  };
  const alturas = new Map<Elemento, number>();
  const celdasPorMedir = fragmentos.flatMap(({ detalles }) => detalles.filter(({ celda }) => celdasConDetalles.has(celda)));
  if (celdasPorMedir.length) {
    // Los apoyos interiores ya reservan la altura de su detalle junto a las otras celdas.
    const limites = celdasPorMedir.map(({ celda }) => ({ celda, inicio: anclar(celda), fin: anclar(celda, false, true) }));
    let documento: DocumentoMuPdf | undefined;
    try {
      documento = abrir(ALTURA_DE_MEDICION);
      for (const { celda, inicio, fin } of limites) {
        const desde = documento.resolveLinkDestination(inicio.uri), hasta = documento.resolveLinkDestination(fin.uri);
        const altura = hasta.y - desde.y;
        if (desde.page >= 0 && desde.page === hasta.page && Number.isFinite(altura) && altura > 0) alturas.set(celda, altura);
      }
    } catch { /* Se usa la altura con la que se planificó el fragmento. */ }
    finally {
      documento?.destroy();
      for (const { inicio, fin } of limites) {
        for (const { nodo } of [inicio, fin]) {
          arbolHtml.detachNode(nodo);
          marcas.delete(nodo);
        }
      }
    }
  }
  const apoyos = new Map<Elemento, { marca: string; espacio: Elemento }>();
  const etapas = fragmentos.map(({ tabla, salto, detalles }) => {
    const padre = tabla.parentNode!;
    const marco = arbolHtml.createElement('div', ns, [
      { name: 'style', value: 'position:relative!important;display:block!important;margin:0!important;padding:0!important;border:0!important' },
    ]);
    arbolHtml.insertBefore(padre, marco, tabla);
    arbolHtml.detachNode(tabla);
    arbolHtml.appendChild(marco, tabla);
    if (salto) {
      forzarDespues(tabla, 'auto');
      forzarDespues(marco, salto);
    }
    const origen = anclar(marco, true);
    const inicios = new Map<Elemento, Elemento>();
    const partes = [...detalles].sort((a, b) => a.filaApoyo - b.filaApoyo).map(({ celda, apoyo, ancho, altura, inicio }) => {
      const capa = arbolHtml.createElement('div', ns, []);
      const fila = celda.parentNode as Elemento, grupo = fila.parentNode as Elemento;
      const copias = [tabla, grupo, fila, celda].map(sinIdentificador);
      copias[3].attrs = copias[3].attrs.filter(a => a.name !== 'rowspan' && a.name !== 'colspan');
      for (const copia of copias) agregarEstilo(copia, 'position:static!important;float:none!important;'
        + 'height:auto!important;min-height:0!important;background:transparent!important;'
        + 'padding:0!important;border:0!important;margin:0!important;page-break-after:auto!important');
      agregarEstilo(copias[0], `width:${ancho}pt!important;border-spacing:0!important;border-collapse:collapse!important`);
      agregarEstilo(copias[3], 'width:auto!important');
      const contenido = copias[3];
      for (const hijo of [...celda.childNodes]) {
        arbolHtml.detachNode(hijo);
        arbolHtml.appendChild(contenido, hijo);
      }
      let anterior = capa;
      for (const copia of copias) {
        arbolHtml.appendChild(anterior, copia);
        anterior = copia;
      }
      if (inicio && !inicios.has(inicio.celda)) {
        const relleno = arbolHtml.createElement('marca-tabla', ns, [
          { name: 'style', value: `display:block!important;height:${inicio.relleno}pt!important;margin:0!important;padding:0!important;border:0!important` },
        ]);
        arbolHtml.appendChild(inicio.celda, relleno);
        inicios.set(inicio.celda, relleno);
      }
      if (!apoyos.has(apoyo)) {
        const marca = anclar(apoyo, false, true).uri;
        const espacio = arbolHtml.createElement('marca-tabla', ns, [
          { name: 'style', value: 'display:block!important;height:0!important;margin:0!important;padding:0!important;border:0!important' },
        ]);
        arbolHtml.appendChild(apoyo, espacio);
        marcas.add(espacio);
        apoyos.set(apoyo, { marca, espacio });
      }
      return { marca: anclar(celda, true), celda, apoyo, ancho, altura: alturas.get(celda) ?? altura, capa, contenido };
    });
    return { marco, tabla, salto, origen, partes, inicios, apoyos: [...new Set(partes.map(parte => parte.apoyo))] };
  });
  const medirLimites = () => {
    const documento = abrir(ALTURA_DE_MEDICION);
    try {
      return etapas.map(({ origen, partes }) => {
        const base = documento.resolveLinkDestination(origen.uri);
        if (base.page < 0) return partes.map(() => undefined);
        const pagina = documento.loadPage(base.page);
        try {
          // Los destinos de los bloques dan la altura, pero MuPDF deja su coordenada x en cero.
          const xBase = pagina.search(origen.texto!, undefined)[0]?.[0]?.[0];
          return partes.map(parte => {
            const celda = documento.resolveLinkDestination(parte.marca.uri);
            const apoyo = documento.resolveLinkDestination(apoyos.get(parte.apoyo)!.marca);
            const xCelda = pagina.search(parte.marca.texto!, undefined)[0]?.[0]?.[0];
            if (xBase === undefined || xCelda === undefined || celda.page !== base.page || apoyo.page !== base.page
              || ![xBase, base.y, xCelda, celda.y, apoyo.y].every(Number.isFinite)) return;
            return { izquierda: xCelda - xBase, arriba: celda.y - base.y, altura: celda.y + parte.altura - apoyo.y };
          });
        } finally { pagina.destroy(); }
      });
    } finally { documento.destroy(); }
  };
  const fallidas = new Set<number>();
  const rondas = Math.max(...etapas.map(etapa => etapa.apoyos.length));
  let posiciones: ReturnType<typeof medirLimites> = [];
  try {
    // Primero reservamos las filas anteriores, que pueden desplazar el comienzo de otras celdas del mismo fragmento.
    for (let ronda = 0; ronda < rondas; ronda++) {
      for (const [i, medidas] of medirLimites().entries()) {
        const { partes, apoyos: orden } = etapas[i], apoyo = orden[ronda];
        if (!apoyo || fallidas.has(i)) continue;
        if (!medidas.every(medida => medida !== undefined)) {
          fallidas.add(i);
          continue;
        }
        const altura = Math.max(0, ...medidas.map((medida, j) => partes[j].apoyo === apoyo ? medida.altura : 0));
        if (altura > TOLERANCIA) {
          const espacio = apoyos.get(apoyo)!.espacio;
          agregarEstilo(espacio, `height:${altura}pt!important`);
          marcas.delete(espacio);
        }
      }
    }
    posiciones = medirLimites();
  } catch { /* Si el motor no puede medir este ajuste, se conserva la tabla original. */ }
  for (const [i, { marco, tabla, salto, partes, inicios }] of etapas.entries()) {
    const medidas = posiciones[i];
    if (!fallidas.has(i) && medidas?.every(posicion => posicion !== undefined)) {
      for (const [j, parte] of partes.entries()) {
        const { izquierda, arriba } = medidas[j];
        agregarEstilo(parte.capa, `position:absolute!important;left:${izquierda}pt!important;top:${arriba}pt!important;width:${parte.ancho}pt!important`);
        arbolHtml.appendChild(marco, parte.capa);
      }
    } else {
      for (const relleno of inicios.values()) arbolHtml.detachNode(relleno);
      for (const { celda, contenido, apoyo } of partes) {
        for (const hijo of [...contenido.childNodes]) {
          arbolHtml.detachNode(hijo);
          arbolHtml.appendChild(celda, hijo);
        }
        arbolHtml.detachNode(apoyos.get(apoyo)!.espacio);
      }
      const padre = marco.parentNode!;
      arbolHtml.detachNode(tabla);
      arbolHtml.insertBefore(padre, tabla, marco);
      arbolHtml.detachNode(marco);
      if (salto) forzarDespues(tabla, salto);
    }
  }
  for (const marca of marcas) arbolHtml.detachNode(marca);
}

function medirTabla(documento: DocumentoMuPdf, trabajo: TrabajoTabla, limites?: LimitesDeFilas): Medidas | undefined {
  const { principio, idsFilas, idPie, fin, titulo, finInferior, primeraFilaPie } = trabajo;
  const inicio = documento.resolveLinkDestination(principio);
  const inicioVisible = titulo ? documento.resolveLinkDestination(titulo) : inicio;
  const posiciones = [inicio, ...idsFilas.map(fila => documento.resolveLinkDestination(fila)),
    documento.resolveLinkDestination(fin)];
  if (!posiciones.every(pos => pos.page >= 0 && pos.page === inicio.page && Number.isFinite(pos.y))) return;
  const filasMedidas = limites?.size ? trabajo.filas.map(fila => limites.get(fila.nodo)) : [];
  const pieMedido = primeraFilaPie && limites?.get(primeraFilaPie);
  const usaBordes = filasMedidas.length === idsFilas.length && filasMedidas.every((fila, i) => fila?.pagina === inicio.page
    && posiciones[i + 1].y >= fila.inicio - TOLERANCIA && posiciones[i + 1].y <= fila.fin + TOLERANCIA)
    && (!idPie || pieMedido?.pagina === inicio.page);
  const final = posiciones.at(-1)!.y;
  const comienzos = usaBordes ? filasMedidas.map(fila => fila!.inicio) : posiciones.slice(1, -1).map(fila => fila.y);
  const yPie = idPie ? usaBordes ? pieMedido!.inicio : documento.resolveLinkDestination(idPie).y : final;
  const finalConTitulo = finInferior ? documento.resolveLinkDestination(finInferior) : posiciones.at(-1)!;
  const alturas = comienzos.map((inicio, i) => (comienzos[i + 1] ?? yPie) - inicio);
  if (!alturas.every(altura => Number.isFinite(altura) && altura >= 0)) return;
  return { cabecera: Math.max(0, comienzos[0] - inicio.y),
    pie: Math.max(0, final - yPie),
    titulo: inicioVisible.page === inicio.page ? Math.max(0, inicio.y - inicioVisible.y) : 0,
    tituloInferior: finalConTitulo.page === inicio.page ? Math.max(0, finalConTitulo.y - final) : 0, filas: alturas,
    espacioInicial: usaBordes ? trabajo.espaciadoDeContinuacion?.vertical : undefined };
}

function medirBordesDeFilas(m: typeof MuPDF, documento: DocumentoMuPdf, colores: Map<number, Elemento>, margen: number): LimitesDeFilas {
  const limites: LimitesDeFilas = new Map();
  for (let pagina = 0; pagina < documento.countPages() && limites.size < colores.size; pagina++) {
    const folio = documento.loadPage(pagina);
    const dispositivo = new m.Device({
      fillPath: (ruta, _regla, matriz, espacio, canales) => {
        try {
          if (!espacio.isRGB()) return;
          const color = canales.reduce((rgb, canal) => (rgb << 8) | Math.round(canal * 255), 0);
          const fila = colores.get(color);
          if (!fila) return;
          const [, y0, , y1] = limiteTrazado(ruta, matriz);
          const previo = limites.get(fila);
          if (previo?.pagina === -1) return;
          const mismoFolio = !previo || previo.pagina === pagina;
          limites.set(fila, { pagina: mismoFolio ? pagina : -1,
            inicio: Math.min(previo?.inicio ?? Infinity, y0 - margen), fin: Math.max(previo?.fin ?? -Infinity, y1 - margen) });
        } finally { ruta.destroy(); espacio.destroy(); }
      },
    });
    try { folio.run(dispositivo, m.Matrix.identity); dispositivo.close(); }
    finally { dispositivo.destroy(); folio.destroy(); }
  }
  return limites;
}

/** Mide con la misma caja y las mismas fuentes del PDF antes de repetir cabeceras y pies. */
export function paginarTablasHtml(m: typeof MuPDF, tablas: TablaHtml[], elementos: Elemento[], abrir: AbrirHtml,
                                  alto: number, margen: number, antesDe?: (tabla: Elemento) => boolean,
                                  tablasEspaciadas?: WeakMap<Elemento, TablaConEspaciado>, margenInferior = margen): void {
  const marca = `tabla-${crypto.randomUUID()}`;
  const temporales = new Map<Elemento, { valor: string; vacio: boolean }>();
  const anclajes = new Set<Elemento>();
  const id = (nodo: Elemento) => {
    const previo = nodo.attrs.find(a => a.name === 'id');
    if (previo?.value) return '#' + previo.value;
    const valor = `${marca}-${temporales.size}`;
    temporales.set(nodo, { valor, vacio: previo !== undefined });
    if (previo) previo.value = valor;
    else nodo.attrs.push({ name: 'id', value: valor });
    return '#' + valor;
  };
  const quitarMarca = (nodo: Elemento) => {
    const temporal = temporales.get(nodo);
    if (!temporal) return;
    const atributo = nodo.attrs.find(a => a.name === 'id' && a.value === temporal.valor);
    if (atributo && temporal.vacio) atributo.value = '';
    else if (atributo) nodo.attrs = nodo.attrs.filter(a => a !== atributo);
  };
  const marcaDeMedicion = () => {
    const nodo = arbolHtml.createElement('marca-tabla', html.NS.HTML, [
      { name: 'style', value: 'display:block !important;height:0 !important;margin:0 !important;padding:0 !important;border:0 !important' },
    ]);
    anclajes.add(nodo);
    return nodo;
  };
  const marcasDeFila: Elemento[] = [];
  const inicioDeFila = (fila: Elemento, primeraCelda?: number) => {
    if (primeraCelda === undefined) return id(fila);
    // Los destinos de tr suelen apuntar a la línea base, pero en una fila con
    // tablas interiores pueden apuntar al inicio del primer bloque.
    const celda = elementos[primeraCelda], marca = marcaDeMedicion(), primero = celda.childNodes[0];
    if (primero) arbolHtml.insertBefore(celda, marca, primero);
    else arbolHtml.appendChild(celda, marca);
    marcasDeFila.push(marca);
    return id(marca);
  };
  const trabajos = tablas.flatMap<TrabajoTabla>(info => {
    const tabla = elementos[info.indice], padre = tabla.parentNode;
    if (!padre) return [];
    const filas = info.filas.map(fila => {
      const nodo = elementos[fila.indice];
      return { ...fila, nodo, grupo: nodo.parentNode as Elemento };
    });
    const cabecera = info.cabecera === undefined ? undefined : elementos[info.cabecera];
    const pie = info.pie === undefined ? undefined : elementos[info.pie];
    const primeraFilaPie = info.primeraFilaPie === undefined ? undefined : elementos[info.primeraFilaPie];
    if (pie) {
      arbolHtml.detachNode(pie);
      arbolHtml.appendChild(tabla, pie);
    }
    const cuerpo = filas[0].nodo.parentNode;
    if (cabecera && cuerpo && arbolHtml.isElementNode(cuerpo) && cuerpo.parentNode === tabla
      && tabla.childNodes.indexOf(cabecera) > tabla.childNodes.indexOf(cuerpo)) {
      arbolHtml.detachNode(cabecera);
      arbolHtml.insertBefore(tabla, cabecera, cuerpo);
    }
    const { arriba, abajo } = colocarTitulos(tabla, elementos, info.titulos);
    let medidaColumnas: Elemento | undefined;
    if (info.cuadricula) {
      agregarEstilo(tabla, `width:${info.cuadricula.ancho}pt!important`);
      for (const indice of info.cuadricula.fondosTrasladados ?? []) {
        agregarEstilo(elementos[indice], 'background-color:transparent!important');
      }
      if (info.cuadricula.fija) agregarEstilo(tabla, 'box-sizing:content-box!important');
      if (info.cuadricula.fija || info.cuadricula.columnas) {
        for (const hijo of tabla.childNodes) {
          if (arbolHtml.isElementNode(hijo) && ['colgroup', 'col'].includes(hijo.tagName)) agregarEstilo(hijo, 'display:none!important');
        }
      }
      if (info.cuadricula.columnas) {
        medidaColumnas = fijarCuadricula(tabla, info.cuadricula.columnas);
        for (const { indice } of info.cuadricula.celdas) agregarEstilo(elementos[indice], 'width:auto!important');
      } else {
        for (const { indice, ancho } of info.cuadricula.celdas) agregarEstilo(elementos[indice], `width:${ancho}pt!important`);
      }
    }
    const extensiones = info.extensiones ?? [];
    for (const extension of extensiones) fijarExtension(elementos[extension.indice], extension.hasta - extension.desde);
    // El destino de la tabla puede apuntar a la línea base de su primer texto.
    // Las continuaciones disponen de una página medida desde el borde de la tabla.
    const principio = marcaDeMedicion();
    arbolHtml.insertBefore(padre, principio, tabla);
    let titulo: string | undefined;
    if (arriba) {
      const inicio = marcaDeMedicion();
      arbolHtml.insertBefore(padre, inicio, arriba);
      titulo = id(inicio);
    }
    const final = marcaDeMedicion();
    const siguiente = padre.childNodes[padre.childNodes.indexOf(tabla) + 1];
    if (siguiente) arbolHtml.insertBefore(padre, final, siguiente);
    else arbolHtml.appendChild(padre, final);
    let finInferior: string | undefined;
    if (abajo && info.anidada) {
      const limite = marcaDeMedicion(), posterior = padre.childNodes[padre.childNodes.indexOf(abajo) + 1];
      if (posterior) arbolHtml.insertBefore(padre, limite, posterior);
      else arbolHtml.appendChild(padre, limite);
      finInferior = id(limite);
    }
    const tablaEspaciada = tablasEspaciadas?.get(tabla);
    if (tablaEspaciada) tablaEspaciada.medidaColumnas = medidaColumnas;
    return [{ tabla, cabecera, pie, primeraFilaPie, medidaColumnas, filas, final, bordesColapsados: !!info.bordesColapsados,
      medirBordesDeFila: !info.bordesColapsados && !info.espaciadoEjes && !info.anidada && !info.contieneAnidadas
        && !extensiones.length && !filas.some(fila => fila.continuacion),
      espaciadoDeContinuacion: info.espaciadoDeContinuacion,
      espaciadoSuperior: info.espaciadoEjes?.vertical ?? info.espaciadoSuperior ?? 0,
      espaciadoEjes: info.espaciadoEjes, tablasEspaciadas, marcaOcultos: tablaEspaciada?.marcaOcultos,
      columnas: info.cuadricula ? undefined : info.medidas,
      cuadriculaCeldas: info.cuadricula?.columnas && new Map(info.cuadricula.celdas.map(celda => [celda.indice, celda])),
      arriba, abajo, titulo, finInferior, titulos: info.titulos, extensiones, anidada: !!info.anidada,
      rellenoSuperiorCabecera: info.espaciadoEjes ? undefined : info.rellenoSuperiorCabecera,
      rellenoSuperiorPie: info.espaciadoEjes ? undefined : info.rellenoSuperiorPie,
      rellenoInferiorPie: info.rellenoInferiorPie,
      principio: id(principio), idsFilas: filas.map(fila => inicioDeFila(fila.nodo, fila.primeraCelda)),
      idPie: primeraFilaPie ? inicioDeFila(primeraFilaPie, info.primeraCeldaPie) : undefined, fin: id(final) }];
  });
  const abrirContinuo = () => {
    // Un salto posterior mueve la marca de fin a otro folio incluso con altura de medición.
    const estilos = trabajos.map(({ tabla }) => {
      const estilo = tabla.attrs.find(a => a.name === 'style'), previo = estilo?.value;
      forzarDespues(tabla, 'auto');
      return { tabla, estilo, previo };
    });
    try { return abrir(ALTURA_DE_MEDICION); }
    finally {
      for (const { tabla, estilo, previo } of estilos) {
        if (estilo && previo !== undefined) estilo.value = previo;
        else tabla.attrs = tabla.attrs.filter(a => a.name !== 'style');
      }
    }
  };
  const abrirConBordes = (seleccion: TrabajoTabla[] = trabajos) => {
    const colores = new Map<number, Elemento>();
    const atributos = new Map<Elemento, Elemento['attrs']>();
    for (const trabajo of seleccion) {
      if (!trabajo.medirBordesDeFila) continue;
      const filas = trabajo.filas.map(fila => fila.nodo);
      if (trabajo.primeraFilaPie) filas.push(trabajo.primeraFilaPie);
      for (const fila of filas) {
        let marca: number;
        do { marca = crypto.getRandomValues(new Uint32Array(1))[0] & 0xffffff; }
        while (marca === 0 || marca === 0xffffff || colores.has(marca));
        colores.set(marca, fila);
        const color = '#' + marca.toString(16).padStart(6, '0');
        for (const celda of fila.childNodes) {
          if (!arbolHtml.isElementNode(celda) || celda.tagName !== 'td' && celda.tagName !== 'th') continue;
          atributos.set(celda, celda.attrs);
          celda.attrs = celda.attrs.map(atributo => ({ ...atributo }));
          // La caja y los trazos del borde revelan la altura de la fila sin cambiar su composición.
          agregarEstilo(celda, `background-color:${color}!important;border-color:${color}!important`);
        }
      }
    }
    let documento: DocumentoMuPdf | undefined;
    try {
      documento = abrirContinuo();
      return { documento, limites: medirBordesDeFilas(m, documento, colores, margen) };
    } catch (error) {
      documento?.destroy();
      throw error;
    } finally { for (const [celda, previo] of atributos) celda.attrs = previo; }
  };
  let continua: DocumentoMuPdf | undefined, normal: DocumentoMuPdf | undefined;
  try {
    if (!trabajos.length) return;
    const titulos = new Set(trabajos.flatMap(({ arriba, abajo }) => [arriba, abajo]));
    const omitir = (nodo: Elemento) => anclajes.has(nodo) || titulos.has(nodo);
    const marcasDeContenido = (padre: Elemento, primero?: Hijo, siguiente?: Hijo) => {
      const desde = marcaDeMedicion(), hasta = marcaDeMedicion();
      if (primero) arbolHtml.insertBefore(padre, desde, primero);
      else arbolHtml.appendChild(padre, desde);
      if (siguiente) arbolHtml.insertBefore(padre, hasta, siguiente);
      else arbolHtml.appendChild(padre, hasta);
      marcasDeFila.push(desde, hasta);
      return { desde: id(desde), hasta: id(hasta) };
    };
    const muestrasDeCeldas = new Map<Elemento, MuestraContenido[]>();
    const estilosDeParrafo = new Map<Elemento, ParrafoDeTablaHtml>();
    for (const trabajo of trabajos) {
      for (const fila of trabajo.filas) {
        for (const celda of fila.continuacion?.celdas ?? []) {
          const nodo = elementos[celda.indice];
          const tablas = new Set(celda.tablas.map(indice => elementos[indice]));
          const bloques = new Set(celda.bloques.map(indice => elementos[indice]));
          const cajas = new Map(celda.cajas.map(caja => [elementos[caja.indice], caja.recortar]));
          for (const parrafo of celda.parrafos) estilosDeParrafo.set(elementos[parrafo.indice], parrafo);
          const muestrear = (contenedor: Elemento): MuestraContenido[] =>
            contenidoDeCelda(contenedor, tablas, bloques, omitir).map(parte => {
              if (!Array.isArray(parte)) return parte;
              const siguiente = contenedor.childNodes[contenedor.childNodes.indexOf(parte.at(-1)!) + 1];
              const limites = marcasDeContenido(contenedor, parte[0], siguiente);
              const hija = parte[0];
              const recortar = parte.length === 1 && arbolHtml.isElementNode(hija) ? cajas.get(hija) : undefined;
              if (recortar === undefined || !arbolHtml.isElementNode(hija)) return { ...limites, nodos: parte };
              const interior = marcasDeContenido(hija, hija.childNodes[0]);
              return { ...limites, nodos: parte, interior: { ...interior, nodo: hija, recortar, partes: muestrear(hija) } };
            });
          muestrasDeCeldas.set(nodo, muestrear(nodo));
        }
      }
    }
    const medicionConBordes = abrirConBordes();
    const medicion = continua = medicionConBordes.documento;
    const medir = (documento: DocumentoMuPdf, trabajo: TrabajoTabla, limites?: LimitesDeFilas) => {
      const resultado = medirTabla(documento, trabajo, limites);
      if (resultado) {
        const margenInferior = trabajo.titulos?.margenInferior ?? 0;
        if (trabajo.idPie) resultado.pie = Math.max(0, resultado.pie - margenInferior);
        else resultado.filas[resultado.filas.length - 1] = Math.max(0, resultado.filas.at(-1)! - margenInferior);
      }
      return resultado;
    };
    const medidas = trabajos.map(trabajo => medir(medicion, trabajo, medicionConBordes.limites));
    const contenidoMedido = new Map<Elemento, (ContenidoMedido | undefined)[]>();
    const parrafosPorMedir: { nodo: Elemento; estilo: ParrafoDeTablaHtml; bloque: BloqueInterior; desde: string }[] = [];
    const medirContenido = (parte: MuestraContenido): ContenidoMedido | undefined => {
      if (!('nodos' in parte)) return parte;
      const desde = medicion.resolveLinkDestination(parte.desde), hasta = medicion.resolveLinkDestination(parte.hasta);
      const altura = hasta.y - desde.y;
      if (desde.page !== hasta.page || desde.page < 0 || !Number.isFinite(altura) || altura < 0) return;
      if (parte.interior) {
        const inicio = medicion.resolveLinkDestination(parte.interior.desde), fin = medicion.resolveLinkDestination(parte.interior.hasta);
        const contenidos = parte.interior.partes.map(medirContenido);
        if (desde.page === inicio.page && desde.page === fin.page && contenidos.length
          && contenidos.every(contenido => contenido !== undefined)) {
          return { caja: parte.interior.nodo, contenidos, altura, inicio: Math.max(0, inicio.y - desde.y),
            fin: Math.max(0, hasta.y - fin.y), recortar: parte.interior.recortar };
        }
      }
      const bloque: BloqueInterior = { nodos: parte.nodos, altura };
      const nodo = parte.nodos[0];
      if (parte.nodos.length === 1 && arbolHtml.isElementNode(nodo)) {
        const estilo = estilosDeParrafo.get(nodo);
        if (estilo && altura + TOLERANCIA >= estilo.interlineado * (estilo.huerfanas + estilo.viudas)) {
          parrafosPorMedir.push({ nodo, estilo, bloque, desde: parte.desde });
        }
      }
      return bloque;
    };
    for (const [celda, muestra] of muestrasDeCeldas) contenidoMedido.set(celda, muestra.map(medirContenido));
    const tablasMedidas = new Map<TrabajoTabla, Interior>();
    const porTabla = new Map<Elemento, Interior>();
    for (const [i, trabajo] of trabajos.entries()) {
      const medida = medidas[i];
      if (!medida) continue;
      const alturaOriginal = medida.filas.reduce((total, altura) => total + altura, 0)
        + medida.cabecera + medida.pie + medida.titulo + medida.tituloInferior;
      const interior: Interior = { trabajo, medidas: medida, alturaOriginal, interiores: new Map(), extensionesPorFila: new Map() };
      tablasMedidas.set(trabajo, interior);
      porTabla.set(trabajo.tabla, interior);
    }
    continua.destroy();
    continua = undefined;
    if (parrafosPorMedir.length) {
      const prefijo = `linea-${crypto.randomUUID().slice(0, 8)}`;
      const marcados = parrafosPorMedir.map(({ nodo, estilo, bloque }, i) => marcarParrafo(nodo, estilo, bloque.altura, `${prefijo}-${i}`));
      try {
        const conLineas = continua = abrirContinuo();
        for (const [i, { bloque, desde }] of parrafosPorMedir.entries()) {
          bloque.parrafo = marcados[i].medir(conLineas, conLineas.resolveLinkDestination(desde).page);
        }
      } finally {
        continua?.destroy();
        continua = undefined;
        for (const parrafo of marcados) parrafo.restaurar();
      }
    }
    const resolverContenido = (parte: ContenidoMedido | undefined): ContenidoInterior | undefined => {
      if (!parte || 'nodos' in parte) return parte;
      if (!('caja' in parte)) return porTabla.get(parte);
      const contenidos = parte.contenidos.map(resolverContenido);
      if (contenidos.every(contenido => contenido !== undefined)) return { ...parte, contenidos };
      return undefined;
    };
    const celdasPorFila = new Map<Elemento, CeldaInterior[]>();
    for (const trabajo of trabajos) {
      for (const fila of trabajo.filas) {
        if (!fila.continuacion) continue;
        const celdas = fila.continuacion.celdas.map(celda => {
          const nodo = elementos[celda.indice];
          const contenidos = contenidoMedido.get(nodo)?.map(resolverContenido);
          if (!contenidos?.length || !contenidos.every(parte => parte !== undefined)) return;
          return { nodo, contenidos, inicio: celda.inicio, fin: celda.fin, extra: celda.total };
        });
        if (celdas.every(celda => celda !== undefined)) celdasPorFila.set(fila.nodo, celdas);
      }
    }
    const celdasPaginadas = new Set([...celdasPorFila.values()].flatMap(celdas => celdas.map(celda => celda.nodo)));
    const extensionesPaginadas = new Map<TrabajoTabla, CeldaExtendidaHtml[]>();
    const alturasCorregidas = new Map<TrabajoTabla, Map<number, number>>();
    for (const trabajo of trabajos) {
      const extensiones = trabajo.extensiones.filter(extension => celdasPaginadas.has(elementos[extension.indice]));
      if (!extensiones.length) continue;
      extensionesPaginadas.set(trabajo, extensiones);
    }
    // Apartamos el detalle de las celdas extendidas para medir la altura de sus filas vecinas.
    // Medimos los niveles por separado porque apartar una celda exterior oculta sus tablas interiores.
    for (const grupo of agruparTablasPorNivel([...extensionesPaginadas], ([trabajo]) => trabajo.tabla)) {
      const contenidosApartados = new Map<Elemento, Hijo[]>();
      try {
        for (const [, extensiones] of grupo) {
          for (const { indice } of extensiones) {
            const celda = elementos[indice], hijos = [...celda.childNodes];
            contenidosApartados.set(celda, hijos);
            for (const hijo of hijos) {
              if (!arbolHtml.isElementNode(hijo) || !anclajes.has(hijo)) arbolHtml.detachNode(hijo);
            }
          }
        }
        const sinDetalles = continua = abrirContinuo();
        for (const [trabajo, extensiones] of grupo) {
          const base = medir(sinDetalles, trabajo);
          if (!base) continue;
          const alturas = new Map<number, number>();
          for (const { desde, hasta } of extensiones) {
            for (let fila = desde; fila < hasta; fila++) alturas.set(fila, base.filas[fila]);
          }
          alturasCorregidas.set(trabajo, alturas);
        }
      } finally {
        continua?.destroy();
        continua = undefined;
        for (const [celda, hijos] of contenidosApartados) {
          for (const hijo of hijos) {
            if (hijo.parentNode === celda) arbolHtml.detachNode(hijo);
            arbolHtml.appendChild(celda, hijo);
          }
        }
      }
    }
    for (const marca of marcasDeFila) {
      arbolHtml.detachNode(marca);
      anclajes.delete(marca);
    }

    for (const [trabajo, interior] of tablasMedidas) {
      const extendidas = new Set(trabajo.extensiones.map(extension => elementos[extension.indice]));
      const corregidas = alturasCorregidas.get(trabajo);
      if (corregidas) interior.medidas = { ...interior.medidas, filas: interior.medidas.filas.map((altura, fila) => corregidas.get(fila) ?? altura) };
      for (const [i, fila] of trabajo.filas.entries()) {
        const celdas = celdasPorFila.get(fila.nodo);
        if (!celdas || (!corregidas && celdas.some(celda => extendidas.has(celda.nodo)))) continue;
        const alturas = celdas.map(celda => celda.contenidos.reduce((total, parte) =>
          total + ('trabajo' in parte ? parte.alturaOriginal : parte.altura), celda.extra));
        const extra = Math.max(0, interior.medidas.filas[i] - Math.max(...alturas));
        for (const celda of celdas) celda.extra += extra;
        interior.interiores.set(fila.nodo, celdas);
      }
      for (const extension of trabajo.extensiones) {
        const hijas = interior.interiores.get(trabajo.filas[extension.desde].nodo);
        // Los tramos de estas celdas ya protegen el contenido que debe continuar.
        if (hijas?.some(hija => hija.nodo === elementos[extension.indice])) continue;
        const lista = interior.extensionesPorFila.get(extension.desde) ?? [];
        lista.push(extension);
        interior.extensionesPorFila.set(extension.desde, lista);
      }
    }

    for (const [indice, trabajo] of trabajos.entries()) {
      let medida = medidas[indice];
      const interior = tablasMedidas.get(trabajo);
      if (!medida || !interior || trabajo.anidada) continue;
      if (antesDe?.(trabajo.tabla)) {
        normal?.destroy();
        normal = undefined;
      }
      normal ??= abrir(alto);
      let inicio = normal.resolveLinkDestination(trabajo.titulo ?? trabajo.principio);
      if (inicio.page < 0 || !Number.isFinite(inicio.y)) continue;
      const extendidas = new Set(trabajo.extensiones.map(extension => elementos[extension.indice]));
      const altoPagina = alto - margen - margenInferior;
      const conInteriores = planificarInteriores(interior, inicio.y, altoPagina, elementos, abrir);
      let plan = conInteriores?.plan ?? fragmentosDeTabla(trabajo.filas, medida, inicio.y, altoPagina, trabajo.extensiones,
        trabajo.espaciadoEjes?.vertical);
      if (!plan || (!plan.mover && plan.fragmentos.length < 2)) continue;
      const columnas = !conInteriores && trabajo.columnas && plan.fragmentos.length > 1
        ? medirColumnas(m, abrirContinuo, trabajo.columnas.regular.map(indice => elementos[indice])) : undefined;
      if (trabajo.columnas && columnas) {
        const revertir = fijarColumnas(trabajo.tabla, trabajo.columnas, columnas, elementos);
        normal.destroy();
        normal = undefined;
        const medicionConColumnas = abrirConBordes([trabajo]);
        const conColumnas = continua = medicionConColumnas.documento;
        medida = medir(conColumnas, trabajo, medicionConColumnas.limites);
        conColumnas.destroy();
        continua = undefined;
        normal = abrir(alto);
        inicio = normal.resolveLinkDestination(trabajo.titulo ?? trabajo.principio);
        plan = medida && inicio.page >= 0 && Number.isFinite(inicio.y)
          ? fragmentosDeTabla(trabajo.filas, medida, inicio.y, altoPagina, trabajo.extensiones, trabajo.espaciadoEjes?.vertical) : undefined;
        if (!plan || plan.fragmentos.length < 2) {
          revertir();
          normal.destroy();
          normal = undefined;
          continue;
        }
      }
      quitarMarca(trabajo.tabla);
      if (trabajo.primeraFilaPie) quitarMarca(trabajo.primeraFilaPie);
      normal.destroy();
      normal = undefined;
      const detalles: FragmentoConDetalles[] = [], alturasDetalles = new Map<Elemento, number>();
      const filasFinales = conInteriores?.unidades.map(unidad =>
        'partes' in unidad ? partirFilaInterior(unidad, elementos, extendidas, detalles, alturasDetalles) : unidad) ?? trabajo.filas;
      const extensiones = conInteriores ? remapearExtensiones(trabajo.extensiones, conInteriores.unidades) : trabajo.extensiones;
      const pies: PieDeFragmento[] = [];
      const detallesExteriores = reemplazarTabla(trabajo, filasFinales, plan, elementos, extensiones,
        trabajo.cuadriculaCeldas && alturasDetalles.size ? { celdas: trabajo.cuadriculaCeldas, alturas: alturasDetalles } : undefined,
        trabajo.rellenoInferiorPie && { rellenos: trabajo.rellenoInferiorPie, fragmentos: pies });
      situarDetallesExtendidos([...detalles, ...detallesExteriores], abrir);
      ajustarEspacioDelPie(pies, abrir);
      arbolHtml.detachNode(trabajo.final);
      anclajes.delete(trabajo.final);
    }
  } finally {
    normal?.destroy();
    continua?.destroy();
    for (const anclaje of anclajes) arbolHtml.detachNode(anclaje);
    for (const nodo of temporales.keys()) quitarMarca(nodo);
  }
}
