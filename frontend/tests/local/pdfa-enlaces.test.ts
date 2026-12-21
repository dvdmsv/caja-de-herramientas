import { readFile } from 'node:fs/promises';
import * as m from 'mupdf';
import { expect, it } from 'vitest';
import { comprobarPdfa } from '../../src/app/core/local/pdfa';

it('restaura los destinos y el zoom de los enlaces sobre las páginas PDF/A', async () => {
  const original = await readFile(new URL('../../../docs/paridad/pdfa-referencia.pdf', import.meta.url));
  const plano = new m.PDFDocument();
  plano.insertPage(-1, plano.addPage([0, 0, 450, 270], 0, {}, ''));
  plano.insertPage(-1, plano.addPage([0, 0, 450, 220], 0, {}, ''));
  const tercera = plano.addPage([0, 0, 260, 350], 0, {}, '');
  tercera.put('CropBox', [20, 20, 240, 335]);
  plano.insertPage(-1, tercera);
  const meta = plano.addStream('<pdfaid:part>1</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>', {});
  plano.getTrailer().get('Root').put('Metadata', meta);
  const buffer = plano.saveToBuffer('');
  const archivo = { name: 'referencia-pdfa.pdf', blob: new Blob([buffer.asUint8Array().slice()]) };
  buffer.destroy(); plano.destroy();
  const { archivos } = await comprobarPdfa(m, {
    slug: 'pdf-a-pdfa/verificar', archivos: [archivo], opciones: { perfil: '1b' },
    recursos: { '0': { name: 'referencia.pdf', blob: new Blob([new Uint8Array(original)]) } },
  });
  const resultado = new m.PDFDocument(await archivos[0].blob.arrayBuffer());
  try {
    const enlaces = resultado.findPage(0).get('Annots');
    expect(enlaces.length).toBe(4);
    expect(enlaces.get(1).get('A', 'URI').asString()).toBe('https://example.org/archivo');
    expect(enlaces.get(2).get('Dest').asJS()).toEqual([`${resultado.findPage(2).asIndirect()} 0 R`, 'FitR', 52, 150, 190, 340]);
    expect(enlaces.get(3).get('Dest').asJS()).toEqual([`${resultado.findPage(2).asIndirect()} 0 R`, 'XYZ', 145, 267, 1.25]);
    for (let i = 0; i < enlaces.length; i++) expect(enlaces.get(i).get('F').asNumber()).toBe(4);
  } finally { resultado.destroy(); }
});
