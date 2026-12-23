import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as m from 'mupdf';
import { camposDeBloquesJpeg, reajustarImagenesAnadidas, sinBloquesJpeg } from '../../src/app/core/local/bloques-jpeg';

// El mismo archivo que comprueba Flask en `test_metadatos.py`.
const bytes = readFileSync(new URL('../../../docs/paridad/imagenes/jpg-de-movil.jpg', import.meta.url));
const foto = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
const contenido = async (blob: Blob) => Buffer.from(await blob.arrayBuffer()).toString('latin1');

it('enseña lo que un JPG de móvil lleva fuera de la imagen', async () => {
  const [campo] = await camposDeBloquesJpeg(foto);
  expect(campo.clave).toBe('jpeg:otros');
  expect(new Set(campo.valor.split(', '))).toEqual(
    new Set(['procedencia (C2PA)', 'datos de Photoshop', 'imágenes añadidas', 'datos tras la imagen']));
});

it('lo quita sin tocar los píxeles, y deja el EXIF y el IPTC, que se eligen aparte', async () => {
  const limpia = await sinBloquesJpeg(foto, ['jpeg:otros']);
  const texto = await contenido(limpia);
  for (const secreto of ['MINIATURA SECRETA', 'PROCEDENCIA SECRETA', 'VIDEO SECRETO', 'MPF\0']) expect(texto).not.toContain(secreto);
  for (const resto of ['Autora', 'Autor IPTC', 'ICC_PROFILE\0']) expect(texto).toContain(resto);
  expect(await camposDeBloquesJpeg(limpia)).toEqual([]);
  const pixeles = async (blob: Blob) => {
    const imagen = new m.Image(await blob.arrayBuffer()), mapa = imagen.toPixmap();
    try { return Buffer.from(mapa.getPixels()).toString('base64'); }
    finally { mapa.destroy(); imagen.destroy(); }
  };
  expect(await pixeles(limpia)).toBe(await pixeles(foto));
  expect(await sinBloquesJpeg(foto, ['gps'])).toBe(foto);
});

it('un JPG cortado o que no lo es se queda como estaba', async () => {
  const cortado = foto.slice(0, 200), otro = new Blob(['no es un JPG']);
  expect(await camposDeBloquesJpeg(otro)).toEqual([]);
  expect(await sinBloquesJpeg(otro, null)).toBe(otro);
  expect((await sinBloquesJpeg(cortado, null)).size).toBeLessThanOrEqual(200);
});

// Exiv2 no corre aquí: se imita lo que hace, que es cambiar los bloques de orden.
it('tras reordenar los bloques, la segunda imagen se sigue encontrando', async () => {
  const datos = Buffer.from(await foto.arrayBuffer());
  const segundaImagen = (jpg: Buffer) => {
    const indice = jpg.indexOf('MPF\0') + 4;
    const le = jpg.toString('latin1', indice, indice + 2) === 'II';
    const u16 = (i: number) => le ? jpg.readUInt16LE(indice + i) : jpg.readUInt16BE(indice + i);
    const u32 = (i: number) => le ? jpg.readUInt32LE(indice + i) : jpg.readUInt32BE(indice + i);
    const dir = u32(4), campo = Array.from({ length: u16(dir) }, (_, i) => dir + 2 + i * 12).find(c => u16(c) === 0xb002)!;
    const inicio = indice + u32(u32(campo + 8) + 16 + 8);
    return jpg.readUInt16BE(inicio) === 0xffd8;
  };
  expect(segundaImagen(datos)).toBe(true);
  // El perfil de color pasa a ir delante del índice.
  const mpf = datos.indexOf('MPF\0') - 4, icc = datos.indexOf('ICC_PROFILE\0') - 4;
  const finIcc = icc + 2 + datos.readUInt16BE(icc + 2);
  const movido = Buffer.concat([datos.subarray(0, mpf), datos.subarray(icc, finIcc), datos.subarray(mpf, icc), datos.subarray(finIcc)]);
  expect(segundaImagen(movido)).toBe(false);
  const arreglado = await reajustarImagenesAnadidas(foto, new Blob([new Uint8Array(movido)]));
  expect(segundaImagen(Buffer.from(await arreglado.arrayBuffer()))).toBe(true);
});
