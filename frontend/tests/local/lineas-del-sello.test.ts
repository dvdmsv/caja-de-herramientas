import { describe, expect, it } from 'vitest';
import { partirLineas } from '../../src/app/core/local/lineas-del-sello';

const partir = (texto: string, maximo: number) => partirLineas(texto, maximo, t => [...t].length);

describe('líneas del sello de firma', () => {
  it('deja en una lo que cabe y parte entre palabras lo que no', () => {
    expect(partir('Ana Gil', 20)).toEqual(['Ana Gil']);
    expect(partir('MARTINEZ MARIA DE LOS ANGELES - 12345678Z', 20))
      .toEqual(['MARTINEZ MARIA DE', 'LOS ANGELES -', '12345678Z']);
  });

  it('no pierde ni una letra de una palabra que no cabe', () => {
    expect(partir('de ABCDEFGHIJ fin', 4)).toEqual(['de', 'ABCD', 'EFGH', 'IJ', 'fin']);
    expect(partir('😀😀😀', 2)).toEqual(['😀😀', '😀']);
    expect(partir('', 4)).toEqual([]);
  });
});
