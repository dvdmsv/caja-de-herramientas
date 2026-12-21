import { it, expect, vi } from 'vitest';
import { inflateSync } from 'node:zlib';
import { unzipSync, strFromU8, Zlib } from 'fflate';
import { crearZip } from '../../src/app/core/local/zip';

it('no sobrescribe archivos con nombres repetidos, aunque el sufijo también exista', async () => {
  const nombres = ['informe.pdf', 'informe-2.pdf', 'INFORME.PDF'];
  const r = await crearZip(nombres.map((name, i) => ({ name, blob: new Blob([String(i)]) })), 'resultados.zip');
  const archivos = unzipSync(new Uint8Array(await r.archivos[0].blob.arrayBuffer()));
  expect(Object.entries(archivos).map(([nombre, datos]) => [nombre, strFromU8(datos)])).toEqual([
    ['informe.pdf', '0'], ['informe-2.pdf', '1'], ['INFORME-3.PDF', '2'],
  ]);
});

it('lee las entradas grandes por bloques y conserva también los archivos vacíos', async () => {
  const datos = new Uint8Array(1024 * 1024 + 19).map((_, i) => i % 251);
  const grande = new Blob([datos]);
  const leerEntero = vi.spyOn(grande, 'arrayBuffer');
  const dividir = vi.spyOn(grande, 'slice');
  const { archivos: [salida] } = await crearZip([
    { name: 'grande.bin', blob: grande }, { name: 'vacío.txt', blob: new Blob() },
  ], 'resultados');
  expect(leerEntero).not.toHaveBeenCalled();
  expect(dividir.mock.calls.length).toBeGreaterThan(1);
  expect(salida.name).toBe('resultados.zip');
  expect(salida.blob.type).toBe('application/zip');
  const archivos = unzipSync(new Uint8Array(await salida.blob.arrayBuffer()));
  expect(archivos['grande.bin']).toEqual(datos);
  expect(archivos['vacío.txt']).toHaveLength(0);
});

// fflate 0.8.3 escribía flujos que nadie podía leer cuando casi todo eran ceros,
// como en un escaneo en blanco y negro. Se comprueba con un descompresor ajeno.
it('el flujo por partes de fflate se puede volver a leer', () => {
  let semilla = 7;
  const azar = () => (semilla = (semilla * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (const nivel of [1, 6, 9] as const) for (let vuelta = 0; vuelta < 40; vuelta++) {
    const partes = Array.from({ length: 1 + vuelta % 4 }, () => Uint8Array.from({ length: 1 + Math.floor(azar() * 60000) },
      () => azar() < 0.02 ? azar() * 256 : 0));
    const bloques: Uint8Array[] = [];
    const flujo = new Zlib({ level: nivel }, bloque => { bloques.push(bloque); });
    for (const parte of partes) flujo.push(parte);
    flujo.push(new Uint8Array(), true);
    expect(inflateSync(Buffer.concat(bloques)).equals(Buffer.concat(partes))).toBe(true);
  }
});
