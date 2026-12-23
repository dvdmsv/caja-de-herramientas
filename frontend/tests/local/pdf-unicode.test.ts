import { expect, it } from 'vitest';
import * as m from 'mupdf';
import { readFileSync } from 'node:fs';
import { convertirTexto } from '../../src/app/core/local/documentos-texto';
import { unicodeEnUtf16 } from '../../src/app/core/local/pdf';

it('pasa a UTF-16 los códigos de más de cuatro cifras y parte los tramos que cambian de byte', () => {
  expect(unicodeEnUtf16('1 beginbfchar\n<0010> <1f600>\nendbfchar')).toBe('1 beginbfchar\n<0010> <d83dde00>\nendbfchar');
  expect(unicodeEnUtf16('1 beginbfrange\n<0010> <0013> <1f5fe>\nendbfrange'))
    .toBe('2 beginbfrange\n<0010> <0011> <d83dddfe>\n<0012> <0013> <d83dde00>\nendbfrange');
  const normal = '1 beginbfrange\n<0010> <0013> <0041>\nendbfrange\n1 beginbfchar\n<0014> <20ac>\nendbfchar';
  expect(unicodeEnUtf16(normal)).toBe(normal);
});

it('un PDF de HTML deja buscar los emojis y pone el texto de las imágenes que faltan', async () => {
  // La misma letra de reserva que instala la aplicación: es la que trae los emojis.
  const reserva = new m.Font('DejaVu Sans', new Uint8Array(readFileSync('src/assets/fuentes/DejaVuSans.ttf')));
  m.installLoadFontFunction((nombre: string, escritura: string) => nombre === 'undefined' && escritura !== 'undefined' ? reserva : null);
  const html = '<p>Hola 😀 y 😡 <img src="https://ejemplo.es/a.png" alt="Plano remoto"> fin <img src="b.png"></p>';
  const { archivos } = await convertirTexto(m, { slug: 'html-a-pdf', opciones: {},
    archivos: [{ name: 'emojis.html', blob: new Blob([html]) }] }, () => {});
  const doc = new m.PDFDocument(await archivos[0].blob.arrayBuffer());
  try { expect(doc.loadPage(0).toStructuredText().asText().replace(/\s+/g, ' ').trim()).toBe('Hola 😀 y 😡 Plano remoto fin'); }
  finally { doc.destroy(); }
});
