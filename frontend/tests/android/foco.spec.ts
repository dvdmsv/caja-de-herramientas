import { expect, test } from '@playwright/test';

/** El botón conserva el foco al trabajar: con teclado o lector no se vuelve al principio de la página. */
test('tras un error se vuelve al botón que se pulsó, y las fases se anuncian', async ({ page }) => {
  // Sin vista previa: la suya daría otro aviso del mismo archivo.
  await page.goto('/herramientas/pdf-a-word');
  await expect(page.locator('.accion-principal')).toBeVisible();
  await page.evaluate(() => {
    const oidas: string[] = [];
    (window as unknown as { oidas: string[] }).oidas = oidas;
    const region = document.querySelector('app-tool-controls [role=status]')!;
    new MutationObserver(() => oidas.push(region.textContent!.trim()))
      .observe(region, { childList: true, characterData: true, subtree: true });
  });
  const principal = page.locator('.accion-principal');

  await page.locator('app-file-queue input[type=file]').first()
    .setInputFiles({ name: 'roto.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\nroto') });
  await expect(principal).toBeEnabled();
  await principal.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.swal2-popup', { hasText: 'Algo ha fallado' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(principal).toBeFocused();
  expect((await page.evaluate(() => (window as unknown as { oidas: string[] }).oidas)).filter(Boolean)).not.toEqual([]);
});
