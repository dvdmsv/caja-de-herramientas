import type { Element } from 'xml-js';
import { escaparMarkdown } from './estructura-pdf';

const partes = (e?: Element) => e?.elements ?? [];
const nombre = (e: Element) => e.name?.split(':').at(-1);
const hijo = (e: Element | undefined, clave: string) => partes(e).find(n => nombre(n) === clave);
const attr = (e: Element | undefined, clave: string) => e?.attributes?.['w:' + clave] ?? e?.attributes?.[clave];
const valor = (e: Element | undefined, clave: string) => attr(hijo(e, clave), 'val');
const entero = (texto: unknown) => /^-?\d+$/.test(String(texto)) && Number.isSafeInteger(Number(texto)) ? Number(texto) : undefined;
const indices = (raiz: Element | undefined, clave: string, id: string) =>
  new Map(partes(raiz).filter(n => nombre(n) === clave).map(n => [String(attr(n, id)), n]));
const ROMANOS = [
  ['', 'M', 'MM', 'MMM'], ['', 'C', 'CC', 'CCC', 'CD', 'D', 'DC', 'DCC', 'DCCC', 'CM'],
  ['', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'], ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'],
];

interface NivelWord { inicio: number; estilo: string; texto: string; reinicio: number; legal: boolean }
export interface MarcaWord {
  instancia: string;
  nivel: number;
  numero: number;
  etiqueta: string;
  delimitador?: string;
}

function numeroWord(numero: number, estilo: string): string {
  if ((estilo === 'upperLetter' || estilo === 'lowerLetter') && numero > 0 && numero <= 32767) {
    const letra = String.fromCharCode((estilo === 'upperLetter' ? 65 : 97) + (numero - 1) % 26);
    return letra.repeat(Math.ceil(numero / 26));
  }
  if ((estilo === 'upperRoman' || estilo === 'lowerRoman') && numero > 0 && numero <= 3999) {
    const texto = String(numero).padStart(4, '0').split('').map((n, i) => ROMANOS[i][Number(n)]).join('');
    return estilo === 'lowerRoman' ? texto.toLowerCase() : texto;
  }
  if (estilo === 'decimalZero' && Math.abs(numero) < 10) return `${numero < 0 ? '-' : ''}0${Math.abs(numero)}`;
  return String(numero);
}

export function configuracionListasWord(raiz: Element | undefined, estilos: ReadonlyMap<string, Element>) {
  const instancias = indices(raiz, 'num', 'numId');
  const abstractos = indices(raiz, 'abstractNum', 'abstractNumId');
  const estados = new Map<string, Map<number, number>>();
  const niveles = new Map<string, NivelWord | undefined>();
  const estiloLista = new Map<string, { instancia: string; nivel: number }>();
  function cadena(id: string): Element[] {
    const resultado: Element[] = [], vistos = new Set<string>();
    while (id && !vistos.has(id)) {
      vistos.add(id);
      const estilo = estilos.get(id);
      if (!estilo) break;
      resultado.push(estilo);
      id = String(valor(estilo, 'basedOn') ?? '');
    }
    return resultado;
  }
  const numeracion = (estilos: Element[], parrafo?: Element) =>
    [parrafo, ...estilos.map(estilo => hijo(estilo, 'pPr'))].map(p => hijo(p, 'numPr'));
  const primero = (fuentes: (Element | undefined)[], propiedad: string) =>
    fuentes.map(fuente => valor(fuente, propiedad)).find(v => v !== undefined);

  function nivelWord(instancia: string, nivel: number, visitadas = new Set<string>()): NivelWord | undefined {
    const clave = `${instancia}:${nivel}`;
    if (niveles.has(clave)) return niveles.get(clave);
    if (visitadas.has(instancia)) return undefined;
    visitadas.add(instancia);
    const num = instancias.get(instancia);
    const abstracto = abstractos.get(String(valor(num, 'abstractNumId')));
    const modificacion = partes(num).find(n => nombre(n) === 'lvlOverride' && entero(attr(n, 'ilvl')) === nivel);
    const original = partes(abstracto).find(n => nombre(n) === 'lvl' && (entero(attr(n, 'ilvl')) ?? 0) === nivel);
    const configuracion = hijo(modificacion, 'lvl');
    const bases = [configuracion, original];
    const vinculo = valor(abstracto, 'numStyleLink');
    const enlace = vinculo ? primero(numeracion(cadena(String(vinculo))), 'numId') : undefined;
    const heredado = !original && enlace ? nivelWord(String(enlace), nivel, visitadas) : undefined;
    if (!original && !configuracion && !heredado) {
      niveles.set(clave, undefined);
      return;
    }
    const legal = bases.map(n => hijo(n, 'isLgl')).find(Boolean);
    const formato = String(primero(bases, 'numFmt') ?? heredado?.estilo ?? 'decimal');
    const resultado = {
      inicio: entero(valor(modificacion, 'startOverride')) ?? entero(primero(bases, 'start')) ?? heredado?.inicio ?? 1,
      estilo: formato,
      texto: String(primero(bases, 'lvlText') ?? heredado?.texto ?? (formato === 'bullet' || formato === 'none' ? '' : `%${nivel + 1}.`)),
      reinicio: entero(primero(bases, 'lvlRestart')) ?? heredado?.reinicio ?? nivel,
      legal: legal ? !['0', 'false', 'off'].includes(String(attr(legal, 'val'))) : heredado?.legal ?? false,
    };
    niveles.set(clave, resultado);
    return resultado;
  }

  for (const [instancia, num] of instancias) {
    const abstracto = abstractos.get(String(valor(num, 'abstractNumId')));
    for (const lvl of partes(abstracto).filter(n => nombre(n) === 'lvl')) {
      const estilo = valor(lvl, 'pStyle');
      if (estilo && !estiloLista.has(String(estilo))) estiloLista.set(String(estilo), { instancia, nivel: entero(attr(lvl, 'ilvl')) ?? 0 });
    }
  }
  const porDefecto = [...estilos.values()].find(e => attr(e, 'type') === 'paragraph' && ['1', 'true', 'on'].includes(String(attr(e, 'default'))));

  return (parrafo: Element): MarcaWord | undefined => {
    const propiedades = hijo(parrafo, 'pPr');
    const estilo = String(valor(propiedades, 'pStyle') ?? attr(porDefecto, 'styleId') ?? '');
    const cadenaEstilos = cadena(estilo);
    const propiedadesLista = numeracion(cadenaEstilos, propiedades);
    const implicita = [estilo, ...cadenaEstilos.map(e => String(attr(e, 'styleId')))]
      .map(e => estiloLista.get(e)).find(Boolean);
    const instancia = String(primero(propiedadesLista, 'numId') ?? implicita?.instancia ?? '');
    if (!instancia || instancia === '0') return;
    const nivel = entero(primero(propiedadesLista, 'ilvl')) ?? (implicita?.instancia === instancia ? implicita.nivel : 0);
    if (nivel < 0 || nivel > 8) return;
    const definicion = nivelWord(instancia, nivel);
    if (!definicion) return;
    const cuentas = estados.get(instancia) ?? new Map<number, number>();
    const numero = (cuentas.get(nivel) ?? definicion.inicio - 1) + 1;
    cuentas.set(nivel, numero);
    estados.set(instancia, cuentas);
    for (const posterior of cuentas.keys()) {
      if (posterior <= nivel) continue;
      const reinicio = nivelWord(instancia, posterior)?.reinicio ?? posterior;
      if (reinicio > 0 && nivel < reinicio) cuentas.delete(posterior);
    }
    if (definicion.estilo === 'none') return;
    const etiqueta = definicion.estilo === 'bullet' ? '' : definicion.texto.replace(/%([1-9])/g, (original, indice: string) => {
      const superior = Number(indice) - 1;
      if (superior > nivel) return '';
      const otroNivel = nivelWord(instancia, superior);
      return otroNivel ? numeroWord(cuentas.get(superior) ?? otroNivel.inicio, definicion.legal ? 'decimal' : otroNivel.estilo) : original;
    });
    const delimitador = numero >= 0 && numero <= 999999999 && (etiqueta === `${numero}.` || etiqueta === `${numero})`)
      ? etiqueta.at(-1) : undefined;
    return { instancia, nivel, numero, etiqueta, delimitador };
  };
}

export function prefijoVisibleWord(marca: MarcaWord): string {
  return marca.etiqueta ? escaparMarkdown(marca.etiqueta).replace(/[.!#()+-]/g, '\\$&') + ' ' : '';
}

/** Ajusta cada sublista al ancho de su marcador padre y separa los reinicios. */
export function renderizarListaWord(items: { marca: MarcaWord; texto: string }[]): string {
  const niveles: { anterior: MarcaWord; sangria: number; ancho: number }[] = [];
  return items.map(({ marca, texto }) => {
    while (niveles.length && niveles.at(-1)!.anterior.nivel > marca.nivel) niveles.pop();
    const previo = niveles.at(-1);
    const mismoNivel = previo?.anterior.nivel === marca.nivel;
    const sangria = previo ? previo.sangria + (mismoNivel ? 0 : previo.ancho) : 0;
    const marcador = marca.delimitador ? `${marca.numero}${marca.delimitador}` : '-';
    const ancho = marcador.length + 1;
    const anterior = previo?.anterior;
    const mismaMarca = marca.delimitador === anterior?.delimitador;
    const reinicio = mismoNivel && mismaMarca && anterior !== undefined && (marca.instancia !== anterior.instancia ||
      Boolean(marca.delimitador && marca.numero !== anterior.numero + 1));
    if (mismoNivel) niveles.pop();
    niveles.push({ anterior: marca, sangria, ancho });
    const [primera, ...resto] = ((marca.delimitador ? '' : prefijoVisibleWord(marca)) + texto.trim()).split('\n');
    const prefijo = ' '.repeat(sangria);
    return [...(reinicio ? [prefijo + '<!-- -->', ''] : []), `${prefijo}${marcador} ${primera}`,
      ...resto.map(linea => linea ? ' '.repeat(sangria + ancho) + linea : '')].join('\n');
  }).join('\n\n');
}
