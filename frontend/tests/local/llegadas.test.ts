import { beforeEach, expect, it, vi } from 'vitest';
import { leerCarpetaEnAndroid, recogerLlegadas } from '../../src/app/core/local/android';
import { avisoError, avisoInfo } from '../../src/app/shared/notify';
const puente = vi.hoisted(() => ({
  tomar: vi.fn(), soltar: vi.fn(async () => {}),
  elegirCarpetaDeEntrada: vi.fn(), copiarDeCarpeta: vi.fn(), cerrarCarpetaDeEntrada: vi.fn(async () => {}),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { convertFileSrc: (ruta: string) => ruta }, registerPlugin: () => puente,
}));
vi.mock('@capacitor/app', () => ({ App: {} }));
vi.mock('@capacitor/filesystem', () => ({ Filesystem: {}, Directory: {} }));
vi.mock('../../src/app/shared/notify', () => ({ avisoError: vi.fn(), avisoInfo: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

it('entrega los archivos legibles en orden aunque otro no se pueda recuperar', async () => {
  puente.tomar.mockResolvedValue({ archivos: ['A','B','C'].map(nombre => ({ ruta: nombre, nombre })) });
  vi.stubGlobal('fetch', async (ruta: string) => new Response(ruta, { status: ruta === 'B' ? 404 : 200 }));
  try {
    const entregar = vi.fn(async (archivos: File[]) => {
      expect(archivos.map(a => a.name)).toEqual(['A','C']);
      expect(await Promise.all(archivos.map(a => a.text()))).toEqual(['A','C']);
    });
    await recogerLlegadas(entregar);
    expect(entregar).toHaveBeenCalledOnce();
    expect(avisoError).toHaveBeenCalledWith(expect.stringContaining('B.'));
    expect(puente.soltar).toHaveBeenCalledTimes(3);
  } finally { vi.unstubAllGlobals(); }
});

it('importa de una carpeta en orden y libera cada copia, incluso cuando otra no se puede leer', async () => {
  puente.elegirCarpetaDeEntrada.mockResolvedValue({
    elegida: true,
    archivos: [
      { id: 0, nombre: 'A.pdf', tamano: 1 },
      { id: 1, nombre: 'B.pdf', tamano: -1 },
      { id: 2, nombre: 'C.pdf', tamano: 1 },
      { id: 3, nombre: 'grande.pdf', tamano: 51 * 1024 * 1024 },
      { id: 4, nombre: 'no-cabe.pdf', tamano: 20 },
      { id: 5, nombre: 'peso-desconocido.pdf', tamano: -1 },
      { id: 6, nombre: 'disco-lleno.pdf', tamano: -1 },
    ],
    sobran: 2,
  });
  puente.copiarDeCarpeta.mockImplementation(async ({ id }) => {
    if (id === 5) return { nombre: 'peso-desconocido.pdf', grande: true };
    if (id === 6) return { nombre: 'disco-lleno.pdf', sinEspacio: true };
    return { ruta: String(id), nombre: `${'ABC'[id]}.pdf` };
  });
  vi.stubGlobal('fetch', async (ruta: string) => new Response(ruta, { status: ruta === '1' ? 404 : 200 }));
  try {
    const archivos = await leerCarpetaEnAndroid(['pdf'], 10);
    expect(archivos.map(archivo => archivo.name)).toEqual(['A.pdf', 'C.pdf']);
    expect(await Promise.all(archivos.map(archivo => archivo.text()))).toEqual(['0', '2']);
    expect(puente.elegirCarpetaDeEntrada).toHaveBeenCalledWith({ extensiones: ['pdf'] });
    expect(puente.copiarDeCarpeta.mock.calls).toEqual([
      [{ id: 0, maximo: 10 }], [{ id: 1, maximo: 9 }], [{ id: 2, maximo: 9 }],
      [{ id: 5, maximo: 8 }], [{ id: 6, maximo: 8 }],
    ]);
    expect(puente.soltar.mock.calls).toEqual([[{ rutas: ['0'] }], [{ rutas: ['1'] }], [{ rutas: ['2'] }]]);
    expect(puente.cerrarCarpetaDeEntrada).toHaveBeenCalledOnce();
    expect(avisoInfo).toHaveBeenCalledWith(expect.stringContaining('límite de 500'));
    expect(avisoInfo).toHaveBeenCalledWith(expect.stringContaining('espacio de trabajo'));
    expect(avisoInfo).toHaveBeenCalledWith(expect.stringContaining('falta de espacio en el teléfono'));
  } finally { vi.unstubAllGlobals(); }
});

it('retira una llegada que supera los límites antes de leer la copia del proveedor', async () => {
  puente.tomar.mockResolvedValue({ archivos: [
    { ruta: 'supera-maximo', nombre: 'grande.pdf', tamano: 3 * 1024 * 1024 },
    { ruta: 'supera-cuota', nombre: 'no-cabe.pdf', tamano: 2 * 1024 * 1024 },
    { ruta: 'valida', nombre: 'pequeña.pdf', tamano: 1 },
  ] });
  const leer = vi.fn(async () => new Response('a'));
  vi.stubGlobal('fetch', leer);
  try {
    const entregar = vi.fn(async (archivos: File[]) => {
      expect(archivos.map(archivo => archivo.name)).toEqual(['pequeña.pdf']);
    });
    await recogerLlegadas(entregar, async () => ({ maximo: 2 * 1024 * 1024, libres: 1 }));
    expect(leer.mock.calls).toEqual([['valida']]);
    expect(puente.soltar.mock.calls).toEqual([
      [{ rutas: ['supera-maximo'] }], [{ rutas: ['supera-cuota'] }], [{ rutas: ['valida'] }],
    ]);
    expect(avisoError).toHaveBeenCalledWith(expect.stringContaining('No caben en el espacio de trabajo: no-cabe.pdf.'));
  } finally { vi.unstubAllGlobals(); }
});

it('cancelar el selector de carpeta no lee archivos ni muestra avisos', async () => {
  puente.elegirCarpetaDeEntrada.mockResolvedValue({ elegida: false });
  await expect(leerCarpetaEnAndroid(['pdf'])).resolves.toEqual([]);
  expect(puente.copiarDeCarpeta).not.toHaveBeenCalled();
  expect(avisoInfo).not.toHaveBeenCalled();
});
