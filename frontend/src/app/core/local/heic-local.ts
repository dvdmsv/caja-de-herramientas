import type { MainModule } from 'libheif-js/libheif-wasm/libheif.js';
import type * as MuPDF from 'mupdf';
import { comprobarPixeles } from './limites';
import { ErrorMotor } from './tipos';

interface PlanoHeic {
  id: MainModule['heif_channel']['heif_channel_interleaved'];
  data: Uint8Array<ArrayBuffer>;
  stride: number;
  width: number;
  height: number;
}

const MEMORIA_RETENIDA = 64 * 1024 * 1024;
let motor: Promise<MainModule> | undefined;

async function cargarMotor(): Promise<MainModule> {
  try {
    const url = new URL('/assets/heif/libheif-bundle.mjs', globalThis.location.origin).href;
    const { default: iniciar }: { default: () => Promise<MainModule> } = await import(/* @vite-ignore */ url);
    return await iniciar();
  } catch {
    throw new ErrorMotor(503, 'No se ha podido iniciar el decodificador HEIC local.');
  }
}

/** El perfil ICC de la foto. libheif lo entrega aparte y no lo aplica a los píxeles. */
function perfilIcc(heif: MainModule, foto: unknown): Uint8Array | undefined {
  const puntero = (foto as { $$?: { ptr?: number } }).$$?.ptr;
  if (!puntero) return undefined;
  const tamano = heif._heif_image_handle_get_raw_color_profile_size(puntero);
  // `rICC` y `prof` son perfiles; `nclx` son tres números y Flask tampoco los usa.
  const tipo = heif._heif_image_handle_get_color_profile_type(puntero);
  if (tamano < 128 || tamano > 4 * 1024 * 1024 || ![0x72494343, 0x70726f66].includes(tipo)) return undefined;
  // El primer argumento es donde C deja la estructura de error que devuelve.
  const memoria = heif._malloc(tamano + 16);
  if (!memoria) return undefined;
  try {
    heif._heif_image_handle_get_raw_color_profile(memoria, puntero, memoria + 16);
    if (heif.HEAP32[memoria >> 2] !== heif.heif_error_code.heif_error_Ok.value) return undefined;
    return heif.HEAPU8.slice(memoria + 16, memoria + 16 + tamano);
  } finally { heif._free(memoria); }
}

/**
 * Pasa a sRGB los colores de un RGBA, en el sitio. Las fotos de iPhone van en
 * Display P3 y sin esto salían apagadas. Por franjas, para no tener la foto
 * entera tres veces en memoria.
 */
export function convertirASrgb(m: typeof MuPDF, datos: Uint8ClampedArray, ancho: number, perfil: Uint8Array): void {
  let espacio: MuPDF.ColorSpace;
  try { espacio = new m.ColorSpace(perfil, 'perfil'); }
  catch { return; } // La foto sigue sirviendo aunque su perfil no se entienda.
  try {
    if (!espacio.isRGB()) return;
    const alto = datos.length / 4 / ancho, filas = Math.max(1, Math.floor(262144 / ancho));
    for (let inicio = 0; inicio < alto; inicio += filas) {
      const cuantas = Math.min(filas, alto - inicio);
      const franja = datos.subarray(inicio * ancho * 4, (inicio + cuantas) * ancho * 4);
      const origen = new m.Pixmap(espacio, [0, 0, ancho, cuantas], false);
      try {
        const paso = origen.getStride(), entrada = origen.getPixels();
        for (let y = 0, i = 0; y < cuantas; y++) {
          for (let j = y * paso, fin = j + ancho * 3; j < fin; i += 4, j += 3) {
            entrada[j] = franja[i]; entrada[j + 1] = franja[i + 1]; entrada[j + 2] = franja[i + 2];
          }
        }
        const destino = origen.convertToColorSpace(m.ColorSpace.DeviceRGB);
        try {
          const pasoFinal = destino.getStride(), salida = destino.getPixels();
          for (let y = 0, i = 0; y < cuantas; y++) {
            for (let j = y * pasoFinal, fin = j + ancho * 3; j < fin; i += 4, j += 3) {
              franja[i] = salida[j]; franja[i + 1] = salida[j + 1]; franja[i + 2] = salida[j + 2];
            }
          }
        } finally { destino.destroy(); }
      } finally { origen.destroy(); }
    }
  } finally { espacio.destroy(); }
}

/** Por franjas y desde la memoria de libheif: una copia entera de 27 MP son 110 MB más. */
function lienzoRgba(plano: PlanoHeic, ajustar: (pixeles: Uint8ClampedArray, ancho: number) => void): OffscreenCanvas {
  const { width, height, stride, data } = plano;
  const canvas = new OffscreenCanvas(width, height), contexto = canvas.getContext('2d')!;
  const bytesPorFila = width * 4, filas = Math.max(1, Math.floor(2 ** 20 / width));
  for (let inicio = 0; inicio < height; inicio += filas) {
    const cuantas = Math.min(filas, height - inicio);
    const pixeles = new Uint8ClampedArray(bytesPorFila * cuantas);
    for (let fila = 0; fila < cuantas; fila++) {
      const origen = (inicio + fila) * stride;
      pixeles.set(data.subarray(origen, origen + bytesPorFila), fila * bytesPorFila);
    }
    ajustar(pixeles, width);
    contexto.putImageData(new ImageData(pixeles, width, cuantas), 0, inicio);
  }
  return canvas;
}

/**
 * Hace crecer la memoria una sola vez. El WebView de muchos teléfonos corre en
 * unos 2 GB de direcciones, y crecer a saltos exige tener a la vez el tamaño viejo
 * y el nuevo: tras un rato de uso, una foto de 27 MP dejaba de abrirse.
 */
function reservarMemoria(heif: MainModule, pixeles: number): void {
  // RGBA, los planos YUV que decodifica y algo de holgura.
  const bloque = heif._malloc(pixeles * 6);
  if (bloque) heif._free(bloque);
}

export async function lienzoHeic(m: typeof MuPDF, blob: Blob, maximo: number): Promise<OffscreenCanvas> {
  const heif = await (motor ??= cargarMotor());
  const contexto = heif.heif_context_alloc();
  try {
    const estado = heif.heif_context_read_from_memory(contexto, new Uint8Array(await blob.arrayBuffer()));
    if (estado.code !== heif.heif_error_code.heif_error_Ok) throw new Error(String(estado.message));
    const foto = heif.heif_js_context_get_primary_image_handle(contexto);
    if (!foto || foto.code !== undefined) throw new Error('El HEIC no contiene una imagen principal.');
    try {
      const ancho = heif.heif_image_handle_get_width(foto);
      const alto = heif.heif_image_handle_get_height(foto);
      if (ancho <= 0 || alto <= 0) throw new Error('Dimensiones HEIC inválidas.');
      comprobarPixeles(ancho, alto, maximo);
      reservarMemoria(heif, ancho * alto);
      // Antes de decodificar: reservar memoria después podría invalidar los píxeles.
      const perfil = perfilIcc(heif, foto);
      const decodificada: { image?: Parameters<MainModule['heif_image_release']>[0]; channels: PlanoHeic[] } =
        await heif.heif_js_decode_image2(foto, heif.heif_colorspace.heif_colorspace_RGB,
          heif.heif_chroma.heif_chroma_interleaved_RGBA);
      if (!decodificada?.image) throw new Error('El motor no pudo decodificar la imagen principal.');
      try {
        const plano = decodificada.channels.find(canal => canal.id === heif.heif_channel.heif_channel_interleaved);
        if (!plano || plano.width !== ancho || plano.height !== alto) throw new Error('Dimensiones HEIC inválidas.');
        return lienzoRgba(plano, (pixeles, lado) => { if (perfil) convertirASrgb(m, pixeles, lado, perfil); });
      } finally { heif.heif_image_release(decodificada.image); }
    } finally { heif.heif_image_handle_release(foto); }
  } catch (error) {
    if (error instanceof ErrorMotor) throw error;
    throw new ErrorMotor(422, 'No se ha podido abrir la foto HEIC. Puede estar dañada o usar una variante incompatible.', error);
  } finally {
    heif.heif_context_free(contexto);
    // La memoria de WebAssembly no encoge: tras una foto grande se suelta el motor entero.
    if (heif.HEAPU8.length > MEMORIA_RETENIDA) motor = undefined;
  }
}
