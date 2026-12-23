import type * as MuPDF from 'mupdf';
import { isTokenIdent, type CSSToken } from '@csstools/css-tokenizer';
import type { DefaultTreeAdapterMap } from 'parse5';
import { list, parse, type Container, type Declaration } from 'postcss';
import { operacionesDeContador, partesConContadores } from './html-contadores';
import { estilosDeFragmento, type FragmentoMargen } from './html-elementos-margen';
import { formatoDeContador, type ReglaDeContador } from './html-estilos-contador';
import { pixelsCssAPuntos, tokensCss } from './html-impresion';
import { paginaSinContenido, type PaginaNombradaHtml } from './html-paginas';

type Nodo = DefaultTreeAdapterMap['node'];
type Lado = 'left' | 'right';
type Banda = 'top' | 'bottom' | Lado;
type Caja = { nombre: string; contenido: string; estilo: string; vertical?: string; cssFragmento?: string };
type PintarFragmento = (pagina: MuPDF.Page, matriz: MuPDF.Matrix) => void;
type Resolver<T> = (args: CSSToken[]) => T[] | undefined;
type Selector = { nombre?: string; lado?: Lado; primera: boolean; blanca: boolean; nth?: [number, number]; grupo?: string; peso: number };
type Regla = { selectores: Selector[]; caja?: string; declaraciones: Declaration[]; capa: number[] };
type Capa = { orden: number[]; hijas: Map<string, Capa> };
type Contadores = Map<string, number[]>;

const BANDAS: Record<Banda, string[]> = {
  top: ['left', 'center', 'right'], bottom: ['left', 'center', 'right'],
  left: ['top', 'middle', 'bottom'], right: ['top', 'middle', 'bottom'],
};
const ESQUINAS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const CAJAS = new Set([
  ...Object.entries(BANDAS).flatMap(([banda, nombres]) => nombres.map(nombre => `${banda}-${nombre}`)),
  ...ESQUINAS.map(nombre => `${nombre}-corner`),
]);
const ESTILO_TEXTO = /^(?:font(?:-[a-z-]+)?|color|line-height|direction|text-(?:align|decoration(?:-[a-z-]+)?|indent|transform)|(?:word|letter)-spacing|white-space)$/;
const OPERACIONES = ['counter-reset', 'counter-set', 'counter-increment'];
const PESO_NOMBRE = 2 ** 40, PESO_PSEUDO = 2 ** 20;

function hojasDeImpresion(nodo: Nodo): string[] {
  if ('namespaceURI' in nodo && nodo.namespaceURI !== 'http://www.w3.org/1999/xhtml') return [];
  if (!('childNodes' in nodo)) return [];
  if ('tagName' in nodo && nodo.tagName === 'style') {
    return [nodo.childNodes.map(hijo => 'value' in hijo ? hijo.value : '').join('')];
  }
  return nodo.childNodes.flatMap(hojasDeImpresion);
}

function progresion(valor: string): [number, number] | undefined {
  const termino = valor.trim().toLowerCase();
  if (termino === 'odd') return [2, 1];
  if (termino === 'even') return [2, 0];
  if (/^[+-]?\d+$/.test(termino)) return [0, Number(termino)];
  const patron = /^([+-]?\d*)n(?:\s*([+-])\s*(\d+))?$/.exec(termino);
  if (!patron) return;
  const [, paso, signo, resto] = patron;
  return [paso === '-' ? -1 : Number(paso === '+' || !paso ? 1 : paso), Number((signo ?? '') + (resto ?? '0'))];
}

function selectorDePagina(valor: string): Selector | undefined {
  const selector: Selector = { primera: false, blanca: false, peso: 0 };
  let texto = valor.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const [nombrePagina] = tokensCss(texto);
  if (isTokenIdent(nombrePagina)) {
    selector.nombre = nombrePagina[4].value;
    selector.peso = PESO_NOMBRE;
    texto = texto.slice(nombrePagina[3] + 1).trimStart();
  }
  const partes = texto.matchAll(/:(first|blank|left|right|nth\(([^()]*)\))/gi);
  let fin = 0;
  for (const parte of partes) {
    if (parte.index !== fin) return;
    fin += parte[0].length;
    const nombre = parte[1].toLowerCase();
    if (nombre === 'left' || nombre === 'right') {
      if (selector.lado && selector.lado !== nombre) return;
      selector.lado = nombre;
      selector.peso++;
    } else {
      if (nombre === 'first') selector.primera = true;
      else if (nombre === 'blank') selector.blanca = true;
      else {
        const [formula, grupo] = parte[2].trim().split(/\s+of\s+/i);
        selector.nth = progresion(formula);
        if (!selector.nth) return;
        if (grupo !== undefined) {
          const [nombre, resto] = tokensCss(grupo);
          if (!isTokenIdent(nombre) || resto) return;
          selector.grupo = nombre[4].value;
          selector.peso += PESO_NOMBRE;
        }
      }
      selector.peso += PESO_PSEUDO;
    }
  }
  return fin === texto.length ? selector : undefined;
}

function coincide(selector: Selector, numero: number, lado: Lado, blanca: boolean, pagina?: PaginaNombradaHtml): boolean {
  if ((selector.nombre && selector.nombre !== pagina?.nombre) || (selector.grupo && selector.grupo !== pagina?.nombre)) return false;
  if ((selector.lado && lado !== selector.lado) || (selector.primera && numero !== 1) || (selector.blanca && !blanca)) return false;
  if (!selector.nth) return true;
  if (selector.grupo && pagina) numero = pagina.ordinal;
  const [paso, inicio] = selector.nth, indice = (numero - inicio) / paso;
  return paso === 0 ? numero === inicio : indice >= 0 && Number.isInteger(indice);
}

function subcapa(padre: Capa, ruta: string): Capa {
  for (const nombre of ruta.split('.').map(parte => parte.trim())) {
    let capa = padre.hijas.get(nombre);
    if (!nombre || !capa) {
      capa = { orden: [...padre.orden, padre.hijas.size], hijas: new Map() };
      padre.hijas.set(nombre || '\0' + padre.hijas.size, capa);
    }
    padre = capa;
  }
  return padre;
}

function declaraciones(bloque: Container): Declaration[] {
  return (bloque.nodes ?? []).filter((nodo): nodo is Declaration => nodo.type === 'decl');
}

function leerReglas(hoja: Container, reglas: Regla[], formatos: Map<string, ReglaDeContador>, capa: Capa): void {
  for (const nodo of hoja.nodes ?? []) {
    if (nodo.type !== 'atrule') continue;
    const nombre = nodo.name.toLowerCase();
    if (nombre === 'layer') {
      if (nodo.nodes) leerReglas(nodo, reglas, formatos, subcapa(capa, nodo.params));
      else for (const capaNombrada of list.comma(nodo.params)) subcapa(capa, capaNombrada);
    } else if (nombre === 'counter-style') {
      const datos = new Map(declaraciones(nodo).map(d => [d.prop.toLowerCase(), d.value]));
      formatos.set(nodo.params.trim(), {
        system: datos.get('system') ?? '', symbols: datos.get('symbols') ?? '', additiveSymbols: datos.get('additive-symbols') ?? '',
        range: datos.get('range') ?? '', negative: datos.get('negative') ?? '', pad: datos.get('pad') ?? '', fallback: datos.get('fallback') ?? '',
      });
    } else if (nombre === 'page') {
      const selectores = (nodo.params ? list.comma(nodo.params) : ['']).map(selectorDePagina)
        .filter((selector): selector is Selector => selector !== undefined);
      if (!selectores.length) continue;
      reglas.push({ selectores, declaraciones: declaraciones(nodo), capa: capa.orden });
      for (const caja of nodo.nodes ?? []) {
        if (caja.type === 'atrule' && CAJAS.has(caja.name.toLowerCase())) {
          reglas.push({ selectores, caja: caja.name.toLowerCase(), declaraciones: declaraciones(caja), capa: capa.orden });
        }
      }
    }
  }
}

function porCapa(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return b.length - a.length;
}

function cascada(reglas: { regla: Regla; peso: number }[]): Map<string, string> {
  const entradas = reglas.flatMap(({ regla, peso }) =>
    regla.declaraciones.map(d => ({ d, peso, capa: regla.capa })));
  entradas.sort((a, b) => Number(a.d.important === true) - Number(b.d.important === true)
    || porCapa(a.capa, b.capa) * (a.d.important ? -1 : 1) || a.peso - b.peso);
  const propiedades = new Map<string, string>();
  for (const { d } of entradas) {
    const clave = d.prop.toLowerCase();
    // Conservar la posición de la última declaración para que font y sus componentes se ordenen juntos.
    propiedades.delete(clave);
    propiedades.set(clave, d.value);
  }
  return propiedades;
}

function actualizarContadores(cuenta: Contadores, css: Map<string, string>, pagina: boolean): void {
  const operaciones = OPERACIONES.map((propiedad, i) =>
    operacionesDeContador(css.get(propiedad) ?? '', i === 2 ? 1 : 0));
  if (pagina && !operaciones.some(pares => pares.some(([nombre]) => nombre === 'page'))) operaciones[2].push(['page', 1]);
  for (const [i, pares] of operaciones.entries()) {
    for (const [nombre, valor] of pares) {
      if (nombre === 'pages' || !Number.isSafeInteger(valor)) continue;
      cuenta.set(nombre, [i === 2 ? (cuenta.get(nombre)?.[0] ?? 0) + valor : valor]);
    }
  }
}

function estiloTexto(css: Map<string, string>): string {
  return [...css].filter(([propiedad]) => ESTILO_TEXTO.test(propiedad))
    .map(([propiedad, valor]) => `${propiedad}:${pixelsCssAPuntos(valor)};`).join('').replace(/<\/style/gi, c => '\\3c ' + c.slice(1));
}

function cajasParaPagina(reglas: Regla[], numero: number, lado: Lado, blanca: boolean, cuenta: Contadores,
                        formato: ReturnType<typeof formatoDeContador>, cadena?: Resolver<string>,
                        elemento?: Resolver<FragmentoMargen>, nombrada?: PaginaNombradaHtml): Caja[] {
  const coincidentes = new Map<string | undefined, { regla: Regla; peso: number }[]>();
  for (const regla of reglas) {
    let peso = -1;
    for (const selector of regla.selectores) if (coincide(selector, numero, lado, blanca, nombrada)) peso = Math.max(peso, selector.peso);
    if (peso < 0) continue;
    const lista = coincidentes.get(regla.caja) ?? [];
    lista.push({ regla, peso });
    coincidentes.set(regla.caja, lista);
  }
  const pagina = cascada(coincidentes.get(undefined) ?? []);
  actualizarContadores(cuenta, pagina, true);
  const heredado = estiloTexto(pagina), cajas: Caja[] = [];
  for (const [nombre, lista] of coincidentes) {
    if (!nombre) continue;
    const css = cascada(lista), contenido = css.get('content');
    if (!contenido || /^(normal|none)$/i.test(contenido)) continue;
    const estado = new Map(cuenta);
    actualizarContadores(estado, css, false);
    const partes = partesConContadores<FragmentoMargen[]>(contenido, estado, formato, (funcion, argumentos) => {
      if (funcion === 'string') return cadena ? cadena(argumentos)?.join('') : '';
      if (funcion === 'element') return elemento ? elemento(argumentos) : [];
      return undefined;
    });
    const elementos = partes?.flatMap<FragmentoMargen>(parte => typeof parte === 'string' ? [] : parte) ?? [];
    const marcado = partes?.map(parte => typeof parte === 'string'
      ? parte.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      : parte.map(fragmento => fragmento.html).join('')).join('');
    if (marcado) cajas.push({ nombre, contenido: marcado, estilo: heredado + estiloTexto(css), vertical: css.get('vertical-align'),
      cssFragmento: elementos.length ? estilosDeFragmento(elementos, estado, formato) : undefined });
  }
  return cajas;
}

function dibujarCaja(m: typeof MuPDF, destino: MuPDF.Device, caja: Caja, rect: MuPDF.Rect,
                     alineacion: string, vertical: string, pintar: PintarFragmento): void {
  const [x0, y0, x1, y1] = rect;
  const fragmento = caja.cssFragmento !== undefined;
  const fin = fragmento ? `fin-margen-${crypto.randomUUID()}` : '';
  const cuerpo = fragmento
    ? `<div class="margen">${caja.contenido}</div><div id="${fin}" style="height:0;margin:0;padding:0"></div>`
    : `<p class="margen">${caja.contenido}</p>`;
  const html = `<!doctype html><meta charset="utf-8"><style>
    @page{margin:0}html,body{margin:0;padding:0}
    .margen{margin:0;padding:${fragmento ? 0 : 16}pt 0 0;font:12pt serif;text-align:${alineacion};${caja.estilo}}
    ${caja.cssFragmento ?? ''}
    </style>${cuerpo}`;
  const documento = m.Document.openDocument(new TextEncoder().encode(html), 'text/html');
  try {
    documento.style(true, '');
    documento.layout(Math.max(1, x1 - x0), Math.max(128, y1 - y0 + 96), 12);
    const pagina = documento.loadPage(0);
    try {
      let arriba = 0, abajo: number;
      if (fragmento) {
        const limite = documento.resolveLinkDestination('#' + fin);
        abajo = limite.page === 0 ? limite.y : y1 - y0;
      } else {
        arriba = Infinity;
        abajo = -Infinity;
        const estructura = pagina.toStructuredText('');
        try {
          estructura.walk({ beginLine: bbox => { arriba = Math.min(arriba, bbox[1]); abajo = Math.max(abajo, bbox[3]); } });
        } finally { estructura.destroy(); }
      }
      if (!Number.isFinite(arriba)) return;
      const alinear = caja.vertical?.toLowerCase() ?? vertical;
      const holgura = Math.max(0, y1 - y0 - (abajo - arriba));
      const desplazamiento = alinear === 'bottom' ? holgura : alinear === 'middle' ? holgura / 2 : 0;
      const matriz = m.Matrix.translate(x0, y0 - arriba + desplazamiento);
      if (fragmento) pintar(pagina, matriz);
      else pagina.run(destino, matriz);
    } finally { pagina.destroy(); }
  } finally { documento.destroy(); }
}

function dibujarCajas(m: typeof MuPDF, destino: MuPDF.Device, cajas: Caja[], rect: MuPDF.Rect, margen: number,
                      pintar: PintarFragmento): void {
  const [x0, y0, x1, y1] = rect, centroX = x1 - x0 - 2 * margen, centroY = y1 - y0 - 2 * margen;
  for (const [banda, nombres] of Object.entries(BANDAS)) {
    const horizontal = banda === 'top' || banda === 'bottom';
    const lados = nombres.map(nombre => cajas.find(caja => caja.nombre === `${banda}-${nombre}`));
    const total = lados.filter(Boolean).length;
    const espacio = horizontal ? centroX : centroY;
    lados.forEach((caja, i) => {
      if (!caja) return;
      const largo = espacio / (total === 1 ? 1 : lados[1] ? 3 : 2);
      const inicio = (espacio - largo) * i / 2;
      if (horizontal) {
        const y = banda === 'top' ? y0 : y1 - margen;
        dibujarCaja(m, destino, caja, [x0 + margen + inicio, y, x0 + margen + inicio + largo, y + margen], nombres[i], 'middle', pintar);
      } else {
        const x = banda === 'left' ? x0 : x1 - margen, y = y0 + margen + inicio;
        dibujarCaja(m, destino, caja, [x, y, x + margen, y + largo], 'center', i === 1 ? 'middle' : nombres[i], pintar);
      }
    });
  }
  for (const [i, nombre] of ESQUINAS.entries()) {
    const caja = cajas.find(c => c.nombre === `${nombre}-corner`);
    if (!caja) continue;
    const x = i % 2 ? x1 - margen : x0, y = i >= 2 ? y1 - margen : y0;
    dibujarCaja(m, destino, caja, [x, y, x + margen, y + margen], i % 2 ? 'left' : 'right', 'middle', pintar);
  }
}

export function prepararMargenesHtml(raiz: Nodo) {
  const hojas = hojasDeImpresion(raiz);
  if (!hojas.some(hoja => /@page\b/i.test(hoja))) return;
  const reglas: Regla[] = [], formatos = new Map<string, ReglaDeContador>();
  const capa: Capa = { orden: [], hijas: new Map() };
  for (const hoja of hojas) {
    try { leerReglas(parse(hoja), reglas, formatos, capa); }
    catch { /* Una hoja ilegible se omite. */ }
  }
  if (!reglas.some(regla => regla.caja)) return;
  const formato = formatoDeContador(formatos), cuenta: Contadores = new Map();
  const revisarBlancas = reglas.some(r => r.selectores.some(s => s.blanca));
  const html = 'childNodes' in raiz ? raiz.childNodes.find(n => 'tagName' in n && n.tagName === 'html') : undefined;
  const rtl = !!(html && 'attrs' in html && html.attrs.some(attr => attr.name === 'dir' && attr.value.toLowerCase() === 'rtl'));
  return (m: typeof MuPDF, destino: MuPDF.Device, pagina: MuPDF.Page, rect: MuPDF.Rect, margen: number,
          numero: number, total: number, pintar: PintarFragmento, cadena?: Resolver<string>, elemento?: Resolver<FragmentoMargen>,
          nombrada?: PaginaNombradaHtml) => {
    cuenta.set('pages', [total]);
    const lado = (numero % 2 === 1) !== rtl ? 'right' : 'left';
    const cajas = cajasParaPagina(reglas, numero, lado, revisarBlancas && paginaSinContenido(pagina), cuenta, formato, cadena, elemento, nombrada);
    dibujarCajas(m, destino, cajas, rect, margen, pintar);
  };
}
