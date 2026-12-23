import { avisosSinRevisar } from './sin-revisar';

describe('avisosSinRevisar', () => {
  it('no dice nada si el documento no lleva adjuntos ni firmas', () => {
    expect(avisosSinRevisar(undefined)).toEqual([]);
    expect(avisosSinRevisar({ adjuntos: [], firmas: 0 })).toEqual([]);
  });

  it('nombra los adjuntos y resume los que sobran', () => {
    expect(avisosSinRevisar({ adjuntos: ['nómina.xlsx'], firmas: 0 })[0])
      .toContain('un archivo adjunto que no se revisa: «nómina.xlsx».');
    expect(avisosSinRevisar({ adjuntos: ['a', 'b', 'c', 'd', 'e'], firmas: 0 })[0])
      .toContain('5 archivos adjuntos que no se revisan: «a», «b», «c» y 2 más.');
  });

  it('avisa del certificado de una firma', () => {
    expect(avisosSinRevisar({ adjuntos: [], firmas: 2 })[0]).toContain('2 firmas digitales');
  });
});
