import type { Element } from 'xml-js';
import { escaparMarkdown, tablaMarkdown } from './estructura-pdf';
import type { LeerRangoChartEx } from './rangos-chartex';
import { hijo, hijos, leerXml, nombre, textoXml, todos } from './xml-office';

type Puntos = ReadonlyMap<number, string>;
export const ESPACIO_CHARTEX = 'http://schemas.microsoft.com/office/drawing/2014/chartex';
const DIMENSIONES_CHARTEX = new Map([
  ['val', 'Value'], ['x', 'X'], ['y', 'Y'], ['size', 'Size'], ['colorVal', 'Color value'],
  ['colorStr', 'Color'], ['entityId', 'Entity'],
]);
interface SerieCategorica {
  orden: number;
  etiqueta: string;
  valores: Puntos;
}
interface GrupoCategorico {
  categorias: Puntos[];
  series: SerieCategorica[];
}

function enteroSinSigno(valor: unknown): number | undefined {
  const texto = String(valor ?? '');
  return /^\d{1,10}$/.test(texto) && Number(texto) <= 0xffffffff ? Number(texto) : undefined;
}

function ordenSerie(serie: Element): number {
  return enteroSinSigno(hijo(serie, 'order')?.attributes?.['val']) ?? Infinity;
}

function puntos(cache: Element, valorDirecto = false): Puntos {
  const valores = new Map<number, string>();
  for (const punto of hijos(cache)) {
    if (nombre(punto) !== 'pt') continue;
    const idx = enteroSinSigno(punto.attributes?.['idx']);
    const valor = valorDirecto ? punto : hijo(punto, 'v');
    if (idx !== undefined && valor) valores.set(idx, textoXml(valor));
  }
  return valores;
}

function niveles(origen?: Element): Puntos[] {
  if (!origen) return [];
  for (const datos of hijos(origen)) {
    switch (nombre(datos)) {
      case 'numLit':
      case 'strLit':
        return [puntos(datos)];
      case 'numRef':
      case 'strRef': {
        const cache = hijo(datos, nombre(datos) === 'numRef' ? 'numCache' : 'strCache');
        return cache ? [puntos(cache)] : [];
      }
      case 'multiLvlStrRef': {
        const cache = hijo(datos, 'multiLvlStrCache');
        return cache ? hijos(cache).filter(c => nombre(c) === 'lvl').map(n => puntos(n)) : [];
      }
    }
  }
  return [];
}

function primeraEtiqueta(origen?: Element): string {
  const literal = hijo(hijo(origen, 'txData') ?? origen, 'v');
  if (literal) return textoXml(literal);
  const datos = niveles(origen)[0];
  if (!datos?.size) return '';
  const primero = [...datos.keys()].reduce((minimo, indice) => Math.min(minimo, indice));
  return datos.get(primero) ?? '';
}

function puntosPorOrden(columnas: Puntos[]): number[] {
  const indices = new Set<number>();
  for (const columna of columnas) for (const indice of columna.keys()) indices.add(indice);
  return [...indices].sort((a, b) => a - b);
}

function etiquetasCategorias(categorias: Puntos[], indices: number[]): string[] {
  const padres = categorias.slice(1).reverse();
  const etiquetas = padres.map(() => '');
  return indices.map(indice => {
    padres.forEach((padre, nivel) => { if (padre.has(indice)) etiquetas[nivel] = padre.get(indice)!; });
    return [...etiquetas, categorias[0]?.get(indice) ?? ''].filter(Boolean).join(' / ');
  });
}

function filasCategoricas({ categorias, series }: GrupoCategorico): string[][] {
  series.sort((a, b) => a.orden - b.orden);
  const indices = puntosPorOrden([...categorias, ...series.map(s => s.valores)]);
  const etiquetas = etiquetasCategorias(categorias, indices);
  return [['Category', ...series.map(s => s.etiqueta)], ...indices.map((indice, posicion) =>
    [etiquetas[posicion], ...series.map(s => s.valores.get(indice) ?? '')])];
}

function filasCoordenadas(series: Element[], burbujas: boolean): string[][] {
  const claves = burbujas ? ['xVal', 'yVal', 'bubbleSize'] : ['xVal', 'yVal'];
  const filas = [burbujas ? ['Series', 'X', 'Y', 'Size'] : ['Series', 'X', 'Y']];
  for (const serie of series) {
    const valores = claves.map(clave => niveles(hijo(serie, clave))[0] ?? new Map<number, string>());
    const etiqueta = primeraEtiqueta(hijo(serie, 'tx'));
    for (const indice of puntosPorOrden(valores)) filas.push([etiqueta, ...valores.map(columna => columna.get(indice) ?? '')]);
  }
  return filas;
}

function tablasDelGrafico(area: Element): string[][][] {
  const tablas: (GrupoCategorico | string[][])[] = [];
  const grupos = new Map<string, GrupoCategorico>();
  for (const [posicion, diagrama] of hijos(area).entries()) {
    const series = hijos(diagrama).filter(n => nombre(n) === 'ser').sort((a, b) => ordenSerie(a) - ordenSerie(b));
    if (!series.length) continue;
    const tipo = nombre(diagrama);
    if (tipo === 'scatterChart' || tipo === 'bubbleChart') {
      tablas.push(filasCoordenadas(series, tipo === 'bubbleChart'));
      continue;
    }
    const nivelesPorSerie = series.map(s => niveles(hijo(s, 'cat')));
    const comunes = nivelesPorSerie.find(c => c.some(nivel => nivel.size > 0)) ?? [];
    for (const [indice, serie] of series.entries()) {
      const propios = nivelesPorSerie[indice];
      const categorias = propios.some(nivel => nivel.size > 0) ? propios : comunes;
      const id = categorias.length ? JSON.stringify(categorias.map(nivel => [...nivel].sort((a, b) => a[0] - b[0]))) : String(posicion);
      let grupo = grupos.get(id);
      if (!grupo) {
        grupo = { categorias, series: [] };
        grupos.set(id, grupo);
        tablas.push(grupo);
      }
      grupo.series.push({ orden: ordenSerie(serie), etiqueta: primeraEtiqueta(hijo(serie, 'tx')),
        valores: niveles(hijo(serie, 'val'))[0] ?? new Map() });
    }
  }
  return tablas.map(tabla => Array.isArray(tabla) ? tabla : filasCategoricas(tabla));
}

function etiquetaGrafico(origen?: Element): string {
  const enriquecido = hijo(origen, 'rich');
  const etiqueta = enriquecido ? todos(enriquecido, 'p').map(p => todos(p, 't').map(textoXml).join('')).join(' ') : primeraEtiqueta(origen);
  return escaparMarkdown(etiqueta.trim().replace(/\s+/gu, ' ').replaceAll('&', '&amp;'));
}

function tablaGrafico(filas: string[][]): string {
  return tablaMarkdown(filas.map(fila => fila.map(celda => celda.replace(/\r\n?|\n/g, ' ').replaceAll('&', '&amp;'))));
}

function tablasChartEx(espacio: Element, area: Element, leerRango?: LeerRangoChartEx): string[] {
  const datos = new Map((hijo(espacio, 'chartData')?.elements ?? []).filter(n => nombre(n) === 'data')
    .map(n => [enteroSinSigno(n.attributes?.['id']), n]));
  const region = hijo(area, 'plotAreaRegion');
  return (region?.elements ?? []).filter(n => nombre(n) === 'series').flatMap(serie => {
    const id = enteroSinSigno(hijo(serie, 'dataId')?.attributes?.['val']);
    const data = id === undefined ? undefined : datos.get(id);
    if (!data) return [];
    const dimensiones = hijos(data).filter(n => ['strDim', 'numDim'].includes(nombre(n)));
    const categorias: Puntos[] = [];
    const columnas: { etiqueta: string; valores: Puntos }[] = [];
    for (const dimension of dimensiones) {
      const tipo = String(dimension.attributes?.['type'] ?? '');
      const cache = hijos(dimension).filter(n => nombre(n) === 'lvl');
      const formula = hijo(dimension, 'f') ?? hijo(dimension, 'nf');
      const niveles = cache.length ? cache.map(n => puntos(n, true)) :
        formula ? leerRango?.(textoXml(formula), String(formula.attributes?.['dir'] ?? '')) ?? [] : [];
      const nombreDimension = DIMENSIONES_CHARTEX.get(tipo);
      if (!cache.length && tipo === 'cat') niveles.reverse();
      for (const [indice, valores] of niveles.entries()) {
        if (tipo === 'cat') categorias.push(valores);
        else if (nombreDimension) {
          const etiqueta = String(cache[indice]?.attributes?.['name'] ?? '').trim() ||
            (niveles.length > 1 ? `${nombreDimension} ${indice + 1}` : nombreDimension);
          columnas.push({ etiqueta, valores });
        }
      }
    }
    const indices = puntosPorOrden([...categorias, ...columnas.map(n => n.valores)]);
    if (!indices.length || !columnas.length) return [];
    const etiquetas = etiquetasCategorias(categorias, indices);
    const filas = [[categorias.length ? 'Category' : 'Index', ...columnas.map(n => n.etiqueta)],
      ...indices.map((indice, posicion) => [categorias.length ? etiquetas[posicion] : String(indice + 1),
        ...columnas.map(n => n.valores.get(indice) ?? '')])];
    const titulo = etiquetaGrafico(hijo(serie, 'tx'));
    return [titulo ? `#### ${titulo}\n\n${tablaGrafico(filas)}` : tablaGrafico(filas)];
  });
}

export function graficoPowerPoint(bytes: Uint8Array, extendido = false,
                                 libroAdjunto?: (id: string) => LeerRangoChartEx | undefined): string {
  const espacio = hijo(leerXml(bytes), 'chartSpace');
  const grafico = hijo(espacio, 'chart');
  const area = hijo(grafico, 'plotArea');
  if (!espacio || !area) return '[unsupported chart]';
  const texto = etiquetaGrafico(hijo(hijo(grafico, 'title'), 'tx'));
  const adjunto = hijo(hijo(espacio, 'chartData'), 'externalData');
  const id = Object.entries(adjunto?.attributes ?? {}).find(([clave]) => clave.endsWith(':id'))?.[1];
  let lector: LeerRangoChartEx | null | undefined;
  const leerRango: LeerRangoChartEx = (formula, direccion) => {
    if (lector === undefined) lector = libroAdjunto?.(String(id)) ?? null;
    return lector?.(formula, direccion) ?? [];
  };
  const tablas = extendido ? tablasChartEx(espacio, area, id ? leerRango : undefined) : tablasDelGrafico(area).map(tablaGrafico);
  if (!tablas.length) return '[unsupported chart]';
  return [texto ? '### Chart: ' + texto : '### Chart', ...tablas].join('\n\n');
}
