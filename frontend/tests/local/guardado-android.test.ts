import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  elegirCarpetaPreferidaAndroid, guardarEnAndroid, guardarTodosEnAndroid, imprimirEnAndroid,
  preguntarSiempreAlGuardarEnAndroid,
} from '../../src/app/core/local/android';
import { mensajeDeError } from '../../src/app/shared/notify';

const documentos = vi.hoisted(() => ({
  elegirCarpetaDeGuardado: vi.fn(),
  guardarEnCarpeta: vi.fn(),
  cerrarCarpetaDeGuardado: vi.fn(),
  elegirCarpetaPreferida: vi.fn(),
  guardar: vi.fn(),
  leerPreferenciaDeGuardado: vi.fn(),
  preguntarSiempreAlGuardar: vi.fn(),
  imprimir: vi.fn(),
}));
const cache = vi.hoisted(() => ({
  mkdir: vi.fn(), writeFile: vi.fn(), appendFile: vi.fn(), getUri: vi.fn(), deleteFile: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' }, registerPlugin: () => documentos }));
vi.mock('@capacitor/app', () => ({ App: {} }));
vi.mock('@capacitor/filesystem', () => ({ Filesystem: cache, Directory: { Cache: 'cache' } }));

beforeEach(() => {
  vi.resetAllMocks();
  documentos.elegirCarpetaDeGuardado.mockResolvedValue({ elegida: true });
  documentos.cerrarCarpetaDeGuardado.mockResolvedValue(undefined);
  cache.mkdir.mockResolvedValue(undefined);
  cache.deleteFile.mockResolvedValue(undefined);
  cache.getUri.mockImplementation(async ({ path }) => ({ uri: `file:///cache/${path}` }));
  vi.stubGlobal('FileReader', class {
    result = '';
    onload?: () => void;
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then(datos => {
        this.result = `data:application/octet-stream;base64,${Buffer.from(datos).toString('base64')}`;
        this.onload?.();
      });
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

const salida = (nombre: string, contenido = 'resultado') => ({
  nombre, contenido: vi.fn(async () => new Blob([contenido])),
});

it('abre un único selector y guarda los resultados de uno en uno con su tipo', async () => {
  const primero = salida('informe.pdf', 'PDF'), segundo = salida('datos.csv', 'dato');
  await expect(guardarTodosEnAndroid([primero, segundo])).resolves.toBe(2);
  expect(documentos.elegirCarpetaDeGuardado).toHaveBeenCalledOnce();
  expect(documentos.guardarEnCarpeta).toHaveBeenNthCalledWith(1, {
    ruta: expect.stringMatching(/^file:\/\/\/cache\/exportaciones\//), nombre: 'informe.pdf', tipo: 'application/pdf',
  });
  expect(documentos.guardarEnCarpeta).toHaveBeenNthCalledWith(2, {
    ruta: expect.stringMatching(/^file:\/\/\/cache\/exportaciones\//), nombre: 'datos.csv', tipo: 'text/csv',
  });
  expect(cache.writeFile.mock.calls.map(([archivo]) => Buffer.from(archivo.data, 'base64').toString())).toEqual(['PDF', 'dato']);
  expect(cache.deleteFile).toHaveBeenCalledTimes(2);
  expect(cache.deleteFile.mock.invocationCallOrder[0]).toBeLessThan(segundo.contenido.mock.invocationCallOrder[0]);
  expect(documentos.cerrarCarpetaDeGuardado).toHaveBeenCalledOnce();
});

it('no prepara ni guarda archivos si se cancela el selector', async () => {
  documentos.elegirCarpetaDeGuardado.mockResolvedValue({ elegida: false });
  const archivo = salida('informe.pdf');
  await expect(guardarTodosEnAndroid([archivo])).resolves.toBe(0);
  expect(archivo.contenido).not.toHaveBeenCalled();
  expect(documentos.guardarEnCarpeta).not.toHaveBeenCalled();
});

it('informa del guardado parcial, retira los temporales y permite volver a intentarlo', async () => {
  documentos.guardarEnCarpeta.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Sin espacio'));
  const archivos = [salida('a.pdf'), salida('b.pdf'), salida('c.pdf')];
  await expect(guardarTodosEnAndroid(archivos)).rejects.toThrow('Se han guardado 1 de 3. Sin espacio');
  expect(archivos[2].contenido).not.toHaveBeenCalled();
  expect(cache.deleteFile).toHaveBeenCalledTimes(2);
  expect(documentos.cerrarCarpetaDeGuardado).toHaveBeenCalledOnce();
  await expect(guardarTodosEnAndroid([archivos[2]])).resolves.toBe(1);
});

it('retiene las páginas preparadas hasta que finaliza el servicio de impresión', async () => {
  let finalizar!: () => void;
  documentos.imprimir.mockImplementation(() => new Promise<void>(resolve => { finalizar = resolve; }));
  const control = new AbortController();
  const tarea = imprimirEnAndroid(new Blob(['paginas'], { type: 'application/zip' }), 'informe', 2, control.signal);
  await vi.waitFor(() => expect(documentos.imprimir).toHaveBeenCalledWith({
    ruta: expect.stringMatching(/^file:\/\/\/cache\/exportaciones\//), nombre: 'informe', tipo: 'application/zip', paginas: 2,
  }));
  expect(cache.deleteFile).not.toHaveBeenCalled();
  finalizar();
  await tarea;
  expect(cache.deleteFile).toHaveBeenCalledOnce();
});

it('permite cancelar la selección de una carpeta habitual y volver a preguntar', async () => {
  documentos.elegirCarpetaPreferida.mockResolvedValueOnce({ elegida: false }).mockResolvedValueOnce({ elegida: true });
  documentos.leerPreferenciaDeGuardado.mockResolvedValue({ modo: 'carpeta', disponible: true, nombre: 'Salidas' });
  await expect(elegirCarpetaPreferidaAndroid()).resolves.toBeNull();
  expect(documentos.leerPreferenciaDeGuardado).not.toHaveBeenCalled();
  await expect(elegirCarpetaPreferidaAndroid()).resolves.toEqual({ modo: 'carpeta', disponible: true, nombre: 'Salidas' });
  await expect(preguntarSiempreAlGuardarEnAndroid()).resolves.toEqual({ modo: 'preguntar' });
  expect(documentos.preguntarSiempreAlGuardar).toHaveBeenCalledOnce();
});

it('devuelve el nombre real sólo cuando se guarda y retira el archivo temporal', async () => {
  documentos.guardar.mockResolvedValueOnce({ guardado: false }).mockResolvedValueOnce({ guardado: true, nombre: 'notas (1).md' });
  await expect(guardarEnAndroid(new Blob(), 'notas.md')).resolves.toBeNull();
  await expect(guardarEnAndroid(new Blob(['# Notas']), 'notas.md')).resolves.toBe('notas (1).md');
  expect(documentos.guardar).toHaveBeenCalledTimes(2);
  expect(cache.writeFile.mock.calls[0][0].data).toBe('');
  expect(cache.deleteFile).toHaveBeenCalledTimes(2);
});

it('muestra el aviso del proveedor cuando queda un archivo incompleto', async () => {
  const aviso = 'No se ha podido guardar el archivo completo. El proveedor no ha podido retirarlo de la carpeta.';
  documentos.guardar.mockRejectedValue({ code: 'GUARDADO_INCOMPLETO', message: aviso });
  const mensaje = await guardarEnAndroid(new Blob(['datos']), 'notas.md').catch(error =>
    mensajeDeError(error, 'No se ha podido guardar.'));
  expect(mensaje).toBe(aviso);
  expect(cache.deleteFile).toHaveBeenCalledOnce();
});

it('permite recuperar el destino de guardado si se ha retirado el permiso', async () => {
  documentos.guardar.mockRejectedValue({ code: 'CARPETA_GUARDADO_NO_DISPONIBLE' });
  const mensaje = await guardarEnAndroid(new Blob(['datos']), 'notas.md').catch(error =>
    mensajeDeError(error, 'No se ha podido guardar.'));
  expect(mensaje).toContain('Puedes cambiarla en Ajustes o volver a preguntar al guardar.');
  expect(cache.deleteFile).toHaveBeenCalledOnce();
});
