import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import type { OrigenArchivo } from '../../src/app/core/origen-archivo';
import { OrigenesDeSesion } from '../../src/app/core/origenes-de-sesion';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('recupera referencias Web por sesión y retira sólo los archivos borrados', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  const origen: OrigenArchivo = { plataforma: 'web', carpeta: { name: 'Entrada' } as FileSystemDirectoryHandle };
  const sesion = new OrigenesDeSesion('sesion', 'web');
  const otra = new OrigenesDeSesion('otra', 'web');
  await Promise.all([
    sesion.guardar([['original', origen]]),
    new OrigenesDeSesion('sesion', 'web').guardar([['resultado', origen]]),
    otra.guardar([['original', origen]]),
  ]);
  const recarga = new OrigenesDeSesion('sesion', 'web');
  expect(await recarga.leer(['original', 'resultado'])).toEqual([origen, origen]);
  expect(await otra.leer(['resultado'])).toEqual([undefined]);
  await recarga.eliminar('resultado');
  expect(await recarga.leer(['original', 'resultado'])).toEqual([origen, undefined]);
  await recarga.limpiar();
  expect(await recarga.leer(['original'])).toEqual([undefined]);
  expect(await new OrigenesDeSesion('otra', 'web').leer(['original'])).toEqual([origen]);
});

it('una consulta de sesión vacía respeta las referencias creadas mientras estaba pendiente', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  const reloj = vi.spyOn(Date, 'now').mockReturnValue(100);
  const origen: OrigenArchivo = { plataforma: 'web', carpeta: { name: 'Entrada' } as FileSystemDirectoryHandle };
  const sesion = new OrigenesDeSesion('sesion', 'web');
  await sesion.guardar([['vencido', origen]]);
  reloj.mockReturnValue(150);
  await sesion.guardar([['nuevo', origen]]);
  await sesion.limpiar(120, false);
  expect(sesion.revision).toBe(0);
  expect(await new OrigenesDeSesion('sesion', 'web').leer(['vencido', 'nuevo'])).toEqual([undefined, origen]);
});
