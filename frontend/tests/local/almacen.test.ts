import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { AlmacenLocal } from '../../src/app/core/local/almacen';
import { CUOTA_LOCAL, MAXIMO_ARCHIVO } from '../../src/app/core/local/catalogo';
import { SesionTrabajoLocal, vencimientoLocal } from '../../src/app/core/local/sesion-trabajo';
import { firstValueFrom } from 'rxjs';
import { LIMITES_LOCALES_DE_SERIE, MIB } from '../../src/app/core/local/limites';
import { loteReanudable } from '../../src/app/core/historial-trabajos';

describe('almacenamiento de documentos', () => {
  it('conserva bytes al reabrir, renombra manteniendo la extensión y borra', async () => {
    const almacen = new AlmacenLocal();
    await almacen.eliminar();
    const [archivo] = await almacen.guardar([{ name: '../año.pdf', blob: new Blob(['%PDF-prueba']) }], false);
    const reabierto = new AlmacenLocal();
    expect(await (await reabierto.leer(archivo.id)).blob.text()).toBe('%PDF-prueba');
    expect((await reabierto.renombrar(archivo.id, 'Contrato')).name).toBe('Contrato.pdf');
    await reabierto.eliminar(archivo.id);
    await expect(almacen.leer(archivo.id)).rejects.toThrow('ya no');
  });
  it('rechaza un archivo grande antes de escribir y no publica lotes que exceden la cuota', async () => {
    const almacen = new AlmacenLocal(); await almacen.eliminar();
    await expect(almacen.guardar([{ name: 'grande.pdf', blob: new Blob([new Uint8Array(MAXIMO_ARCHIVO + 1)]) }], false)).rejects.toThrow('50 MB');
    await expect(almacen.guardar([{ name: 'salida.pdf', blob: new Blob([new Uint8Array(CUOTA_LOCAL + 1)]) }], true)).rejects.toThrow('250 MB');
    expect(await almacen.todos()).toEqual([]);
  });
});

it('persiste los límites, admite una tanda parcial y conserva los archivos al bajar la cuota', async () => {
  const almacen = new AlmacenLocal();
  await almacen.eliminar();
  const entrada = (name: string, size: number) => ({ name, blob: new Blob([new Uint8Array(size)]) });
  const senal = new AbortController().signal;
  const consulta = { ahora: 50001, proceso: 'limites', comprobar: false, renovar: false };
  try {
    await expect(almacen.cambiarLimites({ archivo: 2 * MIB, espacio: MIB })).rejects.toMatchObject({ estado: 422 });
    await almacen.cambiarLimites({ archivo: MIB, espacio: 2 * MIB });
    const reabierto = new AlmacenLocal();
    expect(await reabierto.sesion(consulta)).toMatchObject({ limites: { archivo: MIB, espacio: 2 * MIB } });
    const { archivos, rechazados } = await reabierto.subir([
      entrada('una.pdf', MIB), entrada('grande.pdf', MIB + 1), entrada('dos.pdf', MIB),
      entrada('sin-espacio.pdf', 1), entrada('vacio.pdf', 0),
    ], senal);
    expect(archivos.map(a => a.name)).toEqual(['una.pdf', 'dos.pdf']);
    expect(rechazados.map(a => [a.indice, a.status])).toEqual([[1, 413], [3, 413], [4, 400]]);
    await reabierto.cambiarLimites({ archivo: MIB, espacio: MIB });
    expect(await almacen.usado()).toBe(2 * MIB);
    await expect(almacen.guardar([entrada('salida.pdf', 1)], true, senal)).rejects.toMatchObject({ estado: 413 });
    expect((await almacen.todos()).map(a => a.name).sort()).toEqual(['dos.pdf', 'una.pdf']);
    await almacen.eliminar();
    expect(await reabierto.sesion(consulta)).toMatchObject({ usado: 0, limites: { archivo: MIB, espacio: MIB } });
  } finally {
    await almacen.cambiarLimites(LIMITES_LOCALES_DE_SERIE);
    await almacen.eliminar();
  }
});

it('conserva los datos anteriores y aplica la inactividad o el reinicio cuando se eligen', async () => {
  const almacen = new AlmacenLocal();
  await almacen.eliminar();
  const guardar = async () => (await almacen.guardar([{ name: 'uno.pdf', blob: new Blob(['PDF']) }], false))[0];
  const estado = (ahora: number, proceso = 'primero') => ({ ahora, proceso, comprobar: true, renovar: false });
  const archivo = await guardar();
  expect(await almacen.sesion(estado(10000, 'nuevo'))).toMatchObject({ usado: 3, retencion: null, vencida: false });
  expect(await almacen.sesion({ ...estado(10000), retencion: 'horas_2' })).toMatchObject({ caduca: 17200 });
  expect(await almacen.sesion({ ...estado(16000), renovar: true })).toMatchObject({ caduca: 23200 });
  expect(await almacen.sesion(estado(23199))).toMatchObject({ usado: 3, caduca: 23200 });
  expect(await almacen.sesion(estado(23200))).toMatchObject({ usado: 0, vencida: true, caduca: null });
  await expect(almacen.leer(archivo.id)).rejects.toThrow('ya no');
  const siguiente = await guardar();
  await almacen.sesion({ ...estado(24000), retencion: 'al_reiniciar' });
  expect(await almacen.sesion(estado(50000))).toMatchObject({ usado: 3, vencida: false });
  const reabierto = new AlmacenLocal();
  expect(await reabierto.sesion(estado(50001, 'nuevo'))).toMatchObject({ usado: 0, retencion: 'al_reiniciar', vencida: true });
  await expect(almacen.leer(siguiente.id)).rejects.toThrow('ya no');
  await almacen.sesion({ ...estado(50001, 'nuevo'), retencion: null });
});

it('reabre las salidas confirmadas de un trabajo en orden y evita reponer la sesión al terminar tarde', async () => {
  const anterior = indexedDB;
  const { IDBFactory } = await import('fake-indexeddb');
  globalThis.indexedDB = new IDBFactory();
  try {
    const solicitud = indexedDB.open('caja-android', 2);
    solicitud.onupgradeneeded = () => {
      solicitud.result.createObjectStore('archivos', { keyPath: 'id' });
      solicitud.result.createObjectStore('cuota').put(0, 'usado');
    };
    await new Promise<void>((resolver, rechazar) => {
      solicitud.onsuccess = () => { solicitud.result.close(); resolver(); };
      solicitud.onerror = () => rechazar(solicitud.error);
    });
    const almacen = new AlmacenLocal();
    const id = '1'.repeat(32);
    await almacen.iniciarTrabajo(id, 'Dividir PDF');
    const [primero, segundo] = await almacen.guardar([
      { name: 'uno.pdf', blob: new Blob(['primero']) }, { name: 'dos.pdf', blob: new Blob(['segundo']) },
    ], true, undefined, id);
    await almacen.terminarTrabajo(id, 'parcial');
    const reinicio = new AlmacenLocal();
    await reinicio.renombrar(primero.id, 'renombrado');
    expect(await reinicio.recuperarTrabajos()).toEqual([expect.objectContaining({
      estado: 'parcial', tuvoArchivos: true,
      archivos: [expect.objectContaining({ name: 'renombrado.pdf' }), expect.objectContaining({ id: segundo.id })],
    })]);
    await reinicio.eliminar(primero.id);
    await reinicio.eliminar(segundo.id);
    expect(await reinicio.recuperarTrabajos()).toMatchObject([{ archivos: [], tuvoArchivos: true }]);
    await reinicio.eliminar();
    await almacen.terminarTrabajo(id, 'completado');
    expect(await reinicio.recuperarTrabajos()).toEqual([]);

    await almacen.sesion({ ahora: 50001, proceso: 'anterior', comprobar: false, renovar: true, retencion: 'al_reiniciar' });
    await almacen.iniciarTrabajo(id, 'Generar códigos QR');
    expect(await reinicio.sesion({ ahora: 50002, proceso: 'nuevo', comprobar: true, renovar: false }))
      .toMatchObject({ usado: 0, vencida: true });
    expect(await reinicio.recuperarTrabajos()).toEqual([]);
  } finally { globalThis.indexedDB = anterior; }
});

it('confirma cada paso del lote junto a sus resultados, incluso con una repetición simultánea', async () => {
  const almacen = new AlmacenLocal();
  await almacen.eliminar();
  const id = '1'.repeat(32);
  const primera = '2'.repeat(32), segunda = '3'.repeat(32);
  const plan = loteReanudable('extraer-imagenes', { formato: 'PNG' }, [primera, segunda])!;
  const salida = { name: 'recurso.png', blob: new Blob(['imagen']) };
  try {
    await almacen.iniciarTrabajo(id, 'Extraer imágenes', undefined, plan);
    const guardar = () => almacen.guardar([salida], true, undefined, id, { slug: plan.slug, entrada: primera });
    const resultados = await Promise.allSettled([guardar(), guardar()]);
    expect(resultados.map(resultado => resultado.status)).toEqual(['fulfilled', 'rejected']);
    expect(resultados[1]).toMatchObject({ reason: { estado: 409 } });
    const reabierto = new AlmacenLocal();
    expect(await reabierto.usado()).toBe(6);
    expect(await reabierto.recuperarTrabajos()).toMatchObject([{ estado: 'en-curso',
      reanudacion: { pendientes: [segunda] }, archivos: [{ name: 'recurso.png' }] }]);
    await reabierto.guardar([], true, undefined, id, { slug: plan.slug, entrada: segunda });
    expect(await reabierto.recuperarTrabajos()).toMatchObject([{ estado: 'completado', reanudacion: undefined,
      archivos: [{ name: 'recurso.png' }] }]);
    expect(await reabierto.usado()).toBe(6);
    expect(loteReanudable('proteger-pdf', { password: 'ejemplo' }, [primera, segunda])).toBeUndefined();
    expect(loteReanudable('extraer-imagenes', { formato: 'PNG', password: 'ejemplo' }, [primera, segunda])).toBeUndefined();
  } finally { await almacen.eliminar(); }
});

it('recupera la carpeta de los resultados y al reanudar sólo la usa si es común a las entradas', async () => {
  const almacen = new AlmacenLocal();
  await almacen.eliminar();
  const id = '1'.repeat(32);
  const blob = new Blob(['documento']);
  const [primero, segundo, distinto, anterior] = await almacen.guardar([
    { name: 'uno.pdf', blob, idCarpetaOriginal: 'autorizada' },
    { name: 'dos.pdf', blob, idCarpetaOriginal: 'autorizada' },
    { name: 'otro.pdf', blob, idCarpetaOriginal: 'distinta' },
    { name: 'anterior.pdf', blob },
  ], false);
  const salida = { name: 'recurso.png', blob };
  const plan = loteReanudable('extraer-imagenes', { formato: 'PNG' }, [primero.id, segundo.id])!;
  try {
    await almacen.iniciarTrabajo(id, 'Extraer imágenes', undefined, plan);
    await almacen.guardar([salida], true, undefined, id, { slug: plan.slug, entrada: primero.id }, [primero.id]);
    const reabierto = new AlmacenLocal();
    await reabierto.guardar([salida], true, undefined, id, { slug: plan.slug, entrada: segundo.id }, [segundo.id]);
    expect(await reabierto.recuperarTrabajos()).toMatchObject([{ estado: 'completado', archivos: [
      { idCarpetaOriginal: 'autorizada' }, { idCarpetaOriginal: 'autorizada' },
    ] }]);
    const [comun] = await reabierto.guardar([salida], true, undefined, undefined, undefined, [primero.id, segundo.id]);
    expect(comun.idCarpetaOriginal).toBe('autorizada');
    for (const idSinOrigenComun of [distinto.id, anterior.id, '2'.repeat(32)]) {
      const [mixto] = await reabierto.guardar([salida], true, undefined, undefined, undefined, [primero.id, idSinOrigenComun]);
      expect(mixto.idCarpetaOriginal).toBeUndefined();
    }
  } finally { await almacen.eliminar(); }
});

it('aplaza la limpieza mientras se ejecuta una operación y renueva al finalizar', async () => {
  const almacen = new AlmacenLocal();
  const sesion = new SesionTrabajoLocal(almacen);
  const reloj = vi.spyOn(Date, 'now').mockReturnValue(10_000_000);
  vi.stubGlobal('navigator', { locks: { request: async <T>(
    _nombre: string, opciones: LockOptions, usar: (bloqueo: object) => Promise<T>,
  ) => {
    const resultado = await usar({});
    if (opciones.mode === 'shared') {
      const estado = await almacen.sesion({ ahora: 20000, proceso: '', comprobar: false, renovar: false });
      expect(estado).toMatchObject({ usado: 3, caduca: 27200 });
    }
    return resultado;
  } } });
  try {
    await almacen.eliminar();
    const [archivo] = await almacen.guardar([{ name: 'uno.pdf', blob: new Blob(['PDF']) }], false);
    await sesion.consultar(true, 'horas_2');
    let entrar!: () => void;
    let salir!: () => void;
    const iniciado = new Promise<void>(resolve => { entrar = resolve; });
    const fin = new Promise<void>(resolve => { salir = resolve; });
    const tarea = sesion.ejecutar(async () => {
      entrar();
      await fin;
      return almacen.leer(archivo.id);
    });
    await iniciado;
    reloj.mockReturnValue(20_000_000);
    expect(await sesion.consultar()).toMatchObject({ usado: 3, vencida: false });
    salir();
    expect(await tarea).toMatchObject({ id: archivo.id });
    expect(await sesion.consultar()).toMatchObject({ usado: 3, caduca: 27200, vencida: false });
  } finally {
    await almacen.eliminar();
    await sesion.consultar(true, null);
    reloj.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('notifica y vacía el espacio cuando vence el temporizador sin nuevas peticiones', async () => {
  const almacen = new AlmacenLocal();
  const sesion = new SesionTrabajoLocal(almacen);
  const reloj = vi.spyOn(Date, 'now').mockReturnValue(10_000_000);
  const timers = vi.spyOn(globalThis, 'setTimeout');
  try {
    await almacen.eliminar();
    await almacen.guardar([{ name: 'uno.pdf', blob: new Blob(['PDF']) }], false);
    await sesion.consultar(true, 'horas_2');
    const [comprobar] = timers.mock.calls.findLast(([, espera]) => espera === 7_200_000) ?? [];
    if (typeof comprobar !== 'function') throw new Error('No se programó la caducidad.');
    const vencimiento = firstValueFrom(vencimientoLocal);
    reloj.mockReturnValue(17_200_000);
    comprobar();
    await vencimiento;
    expect(await almacen.usado()).toBe(0);
  } finally {
    await sesion.consultar(true, null);
    timers.mockRestore();
    reloj.mockRestore();
  }
});

it('migra una base v1 y mantiene la cuota con altas concurrentes, rechazos, bajas y vaciado', async () => {
  const anterior = indexedDB;
  const { IDBFactory } = await import('fake-indexeddb');
  globalThis.indexedDB = new IDBFactory();
  try {
    const solicitud = indexedDB.open('caja-android', 1);
    solicitud.onupgradeneeded = () => {
      const store = solicitud.result.createObjectStore('archivos', { keyPath: 'id' });
      store.put({ id: 'heredado', name: 'A.pdf', generated: false, size: 3, blob: new Blob(['ABC']) });
    };
    await new Promise<void>((ok, mal) => {
      solicitud.onsuccess = () => { solicitud.result.close(); ok(); };
      solicitud.onerror = () => mal(solicitud.error);
    });
    const a = new AlmacenLocal(), b = new AlmacenLocal();
    expect(await a.usado()).toBe(3);
    expect(await (await b.leer('heredado')).blob.text()).toBe('ABC');
    await Promise.all([a.guardar([{ name: 'B', blob: new Blob(['bb']) }], false),
      b.guardar([{ name: 'C', blob: new Blob(['ccc']) }], true)]);
    expect(await a.usado()).toBe(8);
    await expect(b.guardar([{ name: 'grande', blob: new Blob([new Uint8Array(CUOTA_LOCAL)]) }], true)).rejects.toThrow('250 MB');
    expect(await a.usado()).toBe(8);
    await Promise.all([a.eliminar('heredado'), b.eliminar('heredado')]);
    expect(await a.usado()).toBe(5);
    expect(await a.usado()).toBe((await b.todos()).reduce((n, archivo) => n + archivo.size, 0));
    await b.eliminar();
    expect(await a.usado()).toBe(0);
  } finally { globalThis.indexedDB = anterior; }
});
