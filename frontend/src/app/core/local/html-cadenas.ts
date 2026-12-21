import { isTokenComma, isTokenIdent, type CSSToken } from '@csstools/css-tokenizer';
import type * as MuPDF from 'mupdf';
import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { CadenasHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Texto = DefaultTreeAdapterMap['textNode'];
export type CadenaDeImpresion = Omit<CadenasHtml, 'finalDeBloque'> & { textoFinal?: Texto };
export type AnclaDeAsignacion<T> = {
  uri: string;
  anteriorEnLinea?: string;
  inicioDeBanda?: string;
  final?: string;
  valores: [nombre: string, valor: T][];
};
export type AnclaDeCadena = AnclaDeAsignacion<string> & { nodo: Elemento };
type Posicion = { x: number; y: number; tieneContenidoAnterior: boolean };
type Asignacion<T> = { valores: [nombre: string, valor: T][]; orden: number; posicion?: Posicion };
type Continuacion<T> = Asignacion<T> & { ultima: number };

function marcaEnLinea(id: string): Elemento {
  return arbolHtml.createElement('marca-cadena', html.NS.HTML, [
    { name: 'id', value: id },
    { name: 'style', value: 'display:inline!important;margin:0!important;padding:0!important;border:0!important' },
  ]);
}

export function localizarCadenasHtml(elementos: Elemento[], cadenas: CadenasHtml[]): CadenaDeImpresion[] {
  return cadenas.map(({ finalDeBloque, ...cadena }) => ({
    ...cadena,
    textoFinal: finalDeBloque && elementos[finalDeBloque.indice].childNodes.filter(arbolHtml.isTextNode)[finalDeBloque.texto],
  }));
}

export function anclarCadenasHtml(elementos: Elemento[], cadenas: CadenaDeImpresion[]): AnclaDeCadena[] {
  const marca = `cadena-${crypto.randomUUID()}`;
  const anteriores = new Map<number, string>();
  const finales = new Map<Texto, string>();
  return cadenas.map(({ indice, valores, limiteAnteriorEnLinea, textoFinal }) => {
    const nodo = elementos[indice];
    const previo = nodo.attrs.find(a => a.name === 'id');
    const id = previo?.value || `${marca}-${indice}`;
    if (previo) previo.value = id;
    else nodo.attrs.push({ name: 'id', value: id });
    if (limiteAnteriorEnLinea !== undefined && !anteriores.has(limiteAnteriorEnLinea)) {
      const limite = elementos[limiteAnteriorEnLinea];
      if (limite.parentNode) {
        const idAnterior = `${marca}-anterior-${limiteAnteriorEnLinea}`;
        arbolHtml.insertBefore(limite.parentNode, marcaEnLinea(idAnterior), limite);
        anteriores.set(limiteAnteriorEnLinea, '#' + idAnterior);
      }
    }
    let final: string | undefined;
    if (textoFinal?.parentNode) {
      final = finales.get(textoFinal);
      if (!final) {
        const padre = textoFinal.parentNode, idFinal = `${marca}-fin-${indice}`;
        const punto = marcaEnLinea(idFinal);
        const siguiente = padre.childNodes[padre.childNodes.indexOf(textoFinal) + 1];
        if (siguiente) arbolHtml.insertBefore(padre, punto, siguiente);
        else arbolHtml.appendChild(padre, punto);
        final = '#' + idFinal;
        finales.set(textoFinal, final);
      }
    }
    const anteriorEnLinea = limiteAnteriorEnLinea === undefined ? undefined : anteriores.get(limiteAnteriorEnLinea);
    return { nodo, uri: '#' + id, anteriorEnLinea, final, valores };
  });
}

export function vincularCadenasConFlotantes(anclas: AnclaDeCadena[],
                                            flotantes: ReadonlyMap<Elemento, { uri: string; abre: boolean }>): void {
  for (const ancla of anclas) {
    const banda = flotantes.get(ancla.nodo);
    if (banda?.abre) ancla.inicioDeBanda = banda.uri;
    for (let padre: Elemento | null = ancla.nodo; padre; padre = padre.parentNode as Elemento | null) {
      const flotante = flotantes.get(padre);
      if (flotante && !flotante.abre) {
        ancla.anteriorEnLinea = flotante.uri;
        break;
      }
    }
  }
}

function primerContenido(pagina: MuPDF.Page): { x: number; y: number } {
  const estructura = pagina.toStructuredText('preserve-images');
  try {
    type Bloque = { bbox: { x: number; y: number }; lines?: { x: number; y: number }[] };
    const { blocks } = JSON.parse(estructura.asJSON()) as { blocks: Bloque[] };
    return blocks[0]?.lines?.[0] ?? blocks[0]?.bbox ?? { x: Infinity, y: Infinity };
  } finally { estructura.destroy(); }
}

/** Enlaza las asignaciones al resultado de la paginación de MuPDF y conserva el último valor entre páginas. */
export function asignacionesPorPagina<T>(documento: MuPDF.Document, anclas: AnclaDeAsignacion<T>[]) {
  const paginas = new Map<number, Asignacion<T>[]>(), continuaciones = new Map<number, Continuacion<T>[]>();
  for (const [orden, ancla] of anclas.entries()) {
    const { page, x, y } = documento.resolveLinkDestination(ancla.uri);
    if (page < 0 || !Number.isFinite(y)) continue;
    const banda = ancla.inicioDeBanda ? documento.resolveLinkDestination(ancla.inicioDeBanda) : undefined;
    const inicio = banda?.page === page && Number.isFinite(banda.y) ? banda.y : y;
    const tieneContenidoAnterior = ancla.anteriorEnLinea !== undefined
      && documento.resolveLinkDestination(ancla.anteriorEnLinea).page === page;
    const valores = ancla.valores;
    const comienzos = paginas.get(page) ?? [];
    comienzos.push({ orden, valores, posicion: { x, y: inicio, tieneContenidoAnterior } });
    paginas.set(page, comienzos);
    const final = ancla.final ? documento.resolveLinkDestination(ancla.final) : undefined;
    if (final && final.page > page && Number.isFinite(final.y)) {
      const siguientes = continuaciones.get(page + 1) ?? [];
      siguientes.push({ orden, valores, ultima: final.page });
      continuaciones.set(page + 1, siguientes);
    }
  }
  const anteriores = new Map<string, T>();
  let ultimaPagina = new Map<string, { valor: T; posicion?: Posicion }[]>();
  let pendientes: Continuacion<T>[] = [];
  return (pagina: MuPDF.Page, margen: number, numero: number) => {
    let primero: ReturnType<typeof primerContenido> | undefined;
    for (const [nombre, lista] of ultimaPagina) anteriores.set(nombre, lista.at(-1)!.valor);
    pendientes = pendientes.filter(fragmento => fragmento.ultima >= numero);
    pendientes.push(...(continuaciones.get(numero) ?? []));
    const comienzos = paginas.get(numero) ?? [];
    const asignaciones = pendientes.length && Number.isFinite((primero = primerContenido(pagina)).y)
      ? [...pendientes, ...comienzos].sort((a, b) => a.orden - b.orden) : comienzos;
    const actuales = new Map<string, { valor: T; posicion?: Posicion }[]>();
    for (const { valores, posicion } of asignaciones) {
      for (const [nombre, valor] of valores) {
        const lista = actuales.get(nombre) ?? [];
        lista.push({ valor, posicion });
        actuales.set(nombre, lista);
      }
    }
    ultimaPagina = actuales;
    return (args: CSSToken[]): T[] | undefined => {
      const [nombre, coma, modo] = args;
      if (!isTokenIdent(nombre) || (args.length !== 1 && (args.length !== 3 || !isTokenComma(coma) || !isTokenIdent(modo)))) return;
      const clave = nombre[4].value, opcion = isTokenIdent(modo) ? modo[4].value.toLowerCase() : 'first';
      const lista = actuales.get(clave);
      const previo = anteriores.get(clave), anterior = previo === undefined ? [] : [previo];
      if (opcion === 'all-once') return lista?.map(a => a.valor) ?? [];
      if (opcion === 'first') return lista ? [lista[0].valor] : anterior;
      if (opcion === 'last') return lista ? [lista.at(-1)!.valor] : anterior;
      if (opcion === 'first-except') return lista ? [] : anterior;
      if (opcion === 'start') {
        if (!lista) return anterior;
        const { posicion, valor } = lista[0];
        if (!posicion) return [valor];
        if (posicion.tieneContenidoAnterior) return anterior;
        primero ??= primerContenido(pagina);
        // El destino HTML de MuPDF apunta a la línea base, medida desde el área de contenido.
        return posicion.y + margen <= primero.y + 1 && posicion.x + margen <= primero.x + 1 ? [valor] : anterior;
      }
      return undefined;
    };
  };
}
