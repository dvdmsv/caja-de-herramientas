import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BovedaService } from '../../src/app/core/boveda.service';
import { AlmacenBovedaLocal } from '../../src/app/core/boveda/almacen-local';
import { BOVEDA_DE_LA_0_3_0 } from '../../src/app/core/boveda/boveda-de-prueba';

const contrasena = 'contraseña de la 0.3.0';
let servicios: BovedaService[];
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  servicios = [];
});
afterEach(() => {
  servicios.forEach(servicio => servicio.cerrar());
  vi.unstubAllGlobals();
});

function boveda() {
  const servicio = new BovedaService();
  servicios.push(servicio);
  return servicio;
}

it('abre una copia antigua de Windows y escribe un único sobre cifrado que se puede reabrir', async () => {
  const inicial = boveda();
  await inicial.comprobar();
  expect(inicial.estado).toBe('sin-crear');
  await inicial.importar(BOVEDA_DE_LA_0_3_0, contrasena);
  expect(await inicial.exportar()).toBe(BOVEDA_DE_LA_0_3_0);

  const otra = boveda();
  await otra.comprobar();
  await otra.abrir(contrasena);
  await Promise.all([
    inicial.guardarSecreto({ nombre: 'Servicio de prueba', secreto: 'valor que debe cifrarse' }),
    otra.guardarFirma(new Blob(['imagen de prueba'], { type: 'image/png' }), 'Rúbrica de prueba'),
  ]);
  const cifrada = await new AlmacenBovedaLocal().leer();
  expect(JSON.parse(cifrada!).formato).toBe(2);
  expect(cifrada).not.toContain('valor que debe cifrarse');
  expect(cifrada).not.toContain('Rúbrica de prueba');
  const reabierta = boveda();
  await reabierta.comprobar();
  expect(reabierta.estado).toBe('cerrada');
  await reabierta.abrir(contrasena);
  expect(reabierta.contenido.certificados.map(certificado => certificado.titular)).toEqual(['PEPA PÉREZ']);
  expect(reabierta.contenido.secretos.map(secreto => secreto.secreto)).toEqual(['valor que debe cifrarse']);
  expect(reabierta.contenido.firmas.map(firma => firma.nombre)).toEqual(['La de siempre', 'Rúbrica de prueba']);

  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async () => cifrada });
  const windows = boveda();
  await windows.abrir(contrasena);
  expect(windows.contenido).toEqual(reabierta.contenido);
});

it('no aplica una escritura desactualizada ni borra una revisión posterior', async () => {
  const a = new AlmacenBovedaLocal(), b = new AlmacenBovedaLocal();
  expect(await a.reemplazar('primera', null)).toBe(true);
  expect(await b.reemplazar('segunda', 'primera')).toBe(true);
  expect(await a.reemplazar(null, 'primera')).toBe(false);
  expect(await a.reemplazar('otra', 'primera')).toBe(false);
  expect(await a.leer()).toBe('segunda');
});
