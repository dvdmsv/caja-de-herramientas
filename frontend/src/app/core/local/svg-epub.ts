import { xml2js, type Element } from 'xml-js';
import { sinDoctypeSimple } from './xml-office';

export const NS_SVG = 'http://www.w3.org/2000/svg';
export const NS_XLINK = 'http://www.w3.org/1999/xlink';

export interface ImagenSvg {
  origen: string;
  sustituir: (carga: string) => void;
}

export function serializarSvgEpub(nodo: Element): string {
  const escapar = (valor: string) => valor.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  if (nodo.type === 'text' || nodo.type === 'cdata') return escapar(String(nodo.text ?? nodo.cdata ?? ''));
  if (nodo.type !== 'element') return '';
  const atributos = Object.entries(nodo.attributes ?? {}).map(([nombre, valor]) =>
    ` ${nombre}="${escapar(String(valor)).replaceAll('"', '&quot;')}"`).join('');
  const contenido = (nodo.elements ?? []).map(serializarSvgEpub).join('');
  return `<${nodo.name}${atributos}>${contenido}</${nodo.name}>`;
}

/** Localiza las imágenes rasterizadas de un SVG antes de componerlo en el WebView. */
export function prepararSvgEpub(datos: Uint8Array | string): { imagenes: ImagenSvg[]; serializar: () => string } | undefined {
  const codigo = sinDoctypeSimple(typeof datos === 'string' ? datos : new TextDecoder(
    datos[0] === 0xff && datos[1] === 0xfe || datos[0] === 0x3c && datos[1] === 0 ? 'utf-16le' :
      datos[0] === 0xfe && datos[1] === 0xff || datos[0] === 0 && datos[1] === 0x3c ? 'utf-16be' : 'utf-8',
  ).decode(datos));
  if (/<!DOCTYPE|<!ENTITY/i.test(codigo)) return;
  let documento: Element;
  try { documento = xml2js(codigo, { compact: false, ignoreDeclaration: true, ignoreComment: true, ignoreInstruction: true }) as Element; }
  catch { return; }
  const raiz = documento.elements?.find(e => e.type === 'element');
  if (raiz?.name?.split(':').at(-1) !== 'svg') return;
  const imagenes: ImagenSvg[] = [];
  const pendientes = [raiz];
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    for (const hijo of nodo.elements ?? []) pendientes.push(hijo);
    if (nodo.name?.split(':').at(-1) !== 'image' || !nodo.attributes) continue;
    const atributos = nodo.attributes;
    const atributo = Object.hasOwn(atributos, 'href') ? 'href' : 'xlink:href';
    const origen = String(atributos[atributo] ?? '').trim();
    if (origen) imagenes.push({ origen, sustituir: carga => {
      atributos[atributo] = carga;
      delete atributos[atributo === 'href' ? 'xlink:href' : 'href'];
    } });
  }
  return { imagenes, serializar: () => serializarSvgEpub(raiz) };
}
