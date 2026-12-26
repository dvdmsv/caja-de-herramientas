import { test, expect, chromium, type Page } from '@playwright/test';

/**
 * La interfaz con zoom y con la letra ampliada, y la barra superior en una
 * línea. Lo comparten las tres plataformas: aquí se prueba sobre la de Android.
 */
const RUTAS = ['', 'acerca-de', 'ajustes', 'herramientas/comprimir-pdf', 'herramientas/unir-pdf',
  'herramientas/pdf-a-grises', 'herramientas/generar-qr'];

const medir = (page: Page) => page.evaluate(() => ({
  lateral: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  barra: document.querySelector('nav.navbar')!.getBoundingClientRect().height,
}));

for (const ancho of [320, 360, 412]) {
  test(`la barra superior cabe en una línea a ${ancho} px`, async ({ page }) => {
    await page.setViewportSize({ width: ancho, height: 780 });
    await page.goto('/herramientas/comprimir-pdf');
    await expect(page.locator('app-tool-page h1')).toBeVisible();
    // El peor caso: con trabajos, la barra lleva un icono más.
    await page.evaluate(() => {
      const icono = document.querySelector('nav.navbar .boton-tema')!;
      if (!document.querySelector('nav.navbar [href="/trabajos"]')) icono.before(icono.cloneNode(true));
    });
    const { lateral, barra } = await medir(page);
    expect(lateral).toBeLessThanOrEqual(0);
    expect(barra).toBeLessThan(80);
  });
}

for (const ancho of [992, 1024, 1199]) {
  test(`la barra superior con el menú a la vista no se sale a ${ancho} px`, async ({ page }) => {
    await page.setViewportSize({ width: ancho, height: 700 });
    await page.addInitScript(() => localStorage.setItem('favoritos', JSON.stringify(['unir-pdf'])));
    // «Documentos» activa va en negrita, y es la sección más ancha.
    await page.goto('/herramientas/markdown-a-pdf');
    await expect(page.locator('app-tool-page h1')).toBeVisible();
    await expect(page.locator('.seccion__estrella')).toBeVisible();
    await expect(page.locator('.uso__boton')).toBeVisible();
    // El peor caso es Windows: Trabajos, Bóveda, Ajustes, Nueva ventana y Tema.
    const sobra = await page.evaluate(() => {
      const barra = document.querySelector('.barra-iconos')!;
      const icono = barra.querySelector('.boton-tema')!;
      while (barra.querySelectorAll('.boton-tema').length < 5) icono.before(icono.cloneNode(true));
      const marco = document.querySelector('nav.navbar > .container')!;
      return barra.getBoundingClientRect().right
        - (marco.getBoundingClientRect().right - parseFloat(getComputedStyle(marco).paddingRight));
    });
    expect(sobra).toBeLessThanOrEqual(0.5);
    expect((await medir(page)).lateral).toBeLessThanOrEqual(0);
  });
}

test('con zoom al 400 % las barras no se quedan fijas tapando la página', async ({ page }) => {
  // 1280 × 1024 al 400 %.
  await page.setViewportSize({ width: 320, height: 256 });
  await page.goto('/herramientas/comprimir-pdf');
  await expect(page.locator('app-tool-page h1')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect(page.locator('nav.navbar')).not.toBeInViewport();
  await expect(page.locator('app-tool-controls')).toHaveCSS('position', 'static');
});

test('con la letra del navegador al doble nada se sale por el lado', async ({ baseURL }) => {
  // El ajuste de letra del navegador es lo que mueve las consultas en `em`.
  const navegador = await chromium.launch({
    executablePath: process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE'] || undefined,
    args: ['--blink-settings=defaultFontSize=32'],
  });
  try {
    for (const viewport of [{ width: 360, height: 780 }, { width: 1280, height: 800 }]) {
      const page = await navegador.newPage({ baseURL, viewport });
      for (const ruta of RUTAS) {
        await page.goto('/' + ruta);
        await expect(page.locator('h1').first()).toBeVisible();
        expect((await medir(page)).lateral, `${ruta || 'inicio'} a ${viewport.width} px`).toBeLessThanOrEqual(1);
      }
      await page.close();
    }
  } finally {
    await navegador.close();
  }
});
