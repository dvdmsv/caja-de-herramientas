import { unzlibSync } from 'fflate';
import { comprobarPixeles } from './limites';

/**
 * TIFF de un canal en coma flotante de 32 bits: los de medidas y ciencia. MuPDF
 * lee sus bytes como enteros y devuelve una imagen inventada. Son los mismos que
 * abre Pillow en Web y Windows, con las mismas compresiones.
 */
const SUBTIPO_FLOTANTE = 3;

/** LZW de TIFF: códigos de 9 a 12 bits, con el más significativo delante. */
function descomprimirLzw(datos: Uint8Array, longitud: number): Uint8Array {
  const salida = new Uint8Array(longitud);
  const previos = new Uint16Array(4097), finales = new Uint8Array(4097), largos = new Uint16Array(4097);
  for (let i = 0; i < 256; i++) { finales[i] = i; largos[i] = 1; }
  let siguiente = 258, bits = 9, acumulado = 0, disponibles = 0, escritos = 0, anterior = -1;
  const escribir = (codigo: number): number => {
    let i = escritos + largos[codigo] - 1;
    escritos += largos[codigo];
    let primero = 0;
    for (let c = codigo; ; c = previos[c]) {
      primero = finales[c];
      if (i < longitud) salida[i] = primero;
      if (c < 256) return primero;
      i--;
    }
  };
  for (const byte of datos) {
    acumulado = ((acumulado << 8) | byte) & 0xffffff;
    disponibles += 8;
    if (disponibles < bits) continue;
    disponibles -= bits;
    const codigo = (acumulado >> disponibles) & ((1 << bits) - 1);
    if (codigo === 257 || escritos >= longitud) break;
    if (codigo === 256) { siguiente = 258; bits = 9; anterior = -1; continue; }
    if (codigo > siguiente || (anterior < 0 && codigo > 255)) throw new Error('LZW dañado.');
    if (anterior >= 0 && siguiente < 4096) {
      previos[siguiente] = anterior;
      largos[siguiente] = largos[anterior] + 1;
      let primero = codigo === siguiente ? anterior : codigo;
      while (primero > 255) primero = previos[primero];
      finales[siguiente++] = primero;
    }
    escribir(codigo);
    anterior = codigo;
    // TIFF cambia de tamaño un código antes que GIF.
    if (siguiente + 1 >= 1 << bits && bits < 12) bits++;
  }
  return salida;
}

function descomprimirPackBits(datos: Uint8Array, longitud: number): Uint8Array {
  const salida = new Uint8Array(longitud);
  for (let i = 0, j = 0; i < datos.length && j < longitud;) {
    const n = datos[i++];
    if (n < 128) { salida.set(datos.subarray(i, i + Math.min(n + 1, longitud - j)), j); i += n + 1; j += n + 1; }
    else if (n > 128) { salida.fill(datos[i++], j, j + 257 - n); j += 257 - n; }
  }
  return salida;
}

/** Devuelve la imagen en gris de 8 bits, o `undefined` si el TIFF no es de estos. */
export async function leerTiffFlotante(blob: Blob, maximo: number): Promise<ImageData | undefined> {
  const cabecera = new DataView(await blob.slice(0, 8).arrayBuffer());
  if (cabecera.byteLength < 8) return undefined;
  const le = cabecera.getUint16(0) === 0x4949;
  if ((!le && cabecera.getUint16(0) !== 0x4d4d) || cabecera.getUint16(2, le) !== 42) return undefined;
  const directorio = cabecera.getUint32(4, le);
  const cuenta = new DataView(await blob.slice(directorio, directorio + 2).arrayBuffer());
  if (cuenta.byteLength < 2) return undefined;
  const campos = new DataView(await blob.slice(directorio + 2, directorio + 2 + cuenta.getUint16(0, le) * 12).arrayBuffer());
  const leer = async (etiqueta: number, defecto: number[] = []): Promise<number[]> => {
    for (let i = 0; i + 12 <= campos.byteLength; i += 12) {
      if (campos.getUint16(i, le) !== etiqueta) continue;
      const tipo = campos.getUint16(i + 2, le), cantidad = campos.getUint32(i + 4, le), ancho = tipo === 3 ? 2 : 4;
      if (tipo !== 3 && tipo !== 4) return defecto;
      const largo = cantidad * ancho;
      const vista = largo <= 4 ? new DataView(campos.buffer, i + 8, 4)
        : new DataView(await blob.slice(campos.getUint32(i + 8, le), campos.getUint32(i + 8, le) + largo).arrayBuffer());
      return Array.from({ length: cantidad }, (_, k) => ancho === 2 ? vista.getUint16(k * 2, le) : vista.getUint32(k * 4, le));
    }
    return defecto;
  };
  if ((await leer(339, [1]))[0] !== SUBTIPO_FLOTANTE) return undefined;
  const [[ancho], [alto], [bits], [compresion], [canales], [predictor]] = await Promise.all(
    [leer(256), leer(257), leer(258, [1]), leer(259, [1]), leer(277, [1]), leer(317, [1])]);
  if (bits !== 32 || canales !== 1 || ![1, 5, 8, 32773, 32946].includes(compresion) || ![1, 3].includes(predictor)) return undefined;
  comprobarPixeles(ancho, alto, maximo);
  const teselas = (await leer(324)).length > 0;
  const anchoBloque = teselas ? (await leer(322))[0] : ancho;
  const altoBloque = teselas ? (await leer(323))[0] : Math.min(alto, (await leer(278, [alto]))[0]);
  const inicios = await leer(teselas ? 324 : 273), largos = await leer(teselas ? 325 : 279);
  if (!(anchoBloque > 0) || !(altoBloque > 0)) return undefined;
  comprobarPixeles(anchoBloque, altoBloque, maximo);
  const columnas = Math.ceil(ancho / anchoBloque);
  if (inicios.length < columnas * Math.ceil(alto / altoBloque)) return undefined;

  const valores = new Float32Array(ancho * alto);
  for (let n = 0; n < columnas * Math.ceil(alto / altoBloque); n++) {
    const x0 = (n % columnas) * anchoBloque, y0 = Math.floor(n / columnas) * altoBloque;
    const filas = teselas ? altoBloque : Math.min(altoBloque, alto - y0), paso = anchoBloque * 4;
    const crudo = new Uint8Array(await blob.slice(inicios[n], inicios[n] + largos[n]).arrayBuffer());
    const datos = compresion === 1 ? crudo : compresion === 5 ? descomprimirLzw(crudo, filas * paso)
      : compresion === 32773 ? descomprimirPackBits(crudo, filas * paso) : unzlibSync(crudo, { out: new Uint8Array(filas * paso) });
    const vista = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
    for (let y = 0; y < Math.min(filas, alto - y0); y++) {
      const fila = y * paso;
      if (fila + paso > datos.length) break;
      if (predictor === 3) {
        // Los bytes van sumados y separados por peso, el más significativo delante.
        for (let i = 1; i < paso; i++) datos[fila + i] += datos[fila + i - 1];
        const copia = datos.slice(fila, fila + paso);
        for (let x = 0; x < anchoBloque; x++) for (let b = 0; b < 4; b++) {
          datos[fila + x * 4 + (le ? 3 - b : b)] = copia[b * anchoBloque + x];
        }
      }
      for (let x = 0; x < Math.min(anchoBloque, ancho - x0); x++) valores[(y0 + y) * ancho + x0 + x] = vista.getFloat32(fila + x * 4, le);
    }
  }

  // Lo corriente es de 0 a 1; algunos programas guardan de 0 a 255.
  let mayor = -Infinity;
  for (const valor of valores) if (valor > mayor) mayor = valor;
  const escala = mayor <= 1 ? 255 : 1, imagen = new ImageData(ancho, alto);
  for (let i = 0; i < valores.length; i++) {
    const gris = Number.isNaN(valores[i]) ? 0 : Math.floor(Math.min(255, Math.max(0, valores[i] * escala + 0.5)));
    imagen.data[i * 4] = imagen.data[i * 4 + 1] = imagen.data[i * 4 + 2] = gris;
    imagen.data[i * 4 + 3] = 255;
  }
  return imagen;
}
