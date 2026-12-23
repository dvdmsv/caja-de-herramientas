import type { Element } from 'xml-js';
import { MAXIMO_PIXELES_IMAGEN } from './catalogo';
import { hijo } from './xml-office';

export interface GeometriaImagenOffice {
  margenes: readonly [number, number, number, number];
  giro: number;
  invertirX: boolean;
  invertirY: boolean;
  proporcion: number;
}

const UNIDADES_VML = new Map([['pt', 1], ['px', .75], ['in', 72], ['cm', 72 / 2.54], ['mm', 72 / 25.4], ['pc', 12]]);

function numero(dato: unknown): number {
  const valor = Number(dato);
  return Number.isFinite(valor) ? valor : 0;
}

function fraccion(dato: unknown): number {
  const valor = String(dato ?? '').trim();
  return valor.endsWith('%') ? numero(valor.slice(0, -1)) / 100 : numero(valor) / 100000;
}

export function geometriaImagenOffice(foto: Element | undefined): GeometriaImagenOffice | undefined {
  const recorte = hijo(hijo(foto, 'blipFill'), 'srcRect')?.attributes;
  const transformacion = hijo(hijo(foto, 'spPr'), 'xfrm');
  const margenes = [fraccion(recorte?.['l']), fraccion(recorte?.['t']),
    fraccion(recorte?.['r']), fraccion(recorte?.['b'])] as const;
  const giro = (numero(transformacion?.attributes?.['rot']) % 21600000 + 21600000) % 21600000 / 60000;
  const invertirX = ['1', 'true'].includes(String(transformacion?.attributes?.['flipH']));
  const invertirY = ['1', 'true'].includes(String(transformacion?.attributes?.['flipV']));
  if (!giro && !invertirX && !invertirY && !margenes.some(Boolean)) return;
  const medidas = hijo(transformacion, 'ext')?.attributes;
  const ancho = numero(medidas?.['cx']), alto = numero(medidas?.['cy']);
  return { margenes, giro, invertirX, invertirY, proporcion: ancho > 0 && alto > 0 ? ancho / alto : 0 };
}

function fraccionVml(dato: unknown): number {
  const valor = String(dato ?? '').trim().toLowerCase();
  if (valor.endsWith('f')) return numero(valor.slice(0, -1)) / 65536;
  if (valor.endsWith('%')) return numero(valor.slice(0, -1)) / 100;
  return numero(valor);
}

function medidaVml(dato: string): number {
  const medida = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(pt|px|in|cm|mm|pc)?$/.exec(dato);
  return medida ? numero(medida[1]) * (UNIDADES_VML.get(medida[2] ?? 'px') ?? 0) : 0;
}

export function geometriaImagenVml(imagen: Element, forma: Element | undefined): GeometriaImagenOffice | undefined {
  const estilos = new Map<string, string>();
  for (const estilo of String(forma?.attributes?.['style'] ?? '').split(';')) {
    const [clave, valor] = estilo.trim().toLowerCase().split(':', 2);
    if (valor !== undefined) estilos.set(clave.trim(), valor.trim());
  }
  const margenes = [fraccionVml(imagen.attributes?.['cropleft']), fraccionVml(imagen.attributes?.['croptop']),
    fraccionVml(imagen.attributes?.['cropright']), fraccionVml(imagen.attributes?.['cropbottom'])] as const;
  const rotacion = estilos.get('rotation') ?? '';
  const grados = rotacion.endsWith('fd') ? numero(rotacion.slice(0, -2)) / 65536 : numero(rotacion.replace(/deg$/, ''));
  const giro = (grados % 360 + 360) % 360;
  const flip = estilos.get('flip') ?? '';
  const invertirX = flip.includes('x'), invertirY = flip.includes('y');
  if (!giro && !invertirX && !invertirY && !margenes.some(Boolean)) return;
  const ancho = medidaVml(estilos.get('width') ?? ''), alto = medidaVml(estilos.get('height') ?? '');
  return { margenes, giro, invertirX, invertirY, proporcion: ancho > 0 && alto > 0 ? ancho / alto : 0 };
}

export async function transformarIlustracionOffice(imagen: Blob, geometria: GeometriaImagenOffice): Promise<Uint8Array<ArrayBuffer> | undefined> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(imagen); }
  catch { return; }
  try {
    const [izquierda, arriba, derecha, abajo] = geometria.margenes;
    const x = Math.round(izquierda * bitmap.width), y = Math.round(arriba * bitmap.height);
    const ancho = Math.round((1 - derecha) * bitmap.width) - x;
    const alto = Math.round((1 - abajo) * bitmap.height) - y;
    if (!Number.isSafeInteger(ancho) || !Number.isSafeInteger(alto) || ancho <= 0 || alto <= 0) return;
    const proporcion = geometria.proporcion || ancho / alto;
    const w = Math.max(1, Math.min(ancho, Math.round(alto * proporcion)));
    const h = Math.max(1, Math.min(alto, Math.round(ancho / proporcion)));
    const rad = geometria.giro * Math.PI / 180;
    const seno = Math.abs(Math.sin(rad)), coseno = Math.abs(Math.cos(rad));
    const cajaAncho = w * coseno + h * seno, cajaAlto = w * seno + h * coseno;
    const escala = Math.min(1, Math.sqrt(MAXIMO_PIXELES_IMAGEN / (Math.ceil(cajaAncho) * Math.ceil(cajaAlto))),
      MAXIMO_PIXELES_IMAGEN / Math.max(cajaAncho, cajaAlto));
    const salidaAncho = Math.max(1, Math.ceil(cajaAncho * escala - 1e-8));
    const salidaAlto = Math.max(1, Math.ceil(cajaAlto * escala - 1e-8));
    if (salidaAncho * salidaAlto > MAXIMO_PIXELES_IMAGEN) return;
    const canvas = new OffscreenCanvas(salidaAncho, salidaAlto);
    let recorte: ImageBitmap | undefined;
    try {
      const contexto = canvas.getContext('2d');
      if (!contexto) return;
      contexto.imageSmoothingQuality = 'high';
      contexto.translate(canvas.width / 2, canvas.height / 2);
      contexto.rotate(rad);
      contexto.scale((geometria.invertirX ? -1 : 1) * escala, (geometria.invertirY ? -1 : 1) * escala);
      const inicioX = Math.max(0, x), inicioY = Math.max(0, y);
      const visibleAncho = Math.min(bitmap.width, x + ancho) - inicioX;
      const visibleAlto = Math.min(bitmap.height, y + alto) - inicioY;
      if (visibleAncho > 0 && visibleAlto > 0) {
        if (visibleAncho !== bitmap.width || visibleAlto !== bitmap.height) {
          // Aísla el recorte para que el filtro no tome píxeles de la zona descartada al girar.
          try { recorte = await createImageBitmap(bitmap, inicioX, inicioY, visibleAncho, visibleAlto); }
          catch { return; }
        }
        contexto.drawImage(recorte ?? bitmap, (inicioX - x) * w / ancho - w / 2,
          (inicioY - y) * h / alto - h / 2, visibleAncho * w / ancho, visibleAlto * h / alto);
      }
      const png = await canvas.convertToBlob({ type: 'image/png' });
      return new Uint8Array(await png.arrayBuffer());
    } finally {
      recorte?.close();
      canvas.width = canvas.height = 0;
    }
  } finally {
    bitmap.close();
  }
}
