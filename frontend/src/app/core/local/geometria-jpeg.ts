/** Los ppp que declara la imagen, si los declara, y su orientación EXIF. */
export interface GeometriaImagen {
  ppp: number | null;
  orientacion: number;
}

/**
 * `geometria_jpeg` de `backend/api/metadatos_tiff.py` para las cabeceras
 * corrientes, sin cargar Python: su memoria no cabe junto a una foto de 40 MP en
 * un WebView de 32 bits. Devuelve `undefined` ante cualquier rareza, y entonces la
 * lee aquél, que es quien manda.
 */
export async function geometriaJpegCorriente(blob: Blob): Promise<GeometriaImagen | undefined> {
  const leer = async (desde: number, bytes: number) => new DataView(await blob.slice(desde, desde + bytes).arrayBuffer());
  const inicio = await leer(0, 2);
  if (inicio.byteLength < 2 || inicio.getUint16(0) !== 0xffd8) return;
  let jfif: number | undefined, exif: GeometriaImagen | undefined;
  for (let posicion = 2; ;) {
    const segmento = await leer(posicion, 16);
    if (segmento.byteLength < 4 || segmento.getUint8(0) !== 0xff) return;
    const marca = segmento.getUint8(1), longitud = segmento.getUint16(2);
    if (marca === 0xda) return { ppp: jfif ?? exif?.ppp ?? null, orientacion: exif?.orientacion ?? 1 };
    if (marca < 0xc0 || (marca >= 0xd0 && marca <= 0xd9) || marca === 0xff || longitud < 2) return;
    if (marca === 0xe0 && longitud >= 14 && segmento.byteLength === 16 && segmento.getUint32(4) === 0x4a464946) { // «JFIF»
      const unidad = segmento.getUint8(11), densidad = segmento.getUint16(12);
      if (unidad === 1 || unidad === 2) jfif = unidad === 2 ? densidad * 2.54 : densidad;
    } else if (marca === 0xe1 && longitud >= 8 && segmento.byteLength === 16
        && segmento.getUint32(4) === 0x45786966 && segmento.getUint16(8) === 0) { // «Exif\0\0»
      if (exif) return; // repartido en varios segmentos
      exif = geometriaExif(await leer(posicion + 10, longitud - 8));
      if (!exif) return;
    }
    posicion += 2 + longitud;
  }
}

function geometriaExif(datos: DataView): GeometriaImagen | undefined {
  if (datos.byteLength < 8) return;
  const orden = datos.getUint16(0), little = orden === 0x4949;
  if ((!little && orden !== 0x4d4d) || datos.getUint16(2, little) !== 42) return;
  const directorio = datos.getUint32(4, little);
  if (directorio < 8 || directorio + 2 > datos.byteLength) return;
  const entradas = datos.getUint16(directorio, little);
  if (directorio + 2 + entradas * 12 + 4 > datos.byteLength) return;
  let orientacion = 1, unidad: number | undefined, horizontal: number | undefined;
  const vistas = new Set<number>();
  for (let i = 0; i < entradas; i++) {
    const entrada = directorio + 2 + i * 12, etiqueta = datos.getUint16(entrada, little);
    if (![0x112, 0x11a, 0x128].includes(etiqueta)) continue;
    const tipo = datos.getUint16(entrada + 2, little);
    if (vistas.has(etiqueta) || datos.getUint32(entrada + 4, little) !== 1) return;
    vistas.add(etiqueta);
    if (etiqueta === 0x11a) {
      const donde = datos.getUint32(entrada + 8, little);
      if (tipo !== 5 || donde < 8 || donde + 8 > datos.byteLength) return;
      const denominador = datos.getUint32(donde + 4, little);
      if (!denominador) return;
      horizontal = datos.getUint32(donde, little) / denominador;
    } else {
      if (tipo !== 3) return;
      const valor = datos.getUint16(entrada + 8, little);
      if (etiqueta === 0x112) orientacion = valor >= 1 && valor <= 8 ? valor : 1;
      else unidad = valor;
    }
  }
  const ppp = unidad === undefined || horizontal === undefined ? 72 : unidad === 3 ? horizontal * 2.54 : horizontal;
  return { ppp, orientacion };
}
