import type * as MuPDF from 'mupdf';
import { proyectarCuadro, proyectarPunto, rectDeCuadro } from './marca';
import type { CuadroOblicuo } from './tachados-pdf';
import { ErrorMotor } from './tipos';

export interface Renglon {
  texto: string;
  cajas: (MuPDF.Rect | null)[];
  cuadros?: (MuPDF.Quad | null)[];
  direccion: MuPDF.Point;
  origen: MuPDF.Point;
}

function renglones(text: MuPDF.StructuredText) {
  const lineas: Renglon[] = [];
  let linea: Renglon;
  let espacio = false;
  let tieneImagen = false;
  let anterior: { posicion: number; medida: number } | undefined;
  text.walk({
    beginLine: (_rect, _modo, direccion) => {
      linea = { texto: '', cajas: [], direccion, origen: [0, 0] };
      if (Math.abs(direccion[0]) >= 0.0001 && Math.abs(direccion[1]) >= 0.0001) linea.cuadros = [];
      espacio = false;
      anterior = undefined;
    },
    onChar: (caracter, origen, _fuente, _tamano, quad) => {
      // White_Space más los separadores que reconoce str.isspace de Python.
      if (/^[\p{White_Space}\x1c-\x1f]+$/u.test(caracter)) {
        espacio = linea.texto.length > 0;
        return;
      }
      const [x0, y0, x1, y1, x2, y2, x3, y3] = quad;
      const rect: MuPDF.Rect = [
        Math.min(x0, x1, x2, x3), Math.min(y0, y1, y2, y3),
        Math.max(x0, x1, x2, x3), Math.max(y0, y1, y2, y3),
      ];
      // El extractor junta dos textos impresos en el mismo sitio con tamaños
      // distintos, y dos DNI seguidos sin separar no se reconocen como ninguno.
      // De derecha a izquierda se retrocede una letra cada vez: no cuenta.
      const posicion = origen[0] * linea.direccion[0] + origen[1] * linea.direccion[1];
      if (anterior && linea.texto && anterior.posicion - posicion > 2 * anterior.medida) espacio = true;
      anterior = { posicion, medida: rect[2] - rect[0] + rect[3] - rect[1] };
      if (espacio) {
        linea.texto += ' ';
        linea.cajas.push(null);
        linea.cuadros?.push(null);
        espacio = false;
      }
      if (!linea.texto) linea.origen = origen;
      linea.texto += caracter;
      for (let i = 0; i < caracter.length; i++) {
        linea.cajas.push(rect);
        linea.cuadros?.push(quad);
      }
    },
    endLine: () => { if (linea.texto) lineas.push(linea); },
    onImageBlock: (_caja, _matriz, imagen) => {
      tieneImagen = true;
      imagen.destroy();
    },
  });
  return { lineas, tieneImagen };
}


export function capas(pagina: MuPDF.PDFPage, imagenes = false) {
  const semantica = pagina.toStructuredText(imagenes ? 'preserve-images' : '');
  let literal: MuPDF.StructuredText | undefined;
  try {
    literal = pagina.toStructuredText('ignore-actualtext');
    const { lineas, tieneImagen } = renglones(semantica);
    const literales = semantica.asText() === literal.asText() ? undefined : renglones(literal).lineas;
    return { lineas, literales, tieneImagen };
  } finally { semantica.destroy(); literal?.destroy(); }
}

function claveRenglon(linea: Renglon): string {
  return [...linea.origen, ...linea.direccion].map(valor => Math.round(valor * 1000)).join(',');
}

export type Ancla = [semantica: number, literal: number];

export function anclasDeRenglon(semantica: Renglon, literal: Renglon): Ancla[] {
  const indices = new Map<string, number>();
  const anclas: Ancla[] = [];
  literal.cajas.forEach((caja, i) => { if (caja) indices.set(literal.texto[i] + ' ' + caja.join(','), i); });
  let anterior = -1;
  semantica.cajas.forEach((caja, i) => {
    if (!caja) return;
    const otro = indices.get(semantica.texto[i] + ' ' + caja.join(','));
    if (otro !== undefined && otro > anterior) {
      anterior = otro;
      anclas.push([i, otro]);
    }
  });
  return anclas;
}


export function alinear(lineas: Renglon[], literales: Renglon[]) {
  type Par = { linea: Renglon; desde: number };
  const porOrigen = new Map<string, Par>();
  const porCaja = new Map<string, Par>();
  for (const linea of literales) {
    porOrigen.set(claveRenglon(linea), { linea, desde: 0 });
    linea.cajas.forEach((caja, desde) => {
      if (!caja) return;
      const clave = caja.join(',');
      if (!porCaja.has(clave)) porCaja.set(clave, { linea, desde });
    });
  }
  const pares = lineas.map(linea => porOrigen.get(claveRenglon(linea)) ?? porCaja.get(linea.cajas[0]?.join(',') ?? ''));
  const proximos = new Map<Renglon, number>();
  const hasta = new Map<number, number>();
  // Una alternativa más corta puede partir el renglón semántico. La línea
  // siguiente acota dónde termina la sustitución en el renglón dibujado.
  for (let i = pares.length - 1; i >= 0; i--) {
    const par = pares[i];
    if (!par) continue;
    hasta.set(i, proximos.get(par.linea) ?? par.linea.cajas.length);
    proximos.set(par.linea, par.desde);
  }
  return { pares, hasta };
}

export const ERROR_TACHADO = 'No se ha podido eliminar todo el texto de la zona tachada. No se ha guardado la copia.';
type Intervalo = [inicio: number, fin: number];
interface RenglonMarcado {
  texto: string;
  cajas: (MuPDF.Rect | null)[];
  intervalos: Intervalo[];
  imprecisa: boolean;
}

function intersectan(a: MuPDF.Rect, b: MuPDF.Rect): boolean {
  return Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 0.0001
    && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 0.0001;
}

function intervalos(indices: Set<number>): Intervalo[] {
  const salida: Intervalo[] = [];
  for (const i of [...indices].sort((a, b) => a - b)) {
    const ultimo = salida.at(-1);
    if (ultimo?.[1] === i) ultimo[1] = i + 1;
    else salida.push([i, i + 1]);
  }
  return salida;
}

type SeleccionOblicua = { angulo: number; caja: MuPDF.Rect; giro: MuPDF.Matrix; rect: MuPDF.Rect };

function envolvente(cajas: Renglon['cajas']): MuPDF.Rect {
  const rect: MuPDF.Rect = [Infinity, Infinity, -Infinity, -Infinity];
  for (const caja of cajas) {
    if (!caja) continue;
    rect[0] = Math.min(rect[0], caja[0]);
    rect[1] = Math.min(rect[1], caja[1]);
    rect[2] = Math.max(rect[2], caja[2]);
    rect[3] = Math.max(rect[3], caja[3]);
  }
  return rect;
}

function seleccion(linea: Renglon, rects: MuPDF.Rect[], oblicuas: SeleccionOblicua[]): Set<number> {
  const cajaLinea = envolvente(linea.cajas);
  const candidatas = rects.filter(rect => intersectan(cajaLinea, rect));
  const angulo = Math.atan2(linea.direccion[1], linea.direccion[0]) * 180 / Math.PI;
  const inclinadas = oblicuas.filter(zona => intersectan(cajaLinea, zona.caja)
    && Math.abs((angulo - zona.angulo + 540) % 360 - 180) < 0.01);
  const elegidos = new Set<number>();
  if (!candidatas.length && !inclinadas.length) return elegidos;
  let ultimo = -1;
  linea.cajas.forEach((caja, i) => {
    if (!caja) return;
    if (candidatas.some(rect => intersectan(caja, rect)) || inclinadas.some(({ giro, rect: [a, b, c, d] }) => {
      const [x, y] = proyectarPunto([(caja[0] + caja[2]) / 2, (caja[1] + caja[3]) / 2], giro);
      return a <= x && x < c && b <= y && y < d;
    })) {
      elegidos.add(i);
      if (ultimo >= 0) for (let j = ultimo + 1; j < i; j++) elegidos.add(j);
      ultimo = i;
    } else ultimo = -1;
  });
  return elegidos;
}

function* apariciones(texto: string, fragmento: string): Generator<number> {
  for (let i = texto.indexOf(fragmento); i >= 0; i = texto.indexOf(fragmento, i + 1)) yield i;
}

function aparicionPorPosicion(semantica: Renglon, literal: Renglon, posiciones: number[], fragmento: string,
                             inicio: number, desde: number, hasta: number): number[] {
  const longitud = fragmento.length;
  const zona = envolvente(literal.cajas.slice(inicio, inicio + longitud));
  const cercanas = posiciones.map(i => ({ i, caja: envolvente(semantica.cajas.slice(i, i + longitud)) }))
    .filter(({ caja }) => intersectan(zona, caja));
  if (cercanas.length !== 1) return [];
  const [{ i, caja }] = cercanas;
  // La asociación debe ser única en ambas capas de la línea.
  const originales = [...apariciones(literal.texto.slice(desde, hasta), fragmento)].map(p => p + desde);
  if (originales.length !== posiciones.length) return [];
  const solapadas = originales.filter(p => intersectan(caja, envolvente(literal.cajas.slice(p, p + longitud))));
  return solapadas.length === 1 && solapadas[0] === inicio ? [i] : [];
}

function seleccionSemantica(
  linea: Renglon, contraparte: Renglon, indices: Set<number>, desde: number, hasta: number,
) {
  const elegidos = new Set([...indices].filter(i => desde <= i && i < hasta));
  if (!elegidos.size || linea.texto === contraparte.texto) return { elegidos, imprecisa: false };
  if (contraparte.cajas.slice(desde, hasta).every((caja, i) => !caja || elegidos.has(desde + i))) {
    return { elegidos: new Set(linea.cajas.keys()), imprecisa: false };
  }

  const anclas = anclasDeRenglon(linea, contraparte);
  const partes = new Set<number>();
  let imprecisa = false;
  for (const [inicio, fin] of intervalos(elegidos)) {
    const fragmento = contraparte.texto.slice(inicio, fin).trim();
    if (!fragmento) continue;
    const parejas = anclas.filter(([, j]) => inicio <= j && j < fin);
    let posiciones = [...apariciones(linea.texto, fragmento)];
    if (posiciones.length > 1) {
      posiciones = parejas.length
        ? posiciones.filter(p => parejas.some(([i]) => p <= i && i < p + fragmento.length))
        : aparicionPorPosicion(linea, contraparte, posiciones, fragmento, inicio, desde, hasta);
    }
    if (posiciones.length === 1) {
      for (let i = posiciones[0]; i < posiciones[0] + fragmento.length; i++) partes.add(i);
    } else {
      parejas.forEach(([i]) => partes.add(i));
      imprecisa ||= fragmento.replace(/[\p{White_Space}\x1c-\x1f]/gu, '').length > parejas.length;
    }
  }
  return { elegidos: partes, imprecisa };
}

function sinIntervalos(texto: string, quitar: Intervalo[]): string {
  const partes: string[] = [];
  let desde = 0;
  for (const [inicio, fin] of quitar) {
    partes.push(texto.slice(desde, inicio));
    desde = fin;
  }
  partes.push(texto.slice(desde));
  return partes.join('');
}

export function textoCompacto(texto: string): { texto: string; indices: number[] } {
  const partes: string[] = [];
  const indices: number[] = [];
  for (const palabra of texto.matchAll(/[^\p{White_Space}\x1c-\x1f]+/gu)) {
    partes.push(palabra[0]);
    for (let i = palabra.index; i < palabra.index + palabra[0].length; i++) indices.push(i);
  }
  return { texto: partes.join(''), indices };
}

type RenglonCompacto = RenglonMarcado & { compacto: ReturnType<typeof textoCompacto> };

function posicionCompacta(indices: number[], posicion: number, desde: number, hasta: number): number {
  while (desde < hasta) {
    const medio = Math.floor((desde + hasta) / 2);
    if (indices[medio] < posicion) desde = medio + 1;
    else hasta = medio;
  }
  return desde;
}

function recortesPorAparicion(semanticas: RenglonCompacto[], original: string) {
  // La extracción puede insertar espacios dentro de una palabra de ActualText.
  const { texto: normalizado, indices: posiciones } = textoCompacto(original);
  const salida: { caja: MuPDF.Rect | null; recortes: Intervalo[] }[] = [];
  if (!normalizado) return salida;
  for (const linea of semanticas) {
    const { texto, indices } = linea.compacto;
    for (const inicio of apariciones(texto, normalizado)) {
      const fin = inicio + normalizado.length;
      if (linea.imprecisa) throw new ErrorMotor(422, ERROR_TACHADO);
      const recortes: Intervalo[] = [];
      for (const [a, b] of linea.intervalos) {
        const primero = posicionCompacta(indices, a, inicio, fin);
        const ultimo = posicionCompacta(indices, b, primero, fin);
        if (primero < ultimo) recortes.push([posiciones[primero - inicio], posiciones[ultimo - inicio - 1] + 1]);
      }
      salida.push({ caja: linea.cajas[indices[inicio]], recortes });
    }
  }
  return salida;
}

function recortarAlternativa(semanticas: RenglonCompacto[], original: string): string | undefined {
  const apariciones = recortesPorAparicion(semanticas, original);
  const tramos = apariciones[0]?.recortes;
  if (apariciones.some(({ recortes }) => JSON.stringify(recortes) !== JSON.stringify(tramos)))
    throw new ErrorMotor(422, ERROR_TACHADO);
  return tramos?.length ? sinIntervalos(original, tramos) : undefined;
}

function comprobarCapa(antes: RenglonMarcado[], despues: Renglon[]): void {
  const fragmentos = new Set(antes.flatMap(linea => linea.intervalos.map(([a, b]) =>
    linea.texto.slice(a, b).replaceAll(' ', ''))));
  // El hueco que deja un tachado puede partir una etiqueta en varios renglones.
  const conservados = antes.map(linea => sinIntervalos(linea.texto, linea.intervalos)).join('').replaceAll(' ', '');
  const actual = despues.map(linea => linea.texto).join('').replaceAll(' ', '');
  function contar(texto: string, dato: string): number {
    let total = 0;
    for (let i = texto.indexOf(dato); i >= 0; i = texto.indexOf(dato, i + dato.length)) total++;
    return total;
  }
  for (const dato of fragmentos) {
    if (dato && contar(actual, dato) > contar(conservados, dato)) throw new ErrorMotor(422, ERROR_TACHADO);
  }
}

export function planificarTachado(pagina: MuPDF.PDFPage, rects: MuPDF.Rect[], cuadros: CuadroOblicuo[] = []) {
  const oblicuas = cuadros.map(({ cuadro, angulo }): SeleccionOblicua => {
    const rad = angulo * Math.PI / 180;
    const cos = Math.cos(rad), sen = Math.sin(rad);
    const giro: MuPDF.Matrix = [cos, -sen, sen, cos, 0, 0];
    return { angulo, caja: rectDeCuadro(cuadro), giro, rect: rectDeCuadro(proyectarCuadro(cuadro, giro)) };
  });
  const { lineas, literales } = capas(pagina);
  const dibujadas = literales ?? lineas;
  const elegidas = new Map(dibujadas.map(linea => [linea, seleccion(linea, rects, oblicuas)]));
  const literal = dibujadas.map(linea => ({
    texto: linea.texto, cajas: linea.cajas, intervalos: intervalos(elegidas.get(linea)!), imprecisa: false,
  }));
  let semantico = literal;
  if (literales) {
    const { pares, hasta } = alinear(lineas, literales);
    semantico = lineas.map((linea, i) => {
      const par = pares[i];
      const marcada = par
        ? seleccionSemantica(linea, par.linea, elegidas.get(par.linea)!, par.desde, hasta.get(i)!)
        : { elegidos: seleccion(linea, rects, oblicuas), imprecisa: false };
      return { texto: linea.texto, cajas: linea.cajas, intervalos: intervalos(marcada.elegidos), imprecisa: marcada.imprecisa };
    });
  }
  let compactas: RenglonCompacto[] | undefined;
  const capaCompacta = () => compactas ??= semantico.map(linea => ({ ...linea, compacto: textoCompacto(linea.texto) }));
  return {
    recortar: (original: string) => recortarAlternativa(capaCompacta(), original),
    variantes(original: string) {
      const apariciones = recortesPorAparicion(capaCompacta(), original);
      const cambios = new Map(apariciones.map(({ caja, recortes }) =>
        [caja?.join(','), recortes.length ? sinIntervalos(original, recortes) : undefined]));
      return !cambios.has(undefined) && cambios.size === apariciones.length && new Set(cambios.values()).size > 1
        ? cambios as Map<string, string | undefined> : undefined;
    },
    comprobar: (resultado: MuPDF.PDFPage) => {
      const despues = capas(resultado);
      comprobarCapa(semantico, despues.lineas);
      comprobarCapa(literal, despues.literales ?? despues.lineas);
    },
  };
}
