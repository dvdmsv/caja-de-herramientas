import { isTokenCloseParen, isTokenComma, isTokenDelim, isTokenFunction, isTokenIdent, isTokenNumber,
  isTokenString, type CSSToken } from '@csstools/css-tokenizer';
import { estilosDeContador } from './html-estilos-contador';
import { tokensCss } from './html-impresion';
import type { ContenidoGeneradoHtml } from './tipos';

type Valores = Map<string, number[]>;
type Formato = ReturnType<typeof estilosDeContador>;
type FuncionTexto<T> = (nombre: string, argumentos: CSSToken[]) => string | T | undefined;
type Operacion = [nombre: string, valor: number];

export function contenidoVisible(estilo: CSSStyleDeclaration): string | undefined {
  const texto = estilo.content;
  return estilo.display === 'none' || ['none', 'normal', ''].includes(texto) ? undefined : texto;
}

export function operacionesDeContador(css: string, valorOmitido: number): Operacion[] {
  if (css === 'none') return [];
  const tokens = tokensCss(css), salida: Operacion[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const nombre = tokens[i], numero = tokens[i + 1];
    if (!isTokenIdent(nombre)) return [];
    salida.push([nombre[4].value, isTokenNumber(numero) ? numero[4].value : valorOmitido]);
    if (isTokenNumber(numero)) i++;
  }
  return salida;
}

function enteroHtml(elemento: Element | undefined, atributo: string): number | undefined {
  const coincidencia = /^[\t\n\f\r ]*([+-]?\d+)/.exec(elemento?.getAttribute(atributo) ?? '');
  const numero = Number(coincidencia?.[1]);
  return Number.isSafeInteger(numero) ? numero : undefined;
}

function aplicarContadores(estilo: CSSStyleDeclaration, marca: string, valores: Valores, ambito: Set<string>, elemento?: Element): void {
  const esLista = elemento?.tagName === 'OL' || elemento?.tagName === 'UL';
  const inicio = elemento?.tagName === 'OL' ? enteroHtml(elemento, 'start') : undefined;
  const valorExplicito = elemento?.tagName === 'LI' ? enteroHtml(elemento, 'value') : undefined;
  const defecto = inicio ?? valorExplicito ?? (esLista ? 0 : undefined);
  const paso = inicio !== undefined ? -1 : valorExplicito === undefined && estilo.display.split(' ').includes('list-item') ? 1 : 0;
  const reinicios: Operacion[] = estilo.counterReset === `${marca} 0`
    ? defecto === undefined ? [] : [['list-item', defecto]] : operacionesDeContador(estilo.counterReset, 0);
  const incrementos: Operacion[] = estilo.counterIncrement === `${marca} 1`
    ? paso ? [['list-item', paso]] : [] : operacionesDeContador(estilo.counterIncrement, 1);
  const pila = (nombre: string): number[] => {
    const actual = valores.get(nombre);
    if (actual) return actual;
    const nueva: number[] = [];
    valores.set(nombre, nueva);
    return nueva;
  };
  for (const [nombre, numero] of reinicios) {
    const actual = pila(nombre);
    if (ambito.has(nombre)) actual.pop();
    ambito.add(nombre);
    actual.push(numero);
  }
  const modificar = (cambios: Operacion[], incrementar: boolean) => {
    for (const [nombre, numero] of cambios) {
      const actual = pila(nombre);
      if (!actual.length) {
        ambito.add(nombre);
        actual.push(0);
      }
      const ultimo = actual.length - 1;
      actual[ultimo] = (incrementar ? actual[ultimo] : 0) + numero;
    }
  };
  // El motor Web y Windows aplica el valor explícito antes del incremento del mismo nodo.
  modificar(operacionesDeContador(estilo.counterSet, 0), false);
  modificar(incrementos, true);
}

export function partesConContadores<T>(contenido: string, valores: ReadonlyMap<string, readonly number[]>,
                                      formato: Formato, otraFuncion?: FuncionTexto<T>): (string | T)[] | undefined {
  const tokens = tokensCss(contenido);
  const partes: (string | T)[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (isTokenString(token)) {
      partes.push(token[4].value);
      continue;
    }
    // Lo que sigue a la barra describe el contenido alternativo, no el texto impreso.
    if (isTokenDelim(token) && token[4].value === '/') break;
    if (isTokenIdent(token) && token[4].value.toLowerCase() === 'contents' && otraFuncion) {
      const resultado = otraFuncion('content', []);
      if (resultado === undefined) return;
      partes.push(resultado);
      continue;
    }
    if (!isTokenFunction(token)) return;
    const nombreFuncion = token[4].value.toLowerCase(), plural = nombreFuncion === 'counters';
    if (!plural && nombreFuncion !== 'counter') {
      if (!otraFuncion) return;
      const fin = tokens.findIndex((siguiente, j) => j > i && isTokenCloseParen(siguiente));
      if (fin < 0) return;
      const resultado = otraFuncion(nombreFuncion, tokens.slice(i + 1, fin));
      if (resultado === undefined) return;
      partes.push(resultado);
      i = fin;
      continue;
    }
    const nombre = tokens[++i];
    if (!isTokenIdent(nombre)) return;
    let separador = '', estilo = 'decimal';
    if (plural) {
      const coma = tokens[++i], cadena = tokens[++i];
      if (!isTokenComma(coma) || !isTokenString(cadena)) return;
      separador = cadena[4].value;
    }
    if (isTokenComma(tokens[i + 1])) {
      i += 2;
      const tipo = tokens[i];
      if (!isTokenIdent(tipo)) return;
      estilo = tipo[4].value;
    }
    if (!isTokenCloseParen(tokens[++i])) return;
    const pila = valores.get(nombre[4].value);
    const numeros = plural ? pila ?? [0] : [pila?.at(-1) ?? 0];
    if (estilo.toLowerCase() !== 'none') partes.push(numeros.map(numero => formato(numero, estilo)).join(separador));
  }
  return partes;
}

export function textoConContadores(contenido: string, valores: ReadonlyMap<string, readonly number[]>,
                                    formato: Formato, otraFuncion?: FuncionTexto<never>): string | undefined {
  return partesConContadores(contenido, valores, formato, otraFuncion)?.join('');
}

function insertarValores(contenido: string, valores: Valores, formato: ReturnType<typeof estilosDeContador>): string {
  const texto = textoConContadores(contenido, valores, formato);
  if (texto === undefined) return contenido;
  return '"' + texto.replace(/["\\\u0000-\u001f\u007f]/g, c => `\\${c.charCodeAt(0).toString(16)} `) + '"';
}

export function contenidoConContadores(doc: Document, ventana: Window, marca: string,
                                       capturar?: (elemento: Element, valores: Valores, formato: Formato) => void,
                                       fueraDelFlujo?: ReadonlySet<Element>): ContenidoGeneradoHtml[] {
  const estiloBase = doc.createElement('style');
  const marcaContador = `contador-${crypto.randomUUID()}`;
  // El valor calculado «none» distingue una regla explícita del incremento implícito de las listas.
  estiloBase.textContent = `@layer ${marcaContador} {
    :where(*), :where(*)::before, :where(*)::after {
      counter-reset: ${marcaContador} 0;
      counter-increment: ${marcaContador} 1;
    }
  }`;
  doc.head.prepend(estiloBase);
  try {
    type Salida = { elemento: Element; antes?: string };
    const pendientes: (Element | Salida)[] = [doc.documentElement];
    const ambitos = [new Set<string>()], valores: Valores = new Map(), resultado: ContenidoGeneradoHtml[] = [];
    const formato = estilosDeContador(doc, ventana);
    const pseudo = (elemento: Element, lado: '::before' | '::after') => {
      const estilo = ventana.getComputedStyle(elemento, lado);
      const contenido = contenidoVisible(estilo);
      if (contenido === undefined) return;
      aplicarContadores(estilo, marcaContador, valores, ambitos.at(-1)!);
      return insertarValores(contenido, valores, formato);
    };
    while (pendientes.length) {
      const visita = pendientes.pop()!;
      if ('elemento' in visita) {
        const { elemento, antes } = visita, despues = pseudo(elemento, '::after'), indice = elemento.getAttribute(marca);
        if (indice !== null && (antes !== undefined || despues !== undefined)) resultado.push({ indice: Number(indice), antes, despues });
        for (const nombre of ambitos.pop()!) {
          const pila = valores.get(nombre)!;
          pila.pop();
          if (!pila.length) valores.delete(nombre);
        }
        continue;
      }
      if (fueraDelFlujo?.has(visita)) continue;
      const estilo = ventana.getComputedStyle(visita);
      if (estilo.display === 'none') continue;
      aplicarContadores(estilo, marcaContador, valores, ambitos.at(-1)!, visita);
      capturar?.(visita, valores, formato);
      ambitos.push(new Set());
      pendientes.push({ elemento: visita, antes: pseudo(visita, '::before') });
      for (let i = visita.children.length - 1; i >= 0; i--) pendientes.push(visita.children[i]);
    }
    return resultado;
  } finally { estiloBase.remove(); }
}
