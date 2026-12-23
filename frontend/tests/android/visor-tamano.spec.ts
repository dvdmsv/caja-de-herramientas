import { expect, test } from '@playwright/test';

/**
 * Girar el móvil o cambiar el ancho no pierde la página. El salto se recortaba
 * al alto que tenía el documento antes de girar: de la 3 se acababa en la 2. El
 * visor es el mismo en las tres plataformas.
 */
test('el visor conserva la página al girar la pantalla', async ({ page }) => {
  await page.setViewportSize({ width: 384, height: 758 });
  await page.goto('/visor');
  await page.locator('input[type=file]').first().setInputFiles('../docs/paridad/dividir-referencia.pdf');
  const actual = page.getByRole('spinbutton', { name: 'Página actual' });
  await expect(actual).toBeVisible();
  for (const pagina of ['3', '4']) {
    await actual.fill(pagina);
    await actual.press('Enter');
    await page.waitForTimeout(700);
    for (const [width, height] of [[782, 331], [384, 758], [782, 331]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(500);
      await expect(actual).toHaveValue(pagina);
    }
  }
});
