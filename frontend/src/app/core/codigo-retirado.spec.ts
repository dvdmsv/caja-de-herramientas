import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationError } from '@angular/router';

import Swal from 'sweetalert2';

import { alFallarLaNavegacion, faltaElCodigo } from './codigo-retirado';

const RETIRADO = new TypeError('Failed to fetch dynamically imported module: http://caja/chunk-A.js');

describe('código retirado por un despliegue', () => {
  const ir = vi.fn();
  const aviso = vi.spyOn(Swal, 'fire').mockResolvedValue({} as never);
  const fallar = (error: unknown = RETIRADO) => TestBed.runInInjectionContext(() =>
    alFallarLaNavegacion(new NavigationError(1, '/herramientas/unir-pdf?a=1', error)));

  beforeEach(() => {
    ir.mockReset();
    aviso.mockClear();
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [{ provide: DOCUMENT, useValue:
      { baseURI: 'http://caja/', defaultView: { location: { assign: ir } }, querySelectorAll: () => [] } }] });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reconoce lo que dice cada navegador y nada más', () => {
    expect(faltaElCodigo(RETIRADO)).toBe(true);
    expect(faltaElCodigo(new TypeError('error loading dynamically imported module: x'))).toBe(true);
    expect(faltaElCodigo(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(faltaElCodigo(new Error('otro fallo'))).toBe(false);
  });

  it('carga entera la dirección a la que se iba', async () => {
    await fallar();
    expect(ir).toHaveBeenCalledExactlyOnceWith('http://caja/herramientas/unir-pdf?a=1');
    expect(aviso).not.toHaveBeenCalled();
  });

  it('si después de recargar sigue faltando, avisa en vez de repetir', async () => {
    await fallar();
    await fallar();
    expect(ir).toHaveBeenCalledTimes(1);
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it('otro despliegue más tarde vuelve a recargar', async () => {
    await fallar();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    await fallar();
    vi.mocked(Date.now).mockRestore();
    expect(ir).toHaveBeenCalledTimes(2);
  });

  it('sin conexión conserva la página y lo dice', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await fallar();
    expect(ir).not.toHaveBeenCalled();
    expect(JSON.stringify(aviso.mock.calls[0])).toContain('el servidor no responde');
  });

  it('otros fallos no recargan', async () => {
    await fallar(new Error('otro'));
    expect(ir).not.toHaveBeenCalled();
  });
});
