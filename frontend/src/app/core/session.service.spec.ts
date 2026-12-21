import { SessionService } from './session.service';

describe('SessionService', () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it('en la web, la sesión se conserva entre pestañas y visitas', () => {
    const sesion = new SessionService();
    expect(localStorage.getItem('toolbox.session')).toBe(sesion.id);
    expect(sessionStorage.getItem('toolbox.session')).toBeNull();
    expect(new SessionService().id).toBe(sesion.id);
  });

  it('en la aplicación de Windows, cada ventana lleva la suya', () => {
    localStorage.setItem('toolbox.session', 'a'.repeat(32));
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: async () => null };

    const sesion = new SessionService();

    expect(sesion.id).not.toBe('a'.repeat(32));
    expect(sessionStorage.getItem('toolbox.session')).toBe(sesion.id);
    expect(localStorage.getItem('toolbox.session')).toBe('a'.repeat(32));
  });

  it('adopta una sesión anterior al recargar la ventana y conserva el almacenamiento de Web', () => {
    localStorage.setItem('toolbox.session', 'a'.repeat(32));
    const anterior = 'b'.repeat(32);
    expect(() => new SessionService().abrirEnVentana(anterior)).toThrow();
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: async () => null };
    const sesion = new SessionService();
    expect(sesion.permiteRecuperar()).toBe(true);
    sesion.abrirEnVentana(anterior);
    expect(sesion.id).not.toBe(anterior);
    expect(new SessionService().id).toBe(anterior);
    expect(localStorage.getItem('toolbox.session')).toBe('a'.repeat(32));
  });
});
