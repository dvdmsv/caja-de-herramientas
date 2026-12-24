import '@angular/compiler';
import 'fake-indexeddb/auto';
import { HttpHeaders, HttpRequest } from '@angular/common/http';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { LocalService } from '../../src/app/core/local/local.service';
import { AlmacenLocal } from '../../src/app/core/local/almacen';
import { crearZip } from '../../src/app/core/local/zip';
import type { HeicDecodificado, PeticionMotor } from '../../src/app/core/local/tipos';
import type { InformarFaseNativa } from '../../src/app/core/local/transferencia-nativa';

const puente = vi.hoisted(() => ({ heicAJpeg: vi.fn(), heicAPng: vi.fn(), operarFirma: vi.fn() }));
vi.mock('../../src/app/core/local/android', () => ({ heicAJpeg: puente.heicAJpeg, heicAPng: puente.heicAPng }));
vi.mock('../../src/app/core/local/firmas-digitales', () => ({ operarFirma: puente.operarFirma }));

let servicio: LocalService;
function peticion(url: string, body?: unknown, id?: string) {
  const headers = id ? new HttpHeaders({ 'X-Trabajo-Id': id }) : undefined;
  return servicio.atender(new HttpRequest('POST', url, body, { headers }), new AbortController().signal);
}
function progreso(id: string) {
  return servicio.atender(new HttpRequest('GET', `/api/progreso/${id}`), new AbortController().signal);
}
function cancelar(id: string) {
  return peticion(`/api/progreso/${id}/cancelar`);
}
function vaciar() {
  return servicio.atender(new HttpRequest('DELETE', '/api/session'), new AbortController().signal);
}
function cargar(file: File) {
  const form = new FormData();
  form.append('files', file);
  return peticion('/api/files', form) as Promise<{ files: { id: string; name: string }[] }>;
}
beforeEach(async () => {
  servicio = new LocalService();
  await vaciar();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('valida la petición de tablas antes de abrir el primer archivo y sólo lee ese archivo', async () => {
  const { extraerTablas } = await import('../../src/app/core/local/extraer-tablas');
  const m = await import('mupdf');
  const ruta = '/api/tools/extraer-tablas';
  const noDisponible = 'f'.repeat(32);
  const leer = vi.spyOn(AlmacenLocal.prototype, 'leer');
  for (const operacion of [ruta, ruta + '/inspeccionar']) {
    for (const file_ids of [null, [], [5], ['inválido']]) {
      await expect(peticion(operacion, { file_ids })).rejects.toMatchObject({ estado: 400 });
    }
  }
  await expect(peticion(ruta, { file_ids: [noDisponible], formato: ['xlsx'] })).rejects.toMatchObject({ estado: 400 });
  expect(leer).not.toHaveBeenCalled();
  await expect(peticion(ruta, { file_ids: [noDisponible] })).rejects.toMatchObject({ estado: 404 });

  const muestra = readFileSync(new URL('../../../docs/paridad/tablas-celdas-referencia.pdf', import.meta.url));
  const { files: [archivo] } = await cargar(new File([muestra], 'tablas.pdf', { type: 'application/pdf' }));
  vi.stubGlobal('Worker', class {
    onmessage?: (evento: MessageEvent) => void;
    postMessage(entrada: PeticionMotor) {
      void extraerTablas(m, entrada, () => {}).then(resultado => {
        this.onmessage?.(new MessageEvent('message', { data: { tipo: 'resultado', resultado } }));
      });
    }
    terminate() {}
  });
  leer.mockClear();
  const file_ids = [archivo.id, noDisponible];
  await expect(peticion(ruta + '/inspeccionar', { file_ids, formato: null })).resolves.toMatchObject({ total: 2 });
  await expect(peticion(ruta, { file_ids, formato: 'json' })).resolves.toMatchObject({ files: [{ name: 'tablas-tablas.json' }] });
  expect(leer.mock.calls).toEqual([[archivo.id], [archivo.id]]);
});

it('inspecciona el HEIC original y pide al motor nativo un PNG con los cambios seleccionados', async () => {
  const bytes = readFileSync(new URL('../../android/app/src/androidTest/assets/gps-fecha.heic', import.meta.url));
  const file = new File([bytes], 'original.heic', { type: 'image/heic' });
  const { files: [original] } = await cargar(file);
  expect(original.name).toBe('original.heic');
  expect(puente.heicAJpeg).not.toHaveBeenCalled();

  const metadatos = { ubicacion: true, campos: [{ clave: 'gps' }, { clave: 'exif:306' }] };
  puente.operarFirma.mockImplementation(async (entrada, _operacion, opciones) => {
    expect(await entrada.blob.arrayBuffer()).toEqual(await file.arrayBuffer());
    if (opciones.inspeccionar) return { metadatos };
    expect(opciones).toMatchObject({ seleccion: ['gps'], cambios: { 'exif:306': '2026:12:07 09:00:00' }, heic_a_png: true });
    return { archivo: { name: 'temporal.png', blob: new Blob(['píxeles'], { type: 'image/png' }) } };
  });
  const ruta = '/api/tools/limpiar-metadatos';
  const opciones = { file_ids: [original.id] };
  await expect(peticion(ruta + '/inspeccionar', opciones)).resolves.toEqual({
    metadatos: [{ id: original.id, archivo: original.name, ...metadatos }],
  });
  const limpio = await peticion(ruta, { ...opciones, seleccion: { [original.id]: ['gps'] },
    cambios: { [original.id]: { 'exif:306': '2026:12:07 09:00:00' } } }) as { files: { name: string }[] };
  expect(limpio.files[0].name).toBe('original-sin-metadatos.png');
});

it('el vaciado invalida tanto una importación retenida como un QR que espera al motor ocupado', async () => {
  const subir = AlmacenLocal.prototype.subir;
  let soltar!: () => void;
  const retenido = new Promise<void>(resolver => { soltar = resolver; });
  vi.spyOn(AlmacenLocal.prototype, 'subir').mockImplementationOnce(async function (...args) {
    await retenido;
    return subir.apply(this, args);
  });
  const importacion = cargar(new File(['pendiente'], 'original.heic'));
  const apariciones = vi.fn();
  vi.stubGlobal('Worker', class {
    constructor() { apariciones(); }
    postMessage() {}
    terminate() {}
  });
  const activo = peticion('/api/tools/generar-qr', {});
  await vi.waitFor(() => expect(apariciones).toHaveBeenCalledOnce());
  const enCola = peticion('/api/tools/generar-qr', {});
  const motores = Promise.allSettled([activo, enCola]);
  await vaciar();
  soltar();
  await expect(importacion).rejects.toThrow();
  expect((await motores).map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(apariciones).toHaveBeenCalledOnce();
  expect(await new AlmacenLocal().todos()).toEqual([]);
});

it('confirma el vaciado después de limpiar el motor nativo cancelado', async () => {
  const { files: [archivo] } = await cargar(new File(['contenido'], 'entrada.docx'));
  let terminarLimpieza!: () => void;
  const limpieza = new Promise<void>(resolve => { terminarLimpieza = resolve; });
  const convertir = vi.fn(async (_entrada, _modo, _opciones, signal: AbortSignal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    await limpieza;
    return { archivo: { name: 'entrada.pdf', blob: new Blob(['PDF']) } };
  });
  puente.operarFirma.mockImplementationOnce(convertir);
  const office = peticion('/api/tools/documento-a-pdf', { file_ids: [archivo.id] }, 'office');
  const cancelado = expect(office).rejects.toMatchObject({ status: 409 });
  await vi.waitFor(() => expect(convertir).toHaveBeenCalledOnce());

  const eliminar = vi.spyOn(AlmacenLocal.prototype, 'eliminar');
  const vaciado = vaciar();
  const borroMientrasLimpiaba = eliminar.mock.calls.length > 0;
  terminarLimpieza();
  await Promise.all([cancelado, vaciado]);

  expect(borroMientrasLimpiaba).toBe(false);
  expect(eliminar).toHaveBeenCalledOnce();
  expect(await new AlmacenLocal().todos()).toEqual([]);
});

it('comparte los vaciados simultáneos y conserva una importación que llega durante el borrado', async () => {
  await cargar(new File(['anterior'], 'anterior.pdf'));
  const eliminar = AlmacenLocal.prototype.eliminar;
  let terminarBorrado!: () => void;
  const retenido = new Promise<void>(resolve => { terminarBorrado = resolve; });
  const borrado = vi.spyOn(AlmacenLocal.prototype, 'eliminar').mockImplementation(async function (...args) {
    await retenido;
    return eliminar.apply(this, args);
  });
  const primero = vaciar();
  await vi.waitFor(() => expect(borrado).toHaveBeenCalledOnce());
  const segundo = vaciar();
  const nueva = cargar(new File(['nuevo'], 'nuevo.pdf'));
  const llegoAntes = await Promise.race([
    nueva.then(() => true),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), 80)),
  ]);
  terminarBorrado();
  const [, , { files: [nuevo] }] = await Promise.all([primero, segundo, nueva]);

  expect(llegoAntes).toBe(false);
  expect(borrado).toHaveBeenCalledOnce();
  expect((await new AlmacenLocal().todos()).map(a => a.id)).toEqual([nuevo.id]);
});

it('Comprimir imagen conserva el HEIC original y pide al puente un PNG a tamaño completo', async () => {
  const file = new File(['datos originales de prueba'], 'original.heic', { type: 'image/heic' });
  const { files: [archivo] } = await cargar(file);
  puente.heicAPng.mockResolvedValue(new File(['píxeles'], 'original.png', { type: 'image/png' }));
  const trabajos: { worker: Worker; entrada: PeticionMotor | HeicDecodificado }[] = [];
  vi.stubGlobal('Worker', class {
    postMessage(entrada: PeticionMotor | HeicDecodificado) { trabajos.push({ worker: this as unknown as Worker, entrada }); }
    terminate() {}
  });
  const conversion = peticion('/api/tools/comprimir-imagen', { file_ids: [archivo.id] });
  await vi.waitFor(() => expect(trabajos).toHaveLength(1));
  const [{ worker, entrada }] = trabajos;
  expect(entrada).toMatchObject({
    indicesHeic: [0], archivos: [{ name: 'original.heic' }],
  });
  worker.onmessage!(new MessageEvent('message', { data: { tipo: 'solicitar-heic', indice: 0 } }));
  await vi.waitFor(() => expect(trabajos).toHaveLength(2));
  expect(puente.heicAPng).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'original.heic' }),
    expect.any(AbortSignal), true);
  expect(trabajos[1].entrada).toMatchObject({ tipo: 'heic-decodificado', indice: 0,
    entrada: { name: 'original.png', origen: { name: 'original.heic', size: file.size }, blob: { type: 'image/png' } } });
  worker.onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado: { archivos: [] } } }));
  await conversion;
});

it('Imagen a PDF pide cada HEIC a tamaño completo cuando llega a su página', async () => {
  const [primero, segundo] = await Promise.all(['primero', 'segundo'].map(async nombre => {
    const { files: [archivo] } = await cargar(new File([nombre], nombre + '.heic', { type: 'image/heic' }));
    return archivo.id;
  }));
  puente.heicAPng.mockClear().mockImplementation(async (archivo: File) =>
    new File(['píxeles'], archivo.name.replace('.heic', '.png'), { type: 'image/png' }));
  const mensajes: (PeticionMotor | HeicDecodificado)[] = [];
  let worker: Worker;
  vi.stubGlobal('Worker', class {
    constructor() { worker = this as unknown as Worker; }
    postMessage(mensaje: PeticionMotor | HeicDecodificado) { mensajes.push(mensaje); }
    terminate() {}
  });
  const conversion = peticion('/api/tools/imagen-a-pdf', { file_ids: [primero, segundo] });
  await vi.waitFor(() => expect(mensajes).toHaveLength(1));
  expect(mensajes[0]).toMatchObject({ slug: 'imagen-a-pdf', indicesHeic: [0, 1],
    archivos: [{ name: 'primero.heic' }, { name: 'segundo.heic' }] });
  expect(puente.heicAPng).not.toHaveBeenCalled();

  for (const [indice, nombre] of ['primero', 'segundo'].entries()) {
    worker!.onmessage!(new MessageEvent('message', { data: { tipo: 'solicitar-heic', indice } }));
    await vi.waitFor(() => expect(mensajes).toHaveLength(indice + 2));
    expect(puente.heicAPng).toHaveBeenCalledTimes(indice + 1);
    expect(puente.heicAPng).toHaveBeenLastCalledWith(expect.objectContaining({ name: nombre + '.heic' }),
      expect.any(AbortSignal), true);
    expect(mensajes.at(-1)).toMatchObject({ tipo: 'heic-decodificado', indice,
      entrada: { name: nombre + '.png', origen: { name: nombre + '.heic' } } });
  }
  worker!.onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado: { archivos: [] } } }));
  await conversion;
});

it('Firma manuscrita solicita por separado el trazo y el fondo HEIC a tamaño completo', async () => {
  const [fondo, trazo] = await Promise.all(['fondo', 'trazo'].map(async nombre => {
    const { files: [archivo] } = await cargar(new File([nombre], nombre + '.heic', { type: 'image/heic' }));
    return archivo;
  }));
  puente.heicAPng.mockClear().mockImplementation(async (archivo: File) =>
    new File(['píxeles'], archivo.name.replace('.heic', '.png'), { type: 'image/png' }));
  const mensajes: (PeticionMotor | HeicDecodificado)[] = [];
  let worker: Worker;
  vi.stubGlobal('Worker', class {
    constructor() { worker = this as unknown as Worker; }
    postMessage(mensaje: PeticionMotor | HeicDecodificado) { mensajes.push(mensaje); }
    terminate() {}
  });
  const trabajo = peticion('/api/tools/firmar', { file_ids: [fondo.id], firma_id: trazo.id });
  await vi.waitFor(() => expect(mensajes).toHaveLength(1));
  expect(mensajes[0]).toMatchObject({ slug: 'firmar', indicesHeic: [0, 'firma_id'],
    archivos: [{ name: 'fondo.heic' }], recursos: { firma_id: { name: 'trazo.heic' } } });
  expect(puente.heicAPng).not.toHaveBeenCalled();
  for (const [orden, [indice, nombre]] of ([['firma_id', 'trazo'], [0, 'fondo']] as const).entries()) {
    worker!.onmessage!(new MessageEvent('message', { data: { tipo: 'solicitar-heic', indice } }));
    await vi.waitFor(() => expect(mensajes).toHaveLength(orden + 2));
    expect(puente.heicAPng).toHaveBeenLastCalledWith(expect.objectContaining({ name: nombre + '.heic' }),
      expect.any(AbortSignal), true);
    expect(mensajes.at(-1)).toMatchObject({ tipo: 'heic-decodificado', indice,
      entrada: { name: nombre + '.png', origen: { name: nombre + '.heic' } } });
  }
  worker!.onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado: { archivos: [] } } }));
  await trabajo;
});

it('firma dos veces y decodifica también el HEIC de la segunda', async () => {
  const [fondo, trazo, otra] = await Promise.all(['fondo', 'trazo', 'otra'].map(async nombre => {
    const { files: [archivo] } = await cargar(new File([nombre], nombre + '.heic', { type: 'image/heic' }));
    return archivo;
  }));
  puente.heicAPng.mockClear().mockImplementation(async (archivo: File) =>
    new File(['píxeles'], archivo.name.replace('.heic', '.png'), { type: 'image/png' }));
  const mensajes: (PeticionMotor | HeicDecodificado)[] = [];
  let worker: Worker;
  vi.stubGlobal('Worker', class {
    constructor() { worker = this as unknown as Worker; }
    postMessage(mensaje: PeticionMotor | HeicDecodificado) { mensajes.push(mensaje); }
    terminate() {}
  });
  const trabajo = peticion('/api/tools/firmar', { file_ids: [fondo.id], firmas: [{ firma_id: trazo.id }, { firma_id: otra.id, pagina: 2 }] });
  await vi.waitFor(() => expect(mensajes).toHaveLength(1));
  expect(mensajes[0]).toMatchObject({ slug: 'firmar', indicesHeic: [0, 'firma_id', 'firma_id_2'],
    archivos: [{ name: 'fondo.heic' }], recursos: { firma_id: { name: 'trazo.heic' }, firma_id_2: { name: 'otra.heic' } } });
  expect(puente.heicAPng).not.toHaveBeenCalled();
  for (const [orden, [indice, nombre]] of ([['firma_id', 'trazo'], [0, 'fondo'], ['firma_id_2', 'otra']] as const).entries()) {
    worker!.onmessage!(new MessageEvent('message', { data: { tipo: 'solicitar-heic', indice } }));
    await vi.waitFor(() => expect(mensajes).toHaveLength(orden + 2));
    expect(puente.heicAPng).toHaveBeenLastCalledWith(expect.objectContaining({ name: nombre + '.heic' }),
      expect.any(AbortSignal), true);
    expect(mensajes.at(-1)).toMatchObject({ tipo: 'heic-decodificado', indice,
      entrada: { name: nombre + '.png', origen: { name: nombre + '.heic' } } });
  }
  worker!.onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado: { archivos: [] } } }));
  await trabajo;
});

it('Imagen a PDF rechaza 201 entradas antes de abrirlas o decodificarlas', async () => {
  const leer = vi.spyOn(AlmacenLocal.prototype, 'leer');
  await expect(peticion('/api/tools/imagen-a-pdf', { file_ids: Array(201).fill('a'.repeat(32)) }))
    .rejects.toMatchObject({ estado: 413, message: 'Se pueden unir hasta 200 imágenes de una vez.' });
  expect(leer).not.toHaveBeenCalled();
});

it('espera a la vista previa y exporta un ZIP con los bytes correctos', async () => {
  const { files: [archivo] } = await cargar(new File(['contenido'], 'entrada.pdf'));
  const trabajos: { worker: Worker; peticion: PeticionMotor }[] = [];
  vi.stubGlobal('Worker', class {
    postMessage(peticion: PeticionMotor) { trabajos.push({ worker: this as unknown as Worker, peticion }); }
    terminate() {}
  });
  const opciones = { file_ids: [archivo.id] };
  const previa = peticion('/api/tools/numerar-paginas/previsualizar', opciones);
  await vi.waitFor(() => expect(trabajos).toHaveLength(1));
  const zip = peticion('/api/files/zip', opciones);
  const vista = new Blob(['vista']);
  trabajos[0].worker.onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado: { archivos: [{ name: 'vista.png', blob: vista }] } } }));
  expect(await previa).toBe(vista);
  await vi.waitFor(() => expect(trabajos).toHaveLength(2));
  const segundo = trabajos[1];
  expect(segundo.peticion.slug).toBe('zip');
  const resultado = await crearZip(segundo.peticion.archivos, 'lote.zip');
  segundo.worker.onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado } }));
  const salida = await zip as { files: { id: string }[] };
  const contenido = await new AlmacenLocal().leer(salida.files[0].id);
  expect(new TextDecoder().decode(unzipSync(new Uint8Array(await contenido.blob.arrayBuffer()))['entrada.pdf'])).toBe('contenido');
});

it('permite cancelar por id durante la espera y conserva el turno de los demás trabajos', async () => {
  const workers: Worker[] = [];
  vi.stubGlobal('Worker', class {
    postMessage() { workers.push(this as unknown as Worker); }
    terminate() {}
  });
  const primero = peticion('/api/tools/generar-qr', {}, 'primero');
  await vi.waitFor(() => expect(workers).toHaveLength(1));
  const segundo = peticion('/api/tools/generar-qr', {}, 'segundo');
  const tercero = peticion('/api/tools/generar-qr', {}, 'tercero');
  expect(await progreso('segundo')).toMatchObject({ estado: { etapa: 'Esperando turno', cancelable: true } });
  const cancelado = expect(segundo).rejects.toMatchObject({ status: 409 });
  await cancelar('segundo');
  await cancelado;
  expect(workers).toHaveLength(1);
  expect(await progreso('segundo')).toEqual({ estado: null });
  const resultado = { archivos: [{ name: 'qr.png', blob: new Blob(['QR']) }] };
  workers[0].onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado } }));
  await primero;
  await vi.waitFor(() => expect(workers).toHaveLength(2));
  workers[1].onmessage!(new MessageEvent('message', { data: { tipo: 'resultado', resultado } }));
  await tercero;
  expect(await new AlmacenLocal().todos()).toHaveLength(2);
});

it('cancela el motor nativo con el mismo 409 que un worker y descarta su salida', async () => {
  const { files: [archivo] } = await cargar(new File(['contenido'], 'entrada.docx'));
  const convertir = vi.fn((_entrada, _modo, _opciones, signal: AbortSignal) =>
    new Promise(resolve => {
      signal.addEventListener('abort', () => resolve({ archivo: { name: 'entrada.pdf', blob: new Blob(['PDF']) } }), { once: true });
    }));
  puente.operarFirma.mockImplementationOnce(convertir);
  const conversion = peticion('/api/tools/documento-a-pdf', { file_ids: [archivo.id] }, 'office');
  const cancelado = expect(conversion).rejects.toMatchObject({ status: 409 });
  await vi.waitFor(() => expect(convertir).toHaveBeenCalledOnce());
  await cancelar('office');
  await cancelado;
  expect((await new AlmacenLocal().todos()).map(a => a.name)).toEqual(['entrada.docx']);
});

it('identifica el documento que falla y sólo publica los PDF de un lote completo', async () => {
  const ruta = '/api/tools/documento-a-pdf';
  const { files: [primero] } = await cargar(new File(['primer documento'], 'primero.docx'));
  const { files: [segundo] } = await cargar(new File(['segundo documento'], 'segundo.xlsx'));
  const almacen = new AlmacenLocal();
  const cuota = await almacen.usado();
  const convertir = (name: string) => ({ archivo: { name, blob: new Blob(['PDF'], { type: 'application/pdf' }) } });
  const peticionLote = { file_ids: [primero.id, segundo.id] };

  await expect(peticion(ruta, { file_ids: [primero.id, 12] })).rejects.toMatchObject({ estado: 400 });
  puente.operarFirma.mockResolvedValueOnce(convertir('primero.pdf')).mockRejectedValueOnce(new Error('El archivo está dañado.'));
  await expect(peticion(ruta, peticionLote)).rejects.toMatchObject({
    estado: 422, message: 'No se ha podido convertir "segundo.xlsx". El archivo está dañado.',
  });
  puente.operarFirma.mockResolvedValueOnce(convertir('primero.pdf')).mockResolvedValueOnce({});
  await expect(peticion(ruta, peticionLote)).rejects.toMatchObject({ estado: 422, message: expect.stringContaining('segundo.xlsx') });
  expect((await almacen.todos()).map(a => a.name).sort()).toEqual(['primero.docx', 'segundo.xlsx']);
  expect(await almacen.usado()).toBe(cuota);
  expect(await (await almacen.leer(primero.id)).blob.text()).toBe('primer documento');
  expect(await (await almacen.leer(segundo.id)).blob.text()).toBe('segundo documento');

  puente.operarFirma.mockResolvedValueOnce(convertir('primero.pdf')).mockResolvedValueOnce(convertir('segundo.pdf'));
  await expect(peticion(ruta, peticionLote)).resolves.toMatchObject({ files: [{ name: 'primero.pdf' }, { name: 'segundo.pdf' }] });
});

it('informa de la fase nativa y espera su limpieza antes de arrancar la siguiente operación', async () => {
  const { files: [archivo] } = await cargar(new File(['contenido'], 'entrada.docx'));
  let terminarMotor!: () => void;
  const limpieza = new Promise<void>(resolve => { terminarMotor = resolve; });
  const recibida = vi.fn();
  puente.operarFirma.mockImplementationOnce(async (_entrada, _modo, _opciones, signal: AbortSignal,
    _puente, informar: InformarFaseNativa) => {
    informar('entrada', 1, 2);
    await new Promise<void>(resolve => {
      recibida.mockImplementation(() => {
        informar('motor');
        resolve();
      });
    });
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    await limpieza;
    return { archivo: { name: 'entrada.pdf', blob: new Blob(['PDF']) } };
  });
  const motores = vi.fn();
  vi.stubGlobal('Worker', class {
    postMessage() {
      motores();
      const callback = (this as unknown as Worker).onmessage;
      callback?.call(this as unknown as Worker, new MessageEvent('message', {
        data: { tipo: 'resultado', resultado: { archivos: [{ name: 'qr.png', blob: new Blob(['QR']) }] } },
      }));
    }
    terminate() {}
  });
  const office = peticion('/api/tools/documento-a-pdf', { file_ids: [archivo.id] }, 'office');
  const cancelado = expect(office).rejects.toMatchObject({ status: 409 });
  await vi.waitFor(async () => expect(await progreso('office')).toMatchObject({
    estado: { etapa: 'Preparando el archivo', hechos: 1, total: 2, unidad: 'bloques' },
  }));
  recibida();
  expect(await progreso('office')).toMatchObject({ estado: { etapa: 'Convirtiendo documento Office' } });
  const siguiente = peticion('/api/tools/generar-qr', {}, 'siguiente');
  await cancelar('office');
  expect(await progreso('siguiente')).toMatchObject({ estado: { etapa: 'Esperando turno' } });
  expect(motores).not.toHaveBeenCalled();
  terminarMotor();
  await cancelado;
  await siguiente;
  expect((await new AlmacenLocal().todos()).map(a => a.name).sort()).toEqual(['entrada.docx', 'qr.png']);
});

it('revierte archivos y cuota si cancela el trabajo durante la publicación', async () => {
  const { files: [original] } = await cargar(new File(['origen'], 'entrada.pdf'));
  const anadir = IDBObjectStore.prototype.add;
  let alPublicar: Promise<unknown> | undefined;
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (this: IDBObjectStore, ...args) {
    const escritura = anadir.apply(this, args);
    escritura.addEventListener('success', () => {
      alPublicar = progreso('guardar');
      void cancelar('guardar');
    }, { once: true });
    return escritura;
  });
  vi.stubGlobal('Worker', class {
    onmessage?: Worker['onmessage'];
    postMessage() {
      const resultado = { archivos: ['primero.pdf', 'segundo.pdf'].map(name => ({ name, blob: new Blob(['resultado']) })) };
      this.onmessage?.call(this as unknown as Worker, new MessageEvent('message', { data: { tipo: 'resultado', resultado } }));
    }
    terminate() {}
  });
  await expect(peticion('/api/tools/dividir-pdf', { file_ids: [original.id] }, 'guardar')).rejects.toMatchObject({ status: 409 });
  expect(await alPublicar).toMatchObject({ estado: { etapa: 'Guardando resultados', cancelable: true } });
  const almacen = new AlmacenLocal();
  expect((await almacen.todos()).map(a => a.id)).toEqual([original.id]);
  expect(await almacen.usado()).toBe(6);
  const reintento = await peticion('/api/tools/dividir-pdf', { file_ids: [original.id] }, 'guardar') as { files: unknown[] };
  expect(reintento.files).toHaveLength(2);
});
