import {
  isTokenColon, isTokenDelim, isTokenFunction, isTokenIdent, isTokenOpenSquare, isTokenWhiteSpaceOrComment,
  mutateIdent, tokenize,
} from '@csstools/css-tokenizer';
import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import { parse, type Declaration, type Rule } from 'postcss';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];
type Pistas = Record<string, string | undefined>;

const TAMANOS_FONT = [9, 12 * 8 / 9, 12, 14.4, 18, 24, 36];
const TAMANO_HTML = /^\s*([+-]?)([0-9]+)/;
const DIMENSION_HTML = /^\s*\+?([0-9]+(?:\.[0-9]*)?|\.[0-9]+)(%)?/;
const CELDAS_Y_FILAS = ['td', 'th', 'tr', 'thead', 'tbody', 'tfoot'];
const ALINEABLES = new Set(['div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', ...CELDAS_Y_FILAS]);
const CON_FONDO = new Set(['body', 'table', ...CELDAS_Y_FILAS]);

function colorHtml(valor = ''): string | undefined {
  const color = valor.trim().toLowerCase();
  if (/^#[\da-f]{3,4}$/.test(color)) return color.slice(0, 4);
  if (/^#(?:[\da-f]{6}|[\da-f]{8})$/.test(color)) return color.slice(0, 7);
  if (/^[a-z]+$/.test(color) && !['inherit', 'initial', 'unset', 'revert', 'transparent', 'currentcolor'].includes(color)) return color;
  const rgb = /^rgba?\(\s*([+-]?[\d.]+%?\s*,\s*[+-]?[\d.]+%?\s*,\s*[+-]?[\d.]+%?)(?:\s*,\s*[\d.]+%?)?\s*\)$/.exec(color);
  if (rgb) return `rgb(${rgb[1]})`;
  return undefined;
}

function tamanoFont(valor = ''): string | undefined {
  const coincidencia = TAMANO_HTML.exec(valor);
  if (!coincidencia) return;
  const [, signo, cifras] = coincidencia;
  let numero = Number(cifras);
  if (signo) numero = 3 + (signo === '-' ? -numero : numero);
  return `${TAMANOS_FONT[Math.min(7, Math.max(1, numero)) - 1]}pt`;
}

function puntos(valor?: string): string | undefined {
  const numero = TAMANO_HTML.exec(valor ?? '');
  if (numero && numero[1] !== '-' && Number.isFinite(Number(numero[2]))) return `${Number(numero[2]) * 0.75}pt`;
  return undefined;
}

function medida(valor?: string, omitirCero = false): string | undefined {
  const numero = DIMENSION_HTML.exec(valor ?? '');
  if (!numero) return;
  const cantidad = Number(numero[1]);
  if (Number.isFinite(cantidad) && (!omitirCero || cantidad > 0)) return numero[2] ? `${cantidad}%` : `${cantidad * 0.75}pt`;
  return undefined;
}

function atributo(nodo: Elemento, nombre: string): string | undefined {
  return nodo.attrs.find(a => a.name === nombre)?.value;
}

function alineacionHtml(nodo: Elemento, valor: string): string | undefined {
  const align = valor.trim().toLowerCase();
  if (['left', 'right', 'center', 'justify'].includes(align)) return align;
  if (align === 'middle' && (nodo.tagName === 'div' || CELDAS_Y_FILAS.includes(nodo.tagName))) return 'center';
  if (align === 'absmiddle' && CELDAS_Y_FILAS.includes(nodo.tagName)) return 'center';
  return undefined;
}

function pistasPresentacion(nodo: Elemento): Pistas {
  const attr = (nombre: string) => atributo(nodo, nombre);
  if (nodo.tagName === 'font') {
    const fuente = attr('face')?.trim();
    return { color: colorHtml(attr('color')), 'font-size': tamanoFont(attr('size')),
      'font-family': fuente && '"' + fuente.replace(/["\\\n\r\f]/g, c => `\\${c.charCodeAt(0).toString(16)} `) + '"' };
  }
  if (nodo.tagName === 'body') {
    const horizontal = puntos(attr('marginwidth')) ?? puntos(attr('leftmargin'));
    const vertical = puntos(attr('marginheight')) ?? puntos(attr('topmargin'));
    return { color: colorHtml(attr('text')), 'margin-left': horizontal, 'margin-right': horizontal,
      'margin-top': vertical, 'margin-bottom': vertical };
  }
  if (nodo.tagName === 'table') {
    const borde = attr('border');
    return { width: medida(attr('width'), true), height: medida(attr('height')), 'border-spacing': puntos(attr('cellspacing')),
      'border-color': colorHtml(attr('bordercolor')), 'border-width': puntos(borde),
      'border-style': borde !== undefined && borde !== '0' && !attr('frame') && !attr('rules') ? 'outset' : undefined };
  }
  if (nodo.tagName === 'td' || nodo.tagName === 'th') {
    let relleno: string | undefined, borde: string | undefined;
    for (let padre = nodo.parentNode; padre && arbolHtml.isElementNode(padre); padre = padre.parentNode) {
      if (padre.tagName !== 'table') continue;
      if (borde === undefined) borde = atributo(padre, 'rules') ? '0' : atributo(padre, 'border') ?? '0';
      relleno = puntos(atributo(padre, 'cellpadding'));
      if (relleno !== undefined) break;
    }
    return { width: medida(attr('width'), true), height: medida(attr('height'), true), padding: relleno,
      'border-width': borde !== undefined && borde !== '0' ? '0.75pt' : undefined,
      'border-style': borde !== undefined && borde !== '0' ? 'inset' : undefined };
  }
  return {};
}

function selectorDeElemento(selector: string): boolean {
  const tokens = tokenize({ css: selector }).filter(t => !isTokenWhiteSpaceOrComment(t));
  return !tokens.some((token, i) => {
    if (!isTokenColon(token)) return false;
    const siguiente = tokens[i + 1];
    return isTokenColon(siguiente) || isTokenIdent(siguiente)
      && ['before', 'after', 'first-line', 'first-letter'].includes(siguiente[4].value.toLowerCase());
  });
}

function redirigirSelectores(selector: string, alias: Map<string, string>): string {
  if (!alias.size || !selector.includes('[')) return selector;
  const tokens = tokenize({ css: selector });
  const utiles = tokens.filter(token => !isTokenWhiteSpaceOrComment(token));
  for (const [indice, token] of utiles.entries()) {
    if (!isTokenOpenSquare(token)) continue;
    let comienzo = indice + 1;
    const primero = utiles[comienzo], separador = utiles[comienzo + 1];
    if (isTokenDelim(primero) && primero[4].value === '|') comienzo++;
    else if (isTokenDelim(separador) && separador[4].value === '|' && isTokenIdent(utiles[comienzo + 2])) comienzo += 2;
    const atributo = utiles[comienzo];
    if (!isTokenIdent(atributo)) continue;
    const nombre = alias.get(atributo[4].value.toLowerCase());
    if (nombre) mutateIdent(atributo, nombre);
  }
  return tokens.map(token => token[1]).join('');
}

function redirigirValores(css: string, alias: Map<string, string>): string {
  if (!alias.size || !/\battr\(/i.test(css)) return css;
  const tokens = tokenize({ css });
  const utiles = tokens.filter(token => !isTokenWhiteSpaceOrComment(token));
  for (const [indice, token] of utiles.entries()) {
    if (!isTokenFunction(token) || token[4].value.toLowerCase() !== 'attr') continue;
    const atributo = utiles[indice + 1];
    if (!isTokenIdent(atributo)) continue;
    const nombre = alias.get(atributo[4].value.toLowerCase());
    if (nombre) mutateIdent(atributo, nombre);
  }
  return tokens.map(token => token[1]).join('');
}

function reforzarReglas(css: string, marca: string, propiedades: Set<string>, alias: Map<string, string>): string {
  try {
    const hoja = parse(css);
    if (alias.size) hoja.walkDecls(declaracion => { declaracion.value = redirigirValores(declaracion.value, alias); });
    const reglas: Rule[] = [];
    hoja.walkRules(regla => { reglas.push(regla); });
    for (const regla of reglas) {
      regla.selector = redirigirSelectores(regla.selector, alias);
      if (regla.parent?.type !== 'root') continue;
      const declaraciones = regla.nodes.filter((nodo): nodo is Declaration => {
        if (nodo.type !== 'decl') return false;
        const prop = nodo.prop.toLowerCase();
        return prop === 'all' || propiedades.has(prop) || propiedades.has(prop.split('-')[0]);
      });
      if (!declaraciones.length) continue;
      const selectores = regla.selectors.filter(selectorDeElemento).map(selector => `${selector}[${marca}]`);
      if (selectores.length) regla.cloneAfter({ selector: selectores.join(', '), nodes: declaraciones.map(nodo => nodo.clone()) });
    }
    return hoja.toString();
  } catch { return css; }
}

/** Aplica las pistas HTML que MuPDF omite. Las reglas explícitas conservan su prioridad. */
export function adaptarPresentacionHtml(raiz: Nodo): string | undefined {
  const pendientes = [raiz], hojas: Elemento[] = [], elementos: Elemento[] = [];
  let cabecera: Elemento | undefined;
  const marca = `data-presentacion-${crypto.randomUUID()}`;
  const estilos = new Map<string, number>(), propiedades = new Set<string>();
  const alias = new Map<string, string>();
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if ('childNodes' in nodo) for (const hijo of nodo.childNodes) pendientes.push(hijo);
    if (!arbolHtml.isElementNode(nodo)) continue;
    elementos.push(nodo);
    if (nodo.namespaceURI !== html.NS.HTML) continue;
    if (nodo.tagName === 'head') cabecera = nodo;
    if (nodo.tagName === 'style') hojas.push(nodo);
    const pistas = pistasPresentacion(nodo);
    for (const attr of nodo.attrs) {
      if (attr.name === 'align' && ALINEABLES.has(nodo.tagName)) pistas['text-align'] = alineacionHtml(nodo, attr.value);
      else if (attr.name === 'bgcolor' && CON_FONDO.has(nodo.tagName)) pistas['background-color'] = colorHtml(attr.value);
      else if (nodo.tagName === 'img' && (attr.name === 'width' || attr.name === 'height')) {
        pistas[attr.name] = medida(attr.value);
      }
      else continue;
      // MuPDF aplica atributos nativos por encima del CSS o interpreta sus medidas en puntos.
      // El alias conserva el selector HTML mientras la pista CSS conserva los píxeles.
      const nombre = `${marca}-${attr.name}`;
      alias.set(attr.name, nombre);
      attr.name = nombre;
    }
    let css = '';
    for (const [prop, valor] of Object.entries(pistas)) {
      if (!valor) continue;
      css += `${prop}:${valor};`;
      propiedades.add(prop);
      // También cubre las abreviaturas margin, border y font y sus propiedades individuales.
      propiedades.add(prop.split('-')[0]);
    }
    if (!css) continue;
    const indice = estilos.get(css) ?? estilos.size;
    estilos.set(css, indice);
    nodo.attrs.push({ name: marca, value: String(indice) });
  }
  if (!cabecera || (!estilos.size && !alias.size)) return;
  if (alias.size) {
    // Los selectores pueden referirse al mismo atributo en etiquetas que aún lo aplican de forma nativa.
    for (const nodo of elementos) {
      for (const [original, nombre] of alias) {
        const valor = atributo(nodo, original);
        if (valor !== undefined) nodo.attrs.push({ name: nombre, value: valor });
      }
      const estilo = nodo.attrs.find(attr => attr.name === 'style');
      if (estilo) estilo.value = redirigirValores(estilo.value, alias);
    }
  }
  for (const hoja of hojas) {
    for (const nodo of hoja.childNodes) {
      if (arbolHtml.isTextNode(nodo)) nodo.value = reforzarReglas(nodo.value, marca, propiedades, alias);
    }
  }
  if (!estilos.size) return;
  // Las reglas de autor llevan la misma especificidad adicional y vienen después de las pistas.
  const hoja = arbolHtml.createElement('style', html.NS.HTML, [{ name: marca, value: '' }]);
  const css = [...estilos].map(([regla, indice]) => `[${marca}="${indice}"]{${regla}}`).join('\n');
  arbolHtml.insertText(hoja, css.replace(/<\/style/gi, c => '\\3c ' + c.slice(1)));
  if (cabecera.childNodes.length) arbolHtml.insertBefore(cabecera, hoja, cabecera.childNodes[0]);
  else arbolHtml.appendChild(cabecera, hoja);
  return marca;
}
