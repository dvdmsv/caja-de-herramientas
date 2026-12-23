import { describe, expect, it } from 'vitest';
import { geometriaJpegCorriente } from '../../src/app/core/local/geometria-jpeg';
import { leerGeometria } from '../../src/app/core/local/metadatos-tiff';

const segmento = (marca: number, datos: number[]) => [0xff, marca, (datos.length + 2) >> 8, (datos.length + 2) & 255, ...datos];
const jfif = (unidad: number, densidad: number) =>
  segmento(0xe0, [74, 70, 73, 70, 0, 1, 1, unidad, densidad >> 8, densidad & 255, densidad >> 8, densidad & 255, 0, 0]);
const jpeg = (...partes: number[][]) => new Blob([Uint8Array.from([0xff, 0xd8, ...partes.flat(), 0xff, 0xda, 0, 2])]);

type Campos = { orientacion?: number; ppp?: [number, number]; unidad?: number };
function exif({ orientacion, ppp, unidad }: Campos, little = false, tipo = 3): number[] {
  const n = (v: number, bytes: number) => {
    const lista = Array.from({ length: bytes }, (_, i) => Math.floor(v / 256 ** (bytes - 1 - i)) & 255);
    return little ? lista.reverse() : lista;
  };
  const corta = (id: number, valor: number) => [...n(id, 2), ...n(tipo, 2), ...n(1, 4), ...n(valor, 2), 0, 0];
  const cuantas = [orientacion, ppp, unidad].filter(v => v !== undefined).length;
  const fin = 8 + 2 + cuantas * 12 + 4;
  return segmento(0xe1, [69, 120, 105, 102, 0, 0, ...(little ? [73, 73] : [77, 77]), ...n(42, 2), ...n(8, 4), ...n(cuantas, 2),
    ...(orientacion === undefined ? [] : corta(0x112, orientacion)),
    ...(ppp === undefined ? [] : [...n(0x11a, 2), ...n(5, 2), ...n(1, 4), ...n(fin, 4)]),
    ...(unidad === undefined ? [] : corta(0x128, unidad)), 0, 0, 0, 0,
    ...(ppp === undefined ? [] : [...n(ppp[0], 4), ...n(ppp[1], 4)])]);
}

const xmp = segmento(0xe1, [...'http://ns.adobe.com/xap/1.0/\0<x/>'].map(c => c.charCodeAt(0)));

describe('geometría de un JPEG sin cargar Python', () => {
  it('da lo mismo que el lector completo en las cabeceras corrientes', async () => {
    const casos: number[][][] = [[], [jfif(1, 300)], [jfif(2, 118)], [jfif(0, 1)], [xmp], [jfif(1, 96), xmp]];
    for (let orientacion = 0; orientacion <= 9; orientacion++) for (const little of [false, true]) {
      casos.push([exif({ orientacion }, little)], [jfif(0, 1), xmp, exif({ orientacion, ppp: [3000, 10], unidad: 2 }, little)]);
    }
    for (const unidad of [undefined, 1, 2, 3]) for (const ppp of [undefined, [72, 1], [1181, 10]] as Campos['ppp'][]) {
      casos.push([exif({ ppp, unidad })], [jfif(1, 200), exif({ orientacion: 6, ppp, unidad }, true)]);
    }
    for (const partes of casos) {
      const foto = jpeg(...partes);
      expect(await geometriaJpegCorriente(foto)).toEqual(await leerGeometria(foto, true));
    }
  }, 60_000);

  it('deja lo raro para el lector completo', async () => {
    const raras = [jpeg(exif({ orientacion: 6 }, false, 4)), jpeg(exif({ ppp: [300, 0], unidad: 2 })),
      jpeg(exif({ orientacion: 6 }), exif({ orientacion: 3 })),
      jpeg(segmento(0xe1, [69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 90])),
      new Blob(['no es una foto']), new Blob([Uint8Array.of(0xff, 0xd8, 0xff)])];
    for (const foto of raras) expect(await geometriaJpegCorriente(foto)).toBeUndefined();
  });
});
