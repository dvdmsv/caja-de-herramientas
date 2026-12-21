import { isTokenComma, isTokenIdent, isTokenNumber, isTokenString, type CSSToken } from '@csstools/css-tokenizer';
import { tokensCss } from './html-impresion';

type Sistema = 'cyclic' | 'fixed' | 'symbolic' | 'alphabetic' | 'numeric' | 'additive';
interface EstiloContador {
  sistema: Sistema;
  simbolos?: string[];
  aditivos?: [number, string][];
  inicio?: number;
  rango?: [number, number][];
  relleno?: [number, string];
  negativo?: [string, string];
  alternativa?: string;
}
export type ReglaDeContador = Pick<CSSCounterStyleRule, 'system' | 'symbols' | 'additiveSymbols' | 'range' | 'negative' | 'pad' | 'fallback'>;

const DECIMAL: EstiloContador = { sistema: 'numeric', simbolos: [...'0123456789'] };
const ALFABETO = 'abcdefghijklmnopqrstuvwxyz';
const ROMANOS: [number, string][] = [
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'],
  [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
];
const PREDEFINIDOS = new Map<string, EstiloContador>([
  ['decimal', DECIMAL], ['decimal-leading-zero', { ...DECIMAL, relleno: [2, '0'] }],
  ['lower-alpha', { sistema: 'alphabetic', simbolos: [...ALFABETO] }],
  ['upper-alpha', { sistema: 'alphabetic', simbolos: [...ALFABETO.toUpperCase()] }],
  ['lower-greek', { sistema: 'alphabetic', simbolos: [...'αβγδεζηθικλμνξοπρστυφχψω'] }],
  ['upper-roman', { sistema: 'additive', aditivos: ROMANOS, rango: [[1, 3999]] }],
  ['lower-roman', { sistema: 'additive', aditivos: ROMANOS.map(([peso, texto]) => [peso, texto.toLowerCase()]), rango: [[1, 3999]] }],
  ['disc', { sistema: 'cyclic', simbolos: ['•'] }], ['circle', { sistema: 'cyclic', simbolos: ['◦'] }],
  ['square', { sistema: 'cyclic', simbolos: ['▪'] }], ['disclosure-open', { sistema: 'cyclic', simbolos: ['▾'] }],
  ['disclosure-closed', { sistema: 'cyclic', simbolos: ['▸'] }],
  ['cjk-decimal', { sistema: 'numeric', simbolos: [...'〇一二三四五六七八九'], rango: [[0, Infinity]] }],
]);
PREDEFINIDOS.set('lower-latin', PREDEFINIDOS.get('lower-alpha')!);
PREDEFINIDOS.set('upper-latin', PREDEFINIDOS.get('upper-alpha')!);

for (const [nombre, cero] of Object.entries({
  'arabic-indic': '٠', bengali: '০', cambodian: '០', devanagari: '०', gujarati: '૦', gurmukhi: '੦',
  kannada: '೦', khmer: '០', lao: '໐', malayalam: '൦', mongolian: '᠐', myanmar: '၀', oriya: '୦',
  persian: '۰', tamil: '௦', telugu: '౦', thai: '๐', tibetan: '༠',
})) {
  PREDEFINIDOS.set(nombre, { sistema: 'numeric',
    simbolos: Array.from({ length: 10 }, (_, i) => String.fromCodePoint(cero.codePointAt(0)! + i)) });
}

const SISTEMAS = new Set<string>(['cyclic', 'fixed', 'symbolic', 'alphabetic', 'numeric', 'additive']);
const LONGITUD_MAXIMA = 4096;

function palabras(tokens: CSSToken[]): string[] {
  return tokens.flatMap(token => isTokenString(token) || isTokenIdent(token) ? [token[4].value] : []);
}

function pares<T>(tokens: CSSToken[], leer: (primero: CSSToken, segundo: CSSToken) => T | undefined): T[] {
  const resultados: T[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 3) {
    const par = leer(tokens[i], tokens[i + 1]);
    if (par !== undefined) resultados.push(par);
    if (!isTokenComma(tokens[i + 2])) break;
  }
  return resultados;
}

function limite(token: CSSToken | undefined, infinito: number): number {
  return isTokenNumber(token) ? token[4].value : infinito;
}

function aditivos(tokens: CSSToken[]): [number, string][] {
  return pares(tokens, (primero, segundo) => {
    const peso = isTokenNumber(primero) ? primero : segundo;
    const simbolo = palabras([peso === primero ? segundo : primero])[0];
    return isTokenNumber(peso) && simbolo !== undefined ? [peso[4].value, simbolo] : undefined;
  });
}

function leerReglas(reglas: CSSRuleList, estilos: Map<string, CSSCounterStyleRule>, ventana: Window): void {
  for (const regla of reglas) {
    if (regla.type === CSSRule.COUNTER_STYLE_RULE) {
      const estilo = regla as CSSCounterStyleRule;
      estilos.set(estilo.name, estilo);
    } else if ('cssRules' in regla) {
      if (regla.type === CSSRule.SUPPORTS_RULE && !CSS.supports((regla as CSSSupportsRule).conditionText)) continue;
      if (regla.type === CSSRule.MEDIA_RULE && !ventana.matchMedia((regla as CSSMediaRule).conditionText).matches) continue;
      leerReglas((regla as CSSGroupingRule).cssRules, estilos, ventana);
    }
  }
}

function leerEstilo(regla: ReglaDeContador, base?: EstiloContador): EstiloContador | undefined {
  const [tipo = 'symbolic'] = palabras(tokensCss(regla.system));
  if (!base && !SISTEMAS.has(tipo)) return;
  const estilo: EstiloContador = base ? { ...base } : { sistema: tipo as Sistema };
  if (estilo.sistema === 'fixed' && !base) estilo.inicio = limite(tokensCss(regla.system)[1], 1);
  if (regla.symbols) estilo.simbolos = palabras(tokensCss(regla.symbols));
  if (regla.additiveSymbols) estilo.aditivos = aditivos(tokensCss(regla.additiveSymbols));
  if (regla.range) estilo.rango = pares(tokensCss(regla.range), (a, b) => [limite(a, -Infinity), limite(b, Infinity)]);
  if (regla.negative) {
    const [signo = '-', fin = ''] = palabras(tokensCss(regla.negative));
    estilo.negativo = [signo, fin];
  }
  const cantidad = tokensCss(regla.pad).find(isTokenNumber);
  const caracter = palabras(tokensCss(regla.pad))[0];
  if (cantidad && caracter !== undefined) estilo.relleno = [cantidad[4].value, caracter];
  if (regla.fallback) estilo.alternativa = regla.fallback;
  return estilo;
}

function repetir(texto: string, veces: number): string | undefined {
  if (!texto) return '';
  return texto.length * veces <= LONGITUD_MAXIMA ? texto.repeat(veces) : undefined;
}

function representar(valor: number, estilo: EstiloContador): string | undefined {
  const { sistema, simbolos = [], aditivos } = estilo;
  const longitud = simbolos.length;
  if (estilo.rango?.length && !estilo.rango.some(([desde, hasta]) => valor >= desde && valor <= hasta)) return;
  if (sistema === 'fixed') return simbolos[valor - (estilo.inicio ?? 1)];
  if (sistema === 'cyclic') return simbolos[((valor - 1) % longitud + longitud) % longitud];
  if (sistema === 'symbolic' && valor >= 1 && longitud) {
    return repetir(simbolos[(valor - 1) % longitud], Math.ceil(valor / longitud));
  }
  if (sistema === 'additive' && aditivos && (!estilo.rango?.length ? valor >= 0 : true)) {
    let restante = Math.abs(valor), texto = '';
    if (restante === 0) return aditivos.find(([peso]) => peso === 0)?.[1];
    for (const [peso, simbolo] of aditivos) {
      if (peso <= 0) continue;
      const parte = repetir(simbolo, Math.floor(restante / peso));
      if (parte === undefined || texto.length + parte.length > LONGITUD_MAXIMA) return;
      texto += parte;
      restante %= peso;
    }
    return restante === 0 ? texto : undefined;
  }
  const alfabetico = sistema === 'alphabetic';
  if (longitud < 2 || (alfabetico ? valor < 1 : sistema !== 'numeric')) return;
  let restante = Math.abs(valor), texto = '';
  do {
    if (alfabetico) restante--;
    texto = simbolos[restante % longitud] + texto;
    restante = Math.floor(restante / longitud);
  } while (restante > 0);
  return texto;
}

export function estilosDeContador(doc: Document, ventana: Window): (valor: number, nombre: string) => string {
  const reglas = new Map<string, CSSCounterStyleRule>();
  for (const hoja of doc.styleSheets) leerReglas(hoja.cssRules, reglas, ventana);
  return formatoDeContador(reglas);
}

export function formatoDeContador(reglas: ReadonlyMap<string, ReglaDeContador>): (valor: number, nombre: string) => string {
  const resueltos = new Map<string, EstiloContador>();
  const obtener = (nombre: string, visitados: Set<string>): EstiloContador => {
    const resuelto = resueltos.get(nombre);
    if (resuelto) return resuelto;
    const regla = reglas.get(nombre);
    if (!regla) return PREDEFINIDOS.get(nombre.toLowerCase()) ?? DECIMAL;
    if (visitados.has(nombre)) return DECIMAL;
    visitados.add(nombre);
    const [sistema, base] = palabras(tokensCss(regla.system));
    const estilo = leerEstilo(regla, sistema === 'extends' ? obtener(base || 'decimal', visitados) : undefined) ?? DECIMAL;
    resueltos.set(nombre, estilo);
    return estilo;
  };
  return (valor, nombre) => {
    const visitados = new Set<string>();
    while (!visitados.has(nombre)) {
      if (nombre.toLowerCase() === 'none') return '';
      visitados.add(nombre);
      const estilo = obtener(nombre, new Set());
      const texto = representar(valor, estilo);
      if (texto !== undefined) {
        const [signo, fin] = valor < 0 && ['numeric', 'additive'].includes(estilo.sistema) ? estilo.negativo ?? ['-', ''] : ['', ''];
        const [ancho, caracter] = estilo.relleno ?? [0, ''];
        const prefijo = repetir(caracter, Math.max(0, ancho - [...(signo + texto + fin)].length));
        if (prefijo !== undefined) return signo + prefijo + texto + fin;
      }
      nombre = estilo.alternativa ?? 'decimal';
    }
    return String(valor);
  };
}
