import { strFromU8, unzipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import type { DocumentoPdf } from '../../src/app/core/pdf.service';
import { prepararImpresionAndroid } from '../../src/app/pages/visor/impresion';

function documento(cantidad: number) {
  const lienzos = Array.from({ length: cantidad }, (_, i) => ({
    width: 100, height: 200,
    toBlob: (terminar: (blob: Blob) => void) => terminar(new Blob([`página ${i + 1}`])),
  }));
  const lienzoDeImpresion = vi.fn(async (numero: number) => lienzos[numero - 1]);
  return { lienzos, lienzoDeImpresion, original: { paginas: cantidad, lienzoDeImpresion } as unknown as DocumentoPdf };
}

it('empaqueta las páginas en orden y libera cada lienzo', async () => {
  const { original, lienzos, lienzoDeImpresion } = documento(2);
  const avance = vi.fn();
  const { signal } = new AbortController();
  const zip = await prepararImpresionAndroid(original, avance, signal);
  const paginas = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  expect(Object.keys(paginas)).toEqual(['0.png', '1.png']);
  expect(Object.values(paginas).map(datos => strFromU8(datos))).toEqual(['página 1', 'página 2']);
  expect(avance.mock.calls).toEqual([[1], [2]]);
  expect(lienzoDeImpresion.mock.calls).toEqual([[1, 150, signal], [2, 150, signal]]);
  expect(lienzos.map(lienzo => [lienzo.width, lienzo.height])).toEqual([[0, 0], [0, 0]]);
});

it('cancela antes de rasterizar el resto de páginas', async () => {
  const { original, lienzoDeImpresion } = documento(3);
  const control = new AbortController();
  await expect(prepararImpresionAndroid(original, () => control.abort(), control.signal))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(lienzoDeImpresion).toHaveBeenCalledOnce();
});
