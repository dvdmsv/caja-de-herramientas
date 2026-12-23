import type { CampoPng } from './textos-png';

/**
 * Los bloques de un JPG que no son la imagen ni ninguno de los datos que ya se
 * enseñan, y lo que va detrás de ella. Ahí guardan los móviles el vídeo de una
 * «foto en movimiento» o imágenes completas con su propia ubicación. Exiv2 no
 * los quita. Es `otros_bloques_jpeg` de `metadatos_contenedores.py`.
 */
export const OTROS_JPEG = 'jpeg:otros';
const RECURSO_IPTC = 0x0404;
const PHOTOSHOP = 'Photoshop 3.0\0';

interface Bloque { desde: number; hasta: number; nombre: string }

function empieza(datos: Uint8Array, posicion: number, texto: string): boolean {
  for (let i = 0; i < texto.length; i++) if (datos[posicion + i] !== texto.charCodeAt(i)) return false;
  return true;
}

const corto = (datos: Uint8Array, i: number) => (datos[i] << 8) | datos[i + 1];

/** Los recursos de un bloque de Photoshop, enteros. */
function recursosPhotoshop(datos: Uint8Array, desde: number, hasta: number): { id: number; bytes: Uint8Array }[] {
  const recursos: { id: number; bytes: Uint8Array }[] = [];
  let i = desde + PHOTOSHOP.length;
  while (i + 12 <= hasta && empieza(datos, i, '8BIM')) {
    const nombre = datos[i + 6] + 1;
    const contenido = i + 6 + nombre + (nombre & 1);
    if (contenido + 4 > hasta) break;
    const longitud = corto(datos, contenido) * 65536 + corto(datos, contenido + 2);
    const fin = contenido + 4 + longitud + (longitud & 1);
    if (fin > hasta) break;
    recursos.push({ id: corto(datos, i + 4), bytes: datos.subarray(i, fin) });
    i = fin;
  }
  return recursos;
}

function nombreDeSegmento(datos: Uint8Array, marcador: number, desde: number, hasta: number): string | undefined {
  if (marcador === 0xe0) return empieza(datos, desde, 'JFIF\0') ? undefined : 'miniatura';
  if (marcador === 0xe1) {
    return empieza(datos, desde, 'Exif\0') || empieza(datos, desde, 'http://ns.adobe.com/') ? undefined : 'bloque APP1';
  }
  if (marcador === 0xe2) {
    if (empieza(datos, desde, 'ICC_PROFILE\0')) return undefined; // Sin el perfil cambian los colores.
    return empieza(datos, desde, 'MPF\0') ? 'imágenes añadidas' : 'bloque APP2';
  }
  if (marcador === 0xeb) return 'procedencia (C2PA)';
  if (marcador === 0xed && empieza(datos, desde, PHOTOSHOP)) {
    return recursosPhotoshop(datos, desde, hasta).some(({ id }) => id !== RECURSO_IPTC) ? 'datos de Photoshop' : undefined;
  }
  // Sin el de Adobe (APP14) se interpretan mal los colores.
  return marcador >= 0xe0 && marcador <= 0xef && marcador !== 0xee ? `bloque APP${marcador - 0xe0}` : undefined;
}

function otrosBloques(datos: Uint8Array): Bloque[] {
  const bloques: Bloque[] = [];
  if (datos[0] !== 0xff || datos[1] !== 0xd8) return bloques;
  for (let i = 2; ;) {
    i = datos.indexOf(0xff, i);
    if (i === -1 || i + 1 >= datos.length) return bloques; // Sin final: está cortado y no hay nada detrás.
    const marcador = datos[i + 1];
    if (marcador === 0xff) i++;
    else if (marcador === 0 || marcador === 1 || (marcador >= 0xd0 && marcador <= 0xd8)) i += 2;
    else if (marcador === 0xd9) {
      // Algunas cámaras rellenan con ceros: eso no es un dato.
      if (datos.subarray(i + 2).some(byte => byte !== 0 && byte !== 0xff)) {
        bloques.push({ desde: i + 2, hasta: datos.length, nombre: 'datos tras la imagen' });
      }
      return bloques;
    } else {
      const fin = i + 2 + corto(datos, i + 2);
      if (fin < i + 4 || fin > datos.length) return bloques;
      const nombre = nombreDeSegmento(datos, marcador, i + 4, fin);
      if (nombre) bloques.push({ desde: i, hasta: fin, nombre });
      i = fin;
    }
  }
}

export async function camposDeBloquesJpeg(blob: Blob): Promise<CampoPng[]> {
  const nombres = [...new Set(otrosBloques(new Uint8Array(await blob.arrayBuffer())).map(b => b.nombre))].join(', ');
  return nombres ? [{ clave: OTROS_JPEG, etiqueta: 'Otros bloques del JPG', editable: false, texto: '',
    valor: nombres.length > 120 ? nombres.slice(0, 119) + '…' : nombres }] : [];
}

/** Los quita si se han elegido. Del de Photoshop se queda el IPTC, que se elige aparte. */
export async function sinBloquesJpeg(blob: Blob, seleccion: string[] | null): Promise<Blob> {
  if (seleccion && !seleccion.includes(OTROS_JPEG)) return blob;
  const datos = new Uint8Array(await blob.arrayBuffer());
  const sobran = otrosBloques(datos);
  if (!sobran.length) return blob;
  const partes: BlobPart[] = [];
  let cursor = 0;
  for (const { desde, hasta } of sobran) {
    partes.push(datos.subarray(cursor, desde));
    cursor = hasta;
    if (datos[desde] !== 0xff || datos[desde + 1] !== 0xed || !empieza(datos, desde + 4, PHOTOSHOP)) continue;
    const iptc = recursosPhotoshop(datos, desde + 4, hasta).filter(({ id }) => id === RECURSO_IPTC);
    if (!iptc.length) continue;
    const longitud = PHOTOSHOP.length + iptc.reduce((suma, { bytes }) => suma + bytes.length, 0) + 2;
    partes.push(Uint8Array.of(0xff, 0xed, longitud >> 8, longitud & 255), PHOTOSHOP, ...iptc.map(({ bytes }) => bytes as BlobPart));
  }
  partes.push(datos.subarray(cursor));
  return new Blob(partes, { type: blob.type });
}

/** Dónde empieza el índice de las imágenes añadidas y dónde acaba la principal. */
function indiceMpf(datos: Uint8Array): { indice: number; fin: number } | undefined {
  const bloques = otrosBloques(datos);
  const mpf = bloques.find(bloque => bloque.nombre === 'imágenes añadidas');
  const detras = bloques.find(bloque => bloque.nombre === 'datos tras la imagen');
  return mpf && detras && { indice: mpf.desde + 8, fin: detras.desde };
}

/**
 * Corrige el índice de las imágenes añadidas tras pasar por Exiv2.
 *
 * Guarda a qué distancia está cada una, y Exiv2 cambia los bloques de orden: la
 * segunda imagen dejaba de encontrarse. En una foto HDR es la que da el brillo.
 */
export async function reajustarImagenesAnadidas(antes: Blob, despues: Blob): Promise<Blob> {
  const original = indiceMpf(new Uint8Array(await antes.arrayBuffer()));
  if (!original) return despues;
  const datos = new Uint8Array(await despues.arrayBuffer());
  const nuevo = indiceMpf(datos);
  if (!nuevo) return despues;
  const desvio = (nuevo.fin - nuevo.indice) - (original.fin - original.indice);
  if (!desvio) return despues;
  // El índice es un directorio TIFF; sus distancias cuentan desde su cabecera.
  const vista = new DataView(datos.buffer, nuevo.indice);
  const invertido = vista.getUint16(0) === 0x4949;
  const directorio = vista.getUint32(4, invertido);
  for (let i = 0; i < vista.getUint16(directorio, invertido); i++) {
    const campo = directorio + 2 + i * 12;
    if (vista.getUint16(campo, invertido) !== 0xb002) continue;
    const longitud = vista.getUint32(campo + 4, invertido), entradas = vista.getUint32(campo + 8, invertido);
    for (let entrada = entradas; entrada + 16 <= entradas + longitud; entrada += 16) {
      const distancia = vista.getUint32(entrada + 8, invertido);
      if (distancia) vista.setUint32(entrada + 8, distancia + desvio, invertido); // La principal lleva un cero.
    }
  }
  return new Blob([datos], { type: despues.type });
}
