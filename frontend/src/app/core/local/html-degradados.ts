import type * as MuPDF from 'mupdf';
import { list } from 'postcss';
import { longitudCss, posicionCss } from './html-medidas-fondo';

type Color = [number, number, number, number];
type Parada = { color: Color; posicion?: string };
export interface DegradadoHtml {
  tipo: 'linear' | 'radial';
  repetir: boolean;
  opciones: string;
  paradas: Parada[];
  puntosMedios: Map<number, string>;
}

function colorCss(valor: string): Color | undefined {
  if (valor === 'transparent') return [0, 0, 0, 0];
  const rgb = /^rgba?\(\s*(\d*\.?\d+),\s*(\d*\.?\d+),\s*(\d*\.?\d+)(?:,\s*(\d*\.?\d+))?\s*\)$/.exec(valor);
  if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255, Number(rgb[4] ?? 1)];
  return undefined;
}

export function leerDegradado(valor: string): DegradadoHtml | undefined {
  const expresion = /^(repeating-)?(linear|radial)-gradient\(([\s\S]*)\)$/i.exec(valor);
  if (!expresion) return;
  const partes = list.comma(expresion[3]);
  const opciones = partes.length && !colorCss(list.space(partes[0])[0] ?? '') ? partes.shift()! : '';
  if (/\bin\s+(?!srgb\b)/i.test(opciones)) return;
  const paradas: Parada[] = [], puntosMedios = new Map<number, string>();
  for (const parte of partes) {
    const [primero, ...posiciones] = list.space(parte);
    const color = colorCss(primero);
    if (color && posiciones.length <= 2 && posiciones.every(p => longitudCss(p, 1) !== undefined)) {
      paradas.push({ color, posicion: posiciones[0] });
      if (posiciones[1]) paradas.push({ color, posicion: posiciones[1] });
    } else if (paradas.length && !posiciones.length && longitudCss(primero, 1) !== undefined) {
      puntosMedios.set(paradas.length - 1, primero);
    } else return;
  }
  if (paradas.length < 2) return;
  return { tipo: expresion[2].toLowerCase() === 'linear' ? 'linear' : 'radial', repetir: Boolean(expresion[1]), opciones, paradas, puntosMedios };
}

function direccionLineal(opciones: string, ancho: number, alto: number): [number, number] {
  const texto = opciones.replace(/\bin srgb\b/i, '').trim();
  if (texto.startsWith('to ')) {
    const x = texto.includes('right') ? 1 : texto.includes('left') ? -1 : 0;
    const y = texto.includes('bottom') ? 1 : texto.includes('top') ? -1 : 0;
    if (x && y) return [x * alto / Math.hypot(ancho, alto), y * ancho / Math.hypot(ancho, alto)];
    if (x || y) return [x, y];
  }
  const giro = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(deg|grad|rad|turn)$/.exec(texto);
  if (!giro) return [0, 1];
  const unidades: Record<string, number> = { deg: Math.PI / 180, grad: Math.PI / 200, rad: 1, turn: Math.PI * 2 };
  const angulo = Number(giro[1]) * unidades[giro[2]];
  return [Math.sin(angulo), -Math.cos(angulo)];
}

function centroRadial(posicion: string, ancho: number, alto: number): [number, number] {
  let [x = 'center', y = 'center'] = list.space(posicion);
  const lados = /^(left|right|top|bottom)(?:\s+([^ ]+))?\s+(left|right|top|bottom)(?:\s+([^ ]+))?$/.exec(posicion);
  if (lados) {
    x = `${lados[1]}${lados[2] ? ' ' + lados[2] : ''}`;
    y = `${lados[3]}${lados[4] ? ' ' + lados[4] : ''}`;
  }
  if (/^(top|bottom)\b/.test(x) || /^(left|right)\b/.test(y)) [x, y] = [y, x];
  return [posicionCss(x, ancho), posicionCss(y, alto)];
}

function radios(opciones: string, ancho: number, alto: number, x: number, y: number): [number, number] {
  const medidas = list.space(opciones).filter(v => v !== 'circle' && v !== 'ellipse');
  const [a, b] = [longitudCss(medidas[0] ?? '', ancho), longitudCss(medidas[1] ?? '', alto)];
  if (a !== undefined) return [a, b ?? a];
  const cerca = medidas[0]?.startsWith('closest');
  const lados = medidas[0]?.endsWith('side');
  const extremo = cerca ? Math.min : Math.max;
  const dx = extremo(Math.abs(x), Math.abs(ancho - x));
  const dy = extremo(Math.abs(y), Math.abs(alto - y));
  if (opciones.includes('circle')) {
    const radio = lados ? extremo(dx, dy) : Math.hypot(dx, dy);
    return [radio, radio];
  }
  const factor = lados ? 1 : Math.SQRT2;
  return [dx * factor, dy * factor];
}

function geometria(degradado: DegradadoHtml, ancho: number, alto: number) {
  if (degradado.tipo === 'linear') {
    const [dx, dy] = direccionLineal(degradado.opciones, ancho, alto);
    const largo = Math.abs(dx * ancho) + Math.abs(dy * alto);
    return { tipo: 2, largo, alcance: largo, transformar: '', coordenadas: [
      (ancho - dx * largo) / 2, (alto + dy * largo) / 2, (ancho + dx * largo) / 2, (alto - dy * largo) / 2,
    ] };
  }
  const [forma, posicion = ''] = degradado.opciones.replace(/\bin srgb\b/i, '').trim().split(/(?:^|\s)at\s+/i);
  const [x, y] = centroRadial(posicion, ancho, alto);
  const [rx, ry] = radios(forma, ancho, alto, x, y).map(n => Math.max(n, 0.001));
  const escala = ry / rx, cy = alto - y;
  const alcance = Math.hypot(Math.max(Math.abs(x), Math.abs(ancho - x)), Math.max(Math.abs(y), Math.abs(alto - y)) / escala);
  return { tipo: 3, largo: rx, alcance, coordenadas: [x, cy, 0, x, cy, alcance],
    transformar: escala === 1 ? '' : `1 0 0 ${escala.toFixed(7)} 0 ${(cy * (1 - escala)).toFixed(7)} cm\n` };
}

function posiciones(paradas: Parada[], largo: number): number[] {
  const ubicaciones = paradas.map(p => p.posicion ? longitudCss(p.posicion, largo) : undefined);
  ubicaciones[0] ??= 0;
  ubicaciones[ubicaciones.length - 1] ??= largo;
  let anterior = 0;
  for (let i = 1; i < ubicaciones.length; i++) {
    const siguiente = ubicaciones[i];
    if (siguiente === undefined) continue;
    const base = ubicaciones[anterior]!;
    const extremo = Math.max(siguiente, base);
    const intervalo = (extremo - base) / (i - anterior);
    for (let j = anterior + 1; j <= i; j++) ubicaciones[j] = base + (j - anterior) * intervalo;
    anterior = i;
  }
  return ubicaciones as number[];
}

function interpolar(a: Color, b: Color, factor: number): Color {
  const alfa = (1 - factor) * a[3] + factor * b[3];
  if (!alfa) return [0, 0, 0, 0];
  const canal = (i: 0 | 1 | 2) => ((1 - factor) * a[i] * a[3] + factor * b[i] * b[3]) / alfa;
  return [canal(0), canal(1), canal(2), alfa];
}

function promedio(colores: Color[], ubicaciones: number[]): Color {
  const distancia = ubicaciones.at(-1)! - ubicaciones[0];
  let resultado: Color = colores[0], peso = distancia ? 0 : 1;
  for (let i = 1; i < colores.length; i++) {
    const tramo = distancia ? ubicaciones[i] - ubicaciones[i - 1] : 1;
    if (!tramo) continue;
    const color = distancia ? interpolar(colores[i - 1], colores[i], 0.5) : colores[i];
    resultado = interpolar(resultado, color, tramo / (peso + tramo));
    peso += tramo;
  }
  return resultado;
}

function muestras(degradado: DegradadoHtml, largo: number, alcance: number): { rgb: Uint8Array; alfa?: Uint8Array } {
  const ubicaciones = posiciones(degradado.paradas, largo), colores = degradado.paradas.map(p => p.color);
  const inicio = ubicaciones[0], final = ubicaciones.at(-1)!, periodo = final - inicio;
  const media = degradado.repetir && periodo < 0.75 ? promedio(colores, ubicaciones) : undefined;
  const exponentes = ubicaciones.slice(1).map((fin, i) => {
    const punto = degradado.puntosMedios.get(i);
    const posicion = punto ? longitudCss(punto, largo) : undefined;
    if (posicion === undefined || posicion <= ubicaciones[i] || posicion >= fin) return 1;
    return Math.log(0.5) / Math.log((posicion - ubicaciones[i]) / (fin - ubicaciones[i]));
  });
  const n = 1024, rgb = new Uint8Array(3 * n), alfa = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let punto = alcance * i / (n - 1);
    if (degradado.repetir && !media) punto = inicio + ((punto - inicio) % periodo + periodo) % periodo;
    let color = media;
    if (!color) {
      let a = 0, b = ubicaciones.length;
      while (a < b) {
        const medio = (a + b) >>> 1;
        if (ubicaciones[medio] <= punto) a = medio + 1;
        else b = medio;
      }
      if (a === 0 || a === ubicaciones.length) color = colores[a === 0 ? 0 : a - 1];
      else {
        const fraccion = (punto - ubicaciones[a - 1]) / (ubicaciones[a] - ubicaciones[a - 1]);
        color = interpolar(colores[a - 1], colores[a], fraccion ** exponentes[a - 1]);
      }
    }
    for (let c = 0; c < 3; c++) rgb[3 * i + c] = Math.round(color[c] * 255);
    alfa[i] = Math.round(color[3] * 255);
  }
  return { rgb, alfa: alfa.some(a => a !== 255) ? alfa : undefined };
}

/** Una página auxiliar con sombreado PDF conserva el degradado y su transparencia como recursos vectoriales. */
export function abrirDegradado(m: typeof MuPDF, degradado: DegradadoHtml, ancho: number, alto: number): MuPDF.PDFDocument {
  const doc = new m.PDFDocument();
  const forma = geometria(degradado, ancho, alto);
  const { rgb, alfa } = muestras(degradado, forma.largo, forma.alcance);
  const recursos: Record<string, unknown> = {};
  const referencias: MuPDF.PDFObject[] = [];
  let listo = false;
  const sombreado = (canales: number, datos: Uint8Array) => {
    const funcion = doc.addStream(datos, { FunctionType: 0, BitsPerSample: 8, Domain: [0, 1],
      Range: Array.from({ length: 2 * canales }, (_, i) => i % 2), Size: [datos.length / canales] });
    const sombra = doc.addObject({ ShadingType: forma.tipo, ColorSpace: doc.newName(canales === 1 ? 'DeviceGray' : 'DeviceRGB'),
      Coords: forma.coordenadas, Function: funcion, Extend: [true, true] });
    referencias.push(funcion, sombra);
    return sombra;
  };
  try {
    const caja: MuPDF.Rect = [0, 0, ancho, alto];
    const comando = `${forma.transformar}/Grad sh`;
    recursos['Shading'] = { Grad: sombreado(3, rgb) };
    if (alfa) {
      const mascara = doc.addStream(comando, { Type: doc.newName('XObject'), Subtype: doc.newName('Form'), BBox: caja,
        Group: { S: doc.newName('Transparency'), CS: doc.newName('DeviceGray') }, Resources: { Shading: { Grad: sombreado(1, alfa) } } });
      const estado = doc.addObject({ Type: doc.newName('ExtGState'), SMask: { S: doc.newName('Luminosity'), G: mascara } });
      referencias.push(mascara, estado);
      recursos['ExtGState'] = { Opacidad: estado };
    }
    const pagina = doc.addPage(caja, 0, recursos, (alfa ? '/Opacidad gs\n' : '') + comando);
    referencias.push(pagina);
    doc.insertPage(-1, pagina);
    listo = true;
    return doc;
  } finally {
    referencias.forEach(ref => ref.destroy());
    if (!listo) doc.destroy();
  }
}
