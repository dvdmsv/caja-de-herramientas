import { CierresService } from './cierres';

const trabajo = { operacion: 'comprimir-pdf', archivos: { cantidad: 1, extensiones: ['pdf'] } };

describe('cierres inesperados', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it('avisa si la pestaña se cayó con un trabajo en marcha, y sólo una vez', async () => {
    new CierresService().empezar(trabajo);
    expect(await new CierresService().recuperar()).toEqual({ cierre: 'pestana', ...trabajo });
    expect(await new CierresService().recuperar()).toBeUndefined();
  });

  it('no avisa si el trabajo acabó, si se salió con normalidad o si estaba en segundo plano', async () => {
    new CierresService().empezar(trabajo)();
    expect(await new CierresService().recuperar()).toBeUndefined();

    const normal = new CierresService();
    await normal.recuperar();
    normal.empezar(trabajo);
    window.dispatchEvent(new Event('pagehide'));
    expect(sessionStorage).toHaveLength(0);

    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    new CierresService().empezar(trabajo);
    visible.mockRestore();
    expect(await new CierresService().recuperar()).toBeUndefined();
  });

  it('una pestaña duplicada no es una caída: la original contesta', async () => {
    const original = new CierresService();
    await original.recuperar();
    original.empezar(trabajo);
    expect(await new CierresService().recuperar()).toBeUndefined();
  });

  it('en Windows y Android lo confirma la parte nativa, y aquí se sabe qué se hacía', async () => {
    const caida = new CierresService();
    await caida.recuperar(async () => null);
    (caida as unknown as { canal: BroadcastChannel }).canal.close();
    caida.empezar(trabajo);
    sessionStorage.clear();
    expect(await new CierresService().recuperar(async () => ({ cierre: 'aplicacion', motivo: 'error' })))
      .toEqual({ cierre: 'aplicacion', motivo: 'error', ...trabajo });
    // Sin confirmación (se apagó el equipo) no se avisa, y los restos se retiran.
    expect(localStorage).toHaveLength(0);
    expect(await new CierresService().recuperar(async () => { throw new Error('sin puente'); })).toBeUndefined();
  });
});
