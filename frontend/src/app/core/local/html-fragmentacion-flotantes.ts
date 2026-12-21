import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { Document as DocumentoMuPdf } from 'mupdf';
import { marcarParrafo, tramoDeParrafo } from './html-parrafos-tabla';
import type { ParrafoDeTablaHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Texto = DefaultTreeAdapterMap['textNode'];
type Abrir = (alto: number) => DocumentoMuPdf;
type Columna = { contenedor: Elemento; bloques: Elemento[]; fin?: number };
export type CorteDeFlotante = { bloque: Elemento; altura: number; punto?: Texto; posicion?: number; justificar?: boolean };
const ALTURA_DE_MEDICION = 1_000_000;
const TOLERANCIA = 0.1;

function marcaDeMedicion(id: string): Elemento {
  return arbolHtml.createElement('marca-fragmento', html.NS.HTML, [
    { name: 'id', value: id },
    { name: 'style', value: 'display:block!important;height:0!important;margin:0!important;padding:0!important;border:0!important' },
  ]);
}

export function medirDesfasesDeFlotantes(abrir: Abrir, arranques: { origen: Elemento; destino: Elemento }[],
                                          id: string): (number | undefined)[] {
  const medir = (elemento: Elemento, nombre: string) => {
    const marca = marcaDeMedicion(nombre);
    arbolHtml.appendChild(elemento, marca);
    return marca;
  };
  const marcas = arranques.map(({ origen, destino }, i) => [
    medir(origen, `${id}-origen-${i}`), medir(destino, `${id}-destino-${i}`),
  ]);
  let doc: DocumentoMuPdf | undefined;
  try {
    doc = abrir(ALTURA_DE_MEDICION);
    return marcas.map(([origen, destino]) => {
      const leer = (nodo: Elemento) => doc!.resolveLinkDestination('#' + nodo.attrs[0].value);
      const inicio = leer(origen), fin = leer(destino);
      return inicio.page >= 0 && inicio.page === fin.page && Number.isFinite(inicio.y) && Number.isFinite(fin.y)
        ? fin.y - inicio.y : undefined;
    });
  } finally {
    doc?.destroy();
    for (const par of marcas) for (const marca of par) arbolHtml.detachNode(marca);
  }
}

export function espacioHastaFinDelFlotante(abrir: Abrir, texto: Elemento, lateral: Elemento,
                                           finLateral: number, prefijo: string, antesDe?: Elemento): number | undefined {
  const marcaTexto = marcaDeMedicion(prefijo + '-texto'), marcaLateral = marcaDeMedicion(prefijo + '-lateral');
  if (antesDe) arbolHtml.insertBefore(texto, marcaTexto, antesDe);
  else arbolHtml.appendChild(texto, marcaTexto);
  arbolHtml.appendChild(lateral, marcaLateral);
  let doc: DocumentoMuPdf | undefined;
  try {
    doc = abrir(ALTURA_DE_MEDICION);
    const fin = doc.resolveLinkDestination('#' + prefijo + '-texto');
    const lado = doc.resolveLinkDestination('#' + prefijo + '-lateral');
    if (fin.page >= 0 && fin.page === lado.page && Number.isFinite(fin.y) && Number.isFinite(lado.y)) {
      return lado.y + finLateral - fin.y;
    }
  } finally {
    doc?.destroy();
    arbolHtml.detachNode(marcaTexto);
    arbolHtml.detachNode(marcaLateral);
  }
  return undefined;
}

/** MuPDF mide cada columna con las fuentes y el ancho que tendrá el PDF. */
export function medirCortesDeBanda(abrir: Abrir, primera: Elemento, columnas: Columna[],
                                  parrafos: ReadonlyMap<Elemento, ParrafoDeTablaHtml>,
                                  limite: number, prefijo: string, desde?: Elemento) {
  const marcas: Elemento[] = [];
  const marcar = (contenedor: Elemento, siguiente?: Elemento) => {
    const id = `${prefijo}-corte-${marcas.length}`;
    const marca = marcaDeMedicion(id);
    if (siguiente) arbolHtml.insertBefore(contenedor, marca, siguiente);
    else arbolHtml.appendChild(contenedor, marca);
    marcas.push(marca);
    return '#' + id;
  };
  const idInicio = marcar(primera, desde ?? primera.childNodes.find(arbolHtml.isElementNode));
  const destinos = columnas.map(({ contenedor, bloques, fin = 0 }) => ({
    bloques: bloques.map(bloque => ({ bloque, inicio: marcar(contenedor, bloque) })),
    final: marcar(contenedor), fin,
  }));
  let doc: DocumentoMuPdf | undefined;
  try {
    doc = abrir(ALTURA_DE_MEDICION);
    const inicio = doc.resolveLinkDestination(idInicio);
    if (inicio.page < 0 || !Number.isFinite(inicio.y)) return;
    const medir = (uri: string) => {
      const punto = doc!.resolveLinkDestination(uri);
      return punto.page === inicio.page ? punto.y - inicio.y : NaN;
    };
    const alturas = destinos.map(({ bloques, final, fin }) => [...bloques.map(bloque => medir(bloque.inicio)), medir(final) + fin]);
    if (alturas.some(columna => columna.some((y, i) => !Number.isFinite(y) || (i > 0 && y < columna[i - 1] - TOLERANCIA)))) return;
    doc.destroy();
    doc = undefined;
    return destinos.map(({ bloques, fin }, columna): CorteDeFlotante | undefined => {
      const posiciones = alturas[columna];
      const i = bloques.findIndex((_, indice) => posiciones[indice + 1] > limite + TOLERANCIA);
      if (i < 0) return;
      const { bloque } = bloques[i], altura = posiciones[i], disponible = limite - altura;
      const estilo = parrafos.get(bloque);
      if (!estilo || disponible <= estilo.inicio) return { bloque, altura };
      const marcador = marcarParrafo(bloque, estilo, posiciones[i + 1] - altura - (i === bloques.length - 1 ? fin : 0),
        `${prefijo}-palabra-${columna}`);
      let documento: DocumentoMuPdf | undefined;
      try {
        documento = abrir(ALTURA_DE_MEDICION);
        const medido = marcador.medir(documento, inicio.page);
        const tramo = medido && tramoDeParrafo(medido, 0, disponible);
        if (tramo && tramo.hasta < tramo.parrafo.limites.length - 1) {
          const posicion = tramo.parrafo.limites[tramo.hasta].indice;
          for (const [nodo, intervalo] of tramo.parrafo.intervalos) {
            if (arbolHtml.isTextNode(nodo) && intervalo.desde <= posicion && posicion < intervalo.hasta) {
              return { bloque, punto: nodo, posicion: posicion - intervalo.desde,
                altura: altura + tramo.altura, justificar: estilo.justificar };
            }
          }
        }
      } finally {
        documento?.destroy();
        marcador.restaurar();
      }
      return { bloque, altura };
    });
  } finally {
    doc?.destroy();
    for (const marca of marcas) arbolHtml.detachNode(marca);
  }
}
