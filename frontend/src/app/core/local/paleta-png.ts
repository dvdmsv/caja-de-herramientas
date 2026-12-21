import { Zlib, zlibSync } from 'fflate';

type Color = [number, number, number];

interface Muestra {
  indice: number;
  rgb: Color;
  cantidad: number;
}

interface Grupo {
  muestras: Muestra[];
  canal: number;
  prioridad: number;
  cantidad: number;
}

export const UMBRAL_PALETA_PNG = 60;
const FIRMA_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export interface FranjaRaster {
  filas: number;
  paso: number;
  datos: Uint8ClampedArray;
}

function escritorPng(ancho: number, alto: number, color: number, nivel: 6 | 9, ppp?: number, profundidad = 8) {
  const bloques: BlobPart[] = [FIRMA_PNG, cabeceraPng(ancho, alto, color, profundidad)];
  if (ppp !== undefined) {
    const resolucion = new Uint8Array(9);
    const vista = new DataView(resolucion.buffer);
    const pixelesPorMetro = Math.round(ppp / .0254);
    vista.setUint32(0, pixelesPorMetro);
    vista.setUint32(4, pixelesPorMetro);
    resolucion[8] = 1;
    bloques.push(bloquePng('pHYs', resolucion));
  }
  const comprimir = new Zlib({ level: nivel }, bloque => {
    if (bloque.length) bloques.push(new Blob([bloquePng('IDAT', bloque)]));
  });
  return {
    escribir: (datos: Uint8Array) => comprimir.push(datos),
    terminar: () => {
      comprimir.push(new Uint8Array(), true);
      bloques.push(bloquePng('IEND', new Uint8Array()));
      return new Blob(bloques, { type: 'image/png' });
    },
  };
}

/** Reserva las dimensiones intrínsecas de una imagen HTML sin generar un lienzo RGBA. */
export function pngDePosicion(ancho: number, alto: number, ppp: number): Blob {
  const png = escritorPng(ancho, alto, 0, 6, ppp, 1);
  const paso = Math.ceil(ancho / 8) + 1;
  const filas = Math.max(1, Math.min(alto, Math.floor(65536 / paso)));
  const franja = new Uint8Array(filas * paso);
  for (let y = 0; y < alto; y += filas) png.escribir(franja.subarray(0, Math.min(filas, alto - y) * paso));
  return png.terminar();
}

export function pngPorFranjas(ancho: number, alto: number, ppp: number, franjas: Iterable<FranjaRaster>,
                             canales: 3 | 4 = 3): Blob {
  const png = escritorPng(ancho, alto, canales === 3 ? 2 : 6, 6, ppp);
  const longitud = ancho * canales, pasoPng = longitud + 1;
  for (const { filas, datos, paso } of franjas) {
    const filtrada = new Uint8Array(pasoPng * filas);
    for (let fila = 0; fila < filas; fila++) {
      const entrada = fila * paso, salida = fila * pasoPng;
      // Filtro Sub. Guarda la diferencia con el canal del píxel anterior.
      filtrada[salida] = 1;
      if (canales === 3) {
        filtrada.set(datos.subarray(entrada, entrada + 3), salida + 1);
        for (let x = 3; x < longitud; x++) filtrada[salida + 1 + x] = datos[entrada + x] - datos[entrada + x - 3];
      } else {
        // MuPDF premultiplica los canales por el alfa, mientras PNG guarda RGBA recto.
        let r = 0, g = 0, b = 0, a = 0;
        for (let x = 0; x < longitud; x += 4) {
          const i = entrada + x, j = salida + 1 + x;
          const alfa = datos[i + 3], factor = alfa ? 255 / alfa : 0;
          const rojo = Math.round(datos[i] * factor), verde = Math.round(datos[i + 1] * factor);
          const azul = Math.round(datos[i + 2] * factor);
          filtrada[j] = rojo - r;
          filtrada[j + 1] = verde - g;
          filtrada[j + 2] = azul - b;
          filtrada[j + 3] = alfa - a;
          r = rojo; g = verde; b = azul; a = alfa;
        }
      }
    }
    png.escribir(filtrada);
  }
  return png.terminar();
}

function mismoContenido(actual: Uint8Array, anterior: Uint8Array): boolean {
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== anterior[i]) return false;
  }
  return true;
}

function paeth(izquierda: number, arriba: number, diagonal: number): number {
  const a = Math.abs(arriba - diagonal);
  const b = Math.abs(izquierda - diagonal);
  const c = Math.abs(izquierda + arriba - 2 * diagonal);
  if (a <= b && a <= c) return izquierda;
  return b <= c ? arriba : diagonal;
}

/** PNG sin pérdida a partir de RGBA recto, como el de ImageData. */
export function pngDesdeRgba(ancho: number, alto: number, franjas: Iterable<FranjaRaster>, canales: 1 | 3 | 4): Blob {
  const png = escritorPng(ancho, alto, canales === 1 ? 0 : canales === 3 ? 2 : 6, 9);
  const longitud = ancho * canales, pasoPng = longitud + 1;
  let actual = new Uint8Array(longitud), anterior = new Uint8Array(longitud);
  const filtros = Array.from({ length: 4 }, () => new Uint8Array(longitud));
  const costes = new Uint32Array(5);
  for (const { filas, datos, paso } of franjas) {
    const salida = new Uint8Array(filas * pasoPng);
    for (let fila = 0; fila < filas; fila++) {
      const entrada = fila * paso, inicio = fila * pasoPng;
      if (canales === 4) {
        actual.set(datos.subarray(entrada, entrada + longitud));
      } else {
        for (let x = 0; x < ancho; x++) {
          for (let c = 0; c < canales; c++) actual[x * canales + c] = datos[entrada + x * 4 + c];
        }
      }
      if (mismoContenido(actual, anterior)) {
        salida[inicio] = 2; // Up. Los residuos de una línea repetida son cero.
      } else {
        costes.fill(0);
        for (let i = 0; i < longitud; i++) {
          const v = actual[i], arriba = anterior[i];
          const izquierda = i < canales ? 0 : actual[i - canales];
          const diagonal = i < canales ? 0 : anterior[i - canales];
          filtros[0][i] = v - izquierda;
          filtros[1][i] = v - arriba;
          filtros[2][i] = v - ((izquierda + arriba) >> 1);
          filtros[3][i] = v - paeth(izquierda, arriba, diagonal);
          costes[0] += v < 128 ? v : 256 - v;
          for (let k = 0; k < filtros.length; k++) {
            const residuo = filtros[k][i];
            costes[k + 1] += residuo < 128 ? residuo : 256 - residuo;
          }
        }
        let elegido = 0;
        for (let k = 1; k < costes.length; k++) {
          if (costes[k] < costes[elegido]) elegido = k;
        }
        salida[inicio] = elegido;
        salida.set(elegido ? filtros[elegido - 1] : actual, inicio + 1);
      }
      const libre = anterior;
      anterior = actual;
      actual = libre;
    }
    png.escribir(salida);
  }
  return png.terminar();
}

function cabeceraPng(ancho: number, alto: number, color: number, profundidad = 8): Uint8Array<ArrayBuffer> {
  const cabecera = new Uint8Array(13);
  const vista = new DataView(cabecera.buffer);
  vista.setUint32(0, ancho);
  vista.setUint32(4, alto);
  cabecera.set([profundidad, color], 8);
  return bloquePng('IHDR', cabecera);
}

/** PNG indexado de hasta 256 colores. Conserva el alfa usando el codificador normal si hay transparencia. */
export function pngConPaleta({ width, height, data }: ImageData, calidad: number): Blob | null {
  const maximo = Math.max(16, Math.floor(256 * calidad / UMBRAL_PALETA_PNG));
  const exactos = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) return null;
    if (exactos.size <= maximo) {
      const rgb = colorDePixel(data, i);
      if (!exactos.has(rgb)) exactos.set(rgb, exactos.size);
    }
  }

  const paleta: number[] = [];
  const filas = new Uint8Array((width + 1) * height);
  if (exactos.size <= maximo) {
    for (const rgb of exactos.keys()) paleta.push(rgb >>> 16, (rgb >>> 8) & 255, rgb & 255);
    escribirIndices(data, width, filas, i => exactos.get(colorDePixel(data, i))!);
  } else {
    const grupos = reducirColores(histograma(data), maximo);
    const indices = new Uint8Array(32 ** 3);
    for (const [indice, grupo] of grupos.entries()) {
      const suma = [0, 0, 0];
      for (const muestra of grupo.muestras) {
        indices[muestra.indice] = indice;
        muestra.rgb.forEach((v, canal) => { suma[canal] += v * muestra.cantidad; });
      }
      paleta.push(...suma.map(v => Math.round(v / grupo.cantidad)));
    }
    escribirIndices(data, width, filas, i => indices[casilla(data, i)]);
  }

  return new Blob([
    FIRMA_PNG, cabeceraPng(width, height, 3), bloquePng('PLTE', Uint8Array.from(paleta)),
    bloquePng('IDAT', zlibSync(filas)), bloquePng('IEND', new Uint8Array()),
  ], { type: 'image/png' });
}

function colorDePixel(data: Uint8ClampedArray, i: number): number {
  return (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
}

function casilla(data: Uint8ClampedArray, i: number): number {
  return ((data[i] >>> 3) << 10) | ((data[i + 1] >>> 3) << 5) | (data[i + 2] >>> 3);
}

function histograma(data: Uint8ClampedArray): Muestra[] {
  const frecuencias = new Uint32Array(32 ** 3);
  const sumas = new Float64Array(frecuencias.length * 3);
  for (let i = 0; i < data.length; i += 4) {
    const indice = casilla(data, i);
    frecuencias[indice]++;
    sumas[3 * indice] += data[i];
    sumas[3 * indice + 1] += data[i + 1];
    sumas[3 * indice + 2] += data[i + 2];
  }
  const muestras: Muestra[] = [];
  for (const [indice, cantidad] of frecuencias.entries()) {
    if (cantidad) muestras.push({ indice, cantidad, rgb: [
      sumas[3 * indice] / cantidad, sumas[3 * indice + 1] / cantidad, sumas[3 * indice + 2] / cantidad,
    ] });
  }
  return muestras;
}

function agrupar(muestras: Muestra[]): Grupo {
  const minimo = [255, 255, 255], maximo = [0, 0, 0];
  let cantidad = 0;
  for (const muestra of muestras) {
    cantidad += muestra.cantidad;
    muestra.rgb.forEach((v, canal) => {
      minimo[canal] = Math.min(minimo[canal], v);
      maximo[canal] = Math.max(maximo[canal], v);
    });
  }
  const rangos = maximo.map((v, canal) => v - minimo[canal]);
  const rango = Math.max(...rangos);
  return { muestras, cantidad, canal: rangos.indexOf(rango), prioridad: rango * cantidad };
}

/** Corte por la mediana ponderado por la frecuencia de cada color. */
function reducirColores(muestras: Muestra[], maximo: number): Grupo[] {
  const grupos = [agrupar(muestras)];
  while (grupos.length < maximo) {
    const i = grupos.reduce((mejor, grupo, candidato) =>
      grupo.prioridad > grupos[mejor].prioridad ? candidato : mejor, 0);
    const grupo = grupos[i];
    if (!grupo.prioridad) break;
    const colores = grupo.muestras.sort((a, b) => a.rgb[grupo.canal] - b.rgb[grupo.canal]);
    let corte = 1, acumulado = colores[0].cantidad;
    while (corte < colores.length - 1 && acumulado < grupo.cantidad / 2) {
      acumulado += colores[corte++].cantidad;
    }
    grupos[i] = agrupar(colores.slice(0, corte));
    grupos.push(agrupar(colores.slice(corte)));
  }
  return grupos;
}

function escribirIndices(data: Uint8ClampedArray, ancho: number, filas: Uint8Array,
                         indice: (i: number) => number): void {
  let origen = 0;
  for (let fila = 0; origen < data.length; fila += ancho + 1) {
    // El primer byte de la fila indica que no se aplica un filtro PNG.
    for (let x = 1; x <= ancho; x++, origen += 4) filas[fila + x] = indice(origen);
  }
}

const TABLA_CRC = Uint32Array.from({ length: 256 }, (_, valor) => {
  for (let bit = 0; bit < 8; bit++) valor = (valor >>> 1) ^ (valor & 1 ? 0xedb88320 : 0);
  return valor;
});

function bloquePng(tipo: string, datos: Uint8Array): Uint8Array<ArrayBuffer> {
  const bloque = new Uint8Array(datos.length + 12);
  const vista = new DataView(bloque.buffer);
  vista.setUint32(0, datos.length);
  for (let i = 0; i < 4; i++) bloque[i + 4] = tipo.charCodeAt(i);
  bloque.set(datos, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < bloque.length - 4; i++) crc = (crc >>> 8) ^ TABLA_CRC[(crc ^ bloque[i]) & 255];
  vista.setUint32(bloque.length - 4, crc ^ 0xffffffff);
  return bloque;
}
