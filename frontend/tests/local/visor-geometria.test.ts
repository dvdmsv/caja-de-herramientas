import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as m from 'mupdf';
import { textosEncima } from '../../src/app/core/local/anotaciones-tachadas';
import { abrirPdf } from '../../src/app/core/local/pdf';
import type { OpcionesMotor } from '../../src/app/core/local/tipos';
import { guardarVisorPdf } from '../../src/app/core/local/visor-pdf';

// El mismo archivo y las mismas zonas que `test_visor.py`.
const bytes = readFileSync(new URL('../../../docs/paridad/visor-geometria-referencia.pdf', import.meta.url));

async function guardar(opciones: OpcionesMotor) {
  const { archivos } = await guardarVisorPdf(m, { slug: 'visor/guardar', opciones,
    archivos: [{ name: 'geometria.pdf', blob: new Blob([new Uint8Array(bytes)]) }] });
  return abrirPdf(m, archivos[0]);
}

/** En proporciones de lo que se ve, el rectángulo que ocupan unos píxeles. */
function cajaDe(pagina: m.PDFPage, esColor: (r: number, g: number, b: number) => boolean): number[] {
  const mapa = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false, true);
  try {
    const datos = mapa.getPixels(), paso = mapa.getStride(), ancho = mapa.getWidth(), alto = mapa.getHeight();
    const caja = [Infinity, Infinity, 0, 0];
    for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) {
      const i = y * paso + x * 3;
      if (esColor(datos[i], datos[i + 1], datos[i + 2])) {
        caja[0] = Math.min(caja[0], x / ancho); caja[1] = Math.min(caja[1], y / alto);
        caja[2] = Math.max(caja[2], (x + 1) / ancho); caja[3] = Math.max(caja[3], (y + 1) / alto);
      }
    }
    return caja;
  } finally { mapa.destroy(); }
}

it.each([1, 2])('con unidad propia o recorte y giro todo cae en su sitio (página %i)', async numero => {
  const zona = { tachado: [.1, .4, .5, .5], subrayado: [.1, .1, .6, .15] };
  const doc = await guardar({
    tachados: [{ pagina: numero, color: 'negro', rects: [zona.tachado] }],
    subrayados: [{ pagina: numero, color: 'amarillo', rects: [zona.subrayado] }],
    textos: [{ pagina: numero, x: .1, y: .9, texto: '850 € – “a”', fuente: 'sans', color: 'azul', tamano: 12 }],
  });
  const pagina = doc.loadPage(numero - 1);
  try {
    const cerca = (obtenida: number[], esperada: number[]) => obtenida.forEach((v, i) => expect(Math.abs(v - esperada[i])).toBeLessThan(.02));
    cerca(cajaDe(pagina, (r, g, b) => r + g + b < 60), zona.tachado);
    cerca(cajaDe(pagina, (r, g, b) => r > 200 && g > 150 && b < 150), zona.subrayado);
    const [x0, , , y1] = cajaDe(pagina, (r, _g, b) => b > 150 && r < 120);
    cerca([x0, y1], [.1, .9]);
    expect(pagina.toStructuredText().asText()).toContain('850 € – “a”');
  } finally { doc.destroy(); }
});

it('un campo rellenado se dibuja con el valor nuevo, no sólo lo guarda', async () => {
  const doc = await guardar({ campos: [{ nombre: 'importe', valor: '1.250 €' }] });
  try { expect(textosEncima(doc.loadPage(2))[0].renglones).toEqual(['1.250 €']); }
  finally { doc.destroy(); }
});
