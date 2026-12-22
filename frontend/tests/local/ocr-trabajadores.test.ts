import { it, expect, vi } from 'vitest';
import * as m from 'mupdf';
import { createWorker } from 'tesseract.js';
import { PIXELES_A_LA_VEZ, cabeOtra, ocrPdf, resultadoOcr, trabajadoresOcr } from '../../src/app/core/local/ocr-pdf';
import { guardarPdf } from '../../src/app/core/local/pdf';

vi.mock('tesseract.js', () => ({ createWorker: vi.fn(), OEM: { LSTM_ONLY: 1 } }));

it('reparte entre la mitad de los núcleos, con tope de tres', () => {
  expect(trabajadoresOcr(8, 8)).toBe(3);   // OnePlus 6: con cuatro se quedaba sin memoria
  expect(trabajadoresOcr(16, 16)).toBe(3);
  expect(trabajadoresOcr(4, 8)).toBe(2);
});

it('con poca memoria, menos Tesseract: cada uno pide la suya', () => {
  expect(trabajadoresOcr(8, 3)).toBe(2);
  expect(trabajadoresOcr(8, 1)).toBe(1);
});

it('sin datos del sistema, al menos uno', () => {
  expect(trabajadoresOcr(undefined, undefined)).toBe(1);
  expect(trabajadoresOcr(1, undefined)).toBe(1);
  expect(trabajadoresOcr(0, 0.5)).toBe(1);
});

it('tres A4 a 200 ppp caben a la vez; una página enorme va sola', () => {
  const a4 = 1654 * 2339;
  expect(cabeOtra(0, 0, a4, 3)).toBe(true);
  expect(cabeOtra(2, 2 * a4, a4, 3)).toBe(true);
  expect(cabeOtra(3, 3 * a4, a4, 3)).toBe(false);
  expect(cabeOtra(1, a4, 20_000_000, 3)).toBe(false);
  // La primera entra aunque sola pase del presupuesto: si no, nunca acabaría.
  expect(cabeOtra(0, 0, PIXELES_A_LA_VEZ * 2, 3)).toBe(true);
});

it('un fallo de una página concurrente descarta el archivo completo y cierra los motores', async () => {
  const doc = new m.PDFDocument();
  for (let n = 0; n < 3; n++) {
    const pagina = doc.addPage([0, 0, 100, 100], 0, {}, '');
    doc.insertPage(-1, pagina);
    pagina.destroy();
  }
  const blob = guardarPdf(doc);
  doc.destroy();

  const primera = Promise.withResolvers<{ data: { text: string } }>();
  const segunda = Promise.withResolvers<never>();
  const terminar = vi.fn().mockResolvedValue(undefined);
  const reconocer = vi.fn().mockReturnValueOnce(primera.promise).mockReturnValueOnce(segunda.promise);
  const motor = { recognize: reconocer, setParameters: vi.fn().mockResolvedValue(undefined), terminate: terminar };
  vi.mocked(createWorker).mockResolvedValue(motor as unknown as Awaited<ReturnType<typeof createWorker>>);
  vi.stubGlobal('navigator', { hardwareConcurrency: 4, deviceMemory: 8 });
  vi.stubGlobal('self', { location: { origin: 'https://localhost' } });
  try {
    const error = new Error('Fallo al reconocer la segunda página');
    const resultado = ocrPdf(m, { slug: 'ocr-pdf', archivos: [{ name: 'lote.pdf', blob }], opciones: {} }, () => {});
    const comprobacion = expect(resultado).rejects.toBe(error);
    await vi.waitFor(() => expect(reconocer).toHaveBeenCalledTimes(2));
    primera.resolve({ data: { text: 'Hecha' } });
    segunda.reject(error);
    await comprobacion;
    expect(reconocer).toHaveBeenCalledTimes(2);
    expect(terminar).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});

it('distingue una página en blanco de un motor sin memoria', () => {
  expect(resultadoOcr({ text: 'Hola\n', tsv: '1\t1' })).toBe('texto');
  expect(resultadoOcr({ text: '', tsv: '1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t\n' })).toBe('en blanco');
  expect(resultadoOcr({ text: '', tsv: '' })).toBe('sin memoria');
  expect(resultadoOcr({ text: null, tsv: null })).toBe('sin memoria');
});

/** Motores de mentira: `fallan` dice cuántas veces se queda sin memoria cada página. */
async function reconocerCon(fallan: Record<string, number>) {
  const doc = new m.PDFDocument();
  // El ancho identifica la página: es lo único que le llega al motor en el PNG.
  for (const ancho of [100, 110, 120, 130]) {
    const pagina = doc.addPage([0, 0, ancho, 100], 0, {}, '0 g 10 10 5 5 re f');
    doc.insertPage(-1, pagina);
    pagina.destroy();
  }
  const blob = guardarPdf(doc);
  doc.destroy();
  const capa = (texto: string) => {
    const pdf = new m.PDFDocument(), fuente = new m.Font('Helvetica');
    const pagina = pdf.addPage([0, 0, 100, 100], 0, { Font: { F: pdf.addSimpleFont(fuente) } }, `BT /F 9 Tf 3 Tr 5 50 Td (${texto}) Tj ET`);
    pdf.insertPage(-1, pagina);
    const bytes = pdf.saveToBuffer('').asUint8Array().slice();
    pdf.destroy();
    return bytes;
  };
  const quedan = { ...fallan }, abiertos = new Set<object>();
  let simultaneos = 0;
  vi.mocked(createWorker).mockImplementation(async () => {
    const motor = {
      setParameters: vi.fn().mockResolvedValue(undefined),
      terminate: vi.fn(async () => { abiertos.delete(motor); }),
      recognize: vi.fn(async (png: Blob) => {
        const ancho = new DataView(await png.arrayBuffer()).getUint32(16);
        const numero = String(Math.round((ancho * 72 / 200 - 100) / 10) + 1);
        if (quedan[numero]) { quedan[numero]--; return { data: { text: '', tsv: '', pdf: capa('') } }; }
        return { data: { text: 'Pagina ' + numero, tsv: '1', pdf: capa('Pagina ' + numero) } };
      }),
    };
    abiertos.add(motor);
    simultaneos = Math.max(simultaneos, abiertos.size);
    return motor as unknown as Awaited<ReturnType<typeof createWorker>>;
  });
  vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 });
  vi.stubGlobal('self', { location: { origin: 'https://localhost' } });
  const avances: number[] = [];
  try {
    const { archivos } = await ocrPdf(m, { slug: 'ocr-pdf', archivos: [{ name: 'lote.pdf', blob }], opciones: {} }, n => avances.push(n));
    const salida = new m.PDFDocument(await archivos[0].blob.arrayBuffer());
    const textos = Array.from({ length: salida.countPages() }, (_, n) => {
      const pagina = salida.loadPage(n), texto = pagina.toStructuredText();
      try { return texto.asText().trim(); } finally { texto.destroy(); pagina.destroy(); }
    });
    salida.destroy();
    return { textos, avances, simultaneos, abiertos: abiertos.size };
  } finally { vi.unstubAllGlobals(); }
}

it('repite las páginas que se quedaron sin memoria, y el texto acaba en todas', async () => {
  const { textos, avances, abiertos } = await reconocerCon({ 2: 1, 4: 1 });
  expect(textos).toEqual(['Pagina 1', 'Pagina 2', 'Pagina 3', 'Pagina 4']);
  expect(avances).toEqual([1, 2, 3, 4]);
  expect(abiertos).toBe(0);
});

it('si una página no cabe ni ella sola, lo dice en vez de entregarla sin texto', async () => {
  await expect(reconocerCon({ 3: 2 })).rejects.toMatchObject({ estado: 413, message: expect.stringContaining('página 3') });
});
