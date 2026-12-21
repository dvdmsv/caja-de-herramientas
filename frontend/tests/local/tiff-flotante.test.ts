import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as m from 'mupdf';
import { leerTiffFlotante } from '../../src/app/core/local/tiff-flotante';

// Node no trae ImageData; el WebView sí.
globalThis.ImageData ??= class {
  data: Uint8ClampedArray;
  constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
} as unknown as typeof ImageData;

const leer = (nombre: string) => new Blob([new Uint8Array(readFileSync(new URL(`../../../docs/paridad/imagenes/${nombre}`, import.meta.url)))]);

/** Lo que da Flask con el mismo archivo. */
async function esperado(nombre: string): Promise<number[]> {
  const imagen = new m.Image(await leer(nombre).arrayBuffer()), mapa = imagen.toPixmap();
  try { return [...mapa.getPixels()]; }
  finally { mapa.destroy(); imagen.destroy(); }
}

it.each(['raw', 'tiff_lzw', 'tiff_adobe_deflate', 'packbits', 'predictor', 'teselas'])(
  'un TIFF en coma flotante (%s) se lee como en Flask', async variante => {
    const imagen = (await leerTiffFlotante(leer(`flotante-${variante}.tif`), 40_000_000))!;
    expect([imagen.width, imagen.height]).toEqual([130, 90]);
    expect([...imagen.data].filter((_, i) => i % 4 === 0)).toEqual(await esperado('flotante-esperado.png'));
  });

it('los que van de 0 a 255 no se escalan dos veces', async () => {
  const imagen = (await leerTiffFlotante(leer('flotante-0-255.tif'), 40_000_000))!;
  expect([...imagen.data].filter((_, i) => i % 4 === 0)).toEqual(await esperado('flotante-0-255-esperado.png'));
});

it('deja los demás a MuPDF y respeta el tope de tamaño', async () => {
  expect(await leerTiffFlotante(leer('cmyk.tif'), 40_000_000)).toBeUndefined();
  expect(await leerTiffFlotante(leer('gris-16-bits.png'), 40_000_000)).toBeUndefined();
  await expect(leerTiffFlotante(leer('flotante-raw.tif'), 1000)).rejects.toThrow();
});
