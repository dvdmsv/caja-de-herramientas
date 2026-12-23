import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

/**
 * El teléfono sin sitio, con el cupo real de Chromium: se dice el motivo, no se
 * pierde lo que había y se puede vaciar. El primer guardado que falla es el que
 * anota la actividad, y su error llegaba sin mensaje.
 */
const elegir = (page: Page, nombre: string, megas: number) =>
  page.locator('app-file-queue input[type=file]').first().setInputFiles({ name: nombre, mimeType: 'text/plain',
    // Al azar: el almacén comprime, y un texto repetido apenas ocuparía.
    buffer: Buffer.from(randomBytes(megas * 750_000).toString('base64')) });

const guardados = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>(ok => {
    const r = indexedDB.open('caja-android'); r.onsuccess = () => ok(r.result);
  });
  const ids = await new Promise<IDBValidKey[]>(ok => {
    const r = db.transaction('archivos').objectStore('archivos').getAllKeys(); r.onsuccess = () => ok(r.result);
  });
  db.close();
  return ids;
});

test('con el almacén lleno se dice el motivo, se conserva lo anterior y se puede vaciar', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/herramientas/a-markdown');
  const origin = new URL(page.url()).origin;
  const cdp = await page.context().newCDPSession(page);
  await elegir(page, 'primero.txt', 6);
  await page.locator('.accion-principal').click();
  await expect(page.locator('app-result-list li.resultado')).toHaveCount(1, { timeout: 40_000 });
  const antes = await guardados(page);

  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1_000_000 });
  await page.goto('/herramientas/a-markdown');
  await elegir(page, 'segundo.txt', 9);
  const principal = page.locator('.accion-principal');
  const aviso = page.locator('.swal2-popup', { hasText: 'No queda espacio para guardar los archivos en el teléfono' });
  await expect(async () => {
    if (!await aviso.isVisible() && await principal.isEnabled()) await principal.click({ timeout: 1000 });
    await expect(aviso).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 40_000 });
  // Chromium tarda en contar lo escrito y algún intento puede entrar: se mira que no falte nada.
  expect(await guardados(page)).toEqual(expect.arrayContaining(antes));
  await page.getByRole('button', { name: 'Entendido' }).click();

  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Vaciar espacio de trabajo' }).click();
  await page.locator('.swal2-confirm').click();
  await expect(page.getByText('Espacio de trabajo vacío.')).toBeVisible();
  expect(await guardados(page)).toEqual([]);
});
