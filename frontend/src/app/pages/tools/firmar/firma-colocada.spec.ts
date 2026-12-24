import { seVe } from '../../../shared/firma/colocacion';
import { copiarImagen, dondeNace, nuevaFirma, paraEnviar, queFalta } from './firma-colocada';

const subida = (id: string) => ({ id, name: 'trazo.png', size: 1, estado: 'subido' as const });

describe('las firmas de «Firmar documento»', () => {
  it('la segunda nace al lado de la primera, esté donde esté', () => {
    for (const x of [0.1, 0.5, 0.9]) {
      const segunda = dondeNace({ x, y: 0.4, ancho: 0.25, rotacion: 0 });
      expect(Math.abs(segunda.x - x)).toBeGreaterThan(0.25);
      expect(segunda.y).toBe(0.4);
    }
  });

  it('sólo se ve en su página, salvo que vaya en todas o no esté lista', () => {
    const firma = nuevaFirma(3);
    expect(seVe(firma, 3)).toBe(false);
    firma.imagen = 'blob:a';
    expect([seVe(firma, 3), seVe(firma, 1)]).toEqual([true, false]);
    firma.todas = true;
    expect(seVe(firma, 1)).toBe(true);
  });

  it('dice qué falta, y con dos, a cuál', () => {
    const [una, otra] = [nuevaFirma(1), nuevaFirma(1)];
    expect(queFalta([una])).toMatch('Añade tu firma');
    una.cola = [subida('a')];
    expect(queFalta([una])).toBe('Preparando la firma…');
    una.imagen = 'blob:a';
    expect(queFalta([una])).toBeNull();
    expect(queFalta([una, otra])).toBe('Añade la segunda firma o quítala.');
    expect(queFalta([otra, una])).toBe('Añade la primera firma o quítala.');
    otra.cola = [subida('b')];
    otra.fallo = true;
    expect(queFalta([una, otra])).toMatch('Ajusta el recorte');
  });

  it('usar la misma comparte el archivo, no el sitio ni la lista', () => {
    const una = nuevaFirma(2);
    una.cola = [subida('a')];
    una.umbral = 210;
    una.colocacion.ancho = 0.4;
    const otra = nuevaFirma(5, una.colocacion);
    copiarImagen(una, otra);
    expect(paraEnviar(otra)).toEqual({ firma_id: 'a', x: 0.2 + 0.6, y: 0.8, ancho: 0.4, rotacion: 0,
      pagina: 5, todas: false, quitar_fondo: true, umbral: 210 });
    otra.cola.length = 0;
    expect(una.cola).toHaveLength(1);
  });
});
