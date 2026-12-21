import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AvisosTrabajosService } from './avisos-trabajos.service';
import { ApiService, type Resultado } from './api.service';
import type { TrabajoRecuperado } from './historial-trabajos';
import { TrabajosService } from './trabajos.service';
import { UsoService } from './uso.service';
import { avance } from '../shared/progreso';

describe('TrabajosService', () => {
  const avisar = vi.fn(async () => {});
  const vaciada = new Subject<'manual' | 'caducidad'>();
  const salida = { id: 'pdf', name: 'resultado.pdf', size: 12, generated: true };
  const api = {
    historialDeTrabajos: vi.fn(() => of<TrabajoRecuperado[]>([])),
    iniciarHistorial: vi.fn(() => of(undefined)),
    terminarHistorial: vi.fn(() => of(undefined)),
    quitarDelHistorial: vi.fn(() => of(undefined)),
    ejecutar: vi.fn(),
    cancelarTrabajo: vi.fn(() => of(undefined)),
  };
  let trabajos: TrabajosService;

  beforeEach(() => {
    avisar.mockClear();
    api.historialDeTrabajos.mockClear();
    TestBed.configureTestingModule({ providers: [
      { provide: AvisosTrabajosService, useValue: { avisar } },
      { provide: UsoService, useValue: { vaciada, refrescar: () => undefined } },
      { provide: ApiService, useValue: api },
    ] });
    trabajos = TestBed.inject(TrabajosService);
  });

  it('conserva los archivos de un resultado parcial y avisa una sola vez', () => {
    const reloj = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const id = trabajos.iniciar('Unir PDF');
      expect(trabajos.enCurso()).toBe(1);
      reloj.mockReturnValue(11_000);
      trabajos.finalizar(id, 'parcial', [salida], 'Falló un archivo.');
      trabajos.finalizar(id, 'fallido', []);
      expect(trabajos.trabajos()[0]).toMatchObject({ archivos: [salida], estado: 'parcial', mensaje: 'Falló un archivo.' });
      expect(trabajos.enCurso()).toBe(0);
      expect(avisar).toHaveBeenCalledExactlyOnceWith(id, 'Unir PDF', 'parcial', 10_000);
    } finally { reloj.mockRestore(); }
  });

  it('redirige la cancelación al trabajo activo y omite el aviso al cancelarlo', () => {
    const cancelar = vi.fn();
    const id = trabajos.iniciar('Unir PDF', cancelar);
    trabajos.cancelar(id);
    expect(cancelar).not.toHaveBeenCalled();
    trabajos.avanzar(id, avance(null, 0), true, false);
    trabajos.cancelar(id);
    expect(cancelar).toHaveBeenCalledOnce();
    trabajos.finalizar(id, 'cancelado', [salida]);
    trabajos.cancelar(id);
    expect(cancelar).toHaveBeenCalledOnce();
    expect(avisar).not.toHaveBeenCalled();
    expect(trabajos.trabajos()[0]).toMatchObject({ estado: 'cancelado', archivos: [salida] });
  });

  it('descarta el seguimiento y los resultados de la sesión cuando se vacía', () => {
    const id = trabajos.iniciar('Unir PDF');
    vaciada.next('manual');
    trabajos.finalizar(id, 'completado', [salida]);
    expect(trabajos.trabajos()).toEqual([]);
    expect(avisar).not.toHaveBeenCalled();
  });

  it('recupera un lote interrumpido con sus archivos en la sesión, sin enviar un aviso retroactivo', async () => {
    const anterior = { id: 'anterior', herramienta: 'Dividir PDF', inicio: Date.now() - 5000,
      estado: 'en-curso' as const, archivos: [salida], tuvoArchivos: true };
    const id = trabajos.iniciar('Unir PDF');
    api.historialDeTrabajos.mockReturnValueOnce(of([anterior, { ...anterior, id }]));
    await expect(trabajos.recuperar()).resolves.toBe(true);
    expect(trabajos.trabajos()).toMatchObject([
      { id, estado: 'en-curso' },
      { id: anterior.id, estado: 'interrumpido', archivos: [salida], cancelable: false },
    ]);
    expect(avisar).not.toHaveBeenCalled();
  });

  it('descarta una respuesta solicitada antes del vaciado', async () => {
    const pendientes = new Subject<TrabajoRecuperado[]>();
    api.historialDeTrabajos.mockReturnValueOnce(pendientes);
    const recuperando = trabajos.recuperar();
    vaciada.next('manual');
    pendientes.next([{ id: 'anterior', herramienta: 'Dividir PDF', inicio: 1,
      estado: 'completado', archivos: [salida], tuvoArchivos: true }]);
    await expect(recuperando).resolves.toBe(false);
    expect(trabajos.trabajos()).toEqual([]);
  });

  it('conserva el estado completado si se publica la última entrada al pedir la cancelación', async () => {
    vi.stubGlobal('navigator', { locks: { request: async (_nombre: string, _opciones: LockOptions,
      tomar: (bloqueo: object) => Promise<void>) => tomar({}) } });
    const anterior: TrabajoRecuperado = { id: 'lote', herramienta: 'PDF a imagen', estado: 'en-curso', inicio: Date.now(),
      archivos: [salida], tuvoArchivos: true, reanudacion: { slug: 'pdf-a-imagen', opciones: { formato: 'PNG' }, pendientes: ['entrada'] } };
    const pendiente = new Subject<Resultado>();
    let enviar!: () => void;
    const enviado = new Promise<void>(resolver => { enviar = resolver; });
    api.ejecutar.mockImplementationOnce(() => { enviar(); return pendiente; });
    api.historialDeTrabajos.mockReturnValueOnce(of([anterior])).mockReturnValueOnce(of([anterior]));
    try {
      await trabajos.recuperar();
      const reanudar = trabajos.reanudar(anterior.id);
      await enviado;
      trabajos.cancelar(anterior.id);
      const nueva = { ...salida, id: 'imagen', name: 'segundo.png' };
      pendiente.next({ files: [nueva] });
      await reanudar;
      expect(api.cancelarTrabajo).toHaveBeenCalledOnce();
      expect(api.ejecutar).toHaveBeenCalledExactlyOnceWith('pdf-a-imagen', { formato: 'PNG', file_ids: ['entrada'] },
        expect.any(String), anterior.id, 'entrada');
      expect(trabajos.trabajos()).toMatchObject([{ estado: 'completado', archivos: [salida, nueva] }]);
    } finally { vi.unstubAllGlobals(); }
  });
});
