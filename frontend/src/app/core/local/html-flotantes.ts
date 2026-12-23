import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { Document as DocumentoMuPdf } from 'mupdf';
import { espacioHastaFinDelFlotante, medirCortesDeBanda, medirDesfasesDeFlotantes, type CorteDeFlotante } from './html-fragmentacion-flotantes';
import { separarTextoDesde } from './html-parrafos-tabla';
import { separadorDePagina } from './html-saltos';
import type { FlujoFlotanteHtml, LateralFlotanteHtml, NotaFlotanteHtml, ParrafoDeTablaHtml, TramoFlotanteHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Hijo = DefaultTreeAdapterMap['childNode'];
type Texto = DefaultTreeAdapterMap['textNode'];
type Nodo = DefaultTreeAdapterMap['node'];

function estilo(nodo: Elemento, css: string): void {
  const anterior = nodo.attrs.find(a => a.name === 'style');
  if (anterior) anterior.value += ';' + css;
  else nodo.attrs.push({ name: 'style', value: css });
}

function caja(etiqueta: string, css?: string): Elemento {
  return arbolHtml.createElement(etiqueta, html.NS.HTML, css ? [{ name: 'style', value: css }] : []);
}

function ultimoTexto(nodo: Elemento): Texto | undefined {
  for (let i = nodo.childNodes.length - 1; i >= 0; i--) {
    const hijo = nodo.childNodes[i];
    if (arbolHtml.isTextNode(hijo) && hijo.value) return hijo;
    if (arbolHtml.isElementNode(hijo)) return ultimoTexto(hijo);
  }
  return undefined;
}

function segundoTramo(raiz: Elemento, texto: Texto, indice: number, separadores: Map<Elemento, string>): Elemento {
  const fragmento = separarTextoDesde(raiz, texto, indice), ultimo = ultimoTexto(raiz);
  const salto = ultimo?.value.match(/\n[\t ]*$/);
  if (ultimo && salto) {
    separadores.set(fragmento, salto[0]);
    ultimo.value = ultimo.value.slice(0, salto.index);
  }
  return fragmento;
}

type Tramo = { original: Elemento; bloque: Elemento; punto?: Texto; posicion?: number };

function localizarTramo(elementos: Elemento[], { indice, corte }: TramoFlotanteHtml): Tramo | undefined {
  const bloque = elementos[indice];
  if (!corte) return { original: bloque, bloque };
  const nodo = elementos[corte.padre], punto = nodo.childNodes.filter(arbolHtml.isTextNode)[corte.texto];
  let raiz: Hijo | null = nodo;
  while (raiz && raiz !== bloque) raiz = raiz.parentNode as Hijo | null;
  if (!punto || !raiz || corte.posicion >= punto.value.length) return;
  return { original: bloque, bloque, punto, posicion: corte.posicion };
}

function separarTramos(tramos: Tramo[], padre: NonNullable<Elemento['parentNode']>) {
  const continuaciones = new Map<Elemento, Elemento[]>();
  const separadores = new Map<Elemento, string>();
  const fuera: Elemento[] = [];
  // Dividir desde el final mantiene los desplazamientos de texto de la maqueta original.
  for (let i = tramos.length - 1; i >= 0; i--) {
    const { original, punto, posicion } = tramos[i];
    if (!punto || posicion === undefined) continue;
    const resto = segundoTramo(original, punto, posicion, separadores);
    cortarDecoracion(original, resto);
    const partes = continuaciones.get(original) ?? [];
    partes.unshift(resto);
    continuaciones.set(original, partes);
    const siguienteTramo = tramos[i + 1];
    if (siguienteTramo?.original === original) siguienteTramo.bloque = resto;
    else {
      const siguiente = padre.childNodes[padre.childNodes.indexOf(original) + 1];
      if (siguiente) arbolHtml.insertBefore(padre, resto, siguiente);
      else arbolHtml.appendChild(padre, resto);
      fuera.unshift(resto);
    }
  }
  return { continuaciones, separadores, fuera };
}

function cortarDecoracion(primero: Elemento, resto: Elemento) {
  estilo(primero, 'margin-bottom:0!important;padding-bottom:0!important;border-bottom-width:0!important');
  estilo(resto, 'margin-top:0!important;padding-top:0!important;border-top-width:0!important;text-indent:0!important');
}

function componerBanda(ancho: number, lateral: LateralFlotanteHtml) {
  const tabla = caja('table', `width:${ancho}pt!important;table-layout:fixed!important;border-collapse:collapse!important;`
    + 'direction:ltr!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important');
  const grupo = caja('tbody'), fila = caja('tr');
  const celda = (medida: number) => caja('td', `width:${medida}pt!important;vertical-align:top!important;`
    + 'padding:0!important;border:0!important;background:transparent!important');
  const margen = celda(lateral.reserva), principal = celda(ancho - lateral.reserva);
  estilo(margen, `height:${lateral.altura}pt!important`);
  const columnas = lateral.lado === 'left' ? [margen, principal] : [principal, margen];
  arbolHtml.appendChild(tabla, grupo);
  arbolHtml.appendChild(grupo, fila);
  for (const columna of columnas) arbolHtml.appendChild(fila, columna);
  return { tabla, principal, margen, primera: columnas[0] };
}

type Orden = Map<Elemento, { uri: string; abre: boolean }>;
type Paginacion = { abrir: (alto: number) => DocumentoMuPdf; alto: number; margen: number };
type Banda = ReturnType<typeof componerBanda>;
type FaseInicial = { caja: Elemento; ocupantes: number[]; hueco?: { caja: Elemento; altura: number } };
type EntradaFlotante = { nodo: Elemento; caja: Elemento; espera?: Elemento };
type BandaCompuesta = {
  cadena: Banda[];
  cuerpos: Elemento[];
  previos?: { caja: Elemento; fases: (FaseInicial | undefined)[] };
  entradas: Map<number, EntradaFlotante>;
  continuaciones: Map<Elemento, Elemento[]>;
  separadores: Map<Elemento, string>;
  fuera: Elemento[];
};
const ESTILO_MARCA = 'display:block!important;height:0!important;margin:0!important;padding:0!important;border:0!important';
const CAJA_DE_BANDA = 'display:block!important;margin:0!important;padding:0!important;border:0!important';

function marcaDeBanda(id: string): Elemento {
  const inicio = caja('marca-flotante', ESTILO_MARCA);
  inicio.attrs.push({ name: 'id', value: id });
  return inicio;
}

function componerBandas(ancho: number, laterales: LateralFlotanteHtml[]): Banda[] {
  const cadena: Banda[] = [];
  for (const lateral of laterales) {
    const banda = componerBanda(ancho, lateral), padre = cadena.at(-1);
    if (padre) arbolHtml.appendChild(padre.principal, banda.tabla);
    cadena.push(banda);
    ancho -= lateral.reserva;
  }
  return cadena;
}

function notasDe(lateral: LateralFlotanteHtml): NotaFlotanteHtml[] {
  return [...(lateral.anteriores ?? []), lateral];
}

function colocarNota(nodo: Elemento, banda: Banda, lateral: LateralFlotanteHtml, nota: NotaFlotanteHtml): EntradaFlotante {
  const ancho = nota.indice === lateral.indice ? lateral.reservaDeNota ?? nota.reserva : nota.reserva;
  const ajuste = lateral.lado === 'right' ? lateral.reserva - ancho : 0;
  const aislar = Math.abs(ajuste) > 0.1 || !!lateral.anteriores?.length;
  const entrada = aislar ? caja('banda-flotante', `${CAJA_DE_BANDA};width:${ancho}pt!important;margin-left:${ajuste}pt!important`) : nodo;
  if (aislar) arbolHtml.appendChild(entrada, nodo);
  arbolHtml.appendChild(banda.margen, entrada);
  return { nodo, caja: entrada };
}

function alinearNotas(abrir: Paginacion['abrir'], laterales: LateralFlotanteHtml[], cadena: Banda[],
                      fases: (FaseInicial | undefined)[], entradas: Map<number, EntradaFlotante>, id: string): void {
  const arranques = laterales.flatMap((lateral, i) => notasDe(lateral).flatMap(({ indice, arranque }, j, notas) => {
    if (!arranque) return [];
    const fase = fases[arranque.fase], entrada = entradas.get(indice);
    if (!fase || !entrada) return [];
    const origen = caja('banda-flotante', CAJA_DE_BANDA);
    entrada.espera = origen;
    arbolHtml.insertBefore(cadena[i].margen, origen, entrada.caja);
    return [{ origen, destino: fase.caja, columna: i, hueco: arranque.altura - (notas[j - 1]?.altura ?? 0) }];
  }));
  if (!arranques.length) return;
  const desfases = medirDesfasesDeFlotantes(abrir, arranques, id + '-inicio');
  const huecos = cadena.map(() => 0);
  for (const [i, { origen, columna, hueco }] of arranques.entries()) {
    const medido = desfases[i];
    const altura = Math.max(0, medido === undefined ? hueco : medido - huecos[columna]);
    huecos[columna] += altura;
    estilo(origen, `height:${altura}pt!important`);
  }
}

function adaptarFlujo(elementos: Elemento[], flujo: FlujoFlotanteHtml, id: string,
                       abrir: Paginacion['abrir'], orden?: Orden): BandaCompuesta | undefined {
  const flotante = elementos[flujo.indice], padre = flotante.parentNode;
  const notas = flujo.laterales.map(notasDe);
  const nodos = notas.flat().map(({ indice }) => elementos[indice]);
  if (!padre || nodos.some(nodo => nodo.parentNode !== padre)) return;
  const previos = flujo.antes ?? [];
  const tramos = [...previos, ...[...flujo.bandas].reverse()].flatMap(
    banda => banda.texto.map(tramo => localizarTramo(elementos, tramo)));
  if (!tramos.every((tramo): tramo is Tramo => tramo?.bloque.parentNode === padre)) return;
  for (const { indice, estilo: css } of flujo.estilos) estilo(elementos[indice], css);
  const { continuaciones, separadores, fuera } = separarTramos(tramos, padre);
  const cadena = componerBandas(flujo.ancho, flujo.laterales), exterior = cadena[0];
  arbolHtml.insertBefore(padre, exterior.tabla, flotante);
  const entradas = new Map<number, EntradaFlotante>();
  for (const [i, columna] of notas.entries()) {
    for (const nota of columna) {
      const nodo = elementos[nota.indice];
      arbolHtml.detachNode(nodo);
      entradas.set(nota.indice, colocarNota(nodo, cadena[i], flujo.laterales[i], nota));
    }
  }
  if (orden) {
    const inicio = marcaDeBanda(id);
    const primera = exterior.primera.childNodes[0];
    if (primera) arbolHtml.insertBefore(exterior.primera, inicio, primera);
    else arbolHtml.appendChild(exterior.primera, inicio);
    orden.set(flotante, { uri: '#' + id, abre: true });
    for (const nodo of nodos) if (nodo !== flotante) orden.set(nodo, { uri: '#' + id, abre: false });
  }
  const colocar = (textos: Tramo[], principal: Elemento, inicioTexto: number) => {
    if (textos.length) estilo(textos[0].bloque, `margin-top:${Math.max(0, inicioTexto)}pt!important`);
    for (const { bloque } of textos) {
      arbolHtml.detachNode(bloque);
      arbolHtml.appendChild(principal, bloque);
      orden?.set(bloque, { uri: '#' + id, abre: false });
    }
  };
  const cajaDePrevios = previos.length ? caja('banda-flotante', CAJA_DE_BANDA) : undefined;
  const fases: FaseInicial[] = [];
  let desde = 0;
  if (cajaDePrevios) {
    const izquierda = flujo.laterales.filter(lateral => lateral.lado === 'left').reduce((total, lateral) => total + lateral.reserva, 0);
    for (const banda of previos) {
      const previo = caja('banda-flotante', CAJA_DE_BANDA);
      // Hasta que llega cada nota, el párrafo puede usar su parte de la columna.
      estilo(previo, `width:${flujo.ancho - banda.izquierda - banda.derecha}pt!important;margin-left:${banda.izquierda - izquierda}pt!important`);
      colocar(tramos.slice(desde, desde + banda.texto.length), previo, banda.inicioTexto);
      desde += banda.texto.length;
      const hueco = banda.hueco > 0
        ? { caja: caja('banda-flotante', `${CAJA_DE_BANDA};height:${banda.hueco}pt!important`), altura: banda.hueco } : undefined;
      if (hueco) arbolHtml.appendChild(previo, hueco.caja);
      arbolHtml.appendChild(cajaDePrevios, previo);
      fases.push({ caja: previo, hueco, ocupantes: banda.ocupantes });
    }
    arbolHtml.appendChild(cadena.at(-1)!.principal, cajaDePrevios);
    alinearNotas(abrir, flujo.laterales, cadena, fases, entradas, id);
  }
  const acumulada = { left: 0, right: 0 };
  const cuerpos = cadena.map(({ principal }, i) => {
    const lateral = flujo.laterales[i], reserva = flujo.bandas[i].reserva;
    acumulada[lateral.lado] += lateral.reserva;
    if (!reserva || (Math.abs(reserva.izquierda - acumulada.left) <= 0.1
        && Math.abs(reserva.derecha - acumulada.right) <= 0.1)) return principal;
    const cuerpo = caja('banda-flotante', CAJA_DE_BANDA);
    estilo(cuerpo, `width:${flujo.ancho - reserva.izquierda - reserva.derecha}pt!important;`
      + `margin-left:${reserva.izquierda - acumulada.left}pt!important`);
    arbolHtml.appendChild(principal, cuerpo);
    return cuerpo;
  });
  for (let i = cadena.length - 1; i >= 0; i--) {
    const { texto, inicioTexto } = flujo.bandas[i];
    colocar(tramos.slice(desde, desde + texto.length), cuerpos[i], inicioTexto);
    desde += texto.length;
  }
  return { cadena, cuerpos, previos: cajaDePrevios && { caja: cajaDePrevios, fases }, entradas, continuaciones, separadores, fuera };
}

function espacioDisponible(flotante: Elemento, id: string, { abrir, alto, margen }: Paginacion): number | undefined {
  const padre = flotante.parentNode, altoUtil = alto - 2 * margen;
  if (!padre) return;
  const marca = marcaDeBanda(id);
  arbolHtml.insertBefore(padre, marca, flotante);
  let documento: DocumentoMuPdf | undefined;
  try {
    documento = abrir(alto);
    const posicion = documento.resolveLinkDestination('#' + id);
    if (posicion.page >= 0 && Number.isFinite(posicion.y)) return altoUtil - Math.max(0, posicion.y);
  } finally {
    documento?.destroy();
    arbolHtml.detachNode(marca);
  }
  return undefined;
}

function llevarResto(origen: Elemento, destino: Elemento, corte: CorteDeFlotante,
                     bloques: Elemento[], parrafos: Map<Elemento, ParrafoDeTablaHtml>,
                     origenes: Map<Elemento, Elemento>, separadores: Map<Elemento, string>): Elemento[] {
  const { bloque, punto, posicion, justificar } = corte;
  const indice = origen.childNodes.indexOf(bloque);
  let primero = bloque;
  if (punto && posicion !== undefined) {
    const resto = segundoTramo(bloque, punto, posicion, separadores);
    cortarDecoracion(bloque, resto);
    if (justificar) estilo(bloque, 'text-align-last:justify!important');
    arbolHtml.appendChild(destino, resto);
    const parrafo = parrafos.get(bloque);
    if (parrafo) parrafos.set(resto, { ...parrafo, inicio: 0 });
    origenes.set(resto, origenes.get(bloque) ?? bloque);
    primero = resto;
  }
  for (const hijo of origen.childNodes.slice(indice + (punto ? 1 : 0))) {
    arbolHtml.detachNode(hijo);
    arbolHtml.appendChild(destino, hijo);
  }
  return [primero, ...bloques.slice(bloques.indexOf(bloque) + 1)];
}

type FinDeFlotante = { contenedor: Elemento; fin: number };
type NotaEnPagina = FinDeFlotante & {
  nota: NotaFlotanteHtml;
  columna: number;
  entrada: EntradaFlotante;
  bloques: Elemento[];
  propio: boolean;
};

function prefijoRestante(primero: (FaseInicial | undefined)[], cortes: (CorteDeFlotante | undefined)[], espacio: number,
                         parrafos: Map<Elemento, ParrafoDeTablaHtml>, origenes: Map<Elemento, Elemento>,
                         separadores: Map<Elemento, string>): (FaseInicial | undefined)[] {
  return primero.map((fase, i) => {
    const corte = cortes[i];
    if (!fase || !corte) return;
    const cajaNueva = caja('banda-flotante', CAJA_DE_BANDA);
    let hueco = fase.hueco;
    if (hueco?.caja === corte.bloque) {
      const previo = Math.max(0, espacio - corte.altura);
      estilo(hueco.caja, `height:${previo}pt!important`);
      const resto = Math.max(0, hueco.altura - previo);
      hueco = resto > 0.1 ? { altura: resto, caja: caja('banda-flotante', `${CAJA_DE_BANDA};height:${resto}pt!important`) } : undefined;
      if (hueco) arbolHtml.appendChild(cajaNueva, hueco.caja);
    } else {
      llevarResto(fase.caja, cajaNueva, corte, fase.caja.childNodes.filter(arbolHtml.isElementNode), parrafos, origenes, separadores);
    }
    return { caja: cajaNueva, ocupantes: fase.ocupantes, hueco };
  });
}

function colocarPrefijo(fases: (FaseInicial | undefined)[], cadena: Banda[], laterales: LateralFlotanteHtml[],
                        ancho: number): BandaCompuesta['previos'] {
  if (!fases.some(Boolean)) return;
  const cajaDePrevios = caja('banda-flotante', CAJA_DE_BANDA);
  const acumulada = { left: 0, right: 0 };
  const posiciones = new Map<number, { lado: LateralFlotanteHtml['lado']; fin: number }>();
  for (const lateral of laterales) {
    for (const nota of notasDe(lateral)) {
      const reserva = nota.indice === lateral.indice ? lateral.reservaDeNota ?? nota.reserva : nota.reserva;
      posiciones.set(nota.indice, { lado: lateral.lado, fin: acumulada[lateral.lado] + reserva });
    }
    acumulada[lateral.lado] += lateral.reserva;
  }
  for (const fase of fases) {
    if (!fase) continue;
    const reserva = { left: 0, right: 0 };
    for (const indice of fase.ocupantes) {
      const posicion = posiciones.get(indice);
      if (posicion) reserva[posicion.lado] = Math.max(reserva[posicion.lado], posicion.fin);
    }
    estilo(fase.caja, `width:${ancho - reserva.left - reserva.right}pt!important;`
      + `margin-left:${reserva.left - acumulada.left}pt!important`);
    arbolHtml.appendChild(cajaDePrevios, fase.caja);
  }
  arbolHtml.appendChild(cadena.at(-1)!.principal, cajaDePrevios);
  return { caja: cajaDePrevios, fases };
}

function partirNota({ propio, contenedor, bloques, entrada }: NotaEnPagina, corte: CorteDeFlotante,
                    entera: boolean, parrafos: Map<Elemento, ParrafoDeTablaHtml>, origenes: Map<Elemento, Elemento>,
                    separadores: Map<Elemento, string>) {
  if (entera) {
    if (entrada.espera) arbolHtml.detachNode(entrada.espera);
    if (entrada.caja !== entrada.nodo) arbolHtml.detachNode(entrada.caja);
    arbolHtml.detachNode(entrada.nodo);
    return { nodo: entrada.nodo, bloques };
  }
  const destino = propio ? arbolHtml.createElement(contenedor.tagName, contenedor.namespaceURI,
    contenedor.attrs.filter(a => a.name !== 'id').map(a => ({ ...a }))) : caja('div');
  if (propio) cortarDecoracion(contenedor, destino);
  const restantes = llevarResto(contenedor, destino, corte, bloques, parrafos, origenes, separadores);
  if (!propio) arbolHtml.detachNode(restantes[0]);
  return { nodo: propio ? destino : restantes[0], bloques: restantes };
}

function ampliarUltimasLineas(abrir: Paginacion['abrir'], contenedor: Elemento, anteriores: Elemento[],
                             posteriores: Elemento[], proximo: Elemento, destino: Elemento | undefined,
                             parrafos: Map<Elemento, ParrafoDeTablaHtml>, origenes: Map<Elemento, Elemento>,
                             separadores: Map<Elemento, string>, lateral: FinDeFlotante, id: string): void {
  const anterior = anteriores.at(-1), estiloAnterior = anterior && parrafos.get(anterior);
  if (!anterior || !estiloAnterior || (!posteriores.length && !destino)
      || (origenes.get(anterior) ?? anterior) !== origenes.get(proximo)) return;
  const espacio = espacioHastaFinDelFlotante(abrir, contenedor, lateral.contenedor, lateral.fin, id + '-limite');
  // La última línea conserva su anchura si su comienzo aún coincide con el flotante.
  const tolerancia = Math.max(0, estiloAnterior.interlineado - 0.5);
  if (espacio === undefined || espacio + tolerancia >= -0.1) return;
  const altura = espacioHastaFinDelFlotante(abrir, contenedor, lateral.contenedor, lateral.fin, id + '-origen', anterior);
  if (altura === undefined) return;
  const reglas = new Map([[anterior, { ...estiloAnterior, huerfanas: 1, viudas: 1 }]]);
  const limite = altura + tolerancia;
  const corte = limite > 0.1
    ? medirCortesDeBanda(abrir, contenedor, [{ contenedor, bloques: [anterior] }], reglas, limite, id, anterior)?.[0]
    : { bloque: anterior };
  if (!corte) return;
  let cola: Elemento;
  if ('punto' in corte && corte.punto) {
    cola = llevarResto(contenedor, caja('div'), corte, [anterior], parrafos, origenes, separadores)[0];
  } else {
    cola = anterior;
    arbolHtml.detachNode(anterior);
    anteriores.pop();
  }
  const bloque = posteriores[0];
  if (!bloque && destino) {
    arbolHtml.appendChild(destino, cola);
    posteriores.push(cola);
    return;
  }
  const primerHijo = bloque.childNodes[0];
  const reponer = (hijo: Hijo) => {
    if (primerHijo) arbolHtml.insertBefore(bloque, hijo, primerHijo);
    else arbolHtml.appendChild(bloque, hijo);
  };
  for (const hijo of [...cola.childNodes]) {
    arbolHtml.detachNode(hijo);
    reponer(hijo);
  }
  const salto = separadores.get(bloque);
  if (salto) reponer(arbolHtml.createTextNode(salto));
  const separador = separadores.get(cola);
  if (separador) separadores.set(bloque, separador);
  else separadores.delete(bloque);
}

function prolongarTextoEntreFlotantes(abrir: Paginacion['abrir'], contenedor: Elemento,
                                      anteriores: Elemento[], posteriores: Elemento[], parrafos: Map<Elemento, ParrafoDeTablaHtml>,
                                      origenes: Map<Elemento, Elemento>, separadores: Map<Elemento, string>,
                                      lateral: FinDeFlotante, id: string): void {
  const anterior = anteriores.at(-1), bloque = posteriores[0], padre = bloque?.parentNode;
  if (!anterior || !bloque || !padre || (origenes.get(anterior) ?? anterior) !== origenes.get(bloque)) return;
  const espacio = espacioHastaFinDelFlotante(abrir, contenedor, lateral.contenedor, lateral.fin, id + '-limite');
  if (espacio === undefined || espacio <= 0.1) return;
  const siguiente = padre.childNodes[padre.childNodes.indexOf(bloque) + 1];
  arbolHtml.detachNode(bloque);
  arbolHtml.appendChild(contenedor, bloque);
  const estilo = parrafos.get(bloque);
  const reglas = estilo ? new Map([[bloque, { ...estilo, huerfanas: 1, viudas: 1 }]]) : new Map();
  const cortes = medirCortesDeBanda(abrir, contenedor, [{ contenedor, bloques: [bloque] }], reglas, espacio, id, bloque);
  const corte = cortes?.[0];
  if (cortes && (!corte || corte.punto)) {
    anteriores.push(bloque);
    if (!corte) {
      posteriores.shift();
      return;
    }
    const temporal = caja('div');
    posteriores[0] = llevarResto(contenedor, temporal, corte, [bloque], parrafos, origenes, separadores)[0];
  } else arbolHtml.detachNode(bloque);
  const resto = posteriores[0];
  if (resto.parentNode) arbolHtml.detachNode(resto);
  if (siguiente) arbolHtml.insertBefore(padre, resto, siguiente);
  else arbolHtml.appendChild(padre, resto);
}

function ampliarBloquesTrasLaNota(abrir: Paginacion['abrir'], contenedor: Elemento, bloques: Elemento[],
                                   posteriores: Elemento[], exterior: Elemento, destino: Elemento | undefined,
                                   lateral: FinDeFlotante, id: string, anclas?: Orden): void {
  const primero = bloques[0], padre = destino ?? exterior.parentNode;
  if (!primero || !padre) return;
  const sobra = espacioHastaFinDelFlotante(abrir, contenedor, lateral.contenedor, lateral.fin, id + '-fin');
  if (sobra === undefined || sobra >= -0.1) return;
  const limite = espacioHastaFinDelFlotante(abrir, contenedor, lateral.contenedor, lateral.fin, id + '-inicio', primero);
  if (limite === undefined) return;
  const corte = medirCortesDeBanda(abrir, contenedor, [{ contenedor, bloques }], new Map(), limite, id, primero)?.[0];
  if (!corte) return;
  const desde = bloques.indexOf(corte.bloque) + (corte.altura < limite - 0.1 ? 1 : 0);
  const siguientes = bloques.splice(desde);
  if (!siguientes.length) return;
  const referencia = posteriores[0] ?? (destino ? undefined : padre.childNodes[padre.childNodes.indexOf(exterior) + 1]);
  for (const bloque of siguientes) {
    arbolHtml.detachNode(bloque);
    if (referencia) arbolHtml.insertBefore(padre, bloque, referencia);
    else arbolHtml.appendChild(padre, bloque);
    if (!destino) anclas?.delete(bloque);
  }
  posteriores.unshift(...siguientes);
}

function fragmentarBanda(elementos: Elemento[], flujo: FlujoFlotanteHtml, primeraBanda: BandaCompuesta,
                         { abrir, alto, margen }: Paginacion, espacio: number, id: string, anclas?: Orden): void {
  const fragmentacion = flujo.fragmentacion, padre = primeraBanda.cadena[0].tabla.parentNode;
  if (!fragmentacion || !padre) return;
  const columnas = new Map(fragmentacion.laterales.map(columna => [columna.indice, columna]));
  let laterales = flujo.laterales;
  let notas: NotaEnPagina[] = laterales.flatMap((lateral, i) => notasDe(lateral).map(nota => {
    const columna = columnas.get(nota.indice)!, entrada = primeraBanda.entradas.get(nota.indice)!;
    const bloques = columna.bloques.map(indice => elementos[indice]);
    const propio = !bloques.includes(entrada.nodo);
    const contenedor = propio ? entrada.nodo : entrada.nodo.parentNode as Elemento;
    return { nota, columna: i, entrada, contenedor, bloques, propio, fin: columna.fin };
  }));
  if (notas.some(({ contenedor, bloques }) => bloques.some(bloque => bloque.parentNode !== contenedor))) return;
  const textoEn = (celda: Elemento, tabla?: Elemento) => celda.childNodes
    .filter(arbolHtml.isElementNode)
    .filter(nodo => nodo.tagName !== 'marca-flotante' && nodo !== tabla && nodo !== primeraBanda.previos?.caja);
  let grupos = primeraBanda.cuerpos.map((cuerpo, i) => textoEn(cuerpo, primeraBanda.cadena[i + 1]?.tabla));
  const fuera = primeraBanda.fuera;
  const separadores = primeraBanda.separadores;
  const parrafos = new Map(fragmentacion.parrafos.map(parrafo => [elementos[parrafo.indice], parrafo]));
  const origenes = new Map<Elemento, Elemento>();
  for (const [original, continuaciones] of primeraBanda.continuaciones) {
    const base = parrafos.get(original);
    if (!base) continue;
    for (const [i, elemento] of [original, ...continuaciones].entries()) {
      const continua = i < continuaciones.length;
      if (i > 0) origenes.set(elemento, original);
      // Al recuperar ancho el párrafo ya tiene al menos una línea en su siguiente tramo.
      parrafos.set(elemento, { ...base, inicio: i === 0 ? base.inicio : 0, fin: continua ? 0 : base.fin,
        viudas: continua ? Math.max(1, base.viudas - 1) : base.viudas });
    }
  }
  let banda = primeraBanda, disponible = espacio;
  const altoUtil = alto - 2 * margen;
  for (let n = 1; n < 1000 && notas.some(({ nota }) => nota.altura > disponible + 0.1); n++) {
    const idResto = `${id}-resto-${n}`;
    const fases = banda.previos?.fases ?? [];
    const comienzos = fases.flatMap((fase, i) => fase
      ? [{ fase: i, contenedor: fase.caja, bloques: textoEn(fase.caja) }] : []);
    const cortes = medirCortesDeBanda(abrir, banda.cadena[0].primera, [
      ...notas, ...comienzos, ...grupos.map((bloques, i) => ({ contenedor: banda.cuerpos[i], bloques })),
    ], parrafos, disponible, idResto);
    if (!cortes) return;
    const pendientes = notas.flatMap((estado, i) => {
      const corte = cortes[i];
      if (!corte) return [];
      return [{ estado, corte, entera: corte.bloque === estado.bloques[0] && !corte.punto }];
    });
    if (!pendientes.length || pendientes.some(({ estado, corte, entera }) =>
      entera ? !estado.nota.arranque : corte.altura <= 0.1)) return;
    const cortesPrevios: (CorteDeFlotante | undefined)[] = [];
    for (const [i, comienzo] of comienzos.entries()) cortesPrevios[comienzo.fase] = cortes[notas.length + i];
    const hayTextoPrevio = comienzos.some(({ fase, bloques }) => {
      const corte = cortesPrevios[fase];
      return bloques.length && (!corte || corte.bloque !== bloques[0] || corte.punto);
    });
    if (pendientes.length === notas.length && pendientes.every(({ entera }) => entera) && !hayTextoPrevio) return;

    const previos = prefijoRestante(fases, cortesPrevios, disponible, parrafos, origenes, separadores);
    const columnasPendientes = new Map<number, typeof pendientes>();
    for (const pendiente of pendientes) {
      const i = pendiente.estado.columna, anteriores = columnasPendientes.get(i) ?? [];
      anteriores.push(pendiente);
      columnasPendientes.set(i, anteriores);
    }
    const indices = [...columnasPendientes.keys()];
    const restantes = [...columnasPendientes.values()].map(columna => columna.map(({ estado, corte, entera }): NotaFlotanteHtml => {
      const { nota } = estado, arranque = entera ? nota.arranque : undefined;
      const comienzo = arranque && previos[arranque.fase]
        ? { fase: arranque.fase, altura: Math.max(0, arranque.altura - disponible) } : undefined;
      const altura = Math.max(0, nota.altura - (entera ? arranque?.altura ?? corte.altura : corte.altura));
      return { indice: nota.indice, reserva: nota.reserva, altura: altura + (comienzo?.altura ?? 0), arranque: comienzo };
    }));
    laterales = restantes.map((columna, i) => {
      const nota = columna.at(-1)!;
      return { ...nota, lado: laterales[indices[i]].lado, anteriores: columna.length > 1 ? columna.slice(0, -1) : undefined };
    });
    const cadena = componerBandas(flujo.ancho, laterales), resto = cadena[0];
    const entradas = new Map<number, EntradaFlotante>();
    for (const vieja of banda.cadena) estilo(vieja.margen, 'height:0!important');
    notas = [...columnasPendientes.values()].flatMap((columna, i) => {
      estilo(cadena[i].margen, 'height:0!important');
      return columna.map(({ estado, corte, entera }, j) => {
        const { nodo, bloques } = partirNota(estado, corte, entera, parrafos, origenes, separadores);
        const nota = restantes[i][j], entrada = colocarNota(nodo, cadena[i], laterales[i], nota);
        entradas.set(nota.indice, entrada);
        const contenedor = estado.propio ? nodo : nodo.parentNode as Elemento;
        return { ...estado, nota, entrada, columna: i, contenedor, bloques };
      });
    });
    const prefijo = colocarPrefijo(previos, cadena, laterales, flujo.ancho);
    const siguientes = cadena.map((): Elemento[] => []);
    let destino = cadena.length - 1;
    for (let i = grupos.length - 1; i >= 0; i--) {
      while (destino > 0 && indices[destino] > i) destino--;
      const corte = cortes[cortes.length - grupos.length + i];
      if (corte) siguientes[destino] = siguientes[destino].concat(llevarResto(banda.cuerpos[i],
        cadena[destino].principal, corte, grupos[i], parrafos, origenes, separadores));
    }
    grupos = siguientes;
    const siguiente = padre.childNodes[padre.childNodes.indexOf(banda.cadena[0].tabla) + 1], salto = separadorDePagina('always');
    if (siguiente) {
      arbolHtml.insertBefore(padre, salto, siguiente);
      arbolHtml.insertBefore(padre, resto.tabla, siguiente);
    } else {
      arbolHtml.appendChild(padre, salto);
      arbolHtml.appendChild(padre, resto.tabla);
    }
    if (prefijo) alinearNotas(abrir, laterales, cadena, prefijo.fases, entradas, idResto);
    const fines = laterales.map((_, i) => notas.filter(nota => nota.columna === i).at(-1)!);
    const limites = fines.map((lateral, i) => fines.slice(i + 1)
      .reduce((a, b) => a.nota.altura >= b.nota.altura ? a : b, lateral));
    for (let i = cadena.length - 1; i >= 0; i--) {
      const posteriores = i === 0 ? fuera : grupos[i - 1];
      const proximo = i === 0 ? fuera[0]
        : posteriores[0] ?? grupos.slice(0, i - 1).reverse().find(grupo => grupo.length)?.[0] ?? fuera[0];
      if (limites[i].nota.altura > altoUtil + 0.1) continue;
      if (proximo) ampliarUltimasLineas(abrir, cadena[i].principal, grupos[i], posteriores, proximo,
        cadena[i - 1]?.principal, parrafos, origenes, separadores, limites[i], `${idResto}-amplio-${i}`);
      if (grupos[i].length > 1) ampliarBloquesTrasLaNota(abrir, cadena[i].principal, grupos[i], posteriores,
        resto.tabla, cadena[i - 1]?.principal, limites[i], `${idResto}-bloque-${i}`, anclas);
    }
    let posteriores = fuera;
    for (let i = 0; i < cadena.length; i++) {
      if (i > 0) prolongarTextoEntreFlotantes(abrir, cadena[i].principal, grupos[i], posteriores,
        parrafos, origenes, separadores, limites[i], `${idResto}-estrecho-${i}`);
      if (grupos[i].length) posteriores = grupos[i];
    }
    if (anclas) {
      const inicio = marcaDeBanda(idResto), primero = resto.primera.childNodes[0];
      if (primero) arbolHtml.insertBefore(resto.primera, inicio, primero);
      else arbolHtml.appendChild(resto.primera, inicio);
      for (const grupo of grupos) for (const hijo of grupo) anclas.set(hijo, { uri: '#' + idResto, abre: false });
      for (const fase of previos) {
        if (fase) for (const hijo of textoEn(fase.caja)) anclas.set(hijo, { uri: '#' + idResto, abre: false });
      }
      for (const { entrada } of notas) anclas.set(entrada.nodo, { uri: '#' + idResto, abre: false });
    }
    banda = { cadena, cuerpos: cadena.map(({ principal }) => principal), previos: prefijo, entradas,
      continuaciones: banda.continuaciones, separadores, fuera };
    disponible = altoUtil;
  }
}

function adaptarBanda(elementos: Elemento[], flujo: FlujoFlotanteHtml, paginacion: Paginacion,
                       id: string, anclas?: Orden): boolean {
  const flotante = elementos[flujo.indice];
  const espacio = flujo.reubicaciones || flujo.fragmentacion ? espacioDisponible(flotante, id, paginacion) : undefined;
  const altoUtil = paginacion.alto - 2 * paginacion.margen;
  const reubicacion = espacio === undefined ? undefined : flujo.reubicaciones?.find(({ alturaPrevia, alturaSiguiente, resto }) =>
    alturaPrevia <= espacio + 0.5 && alturaSiguiente > espacio + 0.5
    && resto.laterales.every(({ altura }) => altura <= altoUtil));
  if (reubicacion) {
    const { previo, resto } = reubicacion;
    const tabla = adaptarFlujo(elementos, resto, id + '-continuacion', paginacion.abrir, anclas)?.cadena[0].tabla;
    if (tabla?.parentNode) {
      adaptarFlujo(elementos, previo, id, paginacion.abrir, anclas);
      arbolHtml.insertBefore(tabla.parentNode, separadorDePagina('always'), tabla);
      return true;
    }
  }
  const banda = adaptarFlujo(elementos, flujo, id, paginacion.abrir, anclas);
  if (banda && espacio !== undefined && espacio > 0.5
      && flujo.laterales.some(({ altura }) => altura > espacio + 0.5)) {
    fragmentarBanda(elementos, flujo, banda, paginacion, espacio, id, anclas);
  }
  return !!banda;
}

/** Espera a que se paginen las tablas anteriores antes de medir la cabida de cada flotante. */
export function prepararPaginacionDeFlotantes(raiz: Nodo, elementos: Elemento[], flujos: FlujoFlotanteHtml[],
                                              marcarInicio: boolean, paginacion: Paginacion) {
  const orden: Orden = new Map();
  const anclas = marcarInicio ? orden : undefined;
  const prefijo = `flotante-${crypto.randomUUID()}`;
  const porInicio = new Map(flujos.map((flujo, indice) => [elementos[flujo.indice], indice + 1]));
  const porTabla = new Map<Elemento, number>();
  const pendientes = [raiz];
  let vistos = 0, siguiente = 0;
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if (arbolHtml.isElementNode(nodo)) {
      vistos = porInicio.get(nodo) ?? vistos;
      if (nodo.tagName === 'table') porTabla.set(nodo, vistos);
    }
    if ('childNodes' in nodo) for (let i = nodo.childNodes.length - 1; i >= 0; i--) pendientes.push(nodo.childNodes[i]);
  }
  return {
    orden,
    hasta(antesDe?: Elemento, bloques?: (hasta: Elemento) => boolean): boolean {
      const limite = antesDe ? porTabla.get(antesDe) ?? siguiente : flujos.length;
      let modificado = false;
      for (; siguiente < limite; siguiente++) {
        const flujo = flujos[siguiente], flotante = elementos[flujo.indice];
        if (bloques?.(flotante)) modificado = true;
        if (adaptarBanda(elementos, flujo, paginacion, `${prefijo}-${flujo.indice}`, anclas)) modificado = true;
      }
      return modificado;
    },
  };
}
