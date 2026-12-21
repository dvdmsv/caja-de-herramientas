import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { Document as DocumentoMuPdf } from 'mupdf';
import type { ParrafoDeTablaHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Hijo = DefaultTreeAdapterMap['childNode'];
type Texto = DefaultTreeAdapterMap['textNode'];
type Intervalo = { desde: number; hasta: number };
type Palabra = { uri: string; desde: number; saltos: number };
type LimiteDeLinea = { indice: number; altura: number };
export type LineaPaginada = { pagina: number; y: number; desde: number };
export type ParrafoMedido = { nodo: Elemento; estilo: ParrafoDeTablaHtml; intervalos: Map<Hijo, Intervalo>; limites: LimiteDeLinea[] };
export type TramoParrafo = { parrafo: ParrafoMedido; desde: number; hasta: number; altura: number };

/** Separa el contenido en el punto indicado, conservando las cajas en línea que cruzan el corte. */
export function separarTextoDesde(raiz: Elemento, texto: Texto, indice: number): Elemento {
  let inicial: Hijo = texto;
  let resto: Hijo | undefined;
  if (indice > 0) {
    resto = arbolHtml.createTextNode(texto.value.slice(indice));
    texto.value = texto.value.slice(0, indice);
  }
  while (inicial !== raiz) {
    const padre = inicial.parentNode as Elemento;
    const posicion = padre.childNodes.indexOf(inicial);
    if (!resto && posicion === 0 && padre !== raiz) {
      inicial = padre;
      continue;
    }
    const copia = arbolHtml.createElement(padre.tagName, padre.namespaceURI,
      padre.attrs.filter(a => a.name !== 'id').map(a => ({ ...a })));
    if (resto) arbolHtml.appendChild(copia, resto);
    for (const hijo of padre.childNodes.slice(posicion + (resto ? 1 : 0))) {
      arbolHtml.detachNode(hijo);
      arbolHtml.appendChild(copia, hijo);
    }
    inicial = padre;
    resto = copia;
  }
  return resto as Elemento;
}

/** MuPDF registra el destino de un ancla en la línea previa al salto. Ponemos las marcas después de cada palabra. */
export function marcarParrafo(nodo: Elemento, estilo: ParrafoDeTablaHtml, altura: number, prefijo: string) {
  const intervalos = new Map<Hijo, Intervalo>();
  const palabras: Palabra[] = [];
  const textos: { original: Texto; piezas: Hijo[] }[] = [];
  let posicion = 0, saltos = 0;
  const contarSaltos = (s: string) => estilo.saltosDeLinea ? (s.match(/\n/g)?.length ?? 0) : 0;
  const recorrer = (hijo: Hijo) => {
    const desde = posicion;
    if (arbolHtml.isTextNode(hijo)) {
      const piezas: Hijo[] = [];
      let anterior = 0;
      for (const palabra of hijo.value.matchAll(/\S+/gu)) {
        const fin = palabra.index + palabra[0].length;
        piezas.push(arbolHtml.createTextNode(hijo.value.slice(anterior, fin)));
        const id = `${prefijo}-${palabras.length.toString(36)}`;
        palabras.push({ uri: '#' + id, desde: desde + palabra.index,
          saltos: saltos + contarSaltos(hijo.value.slice(anterior, palabra.index)) });
        saltos = 0;
        piezas.push(arbolHtml.createElement('marca-palabra', html.NS.HTML, [
          { name: 'id', value: id },
          { name: 'style', value: 'display:inline!important;margin:0!important;padding:0!important;border:0!important' },
        ]));
        anterior = fin;
      }
      saltos += contarSaltos(hijo.value.slice(anterior));
      if (piezas.length) {
        if (anterior < hijo.value.length) piezas.push(arbolHtml.createTextNode(hijo.value.slice(anterior)));
        textos.push({ original: hijo, piezas });
      }
      posicion += hijo.value.length;
    } else if (arbolHtml.isElementNode(hijo) && hijo.childNodes.length) {
      for (const descendiente of hijo.childNodes) recorrer(descendiente);
    } else posicion++;
    intervalos.set(hijo, { desde, hasta: posicion });
  };
  recorrer(nodo);
  for (const { original, piezas } of textos) {
    const padre = original.parentNode!;
    for (const pieza of piezas) arbolHtml.insertBefore(padre, pieza, original);
    arbolHtml.detachNode(original);
  }
  return {
    medirPaginado(documento: DocumentoMuPdf, altoUtil: number): LineaPaginada[] | undefined {
      const lineas: LineaPaginada[] = [], mitad = estilo.interlineado / 2;
      let baseEnPagina: number | undefined, medidaAnterior: { page: number; y: number } | undefined;
      for (const palabra of palabras) {
        const medida = documento.resolveLinkDestination(palabra.uri);
        if (medida.page < 0 || !Number.isFinite(medida.y)) return;
        const anterior = lineas.at(-1);
        let { page: pagina, y } = medida;
        if (anterior && palabra.saltos && (pagina < anterior.pagina || pagina === anterior.pagina && y <= anterior.y + mitad)) {
          // Los destinos dentro de un enlace pueden quedar en la línea previa al salto de texto.
          const base = baseEnPagina ?? estilo.interlineado * 0.75;
          pagina = anterior.pagina;
          y = anterior.y;
          for (let salto = 0; salto < palabra.saltos; salto++) {
            y += estilo.interlineado;
            if (y + estilo.interlineado - base > altoUtil + 0.1) {
              pagina++;
              y = base;
            }
          }
        } else if (pagina === medidaAnterior?.page && Math.abs(y - medidaAnterior.y) < mitad) {
          continue;
        } else if (anterior && pagina > anterior.pagina) {
          baseEnPagina = Math.min(baseEnPagina ?? Infinity, y);
        }
        if (anterior && (pagina < anterior.pagina || pagina === anterior.pagina && y < anterior.y - mitad)) return;
        if (!anterior || pagina > anterior.pagina || y > anterior.y + mitad) {
          lineas.push({ pagina, y, desde: palabra.desde });
        }
        medidaAnterior = medida;
      }
      return lineas;
    },
    puntoEn(indice: number): { texto: Texto; posicion: number } | undefined {
      for (const [hijo, { desde, hasta }] of intervalos) {
        if (arbolHtml.isTextNode(hijo) && desde <= indice && indice < hasta) return { texto: hijo, posicion: indice - desde };
      }
      return undefined;
    },
    medir(documento: DocumentoMuPdf, pagina: number): ParrafoMedido | undefined {
      const limites = [{ indice: 0, altura: 0 }];
      const medioInterlineado = estilo.interlineado / 2;
      let primero: number | undefined, anterior = 0;
      for (const palabra of palabras) {
        const destino = documento.resolveLinkDestination(palabra.uri);
        if (destino.page !== pagina || !Number.isFinite(destino.y)) return;
        const primeraPalabra = primero === undefined;
        primero ??= destino.y;
        const medida = destino.y - primero;
        if (!estilo.saltosDeLinea && medida + medioInterlineado < anterior) return;
        // En los enlaces, MuPDF puede situar las marcas en la línea anterior a un salto explícito.
        const distancia = primeraPalabra ? 0 : Math.max(medida, anterior + palabra.saltos * estilo.interlineado);
        if (distancia > anterior + medioInterlineado) {
          limites.push({ indice: palabra.desde, altura: distancia });
          anterior = distancia;
        }
      }
      const altoDelTexto = altura - estilo.inicio - estilo.fin;
      if (limites.length < estilo.huerfanas + estilo.viudas || anterior >= altoDelTexto) return;
      limites.push({ indice: posicion, altura: altoDelTexto });
      return { nodo, estilo, intervalos, limites };
    },
    restaurar(): void {
      for (const { original, piezas } of textos) {
        const padre = piezas[0].parentNode!;
        arbolHtml.insertBefore(padre, original, piezas[0]);
        for (const pieza of piezas) arbolHtml.detachNode(pieza);
      }
    },
  };
}

export function tramoDeParrafo(parrafo: ParrafoMedido, desde: number, espacio: number): TramoParrafo | undefined {
  const { estilo, limites } = parrafo, final = limites.length - 1;
  const alturaHasta = (hasta: number) => limites[hasta].altura - limites[desde].altura
    + (desde === 0 ? estilo.inicio : 0) + (hasta === final ? estilo.fin : 0);
  if (alturaHasta(final) <= espacio + 0.1) return { parrafo, desde, hasta: final, altura: alturaHasta(final) };
  let hasta = desde;
  for (let linea = desde + estilo.huerfanas; linea <= final - estilo.viudas; linea++) {
    if (alturaHasta(linea) > espacio + 0.1) break;
    hasta = linea;
  }
  return hasta > desde ? { parrafo, desde, hasta, altura: alturaHasta(hasta) } : undefined;
}

export function terminaParrafo(tramo: TramoParrafo): boolean {
  return tramo.hasta === tramo.parrafo.limites.length - 1;
}

export function copiarTramoParrafo({ parrafo, desde, hasta }: TramoParrafo): Elemento {
  const inicio = parrafo.limites[desde].indice, fin = parrafo.limites[hasta].indice;
  const ultimo = hasta === parrafo.limites.length - 1;
  const copiar = (hijo: Hijo): Hijo | undefined => {
    const intervalo = parrafo.intervalos.get(hijo)!;
    if (intervalo.hasta <= inicio || intervalo.desde >= fin) return;
    if (arbolHtml.isTextNode(hijo)) {
      return arbolHtml.createTextNode(hijo.value.slice(Math.max(0, inicio - intervalo.desde), fin - intervalo.desde));
    }
    if (arbolHtml.isCommentNode(hijo)) return arbolHtml.createCommentNode(hijo.data);
    if (!arbolHtml.isElementNode(hijo)) return;
    const attrs = hijo.attrs.filter(a => a.name !== 'id' || intervalo.desde >= inicio).map(a => ({ ...a }));
    const copia = arbolHtml.createElement(hijo.tagName, hijo.namespaceURI, attrs);
    for (const descendiente of hijo.childNodes) {
      const seleccionado = copiar(descendiente);
      if (seleccionado) arbolHtml.appendChild(copia, seleccionado);
    }
    return copia;
  };
  const resultado = copiar(parrafo.nodo) as Elemento;
  const estilos: string[] = [];
  if (desde > 0) estilos.push('margin-top:0!important;padding-top:0!important;border-top-width:0!important;text-indent:0!important');
  if (!ultimo) {
    estilos.push('margin-bottom:0!important;padding-bottom:0!important;border-bottom-width:0!important');
    if (parrafo.estilo.justificar) estilos.push('text-align-last:justify!important');
  }
  const estilo = resultado.attrs.find(a => a.name === 'style');
  if (estilo) estilo.value = [estilo.value, ...estilos].join(';');
  else if (estilos.length) resultado.attrs.push({ name: 'style', value: estilos.join(';') });
  return resultado;
}
