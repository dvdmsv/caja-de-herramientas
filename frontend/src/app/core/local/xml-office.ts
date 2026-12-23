import { strFromU8 } from 'fflate';
import { xml2js, type Element } from 'xml-js';

export const nombre = (e: Element) => e.name?.split(':').at(-1) ?? '';
export const hijos = (e: Element) => e.elements ?? [];
export const textoXml = (e: Element): string => e.type === 'text' ? String(e.text ?? '') : hijos(e).map(textoXml).join('');

export function hijo(e: Element | undefined, etiqueta: string): Element | undefined {
  return e && hijos(e).find(c => nombre(c) === etiqueta);
}

export function todos(e: Element, etiqueta: string): Element[] {
  return hijos(e).flatMap(c => nombre(c) === etiqueta ? [c] : todos(c, etiqueta));
}

/**
 * Quita el DOCTYPE de un estándar, como el que escriben Illustrator e Inkscape.
 * Sin declaraciones propias no aporta nada; con ellas se queda, y se rechaza.
 */
export const sinDoctypeSimple = (xml: string) => xml.replace(/<!DOCTYPE\s[^[\]<>]*>/i, '');

export function leerXml(bytes: Uint8Array): Element {
  const texto = sinDoctypeSimple(strFromU8(bytes));
  if (/<!DOCTYPE|<!ENTITY/i.test(texto)) throw new Error('El documento contiene declaraciones XML no admitidas.');
  return xml2js(texto, { compact: false, ignoreDeclaration: true, ignoreComment: true }) as Element;
}
