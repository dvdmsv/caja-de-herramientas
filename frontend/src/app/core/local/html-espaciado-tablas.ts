import { defaultTreeAdapter as arbolHtml, html, serialize, type DefaultTreeAdapterMap } from 'parse5';
import type { TablaHtml } from './tipos';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];
type Hijo = DefaultTreeAdapterMap['childNode'];

export type EspaciadoDeTabla = { horizontal: number; vertical: number; columnas?: number[] };
export type TablaConEspaciado = { espaciado: EspaciadoDeTabla; continua?: boolean; soloAlContinuar?: boolean; filaPartida?: boolean;
  pie?: Elemento; medidaColumnas?: Elemento; marcaOcultos?: string };

const GRUPOS = new Set(['thead', 'tbody', 'tfoot']);
const FILAS = new Set(['tr']);
const CELDAS = new Set(['th', 'td']);
const INVISIBLE = 'visibility:hidden!important;background:transparent!important;border:0!important;padding:0!important;'
  + 'margin:0!important;line-height:0!important;font-size:0!important';

function hijosDe(nodo: Elemento, etiquetas: ReadonlySet<string>, marcaOcultos?: string): Elemento[] {
  return nodo.childNodes.filter(arbolHtml.isElementNode).filter(hijo => etiquetas.has(hijo.tagName)
    && (!marcaOcultos || !hijo.attrs.some(attr => attr.name === marcaOcultos)));
}

function extension(celda: Elemento, atributo: string, limite: number): number {
  const numero = parseInt(celda.attrs.find(attr => attr.name === atributo)?.value ?? '', 10);
  if (atributo === 'rowspan' && numero === 0) return limite;
  return Math.min(limite, Math.max(1, numero || 1));
}

function conEstilo(estilo: string | undefined, css: string): string {
  const inicial = estilo?.trimEnd();
  return inicial ? inicial + (inicial.endsWith(';') ? '' : ';') + css : css;
}

function celdaDeEspacio(ancho: number | undefined, alto: number, columnas = 1): Elemento {
  const anchura = ancho === undefined ? 'auto' : `${ancho}pt`;
  const atributos = [{ name: 'style', value: `${INVISIBLE};display:table-cell!important;width:${anchura}!important;height:${alto}pt!important` }];
  if (columnas > 1) atributos.push({ name: 'colspan', value: String(columnas) });
  const celda = arbolHtml.createElement('td', html.NS.HTML, atributos);
  // El bloque vacío reinicia la altura que deja la celda anterior en el motor.
  arbolHtml.appendChild(celda, arbolHtml.createElement('div', html.NS.HTML, [
    { name: 'style', value: `${INVISIBLE};display:block!important;position:static!important;height:0!important` },
  ]));
  return celda;
}

function filaDeEspacio(alto: number): Elemento {
  return arbolHtml.createElement('tr', html.NS.HTML, [
    { name: 'style', value: `${INVISIBLE};display:table-row!important;height:${alto}pt!important` },
  ]);
}

function rejilla(filas: Elemento[], marcaOcultos?: string) {
  const ocupadas: number[] = [], bordesOcupados: number[] = [];
  return filas.map((fila, i) => {
    let inicio = 0;
    const celdas = hijosDe(fila, CELDAS, marcaOcultos).map(celda => {
      while ((ocupadas[inicio] ?? 0) > i) inicio++;
      const columnas = extension(celda, 'colspan', 1000);
      const filasAbarcadas = extension(celda, 'rowspan', filas.length - i);
      const fin = i + filasAbarcadas;
      const posicion = { celda, inicio, columnas, fin };
      if (filasAbarcadas > 1) {
        for (let j = inicio; j < inicio + columnas; j++) ocupadas[j] = fin;
        for (let j = inicio + 1; j < inicio + columnas; j++) bordesOcupados[j] = fin;
      }
      inicio += columnas;
      return posicion;
    });
    return { fila, celdas, ancho: Math.max(inicio, ocupadas.length), ocupadas: ocupadas.slice(), bordesOcupados: bordesOcupados.slice() };
  });
}

function ponerEspaciado(tabla: Elemento, { espaciado, continua, filaPartida, pie, medidaColumnas, marcaOcultos }: TablaConEspaciado,
                        restaurar: (() => void)[]): void {
  const { horizontal, vertical, columnas } = espaciado;
  const grupos = hijosDe(tabla, GRUPOS, marcaOcultos).filter(grupo => grupo !== medidaColumnas).map(grupo => ({
    grupo, filas: rejilla(hijosDe(grupo, FILAS, marcaOcultos), marcaOcultos),
  })).filter(({ filas }) => filas.length);
  if (!grupos.length) return;
  const total = grupos.reduce((maximo, { filas }) => filas.reduce((mayor, fila) => Math.max(mayor, fila.ancho), maximo), columnas?.length ?? 0);
  if (horizontal && columnas?.length !== total) return;
  // Las columnas de separación ocupan las posiciones pares, incluidos los dos extremos.
  const pistas = horizontal ? 2 * total + 1 : total;
  const estilo = tabla.attrs.find(attr => attr.name === 'style')?.value;
  const ancho = columnas && horizontal ? `;width:${columnas.reduce((suma, medida) => suma + medida, horizontal * (total + 1))}pt!important` : '';
  const atributos = tabla.attrs;
  tabla.attrs = [...atributos.filter(attr => attr.name !== 'style'),
    { name: 'style', value: conEstilo(estilo, `border-spacing:0!important${ancho}`) }];
  restaurar.push(() => { tabla.attrs = atributos; });

  const insertar = (padre: Elemento, nodo: Elemento, antes?: Hijo) => {
    if (antes) arbolHtml.insertBefore(padre, nodo, antes);
    else arbolHtml.appendChild(padre, nodo);
    restaurar.push(() => arbolHtml.detachNode(nodo));
  };
  if (horizontal && columnas) {
    const medida = arbolHtml.createElement('thead', html.NS.HTML, [{ name: 'style', value: `${INVISIBLE};display:table-header-group!important` }]);
    const fila = filaDeEspacio(0);
    arbolHtml.appendChild(medida, fila);
    arbolHtml.appendChild(fila, celdaDeEspacio(horizontal, 0));
    for (const medida of columnas) {
      arbolHtml.appendChild(fila, celdaDeEspacio(medida, 0));
      arbolHtml.appendChild(fila, celdaDeEspacio(horizontal, 0));
    }
    if (medidaColumnas) {
      const siguiente = tabla.childNodes[tabla.childNodes.indexOf(medidaColumnas) + 1];
      arbolHtml.detachNode(medidaColumnas);
      restaurar.push(() => {
        if (siguiente) arbolHtml.insertBefore(tabla, medidaColumnas, siguiente);
        else arbolHtml.appendChild(tabla, medidaColumnas);
      });
    }
    insertar(tabla, medida, grupos[0].grupo);
  }

  for (const [g, { grupo, filas }] of grupos.entries()) {
    const faltaHuecoFinal = (filaPartida && (grupos[g + 1]?.grupo === pie || !pie && g === grupos.length - 1));
    const huecos = filas.map(({ ocupadas }, i) => !!vertical && (i < filas.length - 1
      ? !!horizontal || ocupadas.filter(fin => fin > i + 1).length < total
      : !faltaHuecoFinal));
    // MuPDF aplica la altura pendiente de un rowspan al inicio de su última fila.
    // La fila de altura cero recibe ese ajuste después de las celdas que sí tienen contenido.
    const cierres = filas.map(({ ocupadas }, i) => ocupadas.includes(i + 1));
    const acumulados = [0];
    for (const [i, hueco] of huecos.entries()) acumulados.push(acumulados.at(-1)! + Number(hueco) + Number(cierres[i]));
    if (g === 0 && !continua && vertical) {
      const fila = filaDeEspacio(vertical);
      arbolHtml.appendChild(fila, celdaDeEspacio(undefined, vertical, pistas));
      insertar(grupo, fila, filas[0].fila);
    }
    for (const [i, { fila, celdas, ocupadas, bordesOcupados }] of filas.entries()) {
      let anterior = 0;
      for (const { celda, inicio, columnas, fin } of celdas) {
        if (horizontal) {
          for (let x = anterior; x <= inicio; x++) {
            if ((bordesOcupados[x] ?? 0) <= i) insertar(fila, celdaDeEspacio(horizontal, 0), celda);
          }
        }
        anterior = inicio + columnas;
        // Todas las celdas que acaban en esa fila pintan el fondo hasta su altura definitiva.
        const filasAbarcadas = fin - i + acumulados[fin - 1] - acumulados[i] + Number(cierres[fin - 1]);
        if (!horizontal && filasAbarcadas === fin - i) continue;
        const atributos = celda.attrs;
        const columnasAbarcadas = horizontal ? 2 * columnas - 1 : columnas;
        celda.attrs = [...atributos];
        for (const [nombre, cantidad] of [['rowspan', filasAbarcadas], ['colspan', columnasAbarcadas]] as const) {
          const anterior = atributos.find(attr => attr.name === nombre);
          if (!anterior && cantidad === 1) continue;
          celda.attrs = celda.attrs.filter(attr => attr.name !== nombre);
          celda.attrs.push({ name: nombre, value: String(cantidad) });
        }
        if (horizontal) {
          const estilo = atributos.find(attr => attr.name === 'style')?.value;
          celda.attrs = [...celda.attrs.filter(attr => attr.name !== 'style'),
            { name: 'style', value: conEstilo(estilo, 'width:auto!important') }];
        }
        restaurar.push(() => { celda.attrs = atributos; });
      }
      if (horizontal) for (let x = anterior; x <= total; x++) {
        if ((bordesOcupados[x] ?? 0) <= i) insertar(fila, celdaDeEspacio(horizontal, 0));
        if (x < total && (ocupadas[x] ?? 0) <= i) insertar(fila, celdaDeEspacio(undefined, 0));
      }
      const siguiente = filas[i + 1]?.fila;
      if (cierres[i]) insertar(grupo, filaDeEspacio(0), siguiente);
      if (!huecos[i]) continue;
      const hueco = filaDeEspacio(vertical);
      const libres: boolean[] = Array.from({ length: pistas }, (_, x) => {
        if (i === filas.length - 1) return true;
        if (horizontal && x % 2 === 0) return (bordesOcupados[x / 2] ?? 0) <= i + 1;
        const columna = horizontal ? (x - 1) / 2 : x;
        return (ocupadas[columna] ?? 0) <= i + 1;
      });
      for (let x = 0; x < pistas;) {
        if (!libres[x]) { x++; continue; }
        let fin = x + 1;
        while (libres[fin]) fin++;
        arbolHtml.appendChild(hueco, celdaDeEspacio(undefined, vertical, fin - x));
        x = fin;
      }
      insertar(grupo, hueco, siguiente);
    }
  }
}

export function registrarTablasEspaciadas(tablas: TablaHtml[], elementos: Elemento[]): WeakMap<Elemento, TablaConEspaciado> | undefined {
  let registradas: WeakMap<Elemento, TablaConEspaciado> | undefined;
  for (const { indice, pie, espaciadoEjes, espaciadoDeContinuacion, cajasOcultas } of tablas) {
    const espaciado = espaciadoEjes ?? espaciadoDeContinuacion;
    if (!espaciado) continue;
    const marcaOcultos = cajasOcultas?.length ? `data-fila-oculta-${crypto.randomUUID()}` : undefined;
    if (marcaOcultos) for (const oculto of cajasOcultas!) elementos[oculto].attrs.push({ name: marcaOcultos, value: '' });
    (registradas ??= new WeakMap()).set(elementos[indice], {
      espaciado, soloAlContinuar: !espaciadoEjes, marcaOcultos, pie: pie === undefined ? undefined : elementos[pie],
    });
  }
  return registradas;
}

/** Solo modifica el árbol que recibe MuPDF. El paginador mantiene los tramos en filas y columnas originales. */
export function serializarConEspaciado(raiz: DefaultTreeAdapterMap['parentNode'], tablas: WeakMap<Elemento, TablaConEspaciado>): string {
  const restaurar: (() => void)[] = [], pendientes: Nodo[] = [raiz];
  try {
    while (pendientes.length) {
      const nodo = pendientes.pop()!;
      if ('childNodes' in nodo) for (const hijo of nodo.childNodes) pendientes.push(hijo);
      if (!arbolHtml.isElementNode(nodo) || nodo.tagName !== 'table') continue;
      const medida = tablas.get(nodo);
      if (medida && (!medida.soloAlContinuar || medida.continua)) ponerEspaciado(nodo, medida, restaurar);
    }
    return serialize(raiz);
  } finally {
    for (const revertir of restaurar.reverse()) revertir();
  }
}
