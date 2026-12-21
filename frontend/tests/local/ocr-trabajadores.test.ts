import { it, expect, vi } from 'vitest';
import * as m from 'mupdf';
import { createWorker } from 'tesseract.js';
import { PIXELES_A_LA_VEZ, cabeOtra, ocrPdf, trabajadoresOcr } from '../../src/app/core/local/ocr-pdf';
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
    primera.resolve({ data: { text: '' } });
    segunda.reject(error);
    await comprobacion;
    expect(reconocer).toHaveBeenCalledTimes(2);
    expect(terminar).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});
