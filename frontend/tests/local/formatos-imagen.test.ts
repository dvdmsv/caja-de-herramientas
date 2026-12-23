import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import * as m from 'mupdf';
import { guardarBmp, guardarPngGris, guardarTiff, jpegConPpp } from '../../src/app/core/local/formatos-imagen';
import { intercalarPlanosTiff } from '../../src/app/core/local/imagenes';
import { geometriaJpegOTiff, leerBloquesTiff, vistaTiffClasica, vistasDeBloques } from '../../src/app/core/local/metadatos-tiff';
import { pngConPaleta, pngDesdeRgba } from '../../src/app/core/local/paleta-png';

const pixeles = {
  width: 3, height: 2,
  data: new Uint8ClampedArray([
    255, 0, 0, 255, 0, 200, 0, 128, 0, 0, 255, 0,
    4, 8, 12, 255, 16, 20, 24, 255, 28, 32, 36, 255,
  ]),
} as ImageData;

it('escribe un BMP de filas alineadas y compone el alfa sobre blanco', async () => {
  const blob = guardarBmp(pixeles);
  const bytes = await blob.arrayBuffer();
  const cabecera = new DataView(bytes);
  expect(cabecera.getUint32(10, true)).toBe(54);
  expect(cabecera.getUint16(28, true)).toBe(24);
  expect(bytes.byteLength).toBe(78);
  const imagen = new m.Image(bytes);
  const mapa = imagen.toPixmap();
  try {
    expect([mapa.getWidth(), mapa.getHeight()]).toEqual([3, 2]);
    expect([...mapa.getPixels()]).toEqual([
      255, 0, 0, 255, 127, 227, 127, 255, 255, 255, 255, 255, 4, 8, 12, 255, 16, 20, 24, 255, 28, 32, 36, 255,
    ]);
  } finally { mapa.destroy(); imagen.destroy(); }
});

it('escribe TIFF Deflate y permite recuperar color y alfa con un lector independiente', async () => {
  const imagen = new m.Image(await guardarTiff(pixeles).arrayBuffer());
  const mapa = imagen.toPixmap();
  try {
    expect([mapa.getWidth(), mapa.getHeight(), mapa.getNumberOfComponents()]).toEqual([3, 2, 4]);
    expect([...mapa.getPixels()]).toEqual([255, 0, 0, 255, 0, 100, 0, 128, 0, 0, 0, 0, 4, 8, 12, 255, 16, 20, 24, 255, 28, 32, 36, 255]);
  } finally { mapa.destroy(); imagen.destroy(); }
});

it.each([
  ['bigtiff-teselas.tiff', [230, 20, 20], 308.61, 6],
  ['bigtiff-franjas.tiff', [115, 10, 10, 128], 300.5, 1],
] as const)('expone %s a MuPDF y conserva el flujo de imagen original', async (nombre, primerPixel, ppp, orientacion) => {
  const datos = new Uint8Array(await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url)));
  const original = new Blob([datos], { type: 'image/tiff' });
  const vista = await vistaTiffClasica(original);
  const bytes = new Uint8Array(await vista.arrayBuffer());
  expect(bytes.subarray(8, datos.length)).toEqual(datos.subarray(8));
  expect(await geometriaJpegOTiff(original, false)).toEqual({ ppp, orientacion });
  expect(await vistaTiffClasica(vista)).toBe(vista);

  const imagen = new m.Image(bytes), mapa = imagen.toPixmap();
  try {
    expect([mapa.getWidth(), mapa.getHeight(), mapa.getNumberOfComponents()]).toEqual([35, 29, primerPixel.length]);
    expect([...mapa.getPixels().subarray(0, primerPixel.length)]).toEqual(primerPixel);
  } finally { mapa.destroy(); imagen.destroy(); }
});

it.each([
  ['bigtiff-teselas.tiff', 3, 3, 2],
  ['tiff-planar-teselas.tiff', 4, 3, 2],
  ['tiff-planar-franjas.tiff', 4, 1, 5],
] as const)('reconstruye todos los píxeles y el alfa de %s', async (nombre, canales, columnas, filas) => {
  const datos = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  const original = new Blob([new Uint8Array(datos)]);
  const tiff = (await leerBloquesTiff(original))!;
  expect([tiff.ancho, tiff.alto, tiff.columnas, tiff.filas]).toEqual([35, 29, columnas, filas]);
  const pixeles = new Uint8Array(tiff.ancho * tiff.alto * canales);
  for (const bloque of vistasDeBloques(original, tiff)) {
    const blob = tiff.salida ? await intercalarPlanosTiff(m, tiff, bloque) : bloque.fuentes[0];
    const { x, y } = bloque;
    const imagen = new m.Image(await blob.arrayBuffer()), mapa = imagen.toPixmap();
    try {
      expect(mapa.getNumberOfComponents()).toBe(canales);
      const datosTesela = mapa.getPixels();
      const ancho = Math.min(bloque.ancho, tiff.ancho - x);
      const alto = Math.min(bloque.alto, tiff.alto - y);
      for (let fila = 0; fila < alto; fila++) {
        const comienzo = fila * mapa.getStride();
        pixeles.set(datosTesela.subarray(comienzo, comienzo + ancho * canales), ((y + fila) * tiff.ancho + x) * canales);
      }
    } finally { mapa.destroy(); imagen.destroy(); }
  }
  const esperado = new Uint8Array(pixeles.length);
  for (let y = 0; y < 29; y++) {
    for (let x = 0; x < 35; x++) {
      const color = y < 14 ? (x < 17 ? [230, 20, 20] : [20, 220, 20])
        : (x < 17 ? [20, 20, 230] : [230, 220, 20]);
      const alfa = x < 17 ? 128 : 255;
      const valores = canales === 4 ? [...color.map(c => Math.round(c * alfa / 255)), alfa] : color;
      esperado.set(valores, (y * 35 + x) * canales);
    }
  }
  expect(pixeles).toEqual(esperado);
});

it('devuelve 422 para una tesela sin datos con predictor horizontal', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/tiff-teselas-vacias.tiff', import.meta.url));
  await expect(leerBloquesTiff(new Blob([new Uint8Array(datos)]))).rejects.toMatchObject({ estado: 422 });
});

it('cambia la resolución JFIF de un JPG conservando los píxeles codificados', async () => {
  const raster = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, 8, 8], false);
  raster.clear(177);
  raster.setResolution(96, 96);
  const original = raster.asJPEG(90).slice();
  raster.destroy();

  const blob = await jpegConPpp(new Blob([original], { type: 'image/jpeg' }), 300);
  const bytes = await blob.arrayBuffer();
  expect(new Uint8Array(bytes).subarray(20)).toEqual(original.subarray(20));
  const imagen = new m.Image(bytes);
  try { expect([imagen.getXResolution(), imagen.getYResolution()]).toEqual([300, 300]); }
  finally { imagen.destroy(); }
});

it('conserva los colores exactos si caben en la paleta PNG y deja el alfa al codificador normal', async () => {
  expect(pngConPaleta(pixeles, 20)).toBeNull();
  const data = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255, 250, 230, 40, 255]);
  const archivo = pngConPaleta({ width: 3, height: 1, data } as ImageData, 20)!;
  const bytes = await archivo.arrayBuffer();
  expect(new Uint8Array(bytes)[25]).toBe(3);
  const imagen = new m.Image(bytes), mapa = imagen.toPixmap();
  try { expect([...mapa.getPixels()]).toEqual([1, 2, 3, 4, 5, 6, 250, 230, 40]); }
  finally { mapa.destroy(); imagen.destroy(); }
});

it.each([
  [3, 2, [255, 0, 0, 0, 200, 0, 0, 0, 255, 4, 8, 12, 16, 20, 24, 28, 32, 36]],
  [4, 6, [255, 0, 0, 255, 0, 100, 0, 128, 0, 0, 0, 0, 4, 8, 12, 255, 16, 20, 24, 255, 28, 32, 36, 255]],
] as const)('escribe PNG de %i canales y conserva píxeles y alfa entre franjas', async (canales, tipo, esperado) => {
  const { data } = pixeles;
  const archivo = pngDesdeRgba(3, 2, [
    { filas: 1, paso: 12, datos: data.subarray(0, 12) },
    { filas: 1, paso: 12, datos: data.subarray(12) },
  ], canales);
  const bytes = new Uint8Array(await archivo.arrayBuffer());
  expect(bytes[25]).toBe(tipo);
  const imagen = new m.Image(bytes), mapa = imagen.toPixmap();
  try { expect([...mapa.getPixels()]).toEqual(esperado); }
  finally { mapa.destroy(); imagen.destroy(); }
});

it('codifica en escala de grises un escaneo con niveles intermedios', async () => {
  const niveles = [0, 71, 133, 255];
  const data = new Uint8ClampedArray(niveles.flatMap(nivel => [nivel, nivel, nivel, 255]));
  const bytes = new Uint8Array(await guardarPngGris({ width: 2, height: 2, data }).arrayBuffer());
  expect([...bytes.subarray(24, 26)]).toEqual([8, 0]);
  const imagen = new m.Image(bytes), mapa = imagen.toPixmap();
  try { expect([...mapa.getPixels()]).toEqual(niveles); }
  finally { mapa.destroy(); imagen.destroy(); }
});
