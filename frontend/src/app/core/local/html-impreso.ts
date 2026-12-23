import type * as MuPDF from 'mupdf';
import { defaultTreeAdapter, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { corregirUnicode, escribirIndice } from './pdf';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];

export interface TituloImpreso { nivel: number; texto: string; ancla: string }
export interface DocumentoParaImprimir {
  html: string;
  titulos: TituloImpreso[];
  metadatos: Record<string, string>;
  /** Usa CSS de paginado que el WebView no conoce, y nada que MuPDF no entienda. */
  mejorMuPdf: boolean;
}

/** Cabeceras que repiten texto del documento, páginas por su número y saltos a un lado del folio. */
const PAGINADO = /string-set\s*:|running\s*\(|@page[^{}]*:(?:nth|blank)|break-(?:before|after)\s*:\s*(?:left|right|recto|verso)\b/i;
const MAQUETACION = /(?:^|[\s;{])(?:display\s*:\s*(?:inline-)?(?:flex|grid)|display\s*:\s*inline-block|column(?:s|-count|-width)\s*:)/i;

/** Lo que se quita antes de imprimir. Un formulario sí se ve, como en la Web y Windows. */
export const PROHIBIDAS_AL_IMPRIMIR = new Set(['script', 'iframe', 'frame', 'object', 'embed', 'base', 'link']);

const METADATOS: Record<string, string> = { author: 'info:Author', description: 'info:Subject', keywords: 'info:Keywords' };
const ESPACIOS = /[ \t\r\n\f]+/g;

const atributo = (nodo: Elemento, nombre: string) => nodo.attrs.find(a => a.name === nombre)?.value;

function textoDe(nodo: Nodo): string {
  if (defaultTreeAdapter.isTextNode(nodo)) return nodo.value;
  if ('tagName' in nodo && nodo.tagName === 'br') return ' ';
  return 'childNodes' in nodo ? nodo.childNodes.map(textoDe).join('') : '';
}

/**
 * El documento ya saneado, listo para el WebView: con la hoja y el margen elegidos
 * por encima de los suyos, como en `html_a_pdf.py`, y un enlace por título.
 *
 * El WebView no escribe el índice del PDF. Esos enlaces, de un píxel y sin texto,
 * dicen luego en qué página ha caído cada título, y `rematarImpreso` los quita.
 */
export function prepararImpresion(arbol: Nodo, ancho: number, alto: number, margen: number): DocumentoParaImprimir {
  const titulos: TituloImpreso[] = [], metadatos: Record<string, string> = {};
  const css: string[] = [];
  let cabeza: Elemento | undefined, cuerpo: Elemento | undefined;
  const visitar = (nodo: Nodo): void => {
    if ('tagName' in nodo) {
      const enLinea = atributo(nodo, 'style');
      if (enLinea) css.push(enLinea);
      if (nodo.tagName === 'style') css.push(textoDe(nodo));
      if (nodo.tagName === 'svg') return;
      // En papel no se puede desplegar: se imprime abierto, como en la Web y Windows.
      if (nodo.tagName === 'details' && atributo(nodo, 'open') === undefined) nodo.attrs.push({ name: 'open', value: '' });
      if (nodo.tagName === 'head') cabeza ??= nodo;
      if (nodo.tagName === 'body') cuerpo ??= nodo;
      if (nodo.tagName === 'title') metadatos['info:Title'] ??= textoDe(nodo).replace(ESPACIOS, ' ').trim();
      if (nodo.tagName === 'meta') {
        const clave = METADATOS[atributo(nodo, 'name')?.toLowerCase() ?? ''], valor = atributo(nodo, 'content')?.trim();
        if (clave && valor) metadatos[clave] ??= valor;
      }
      const texto = /^h[1-6]$/.test(nodo.tagName) ? textoDe(nodo).replace(ESPACIOS, ' ').trim() : '';
      if (texto) {
        const ancla = atributo(nodo, 'id') || `caja-titulo-${titulos.length}`;
        if (!atributo(nodo, 'id')) nodo.attrs.push({ name: 'id', value: ancla });
        titulos.push({ nivel: Number(nodo.tagName[1]), texto, ancla });
      }
    }
    if ('childNodes' in nodo) nodo.childNodes.forEach(visitar);
  };
  visitar(arbol);
  const estilos = css.join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  if (cabeza) {
    const hoja = defaultTreeAdapter.createElement('style', cabeza.namespaceURI, []);
    defaultTreeAdapter.insertText(hoja, `@page{size:${ancho}mm ${alto}mm !important;margin:${margen}mm !important}`);
    defaultTreeAdapter.appendChild(cabeza, hoja);
  }
  if (cuerpo) for (const { ancla } of titulos) {
    defaultTreeAdapter.appendChild(cuerpo, defaultTreeAdapter.createElement('a', cuerpo.namespaceURI, [
      { name: 'href', value: '#' + encodeURIComponent(ancla) },
      { name: 'style', value: 'all:initial!important;position:absolute!important;left:0!important;top:0!important;'
        + 'width:1px!important;height:1px!important;display:block!important' },
    ]));
  }
  return { html: serialize(arbol as DefaultTreeAdapterMap['parentNode']), titulos, metadatos, mejorMuPdf: PAGINADO.test(estilos) && !MAQUETACION.test(estilos) };
}

/** Los enlaces de un píxel del final de la lista: son los últimos que se han pintado. */
function retirarMarcas(pagina: MuPDF.PDFObject, cuantas: number): MuPDF.PDFObject[] {
  const anotaciones = pagina.get('Annots');
  if (!anotaciones.isArray()) return [];
  const marcas: MuPDF.PDFObject[] = [];
  for (let i = anotaciones.length - 1; i >= 0 && marcas.length < cuantas; i--) {
    const anotacion = anotaciones.get(i), caja = anotacion.get('Rect');
    const lado = (a: number, b: number) => Math.abs(caja.get(a).asNumber() - caja.get(b).asNumber());
    if (lado(0, 2) > 1.1 || lado(1, 3) > 1.1) continue;
    marcas.unshift(anotacion);
    anotaciones.delete(i);
  }
  return marcas;
}

/** Un destino por nombre puede apuntar a un ancla que no se ha pintado. */
function existe(doc: MuPDF.PDFDocument, destino: MuPDF.PDFObject): boolean {
  if (destino.isNull()) return false;
  if (destino.isArray()) return true;
  return !doc.getTrailer().get('Root').get('Dests').get(destino.asName()).isNull();
}

type Punto = { title: string; destino: MuPDF.PDFObject; open: boolean; down: Punto[] };

/** Índice y propiedades del documento sobre el PDF que devuelve el WebView. */
export function rematarImpreso(doc: MuPDF.PDFDocument, { titulos, metadatos }: DocumentoParaImprimir): void {
  const marcas = titulos.length ? retirarMarcas(doc.findPage(0), titulos.length) : [];
  const destinos = new Map<string, MuPDF.PDFObject>();
  for (const marca of marcas) {
    const destino = marca.get('Dest');
    if (existe(doc, destino)) destinos.set(destino.isName() ? destino.asName() : destino.asString(), destino);
  }
  const raices: Punto[] = [], abiertos: { nivel: number; punto: Punto }[] = [];
  titulos.forEach(({ nivel, texto, ancla }) => {
    const destino = destinos.get(ancla) ?? destinos.get(encodeURIComponent(ancla));
    // Un título oculto no llega al papel: tampoco al índice.
    if (!destino) return;
    while (abiertos.length && abiertos.at(-1)!.nivel >= nivel) abiertos.pop();
    const punto: Punto = { title: texto, destino, open: true, down: [] };
    (abiertos.at(-1)?.punto.down ?? raices).push(punto);
    abiertos.push({ nivel, punto });
  });
  escribirIndice(doc, raices as Parameters<typeof escribirIndice>[1]);
  for (const [clave, valor] of Object.entries(metadatos)) if (valor) doc.setMetaData(clave, valor);
  corregirUnicode(doc);
}
