import { afterEach, describe, expect, it, vi } from 'vitest';
import { archivosDeCarpetaWeb, guardarEnCarpetaWeb, guardarTodosEnWeb } from '../../src/app/shared/carpetas-web';

function archivoDeCarpeta(ruta: string): File {
  const archivo = new File(['datos'], ruta.split('/').at(-1)!);
  Object.defineProperty(archivo, 'webkitRelativePath', { value: ruta });
  return archivo;
}

function selector(mostrar: () => Promise<unknown>) {
  vi.stubGlobal('window', { isSecureContext: true, showDirectoryPicker: mostrar });
  vi.stubGlobal('navigator', {});
}

afterEach(() => vi.unstubAllGlobals());

describe('carpetas Web', () => {
  it('limita el lote tras filtrar el nivel elegido y ordenar por nombre', () => {
    const archivos = [
      archivoDeCarpeta('Entrada/subcarpeta/antes.pdf'),
      archivoDeCarpeta('Entrada/a.txt'),
      archivoDeCarpeta('Entrada/Z.pdf'),
      ...Array.from({ length: 500 }, (_, i) => archivoDeCarpeta(`Entrada/b-${String(i).padStart(3, '0')}.PDF`)).reverse(),
    ];
    const lote = archivosDeCarpetaWeb(archivos, '.pdf');
    expect(lote.sobran).toBe(1);
    expect(lote.archivos).toHaveLength(500);
    expect(lote.archivos[0].name).toBe('b-000.PDF');
    expect(lote.archivos.at(-1)?.name).toBe('b-499.PDF');
  });

  it('cancela el selector sin descargar ningún resultado', async () => {
    selector(async () => { throw new DOMException('Cancelado', 'AbortError'); });
    const contenido = vi.fn(async () => new Blob(['PDF']));
    await expect(guardarTodosEnWeb([{ nombre: 'resultado.pdf', contenido }])).resolves.toBe(0);
    expect(contenido).not.toHaveBeenCalled();
  });

  it('conserva los archivos previos y avisa si se interrumpe el lote', async () => {
    const write = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    const abort = vi.fn(async () => undefined);
    const getFileHandle = vi.fn(async (nombre: string, opciones?: { create?: boolean }) => {
      if (nombre === 'existente.pdf') return {};
      if (nombre === 'existente (1).pdf') throw new DOMException('Carpeta', 'TypeMismatchError');
      if (!opciones?.create) throw new DOMException('Ausente', 'NotFoundError');
      return { getFile: async () => new Blob(), createWritable: async () => ({ write, close, abort }) };
    });
    const mostrar = vi.fn(async () => ({ getFileHandle }));
    selector(mostrar);
    const blob = new Blob(['resultado']);
    const final = vi.fn(async () => blob);
    await expect(guardarTodosEnWeb([
      { nombre: 'existente.pdf', contenido: async () => blob },
      { nombre: 'segundo.pdf', contenido: async () => { throw new Error('Sesión caducada.'); } },
      { nombre: 'tercero.pdf', contenido: final },
    ])).rejects.toThrow('Se han guardado 1 de 3. No se ha podido guardar «segundo.pdf». Sesión caducada.');
    expect(mostrar).toHaveBeenCalledWith({ mode: 'readwrite' });
    expect(getFileHandle.mock.calls).toEqual([
      ['existente.pdf'], ['existente (1).pdf'], ['existente (2).pdf'], ['existente (2).pdf', { create: true }],
    ]);
    expect(write).toHaveBeenCalledWith(blob);
    expect(close).toHaveBeenCalledOnce();
    expect(abort).not.toHaveBeenCalled();
    expect(final).not.toHaveBeenCalled();
  });

  it('aborta una escritura fallida y retira la entrada provisional vacía', async () => {
    const abort = vi.fn(async () => undefined);
    const removeEntry = vi.fn(async () => undefined);
    const entrada = {
      name: 'resultado.pdf',
      getFile: async () => new Blob(),
      isSameEntry: async (otro: unknown) => otro === entrada,
      createWritable: async () => ({
        write: async () => { throw new DOMException('Disco lleno', 'QuotaExceededError'); },
        abort,
      }),
    };
    const getFileHandle = vi.fn().mockRejectedValueOnce(new DOMException('Ausente', 'NotFoundError'))
      .mockResolvedValue(entrada);
    selector(async () => ({ getFileHandle, removeEntry }));
    await expect(guardarTodosEnWeb([{ nombre: 'resultado.pdf', contenido: async () => new Blob(['datos']) }]))
      .rejects.toThrow('Se han guardado 0 de 1. No se ha podido guardar «resultado.pdf». Disco lleno');
    expect(abort).toHaveBeenCalledOnce();
    expect(removeEntry).toHaveBeenCalledWith('resultado.pdf');
  });

  it('elige otro nombre si aparece una carpeta al crear el archivo', async () => {
    vi.stubGlobal('navigator', {});
    const write = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    const removeEntry = vi.fn();
    const getFileHandle = vi.fn(async (nombre: string, opciones?: { create?: boolean }) => {
      if (!opciones?.create) throw new DOMException('Ausente', 'NotFoundError');
      if (nombre === 'resultado.pdf') throw new DOMException('Se ha creado una carpeta', 'TypeMismatchError');
      return { getFile: async () => new Blob(), createWritable: async () => ({ write, close }) };
    });
    const destino = { getFileHandle, removeEntry } as unknown as FileSystemDirectoryHandle;
    const blob = new Blob(['resultado']);

    await expect(guardarEnCarpetaWeb(destino, 'resultado.pdf', blob)).resolves.toBe('resultado (1).pdf');
    expect(getFileHandle.mock.calls).toEqual([
      ['resultado.pdf'], ['resultado.pdf', { create: true }],
      ['resultado (1).pdf'], ['resultado (1).pdf', { create: true }],
    ]);
    expect(write).toHaveBeenCalledWith(blob);
    expect(close).toHaveBeenCalledOnce();
    expect(removeEntry).not.toHaveBeenCalled();
  });
});
