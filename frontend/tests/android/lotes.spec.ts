import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const casos = [
  { slug: 'convertir-imagen', ext: 'png', sufijo: '.jpg', tipo: 'image/png' },
  { slug: 'comprimir-imagen', ext: 'png', sufijo: '-comprimida.png', tipo: 'image/png' },
  { slug: 'efecto-escaner', ext: 'png', sufijo: '-escaneado.png', tipo: 'image/png' },
  { slug: 'html-a-pdf', ext: 'html', sufijo: '.pdf', tipo: 'text/html' },
  { slug: 'markdown-a-pdf', ext: 'md', sufijo: '.pdf', tipo: 'text/markdown' },
];

for (const { slug, ext, sufijo, tipo } of casos) {
  test(`${slug} conserva la sesión cuando falla el segundo archivo del lote`, async ({ page }) => {
    await page.route('**/api/**', route => route.abort());
    await page.goto(`/herramientas/${slug}`);
    const seleccion = page.locator('app-file-queue input[type=file]:not([webkitdirectory])');
    const ejecutar = page.locator('app-tool-controls .accion-principal');
    const bueno = ext === 'png'
      ? await readFile(new URL('../../../docs/paridad/imagen-300-ppp.png', import.meta.url))
      : Buffer.from(ext === 'html' ? '<h1>Informe de prueba</h1>' : '# Informe de prueba');
    const malo = ext === 'png' ? bueno.subarray(0, 32) : Buffer.from('  \n');
    const incompleto = `incompleto.${ext}`;

    await seleccion.setInputFiles([
      { name: `primero.${ext}`, mimeType: tipo, buffer: bueno },
      { name: incompleto, mimeType: tipo, buffer: malo },
    ]);
    const estado = () => page.evaluate(async () => {
      const leer = <T>(peticion: IDBRequest<T>) => new Promise<T>((resolver, rechazar) => {
        peticion.onsuccess = () => resolver(peticion.result);
        peticion.onerror = () => rechazar(peticion.error);
      });
      const db = await leer(indexedDB.open('caja-android', 3));
      try {
        const tx = db.transaction(['archivos', 'cuota']);
        const [archivos, cuota] = await Promise.all([
          leer(tx.objectStore('archivos').getAll()), leer(tx.objectStore('cuota').get('usado')),
        ]);
        return { archivos: archivos.map(a => a.name).sort(), cuota };
      } finally { db.close(); }
    });
    await expect(ejecutar).toBeEnabled();
    const antes = await estado();
    expect(antes.archivos).toEqual([incompleto, `primero.${ext}`]);

    await ejecutar.click();
    await expect(page.locator('.swal2-html-container')).toContainText(incompleto);
    await expect(page.getByRole('button', { name: /^Descargar / })).toHaveCount(0);
    expect(await estado()).toEqual(antes);

    await page.getByRole('button', { name: 'Entendido', exact: true }).click();
    await page.getByRole('button', { name: `Quitar ${incompleto}`, exact: true }).click();
    await seleccion.setInputFiles({ name: `segundo.${ext}`, mimeType: tipo, buffer: bueno });
    await ejecutar.click();
    await expect(page.getByRole('button', { name: `Descargar primero${sufijo}`, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `Descargar segundo${sufijo}`, exact: true })).toBeVisible();
  });
}
