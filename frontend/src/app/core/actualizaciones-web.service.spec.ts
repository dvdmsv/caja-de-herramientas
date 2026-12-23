import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActualizacionesWebService } from './actualizaciones-web.service';

const HTML = `
  <link rel="stylesheet" href="styles-ABCD1234.css">
  <app-root></app-root>
  <script type="module" src="polyfills-ABCDEF12.js"></script>
  <script type="module" src="main-ABCDEF12.js"></script>
`;

function pagina(html: string): Response {
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

describe('ActualizacionesWebService', () => {
  const consultar = vi.fn<typeof fetch>();
  let documento: Document;

  beforeEach(() => {
    consultar.mockReset();
    vi.stubGlobal('fetch', consultar);
    documento = document.implementation.createHTMLDocument();
    documento.head.innerHTML = '<base href="https://caja.example/aplicacion/">';
    documento.body.innerHTML = HTML;
    TestBed.configureTestingModule({ providers: [{ provide: DOCUMENT, useValue: documento }] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.removeItem('caja-actualizaciones-web');
  });

  it('consulta el HTML del despliegue bajo la ruta base y reconoce los mismos recursos', async () => {
    consultar.mockResolvedValue(pagina(HTML + '<link rel="stylesheet" href="./styles-ABCD1234.css">'));
    const servicio = TestBed.inject(ActualizacionesWebService);
    expect(await servicio.buscar()).toBe(false);
    expect(servicio.resultado()).toBe('al-dia');
    expect(String(consultar.mock.calls[0][0])).toBe('https://caja.example/aplicacion/index.html');
    expect(consultar.mock.calls[0][1]).toMatchObject({ cache: 'no-store', mode: 'same-origin', redirect: 'error' });
  });

  it('detecta un despliegue aunque solo haya cambiado la hoja de estilos', async () => {
    consultar.mockResolvedValue(pagina(HTML.replace('styles-ABCD1234', 'styles-FFFF5678')));
    const servicio = TestBed.inject(ActualizacionesWebService);
    expect(await servicio.buscar()).toBe(true);
    expect(servicio.resultado()).toBe('disponible');
  });

  it('rechaza HTML ajeno al despliegue y permite reintentar', async () => {
    consultar
      .mockResolvedValueOnce(pagina(HTML.replace('src="main-', 'src="https://otro.example/main-')))
      .mockResolvedValueOnce(pagina(HTML.replace('<app-root></app-root>', '<p>Mantenimiento</p>')))
      .mockResolvedValueOnce(pagina(HTML.replace('main-ABCDEF12', 'main-FFFF5678')));
    const servicio = TestBed.inject(ActualizacionesWebService);
    for (let intento = 0; intento < 2; intento++) {
      expect(await servicio.buscar()).toBe(false);
      expect(servicio.resultado()).toBe('error');
    }
    expect(await servicio.buscar()).toBe(true);
    expect(servicio.resultado()).toBe('disponible');
  });

  it('omite la consulta cuando la compilación no tiene recursos versionados', async () => {
    documento.body.innerHTML = HTML.replace('main-ABCDEF12.js', 'main.js');
    const servicio = TestBed.inject(ActualizacionesWebService);
    expect(servicio.admiteConsulta).toBe(false);
    expect(await servicio.buscar()).toBe(false);
    expect(consultar).not.toHaveBeenCalled();
  });

  it('consulta al iniciar solo con permiso del usuario y silencia los fallos de red', async () => {
    consultar.mockRejectedValue(new TypeError('Sin conexión'));
    const servicio = TestBed.inject(ActualizacionesWebService);
    await servicio.iniciar();
    expect(consultar).not.toHaveBeenCalled();
    servicio.cambiarAlAbrir(true);
    await servicio.iniciar();
    expect(consultar).toHaveBeenCalledOnce();
    expect(servicio.resultado()).toBeNull();
  });
});
