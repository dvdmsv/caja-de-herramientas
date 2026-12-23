import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as m from 'mupdf';
import { camposDeTextoPng, sinTextosPng } from '../../src/app/core/local/textos-png';

const bytes = readFileSync(new URL('../../../docs/paridad/imagenes/textos.png', import.meta.url));
const png = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
const contenido = async (blob: Blob) => Buffer.from(await blob.arrayBuffer()).toString('latin1');

// Las mismas claves que comprueba `test_los_textos_de_un_png` en Flask.
it('enseña los textos que Exiv2 no conoce', async () => {
  expect((await camposDeTextoPng(png)).map(c => [c.clave, c.valor])).toEqual([
    ['comentario', 'un bloque incrustado en el archivo'], ['textos-png', 'Author, Título'],
  ]);
});

it('quita sólo lo elegido y deja los píxeles, el EXIF y la resolución', async () => {
  const sinTextos = await contenido(await sinTextosPng(png, ['textos-png']));
  expect(sinTextos).not.toContain('Author');
  expect(sinTextos).toContain('Comment\0');
  expect(sinTextos).toContain('XML:com.adobe.xmp');
  expect(sinTextos).toContain('eXIf');
  expect(sinTextos).toContain('pHYs');

  const limpio = await sinTextosPng(png, null);
  expect(await camposDeTextoPng(limpio)).toEqual([]);
  const pixeles = async (blob: Blob) => {
    const imagen = new m.Image(await blob.arrayBuffer()), mapa = imagen.toPixmap();
    try { return Buffer.from(mapa.getPixels()).toString('base64'); }
    finally { mapa.destroy(); imagen.destroy(); }
  };
  expect(await pixeles(limpio)).toBe(await pixeles(png));
});

it('sin nada elegido devuelve el mismo archivo, y no toca lo que no es un PNG', async () => {
  expect(await sinTextosPng(png, [])).toBe(png);
  const otro = new Blob(['no es un PNG, aunque lo parezca por el nombre']);
  expect(await sinTextosPng(otro, null)).toBe(otro);
});
