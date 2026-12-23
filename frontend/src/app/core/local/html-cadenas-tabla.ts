import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { AnclaDeAsignacion, AnclaDeCadena } from './html-cadenas';
import type { TablaHtml } from './tipos';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];
type Hijo = DefaultTreeAdapterMap['childNode'];
type CadenaDeTabla = { ancla: AnclaDeCadena; tabla: Elemento; repetible: boolean };
type DestinosDeTabla = AnclaDeAsignacion<string>[];

const GRUPOS = new Set(['thead', 'tbody', 'tfoot']);
const CELDAS = new Set(['td', 'th']);
const REEMPLAZADOS = new Set(['img', 'br', 'hr', 'input', 'svg', 'math']);
const BLOQUES_DE_CELDA = new Set(['article', 'blockquote', 'div', 'p', 'section', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function padreDe(nodo: Elemento): Elemento | undefined {
  const padre = nodo.parentNode;
  return padre && arbolHtml.isElementNode(padre) ? padre : undefined;
}

function tablaContenedora(nodo: Elemento): Elemento | undefined {
  for (let caja: Elemento | undefined = nodo; caja; caja = padreDe(caja)) if (caja.tagName === 'table') return caja;
  return undefined;
}

function cajaEstructural(nodo: Elemento): boolean {
  return nodo.tagName === 'table' || GRUPOS.has(nodo.tagName) || nodo.tagName === 'tr' || CELDAS.has(nodo.tagName);
}

function hijosDe(nodo: Elemento): Elemento[] {
  return nodo.childNodes.filter(arbolHtml.isElementNode);
}

function primerContenidoDeTabla(nodo: Elemento): Elemento | undefined {
  let contenido: Elemento | undefined = nodo;
  while (contenido) {
    const caja: Elemento = contenido;
    if (caja.tagName === 'table') contenido = hijosDe(caja).find(hijo => GRUPOS.has(hijo.tagName) || hijo.tagName === 'tr');
    else if (GRUPOS.has(caja.tagName)) contenido = hijosDe(caja).find(hijo => hijo.tagName === 'tr');
    else if (caja.tagName === 'tr') contenido = hijosDe(caja).find(hijo => CELDAS.has(hijo.tagName));
    else {
      // Colocar el destino dentro del primer bloque evita crear una línea delante de él.
      const primero = caja.childNodes.find(hijo => arbolHtml.isElementNode(hijo)
        || arbolHtml.isTextNode(hijo) && hijo.value.trim());
      if (!primero || !arbolHtml.isElementNode(primero) || !BLOQUES_DE_CELDA.has(primero.tagName)) return caja;
      contenido = primero;
    }
  }
  return undefined;
}

function hayCajaAnteriorEnTabla(nodo: Elemento): boolean {
  for (let caja = nodo, padre = padreDe(caja); padre; caja = padre, padre = padreDe(caja)) {
    if (!CELDAS.has(caja.tagName) && caja.tagName !== 'tr' && !GRUPOS.has(caja.tagName)) continue;
    const hermanos = hijosDe(padre);
    const anteriores = hermanos.slice(0, hermanos.indexOf(caja));
    if (CELDAS.has(caja.tagName) && anteriores.some(celda => CELDAS.has(celda.tagName))) return true;
    if (caja.tagName === 'tr' && anteriores.some(fila => fila.tagName === 'tr')) return true;
    if (GRUPOS.has(caja.tagName) && anteriores.some(grupo => GRUPOS.has(grupo.tagName) || grupo.tagName === 'tr')) return true;
  }
  return false;
}

function nuevoDestino(id: string, enBloque = false): Elemento {
  return arbolHtml.createElement('marca-cadena', html.NS.HTML, [
    { name: 'id', value: id },
    { name: 'style', value: `display:${enBloque ? 'block' : 'inline'}!important;height:0!important;margin:0!important;`
      + 'padding:0!important;border:0!important;font-size:0!important;line-height:0!important' },
  ]);
}

/** Sigue las asignaciones de las cajas originales a través de los fragmentos de sus tablas. */
export function prepararCadenasDeTablas(anclas: AnclaDeCadena[], tablas: TablaHtml[], elementos: Elemento[]) {
  const originales = new Set(tablas.map(({ indice }) => elementos[indice]));
  const gruposRepetidos = new Set(tablas.flatMap(({ cabecera, pie }) =>
    [cabecera, pie].flatMap(indice => indice === undefined ? [] : [elementos[indice]])));
  const cadenas = new Map<string, CadenaDeTabla>();
  const origenes = new Map<AnclaDeCadena, Elemento>();
  const prefijo = `cadena-tabla-${crypto.randomUUID()}`, marca = 'data-' + prefijo;
  for (const [i, ancla] of anclas.entries()) {
    let tabla: Elemento | undefined;
    let repetible = cajaEstructural(ancla.nodo);
    for (let caja: Elemento | undefined = ancla.nodo; caja; caja = padreDe(caja)) {
      if (originales.has(caja)) tabla = caja;
      if (gruposRepetidos.has(caja)) repetible = true;
    }
    if (!tabla) continue;
    const indice = String(i);
    ancla.nodo.attrs.push({ name: marca, value: indice });
    cadenas.set(indice, { ancla, tabla, repetible });
    origenes.set(ancla, tabla);
  }
  if (!cadenas.size) return;

  return (raiz: Nodo): DestinosDeTabla => {
    const destinos = new Map<Elemento, DestinosDeTabla>();
    const localizados = new Set<CadenaDeTabla>();
    const pendientes = [raiz];
    const primeros = new Map<Elemento, Hijo | undefined>();
    const inicios = new Map<Elemento, string>();
    let secuencia = 0;
    while (pendientes.length) {
      const nodo = pendientes.pop()!;
      if ('childNodes' in nodo) for (let i = nodo.childNodes.length - 1; i >= 0; i--) pendientes.push(nodo.childNodes[i]);
      if (!arbolHtml.isElementNode(nodo)) continue;
      const atributo = nodo.attrs.find(a => a.name === marca);
      if (!atributo) continue;
      nodo.attrs = nodo.attrs.filter(a => a !== atributo);
      const cadena = cadenas.get(atributo.value)!;
      if (!cadena.repetible && localizados.has(cadena)) continue;
      const { ancla, tabla, repetible } = cadena;
      const hayAnterior = hayCajaAnteriorEnTabla(nodo);
      const inicio = cajaEstructural(nodo) && !hayAnterior ? tablaContenedora(nodo) : undefined;
      const destino = repetible ? primerContenidoDeTabla(nodo) : undefined;
      let uri = ancla.uri;
      if (inicio?.parentNode) {
        let marcaInicio = inicios.get(inicio);
        if (!marcaInicio) {
          const id = `${prefijo}-${secuencia++}`;
          arbolHtml.insertBefore(inicio.parentNode, nuevoDestino(id, true), inicio);
          marcaInicio = '#' + id;
          inicios.set(inicio, marcaInicio);
        }
        uri = marcaInicio;
      } else if (destino) {
        const id = `${prefijo}-${secuencia++}`, punto = nuevoDestino(id);
        let enlace: Elemento | undefined;
        for (let caja: Elemento | undefined = destino; caja; caja = padreDe(caja)) {
          if (caja.tagName === 'a') { enlace = caja; break; }
        }
        const exterior = enlace ?? (REEMPLAZADOS.has(destino.tagName) ? destino : undefined);
        if (exterior?.parentNode) arbolHtml.insertBefore(exterior.parentNode, punto, exterior);
        else {
          if (!primeros.has(destino)) primeros.set(destino, destino.childNodes[0]);
          const primero = primeros.get(destino);
          if (primero) arbolHtml.insertBefore(destino, punto, primero);
          else arbolHtml.appendChild(destino, punto);
        }
        uri = '#' + id;
      } else if (localizados.has(cadena)) {
        continue;
      }
      localizados.add(cadena);
      const lista = destinos.get(tabla) ?? [];
      const anteriorEnLinea = hayAnterior || (repetible && ancla.anteriorEnLinea) ? uri : ancla.anteriorEnLinea;
      lista.push({ uri, anteriorEnLinea, final: repetible ? undefined : ancla.final, valores: ancla.valores });
      destinos.set(tabla, lista);
    }
    return anclas.flatMap(ancla => {
      const tabla = origenes.get(ancla);
      if (!tabla) return [ancla];
      const lista = destinos.get(tabla) ?? [];
      destinos.delete(tabla);
      return lista;
    });
  };
}
