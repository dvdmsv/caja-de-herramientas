import { expect, test, type Page } from '@playwright/test';

/**
 * El informe de fallos, con la parte nativa imitada. Lo que importa: que diga
 * dónde ha fallado, que no lleve nada de la persona y que no salga solo.
 */
const NOMBRE = 'NOMINA-JUAN-12345678Z.pdf';
const PRIVADO = /NOMINA|JUAN|12345678|clave-secreta/i;

async function imitarTelefono(page: Page, cierre: object = {}): Promise<void> {
  await page.addInitScript(cierreAnterior => {
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Llegadas: ['addListener'], Atajos: ['fijar'],
      Filesystem: ['readdir', 'mkdir', 'writeFile', 'getUri', 'deleteFile'],
      Documentos: ['leerPreferenciaDeGuardado', 'guardar'], Soporte: ['entorno', 'cierre', 'compartir'],
    };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (texto: string) => { sessionStorage.setItem('copiado', texto); },
    } });
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: 'promise' })),
        })),
        nativePromise: async (plugin: string, metodo: string, opciones?: Record<string, string>) => {
          if (plugin === 'Soporte') {
            if (metodo === 'compartir') { sessionStorage.setItem('compartido', opciones!['texto']); return; }
            if (metodo === 'cierre') {
              if (sessionStorage.getItem('cierre-contado')) return {};
              sessionStorage.setItem('cierre-contado', '1');
              return cierreAnterior;
            }
            return { version: '9.8.7', compilacion: 908073, revision: 'abcdef123456', modelo: 'OnePlus ONEPLUS A6003',
              android: '15', sdk: 35, webView: '135.0.7049.4', arquitectura: 'aarch64', memoriaMiB: 6000, nucleos: 8 };
          }
          if (plugin === 'Filesystem') {
            if (metodo === 'readdir') return { files: [] };
            if (metodo === 'getUri') return { uri: `file:///cache/${opciones?.['path']}` };
            if (metodo === 'writeFile' && opciones?.['data']) sessionStorage.setItem('guardado', opciones['data']);
          }
          if (plugin === 'Documentos') {
            return metodo === 'leerPreferenciaDeGuardado' ? { modo: 'preguntar' } : { guardado: true, nombre: opciones?.['nombre'] };
          }
          return undefined;
        },
      },
    });
  }, cierre);
}

const guardado = (page: Page, clave: string) => page.evaluate(k => sessionStorage.getItem(k), clave);

async function fallar(page: Page): Promise<void> {
  await page.goto('/herramientas/numerar-paginas');
  await page.locator('app-file-queue input[type=file]').first()
    .setInputFiles({ name: NOMBRE, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nroto') });
  await expect(page.getByText('Algo ha fallado')).toBeVisible();
}

test('un fallo de dentro ofrece el informe, sin datos de la persona ni peticiones', async ({ page }) => {
  await imitarTelefono(page);
  const peticiones: string[] = [];
  page.on('request', peticion => { if (/^https?:/.test(peticion.url())) peticiones.push(peticion.url()); });
  await fallar(page);
  peticiones.length = 0;
  await page.getByRole('button', { name: 'Ver informe', exact: true }).click();

  const texto = page.getByRole('region', { name: 'Texto del informe' });
  await expect(texto).toContainText('Android · versión 9.8.7 · compilación 908073 · revisión abcdef123456');
  await expect(texto).toContainText('Teléfono: OnePlus ONEPLUS A6003');
  await expect(texto).toContainText('Numerar páginas · HTTP 422 · 1 archivo (pdf), menos de 1 MB');
  await expect(texto).toContainText(/Error · mupdf/);
  const visto = await texto.textContent();
  expect(visto).not.toMatch(PRIVADO);
  expect(await page.evaluate(() => localStorage.getItem('caja-fallos'))).not.toMatch(PRIVADO);

  // Cabe entero en la pantalla, y lo que se toca mide lo que un dedo.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const nombre of ['Compartir', 'Copiar', 'Guardar', 'Cerrar']) {
    const boton = page.locator('.swal2-popup').getByRole('button', { name: nombre, exact: true });
    await boton.scrollIntoViewIfNeeded();
    expect((await boton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole('button', { name: 'Compartir', exact: true }).click();
  await expect.poll(() => guardado(page, 'compartido')).toBe(visto);
  await page.getByRole('button', { name: 'Copiar', exact: true }).click();
  await expect(page.locator('.informe__estado')).toContainText('Copiado');
  expect(await guardado(page, 'copiado')).toBe(visto);
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect.poll(() => guardado(page, 'guardado')).not.toBeNull();
  expect(Buffer.from((await guardado(page, 'guardado'))!, 'base64').toString('utf8')).toBe(visto);
  expect(peticiones.filter(url => !/\/(chunk|worker)-[\w-]+\.js$/.test(url))).toEqual([]);
});

test('lo que arregla la persona no ofrece el informe', async ({ page }) => {
  await imitarTelefono(page);
  await page.goto('/herramientas/proteger-pdf');
  await page.evaluate(() => localStorage.removeItem('caja-fallos'));
  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Ver informe', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Texto del informe' })).toContainText('Sin fallos registrados');
  // Atrás de Android manda un Escape.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Texto del informe' })).toBeHidden();
});

test('se borran los fallos desde Ajustes', async ({ page }) => {
  await imitarTelefono(page);
  await fallar(page);
  await page.getByRole('button', { name: 'Entendido', exact: true }).click();
  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Borrar fallos', exact: true }).click();
  await expect(page.getByText('Fallos borrados.')).toBeVisible();
  await page.getByRole('button', { name: 'Ver informe', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Texto del informe' })).toContainText('Sin fallos registrados');
});

test('tras un cierre inesperado sale una franja, una sola vez y sin quitar el foco', async ({ page }) => {
  await imitarTelefono(page, { cierre: 'aplicacion', motivo: 'error',
    causa: { tipo: 'NullPointerException', puntos: ['MotorOffice:41 convertir', `${NOMBRE}:1 x`] } });
  await page.goto('/');
  const franja = page.locator('.franja');
  await expect(franja).toContainText('La aplicación se cerró de forma inesperada.');
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  for (const boton of await franja.getByRole('button').all()) {
    expect((await boton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await franja.getByRole('button', { name: 'Ver informe' }).click();
  const texto = page.getByRole('region', { name: 'Texto del informe' });
  await expect(texto).toContainText('Cierre inesperado de la aplicación · por un error');
  await expect(texto).toContainText('NullPointerException · MotorOffice:41 convertir');
  await expect(texto).not.toContainText(PRIVADO);
  await expect(franja).toBeHidden();
  await page.reload();
  await expect(page.locator('app-aviso-cierre')).toBeAttached();
  await page.waitForTimeout(600);
  await expect(franja).toBeHidden();
});
