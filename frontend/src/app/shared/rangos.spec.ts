import { comprimirRangos, expandirRangos, validarRangos } from './rangos';

describe('rangos de páginas', () => {
  it('expande números y rangos', () => {
    expect(expandirRangos('1-3, 7', 10)).toEqual([1, 2, 3, 7]);
  });

  it('entiende los rangos abiertos por los dos lados', () => {
    expect(expandirRangos('8-', 10)).toEqual([8, 9, 10]);
    expect(expandirRangos('-3', 10)).toEqual([1, 2, 3]);
  });

  it('recorta lo que se sale del documento y descarta lo que no entiende', () => {
    expect(expandirRangos('5-99', 6)).toEqual([5, 6]);
    expect(expandirRangos('hola, 2', 6)).toEqual([2]);
    expect(expandirRangos('0', 6)).toEqual([]);
  });

  it('no repite páginas y las devuelve ordenadas', () => {
    expect(expandirRangos('7 2 7 1-2', 10)).toEqual([1, 2, 7]);
  });

  it('comprime listas a rangos legibles', () => {
    expect(comprimirRangos([1, 2, 3, 7])).toBe('1-3, 7');
    expect(comprimirRangos([4])).toBe('4');
    expect(comprimirRangos([])).toBe('');
  });

  it('ida y vuelta sin pérdidas', () => {
    const paginas = [1, 2, 3, 9, 10, 15];
    expect(expandirRangos(comprimirRangos(paginas), 20)).toEqual(paginas);
  });

  it('valida rangos abiertos, duplicados y dígitos decimales en el orden escrito', () => {
    expect(validarRangos('٤-; -٢ 5', 6)).toEqual([4, 5, 6, 1, 2]);
    expect(expandirRangos('٤-; -٢ 5', 6)).toEqual([1, 2, 4, 5, 6]);
  });

  it('sincroniza los separadores Unicode y descarta las expresiones de JavaScript', () => {
    const texto = '٣\u0085١\ufeff４';
    expect(validarRangos(texto, 4)).toEqual([3, 1, 4]);
    expect(expandirRangos(texto, 4)).toEqual([1, 3, 4]);
    expect(expandirRangos('0x2, 3e0, +2, 1, ²', 4)).toEqual([1]);
  });

  it('compara números muy largos antes de convertirlos', () => {
    expect(validarRangos('０'.repeat(5000) + '٢', 4)).toEqual([2]);
    expect(() => validarRangos('9'.repeat(5000), 4)).toThrow('El PDF tiene 4 páginas');
    expect(() => validarRangos('9'.repeat(5000) + '-' + '8'.repeat(5000), 4)).toThrow('está del revés');
  });

  it.each(['1-999', '1,hola', '4-2', '1,0', '1,2e0', '1,²', '-', ''])('rechaza toda la selección %j', texto => {
    expect(() => validarRangos(texto, 4)).toThrow();
  });
});
