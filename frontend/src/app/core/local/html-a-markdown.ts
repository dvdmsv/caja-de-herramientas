import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { Element } from 'xml-js';
import { bloqueCodigoMarkdown, enlaceMarkdown, escaparMarkdown } from './estructura-pdf';
import { tipoEnLinea, type TipoLista } from './estilos-listas';
import { NS_SVG, NS_XLINK, serializarSvgEpub } from './svg-epub';

type Nodo = DefaultTreeAdapterTypes.Node;
type Elemento = DefaultTreeAdapterTypes.Element;
const OMITIDAS = ['script', 'style', 'iframe', 'object', 'embed'];

export const documentoEpub = (html: string): Nodo => parse(html);

export function cuerpoEpub(documento: Nodo): Nodo {
  if (!('childNodes' in documento)) return documento;
  const raiz = documento.childNodes.find((n): n is Elemento => 'tagName' in n && n.tagName === 'html');
  return raiz?.childNodes.find(n => 'tagName' in n && n.tagName === 'body') ?? documento;
}

export function recorrerEpub(nodo: Nodo, visitar: (elemento: Elemento) => void): void {
  if ('tagName' in nodo) {
    if (OMITIDAS.includes(nodo.tagName)) return;
    visitar(nodo);
  }
  if ('childNodes' in nodo) for (const hijo of nodo.childNodes) recorrerEpub(hijo, visitar);
}

export const atributoHtml = (elemento: Elemento, nombre: string) => elemento.attrs.find(a => a.name === nombre)?.value;
export const anclasEpub = (elemento: Elemento) => [atributoHtml(elemento, 'id'),
  elemento.tagName === 'a' ? atributoHtml(elemento, 'name') : undefined].filter((clave): clave is string => !!clave);
export function fuenteImagenEpub(elemento: Elemento): string | undefined {
  if (elemento.tagName === 'img') return atributoHtml(elemento, 'src');
  if (elemento.tagName === 'image' && elemento.namespaceURI === NS_SVG) {
    return atributoHtml(elemento, 'href');
  }
  return undefined;
}

export function fuenteSvgEpub(elemento: Elemento): string {
  function nodoXml(nodo: Nodo): Element[] {
    if ('value' in nodo) return [{ type: 'text', text: nodo.value }];
    if (!('tagName' in nodo) || nodo.namespaceURI !== NS_SVG) return [];
    const attributes = Object.fromEntries(nodo.attrs.map(a => [a.prefix ? `${a.prefix}:${a.name}` : a.name, a.value]));
    return [{ type: 'element', name: nodo.tagName, attributes, elements: nodo.childNodes.flatMap(nodoXml) }];
  }
  const [svg] = nodoXml(elemento);
  if (!svg) return '';
  svg.attributes = { ...svg.attributes, xmlns: NS_SVG, 'xmlns:xlink': NS_XLINK };
  return serializarSvgEpub(svg);
}

export function esSvgEnLinea(elemento: Elemento): boolean {
  if (elemento.tagName !== 'svg' || elemento.namespaceURI !== NS_SVG) return false;
  for (let padre = elemento.parentNode; padre && 'tagName' in padre; padre = padre.parentNode) {
    if (padre.tagName === 'svg') return false;
    if (['pre', 'code', 'kbd', 'samp'].includes(padre.tagName)) return false;
  }
  return true;
}

interface ContextoEpub {
  destino: (href: string) => string | undefined;
  ancla: (elemento: Elemento) => string;
  imagen: (src: string) => string | undefined;
  svg: (elemento: Elemento) => string | undefined;
  cuerpo: Nodo;
  tiposDeLista: ReadonlyMap<Elemento, TipoLista>;
}

function enteroHtml(valor: string | undefined): number | undefined {
  const numero = Number(valor);
  return /^\s*[+-]?\d+\s*$/.test(valor ?? '') && Number.isSafeInteger(numero) ? numero : undefined;
}

const TIPOS_HTML = new Map([['1', 'decimal'], ['a', 'lower-alpha'], ['A', 'upper-alpha'], ['i', 'lower-roman'], ['I', 'upper-roman']]);
const ROMANOS = [
  ['', 'M', 'MM', 'MMM'],
  ['', 'C', 'CC', 'CCC', 'CD', 'D', 'DC', 'DCC', 'DCCC', 'CM'],
  ['', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'],
  ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'],
];

function tipoOrdinal(elemento: Elemento, heredado: string | undefined, ordenada: boolean, deHoja?: TipoLista): string | undefined {
  const enLinea = tipoEnLinea(elemento);
  const declarado = deHoja?.importante && !enLinea?.importante ? deHoja : enLinea ?? deHoja;
  return declarado?.tipo ?? (ordenada ? TIPOS_HTML.get(atributoHtml(elemento, 'type') ?? '') : undefined) ?? heredado;
}

function ordinalEpub(numero: number, tipo: string): string {
  if (tipo.endsWith('-alpha') && numero > 0) {
    let letras = '';
    for (let n = numero; n > 0; n = Math.floor((n - 1) / 26)) {
      letras = String.fromCharCode(65 + (n - 1) % 26) + letras;
    }
    return tipo === 'lower-alpha' ? letras.toLowerCase() : letras;
  }
  if (tipo.endsWith('-roman') && numero > 0 && numero <= 3999) {
    const letras = String(numero).padStart(4, '0').split('').map((digito, i) => ROMANOS[i][Number(digito)]).join('');
    return tipo === 'lower-roman' ? letras.toLowerCase() : letras;
  }
  if (tipo === 'decimal-leading-zero' && Math.abs(numero) < 10) return `${numero < 0 ? '-' : ''}0${Math.abs(numero)}`;
  return String(numero);
}

function listaPrevia(lista: Elemento): boolean {
  const hermanos = lista.parentNode?.childNodes ?? [];
  for (let i = hermanos.indexOf(lista) - 1; i >= 0; i--) {
    const nodo = hermanos[i];
    if (nodo.nodeName === '#comment' || ('value' in nodo && !nodo.value.trim())) continue;
    return 'tagName' in nodo && (nodo.tagName === 'ol' || nodo.tagName === 'ul');
  }
  return false;
}

function listaEpub(lista: Elemento, render: (nodo: Nodo) => string, tipos: ContextoEpub['tiposDeLista']): string {
  const items = lista.childNodes.filter((n): n is Elemento => 'tagName' in n && n.tagName === 'li');
  const ordenada = lista.tagName === 'ol';
  const estilo = tipoOrdinal(lista, ordenada ? 'decimal' : undefined, ordenada, tipos.get(lista));
  const paso = atributoHtml(lista, 'reversed') === undefined ? 1 : -1;
  let numero = enteroHtml(atributoHtml(lista, 'start')) ?? (paso < 0 ? items.length : 1);
  let anterior: number | undefined;
  let delimitador = '.';
  const lineas = items.map((item, i) => {
    numero = enteroHtml(atributoHtml(item, 'value')) ?? numero;
    const tipo = tipoOrdinal(item, estilo, ordenada, tipos.get(item));
    const ordinal = tipo === undefined ? undefined : ordinalEpub(numero, tipo);
    const nativo = ordinal === String(numero) && numero >= 0 && numero <= 999999999;
    const reinicio = anterior !== undefined && nativo && numero !== anterior + 1;
    const cambiaLista = i > 0 && nativo !== (anterior !== undefined);
    if (reinicio) delimitador = delimitador === '.' ? ')' : '.';
    const marca = nativo ? `${numero}${delimitador}` : '-';
    const etiqueta = !nativo && ordinal !== undefined ? `${ordinal}\\. ` : '';
    anterior = nativo ? numero : undefined;
    numero += paso;
    const [primera, ...continuacion] = (etiqueta + render(item).trim()).split('\n');
    const sangria = ' '.repeat(marca.length + 1);
    return (reinicio || cambiaLista ? '\n' : '') + [`${marca} ${primera}`, ...continuacion.map(l => l ? sangria + l : '')].join('\n');
  }).join('\n');
  return lineas && listaPrevia(lista) ? `<!-- -->\n\n${lineas}` : lineas;
}

function textoLiteral(nodo: Nodo): string {
  if ('value' in nodo) return nodo.value;
  if ('tagName' in nodo && nodo.tagName === 'br') return '\n';
  if ('tagName' in nodo && OMITIDAS.includes(nodo.tagName)) return '';
  return 'childNodes' in nodo ? nodo.childNodes.map(textoLiteral).join('') : '';
}

/** Que un párrafo que empieza como «1. » o «# » no se lea como lista o título. */
export const protegerInicio = (texto: string) => texto.replace(/^(\d{1,3})([.)])(?=\s)/, '$1\\$2').replace(/^([#>+-])(?=\s)/, '\\$1');

const BLOQUES = new Set(['div', 'section', 'article', 'figcaption', 'address', 'aside', 'center', 'details', 'dialog', 'fieldset',
  'figure', 'footer', 'form', 'header', 'hgroup', 'legend', 'main', 'nav', 'summary']);

/** Con los espacios fuera: «**negrita **» no es negrita en Markdown. */
const enfatizar = (marca: string, texto: string) => texto.trim()
  ? texto.replace(/^(\s*)([^]*?)(\s*)$/, (_todo, antes, dentro, despues) => antes + marca + dentro + marca + despues) : texto;

function celdasPropias(tabla: Elemento): Elemento[] {
  const celdas: Elemento[] = [];
  const visitar = (nodo: Nodo): void => {
    if (!('tagName' in nodo) || nodo.tagName === 'table') return;
    if (['td', 'th', 'caption'].includes(nodo.tagName)) celdas.push(nodo);
    else nodo.childNodes.forEach(visitar);
  };
  tabla.childNodes.forEach(visitar);
  return celdas;
}

/** Las tablas con que se componen los correos: sus celdas son bloques, no datos. */
function esMaqueta(tabla: Elemento): boolean {
  if (['presentation', 'none'].includes((atributoHtml(tabla, 'role') ?? '').trim().toLowerCase())) return true;
  const celdas = celdasPropias(tabla).filter(celda => celda.tagName !== 'caption');
  const anidada = (nodo: Nodo): boolean => 'childNodes' in nodo && nodo.childNodes.some(hijo =>
    ('tagName' in hijo && hijo.tagName === 'table') || anidada(hijo));
  return anidada(tabla) || new Set(celdas.map(celda => celda.parentNode)).size === celdas.length;
}

/** Markdown de un capítulo o de una página, ya analizados. */
export function htmlMarkdown(epub: ContextoEpub): string {
  const bloque = (contenido: string) => contenido ? `\n\n${contenido}\n\n` : '';
  /** Une los hijos sin los espacios del código fuente que quedan sueltos entre bloques. */
  const contenidoDe = (n: any): string => {
    const partes: string[] = (n.childNodes ?? []).map(render).filter(Boolean);
    const visibles = partes.filter((parte, i) => parte.trim() || parte.includes('\n')
      || !(partes[i - 1]?.endsWith('\n') || partes[i + 1]?.startsWith('\n')));
    return visibles.map((parte, i) => {
      const anteriores = /\n*$/.exec(visibles[i - 1] ?? '')![0].length;
      if (!anteriores) return parte;
      const propios = /^\n*/.exec(parte)![0].length;
      // Entre dos bloques basta una línea en blanco.
      return propios ? '\n'.repeat(Math.max(0, Math.min(2, Math.max(anteriores, propios)) - anteriores)) + parte.slice(propios)
        : parte.replace(/^ +(?=[^ \n])/, '');
    }).join('');
  };
  function render(n:any):string {
    if(n.nodeName==='#text')return escaparMarkdown(n.value.replace(/[ \t\r\n\f]+/g, ' '));
    const tag=n.tagName??'';
    if(OMITIDAS.includes(tag))return '';
    const ancla = tag ? epub.ancla(n) : '';
    if (tag === 'svg' && esSvgEnLinea(n)) {
      const referencia = epub.svg(n);
      if (referencia) {
        let marcas = ancla;
        for (const hijo of n.childNodes as Nodo[]) recorrerEpub(hijo, elemento => { marcas += epub.ancla(elemento); });
        const titulo = (n.childNodes as Nodo[]).find(hijo => 'tagName' in hijo && hijo.tagName === 'title');
        const alt = atributoHtml(n, 'aria-label') ?? (titulo ? textoLiteral(titulo) : 'Imagen');
        return marcas + `![${escaparMarkdown(alt.replace(/\s+/gu, ' ').trim())}][${referencia}]`;
      }
    }
    if ((tag === 'ol' || tag === 'ul')) return bloque([ancla, listaEpub(n, render, epub.tiposDeLista)].filter(Boolean).join('\n\n'));
    if (['pre', 'code', 'kbd', 'samp'].includes(tag)) {
      let marcas = ancla;
      for (const hijo of n.childNodes as Nodo[]) recorrerEpub(hijo, elemento => { marcas += epub.ancla(elemento); });
      const literal = textoLiteral(n);
      if (tag === 'pre') {
        const code = (n.childNodes as Nodo[]).find((hijo): hijo is Elemento => 'tagName' in hijo && hijo.tagName === 'code');
        const clases = (code && atributoHtml(code, 'class') || atributoHtml(n, 'class') || '').split(/\s+/);
        const lenguaje = clases.find(c => /^language-[a-zA-Z0-9_+#.-]+$/.test(c))?.slice(9);
        return bloque([marcas, bloqueCodigoMarkdown(literal, lenguaje)].filter(Boolean).join('\n\n'));
      }
      const texto = literal.replace(/\n/g, ' ');
      if (!texto.trim()) return marcas + texto;
      const longitud = (texto.match(/`+/g) ?? []).reduce((maximo, grupo) => Math.max(maximo, grupo.length + 1), 1);
      const valla = '`'.repeat(longitud);
      const espacio = /^[` ]|[` ]$/.test(texto) ? ' ' : '';
      return marcas + valla + espacio + texto + espacio + valla;
    }
    if (tag === 'table' && esMaqueta(n)) {
      return bloque(celdasPropias(n).map(celda => (epub.ancla(celda) + contenidoDe(celda)).trim()).filter(Boolean).join('\n\n'));
    }
    if(tag==='table') {
      const filas:string[][]=[];
      let pendientes = '', titulo = '';
      const visitar = (el: Nodo) => {
        if (!('tagName' in el)) return;
        if (el !== n) pendientes += epub.ancla(el);
        if (el.tagName === 'tr') {
          const celdas = el.childNodes.filter(c => 'tagName' in c && ['td', 'th'].includes(c.tagName));
          const fila = celdas.flatMap(c => {
            const ancho = /^[1-9]\d*$/.test(atributoHtml(c as Elemento, 'colspan') ?? '') ? Number(atributoHtml(c as Elemento, 'colspan')) : 1;
            return [render(c).trim(), ...Array<string>(Math.min(ancho, 1000) - 1).fill('')];
          });
          if (!fila.length) return;
          fila[0] = pendientes + fila[0];
          pendientes = '';
          filas.push(fila);
        } else if (el.tagName === 'caption') {
          titulo = contenidoDe(el).trim();
        } else {
          for (const hijo of el.childNodes) visitar(hijo);
        }
      };
      visitar(n);
      if (filas.length || titulo) {
        const ancho = filas.reduce((maximo, fila) => Math.max(maximo, fila.length), 0);
        for (const fila of filas) fila.push(...Array<string>(ancho - fila.length).fill(''));
        const fila = (celdas: string[]) => '| ' + celdas.map(celda => celda.replace(/\s*\n\s*/g, ' ').replace(/(?<!\\)\|/g, '\\|')).join(' | ') + ' |';
        const tabla = filas.length ? [filas[0], filas[0].map(() => '---'), ...filas.slice(1)].map(fila).join('\n') : '';
        return bloque([ancla, titulo, tabla].filter(Boolean).join('\n\n'));
      }
      return '';
    }
    const text = contenidoDe(n);
    if (/^h[1-6]$/.test(tag)) {
      const titulo = text.replace(/\s*\n\s*/g, ' ').trim();
      return bloque([ancla, titulo && '#'.repeat(Number(tag[1])) + ' ' + titulo].filter(Boolean).join('\n\n'));
    }
    if (tag === 'hr') return bloque([ancla, '---'].filter(Boolean).join('\n\n'));
    if (tag === 'dt') return `\n\n${ancla}${text.replace(/\s+/g, ' ').trim()}\n`;
    if (tag === 'dd') return text.trim() ? ':   ' + (ancla + text.trim()).split('\n').map((l, i) => i && l ? '    ' + l : l).join('\n') + '\n' : '\n';
    if (tag === 'q') return ancla + '"' + text + '"';
    if (tag === 'p') return bloque(ancla + protegerInicio(text.trim()));
    if (tag === 'li') return ancla + text.trim();
    if (tag === 'blockquote') {
      const cita = text.trim().split('\n').map(l => l.trim() ? '> ' + l : '>').join('\n');
      return bloque([ancla, cita].filter(Boolean).join('\n\n'));
    }
    if (['s', 'del', 'strike'].includes(tag)) return ancla + enfatizar('~~', text);
    if (BLOQUES.has(tag)) return bloque(ancla + text.trim());
    if (tag === 'br') return ancla + '  \n';
    if (['strong', 'b'].includes(tag)) return ancla + enfatizar('**', text);
    if (['em', 'i'].includes(tag)) return ancla + enfatizar('*', text);
    if(tag==='a') {
      const href=n.attrs?.find((a:any)=>a.name==='href')?.value??'';
      const destino = epub.destino(href);
      return ancla + (destino ? enlaceMarkdown(text, destino) : text);
    }
    if (tag === 'img' || tag === 'image') {
      const etiqueta = atributoHtml(n, 'alt') ?? atributoHtml(n, 'aria-label');
      const alt = escaparMarkdown(etiqueta?.replace(/\s+/gu, ' ').trim() ?? '');
      const src = fuenteImagenEpub(n)?.trim() ?? '';
      const referencia = epub.imagen(src);
      if (referencia) return ancla + `![${etiqueta === undefined ? 'Imagen' : alt}][${referencia}]`;
      const remoto = /^https?:\/\//i.test(src) && !/[\x00-\x1f\x7f\\]/.test(src);
      return ancla + (remoto ? '!' + enlaceMarkdown(alt || 'Imagen', src) : alt);
    }
    return ancla+text;
  }
  return render(epub.cuerpo).trim();
}
