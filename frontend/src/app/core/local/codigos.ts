import type * as MuPDF from 'mupdf';
import { formatToLabel, prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { abrirPdf } from './pdf';
import { MAXIMO_PIXELES, MAXIMO_PIXELES_IMAGEN } from './catalogo';
import { liberarLienzo, lienzo, lienzoImagenCompleta } from './imagenes';
import { comprobarPixeles } from './limites';
import { pngPorFranjas } from './paleta-png';
import { cajaRasterDePagina, franjasDePagina } from './raster-pdf';
import { ErrorMotor, type EntradaMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

const PPP = 150;
const MAXIMO_PAGINAS = 30;
const MAXIMO_CODIGOS = 100;
const LADO_PARA_REINTENTO = 1000;

export function configurarCodigos(wasm?: ArrayBuffer): void {
  prepareZXingModule({ overrides: wasm ? { wasmBinary: wasm } : {
    locateFile: () => new URL('/assets/zxing/zxing_reader.wasm', self.location.origin).href,
  } });
}
export function claseCodigo(texto: string): string {
  const t=texto.toUpperCase();
  if(t.startsWith('WIFI:'))return 'wifi';
  if(t.startsWith('BEGIN:VCARD')||t.startsWith('MECARD:'))return 'contacto';
  if(t.startsWith('MAILTO:'))return 'correo';
  if(t.startsWith('TEL:')||t.startsWith('SMSTO:'))return 'telefono';
  if(t.startsWith('HTTP://')||t.startsWith('HTTPS://'))return 'enlace';
  if(t.startsWith('BEGIN:VEVENT'))return 'evento';
  return 'texto';
}
export async function decodificar(bytes: Blob | Uint8Array | ImageData) {
  return (await readBarcodes(bytes, { maxNumberOfSymbols: MAXIMO_CODIGOS, tryHarder: true }))
    .filter(r => r.isValid && r.text).slice(0, MAXIMO_CODIGOS)
    .map(r => ({ formato: formatToLabel(r.format) ?? r.format, contenido: r.text, clase: claseCodigo(r.text) }));
}

function sinc(x: number): number {
  return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

function pesosAlDoble(longitud: number) {
  return Array.from({ length: longitud * 2 }, (_, indice) => {
    const centro = (indice + .5) / 2;
    const inicio = Math.max(0, Math.floor(centro - 3 + .5));
    const fin = Math.min(longitud, Math.floor(centro + 3 + .5));
    const pesos = Array.from({ length: fin - inicio }, (_, k) => {
      const distancia = inicio + k + .5 - centro;
      return sinc(distancia) * sinc(distancia / 3);
    });
    const suma = pesos.reduce((total, peso) => total + peso, 0);
    return { inicio, pesos: pesos.map(peso => peso / suma) };
  });
}

/** Dos pasos Lanczos de radio tres, como el reintento de Pillow. */
function ampliarAlDoble({ width, height, data }: ImageData): ImageData {
  const horizontal = pesosAlDoble(width), vertical = pesosAlDoble(height);
  const ancho = width * 2, alto = height * 2;
  const filas = new Uint8ClampedArray(ancho * height * 3);
  for (let y = 0; y < height; y++) {
    for (const [x, { inicio, pesos }] of horizontal.entries()) {
      for (let c = 0; c < 3; c++) {
        let valor = 0;
        for (let i = 0; i < pesos.length; i++) valor += pesos[i] * data[(y * width + inicio + i) * 4 + c];
        filas[(y * ancho + x) * 3 + c] = Math.round(valor);
      }
    }
  }
  const salida = new ImageData(ancho, alto);
  for (const [y, { inicio, pesos }] of vertical.entries()) {
    for (let x = 0; x < ancho; x++) {
      const destino = (y * ancho + x) * 4;
      for (let c = 0; c < 3; c++) {
        let valor = 0;
        for (let i = 0; i < pesos.length; i++) valor += pesos[i] * filas[((inicio + i) * ancho + x) * 3 + c];
        salida.data[destino + c] = Math.round(valor);
      }
      salida.data[destino + 3] = 255;
    }
  }
  return salida;
}

function leerPixeles(canvas: OffscreenCanvas): ImageData {
  const contexto = canvas.getContext('2d')!;
  // Sobre blanco: un QR de fondo transparente quedaba en negro sobre negro.
  contexto.globalCompositeOperation = 'destination-over';
  contexto.fillStyle = '#fff';
  contexto.fillRect(0, 0, canvas.width, canvas.height);
  try { return contexto.getImageData(0, 0, canvas.width, canvas.height); }
  finally { liberarLienzo(canvas); }
}

async function codigosDePagina(m: typeof MuPDF, pagina: MuPDF.PDFPage) {
  const escala = PPP / 72;
  const [x0, y0, x1, y1] = pagina.getBounds();
  comprobarPixeles((x1 - x0) * PPP / 72, (y1 - y0) * PPP / 72, MAXIMO_PIXELES_IMAGEN, 'La página');
  const matriz = m.Matrix.scale(Math.fround(escala), Math.fround(escala));
  const caja = cajaRasterDePagina(m, pagina, matriz);
  const [izquierda, arriba, derecha, abajo] = caja;
  const ancho = derecha - izquierda, alto = abajo - arriba;
  if (ancho <= 0 || alto <= 0) throw new ErrorMotor(422, 'No se puede rasterizar una página vacía.');
  if (ancho * alto > MAXIMO_PIXELES) {
    return decodificar(pngPorFranjas(ancho, alto, PPP, franjasDePagina(m, pagina, matriz, caja)));
  }

  const pix = pagina.toPixmap(matriz, m.ColorSpace.DeviceRGB, false);
  let png: Uint8Array<ArrayBuffer>;
  try { png = new Uint8Array(pix.asPNG()); }
  finally { pix.destroy(); }
  const leidos = await decodificar(png);
  if (leidos.length || Math.max(ancho, alto) >= LADO_PARA_REINTENTO) return leidos;
  return decodificar(ampliarAlDoble(leerPixeles(await lienzo(new Blob([png], { type: 'image/png' })))));
}

async function codigosDeImagen(canvas: OffscreenCanvas) {
  const datos = leerPixeles(canvas);
  const leidos = await decodificar(datos);
  return Math.max(datos.width, datos.height) < LADO_PARA_REINTENTO && !leidos.length
    ? decodificar(ampliarAlDoble(datos)) : leidos;
}

export async function leerCodigos(m: typeof MuPDF, peticion: PeticionMotor,
                                 avance: (hechos: number, total: number) => void,
                                 solicitarHeic: (indice: number) => Promise<EntradaMotor | null>): Promise<ResultadoMotor> {
  const { archivos, opciones, indicesHeic } = peticion;
  if (!archivos.length) throw new ErrorMotor(400, 'Selecciona una imagen o un PDF.');
  configurarCodigos();
  let presupuesto = MAXIMO_PAGINAS;
  const informes = [];
  for (const [i, entrada] of archivos.entries()) {
    const nombre = entrada.origen?.name ?? entrada.name;
    const codigos: { formato: string; contenido: string; clase: string; pagina?: number }[] = [];
    if (/\.pdf$/i.test(nombre)) {
      const doc = await abrirPdf(m, entrada);
      try {
        const paginas = doc.countPages();
        for (let n = 0; n < paginas && presupuesto > 0 && codigos.length < MAXIMO_CODIGOS; n++, presupuesto--) {
          const pagina = doc.loadPage(n);
          try {
            codigos.push(...(await codigosDePagina(m, pagina)).map(codigo => ({ ...codigo, pagina: n + 1 })));
          } finally { pagina.destroy(); }
        }
      } finally { doc.destroy(); }
    } else {
      const preparada = indicesHeic?.includes(i) ? await solicitarHeic(i) : entrada;
      codigos.push(...await codigosDeImagen(await lienzoImagenCompleta(m, entrada, preparada)));
    }
    informes.push({ id: opciones.file_ids?.[i], archivo: nombre, codigos: codigos.slice(0, MAXIMO_CODIGOS) });
    avance(i + 1, archivos.length);
  }
  return { archivos: [], datos: { informes } };
}
