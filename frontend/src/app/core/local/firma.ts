import type * as MuPDF from 'mupdf';
import { MAXIMO_PIXELES_IMAGEN } from './catalogo';
import { codificarImagen, formatoImagen } from './formatos-imagen';
import { liberarLienzo, lienzoDeEntrada, lienzoImagenCompleta, miniatura, redondear, tipoOriginal } from './imagenes';
import { abrirPdf, base, guardarPdf } from './pdf';
import { estampar, numerosPdf } from './marca';
import { ErrorMotor, type EntradaMotor, type IndiceHeic, type OpcionesMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

const PPP_FIRMA = 300;
const LADO_MAXIMO_ESTAMPA = 16_384;
const RAMPA_FONDO = 30;
const LADO_VISTA = 700;

type Colocacion = { x: number; y: number; ancho: number; giro: number };

function cajaRotada(ancho: number, alto: number, giro: number): [number, number] {
  const normalizado = ((-giro % 360) + 360) % 360;
  if (normalizado === 90 || normalizado === 270) return [alto, ancho];
  if (normalizado === 0 || normalizado === 180) return [ancho, alto];
  const angulo = -normalizado * Math.PI / 180;
  const coseno = Number(Math.cos(angulo).toFixed(15)), seno = Number(Math.sin(angulo).toFixed(15));
  const cx = ancho / 2, cy = alto / 2;
  const dx = coseno * -cx + seno * -cy + cx;
  const dy = -seno * -cx + coseno * -cy + cy;
  const esquinas = [[0, 0], [ancho, 0], [ancho, alto], [0, alto]];
  const xs = esquinas.map(([x, y]) => coseno * x + seno * y + dx);
  const ys = esquinas.map(([x, y]) => -seno * x + coseno * y + dy);
  return [Math.ceil(Math.max(...xs)) - Math.floor(Math.min(...xs)),
    Math.ceil(Math.max(...ys)) - Math.floor(Math.min(...ys))];
}

function dimensionesEstampa(anchoIdeal: number, altoIdeal: number, giro: number) {
  const medidas = (ancho: number, alto: number) => {
    const [anchoCaja, altoCaja] = cajaRotada(ancho, alto, giro);
    return { ancho, alto, anchoCaja, altoCaja };
  };
  const cabe = ({ anchoCaja, altoCaja }: ReturnType<typeof medidas>) =>
    anchoCaja <= LADO_MAXIMO_ESTAMPA && altoCaja <= LADO_MAXIMO_ESTAMPA
      && anchoCaja * altoCaja <= MAXIMO_PIXELES_IMAGEN;
  const ideal = medidas(anchoIdeal, altoIdeal);
  if (cabe(ideal)) return ideal;
  const lado = Math.max(anchoIdeal, altoIdeal);
  let inferior = 1, superior = Math.min(lado, LADO_MAXIMO_ESTAMPA * 2);
  let resultado = medidas(1, 1);
  while (inferior <= superior) {
    const medio = Math.floor((inferior + superior) / 2);
    const escala = medio / lado;
    const candidato = medidas(Math.max(1, redondear(anchoIdeal * escala)), Math.max(1, redondear(altoIdeal * escala)));
    if (cabe(candidato)) {
      resultado = candidato;
      inferior = medio + 1;
    } else superior = medio - 1;
  }
  return resultado;
}

function numero(opciones: OpcionesMotor, clave: string, defecto: number, min: number, max: number, entero = false): number {
  const valor = opciones[clave] === undefined ? defecto : opciones[clave];
  const aceptado = typeof valor === 'number' || typeof valor === 'boolean'
    || (typeof valor === 'string' && valor.trim() && (!entero || /^[+-]?\d+$/.test(valor.trim())));
  const convertido = aceptado ? Number(valor) : NaN;
  if (!Number.isFinite(convertido)) throw new ErrorMotor(400, `El valor de «${clave}» no es un número.`);
  return Math.min(max, Math.max(min, entero ? Math.trunc(convertido) : convertido));
}

function casilla(opciones: OpcionesMotor, clave: string, defecto: boolean): boolean {
  const valor = opciones[clave] === undefined ? defecto : opciones[clave];
  if (typeof valor !== 'boolean') throw new ErrorMotor(400, `El valor de «${clave}» debe ser verdadero o falso.`);
  return valor;
}

export async function prepararFirma(m: typeof MuPDF, entrada: EntradaMotor, quitar: boolean,
                                    umbral: number, preparada?: EntradaMotor | null): Promise<OffscreenCanvas> {
  if (!Number.isInteger(umbral) || umbral < 200 || umbral > 255) {
    throw new ErrorMotor(400, 'El umbral debe estar entre 200 y 255.');
  }
  const canvas = preparada === undefined ? await lienzoDeEntrada(m, entrada) : await lienzoImagenCompleta(m, entrada, preparada);
  const { width, height } = canvas;
  let imagen: ImageData;
  try { imagen = canvas.getContext('2d')!.getImageData(0, 0, width, height); }
  finally { liberarLienzo(canvas); }
  const pixeles = imagen.data;
  const mascara = Uint8Array.from({ length: 256 }, (_, gris) =>
    redondear(Math.max(0, Math.min(255, 255 * (umbral - gris) / RAMPA_FONDO))));
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (quitar) {
        const gris = (pixeles[i] * 19595 + pixeles[i + 1] * 38470 + pixeles[i + 2] * 7471 + 32768) >> 16;
        pixeles[i + 3] = Math.floor(pixeles[i + 3] * mascara[gris] / 255);
      }
      if (pixeles[i + 3]) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
  }
  if (x1 - x0 < 1 || y1 - y0 < 1) {
    throw new ErrorMotor(422, 'Al quitar el fondo no ha quedado nada de la firma. Prueba a bajar el umbral.');
  }
  const salida = new OffscreenCanvas(x1 - x0 + 1, y1 - y0 + 1);
  salida.getContext('2d')!.putImageData(imagen, -x0, -y0);
  return salida;
}

async function previsualizar(m: typeof MuPDF, entrada: EntradaMotor, preparada: EntradaMotor | null): Promise<ResultadoMotor> {
  const original = await lienzoImagenCompleta(m, entrada, preparada);
  let fondo = original;
  try {
    fondo = miniatura(original, LADO_VISTA);
    if (fondo !== original) liberarLienzo(original);
    return { archivos: [{ name: 'documento.png', blob: await fondo.convertToBlob({ type: 'image/png' }) }] };
  } finally { liberarLienzo(fondo); }
}

async function firmarPdf(m: typeof MuPDF, entrada: EntradaMotor, firma: OffscreenCanvas,
                        colocacion: Colocacion, pagina: number, todas: boolean): Promise<EntradaMotor> {
  const doc = await abrirPdf(m, entrada);
  try {
    const total = doc.countPages();
    if (!todas && pagina > total) throw new ErrorMotor(400, `El PDF tiene ${total} páginas y has pedido la ${pagina}.`);
    const indices = todas ? Array.from({ length: total }, (_, n) => n) : [pagina - 1];
    const referencia = doc.loadPage(indices[0]);
    const [izquierda, , derecha] = referencia.getBounds();
    referencia.destroy();
    const anchoIdeal = Math.max(1, redondear((derecha - izquierda) * colocacion.ancho * (PPP_FIRMA / 72)));
    const altoIdeal = Math.max(1, redondear(anchoIdeal * (firma.height / firma.width)));
    const { ancho, alto, anchoCaja, altoCaja } = dimensionesEstampa(anchoIdeal, altoIdeal, colocacion.giro);
    const estampa = new OffscreenCanvas(anchoCaja, altoCaja);
    let png: Blob;
    try {
      const ctx = estampa.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.translate(anchoCaja / 2, altoCaja / 2);
      ctx.rotate(colocacion.giro * Math.PI / 180);
      ctx.drawImage(firma, -ancho / 2, -alto / 2, ancho, alto);
      png = await estampa.convertToBlob({ type: 'image/png' });
    } finally { liberarLienzo(estampa); }
    const imagen = new m.Image(await png.arrayBuffer());
    try {
      const recurso = doc.addImage(imagen);
      try {
        for (const n of indices) {
          const page = doc.loadPage(n);
          const [x0, y0, x1, y1] = page.getBounds();
          page.destroy();
          const referencia = (x1 - x0) * colocacion.ancho;
          const w = referencia * anchoCaja / ancho, h = referencia * altoCaja / ancho;
          const cx = x0 + colocacion.x * (x1 - x0), cy = y0 + colocacion.y * (y1 - y0);
          const caja = numerosPdf([w, 0, 0, -h, cx - w / 2, cy + h / 2]);
          estampar(m, doc, n, `q ${caja} cm /Im Do Q`, { XObject: { Im: recurso } });
        }
      } finally { recurso.destroy(); }
    } finally { imagen.destroy(); }
    return { name: `${base(entrada.name)}-firmado.pdf`, blob: guardarPdf(doc) };
  } finally { doc.destroy(); }
}

async function firmarImagen(m: typeof MuPDF, entrada: EntradaMotor, preparada: EntradaMotor | null, firma: OffscreenCanvas,
                            colocacion: Colocacion): Promise<EntradaMotor> {
  const destino = await lienzoImagenCompleta(m, entrada, preparada);
  try {
    const ctx = destino.getContext('2d')!;
    const ancho = Math.max(1, redondear(destino.width * colocacion.ancho));
    const alto = Math.max(1, redondear(ancho * firma.height / firma.width));
    const [anchoCaja, altoCaja] = cajaRotada(ancho, alto, colocacion.giro);
    const x = redondear(colocacion.x * destino.width - anchoCaja / 2) + anchoCaja / 2;
    const y = redondear(colocacion.y * destino.height - altoCaja / 2) + altoCaja / 2;
    ctx.translate(x, y);
    ctx.rotate(colocacion.giro * Math.PI / 180);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(firma, -ancho / 2, -alto / 2, ancho, alto);
    ctx.resetTransform();
    const original = entrada.origen?.name ?? entrada.name;
    const formatoOriginal = formatoImagen(tipoOriginal(original));
    const formato = formatoOriginal ?? formatoImagen('PNG')!;
    const extension = formatoOriginal ? original.slice(original.lastIndexOf('.')).toLowerCase() : formato.extension;
    return { name: `${base(original)}-firmado${extension}`, blob: await codificarImagen(destino, formato, 95) };
  } finally { liberarLienzo(destino); }
}

export async function firmarLocal(m: typeof MuPDF, peticion: PeticionMotor,
                                  avance: (hechos: number, total: number) => void,
                                  solicitarHeic: (indice: IndiceHeic) => Promise<EntradaMotor | null>): Promise<ResultadoMotor> {
  const { opciones, archivos, indicesHeic } = peticion;
  const entrada = archivos[0];
  if (peticion.slug === 'firmar/previsualizar') {
    if (!entrada || /\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, 'Selecciona una imagen.');
    return previsualizar(m, entrada, indicesHeic?.includes(0) ? await solicitarHeic(0) : entrada);
  }
  const firma = peticion.recursos?.['firma_id'];
  if (!firma || /\.pdf$/i.test(firma.name)) throw new ErrorMotor(400, 'Sube o dibuja una firma en formato de imagen.');
  const canvas = await prepararFirma(m, firma, casilla(opciones, 'quitar_fondo', true),
    numero(opciones, 'umbral', 240, 200, 255, true), indicesHeic?.includes('firma_id') ? await solicitarHeic('firma_id') : firma);
  try {
    if (peticion.slug === 'firmar/preparar') {
      return { archivos: [{ name: 'firma.png', blob: await canvas.convertToBlob({ type: 'image/png' }) }] };
    }
    if (!entrada) throw new ErrorMotor(400, 'Selecciona un documento.');
    const colocacion = {
      x: numero(opciones, 'x', .5, 0, 1), y: numero(opciones, 'y', .8, 0, 1),
      ancho: numero(opciones, 'ancho', .25, .05, 1), giro: numero(opciones, 'rotacion', 0, -180, 180),
    };
    const todas = casilla(opciones, 'todas', false);
    const archivo = /\.pdf$/i.test(entrada.name)
      ? await firmarPdf(m, entrada, canvas, colocacion, numero(opciones, 'pagina', 1, 1, 100000, true), todas)
      : await firmarImagen(m, entrada, indicesHeic?.includes(0) ? await solicitarHeic(0) : entrada, canvas, colocacion);
    avance(1, 1);
    return { archivos: [archivo] };
  } finally { liberarLienzo(canvas); }
}
