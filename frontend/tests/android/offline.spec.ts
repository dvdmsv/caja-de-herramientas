import { test, expect, type Page } from '@playwright/test';
import * as m from 'mupdf';
import { createHash } from 'node:crypto';
import { strFromU8, strToU8, unzipSync, zipSync, zlibSync } from 'fflate';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { BOVEDA_DE_LA_0_3_0 } from '../../src/app/core/boveda/boveda-de-prueba';
import { pngPorFranjas } from '../../src/app/core/local/paleta-png';
import { limiteTrazado } from '../../src/app/core/local/html-fondos';
import { olvidarSombreado } from '../../src/app/core/local/recortes-ilustracion';
import QRCode from 'qrcode';

function pdf(nombre: string, texto: string) {
  const doc = new m.PDFDocument(), font = new m.Font('Helvetica');
  const pagina = doc.addPage([0, 0, 300, 400], 0, { Font: { F1: doc.addSimpleFont(font) } },
    `BT /F1 20 Tf 20 350 Td (${texto}) Tj ET`);
  doc.insertPage(-1, pagina);
  const bytes = doc.saveToBuffer('compress');
  const buffer = Buffer.from(bytes.asUint8Array());
  bytes.destroy(); pagina.destroy(); font.destroy(); doc.destroy();
  return { name: nombre, mimeType: 'application/pdf', buffer };
}

test('configura la carpeta habitual de Android y guarda junto al original autorizado', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => {
    peticiones.push(route.request().url());
    return route.abort();
  });
  const original = await readFile(new URL('../../../docs/paridad/dividir-referencia.pdf', import.meta.url));
  await page.route('**/__prueba-carpeta/entrada.pdf', route => route.fulfill({
    contentType: 'application/pdf', body: original,
  }));
  await page.addInitScript(() => {
    const clave = 'carpeta-de-prueba';
    const leer = () => {
      const nombre = localStorage.getItem(clave);
      if (nombre === 'junto') return { modo: 'junto' };
      if (nombre === 'revocada') return { modo: 'carpeta', disponible: false };
      return nombre ? { modo: 'carpeta', disponible: true, nombre } : { modo: 'preguntar' };
    };
    const plugins = {
      App: ['addListener', 'getLaunchUrl'],
      Llegadas: ['addListener', 'elegirCarpetaDeEntrada', 'copiarDeCarpeta', 'soltar', 'cerrarCarpetaDeEntrada'],
      Atajos: ['fijar'],
      Filesystem: ['readdir', 'mkdir', 'writeFile', 'getUri', 'deleteFile'],
      Documentos: [
        'leerPreferenciaDeGuardado', 'elegirCarpetaPreferida', 'preguntarSiempreAlGuardar', 'guardarJuntoAlOriginal', 'guardar',
      ],
    };
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: 'promise' })),
        })),
        nativePromise: async (plugin: string, metodo: string, opciones?: { path?: string; nombre?: string; idCarpetaOriginal?: string }) => {
          if (plugin === 'Filesystem') {
            if (metodo === 'readdir') return { files: [] };
            if (metodo === 'getUri') return { uri: `file:///cache/${opciones?.path}` };
          }
          if (plugin === 'Llegadas') {
            if (metodo === 'elegirCarpetaDeEntrada') return {
              elegida: true, idCarpetaOriginal: sessionStorage.getItem('carpeta-siguiente') || 'autorizada', sobran: 0,
              archivos: [{ id: 0, nombre: 'antes.pdf', tamano: 512 }, { id: 1, nombre: 'entrada.pdf', tamano: 512 }],
            };
            if (metodo === 'copiarDeCarpeta') return { ruta: '/__prueba-carpeta/entrada.pdf', nombre: 'entrada.pdf', tipo: 'application/pdf' };
          }
          if (plugin !== 'Documentos') return;
          switch (metodo) {
            case 'leerPreferenciaDeGuardado': return leer();
            case 'elegirCarpetaPreferida':
              if (sessionStorage.getItem('cancelar-selector')) return { elegida: false };
              localStorage.setItem(clave, 'Informes');
              return { elegida: true };
            case 'preguntarSiempreAlGuardar': localStorage.removeItem(clave); return;
            case 'guardarJuntoAlOriginal': localStorage.setItem(clave, 'junto'); return;
            case 'guardar':
              if (localStorage.getItem(clave) === 'revocada') {
                throw Object.assign(new Error('Carpeta no disponible'), { code: 'CARPETA_GUARDADO_NO_DISPONIBLE' });
              }
              if (localStorage.getItem(clave) === 'junto') {
                const destino = opciones?.idCarpetaOriginal;
                if (!destino) throw new Error('Falta el origen de la carpeta.');
                sessionStorage.setItem('último-guardado', destino);
                return { guardado: true, nombre: opciones.nombre };
              }
              if (!localStorage.getItem(clave)) return { guardado: false };
              if (opciones?.nombre !== 'Informe.md') throw new Error('El puente recibió un nombre inesperado.');
              return { guardado: true, nombre: 'Informe (1).md' };
          }
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Herramientas para tus archivos', exact: true })).toBeVisible();
  await expect(page.getByText('sin conexión y en este teléfono')).toBeVisible();
  await page.getByRole('link', { name: 'Ajustes', exact: true }).click();
  await expect(page.getByText('Preguntar cada vez que guardes un archivo.')).toBeVisible();
  await page.getByRole('button', { name: 'Elegir carpeta', exact: true }).click();
  await expect(page.getByText('Guardar en «Informes»', { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Guardar en «Informes»', { exact: false })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('cancelar-selector', '1'));
  await page.getByRole('button', { name: 'Cambiar carpeta', exact: true }).click();
  await expect(page.getByText('Guardar en «Informes»', { exact: false })).toBeVisible();

  await page.goto('/herramientas/visor-markdown');
  await page.getByText('Pegar texto', { exact: true }).click();
  await page.locator('#texto-md').fill('# Informe');
  const descargar = page.getByRole('button', { name: 'Descargar como .md', exact: true });
  await descargar.click();
  await expect(page.getByText('Guardado «Informe (1).md»')).toBeVisible();

  await page.evaluate(() => localStorage.setItem('carpeta-de-prueba', 'revocada'));
  await descargar.click();
  await expect(page.getByText('Puedes cambiarla en Ajustes o volver a preguntar al guardar.', { exact: false })).toBeVisible();
  await page.goto('/ajustes');
  await expect(page.getByText('La carpeta ha dejado de estar disponible.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Preguntar siempre', exact: true }).click();
  await expect(page.getByText('Preguntar cada vez que guardes un archivo.')).toBeVisible();
  await page.goto('/herramientas/visor-markdown');
  await page.getByText('Pegar texto', { exact: true }).click();
  await page.locator('#texto-md').fill('# Informe');
  await descargar.click();
  await expect(descargar).toBeEnabled();
  await expect(page.getByText('Guardado «Informe (1).md»')).toHaveCount(0);

  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Guardar junto al original', exact: true }).click();
  await expect(page.getByText('Elige los archivos desde una carpeta con permiso de escritura', { exact: false })).toBeVisible();
  await page.goto('/herramientas/dividir-pdf');
  await page.getByRole('button', { name: 'Elegir un archivo de una carpeta', exact: true }).click();
  const elegirPDF = async () => {
    await page.getByRole('combobox', { name: 'Archivo de la carpeta' }).selectOption({ label: 'entrada.pdf' });
    await page.getByRole('button', { name: 'Abrir archivo', exact: true }).click();
  };
  await elegirPDF();
  await page.getByLabel('Páginas', { exact: true }).fill('1,3');
  await page.getByLabel('Resultado', { exact: true }).selectOption('por-pagina');
  await page.getByRole('button', { name: 'Extraer las páginas', exact: true }).click();
  await page.getByRole('button', { name: 'Descargar entrada-pagina-1.pdf', exact: true }).click();
  await expect(page.getByText('Guardado «entrada-pagina-1.pdf»')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('último-guardado'))).toBe('autorizada');

  await page.evaluate(() => sessionStorage.removeItem('último-guardado'));
  await page.goto('/trabajos');
  await page.getByRole('button', { name: 'Descargar entrada-pagina-1.pdf', exact: true }).click();
  await expect(page.getByText('Guardado «entrada-pagina-1.pdf»')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('último-guardado'))).toBe('autorizada');
  await page.evaluate(() => sessionStorage.removeItem('último-guardado'));
  await page.getByRole('button', { name: 'Descargar todo en un ZIP', exact: true }).click();
  await expect(page.getByText('Guardado «resultados.zip»')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('último-guardado'))).toBe('autorizada');
  expect(peticiones).toEqual([]);

  await page.goto('/visor');
  await page.getByRole('button', { name: 'Elegir PDF de una carpeta', exact: true }).click();
  await elegirPDF();
  const actual = page.getByRole('spinbutton', { name: 'Página actual' });
  await actual.fill('3');
  await actual.press('Enter');
  const campo = page.getByTitle('referencia', { exact: true });
  await campo.fill('Editado junto al original');
  await campo.blur();
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  const exportarEdicion = page.getByRole('button', { name: 'Descargar', exact: true });
  await exportarEdicion.click();
  await expect(page.getByText('Guardado «entrada-editado.pdf»', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('último-guardado'))).toBe('autorizada');

  await page.evaluate(() => sessionStorage.setItem('carpeta-siguiente', 'otra-autorizada'));
  await page.getByRole('button', { name: 'Abrir otro PDF', exact: true }).click();
  await page.getByRole('button', { name: 'Desde carpeta en otra pestaña', exact: true }).click();
  await elegirPDF();
  const pestañas = page.getByRole('group', { name: 'Documentos abiertos' })
    .getByRole('button', { name: 'entrada.pdf', exact: true });
  await expect(pestañas).toHaveCount(2);
  await page.getByRole('button', { name: 'Guardar copia', exact: true }).click();
  await expect(page.getByText('Guardado «entrada.pdf»', { exact: true })).toBeVisible();
  // Cae sobre las pestañas: el toque tiene que atravesarlo.
  await expect(page.locator('.swal2-toast')).toHaveCSS('pointer-events', 'none');
  expect(await page.evaluate(() => sessionStorage.getItem('último-guardado'))).toBe('otra-autorizada');
  await pestañas.first().click();
  await exportarEdicion.click();
  await expect(page.getByText('Guardado «entrada-editado.pdf»', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('último-guardado'))).toBe('autorizada');
});

test('muestra la versión instalada y copia o guarda un diagnóstico sin datos de los documentos', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.addInitScript(() => {
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Llegadas: ['addListener'], Atajos: ['fijar'],
      Filesystem: ['readdir', 'mkdir', 'writeFile', 'getUri', 'deleteFile'],
      Documentos: ['leerPreferenciaDeGuardado', 'guardar'], Soporte: ['entorno'],
    };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (texto: string) => { sessionStorage.setItem('informe-copiado', texto); },
    } });
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: 'promise' })),
        })),
        nativePromise: async (plugin: string, metodo: string, opciones?: { path?: string; nombre?: string; data?: string }) => {
          if (plugin === 'Soporte') return {
            version: '9.8.7', compilacion: 908073, android: '15', sdk: 35, webView: '135.0.7049.4',
            arquitectura: 'aarch64', memoriaMiB: 6000, nucleos: 8,
          };
          if (plugin === 'Filesystem') {
            if (metodo === 'readdir') return { files: [] };
            if (metodo === 'getUri') return { uri: `file:///cache/${opciones?.path}` };
            if (metodo === 'writeFile' && opciones?.data) sessionStorage.setItem('informe-binario', opciones.data);
          }
          if (plugin === 'Documentos') {
            if (metodo === 'leerPreferenciaDeGuardado') return { modo: 'preguntar' };
            return { guardado: true, nombre: opciones?.nombre };
          }
        },
      },
    });
  });
  await page.goto('/herramientas/unir-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles([
    pdf('valido.pdf', 'Contenido normal'),
    { name: 'nombre-reservado.pdf', mimeType: 'application/pdf', buffer: Buffer.from('documento-de-prueba-invalido') },
  ]);
  await page.getByRole('button', { name: 'Combinar PDF', exact: true }).click();
  await page.getByRole('button', { name: 'Entendido', exact: true }).click();
  await page.getByRole('link', { name: 'Ajustes', exact: true }).click();
  await expect(page.getByText('Caja de herramientas · Android · versión 9.8.7 · compilación 908073')).toBeVisible();
  await page.getByRole('button', { name: 'Copiar para soporte', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Información copiada.');
  const informe = await page.evaluate(() => sessionStorage.getItem('informe-copiado'));
  expect(informe).toContain('Sistema: Android 15 (API 35)');
  expect(informe).toContain('WebView: 135.0.7049.4');
  expect(informe).toMatch(/Unir PDF · HTTP \d{3}/);
  expect(informe).not.toMatch(/nombre-reservado|documento-de-prueba-invalido|API: sin confirmación/);
  await page.getByRole('button', { name: 'Guardar diagnóstico', exact: true }).click();
  await expect(page.getByText('Guardado «diagnostico-caja-de-herramientas.txt»')).toBeVisible();
  const guardado = await page.evaluate(() => sessionStorage.getItem('informe-binario'));
  expect(Buffer.from(guardado!, 'base64').toString('utf8')).toBe(informe);
  await page.getByRole('link', { name: 'Ver versión y licencias', exact: true }).click();
  await expect(page.getByText('Android · versión 9.8.7 · compilación 908073', { exact: true })).toBeVisible();
  expect(peticiones).toEqual([]);
});

test('renueva la retención del espacio Android al usar archivos y limpia al vencer o reiniciar', async ({ page, context }) => {
  const inicio = Date.UTC(2030, 0, 1, 10);
  const minutos = (valor: number) => new Date(inicio + valor * 60_000);
  await page.clock.setFixedTime(minutos(0));
  await page.goto('/ajustes');
  const retencion = page.getByRole('combobox', { name: 'Borrar los archivos de trabajo' });
  await retencion.selectOption('horas_2');
  await expect(retencion).toBeEnabled();
  await page.reload();
  await expect(retencion).toHaveValue('horas_2');

  await page.goto('/herramientas/unir-pdf');
  const inputs = page.locator('app-file-queue input[type=file]');
  const resultado = page.getByRole('button', { name: 'Descargar documento-combinado.pdf' });
  const espacio = page.getByRole('button', { name: /^Espacio en el teléfono/ });
  await inputs.setInputFiles([pdf('uno.pdf', 'Uno'), pdf('dos.pdf', 'Dos')]);
  await page.getByRole('button', { name: 'Combinar PDF', exact: true }).click();
  await expect(resultado).toBeVisible();
  await page.clock.setFixedTime(minutos(100));
  const [descarga] = await Promise.all([page.waitForEvent('download'), resultado.click()]);
  expect(descarga.suggestedFilename()).toBe('documento-combinado.pdf');
  await page.clock.setFixedTime(minutos(180));
  await espacio.click();
  await expect(page.getByText('Si no haces nada más, se borrarán', { exact: false })).toBeVisible();
  await expect(resultado).toBeVisible();
  await espacio.click();

  // El primer archivo que se elige después del vencimiento abre el espacio nuevo.
  await page.clock.setFixedTime(minutos(221));
  await inputs.setInputFiles(pdf('nuevo.pdf', 'Nuevo'));
  await expect(page.locator('.cola__nombre')).toHaveText(['nuevo.pdf']);
  await expect(resultado).toHaveCount(0);
  await expect(page.getByText('Listo', { exact: true })).toBeVisible();

  await page.goto('/ajustes');
  await retencion.selectOption('al_reiniciar');
  await expect(retencion).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Vaciar espacio de trabajo' })).toBeEnabled();
  await page.close();
  const nueva = await context.newPage();
  await nueva.goto('/ajustes');
  await expect(nueva.getByRole('combobox', { name: 'Borrar los archivos de trabajo' })).toHaveValue('al_reiniciar');
  await expect(nueva.getByRole('button', { name: 'Vaciar espacio de trabajo' })).toBeDisabled();
  await expect(nueva.getByText('0 B de 250 MB', { exact: true })).toBeVisible();
});

test('notifica un trabajo Android fuera de la vista y permite recuperar el resultado al volver', async ({ page }) => {
  const inicio = Date.UTC(2030, 0, 1, 10);
  await page.clock.setFixedTime(inicio);
  await page.addInitScript(() => {
    const enviar = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (peticion: { slug?: string }, ...opciones: unknown[]) {
      if (peticion?.slug !== 'unir-pdf') {
        Reflect.apply(enviar, this, [peticion, ...opciones]);
        return;
      }
      document.documentElement.dataset['motorRetenido'] = 'true';
      window.addEventListener('prueba-soltar-motor',
        () => Reflect.apply(enviar, this, [peticion, ...opciones]), { once: true });
    };
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Atajos: ['fijar'],
      Filesystem: ['readdir', 'mkdir', 'writeFile', 'getUri', 'deleteFile'],
      Llegadas: ['addListener'], Documentos: ['leerPreferenciaDeGuardado', 'inicioDeAplicacion', 'espacioLibre', 'guardar'],
      AvisosTrabajos: ['addListener', 'permiso', 'pedirPermiso', 'avisar', 'abrirAjustes'],
    };
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: metodo === 'addListener' ? 'callback' : 'promise' })),
        })),
        nativeCallback: (plugin: string, _metodo: string, _opciones: unknown, callback: () => void) => {
          if (plugin === 'AvisosTrabajos') window.addEventListener('prueba-abrir-trabajos', callback);
          return 'suscripcion';
        },
        nativePromise: async (plugin: string, metodo: string, opciones?: unknown) => {
          if (plugin === 'Filesystem') {
            if (metodo === 'readdir') return { files: [] };
            const archivo = opciones as { path: string; data?: string };
            if (metodo === 'getUri') return { uri: 'file:///cache/' + archivo.path };
            if (metodo === 'writeFile') sessionStorage.setItem('pdf-guardado', archivo.data ?? '');
            return {};
          }
          if (plugin === 'Documentos') {
            if (metodo === 'inicioDeAplicacion') return { id: 'primera' };
            if (metodo === 'espacioLibre') return { bytes: 100 * 1024 * 1024 };
            if (metodo === 'guardar') return { guardado: true, nombre: (opciones as { nombre: string }).nombre };
            return { modo: 'preguntar' };
          }
          if (plugin !== 'AvisosTrabajos') return;
          if (metodo === 'permiso') return { permitido: sessionStorage.getItem('permiso-avisos') === 'sí' };
          if (metodo === 'pedirPermiso') {
            const permitido = sessionStorage.getItem('permiso-avisos') !== null;
            sessionStorage.setItem('permiso-avisos', permitido ? 'sí' : 'no');
            return { permitido };
          }
          if (metodo === 'avisar' && sessionStorage.getItem('segundo-plano')) {
            const avisos = JSON.parse(sessionStorage.getItem('avisos') ?? '[]');
            sessionStorage.setItem('avisos', JSON.stringify([...avisos, opciones]));
          }
        },
      },
    });
  });
  await page.goto('/ajustes');
  const avisos = page.getByRole('switch', { name: 'Avisar al terminar' });
  await expect(avisos).not.toBeChecked();
  await avisos.click();
  await expect(page.getByText('Android bloquea las notificaciones de la aplicación.')).toBeVisible();
  await expect(avisos).not.toBeChecked();
  await avisos.check();
  await expect(avisos).toBeChecked();
  await page.reload();
  await expect(avisos).toBeChecked();

  await page.goto('/herramientas/unir-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles([
    pdf('contrato-privado.pdf', 'Uno'), pdf('adjunto-privado.pdf', 'Dos'),
  ]);
  await page.getByRole('button', { name: 'Combinar PDF', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-motor-retenido', 'true');
  try {
    await page.getByRole('link', { name: 'Trabajos en curso: 1' }).click();
    await expect(page.getByRole('heading', { name: 'Trabajos', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Unir PDF', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Caja de herramientas', exact: true }).click();
    await page.evaluate(() => sessionStorage.setItem('segundo-plano', 'sí'));
    await page.clock.setFixedTime(inicio + 11_000);
  } finally { await page.evaluate(() => window.dispatchEvent(new Event('prueba-soltar-motor'))); }
  const recibirAvisos = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('avisos') ?? '[]'));
  await expect.poll(async () => (await recibirAvisos()).length).toBe(1);
  expect(await recibirAvisos()).toEqual([{
    id: expect.any(String), titulo: 'Caja de herramientas', cuerpo: 'Unir PDF ha terminado.',
  }]);

  await page.evaluate(() => window.dispatchEvent(new Event('prueba-abrir-trabajos')));
  const resultado = page.getByRole('button', { name: 'Descargar documento-combinado.pdf' });
  await expect(resultado).toBeVisible();
  await resultado.click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('pdf-guardado') ?? '')).not.toBe('');
  const bytes = Buffer.from(await page.evaluate(() => sessionStorage.getItem('pdf-guardado')!), 'base64');
  expect(bytes.subarray(0, 4).toString()).toBe('%PDF');

  await page.getByRole('link', { name: 'Caja de herramientas', exact: true }).click();
  await page.locator('[role="main"] a[href="/herramientas/unir-pdf"]').first().click();
  await page.locator('app-file-queue input[type=file]').setInputFiles([
    pdf('cancelar-uno.pdf', 'Uno'), pdf('cancelar-dos.pdf', 'Dos'),
  ]);
  await page.getByRole('button', { name: 'Combinar PDF', exact: true }).click();
  await page.getByRole('link', { name: 'Trabajos en curso: 1' }).click();
  await page.clock.setFixedTime(inicio + 25_000);
  await page.getByRole('button', { name: 'Cancelar trabajo' }).click();
  await expect(page.getByText('Cancelado', { exact: true })).toBeVisible();
  expect(await recibirAvisos()).toHaveLength(1);
});

test('muestra las fases de Office en Android y espera la limpieza al cancelar o vaciar la sesión', async ({ page }) => {
  const salida = pdf('ejemplo.pdf', 'Resultado de prueba').buffer.toString('base64');
  await page.addInitScript(salida => {
    let identificador = 0;
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Atajos: ['fijar'], Filesystem: ['readdir'], Llegadas: ['addListener'],
      Documentos: ['inicioDeAplicacion'], Ghostscript: ['crear', 'escribir', 'office', 'leer', 'liberar'],
    };
    const esperar = (evento: string) => new Promise<void>(resolver =>
      window.addEventListener(evento, () => resolver(), { once: true }));
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: metodo === 'addListener' ? 'callback' : 'promise' })),
        })),
        nativeCallback: () => 'suscripcion',
        nativePromise: async (plugin: string, metodo: string, opciones?: { id?: string }) => {
          if (plugin === 'Filesystem') return { files: [] };
          if (plugin === 'Documentos') return { id: 'primera' };
          if (plugin !== 'Ghostscript') return;
          if (metodo === 'crear') return { id: String(++identificador) };
          if (metodo === 'escribir' && opciones?.id === '1') await esperar('prueba-entrada');
          if (metodo === 'office') {
            if (opciones?.id === '1') await esperar('prueba-detener-office');
            if (opciones?.id === '3') await esperar('prueba-vaciar-office');
            return { size: atob(salida).length };
          }
          if (metodo === 'leer') {
            if (opciones?.id === '2') await esperar('prueba-recoger');
            return { data: salida };
          }
          if (metodo === 'liberar') {
            const liberados: string[] = JSON.parse(sessionStorage.getItem('prueba-liberados-office') ?? '[]');
            sessionStorage.setItem('prueba-liberados-office', JSON.stringify([...liberados, opciones!.id]));
          }
        },
      },
    });
  }, salida);
  const enviar = (nombre: string) => page.evaluate(evento => window.dispatchEvent(new Event(evento)), nombre);
  const liberados = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('prueba-liberados-office') ?? '[]'));
  await page.goto('/herramientas/documento-a-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'entrada.txt', mimeType: 'text/plain', buffer: Buffer.from('Texto de prueba'),
  });
  const convertir = page.getByRole('button', { name: 'Convertir a PDF', exact: true });
  await convertir.click();
  await expect(page.getByText('Preparando el archivo', { exact: true })).toBeVisible();
  await expect(page.getByText(/^0 de 1 bloque ·/)).toBeVisible();
  await enviar('prueba-entrada');
  await expect(page.getByText('Convirtiendo documento Office', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect.poll(liberados).toEqual(['1']);
  await expect(convertir).toBeDisabled();
  await enviar('prueba-detener-office');
  await expect(convertir).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Descargar entrada.pdf' })).toHaveCount(0);

  await convertir.click();
  await expect(page.getByText('Recibiendo el resultado', { exact: true })).toBeVisible();
  await enviar('prueba-recoger');
  await expect(page.getByRole('button', { name: 'Descargar entrada.pdf' })).toBeVisible();
  expect(await liberados()).toEqual(['1', '2']);

  await convertir.click();
  await expect(page.getByText('Convirtiendo documento Office', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Espacio en el teléfono:/ }).click();
  await page.getByRole('button', { name: 'Vaciar ahora', exact: true }).click();
  await page.getByRole('button', { name: 'Sí, vaciar', exact: true }).click();
  await expect.poll(liberados).toEqual(['1', '2', '3']);
  await expect(page.getByText('Sesión vaciada', { exact: true })).toHaveCount(0);
  const selector = page.locator('app-file-queue .zona[role=button]');
  await expect(selector).toBeDisabled();
  await enviar('prueba-vaciar-office');
  await expect(page.getByText('Sesión vaciada', { exact: true })).toBeVisible();
  await expect(selector).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Descargar entrada.pdf' })).toHaveCount(0);
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'entrada-nueva.txt', mimeType: 'text/plain', buffer: Buffer.from('Texto nuevo'),
  });
  await convertir.click();
  await expect(page.getByRole('button', { name: 'Descargar entrada-nueva.pdf' })).toBeVisible();
  expect(await liberados()).toEqual(['1', '2', '3', '4']);
});

test('cambia y restablece la autoridad de sellado desde Ajustes en Android', async ({ page }) => {
  const predeterminada = 'https://configurada.example/tsr';
  const personalizada = 'https://otra-autoridad.example/tsr';
  await page.addInitScript(predeterminada => {
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Atajos: ['fijar'], Filesystem: ['readdir'], Llegadas: ['addListener'],
      Documentos: ['inicioDeAplicacion', 'leerPreferenciaDeGuardado'],
      Ghostscript: ['autoridadTiempo', 'guardarAutoridadTiempo'],
    };
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: metodo === 'addListener' ? 'callback' : 'promise' })),
        })),
        nativeCallback: () => 'suscripcion',
        nativePromise: async (plugin: string, metodo: string, opciones?: { url: string }) => {
          if (plugin === 'Filesystem') return { files: [] };
          if (plugin === 'Documentos' && metodo === 'leerPreferenciaDeGuardado') return { modo: 'preguntar' };
          if (plugin === 'Documentos') return { id: 'primera' };
          if (plugin !== 'Ghostscript') return;
          if (metodo === 'guardarAutoridadTiempo') {
            const url = opciones!.url;
            if (url && !url.startsWith('https://')) throw new Error('Escribe una URL HTTPS válida.');
            if (url) localStorage.setItem('autoridad-de-prueba', url);
            else localStorage.removeItem('autoridad-de-prueba');
          }
          return { predeterminada, personalizada: localStorage.getItem('autoridad-de-prueba') };
        },
      },
    });
  }, predeterminada);
  await page.goto('/ajustes');
  const seccion = page.getByRole('region', { name: 'Sello de tiempo' });
  const url = seccion.getByRole('textbox', { name: 'URL de la autoridad de sellado' });
  const guardar = seccion.getByRole('button', { name: 'Guardar autoridad' });
  await expect(url).toHaveAttribute('placeholder', predeterminada);
  await url.fill('http://otra-autoridad.example/tsr');
  await guardar.click();
  await expect(seccion.getByRole('alert')).toHaveText('Escribe una URL HTTPS válida.');
  await url.fill(personalizada);
  await guardar.click();
  await expect(seccion.getByText('Autoridad guardada.')).toBeVisible();
  await page.reload();
  await expect(url).toHaveValue(personalizada);
  await seccion.getByRole('button', { name: 'Restablecer autoridad' }).click();
  await expect(seccion.getByText('Autoridad predeterminada restablecida.')).toBeVisible();
  await page.reload();
  await expect(url).toHaveValue('');
  await expect(url).toHaveAttribute('placeholder', predeterminada);
});

test('reanuda sólo la parte pendiente de un lote Android después de volver a abrir la aplicación', async ({ page, context }) => {
  await page.addInitScript(() => {
    const enviar = Worker.prototype.postMessage;
    let partes = 0;
    Worker.prototype.postMessage = function (peticion: { slug?: string }, ...opciones: unknown[]) {
      if (peticion?.slug === 'pdf-a-imagen' && ++partes === 2) {
        document.documentElement.dataset['segundaParteRetenida'] = 'true';
        return;
      }
      Reflect.apply(enviar, this, [peticion, ...opciones]);
    };
  });
  await page.goto('/herramientas/pdf-a-imagen');
  await page.locator('app-file-queue input[type=file]').setInputFiles([
    pdf('primero.pdf', 'Primera parte completa'), pdf('segundo.pdf', 'Segunda parte retenida'),
  ]);
  await page.locator('label[for="fmt-PNG"]').click();
  await page.getByRole('button', { name: 'Convertir a PNG', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-segunda-parte-retenida', 'true');
  await page.close();

  const restaurada = await context.newPage();
  await restaurada.goto('/');
  await restaurada.getByRole('link', { name: 'Trabajos', exact: true }).click();
  await expect(restaurada.getByText('Seguimiento interrumpido', { exact: true })).toBeVisible();
  const primero = restaurada.getByRole('button', { name: 'Descargar primero-pagina-1.png', exact: true });
  await expect(primero).toBeVisible();
  await expect(restaurada.getByRole('button', { name: /Descargar segundo/ })).toHaveCount(0);
  const [descarga] = await Promise.all([restaurada.waitForEvent('download'), primero.click()]);
  expect(descarga.suggestedFilename()).toBe('primero-pagina-1.png');
  const huella = async (resultado: typeof descarga) => createHash('sha256').update(await readFile((await resultado.path())!)).digest('hex');
  const antes = await huella(descarga);
  await restaurada.getByRole('button', { name: 'Reanudar (1 pendiente)', exact: true }).click();
  await expect(restaurada.getByText('Completado', { exact: true })).toBeVisible();
  await expect(restaurada.getByRole('button', { name: 'Descargar segundo-pagina-1.png', exact: true })).toBeVisible();
  await expect(primero).toHaveCount(1);
  const [recuperado] = await Promise.all([restaurada.waitForEvent('download'), primero.click()]);
  expect(await huella(recuperado)).toBe(antes);
  await restaurada.goto('/ajustes');
  await restaurada.getByRole('button', { name: 'Vaciar espacio de trabajo' }).click();
  await restaurada.getByRole('dialog').getByRole('button', { name: 'Vaciar espacio', exact: true }).click();
  // Recargar antes de que acabe cortaría el vaciado.
  await expect(restaurada.getByText('Espacio de trabajo vacío.')).toBeVisible({ timeout: 15_000 });
  await restaurada.goto('/trabajos');
  await expect(restaurada.getByText('Todavía no hay trabajos en esta sesión.')).toBeVisible();
});

test('aplica los límites de Android y conserva los archivos válidos de una tanda', async ({ page }) => {
  await page.goto('/ajustes');
  const maximo = page.getByRole('spinbutton', { name: 'Tamaño máximo por archivo, en MB' });
  const espacio = page.getByRole('spinbutton', { name: 'Límite del espacio de trabajo, en MB' });
  await expect(maximo).toHaveValue('50');
  await expect(espacio).toHaveValue('250');
  await maximo.fill('1');
  await espacio.fill('2');
  await page.getByRole('button', { name: 'Guardar límites' }).click();
  await expect(page.getByText('Límites guardados.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(maximo).toHaveValue('1');
  await expect(espacio).toHaveValue('2');

  await page.goto('/herramientas/unir-pdf');
  const grande = pdf('grande.pdf', 'No cabe');
  grande.buffer = Buffer.concat([grande.buffer, Buffer.alloc(1024 * 1024)]);
  await page.locator('app-file-queue input[type=file]').setInputFiles([
    pdf('uno.pdf', 'Uno'), grande, pdf('dos.pdf', 'Dos'),
  ]);
  await expect(page.getByText('En Android puedes abrir archivos de hasta 1 MB.', { exact: true })).toBeVisible();
  await expect(page.locator('.cola__nombre')).toHaveText(['uno.pdf', 'dos.pdf']);
  await expect(page.locator('.cola__estado')).toHaveText(['Listo', 'Listo']);
  await page.getByRole('button', { name: 'Combinar PDF', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Descargar documento-combinado.pdf' })).toBeVisible();

  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Restablecer límites' }).click();
  await expect(maximo).toHaveValue('50');
  await expect(espacio).toHaveValue('250');
  await expect(page.getByRole('button', { name: 'Vaciar espacio de trabajo' })).toBeEnabled();
});

test('elige el destino de los PDF recibidos en Android y conserva las llegadas consecutivas', async ({ page }) => {
  const primero = pdf('llegada.pdf', 'Primer PDF recibido');
  const segundo = pdf('segundo.pdf', 'Segundo PDF recibido');
  await page.route('**/__llegada/*.pdf', route => route.fulfill({
    contentType: 'application/pdf', body: route.request().url().endsWith(primero.name) ? primero.buffer : segundo.buffer,
  }));
  await page.addInitScript(nombresIniciales => {
    const pendientes: unknown[][] = [];
    const registrar = (nombre: string) => {
      pendientes.push([{ ruta: '/__llegada/' + nombre, nombre, tipo: 'application/pdf' }]);
    };
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Atajos: ['fijar'], Filesystem: ['readdir'],
      Llegadas: ['addListener', 'tomar', 'soltar'], Documentos: ['leerPreferenciaDeGuardado', 'inicioDeAplicacion'],
    };
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: metodo === 'addListener' ? 'callback' : 'promise' })),
        })),
        nativeCallback: (plugin: string, _metodo: string, _opciones: unknown, callback: () => void) => {
          if (plugin === 'Llegadas') {
            window.addEventListener('archivo-de-prueba', evento => {
              const { detail: nombre } = evento as CustomEvent<string>;
              registrar(nombre);
              callback();
            });
            if (new URLSearchParams(location.search).has('llegadas-al-arrancar')) {
              nombresIniciales.forEach(registrar);
              callback();
            }
            document.documentElement.dataset['escuchaLlegadas'] = 'true';
          }
          return 'suscripcion';
        },
        nativePromise: async (plugin: string, metodo: string, opciones?: { rutas: string[] }) => {
          if (plugin === 'Filesystem') return { files: [] };
          if (plugin === 'Documentos') return metodo === 'inicioDeAplicacion' ? { id: 'primera' } : { modo: 'preguntar' };
          if (plugin === 'Llegadas' && metodo === 'tomar') return { llegadas: pendientes.splice(0) };
          if (plugin === 'Llegadas' && metodo === 'soltar') {
            const liberados: string[] = JSON.parse(sessionStorage.getItem('archivos-liberados') || '[]');
            sessionStorage.setItem('archivos-liberados', JSON.stringify([...liberados, ...opciones!.rutas]));
          }
        },
      },
    });
  }, [primero.name, segundo.name]);
  const enviar = async (...nombres: string[]) => {
    await expect(page.locator('html')).toHaveAttribute('data-escucha-llegadas', 'true');
    await page.evaluate(archivos => archivos.forEach(nombre =>
      window.dispatchEvent(new CustomEvent('archivo-de-prueba', { detail: nombre }))), nombres);
  };
  await page.goto('/ajustes');
  const destino = page.getByRole('combobox', { name: 'Al abrir un PDF desde otra aplicación' });
  await expect(destino).toHaveValue('visor');
  await destino.selectOption('portada');
  await page.reload();
  await expect(destino).toHaveValue('portada');
  await enviar(primero.name, segundo.name);
  await expect(page.getByRole('heading', { name: 'Qué puedes hacer con estos 2 archivos' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unir PDF', exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('archivos-liberados') || '[]')))
    .toEqual(['/__llegada/' + primero.name, '/__llegada/' + segundo.name]);
  await page.goto('/ajustes');
  await destino.selectOption('visor');
  await enviar(primero.name, segundo.name);
  await expect(page).toHaveURL(/\/visor(?:[?#].*)?$/);
  const abiertos = page.getByRole('group', { name: 'Documentos abiertos' });
  await expect(abiertos.getByRole('button', { name: primero.name, exact: true })).toBeVisible();
  await expect(abiertos.getByRole('button', { name: segundo.name, exact: true })).toBeVisible();
  await page.goto('/?llegadas-al-arrancar');
  await expect(page).toHaveURL(/\/visor(?:[?#].*)?$/);
  await expect(abiertos.locator('.documento-abierto__nombre')).toHaveText([primero.name, segundo.name]);
});

test('consulta Android por canal y entrega sólo la APK publicada para la arquitectura instalada', async ({ page }) => {
  const release = (version: string, texto: string) => {
    const name = `CajaDeHerramientas-${version}-arm64-v8a.apk`;
    return {
      tag_name: 'android-v' + version, body: `## Novedades\n- ${texto}\n## Arreglos\n- El visor conserva sus cambios`,
      assets: [{ name, state: 'uploaded', size: 130_000_000,
        browser_download_url: `https://github.com/dvdmsv/caja-de-herramientas/releases/download/android-v${version}/${name}` }],
    };
  };
  let consultas = 0;
  await page.route('https://api.github.com/repos/dvdmsv/caja-de-herramientas/releases?**', route => {
    consultas++;
    return route.fulfill({
      status: consultas === 1 ? 503 : 200,
      headers: { 'access-control-allow-origin': '*' },
      json: [
        { tag_name: 'v42.0.0' },
        { ...release('1.0.0', 'Versión preliminar'), prerelease: true },
        release('0.9.0', 'Ajustes de guardado'),
        release('0.9.2', 'Ayuda y diagnóstico'),
      ],
    });
  });
  await page.addInitScript(() => {
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Llegadas: ['addListener'], Atajos: ['fijar'],
      Filesystem: ['readdir'], Documentos: ['leerPreferenciaDeGuardado', 'inicioDeAplicacion'],
      Soporte: ['entorno'], Actualizaciones: ['canal', 'abrirTienda', 'abrirPublicacion'],
    };
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: 'promise' })),
        })),
        nativePromise: async (plugin: string, metodo: string, opciones?: unknown) => {
          if (plugin === 'Soporte') return { version: '0.8.0', compilacion: 8002, android: '15', sdk: 35 };
          if (plugin === 'Filesystem') return { files: [] };
          if (plugin === 'Documentos') return metodo === 'inicioDeAplicacion' ? { id: 'primera' } : { modo: 'preguntar' };
          if (plugin !== 'Actualizaciones') return;
          if (metodo === 'canal') return { tipo: sessionStorage.getItem('canal') || 'apk', abi: 'arm64-v8a' };
          sessionStorage.setItem('última-acción', JSON.stringify({ metodo, opciones }));
        },
      },
    });
  });
  await page.goto('/ajustes');
  const alAbrir = page.getByRole('switch', { name: 'Buscar al abrir la aplicación' });
  await expect(alAbrir).not.toBeChecked();
  expect(consultas).toBe(0);
  const buscar = page.getByRole('button', { name: 'Buscar ahora', exact: true });
  await buscar.click();
  await expect(page.getByText('GitHub no ha podido atender la consulta de versiones.')).toBeVisible();
  await buscar.click();
  await expect(page.getByRole('heading', { name: 'Android 0.9.2 disponible' })).toBeVisible();
  await expect(page.getByText('Ajustes de guardado', { exact: true })).toBeVisible();
  await expect(page.locator('app-actualizaciones-android').getByText('Ayuda y diagnóstico', { exact: true })).toBeVisible();
  await expect(page.getByText('Versión preliminar', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Descargar APK', exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('última-acción')!)))
    .toEqual({ metodo: 'abrirPublicacion', opciones: { apk: true, version: '0.9.2' } });

  await page.getByRole('button', { name: 'Saltar esta versión', exact: true }).click();
  await alAbrir.check();
  await page.reload();
  await expect.poll(() => consultas).toBe(3);
  await expect(page.getByRole('heading', { name: 'Android 0.9.2 disponible' })).toBeVisible();
  const aviso = page.getByRole('button', { name: 'Ver novedades', exact: true });
  await expect(aviso).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a avisarme', exact: true }).click();
  await page.clock.setFixedTime(new Date(Date.now() + 25 * 60 * 60 * 1000));
  await page.goto('/');
  await expect(aviso).toBeVisible();
  await aviso.click();
  await expect(page).toHaveURL(/\/ajustes#actualizaciones-android$/);

  await page.evaluate(() => sessionStorage.setItem('canal', 'play'));
  await page.goto('/ajustes');
  await page.getByRole('button', { name: 'Abrir Google Play' }).click();
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('última-acción')!))).toMatchObject({ metodo: 'abrirTienda' });
  await expect(buscar).toHaveCount(0);
  expect(consultas).toBe(4);
});

test('mide el mínimo de un PDF sin conexión y conserva el original que ya cabe', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/comprimir-pdf');
  const original = pdf('texto.pdf', 'Documento pequeno');
  await page.locator('app-file-queue input[type=file]').setInputFiles(original);
  await page.getByText('Hasta un tamaño', { exact: true }).click();
  await expect(page.getByText(/El menor tamaño que puedes pedir/)).toContainText('0,1 MB');
  await page.getByRole('spinbutton', { name: 'Tamaño máximo en megabytes' }).fill('0.000001');
  const comprimir = page.getByRole('button', { name: 'Comprimir PDF', exact: true });
  await expect(comprimir).toBeDisabled();
  await page.getByRole('button', { name: '1 MB', exact: true }).click();
  await comprimir.click();
  await expect(page.getByText('Tu archivo ya estaba optimizado', { exact: true })).toBeVisible();
  const descargar = page.getByRole('button', { name: 'Descargar texto-comprimido.pdf', exact: true });
  const [descarga] = await Promise.all([page.waitForEvent('download'), descargar.click()]);
  expect(await readFile((await descarga.path())!)).toEqual(original.buffer);
  expect(peticiones).toEqual([]);
});

test('comprime dos escaneos grandes hasta el tamaño pedido y conserva sus máscaras', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/comprimir-pdf');
  const buffer = await readFile(new URL('../../../docs/paridad/compresion-escaneo-referencia.pdf', import.meta.url));
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles({
    name: 'escaneo.pdf', buffer, mimeType: 'application/pdf',
  });
  await page.getByText('Hasta un tamaño', { exact: true }).click();
  await expect(page.getByText(/El menor tamaño que puedes pedir/)).toContainText('0,2 MB', { timeout: 25_000 });
  await page.getByRole('spinbutton', { name: 'Tamaño máximo en megabytes' }).fill('0.2');
  await page.getByRole('button', { name: 'Comprimir PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar escaneo-comprimido.pdf', exact: true }).click()]);
  const resultado = await readFile((await descarga.path())!);
  expect(resultado.byteLength).toBeLessThanOrEqual(Math.floor(0.2 * 1024 ** 2));
  const doc = new m.PDFDocument(Uint8Array.from(resultado));
  const paginas = [doc.findPage(0), doc.findPage(1), doc.findPage(2)];
  const escaner = paginas[0].get('Resources', 'XObject', 'Escaner');
  const flate = paginas[2].get('Resources', 'XObject', 'Flate');
  const alfa = paginas[1].get('Resources', 'XObject', 'Alfa');
  const mascara = paginas[1].get('Resources', 'XObject', 'Color', 'SMask');
  const anchoEscaner = escaner.get('Width'), anchoFlate = flate.get('Width'), espacioAlfa = alfa.get('ColorSpace');
  try {
    expect(anchoEscaner.asNumber()).toBeLessThan(5100);
    expect(anchoFlate.asNumber()).toBeLessThan(5400);
    expect(mascara.asIndirect()).toBe(alfa.asIndirect());
    expect(espacioAlfa.asName()).toBe('DeviceGray');
  } finally {
    for (const objeto of [anchoEscaner, anchoFlate, espacioAlfa, escaner, flate, alfa, mascara, ...paginas]) objeto.destroy();
    doc.destroy();
  }
  expect(peticiones).toEqual([]);
});

test('comprime un PNG opaco con paleta antes de reducir sus dimensiones', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/comprimir-imagen');
  const original = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(384, 256);
    const contexto = canvas.getContext('2d')!;
    const pixeles = contexto.createImageData(384, 256);
    let semilla = 2026;
    for (let i = 0; i < pixeles.data.length; i++) {
      semilla = (Math.imul(1664525, semilla) + 1013904223) >>> 0;
      pixeles.data[i] = i % 4 === 3 ? 255 : semilla >>> 24;
    }
    contexto.putImageData(pixeles, 0, 0);
    return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())];
  });
  expect(original.length).toBeGreaterThan(128 * 1024);
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'ruido.png', mimeType: 'image/png', buffer: Buffer.from(original),
  });
  await page.getByText('Hasta un tamaño', { exact: true }).click();
  await page.locator('#objetivo').fill('128');
  await page.getByRole('button', { name: 'Comprimir imágenes', exact: true }).click();
  const descargar = page.getByRole('button', { name: 'Descargar ruido-comprimida.png', exact: true });
  const [descarga] = await Promise.all([page.waitForEvent('download'), descargar.click()]);
  const bytes = await readFile((await descarga.path())!);
  expect(bytes.length).toBeLessThanOrEqual(128 * 1024);
  expect(bytes[25]).toBe(3);
  expect(bytes.toString('ascii', 37, 41)).toBe('PLTE');
  expect(bytes.readUInt32BE(33) / 3).toBeLessThanOrEqual(251);
  const imagen = new m.Image(Uint8Array.from(bytes));
  try { expect([imagen.getWidth(), imagen.getHeight()]).toEqual([384, 256]); }
  finally { imagen.destroy(); }
  expect(peticiones).toEqual([]);
});

test('une, descarga y abre documentos en móvil sin ninguna API ni conexión externa', async ({ page }) => {
  const peticionesProhibidas: string[] = [];
  const errores: string[] = [];
  page.on('pageerror', error => errores.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      peticionesProhibidas.push(url.href); return route.abort();
    }
    return route.continue();
  });
  await page.goto('/');
  await expect(page.getByText('sin conexión y en este teléfono', { exact: false })).toBeVisible();
  await expect(page.locator('[role="main"] a[href="/herramientas/documento-a-pdf"]').first()).toBeVisible();
  await page.locator('[role="main"] a[href="/herramientas/unir-pdf"]').first().click();
  await page.locator('app-file-queue input[type=file]').setInputFiles([pdf('uno.pdf', 'Uno'), pdf('dos.pdf', 'Dos')]);
  await page.getByRole('button', { name: /Combinar PDF/ }).click();
  await expect(page.getByText('Tu archivo está listo', { exact: true })).toBeVisible();
  const descargado = page.waitForEvent('download');
  await page.getByRole('button', { name: /Descargar documento-combinado.pdf/ }).click();
  const download = await descargado;
  const documento = new m.PDFDocument(new Uint8Array(await readFile((await download.path())!)));
  expect(documento.countPages()).toBe(2);
  expect(documento.loadPage(1).toStructuredText().asText()).toContain('Dos');
  documento.destroy();
  await page.getByRole('button', { name: /Ver documento-combinado.pdf/ }).click();
  await page.getByRole('button', { name: 'Abrirlo en el visor' }).click();
  const actual = page.getByRole('spinbutton', { name: 'Página actual' });
  await expect(actual).toHaveValue('1');
  await expect(page.getByText('/ 2', { exact: false }).first()).toBeVisible();
  await expect(page.locator('app-visor-pagina canvas').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Guardar copia' })).toBeVisible();
  await expect(page.locator('button[title^="Subrayar"]')).toHaveCount(1);
  await actual.fill('2'); await actual.press('Enter');
  await expect(actual).toHaveValue('2');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(peticionesProhibidas).toEqual([]);
  expect(errores).toEqual([]);
});

test('une formularios en el orden de la cola y pide retirar los permisos cifrados sin API', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/herramientas/unir-pdf');
  const cola = page.locator('app-file-queue input[type=file]:not([webkitdirectory])');
  const muestra = (nombre: string) => fileURLToPath(new URL(`../../../docs/paridad/${nombre}.pdf`, import.meta.url));
  const combinar = page.getByRole('button', { name: 'Combinar PDF', exact: true });
  const descargar = page.getByRole('button', { name: 'Descargar documento-combinado.pdf', exact: true });
  await cola.setInputFiles([muestra('unir-formulario-1'), muestra('proteger-permisos-referencia')]);
  await combinar.click();
  await expect(page.getByText('"proteger-permisos-referencia.pdf" tiene permisos cifrados.', { exact: false })).toBeVisible();
  await expect(descargar).toHaveCount(0);
  await page.getByRole('button', { name: 'Entendido', exact: true }).click();
  await page.getByRole('button', { name: 'Quitar proteger-permisos-referencia.pdf', exact: true }).click();
  await cola.setInputFiles(muestra('unir-formulario-2'));
  await page.getByRole('button', { name: 'Subir unir-formulario-2.pdf', exact: true }).click();
  await combinar.click();

  const [descarga] = await Promise.all([page.waitForEvent('download'), descargar.click()]);
  const pdf = new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  try {
    expect(pdf.countPages()).toBe(10);
    expect(pdf.findPage(2).get('Annots', 0, 'V').asString()).toBe('PDF 2, hoja 3');
    expect(pdf.findPage(7).get('Annots', 0, 'V').asString()).toBe('PDF 1, hoja 3');
    const form = pdf.getTrailer().get('Root', 'AcroForm');
    expect(form.get('CO').length).toBe(4);
    expect(form.get('Fields', 3, 'Kids').length).toBe(2);
    expect(form.get('DR', 'Font', 'F Uno', 'BaseFont').asName()).toBe('Courier');
    expect(form.get('DR', 'Font', 'F Uno_2', 'BaseFont').asName()).toBe('Helvetica');
    const enlaces = pdf.loadPage(5).getLinks();
    expect(pdf.resolveLink(enlaces[0])).toBe(7);
    const encadenado = pdf.findPage(0).get('Annots', 2, 'A', 'Next', 0, 'D');
    const destinos = pdf.getTrailer().get('Root', 'Names', 'Dests', 'Names');
    expect(encadenado.asString()).toBe(destinos.get(4).asString());
    expect(destinos.get(5, 0).asIndirect()).toBe(pdf.findPage(3).asIndirect());
  } finally { pdf.destroy(); }
});

test('el visor guarda e imprime cambios en el PDF sin usar la API', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/visor');
  const buffer = await readFile(new URL('../../../docs/paridad/dividir-referencia.pdf', import.meta.url));
  await page.locator('input[type=file]').setInputFiles({ name: 'formulario.pdf', mimeType: 'application/pdf', buffer });
  const actual = page.getByRole('spinbutton', { name: 'Página actual' });
  await actual.fill('3');
  await actual.press('Enter');
  const campo = page.getByTitle('referencia', { exact: true });
  await campo.fill('Editado desde Android');
  await page.getByTitle('Nota: pulsa donde quieras dejarla', { exact: true }).click();
  await page.locator('app-visor-dibujos .lienzo').filter({ visible: true }).last().click({
    position: { x: 90, y: 80 },
  });
  const nota = page.getByRole('textbox', { name: 'Texto de la nota' });
  await nota.fill('Nota sin conexión');
  await nota.blur();
  const miniatura = page.locator('.miniatura[data-pagina="3"]');
  if (!(await miniatura.isVisible())) await page.getByTitle('Panel lateral', { exact: true }).click();
  await miniatura.getByTitle('Girar', { exact: true }).click();
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  const descargar = page.getByRole('button', { name: 'Descargar', exact: true });
  const [descarga] = await Promise.all([page.waitForEvent('download'), descargar.click()]);
  const documento = new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  try {
    expect(documento.getTrailer().get('Root', 'AcroForm', 'Fields', 0, 'V').asString()).toBe('Editado desde Android');
    const rotada = documento.findPage(2);
    try { expect(rotada.getInheritable('Rotate').asNumber()).toBe(90); }
    finally { rotada.destroy(); }
    const notas = Array.from({ length: documento.countPages() }, (_, i) => {
      const pagina = documento.loadPage(i);
      try { return pagina.getAnnotations().map(anotacion => {
        try { return anotacion.getContents(); } finally { anotacion.destroy(); }
      }); } finally { pagina.destroy(); }
    }).flat();
    expect(notas).toContain('Nota sin conexión');
  } finally { documento.destroy(); }
  await page.evaluate(() => {
    const append = document.body.append.bind(document.body);
    document.body.append = (...elementos) => {
      append(...elementos);
      for (const elemento of elementos) {
        if (!(elemento instanceof HTMLIFrameElement) || !elemento.contentWindow) continue;
        const marco = elemento.contentWindow;
        marco.print = () => {
          const orientaciones = [...marco.document.images].map(imagen =>
            imagen.naturalWidth > imagen.naturalHeight ? 'horizontal' : 'vertical');
          document.body.dataset['paginasImpresas'] = orientaciones.join(',');
        };
      }
    };
  });
  await page.getByRole('button', { name: 'Imprimir', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-paginas-impresas', 'vertical,vertical,horizontal,vertical');
  expect(peticiones).toEqual([]);
});

test('cancela una impresión durante la codificación y deja imprimir de nuevo', async ({ page }) => {
  await page.goto('/visor');
  const buffer = await readFile(new URL('../../../docs/paridad/dividir-referencia.pdf', import.meta.url));
  await page.locator('input[type=file]').setInputFiles({ name: 'impresion.pdf', mimeType: 'application/pdf', buffer });
  const imprimir = page.getByRole('button', { name: 'Imprimir', exact: true });
  await expect(imprimir).toBeEnabled();
  await page.evaluate(() => {
    const codificar = HTMLCanvasElement.prototype.toBlob;
    let paginas = 0;
    HTMLCanvasElement.prototype.toBlob = function (callback, tipo, calidad) {
      if (tipo === 'image/png' && ++paginas === 2) {
        document.body.dataset['esperandoPng'] = 'true';
        return;
      }
      codificar.call(this, callback, tipo, calidad);
    };
    const append = document.body.append.bind(document.body);
    document.body.append = (...elementos) => {
      append(...elementos);
      for (const elemento of elementos) {
        if (!(elemento instanceof HTMLIFrameElement) || !elemento.contentWindow) continue;
        const marco = elemento.contentWindow;
        marco.print = () => {
          document.body.dataset['paginasImpresas'] = String(marco.document.images.length);
          marco.dispatchEvent(new Event('afterprint'));
        };
      }
    };
  });
  await imprimir.click();
  await expect(page.locator('body')).toHaveAttribute('data-esperando-png', 'true');
  await page.locator('.imprimiendo').getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.locator('.imprimiendo')).toBeHidden();
  await expect(page.locator('body')).not.toHaveAttribute('data-paginas-impresas', /.+/);
  await imprimir.click();
  await expect(page.locator('body')).toHaveAttribute('data-paginas-impresas', '4');
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('mantiene separados la página, el borrador y el historial de cada PDF abierto', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/visor');
  const buffer = await readFile(new URL('../../../docs/paridad/dividir-referencia.pdf', import.meta.url));
  await page.locator('input[type=file]').setInputFiles({ name: 'formulario.pdf', mimeType: 'application/pdf', buffer });
  const pagina = page.getByRole('spinbutton', { name: 'Página actual' });
  await pagina.fill('3');
  await pagina.press('Enter');
  const campo = page.getByTitle('referencia', { exact: true });
  await campo.fill('Borrador de la primera pestaña');
  await campo.blur();
  await pagina.fill('3');
  await pagina.press('Enter');
  await expect(pagina).toHaveValue('3');

  const documentos = page.getByRole('group', { name: 'Documentos abiertos' });
  const abrir = documentos.getByRole('button', { name: 'Abrir otro PDF' });
  await abrir.click();
  const [selector] = await Promise.all([
    page.waitForEvent('filechooser'), documentos.getByRole('button', { name: 'En otra pestaña' }).click(),
  ]);
  await selector.setFiles(pdf('segundo.pdf', 'Documento independiente'));
  const primero = documentos.getByRole('button', { name: 'formulario.pdf', exact: true });
  const segundo = documentos.getByRole('button', { name: 'segundo.pdf', exact: true });
  const deshacer = page.getByRole('button', { name: 'Deshacer', exact: true });
  await expect(segundo).toHaveAttribute('aria-pressed', 'true');
  await expect(pagina).toHaveValue('1');
  await expect(deshacer).toBeDisabled();
  await expect(campo).toHaveCount(0);

  await primero.click();
  await expect(primero).toHaveAttribute('aria-pressed', 'true');
  await expect(pagina).toHaveValue('3');
  await expect(campo).toHaveValue('Borrador de la primera pestaña');
  await deshacer.click();
  await expect(campo).toHaveValue('Valor de prueba');
  await page.getByRole('button', { name: 'Rehacer', exact: true }).click();
  await expect(campo).toHaveValue('Borrador de la primera pestaña');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Descargar', exact: true })).toBeVisible();
  await segundo.click();
  await primero.click();
  await expect(page.getByRole('button', { name: 'Descargar', exact: true })).toBeVisible();

  await documentos.getByRole('button', { name: 'Cerrar formulario.pdf' }).click();
  await expect(primero).toHaveCount(0);
  await expect(segundo).toHaveAttribute('aria-pressed', 'true');
  await expect(pagina).toHaveValue('1');
  expect(peticiones).toEqual([]);
});

test('la bóveda restaura y exporta una copia de Windows sin usar la API', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/boveda');
  await expect(page.getByRole('heading', { name: 'Aún no tienes bóveda' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({
    name: 'boveda-windows.json', mimeType: 'application/json', buffer: Buffer.from(BOVEDA_DE_LA_0_3_0),
  });
  const dialogo = page.getByRole('dialog');
  await dialogo.getByLabel('Contraseña de la copia').fill('contraseña de la 0.3.0');
  await dialogo.getByRole('button', { name: 'Restaurar', exact: true }).click();
  await expect(page.getByText('1 certificado · 1 firma')).toBeVisible();
  const [copia] = await Promise.all([
    page.waitForEvent('download'), page.getByRole('button', { name: 'Exportar', exact: true }).click(),
  ]);
  expect(await readFile((await copia.path())!, 'utf8')).toBe(BOVEDA_DE_LA_0_3_0);

  await page.reload();
  await page.getByRole('button', { name: 'Abrir la bóveda', exact: true }).click();
  await dialogo.getByLabel('Contraseña de la bóveda').fill('contraseña de la 0.3.0');
  await dialogo.getByRole('button', { name: 'Abrir', exact: true }).click();
  await page.getByRole('link', { name: /Firmas Certificados/ }).click();
  await expect(page.getByText('La de siempre', { exact: true })).toBeVisible();
  expect(peticiones).toEqual([]);
});

test('el motor de imágenes conserva los colores Display P3 y la transparencia sin conexión', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/');
  const worker = (await readdir('dist/android/browser')).find(n => n.startsWith('worker-') && n.endsWith('.js'))!;
  const muestras = await Promise.all(['png', 'tiff'].map(async extension => {
    const name = `imagen-display-p3.${extension}`;
    const datos = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url));
    return { name, bytes: [...datos], tipo: `image/${extension}` };
  }));
  const resultado = await page.evaluate(async ({ worker, muestras }) => {
    const [png, tiff] = muestras.map(({ name, bytes, tipo }) => ({ name, blob: new Blob([new Uint8Array(bytes)], { type: tipo }) }));
    const ejecutar = (entrada: { name: string; blob: Blob }, slug: string, opciones: Record<string, unknown>) => new Promise<Blob>((resolve, reject) => {
      const w = new Worker('/' + worker, { type: 'module' });
      w.onerror = () => { w.terminate(); reject(new Error('El worker ha fallado')); };
      w.onmessage = ({ data }) => {
        if (data.tipo === 'progreso') return;
        w.terminate();
        if (data.tipo === 'error') reject(new Error(data.mensaje));
        else resolve(data.resultado.archivos[0].blob);
      };
      w.postMessage({ slug, opciones, archivos: [entrada] });
    });
    const colores = [];
    for (const [entrada, slug, opciones] of [
      [png, 'convertir-imagen', { formato: 'PNG' }], [tiff, 'convertir-imagen', { formato: 'PNG' }],
      [png, 'comprimir-imagen', { calidad: 95 }], [png, 'editar-imagen', {}],
    ] as const) {
      const bitmap = await createImageBitmap(await ejecutar(entrada, slug, opciones));
      try {
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        colores.push([30, 90].map(x => Array.from(ctx.getImageData(x, 40, 1, 1).data)));
      } finally { bitmap.close(); }
    }
    const documentos = [];
    for (const entrada of [png, tiff]) {
      const pdf = await ejecutar(entrada, 'imagen-a-pdf', { pagina: 'ajustada', calidad: 100 });
      documentos.push(Array.from(new Uint8Array(await pdf.arrayBuffer())));
    }
    return { colores, documentos };
  }, { worker, muestras });
  const comprobarColor = (pixel: number[], esperado: number[], tolerancia: number) => {
    expect(pixel).toHaveLength(esperado.length);
    esperado.forEach((canal, i) => expect(Math.abs(pixel[i] - canal)).toBeLessThanOrEqual(tolerancia));
  };
  for (const [opaco, semitransparente] of resultado.colores) {
    comprobarColor(opaco, [217, 56, 0, 255], 2);
    comprobarColor(semitransparente, [56, 142, 108, 128], 2);
  }
  for (const datos of resultado.documentos) {
    const pdf = new m.PDFDocument(Uint8Array.from(datos));
    try {
      const pagina = pdf.loadPage(0);
      const raster = pagina.toPixmap(m.Matrix.scale(2, 2), m.ColorSpace.DeviceRGB, false);
      try {
        const caja = pagina.getBounds();
        expect(Math.abs(caja[2] - 72)).toBeLessThanOrEqual(0.01);
        expect(Math.abs(caja[3] - 48)).toBeLessThanOrEqual(0.01);
        const paso = raster.getStride(), pixeles = raster.getPixels();
        const pixel = (x: number, y: number) => Array.from(pixeles.slice(y * paso + x * 3, y * paso + x * 3 + 3));
        comprobarColor(pixel(36, 48), [217, 56, 0], 3);
        comprobarColor(pixel(108, 48), [155, 198, 181], 3);
      } finally { raster.destroy(); pagina.destroy(); }
    } finally { pdf.destroy(); }
  }
  expect(peticiones).toEqual([]);
});

test('el motor de imágenes recorta, gira, convierte y crea PDF con las dimensiones elegidas', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto('/');
  const worker = (await readdir('dist/android/browser')).find(n => n.startsWith('worker-') && n.endsWith('.js'))!;
  const resultado = await page.evaluate(async worker => {
    const canvas = new OffscreenCanvas(120, 60), ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 120, 60);
    ctx.clearRect(0, 0, 10, 10);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const ejecutar = (slug: string, opciones: Record<string, unknown>,
                      archivos = [{ name: 'foto.png', blob }]) => new Promise<any>((resolve, reject) => {
      const w = new Worker('/' + worker, { type: 'module' });
      w.onerror = () => { w.terminate(); reject(new Error('El worker ha fallado')); };
      w.onmessage = ({ data }) => {
        if (data.tipo === 'progreso') return;
        w.terminate();
        if (data.tipo === 'error') reject(new Error(data.mensaje)); else resolve(data.resultado);
      };
      w.postMessage({ slug, opciones, archivos });
    });
    const convertido = await ejecutar('convertir-imagen', { formato: 'JPEG', calidad: 80 });
    const jpeg = await createImageBitmap(convertido.archivos[0].blob);
    const medidasJpeg = [jpeg.width, jpeg.height]; jpeg.close();
    const editado = await ejecutar('editar-imagen', {
      recorte: { x: 0, y: 0, ancho: 0.75, alto: 1 }, giro: 90, espejo: true, calidad: 80,
    });
    const imagen = await createImageBitmap(editado.archivos[0].blob);
    const medidasRecorte = [imagen.width, imagen.height]; imagen.close();
    const pdf = await ejecutar('imagen-a-pdf', { pagina: 'a4', orientacion: 'auto', margen: 10, calidad: 85 });
    const tiff = await ejecutar('convertir-imagen', { formato: 'TIFF' });
    const vuelto = await ejecutar('convertir-imagen', { formato: 'PNG' }, tiff.archivos);
    const bmp = await ejecutar('convertir-imagen', { formato: 'BMP' });
    const conAvif = await ejecutar('convertir-imagen', { formato: 'AVIF', calidad: 85 });
    const [avif] = conAvif.archivos;
    const releida = await createImageBitmap(avif.blob);
    const muestra = new OffscreenCanvas(releida.width, releida.height).getContext('2d')!;
    muestra.drawImage(releida, 0, 0);
    const colorAvif = [...muestra.getImageData(20, 20, 1, 1).data];
    const alfaAvif = muestra.getImageData(5, 5, 1, 1).data[3];
    releida.close();
    const conservado = await ejecutar('comprimir-imagen', { objetivo_kb: 10 }, [avif]);
    const separado = await ejecutar('convertir-imagen', { formato: 'PDF' }, [
      { name: 'foto.png', blob }, { name: 'segunda.png', blob },
    ]);
    const comprimido = await ejecutar('comprimir-imagen', { objetivo_kb: 1 / 1024 });
    const gif = new Blob([Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0))],
      { type: 'image/gif' });
    const [gifComprimido] = (await ejecutar('comprimir-imagen', { calidad: 20 }, [{name: 'transparente.gif', blob: gif}])).archivos;
    const resultadoGif = await createImageBitmap(gifComprimido.blob);
    const pixelGif = new OffscreenCanvas(1, 1).getContext('2d')!;
    pixelGif.drawImage(resultadoGif, 0, 0); resultadoGif.close();
    return { tipo: convertido.archivos[0].blob.type, medidasJpeg, medidasRecorte,
      nombreGif: gifComprimido.name, alfaGif: pixelGif.getImageData(0, 0, 1, 1).data[3],
      nombreJpeg: convertido.archivos[0].name, nombrePdf: pdf.archivos[0].name,
      tiff: Array.from(new Uint8Array(await tiff.archivos[0].blob.arrayBuffer())),
      bmp: Array.from(new Uint8Array(await bmp.archivos[0].blob.arrayBuffer())),
      avif: Array.from(new Uint8Array(await avif.blob.arrayBuffer())),
      conservado: Array.from(new Uint8Array(await conservado.archivos[0].blob.arrayBuffer())),
      nombreConservado: conservado.archivos[0].name, colorAvif, alfaAvif,
      vuelta: vuelto.archivos[0].name,
      sueltos: separado.archivos.map((archivo: { name: string }) => archivo.name),
      limitado: comprimido.objetivo, tipoComprimido: comprimido.archivos[0].blob.type,
      pdf: Array.from(new Uint8Array(await pdf.archivos[0].blob.arrayBuffer())) };
  }, worker);
  expect(resultado.tipo).toBe('image/jpeg');
  expect(resultado.medidasJpeg).toEqual([120, 60]);
  expect(resultado.medidasRecorte).toEqual([60, 90]);
  expect(resultado.nombreGif).toBe('transparente-comprimida.png');
  expect(resultado.alfaGif).toBe(0);
  expect(resultado.nombreJpeg).toBe('foto.jpg');
  expect(resultado.nombrePdf).toBe('foto.pdf');
  expect(resultado.vuelta).toBe('foto.png');
  expect(Buffer.from(resultado.avif).toString('ascii', 4, 12)).toBe('ftypavif');
  expect(resultado.colorAvif[0]).toBeGreaterThan(240);
  expect(resultado.colorAvif[1]).toBeLessThan(12);
  expect(resultado.alfaAvif).toBe(0);
  expect(resultado.nombreConservado).toBe('foto-comprimida.avif');
  expect(resultado.conservado).toEqual(resultado.avif);
  expect(resultado.sueltos).toEqual(['foto.pdf', 'segunda.pdf']);
  expect(resultado.limitado).toEqual({ bytes: 1, logrado: false, no_alcanzadas: ['foto.png'] });
  expect(resultado.tipoComprimido).toBe('image/png');
  for (const datos of [resultado.tiff, resultado.bmp]) {
    const imagen = new m.Image(new Uint8Array(datos));
    try { expect([imagen.getWidth(), imagen.getHeight()]).toEqual([120, 60]); }
    finally { imagen.destroy(); }
  }
  const doc = new m.PDFDocument(new Uint8Array(resultado.pdf));
  expect(doc.countPages()).toBe(1);
  expect(doc.loadPage(0).getBounds()[2]).toBeCloseTo(841.89, 1);
  doc.destroy();
  expect(externas).toEqual([]);
});

test('exporta las páginas de un PDF en WebP, AVIF, TIFF y BMP sin servidor', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/pdf-a-imagen');
  const documento = new m.PDFDocument();
  const pagina = documento.addPage([0, 0, 72, 36], 0, {}, '1 0 0 rg 0 0 36 36 re f');
  documento.insertPage(-1, pagina);
  pagina.destroy();
  const pdf = documento.saveToBuffer();
  const buffer = Buffer.from(pdf.asUint8Array());
  pdf.destroy(); documento.destroy();
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'colores.pdf', mimeType: 'application/pdf', buffer });
  await page.locator('label[for="res-pantalla"]').click();
  for (const [id, etiqueta, extension] of [
    ['WEBP', 'WebP', 'webp'], ['AVIF', 'AVIF', 'avif'], ['TIFF', 'TIFF', 'tiff'], ['BMP', 'BMP', 'bmp'],
  ]) {
    await page.locator(`label[for="fmt-${id}"]`).click();
    await page.getByRole('button', { name: `Convertir a ${etiqueta}`, exact: true }).click();
    const nombre = `colores-pagina-1.${extension}`;
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}`, exact: true }).click()]);
    expect(descarga.suggestedFilename()).toBe(nombre);
    const bytes = await readFile((await descarga.path())!);
    if (extension === 'avif' || extension === 'webp') {
      const datos = await page.evaluate(async ({ bytes, extension }) => {
        const imagen = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: `image/${extension}` }));
        const contexto = new OffscreenCanvas(imagen.width, imagen.height).getContext('2d')!;
        contexto.drawImage(imagen, 0, 0);
        imagen.close();
        return { ancho: contexto.canvas.width, alto: contexto.canvas.height,
          rojo: [...contexto.getImageData(20, 20, 1, 1).data], blanco: [...contexto.getImageData(70, 20, 1, 1).data] };
      }, { bytes: [...bytes], extension });
      expect([datos.ancho, datos.alto]).toEqual([96, 48]);
      expect(datos.rojo[0]).toBeGreaterThan(240);
      expect(datos.rojo[1]).toBeLessThan(12);
      expect(datos.blanco.every(canal => canal >= 245)).toBe(true);
    } else {
      const imagen = new m.Image(Uint8Array.from(bytes));
      const pix = imagen.toPixmap();
      try {
        expect([pix.getWidth(), pix.getHeight()]).toEqual([96, 48]);
        const muestra = (x: number) => {
          const offset = 20 * pix.getStride() + x * pix.getNumberOfComponents();
          return [...pix.getPixels().slice(offset, offset + 3)];
        };
        expect(muestra(20)).toEqual([255, 0, 0]);
        expect(muestra(70)).toEqual([255, 255, 255]);
      } finally { pix.destroy(); imagen.destroy(); }
    }
  }
  expect(peticiones).toEqual([]);
});

test('descarga un TIFF girado y una página A4 a 300 ppp sin conexión', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const bytes = await readFile(new URL('../../../docs/paridad/raster-girado-referencia.pdf', import.meta.url));
  const documento = new m.PDFDocument(Uint8Array.from(bytes));
  const a4 = documento.addPage([0, 0, 595.28, 841.89], 0, {}, '0 1 0 rg 70 70 455 702 re f');
  documento.insertPage(-1, a4);
  const pdf = documento.saveToBuffer();
  const buffer = Buffer.from(pdf.asUint8Array());
  pdf.destroy(); a4.destroy(); documento.destroy();

  await page.goto('/herramientas/pdf-a-imagen');
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'raster.pdf', mimeType: 'application/pdf', buffer });
  await page.locator('label[for="res-alta"]').click();
  await page.locator('label[for="fmt-TIFF"]').click();
  await page.getByRole('button', { name: 'Convertir a TIFF', exact: true }).click();
  for (const [numero, ancho, alto] of [[1, 155, 222], [2, 2481, 3508]]) {
    const nombre = `raster-pagina-${numero}.tiff`;
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}`, exact: true }).click()]);
    expect(descarga.suggestedFilename()).toBe(nombre);
    const imagen = new m.Image(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      expect([imagen.getWidth(), imagen.getHeight()]).toEqual([ancho, alto]);
      expect([imagen.getXResolution(), imagen.getYResolution()]).toEqual([300, 300]);
    } finally { imagen.destroy(); }
  }
  expect(peticiones).toEqual([]);
});

test('convierte una página grande a JPG, WebP y AVIF a 300 ppp sin conexión', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const bytes = await readFile(new URL('../../../docs/paridad/raster-girado-referencia.pdf', import.meta.url));
  const documento = new m.PDFDocument(Uint8Array.from(bytes));
  const pagina = documento.findPage(0);
  pagina.put('UserUnit', 26);
  const pdf = documento.saveToBuffer();
  const buffer = Buffer.from(pdf.asUint8Array());
  pdf.destroy(); pagina.destroy(); documento.destroy();
  await page.goto('/herramientas/pdf-a-imagen');
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles({
    name: 'grande.pdf', mimeType: 'application/pdf', buffer,
  });
  await expect(page.locator('#res-alta')).toBeEnabled();
  await page.locator('label[for=res-alta]').click();
  for (const [formato, etiqueta, extension, tipo] of [
    ['JPEG', 'JPG', 'jpg', 'image/jpeg'], ['WEBP', 'WebP', 'webp', 'image/webp'], ['AVIF', 'AVIF', 'avif', 'image/avif'],
  ]) {
    await page.locator(`label[for=fmt-${formato}]`).click();
    await page.getByRole('button', { name: `Convertir a ${etiqueta}`, exact: true }).click();
    const nombre = `grande-pagina-1.${extension}`;
    const descarga = page.getByRole('button', { name: `Descargar ${nombre}`, exact: true });
    const [archivo] = await Promise.all([page.waitForEvent('download'), descarga.click()]);
    const datos = Uint8Array.from(await readFile((await archivo.path())!));
    if (formato === 'JPEG') {
      const jpg = new m.Image(datos);
      try { expect([jpg.getXResolution(), jpg.getYResolution()]).toEqual([300, 300]); }
      finally { jpg.destroy(); }
    }
    const muestra = await page.evaluate(async ({ datos, tipo }) => {
      const imagen = await createImageBitmap(new Blob([new Uint8Array(datos)], { type: tipo }));
      try {
        const contexto = new OffscreenCanvas(1, 1).getContext('2d')!;
        const leer = (altura: number) => {
          contexto.drawImage(imagen, Math.floor(imagen.width / 2), Math.floor(imagen.height * altura), 1, 1, 0, 0, 1, 1);
          return [...contexto.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        return { ancho: imagen.width, alto: imagen.height, rojo: leer(.2), blanco: leer(.8) };
      } finally { imagen.close(); }
    }, { datos: [...datos], tipo });
    expect([muestra.ancho, muestra.alto]).toEqual([4022, 5769]);
    expect(muestra.rojo[0]).toBeGreaterThanOrEqual(243);
    expect(Math.max(...muestra.rojo.slice(1))).toBeLessThanOrEqual(12);
    expect(Math.min(...muestra.blanco)).toBeGreaterThanOrEqual(243);
  }
  expect(peticiones).toEqual([]);
});

test('descarga DOCX editables con páginas mixtas y columnas desde Android', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/pdf-a-word');
  const entradas = await Promise.all(['word-referencia', 'word-columnas-referencia', 'word-bloques-columnas'].map(async name => ({
    name: `${name}.pdf`, mimeType: 'application/pdf',
    buffer: await readFile(new URL(`../../../docs/paridad/${name}.pdf`, import.meta.url)),
  })));
  await page.locator('app-file-queue input[type=file]').setInputFiles(entradas);
  await page.getByRole('button', { name: 'Convertir a Word', exact: true }).click();
  for (const [indice, entrada] of entradas.entries()) {
    const nombre = entrada.name.replace(/\.pdf$/, '.docx');
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}`, exact: true }).click()]);
    expect(descarga.suggestedFilename()).toBe(nombre);
    const paquete = unzipSync(Uint8Array.from(await readFile((await descarga.path())!)));
    const xml = strFromU8(paquete['word/document.xml']);
    if (indice === 0) {
      expect(xml).toContain('w:w="12000" w:h="7200" w:orient="landscape"');
      expect(xml).toContain('<w:gridSpan w:val="2"');
      expect(Object.keys(paquete).filter(nombre => nombre.startsWith('word/media/') && nombre.endsWith('.png'))).toHaveLength(1);
    } else if (indice === 1) {
      expect(xml).toMatch(/<w:cols [^>]*w:num="2"/);
      expect(xml).toContain('w:type="column"');
      expect(xml.indexOf('izquierdo.')).toBeLessThan(xml.indexOf('Segunda columna: recomendaciones'));
    } else {
      expect(xml.match(/<w:br w:type="column"\s*\/>/g)).toHaveLength(4);
      expect(xml.indexOf('Una copia firmada')).toBeLessThan(xml.indexOf('Esta nota se aplica'));
      expect(xml.indexOf('Al terminar se incorpora')).toBeLessThan(xml.indexOf('Registro de las comprobaciones'));
    }
  }
  expect(peticiones).toEqual([]);
});

test('descarga DOCX con enlaces internos y externos desde Android sin conexión', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/word-saltos-internos-referencia.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-word');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'enlaces.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a Word', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar enlaces.docx', exact: true }).click()]);
  const paquete = unzipSync(Uint8Array.from(await readFile((await descarga.path())!)));
  const documento = strFromU8(paquete['word/document.xml']);
  const relaciones = strFromU8(paquete['word/_rels/document.xml.rels']);
  expect(documento.match(/<w:hyperlink\b[^>]*\br:id=/g)).toHaveLength(5);
  expect(documento.match(/<w:hyperlink\b[^>]*\bw:anchor=/g)).toHaveLength(4);
  expect(documento.match(/<w:bookmarkStart\b/g)).toHaveLength(3);
  expect(relaciones).toContain('https://example.com/anexo?exp=AR-004&amp;vista=detalle');
  expect(relaciones).toContain('mailto:equipo@example.com?subject=Revisi%C3%B3n');
  expect(relaciones).toContain('https://example.com/expedientes/AR-004');
  expect(peticiones).toEqual([]);
});

test('extrae y descarga los recursos PDF con sus formatos originales y su transparencia', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/extraer-imagenes');
  const name = 'imagenes-pdf-referencia.pdf';
  const buffer = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name, buffer, mimeType: 'application/pdf' });
  await page.getByRole('button', { name: 'Extraer las imágenes', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar todo en un ZIP' }).click()]);
  const archivos = unzipSync(Uint8Array.from(await readFile((await descarga.path())!)));
  expect(Object.keys(archivos)).toEqual([
    'imagenes-pdf-referencia-imagen-1.jpeg', 'imagenes-pdf-referencia-imagen-2.png',
    'imagenes-pdf-referencia-imagen-3.png', 'imagenes-pdf-referencia-imagen-4.jp2',
  ]);
  expect(createHash('sha256').update(archivos['imagenes-pdf-referencia-imagen-1.jpeg']).digest('hex'))
    .toBe('13a31a8795b5e633bbf8560815c934c0718c89b4ed727cd54c65f0540a931109');
  const imagen = new m.Image(archivos['imagenes-pdf-referencia-imagen-2.png']);
  const pix = imagen.toPixmap();
  try {
    expect([pix.getWidth(), pix.getHeight(), pix.getAlpha()]).toEqual([120, 100, 1]);
    expect([10, 55, 100].map(x => pix.getPixels()[25 * pix.getStride() + 4 * x + 3])).toEqual([0, 128, 255]);
  } finally { pix.destroy(); imagen.destroy(); }
  expect(peticiones).toEqual([]);
});

test('descarga JBIG2, máscaras y paletas en el orden de los recursos PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/extraer-imagenes');
  const name = 'imagenes-mascaras-referencia.pdf';
  const buffer = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name, buffer, mimeType: 'application/pdf' });
  await page.getByText('todas en el mismo formato').click();
  await page.getByRole('button', { name: 'Extraer las imágenes', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar todo en un ZIP' }).click()]);
  const archivos = unzipSync(Uint8Array.from(await readFile((await descarga.path())!)));
  const nombres = Array.from({ length: 7 }, (_, i) => `imagenes-mascaras-referencia-imagen-${i + 1}.png`);
  expect(Object.keys(archivos)).toEqual(nombres);
  for (const [indice, izquierda, derecha] of [[2, [28, 132, 233, 255], [28, 132, 233, 255]],
    [3, [255, 255, 255, 255], [0, 0, 0, 255]], [4, [0, 0, 0, 0], [10, 178, 40, 255]]] as const) {
    const imagen = new m.Image(archivos[nombres[indice]]);
    const pix = imagen.toPixmap();
    try {
      const datos = pix.getPixels(), fila = 20 * pix.getStride();
      expect([...datos.slice(fila + 40, fila + 44)]).toEqual(izquierda);
      expect([...datos.slice(fila + 280, fila + 284)]).toEqual(derecha);
    } finally { pix.destroy(); imagen.destroy(); }
  }
  expect(peticiones).toEqual([]);
});

test('extrae un recurso de casi 40 megapíxeles a PNG y JPG sin conexión', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const ancho = 6000, alto = 6600;
  const documento = new m.PDFDocument();
  const definicion = { Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    Width: ancho, Height: alto, Filter: 'FlateDecode' };
  const gris = new Uint8Array(ancho * alto).fill(200);
  const recurso = zlibSync(gris);
  for (let fila = 0; fila < alto; fila++) {
    gris.fill(0, fila * ancho, fila * ancho + 2000);
    gris.fill(128, fila * ancho + 2000, fila * ancho + 4000);
    gris.fill(255, fila * ancho + 4000, (fila + 1) * ancho);
  }
  const mascara = documento.addRawStream(zlibSync(gris), definicion);
  const imagen = documento.addRawStream(recurso, { ...definicion, SMask: mascara });
  const pagina = documento.addPage([0, 0, 300, 330], 0, { XObject: { Im: imagen } }, 'q 300 0 0 330 0 0 cm /Im Do Q');
  documento.insertPage(-1, pagina);
  const pdf = documento.saveToBuffer();
  const buffer = Buffer.from(pdf.asUint8Array());
  pdf.destroy(); pagina.destroy(); imagen.destroy(); mascara.destroy(); documento.destroy();

  await page.goto('/herramientas/extraer-imagenes');
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles({
    name: 'grande.pdf', mimeType: 'application/pdf', buffer,
  });
  for (const [formato, extension, tipo] of [['PNG', 'png', 'image/png'], ['JPEG', 'jpg', 'image/jpeg']]) {
    await page.locator(`label[for=fmt-${formato}]`).click();
    await page.getByRole('button', { name: 'Extraer las imágenes', exact: true }).click();
    const nombre = `grande-imagen-1.${extension}`;
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}`, exact: true }).click()]);
    const datos = [...await readFile((await descarga.path())!)];
    const resultado = await page.evaluate(async ({ datos, tipo }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(datos)], { type: tipo }));
      try {
        const contexto = new OffscreenCanvas(1, 1).getContext('2d')!;
        const muestras = [20, 165, 166, 167, 6500].map(y => [20, 3000, 5800].map(x => {
          contexto.clearRect(0, 0, 1, 1);
          contexto.drawImage(bitmap, x, y, 1, 1, 0, 0, 1, 1);
          return [...contexto.getImageData(0, 0, 1, 1).data];
        }));
        return { ancho: bitmap.width, alto: bitmap.height, muestras };
      } finally { bitmap.close(); }
    }, { datos, tipo });
    expect([resultado.ancho, resultado.alto]).toEqual([ancho, alto]);
    for (const muestras of resultado.muestras) {
      if (formato === 'PNG') expect(muestras).toEqual([[0, 0, 0, 0], [199, 199, 199, 128], [200, 200, 200, 255]]);
      else {
        expect(muestras.map(p => p[3])).toEqual([255, 255, 255]);
        muestras.forEach((p, i) => expect(Math.max(...p.slice(0, 3).map(v => Math.abs(v - [255, 227, 200][i])))).toBeLessThanOrEqual(2));
      }
    }
  }
  expect(peticiones).toEqual([]);
});

test('coloca el mosaico de marca de agua en el rectángulo visible de la página girada', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/marca-de-agua');
  const name = 'marca-paginas-referencia.pdf';
  const pdf = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url));
  const logo = await readFile(new URL('../../../docs/paridad/marca-referencia.png', import.meta.url));
  const entradas = page.locator('app-file-queue input[type=file]');
  await entradas.first().setInputFiles({ name, buffer: pdf, mimeType: 'application/pdf' });
  await page.getByRole('button', { name: 'Mi logo' }).click();
  await entradas.nth(1).setInputFiles({ name: 'marca-referencia.png', buffer: logo, mimeType: 'image/png' });
  await page.locator('#giro').fill('30');
  await page.locator('#opacidad').fill('70');
  await page.locator('#mosaico').check();
  await expect(page.locator('app-vista-pagina img')).toBeVisible();
  await page.getByRole('button', { name: 'Poner la marca de agua', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar marca-paginas-referencia-con-marca.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(3);
    const pagina = documento.loadPage(2), contenido = pagina.toStructuredText('preserve-images');
    const cajas: m.Rect[] = [];
    try { contenido.walk({ onImageBlock(caja) { cajas.push(caja); } }); }
    finally { contenido.destroy(); pagina.destroy(); }
    expect(cajas).toHaveLength(12);
    expect((cajas[0][0] + cajas[0][2]) / 2).toBeCloseTo(556 / 6, 2);
    expect((cajas[0][1] + cajas[0][3]) / 2).toBeCloseTo(308 / 8, 2);
  } finally { documento.destroy(); }
  expect(peticiones).toEqual([]);
});

test('previsualiza y descarga una marca de agua con glifos seleccionables en las páginas giradas', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/marca-de-agua');
  const logo = page.getByRole('button', { name: 'Mi logo', exact: true });
  const modoTexto = page.getByRole('button', { name: 'Un texto', exact: true });
  await expect(modoTexto).toHaveAttribute('aria-pressed', 'true');
  await logo.click();
  await expect(logo).toHaveAttribute('aria-pressed', 'true');
  await modoTexto.click();
  await expect(logo).toHaveAttribute('aria-pressed', 'false');
  const nombre = 'marca-capas-referencia.pdf';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles({ name: nombre, buffer, mimeType: 'application/pdf' });
  const texto = page.getByLabel('Texto', { exact: true });
  await texto.fill('Año — Ω Я 汉 한 ✓');
  await page.locator('#giro').fill('0');
  const vista = page.getByAltText('Vista previa de la página');
  await expect(vista).toBeVisible();
  const anterior = await vista.getAttribute('src');
  await page.locator('#pagina-vista').selectOption({ label: 'Página 4 de 4' });
  await expect(vista).not.toHaveAttribute('src', anterior!);
  await expect(vista).toHaveJSProperty('naturalHeight', 1050);
  const previa = await vista.evaluate(async img => [...new Uint8Array(await (await fetch((img as HTMLImageElement).src)).arrayBuffer())]);

  await page.getByRole('button', { name: 'Poner la marca de agua', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar marca-capas-referencia-con-marca.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(4);
    const pagina = documento.loadPage(3), contenido = pagina.toStructuredText();
    try {
      expect(contenido.asText()).toContain('Año — Ω Я 汉 한 ✓');
      const [x0, , x1] = pagina.getBounds();
      const pix = pagina.toPixmap(m.Matrix.scale(700 / (x1 - x0), 700 / (x1 - x0)), m.ColorSpace.DeviceRGB, false);
      try { expect(previa).toEqual([...pix.asJPEG(85)]); }
      finally { pix.destroy(); }
    } finally { contenido.destroy(); pagina.destroy(); }
  } finally { documento.destroy(); }

  await texto.fill('🚀');
  await expect(page.getByText('La marca de agua contiene un carácter sin glifo disponible (U+1F680).')).toBeVisible();
  await expect(vista).toHaveCount(0);
  expect(peticiones).toEqual([]);
});

test('ajusta el PDF a los 300 ppp declarados por la imagen', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/imagen-a-pdf');
  const buffer = await readFile(new URL('../../../docs/paridad/imagen-300-ppp.png', import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'imagen-300-ppp.png', mimeType: 'image/png', buffer,
  });
  await page.locator('label[for="tam-ajustada"]').click();
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: /Descargar imagen-300-ppp.pdf/ }).click()]);
  const doc = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const resultado = doc.loadPage(0);
  try {
    const [, , ancho, alto] = resultado.getBounds();
    expect(ancho).toBeCloseTo(72, 2);
    expect(alto).toBeCloseTo(36, 2);
  } finally { resultado.destroy(); doc.destroy(); }
  expect(peticiones).toEqual([]);
});

test('Imagen a PDF conserva los 40 MP de origen y rechaza el exceso', async ({ page }) => {
  const preparar = async (name: string, alto: number) => {
    const ancho = 8000, paso = ancho * 3;
    const datos = new Uint8ClampedArray(paso * 64).fill(127);
    function* franjas() {
      for (let fila = 0; fila < alto; fila += 64) yield { filas: Math.min(64, alto - fila), paso, datos };
    }
    const buffer = Buffer.from(await pngPorFranjas(ancho, alto, 300, franjas()).arrayBuffer());
    return { name, mimeType: 'image/png', buffer };
  };
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const input = page.locator('app-file-queue input[type=file]');
  const crear = page.getByRole('button', { name: 'Crear el PDF', exact: true });
  await page.goto('/herramientas/imagen-a-pdf');
  await input.setInputFiles(await preparar('limite.png', 5000));
  await page.locator('label[for="tam-ajustada"]').click();
  await crear.click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar limite.pdf' }).click()]);
  const doc = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = doc.loadPage(0);
  const ref = pagina.getObject().get('Resources', 'XObject', 'Im');
  try {
    expect([ref.get('Width').asNumber(), ref.get('Height').asNumber()]).toEqual([8000, 5000]);
    expect(pagina.getBounds()[2]).toBeCloseTo(1920, 1);
    expect(pagina.getBounds()[3]).toBeCloseTo(1200, 1);
  } finally { ref.destroy(); pagina.destroy(); doc.destroy(); }

  await page.goto('/herramientas/imagen-a-pdf');
  await input.setInputFiles(await preparar('exceso.png', 5001));
  await crear.click();
  await expect(page.getByText('La imagen supera 40 megapíxeles. Redúcela antes de abrirla.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Descargar exceso.pdf/ })).toHaveCount(0);
  expect(peticiones).toEqual([]);
});

test('Imagen a PDF abre el HEIC de elemento único con el decodificador local', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const motor = page.waitForResponse('**/assets/heif/libheif-bundle.mjs');
  await page.goto('/herramientas/imagen-a-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'elemento-unico.heic', mimeType: 'image/heic',
    buffer: await readFile(new URL('../../../docs/paridad/heic-elemento-unico-27mp.heic', import.meta.url)),
  });
  const crear = page.getByRole('button', { name: 'Crear el PDF', exact: true });
  await expect(crear).toBeEnabled();
  await page.locator('label[for="tam-ajustada"]').click();
  await crear.click();
  expect((await motor).ok()).toBe(true);
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar elemento-unico.pdf' }).click()]);
  const doc = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = doc.loadPage(0);
  const ref = pagina.getObject().get('Resources', 'XObject', 'Im');
  try {
    expect([ref.get('Width').asNumber(), ref.get('Height').asNumber()]).toEqual([6250, 4400]);
    expect(pagina.getBounds()).toEqual([0, 0, 2000, 1408]);
  } finally { ref.destroy(); pagina.destroy(); doc.destroy(); }
  expect(peticiones).toEqual([]);
});

test('Editar imagen usa el HEIC completo para medir el recorte y guardarlo sin API', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/editar-imagen');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'elemento-unico.heic', mimeType: 'image/heic',
    buffer: await readFile(new URL('../../../docs/paridad/heic-elemento-unico-27mp.heic', import.meta.url)),
  });
  await expect(page.getByText('6250 × 4400 píxeles', { exact: true })).toBeVisible();
  await expect.poll(() => page.locator('app-recuadro img').evaluate((img: HTMLImageElement) =>
    [img.naturalWidth, img.naturalHeight])).toEqual([700, 493]);
  await page.getByRole('button', { name: '1:1', exact: true }).click();
  await expect(page.getByText('4400 × 4400 píxeles', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Guardar la imagen', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar elemento-unico-editada.jpg' }).click()]);
  const imagen = new m.Image(Uint8Array.from(await readFile((await descarga.path())!)));
  try { expect([imagen.getWidth(), imagen.getHeight()]).toEqual([4400, 4400]); }
  finally { imagen.destroy(); }
  expect(peticiones).toEqual([]);
});

test('las herramientas de imágenes conservan el HEIC grande y rechazan el exceso de 40 MP', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  const heic = await readFile(new URL('../../../docs/paridad/heic-elemento-unico-27mp.heic', import.meta.url));
  await page.route('**/__prueba-imagen/elemento-unico.heic', route => route.fulfill({ body: heic, contentType: 'image/heic' }));
  await page.goto('/');
  const worker = (await readdir('dist/android/browser')).find(n => n.startsWith('worker-') && n.endsWith('.js'))!;
  const resultados = await page.evaluate(async worker => {
    const heic = await (await fetch('/__prueba-imagen/elemento-unico.heic')).blob();
    const cabecera = new DataView(new ArrayBuffer(24));
    cabecera.setUint32(0, 0x89504e47);
    cabecera.setUint32(4, 0x0d0a1a0a);
    cabecera.setUint32(8, 13);
    cabecera.setUint32(12, 0x49484452);
    cabecera.setUint32(16, 8000);
    cabecera.setUint32(20, 5001);
    const exceso = new Blob([cabecera], { type: 'image/png' });
    const ejecutar = (slug: string, opciones: Record<string, unknown>, excede: boolean) => new Promise<{
      archivos?: { name: string; blob: Blob }[]; resumen?: { antes: number }; estado?: number;
    }>((resolve, reject) => {
      const motor = new Worker('/' + worker, { type: 'module' });
      motor.onerror = () => { motor.terminate(); reject(new Error('El worker ha fallado')); };
      motor.onmessage = ({ data }) => {
        if (data.tipo === 'progreso') return;
        if (data.tipo === 'solicitar-heic') {
          motor.postMessage({ tipo: 'heic-decodificado', indice: data.indice, entrada: null });
          return;
        }
        motor.terminate();
        resolve(data.tipo === 'error' ? { estado: data.estado } : data.resultado);
      };
      motor.postMessage({ slug, opciones, indicesHeic: excede ? [] : [0],
        archivos: [excede ? { name: 'exceso.png', blob: exceso } : { name: 'grande.heic', blob: heic }] });
    });
    const resultados = [];
    for (const [slug, opciones] of [
      ['convertir-imagen', { formato: 'PNG' }], ['comprimir-imagen', { calidad: 80 }],
      ['editar-imagen', { giro: 90 }], ['efecto-escaner', { modo: 'gris' }],
    ] as const) {
      const resultado = await ejecutar(slug, opciones, false);
      if (!resultado.archivos?.length) throw new Error(`${slug} devolvió ${resultado.estado}`);
      const [{ name, blob }] = resultado.archivos;
      const imagen = await createImageBitmap(blob);
      resultados.push({ name, ancho: imagen.width, alto: imagen.height,
        exceso: (await ejecutar(slug, opciones, true)).estado, antes: resultado.resumen?.antes ?? null });
      imagen.close();
    }
    return resultados;
  }, worker);
  expect(resultados).toEqual([
    { name: 'grande.png', ancho: 6250, alto: 4400, exceso: 413, antes: null },
    { name: 'grande-comprimida.jpg', ancho: 6250, alto: 4400, exceso: 413, antes: heic.length },
    { name: 'grande-editada.jpg', ancho: 4400, alto: 6250, exceso: 413, antes: null },
    { name: 'grande-escaneado.png', ancho: 6250, alto: 4400, exceso: 413, antes: null },
  ]);
});

test('Imagen a PDF conserva el orden de 200 archivos y rechaza el archivo 201', async ({ page }) => {
  const muestras = await Promise.all([[2, 3], [4, 5], [7, 6]].map(async ([ancho, alto]) => {
    const paso = ancho * 3;
    return Buffer.from(await pngPorFranjas(ancho, alto, 96,
      [{ filas: alto, paso, datos: new Uint8ClampedArray(paso * alto).fill(127) }]).arrayBuffer());
  }));
  const archivos = Array.from({ length: 201 }, (_, indice) => ({
    name: `lote-${indice + 1}.png`, mimeType: 'image/png',
    buffer: muestras[indice === 0 ? 0 : indice === 199 ? 2 : 1],
  }));
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const input = page.locator('app-file-queue input[type=file]');
  const crear = page.getByRole('button', { name: 'Crear el PDF', exact: true });
  await page.goto('/herramientas/imagen-a-pdf');
  await input.setInputFiles(archivos.slice(0, 200));
  await page.locator('label[for="tam-ajustada"]').click();
  await crear.click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar imagenes.pdf' }).click()]);
  const doc = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(doc.countPages()).toBe(200);
    for (const [indice, [ancho, alto]] of [[2, 3], ...Array.from({ length: 198 }, () => [4, 5]), [7, 6]].entries()) {
      const pagina = doc.loadPage(indice);
      try {
        expect(pagina.getBounds()[2]).toBeCloseTo(ancho * 72 / 96.012, 4);
        expect(pagina.getBounds()[3]).toBeCloseTo(alto * 72 / 96.012, 4);
      }
      finally { pagina.destroy(); }
    }
  } finally { doc.destroy(); }
  await page.goto('/herramientas/imagen-a-pdf');
  await input.setInputFiles(archivos);
  await crear.click();
  await expect(page.getByText('Se pueden unir hasta 200 imágenes de una vez.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar imagenes.pdf' })).toHaveCount(0);
  expect(peticiones).toEqual([]);
});

test('Imagen a PDF gira un JPEG grande sin reducir sus píxeles', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/imagen-a-pdf');
  const jpeg = Buffer.from(await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(7200, 4200);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#e64024';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return Array.from(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer()));
  }));
  const muestra = await readFile(new URL('../../../docs/paridad/imagen-ppp-exif.jpg', import.meta.url));
  const exif = muestra.indexOf('Exif\0\0');
  expect(exif).toBeGreaterThan(4);
  const segmento = muestra.subarray(exif - 4, exif - 2 + muestra.readUInt16BE(exif - 2));
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'jpeg-grande.jpg', mimeType: 'image/jpeg',
    buffer: Buffer.concat([jpeg.subarray(0, 2), segmento, jpeg.subarray(2)]),
  });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar jpeg-grande.pdf' }).click()]);
  const doc = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = doc.loadPage(0);
  const ref = pagina.getObject().get('Resources', 'XObject', 'Im');
  try { expect([ref.get('Width').asNumber(), ref.get('Height').asNumber()]).toEqual([4200, 7200]); }
  finally { ref.destroy(); pagina.destroy(); doc.destroy(); }
  expect(peticiones).toEqual([]);
});

test('ajusta JPEG, TIFF y BigTIFF respetando ppp, orientación, alfa y primera página', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const giro = [[20, 20, 230], [230, 20, 20], [230, 220, 20], [20, 220, 20]];
  const alfa = [[242, 137, 137], [20, 220, 20], [137, 137, 242], [230, 220, 20]];
  const alfaGirado = [alfa[2], alfa[0], alfa[3], alfa[1]];
  const casos = [
    { name: 'imagen-ppp-exif.jpg', mimeType: 'image/jpeg', ppp: 300.5, pixeles: [60, 120], colores: giro },
    { name: 'imagen-ppp-fraccionarios.tiff', mimeType: 'image/tiff', ppp: 257.81, pixeles: [60, 120], colores: giro },
    { name: 'bigtiff-teselas.tiff', mimeType: 'image/tiff', ppp: 308.61, pixeles: [29, 35], colores: giro },
    { name: 'bigtiff-franjas.tiff', mimeType: 'image/tiff', ppp: 300.5, pixeles: [35, 29], colores: alfa },
    { name: 'tiff-planar-teselas.tiff', mimeType: 'image/tiff', ppp: 311.5, pixeles: [29, 35], colores: alfaGirado },
    { name: 'tiff-planar-franjas.tiff', mimeType: 'image/tiff', ppp: 311.5, pixeles: [35, 29], colores: alfa },
  ];
  const entradas = await Promise.all(casos.map(async ({ name, mimeType }) => ({
    name, mimeType, buffer: await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url)),
  })));
  await page.goto('/herramientas/imagen-a-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles(entradas);
  await page.locator('label[for="tam-ajustada"]').click();
  await page.locator('#calidad').fill('100');
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: /Descargar imagenes.pdf/ }).click()]);
  const doc = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(doc.countPages()).toBe(casos.length);
    for (const [indice, { ppp, pixeles, colores }] of casos.entries()) {
      const resultado = doc.loadPage(indice);
      const mapa = resultado.toPixmap([4, 0, 0, 4, 0, 0], m.ColorSpace.DeviceRGB);
      try {
        const [, , ancho, alto] = resultado.getBounds();
        expect(ancho).toBeCloseTo(pixeles[0] * 72 / ppp, 3);
        expect(alto).toBeCloseTo(pixeles[1] * 72 / ppp, 3);
        const pixels = mapa.getPixels();
        const cuadrantes = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
        for (const [cuadrante, [x, y]] of cuadrantes.entries()) {
          const posicion = Math.round(x * mapa.getWidth()) * 3 + Math.round(y * mapa.getHeight()) * mapa.getStride();
          for (const [canal, valor] of colores[cuadrante].entries()) {
            // El PDF incrusta JPEG. La prueba del lector comprueba los píxeles antes de codificar.
            expect(Math.abs(pixels[posicion + canal] - valor)).toBeLessThanOrEqual(24);
          }
        }
      } finally { mapa.destroy(); resultado.destroy(); }
    }
  } finally { doc.destroy(); }
  expect(peticiones).toEqual([]);
});

test('convierte un PDF con veinte páginas iniciales sin texto a EPUB y lo vuelve a abrir como PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/pdf-a-epub');
  const buffer = await readFile(new URL('../../../docs/paridad/libro-referencia.pdf', import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'libro.pdf', mimeType: 'application/pdf', buffer });
  await expect(page.getByLabel('Título', { exact: true })).toHaveValue('Mi libro');
  await expect(page.getByLabel('Autor', { exact: true })).toHaveValue('Ana Autora');
  await page.getByRole('button', { name: 'Convertir a EPUB', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar libro.epub', exact: true }).click()]);
  const libro = await readFile((await descarga.path())!);
  const archivos = unzipSync(new Uint8Array(libro));
  const xml = Object.entries(archivos).filter(([ruta]) => /\.(xml|opf|ncx|xhtml)$/.test(ruta))
    .map(([ruta, datos]) => [ruta, strFromU8(datos)]);
  const invalidos = await page.evaluate(xml => xml.filter(([, contenido]) =>
    new DOMParser().parseFromString(contenido, 'application/xml').querySelector('parsererror')).map(([ruta]) => ruta), xml);
  expect(invalidos).toEqual([]);
  const ncx = strFromU8(archivos['OEBPS/toc.ncx']);
  expect(ncx).toContain('<text>Capítulo 3</text>');
  expect(archivos['OEBPS/imagenes/portada.jpg']).toBeDefined();

  await page.goto('/herramientas/epub-a-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'vuelta.epub', mimeType: 'application/epub+zip', buffer: libro });
  await page.getByRole('button', { name: 'Convertir a PDF', exact: true }).click();
  const [vuelta] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar vuelta.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await vuelta.path())!)));
  try {
    expect(documento.getMetaData('info:Author')).toBe('Ana Autora');
    expect(documento.loadOutline()?.map(punto => punto.title).slice(-3)).toEqual(['Capítulo 1', 'Capítulo 2', 'Capítulo 3']);
    const texto = [];
    for (let i = 0; i < documento.countPages(); i++) {
      const pagina = documento.loadPage(i), estructura = pagina.toStructuredText();
      try { texto.push(estructura.asText()); }
      finally { estructura.destroy(); pagina.destroy(); }
    }
    expect(texto.join(' ').replace(/\s+/g, ' ')).toContain('Texto del capítulo 3, renglón 11.');
  } finally { documento.destroy(); }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB respetando el orden de las columnas del PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/word-bloques-columnas.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'columnas.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar columnas.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    const texto = extension === 'md' ? bytes.toString('utf8') : Object.entries(unzipSync(new Uint8Array(bytes)))
      .filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre)).map(([, capitulo]) => strFromU8(capitulo)).join('\n');
    expect(texto.match(/Calendario previsto/g)).toHaveLength(2);
    expect(texto.indexOf('El responsable deja constancia')).toBeLessThan(texto.indexOf('Calendario previsto'));
    expect(texto.indexOf('Al terminar se incorpora')).toBeLessThan(texto.indexOf('Registro de las comprobaciones'));
  }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB con una tabla que continúa en otra página', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/tablas-calc-referencia.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'calc.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar calc.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    const tablas = extension === 'md' ? bytes.toString('utf8').trimEnd().split('\n\n').filter(bloque => bloque.startsWith('|'))
      : Object.entries(unzipSync(new Uint8Array(bytes))).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
        .flatMap(([, capitulo]) => strFromU8(capitulo).match(/<table>[\s\S]*?<\/table>/g) ?? []);
    expect(tablas).toHaveLength(6);
    expect(tablas[5].match(/Referencia/g)).toHaveLength(1);
    expect(tablas[5].match(/L-\d{3}/g)).toEqual(Array.from({ length: 52 }, (_, i) => 'L-' + String(i + 7).padStart(3, '0')));
  }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB conservando estilos e importes de las celdas de un PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/tablas-formato-referencia.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'formato.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar formato.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    if (extension === 'md') {
      expect(bytes.toString('utf8')).toContain('| --- | --- | ---: |\n| A \\| B | **Revision** *urgente* | $ 1 234,56 |');
    } else {
      const xhtml = Object.entries(unzipSync(new Uint8Array(bytes))).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
        .map(([, capitulo]) => strFromU8(capitulo)).join('\n');
      expect(xhtml).toContain('<td><strong>Revision</strong> <em>urgente</em></td>');
      expect(xhtml).toContain('<td><code>R`|7</code></td>');
      expect(xhtml).toMatch(/<td style="text-align:\s*right;?">\(35,50\)<\/td>/);
    }
  }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB conservando la jerarquía de encabezados del PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/encabezados-referencia.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'manual.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar manual.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    if (extension === 'md') {
      expect(bytes.toString('utf8').match(/^#{1,4} .+$/gm)).toEqual([
        '# Manual de gestión documental', '## 1. Entrada de expedientes', '### 1.1. Criterios de revisión',
        '## 2. Custodia de documentos', '### 2.1. Criterios de revisión',
      ]);
    } else {
      const archivos = unzipSync(new Uint8Array(bytes));
      const indice = strFromU8(archivos['OEBPS/nav.xhtml']);
      expect(indice).toContain('1. Entrada de expedientes');
      expect(indice).toContain('2. Custodia de documentos');
      expect(indice).not.toContain('Control interno');
      expect(indice).not.toContain('marca literal');
    }
  }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB conservando las listas y casillas del PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/listas-referencia.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'listas.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar listas.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    if (extension === 'md') {
      const resultado = bytes.toString('utf8');
      expect(resultado).toContain('<div style="page-break-after: always"></div>');
      expect(resultado).toContain('1. Preparar el expediente con todos los justificantes.\n   - Guardar una copia descargable');
      expect(resultado).toContain('- [x] Anexos recibidos\n- [ ] Firma pendiente');
    } else {
      const xhtml = Object.entries(unzipSync(new Uint8Array(bytes))).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
        .map(([, capitulo]) => strFromU8(capitulo)).join('\n');
      expect(xhtml).toMatch(/<ol>\s*<li>Preparar el expediente[^<]*<ul>/);
      expect(xhtml).toContain('<li>[x] Anexos recibidos</li>');
      expect(xhtml).toContain('<li>[ ] Firma pendiente</li>');
      expect(xhtml).not.toContain('page-break-after');
    }
  }
  expect(peticiones).toEqual([]);
});

test('descarga un EPUB con los bloques de código y las citas del PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/codigo-citas-referencia.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-epub');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'guia.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a EPUB', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar guia.epub', exact: true }).click()]);
  const archivos = unzipSync(new Uint8Array(await readFile((await descarga.path())!)));
  const capitulos = Object.entries(archivos).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre));
  const xhtml = capitulos.map(([, cuerpo]) => strFromU8(cuerpo)).join('\n');
  expect(xhtml).toContain('````\n## comentario de código\n~~~\n## otro comentario\n</code></pre>');
  expect(xhtml).toContain('<blockquote>');
  const indice = strFromU8(archivos['OEBPS/nav.xhtml']);
  expect(indice).toContain('Segundo ejemplo');
  expect(indice).not.toContain('comentario');
  expect(peticiones).toEqual([]);
});

test('descarga un EPUB con ilustraciones reutilizadas y pies de foto junto a la tabla', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/ilustraciones-referencia.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-epub');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'ilustraciones.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a EPUB', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar ilustraciones.epub', exact: true }).click()]);
  const archivos = unzipSync(new Uint8Array(await readFile((await descarga.path())!)));
  expect(Object.keys(archivos).filter(nombre => /imagen-\d+\.(jpg|png)$/.test(nombre)))
    .toEqual(['OEBPS/imagen-1.jpg', 'OEBPS/imagen-2.png']);
  const xhtml = Object.entries(archivos).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
    .map(([, capitulo]) => strFromU8(capitulo)).join('\n');
  expect(xhtml.match(/<img src="imagen-1\.jpg"/g)).toHaveLength(2);
  expect(xhtml).toMatch(/src="imagen-1\.jpg"[^>]*\/>\s*<\/p>\s*<p>Figura 1[^<]*<\/p>\s*<table>/);
  expect(xhtml).toMatch(/src="imagen-2\.png"[^>]*\/>\s*<\/p>\s*<p>Figura 3/);
  expect(peticiones).toEqual([]);
});

test('descarga un EPUB conservando el giro y recorte de las ilustraciones', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/ilustraciones-giro-recorte.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-epub');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'colocaciones.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a EPUB', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar colocaciones.epub', exact: true }).click()]);
  const archivos = unzipSync(new Uint8Array(await readFile((await descarga.path())!)));
  const ilustraciones = Object.entries(archivos).filter(([nombre]) => /imagen-\d+\.png$/.test(nombre));
  expect(ilustraciones.map(([, datos]) => {
    const png = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
    return [png.getUint32(16), png.getUint32(20)];
  })).toEqual([[80, 120], [88, 80], [120, 80]]);
  const xhtml = Object.entries(archivos).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
    .map(([, capitulo]) => strFromU8(capitulo)).join('\n');
  expect([...xhtml.matchAll(/<img src="([^"]+)/g)].map(([, ruta]) => ruta)).toEqual([
    'imagen-1.png', 'imagen-2.png', 'imagen-3.png', 'imagen-1.png',
  ]);
  expect(peticiones).toEqual([]);
});

test('descarga un EPUB con ilustraciones recortadas mediante trazados', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/ilustraciones-recortes-internos.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-epub');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'trazados.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a EPUB', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar trazados.epub', exact: true }).click()]);
  const archivos = unzipSync(new Uint8Array(await readFile((await descarga.path())!)));
  const deberiaTenerHueco = archivos['OEBPS/imagen-1.png'];
  const imagen = await page.evaluate(async datos => {
    const bytes = Uint8Array.from(datos);
    const mapa = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    try {
      const lienzo = new OffscreenCanvas(mapa.width, mapa.height);
      const ctx = lienzo.getContext('2d')!;
      ctx.drawImage(mapa, 0, 0);
      return [mapa.width, mapa.height, ctx.getImageData(30, 30, 1, 1).data[3], ctx.getImageData(2, 2, 1, 1).data[3]];
    } finally { mapa.close(); }
  }, [...deberiaTenerHueco]);
  expect(imagen).toEqual([90, 60, 0, 255]);
  const xhtml = Object.entries(archivos).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
    .map(([, capitulo]) => strFromU8(capitulo)).join('\n');
  expect([...xhtml.matchAll(/<img src="([^"]+)/g)].map(([, ruta]) => ruta)).toEqual([
    'imagen-1.png', 'imagen-2.png', 'imagen-1.png', 'imagen-3.png',
  ]);
  expect(peticiones).toEqual([]);
});

test('descarga un EPUB con recorte por texto e ilustraciones de baja opacidad', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/ilustraciones-texto-opacidad.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-epub');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'opacidad.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a EPUB', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar opacidad.epub', exact: true }).click()]);
  const archivos = unzipSync(new Uint8Array(await readFile((await descarga.path())!)));
  const mascaras = [1, 2, 3].map(i => [...archivos[`OEBPS/imagen-${i}.png`]]);
  const alfas = await page.evaluate(async imagenes => Promise.all(imagenes.map(async (datos, i) => {
    const imagen = await createImageBitmap(new Blob([Uint8Array.from(datos)], { type: 'image/png' }));
    try {
      const ctx = new OffscreenCanvas(imagen.width, imagen.height).getContext('2d')!;
      ctx.drawImage(imagen, 0, 0);
      const puntos = i === 0 ? [[9, 35], [30, 35]] : [[2, 2], [90, 70]];
      return puntos.map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
    } finally { imagen.close(); }
  })), mascaras);
  expect(alfas).toEqual([[255, 0], [127, 127], [63, 63]]);
  const indice = strFromU8(archivos['OEBPS/nav.xhtml']);
  expect(indice).toContain('Opacidad directa');
  expect(indice).not.toContain('>O</a>');
  expect(peticiones).toEqual([]);
});

test('descarga un EPUB con las ilustraciones bajo una máscara y las superpuestas', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/ilustraciones-mascaras-superpuestas.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-epub');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'mascaras.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a EPUB', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar mascaras.epub', exact: true }).click()]);
  const archivos = unzipSync(new Uint8Array(await readFile((await descarga.path())!)));
  const alfas = await page.evaluate(async imagenes => Promise.all(imagenes.map(async (datos, i) => {
    const imagen = await createImageBitmap(new Blob([Uint8Array.from(datos)], { type: 'image/png' }));
    try {
      const ctx = new OffscreenCanvas(imagen.width, imagen.height).getContext('2d')!;
      ctx.drawImage(imagen, 0, 0);
      return [[8, 50], [80, 50], [120, 50]].filter(([x]) => i < 3 || x < 80).map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
    } finally { imagen.close(); }
  })), [1, 2, 3, 4].map(i => [...archivos[`OEBPS/imagen-${i}.png`]]));
  expect(alfas).toEqual([[243, 126, 62], [0, 0, 255], [255, 255, 255], [127]]);
  expect(strFromU8(archivos['OEBPS/capitulo-003.xhtml'])).toMatch(/imagen-3\.png[^]*imagen-4\.png[^]*composición 39/);
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB conservando los destinos externos de un PDF', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/word-enlaces-referencia.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'enlaces.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar enlaces.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    if (extension === 'md') {
      const resultado = bytes.toString('utf8');
      expect(resultado).toContain('[**anexo** *técnico*](https://example.com/anexo?exp=AR-004&vista=detalle)');
      expect(resultado).toContain('| AR-004 | [Ficha del expediente](https://example.com/expedientes/AR-004) |');
    } else {
      const xhtml = Object.entries(unzipSync(new Uint8Array(bytes))).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
        .map(([, capitulo]) => strFromU8(capitulo)).join('\n');
      expect(xhtml.match(/<a href="(?:https?:|ftp:|mailto:|tel:)/g)).toHaveLength(5);
      expect(xhtml).toContain('<a href="https://example.com/anexo?exp=AR-004&amp;vista=detalle"><strong>anexo</strong> <em>técnico</em></a>');
      expect(xhtml).toContain('<td><a href="https://example.com/expedientes/AR-004">Ficha del expediente</a></td>');
    }
  }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB con saltos internos y enlaces de vuelta', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/enlaces-internos-referencia.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'saltos.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar saltos.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    if (extension === 'md') {
      const resultado = bytes.toString('utf8');
      expect(resultado).toContain('[Volver a la sección especial](#pdf-dest-1-1)');
      expect(resultado).toContain('<a id="pdf-dest-1-1"></a>\n\n## Sección especial');
    } else {
      const archivos = unzipSync(new Uint8Array(bytes));
      const primero = strFromU8(archivos['OEBPS/capitulo-001.xhtml']);
      const segundo = strFromU8(archivos['OEBPS/capitulo-002.xhtml']);
      expect(primero.match(/href="capitulo-002\.xhtml#pdf-dest-2-1"/g)).toHaveLength(2);
      expect(segundo).toMatch(/id="pdf-dest-2-1"><\/a>\s*<h1>Apéndice de consulta<\/h1>/);
      expect(segundo).toContain('href="capitulo-001.xhtml#pdf-dest-1-1">Volver a la sección especial');
    }
  }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown y EPUB con las notas que empiezan en el folio siguiente', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/pdf-notas-entre-folios-referencia.pdf', import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'notas.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar notas.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    if (extension === 'md') {
      const resultado = bytes.toString('utf8');
      expect(resultado).toContain('acta[7](#pdf-dest-2-1)');
      expect(resultado).toContain('[7](#pdf-dest-1-1). Control visual del expediente 26.');
      expect(resultado).toContain('inventario[8](#pdf-dest-3-3)');
      expect(resultado).toContain('[8](#pdf-dest-2-2). Control visual del expediente 39.');
    } else {
      const archivos = unzipSync(new Uint8Array(bytes));
      const [primero, segundo, tercero] = [1, 2, 3].map(i => strFromU8(archivos[`OEBPS/capitulo-00${i}.xhtml`]));
      expect(primero).toContain('Control visual del expediente 17.');
      expect(primero).toContain('acta<a href="capitulo-002.xhtml#pdf-dest-2-1">7</a>');
      expect(segundo).toContain('<a href="capitulo-001.xhtml#pdf-dest-1-1">7</a>. Control visual del expediente 26.');
      expect(segundo).toContain('inventario<a href="capitulo-003.xhtml#pdf-dest-3-3">8</a>');
      expect(tercero).toContain('<a href="capitulo-002.xhtml#pdf-dest-2-2">8</a>. Control visual del expediente 39.');
    }
  }
  expect(peticiones).toEqual([]);
});

for (const { titulo, muestra, esperados } of [
  { titulo: 'de varios renglones completas', muestra: 'pdf-notas-continuadas-referencia.pdf', esperados: [
    'transportista que haya realizado la descarga del pedido 17.', 'recibe en el muelle hasta que el responsable confirma su destino.',
    'la carga del camión, con la hora de salida y el nombre de quien firma.',
  ] },
  { titulo: 'que llevan la marca pegada', muestra: 'pdf-notas-marca-pegada-referencia.pdf', esperados: [
    ' Véase el anexo 17, donde', ' 2019 fue el primer año', ' Véase el plano 52 de la instalación.', 'es de 25 m3 por hora',
  ] },
  { titulo: 'que llaman entre signos', muestra: 'pdf-notas-entre-signos-referencia.pdf', esperados: [
    'siguen a la publicación, incluidos los sábados.', 'También sirve el pasaporte 39.', '(3) Consulte las condiciones.',
  ] },
]) test(`descarga Markdown y EPUB con las notas ${titulo}`, async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/' + muestra, import.meta.url));
  for (const [slug, extension, destino] of [['a-markdown', 'md', 'Markdown'], ['pdf-a-epub', 'epub', 'EPUB']]) {
    await page.goto('/herramientas/' + slug);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'notas.pdf', mimeType: 'application/pdf', buffer });
    await page.getByRole('button', { name: 'Convertir a ' + destino, exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar notas.' + extension, exact: true }).click()]);
    const bytes = await readFile((await descarga.path())!);
    const resultado = extension === 'md' ? bytes.toString('utf8')
      : Object.entries(unzipSync(new Uint8Array(bytes))).filter(([nombre]) => /capitulo.*\.xhtml$/.test(nombre))
        .map(([, capitulo]) => strFromU8(capitulo)).join('\n');
    for (const esperado of esperados) expect(resultado).toContain(esperado);
    expect(resultado).not.toMatch(/embalaje elaboración|22019|1Véase/);
  }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown conservando capítulos y enlaces al importar un EPUB', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/libro-enlaces-referencia.epub', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'libro.epub', mimeType: 'application/epub+zip', buffer });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar libro.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  expect(texto).toContain('**Title:** Manual de campo');
  expect(texto.indexOf('# Consulta inicial')).toBeLessThan(texto.indexOf('# Apéndice práctico'));
  expect(texto).toContain('[Ir al apartado del apéndice](#epub-dest-2-1)');
  expect(texto).toContain('| <a id="epub-dest-1-3"></a>A-7 | <a id="epub-dest-1-4"></a>[Revisar ficha](#epub-dest-2-1) |');
  expect(texto).toContain('[Volver a la fila](#epub-dest-1-3) o [ir a la celda](#epub-dest-1-4).');
  expect(texto).toContain('[Volver al apartado original](#epub-dest-1-1)');
  expect(peticiones).toEqual([]);
});

test('descarga Markdown con las listas de un EPUB numeradas por su hoja de estilo', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/libro-listas-css-referencia.epub', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'manual.epub', mimeType: 'application/epub+zip', buffer });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar manual.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  for (const elemento of ['- A\\. Abrir el registro 17', '   - ii\\. Muelle dos', '- AA\\. Plazo de cierre', '- 01\\. Lectura 39',
    '- A\\. Llave', '1. Primera', '- II\\. Dos romano', '2. Decimal']) expect(texto.split('\n')).toContain(elemento);
  expect(peticiones).toEqual([]);
});

test('conserva en Markdown el SVG de un EPUB con el DOCTYPE del estándar', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  const original = await readFile(new URL('../../../docs/paridad/libro-ilustraciones-referencia.epub', import.meta.url));
  const archivos = unzipSync(new Uint8Array(original));
  const doctype = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">';
  for (const ruta of Object.keys(archivos).filter(ruta => ruta.endsWith('/vector'))) {
    archivos[ruta] = strToU8(strFromU8(archivos[ruta]).replace('<svg', doctype + '<svg'));
  }
  const textos: string[] = [];
  for (const buffer of [original, Buffer.from(zipSync(archivos))]) {
    await page.goto('/herramientas/a-markdown');
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'libro.epub', mimeType: 'application/epub+zip', buffer });
    await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar libro.md', exact: true }).click()]);
    textos.push(await readFile((await descarga.path())!, 'utf8'));
  }
  expect(textos[1]).toBe(textos[0]);
});

/** Los rellenos de cada página, con su color en 0-255 y su caja. */
function rellenos(documento: m.Document, numero: number): { color: string; caja: m.Rect }[] {
  const pagina = documento.loadPage(numero), cajas: { color: string; caja: m.Rect }[] = [];
  const dispositivo = new m.Device({ fillPath: (ruta, _regla, matriz, espacio, canales) => {
    try { cajas.push({ color: canales.map(c => Math.round(c * 255)).join(','), caja: limiteTrazado(ruta, matriz) }); }
    finally { ruta.destroy(); espacio.destroy(); }
  } });
  try { pagina.run(dispositivo, m.Matrix.identity); dispositivo.close(); }
  finally { dispositivo.destroy(); pagina.destroy(); }
  return cajas;
}

async function exportarPdf(page: Page, slug: string, boton: string, muestra: string): Promise<m.PDFDocument> {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/herramientas/' + slug);
  const buffer = await readFile(new URL('../../../docs/paridad/' + muestra, import.meta.url));
  await page.locator('app-file-queue input[type=file]').first().setInputFiles({ name: muestra, mimeType: 'application/octet-stream', buffer });
  await page.getByRole('button', { name: boton, exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Descargar .*\.pdf$/ }).click()]);
  return new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
}

const textoDePagina = (documento: m.Document, numero: number) => {
  const pagina = documento.loadPage(numero), texto = pagina.toStructuredText();
  try { return texto.asText(); } finally { texto.destroy(); pagina.destroy(); }
};

test('imprime un Markdown largo con columnas proporcionales, símbolos y código legible', async ({ page }) => {
  const documento = await exportarPdf(page, 'markdown-a-pdf', 'Crear el PDF', 'informe-largo-referencia.md');
  try {
    const textos = Array.from({ length: documento.countPages() }, (_, i) => textoDePagina(documento, i));
    expect(textos).toHaveLength(6);
    for (const texto of textos.slice(0, 4)) expect(texto).toMatch(/Ref\s+Concepto\s+Uds\s+Importe/);
    expect(textos.join('\n')).toMatch(/☐ Pendiente[^]*☑ Hecho/);
    expect(textos.join('\n')).toMatch(/Total\s+12285\s+51187\.50 €/);
    // La descripción cabe en un renglón en todos los fragmentos de la tabla.
    for (const numero of [1, 40, 90]) expect(textos.join('\n')).toContain(`Descripción del concepto número ${numero}\n`);
    // Un fondo «none» no es un fondo negro.
    for (let i = 0; i < textos.length; i++) expect(rellenos(documento, i).some(({ color }) => color === '0,0,0')).toBe(false);
  } finally { documento.destroy(); }
});

test('no deja un recuadro vacío bajo el contenido al saltar de página', async ({ page }) => {
  for (const [slug, muestra] of [['markdown-a-pdf', 'portada-escrituras-referencia.md'], ['html-a-pdf', 'html-saltos-fondos-referencia.html']]) {
    const documento = await exportarPdf(page, slug, 'Crear el PDF', muestra);
    try {
      const alto = 297 * 72 / 25.4, margen = (slug === 'html-a-pdf' ? 15 : 24) * 72 / 25.4;
      for (let i = 0; i < documento.countPages(); i++) {
        expect(rellenos(documento, i).filter(({ color, caja }) => color !== '255,255,255' && caja[1] > alto - margen - 0.5)).toEqual([]);
      }
      expect(textoDePagina(documento, 1)).toContain(slug === 'html-a-pdf' ? 'Texto 17 ☐ ✓ ─ ₂' : 'Subíndice H₂O, casillas ☐ ☑, marcos ┌─┐');
    } finally { documento.destroy(); }
  }
});

test('conserva los fondos, los enlaces y los marcadores al convertir un EPUB en PDF', async ({ page }) => {
  const documento = await exportarPdf(page, 'epub-a-pdf', 'Convertir a PDF', 'libro-fondos-enlaces-referencia.epub');
  try {
    expect(documento.countPages()).toBe(3);
    expect(documento.loadOutline()?.map(({ title, page: destino }) => [title, destino])).toEqual([['Uno', 0], ['Dos', 2]]);
    const enlaces = [0, 2].map(numero => {
      const pagina = documento.loadPage(numero), lista = pagina.getLinks();
      try { return lista.map(enlace => enlace.isExternal() ? enlace.getURI() : documento.resolveLink(enlace)); }
      finally { lista.forEach(enlace => enlace.destroy()); pagina.destroy(); }
    });
    expect(enlaces.map(lista => lista.map(String).sort())).toEqual([['1', '2', 'https://ejemplo.es/'], ['0']]);
    // Sin contar los bordes de la tabla, que son negros y finos.
    const colores = new Set(rellenos(documento, 0).filter(({ caja }) => caja[2] - caja[0] > 5 && caja[3] - caja[1] > 5).map(({ color }) => color));
    expect(colores).toContain('34,68,102');
    expect(colores).toContain('51,51,51');
    expect(colores).not.toContain('0,0,0');
  } finally { documento.destroy(); }
});

test('descarga Markdown con listas, citas y código al importar un EPUB', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/libro-estructura-referencia.epub', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'taller.epub', mimeType: 'application/epub+zip', buffer });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar taller.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  expect(texto).toContain('9. <a id="epub-dest-1-1"></a>');
  expect(texto).toContain('     4. Medir.');
  expect(texto).toContain('14) Registrar el cambio de numeración.');
  expect(texto).toContain('> > ````text\n> >   valor = "<literal>"\n> >\n> >\n> > ```');
  expect(texto).toContain('> Fin de la cita, con ~~una corrección~~.');
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  await expect(visor.getByRole('link', { name: 'Ir a la letra Y', exact: true })).toHaveAttribute('href', 'about:srcdoc#epub-dest-1-3');
  await expect(visor.getByText('Y. Primera letra.', { exact: true })).toBeVisible();
  await expect(visor.getByText('AA. Doble letra.', { exact: true })).toBeVisible();
  await expect(visor.getByText('xxvii. Vuelta al romano.', { exact: true })).toBeVisible();
  await expect(visor.locator('ol[start="28"] > li')).toHaveText('Numeración decimal temporal.');
  await expect(visor.locator('ol[start="7"] > li')).toHaveText('Segundo grupo consecutivo.');
  await expect(visor.locator('ol[start="0"] > li')).toHaveText(['Inicio desde cero.', 'Continuación desde cero.']);
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    const contenido: string[] = [];
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), estructura = pagina.toStructuredText();
      try { contenido.push(estructura.asText()); }
      finally { estructura.destroy(); pagina.destroy(); }
    }
    expect(contenido.join('\n')).toContain('AA. Doble letra.');
    expect(contenido.join('\n')).toContain('xxvii. Vuelta al romano.');
  } finally { pdf.destroy(); }
  expect(peticiones).toEqual([]);
});

test('descarga Markdown con imágenes de un EPUB y las abre sin red en el visor', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const buffer = await readFile(new URL('../../../docs/paridad/libro-ilustraciones-referencia.epub', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'ilustraciones.epub', mimeType: 'application/epub+zip', buffer });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar ilustraciones.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  expect(texto.match(/\]: data:image\//g)).toHaveLength(7);
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  for (const nombre of ['Esquema [azul]', 'Copia del esquema', 'Fotografía', 'Animación', 'Color WebP']) {
    await expect(visor.getByRole('img', { name: nombre, exact: true })).toHaveJSProperty('naturalWidth', 16);
  }
  const vector = visor.getByRole('img', { name: 'Vector con texto alternativo', exact: true });
  const copia = visor.getByRole('img', { name: 'Copia del vector', exact: true });
  const alternativo = visor.getByRole('img', { name: 'Vector con recurso naranja', exact: true });
  const compuesta = visor.getByRole('img', { name: 'Miniatura & marco', exact: true });
  await expect(vector).toHaveJSProperty('naturalWidth', 28);
  await expect(vector).toHaveJSProperty('naturalHeight', 16);
  await expect(copia).toHaveAttribute('src', (await vector.getAttribute('src'))!);
  await expect(alternativo).toHaveJSProperty('naturalWidth', 28);
  await expect(compuesta).toHaveJSProperty('naturalWidth', 24);
  await expect(compuesta).toHaveJSProperty('naturalHeight', 18);
  await expect(visor.locator('a[id="epub-dest-1-2"] + img')).toHaveAttribute('alt', 'Miniatura & marco');
  const coloresSvg = (imagen: typeof vector, puntos: number[][]) => imagen.evaluate((img: HTMLImageElement, centros) => {
    const lienzo = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    const ctx = lienzo.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    return centros.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
  }, puntos);
  const colores = await coloresSvg(vector, [[0, 0], [5, 8], [22, 8], [2, 12]]);
  expect(colores[0][3]).toBe(0);
  expect(colores[1][2]).toBeGreaterThan(colores[1][1]);
  expect(colores[2][1]).toBeGreaterThan(colores[2][2]);
  expect(colores[3]).toEqual([20, 200, 30, 255]);
  expect(await coloresSvg(alternativo, [[2, 12]])).toEqual([[250, 90, 8, 255]]);
  const marco = await coloresSvg(compuesta, [[1, 1], [2, 8], [8, 8]]);
  expect(marco[0]).toEqual([209, 79, 36, 255]);
  expect(marco[1][3]).toBe(0);
  expect(marco[2][3]).toBeGreaterThan(0);
  await expect(visor.getByText('Figura principal.', { exact: true })).toBeVisible();
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    let ilustraciones = 0;
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), contenido = pagina.toStructuredText('preserve-images');
      try { contenido.walk({ onImageBlock() { ilustraciones++; } }); }
      finally { contenido.destroy(); pagina.destroy(); }
    }
    expect(ilustraciones).toBe(9);
  } finally { pdf.destroy(); }
  expect(externas).toEqual([]);
});

test.describe('Navegación táctil en el visor Markdown', () => {
  // Con DPR emulado mayor que 1, Chromium 159 reduce el área interactiva del iframe aislado.
  test.use({ deviceScaleFactor: 1 });

  test('descarga Markdown de DOCX y salta a un marcador de Word situado en una tabla', async ({ page }) => {
    const peticiones: string[] = [];
    await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
    const buffer = await readFile(new URL('../../../docs/paridad/libro-word-enlaces-referencia.docx', import.meta.url));
    await page.goto('/herramientas/a-markdown');
    await page.locator('app-file-queue input[type=file]').setInputFiles({
      name: 'guia.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer,
    });
    await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar guia.md', exact: true }).click()]);
    const texto = await readFile((await descarga.path())!, 'utf8');
    expect(texto).toContain('[saltar a la fila](#docx-dest-1-2)');
    expect(texto).toContain('[*Campo al apéndice*](#docx-dest-1-1)');
    await page.goto('/herramientas/visor-markdown');
    await page.locator('label[for="modo-texto"]').click();
    await page.locator('#texto-md').fill(texto);
    const visor = page.frameLocator('iframe');
    const salto = visor.getByRole('link', { name: 'saltar a la fila', exact: true });
    await expect(salto).toHaveAttribute('href', 'about:srcdoc#docx-dest-1-2');
    await expect(visor.getByRole('link', { name: 'A | B', exact: true })).toHaveAttribute('href', 'mailto:equipo@example.com');
    const destinoActivo = () => visor.locator('body').evaluate(body => body.querySelector(':target')?.id);
    await salto.tap();
    await expect.poll(destinoActivo).toBe('docx-dest-1-2');
    await expect(visor.getByRole('cell', { name: 'B-17', exact: true })).toBeVisible();
    await visor.getByRole('link', { name: 'volver al apéndice', exact: true }).tap();
    await expect.poll(destinoActivo).toBe('docx-dest-1-1');
    expect(peticiones).toEqual([]);
  });
});

test('descarga Markdown de DOCX conservando la numeración de sus listas anidadas', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/word-listas-referencia.docx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'listas.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar listas.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  await expect(visor.locator('ol[start="9"] > li > ul > li > ul > li')).toHaveText('Preparar el equipo.');
  await expect(visor.getByText('9.c) Tarea heredada del estilo.', { exact: true })).toBeVisible();
  await expect(visor.getByText('10.b) Subapartado reiniciado.', { exact: true })).toBeVisible();
  await expect(visor.getByRole('heading', { name: '30. Encabezado numerado' })).toBeVisible();
  await expect(visor.locator('ol[start="31"] > li > ul > li')).toHaveText([
    '31 / iv. Numeración romana sustituida.', '31 / v. Segunda romana de la instancia.',
  ]);
  await expect(visor.getByText('4.9. Inciso que continúa.', { exact: true })).toBeVisible();
  await expect(visor.getByText('AA. Primera letra doble.', { exact: true })).toBeVisible();
  await expect(visor.getByText('BB. Segunda letra doble.', { exact: true })).toBeVisible();
  await expect(visor.locator('main > ol:not([start])')).toHaveCount(2);
  await expect(visor.locator('main > p').last()).toHaveText('Formato explícito sin marcador.');
  expect(peticiones).toEqual([]);
});

test('descarga Markdown de DOCX con imágenes y las imprime sin conexión', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const buffer = await readFile(new URL('../../../docs/paridad/word-ilustraciones-referencia.docx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'guia.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar guia.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  expect(texto.match(/\]: data:image\//g)).toHaveLength(3);
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  const plano = visor.getByRole('img', { name: 'Plano [azul] & detalle', exact: true });
  const copia = visor.getByRole('row').filter({ hasText: 'B-17' }).getByRole('img', { name: 'Copia del plano', exact: true });
  await expect(plano).toHaveJSProperty('naturalWidth', 16);
  await expect(copia).toHaveAttribute('src', (await plano.getAttribute('src'))!);
  const enlace = visor.getByRole('link', { name: 'Foto de ejemplo', exact: true });
  await expect(enlace).toHaveAttribute('href', 'https://example.com/lamina');
  await expect(enlace.getByRole('img')).toHaveJSProperty('naturalWidth', 24);
  await expect(visor.getByRole('img', { name: 'Diagrama SVG', exact: true })).toHaveJSProperty('naturalWidth', 28);
  await expect(visor.getByText('Imagen de un servidor externo', { exact: true })).toBeVisible();
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    let ilustraciones = 0;
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), contenido = pagina.toStructuredText('preserve-images');
      try { contenido.walk({ onImageBlock() { ilustraciones++; } }); }
      finally { contenido.destroy(); pagina.destroy(); }
    }
    expect(ilustraciones).toBe(4);
  } finally { pdf.destroy(); }
  expect(externas).toEqual([]);
});

test('convierte HTML en Windows-1251 y Markdown con pies de página desde la interfaz', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  for (const [slug, nombre, mimeType] of [['html-a-pdf', 'html-referencia.html', 'text/html'],
    ['markdown-a-pdf', 'pie-referencia.md', 'text/markdown']]) {
    await page.goto(`/herramientas/${slug}`);
    const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType, buffer });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const resultado = nombre.replace(/\.[^.]+$/, '.pdf');
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${resultado}`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      if (slug === 'html-a-pdf') {
        const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
        try { expect(texto.asText()).toContain('Отчёт о работе'); }
        finally { texto.destroy(); pagina.destroy(); }
      } else {
        const titulos = ['Primer título', 'Último en la primera página', 'Capítulo de prueba — Καλημέρα'];
        expect(documento.countPages()).toBe(titulos.length);
        for (const [i, titulo] of titulos.entries()) {
          const pagina = documento.loadPage(i);
          try {
            expect(pagina.search(titulo).some(hallazgo => hallazgo[0][1] > 790)).toBe(true);
            expect(pagina.search(`Página ${i + 1} de 3`)[0]?.[0][1]).toBeGreaterThan(790);
          } finally { pagina.destroy(); }
        }
      }
    } finally { documento.destroy(); }
  }
  expect(peticiones).toEqual([]);
});

test('exporta Markdown y HTML con una imagen grande y conserva la posición del ancla', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const ancho = 1200, alto = 680;
  const foto = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, ancho, alto], false);
  let png: string;
  try {
    let estado = 1744;
    const pixeles = foto.getPixels();
    for (let i = 0; i < pixeles.length; i++) {
      estado = Math.imul(1664525, estado) + 1013904223;
      pixeles[i] = estado >>> 24;
    }
    png = Buffer.from(foto.asPNG()).toString('base64');
  } finally { foto.destroy(); }
  const contexto = Array.from({ length: 8 }, (_, i) => `Línea de contexto ${i + 1}.`);
  const titulo = '<h2 id="detalle">Detalle de la ilustración</h2>';
  for (const [slug, extension, mimeType] of [['markdown-a-pdf', 'md', 'text/markdown'], ['html-a-pdf', 'html', 'text/html']]) {
    const cuerpo = slug === 'markdown-a-pdf'
      ? ['# Memoria ilustrada', '[Ir al detalle](#detalle)', ...contexto, titulo,
        '![Fotografía de referencia][imagen]', `[imagen]: data:image/png;base64,${png}`].join('\n\n')
      : '<meta charset="utf-8"><h1>Memoria ilustrada</h1><a href="#detalle">Ir al detalle</a>'
        + contexto.map(linea => `<p>${linea}</p>`).join('') + titulo + `<img alt="Fotografía de referencia" style="max-width:100%" src="data:image/png;base64,${png}">`;
    expect(cuerpo.length).toBeGreaterThan(2_000_000);
    await page.goto(`/herramientas/${slug}`);
    await page.locator('app-file-queue input[type=file]').setInputFiles({
      name: `ilustrado.${extension}`, mimeType, buffer: Buffer.from(cuerpo),
    });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar ilustrado.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    const pagina = documento.loadPage(0), contenido = pagina.toStructuredText('preserve-images');
    const enlaces = pagina.getLinks();
    try {
      expect(documento.countPages()).toBe(1);
      const dimensiones: number[][] = [];
      contenido.walk({ onImageBlock: (_caja, _matriz, imagen) => {
        try { dimensiones.push([imagen.getWidth(), imagen.getHeight()]); }
        finally { imagen.destroy(); }
      } });
      expect(dimensiones).toEqual([[ancho, alto]]);
      expect(enlaces).toHaveLength(1);
      const destino = documento.resolveLinkDestination(enlaces[0]);
      const altura = pagina.search('Detalle de la ilustración')[0][0][1];
      expect(destino.page).toBe(0);
      expect(destino.x).toBeCloseTo((slug === 'markdown-a-pdf' ? 20 : 15) * 72 / 25.4, 1);
      expect(Math.abs(destino.y - altura)).toBeLessThan(20);
    } finally { enlaces.forEach(enlace => enlace.destroy()); contenido.destroy(); pagina.destroy(); documento.destroy(); }
  }
  expect(peticiones).toEqual([]);
});

test('exporta los SVG de Markdown como figuras vectoriales sin conexión', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  const nombre = 'markdown-svg-referencia.md';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.goto('/herramientas/markdown-a-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/markdown', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar markdown-svg-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const fondos: m.Rect[] = [];
  let imagenes = 0;
  const dispositivo = new m.Device({
    fillPath: (ruta, _regla, matriz, espacio, canales) => {
      try {
        if (canales.map(c => Math.round(c * 255)).join(',') === '40,124,86') {
          fondos.push(limiteTrazado(ruta, matriz));
        }
      } finally { ruta.destroy(); espacio.destroy(); }
    },
    fillImage: imagen => { imagenes++; imagen.destroy(); },
  });
  try {
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(texto.asText()).toContain('Plano de referencia');
    expect(imagenes).toBe(0);
    expect(fondos).toHaveLength(3);
    for (const [i, [x0, y0, x1, y1]] of fondos.entries()) {
      expect(x1 - x0).toBeCloseTo(i === 2 ? 60 : 90, 1);
      expect(y1 - y0).toBeCloseTo(i === 2 ? 30 : 45, 1);
    }
  } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('repite los encabezados de una tabla larga de Markdown al cambiar de página', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const filas = Array.from({ length: 110 }, (_, i) => `Partida ${String(i + 1).padStart(3, '0')}`);
  const markdown = ['# Libro de movimientos', '', '| Concepto registrado | Fecha de operación | Importe neto |',
    '| --- | --- | ---: |', ...filas.map((nombre, i) => `| ${nombre} | 19/12/2026 | ${i + 1},98 € |`),
    '', 'Último movimiento archivado.'].join('\n');
  await page.goto('/herramientas/markdown-a-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'tabla-larga.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown),
  });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar tabla-larga.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(4);
    const recuperadas: string[] = [];
    for (let i = 0; i < documento.countPages(); i++) {
      const pagina = documento.loadPage(i);
      const contenido = pagina.toStructuredText();
      try {
        const texto = contenido.asText();
        for (const columna of ['Concepto registrado', 'Fecha de operación', 'Importe neto']) {
          expect(texto.match(new RegExp(columna, 'g'))).toHaveLength(1);
        }
        recuperadas.push(...(texto.match(/Partida \d{3}/g) ?? []));
        expect(texto).toContain(`Página ${i + 1} de 4`);
        if (i === 3) expect(texto).toContain('Último movimiento archivado.');
      } finally { contenido.destroy(); pagina.destroy(); }
    }
    expect(recuperadas).toEqual(filas);
  } finally { documento.destroy(); }
  expect(peticiones).toEqual([]);
});

test('descarga los correos y su ZIP sin perder los adjuntos de nombres similares', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/correo-a-pdf');
  const muestra = await readFile(new URL('../../../docs/paridad/correo-referencia.eml', import.meta.url));
  const archivos = ['acta-uno.eml', 'acta-dos.eml'].map(name => ({ name, buffer: muestra, mimeType: 'message/rfc822' }));
  await page.locator('app-file-queue input[type=file]').setInputFiles(archivos);
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar todo en un ZIP' }).click()]);
  const paquete = unzipSync(Uint8Array.from(await readFile((await descarga.path())!)));
  expect(Object.keys(paquete)).toEqual([
    'acta-uno.pdf', 'adjunto-1.png', 'Acta.TXT', 'ACTA-2.txt', 'Mensaje inicial.eml',
    'acta-dos.pdf', 'adjunto-1-2.png', 'Acta-3.TXT', 'ACTA-2-2.txt', 'Mensaje inicial-2.eml',
  ]);
  expect(strFromU8(paquete['Acta-3.TXT'])).toBe('original');
  expect(strFromU8(paquete['ACTA-2-2.txt'])).toBe('copia');
  expect(strFromU8(paquete['Mensaje inicial.eml'])).toContain('Contenido del correo reenviado.');
  const pdf = new m.PDFDocument(paquete['acta-dos.pdf']);
  const pagina = pdf.loadPage(0), texto = pagina.toStructuredText();
  try {
    const linea = texto.asText().replace(/\s+/g, ' ');
    expect(linea).toContain('23/09/2026 10:25 (+0200)');
    expect(linea).toContain('Acta.TXT (8 B)');
    expect(linea).toContain('100 €');
  } finally { texto.destroy(); pagina.destroy(); pdf.destroy(); }
  expect(peticiones).toEqual([]);
});

for (const muestra of [{
  titulo: 'extrae las tres tablas de la muestra aunque una tenga bordes discontinuos', archivo: 'tablas-referencia',
  tablas: [
    { pagina: 1, indice: 1, filas: [['Código', 'Importe'], ['08001', 1234.56]] },
    { pagina: 1, indice: 2, filas: [['Producto', 'Descuento'], ['=1+2', -35.5]] },
    { pagina: 2, indice: 3, filas: [['Artículo', 'Porcentaje'], ['Partida Z', '45 %']] },
  ],
}, {
  titulo: 'extrae las tablas de dos páginas y sitúa los importes en su columna', archivo: 'tablas-celdas-referencia',
  tablas: [
    { pagina: 1, indice: 1, filas: [['Pedido y total', '', 'Centro'], ['A001', 1234.56, 'Grupo Norte'], ['A002', -35.5, '']] },
    { pagina: 2, indice: 2, filas: [['Pedido y total', '', 'Centro'], ['A003', 1234.56, 'Grupo Sur'], ['A004', -35.5, '']] },
  ],
}]) {
  test(muestra.titulo, async ({ page }) => {
    const peticiones: string[] = [];
    await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
    await page.goto('/herramientas/extraer-tablas');
    const nombre = `${muestra.archivo}.pdf`;
    const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, buffer, mimeType: 'application/pdf' });
    await expect(page.getByText(`Se han encontrado ${muestra.tablas.length} tablas`, { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Un JSON con todas las tablas' }).click();
    await page.getByRole('button', { name: 'Extraer las tablas', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${muestra.archivo}-tablas.json`, exact: true }).click()]);
    const resultado = JSON.parse(await readFile((await descarga.path())!, 'utf8'));
    expect(resultado.tablas).toEqual(muestra.tablas);
    expect(peticiones).toEqual([]);
  });
}

test('extrae importes de alta precisión sin redondearlos en JSON ni en Excel', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const corpus = new URL('../../../docs/paridad/', import.meta.url);
  const esperado = JSON.parse(await readFile(new URL('tablas-precision-esperado.json', corpus), 'utf8'));
  const name = 'tablas-precision-referencia.pdf';
  const buffer = await readFile(new URL(name, corpus));
  await page.goto('/herramientas/extraer-tablas');
  await expect(page.getByText(/los importes que perderían precisión se conservan como texto/)).toBeVisible();
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name, buffer, mimeType: 'application/pdf' });
  await expect(page.getByText('Página 1 · 8 filas × 2 columnas')).toBeVisible();
  const extraer = async (opcion: string, formato: string) => {
    await page.getByRole('button', { name: opcion }).click();
    await page.getByRole('button', { name: 'Extraer las tablas', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', {
      name: `Descargar tablas-precision-referencia-tablas.${formato}`, exact: true,
    }).click()]);
    return readFile((await descarga.path())!);
  };
  const json = await extraer('Un JSON con todas las tablas', 'json');
  expect(JSON.parse(json.toString('utf8'))).toEqual(esperado);
  const xlsx = await extraer('Un Excel, una hoja por tabla', 'xlsx');
  const XLSX = await import('xlsx');
  const libro = XLSX.read(xlsx);
  expect(libro.SheetNames).toEqual(['Página 1']);
  const hoja = libro.Sheets['Página 1'];
  esperado.tablas[0].filas.forEach(([, valor]: [string, string | number], i: number) => {
    expect(hoja[`B${i + 1}`]).toMatchObject({ v: valor, t: typeof valor === 'string' ? 's' : 'n' });
  });
  expect(peticiones).toEqual([]);
});

test('inspecciona y elimina los datos adicionales de un BMP sin cambiar sus píxeles', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/limpiar-metadatos');
  const original = await readFile(new URL('../../../docs/paridad/metadatos-referencia.bmp', import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'referencia.bmp', mimeType: 'image/bmp', buffer: original,
  });
  await expect(page.getByRole('checkbox', { name: /Datos adicionales del BMP/ })).toBeChecked();
  await page.getByRole('button', { name: 'Aplicar los cambios', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: /Descargar referencia-sin-metadatos.bmp/ }).click()]);
  const limpio = await readFile((await descarga.path())!);
  expect(limpio.includes(Buffer.from('Datos privados de prueba BMP'))).toBe(false);
  function pixeles(datos: Buffer) {
    const imagen = new m.Image(Uint8Array.from(datos));
    const mapa = imagen.toPixmap();
    try { return { medidas: [mapa.getWidth(), mapa.getHeight()], datos: [...mapa.getPixels()] }; }
    finally { mapa.destroy(); imagen.destroy(); }
  }
  expect(pixeles(limpio)).toEqual(pixeles(original));
  expect(peticiones).toEqual([]);
});

test('genera un QR PNG y lo conserva en el almacenamiento privado', async ({ page }) => {
  await page.goto('/herramientas/generar-qr');
  await page.locator('#texto').fill('Hola desde Android sin conexión');
  await page.getByRole('button', { name: /Generar el código/ }).click();
  await expect(page.getByText('Tu archivo está listo', { exact: true })).toBeVisible();
  const descargado = page.waitForEvent('download');
  await page.getByRole('button', { name: /Descargar codigo-qr.png/ }).click();
  const download = await descargado;
  expect((await readFile((await download.path())!)).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await page.reload();
  await page.getByRole('button', { name: /^Espacio en el teléfono/ }).click();
  await expect(page.getByText('Tus archivos permanecen en este teléfono', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Vaciar ahora', exact: true }).click();
  await page.getByRole('button', { name: 'Sí, vaciar', exact: true }).click();
  await expect(page.getByText('No tienes archivos guardados.', { exact: true })).toBeVisible();
});

test('lee códigos a 40 MP en PNG y PDF y rechaza una página que supera el límite', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const imagenQr = await QRCode.toBuffer('QR de imagen de 40 MP', { width: 280 });
  const paginaQr = await QRCode.toBuffer('QR de PDF a 150 ppp', { width: 280 });
  const crearPdf = (nombre: string, alto: number) => {
    const doc = new m.PDFDocument();
    const marca = new m.Image(new Uint8Array(paginaQr));
    try {
      const recurso = doc.addImage(marca);
      const pagina = doc.addPage([0, 0, 3840, alto], 0, { XObject: { QR: recurso } },
        'q 150 0 0 150 2800 650 cm /QR Do Q');
      try { doc.insertPage(-1, pagina); }
      finally { pagina.destroy(); recurso.destroy(); }
      const datos = doc.saveToBuffer('compress');
      try { return { name: nombre, mimeType: 'application/pdf', buffer: Buffer.from(datos.asUint8Array()) }; }
      finally { datos.destroy(); }
    } finally { marca.destroy(); doc.destroy(); }
  };
  await page.goto('/herramientas/leer-codigo');
  const png = await page.evaluate(async datos => {
    const qr = await createImageBitmap(new Blob([Uint8Array.from(datos)], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(8000, 5000), contexto = canvas.getContext('2d')!;
    contexto.fillStyle = '#fff';
    contexto.fillRect(0, 0, canvas.width, canvas.height);
    contexto.drawImage(qr, 6600, 3600);
    qr.close();
    return Array.from(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
  }, [...imagenQr]);
  const archivos = page.locator('app-file-queue input[type=file]:not([webkitdirectory])');
  await archivos.setInputFiles([
    { name: 'qr-40.png', mimeType: 'image/png', buffer: Buffer.from(png) },
    crearPdf('qr-150.pdf', 2400),
  ]);
  await expect(page.getByText('QR de imagen de 40 MP', { exact: true })).toBeVisible({ timeout: 35_000 });
  await expect(page.getByText('QR de PDF a 150 ppp', { exact: true })).toBeVisible();
  await expect(page.locator('.card-body p').filter({ hasText: /QR Code\s*·\s*página 1/ })).toBeVisible();
  await page.goto('/herramientas/leer-codigo');
  await archivos.setInputFiles(crearPdf('exceso.pdf', 2401));
  await expect(page.getByText('La página supera 40 megapíxeles. Redúcela antes de abrirla.')).toBeVisible();
  expect(peticiones).toEqual([]);
});

test('abre el HEIC grande en el lector local de códigos', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/leer-codigo');
  const [motor] = await Promise.all([
    page.waitForResponse('**/assets/heif/libheif-bundle.mjs'),
    page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles({
      name: 'elemento-unico.heic', mimeType: 'image/heic',
      buffer: await readFile(new URL('../../../docs/paridad/heic-elemento-unico-27mp.heic', import.meta.url)),
    }),
  ]);
  expect(motor.ok()).toBe(true);
  await expect(page.getByText(/No se ha encontrado ningún código/)).toBeVisible({ timeout: 25_000 });
  expect(peticiones).toEqual([]);
});

test('recupera un QR diminuto con el mismo filtro Lanczos que Web y Windows', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/herramientas/leer-codigo');
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles({
    name: 'codigo-diminuto.png', mimeType: 'image/png',
    buffer: await readFile(new URL('../../../docs/paridad/codigo-diminuto.png', import.meta.url)),
  });
  await expect(page.getByRole('link', { name: 'https://ejemplo.es/factura/2026-014', exact: true })).toBeVisible();
});

test('genera códigos QR que ZXing lee con el mismo contenido que Web y Windows', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/');
  const worker = (await readdir('dist/android/browser')).find(n => n.startsWith('worker-') && n.endsWith('.js'))!;
  const casos = JSON.parse(await readFile(new URL('../../../docs/paridad/codigos-qr.json', import.meta.url), 'utf8'));
  const muestras = await Promise.all(['codigo-referencia.tiff', 'codigos-referencia.pdf'].map(async name => ({
    name, bytes: [...await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url))],
  })));
  const leidos = await page.evaluate(async ({ worker, casos, muestras }) => {
    const w = new Worker('/' + worker, { type: 'module' });
    const ejecutar = (slug: string, opciones: Record<string, unknown>,
                      archivos: { name: string; blob: Blob }[] = []) => new Promise<any>((resolve, reject) => {
      w.onerror = () => reject(new Error('El worker ha fallado'));
      w.onmessage = ({ data }) => {
        if (data.tipo === 'progreso') return;
        if (data.tipo === 'error') reject(new Error(data.mensaje)); else resolve(data.resultado);
      };
      w.postMessage({ slug, opciones, archivos });
    });
    try {
      const resultados = [];
      for (const { opciones } of casos) {
        const qr = await ejecutar('generar-qr', { ...opciones, escala: 4 });
        const leido = await ejecutar('leer-codigo/inspeccionar', {}, qr.archivos);
        const [codigo] = leido.datos.informes[0].codigos;
        resultados.push({ contenido: codigo.contenido, clase: codigo.clase, formato: codigo.formato });
      }
      const archivos = muestras.map(({ name, bytes }) => ({ name,
        blob: new Blob([new Uint8Array(bytes)], { type: name.endsWith('.pdf') ? 'application/pdf' : 'image/tiff' }) }));
      const lineales = await ejecutar('leer-codigo/inspeccionar', {}, archivos);
      return { resultados, lineales: lineales.datos.informes };
    } finally { w.terminate(); }
  }, { worker, casos, muestras });
  expect(leidos.resultados).toEqual(casos.map(({ contenido, clase }: { contenido: string; clase: string }) => (
    { contenido, clase, formato: 'QR Code' })));
  expect(leidos.lineales.map((informe: { codigos: unknown }) => informe.codigos)).toEqual([
    [{ formato: 'Code 128', contenido: 'CAJA-01357', clase: 'texto' }],
    [{ formato: 'Code 128', contenido: 'CAJA-01357', clase: 'texto', pagina: 1 },
      { formato: 'EAN-13', contenido: '5901234123457', clase: 'texto', pagina: 3 }],
  ]);
});

test('numera y previsualiza localmente antes de descargar', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/herramientas/numerar-paginas');
  for (const id of ['fmt-pagina-de-total', 'bor-arriba', 'ali-derecha', 'fue-serif', 'col-azul']) {
    await page.locator(`label[for="${id}"]`).click();
  }
  await page.locator('#desde').fill('2');
  await page.locator('#empezar').fill('7');
  const muestra = fileURLToPath(new URL('../../../docs/paridad/numerar-referencia.pdf', import.meta.url));
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles(muestra);
  const vista = page.getByAltText('Vista previa de la página');
  await expect(vista).toBeVisible();
  await page.getByLabel('Página', { exact: true }).selectOption({ label: 'Página 5 de 5' });
  await expect.poll(() => vista.evaluate((img: HTMLImageElement) => img.naturalHeight)).toBe(788);
  const bytesVista = await vista.evaluate(async (img: HTMLImageElement) => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
  await page.getByRole('button', { name: 'Numerar el PDF' }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar numerar-referencia-numerado.pdf', exact: true }).click()]);
  const doc = new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  try {
    for (let n = 0; n < doc.countPages(); n++) {
      const hoja = doc.loadPage(n), texto = hoja.toStructuredText();
      try {
        expect(texto.asText().split('\n').filter(Boolean)).toEqual(
          n ? [`Hoja ${n + 1}`, `Página ${n + 6} de 10`] : ['Hoja 1']);
        if (n === 4) {
          const escala = 700 / 478, imagen = hoja.toPixmap(m.Matrix.scale(escala, escala), m.ColorSpace.DeviceRGB, false);
          try { expect(Buffer.from(bytesVista)).toEqual(Buffer.from(imagen.asJPEG(85))); }
          finally { imagen.destroy(); }
        }
      } finally { texto.destroy(); hoja.destroy(); }
    }
  } finally { doc.destroy(); }
});

test('cancela desde la interfaz mientras un trabajo espera a la vista previa', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(() => {
    const enviar = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(...args) {
      if (args[0]?.slug === 'numerar-paginas/previsualizar' && !document.documentElement.dataset['vistaRetenida']) {
        document.documentElement.dataset['vistaRetenida'] = 'true';
        window.addEventListener('resolver-vista-previa', () => enviar.apply(this, args), { once: true });
        return;
      }
      enviar.apply(this, args);
    };
  });
  await page.goto('/herramientas/numerar-paginas');
  await page.locator('app-file-queue input[type=file]').setInputFiles(pdf('cancelar.pdf', 'Documento de prueba'));
  await expect(page.locator('html')).toHaveAttribute('data-vista-retenida', 'true');
  const numerar = page.getByRole('button', { name: /Numerar el PDF/ });
  await numerar.click();
  await expect(page.getByText('Esperando turno', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByText('Trabajo cancelado.', { exact: true })).toBeVisible();
  await expect(page.getByText('Tu archivo está listo', { exact: true })).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event('resolver-vista-previa')));
  await expect(page.locator('app-vista-pagina img')).toBeVisible();
  await numerar.click();
  await expect(page.getByText('Tu archivo está listo', { exact: true })).toBeVisible();
});

test('la lista de Organizar no se mueve mientras llegan las miniaturas', async ({ page }) => {
  await page.goto('/herramientas/organizar-pdf');
  await page.evaluate(() => {
    const medidas = new Set<string>();
    Object.assign(window, { medidas });
    const medir = () => {
      const filas = [...document.querySelectorAll('.pagina-fila')];
      if (filas.length) medidas.add(filas.map(f => Math.round(f.getBoundingClientRect().top + scrollY)).join());
      requestAnimationFrame(medir);
    };
    medir();
  });
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])')
    .setInputFiles(fileURLToPath(new URL('../../../docs/paridad/organizar-referencia.pdf', import.meta.url)));
  await expect(page.locator('.pagina-fila img')).toHaveCount(5);
  await expect(page.locator('.hueco-miniatura.pendiente')).toHaveCount(0);
  await expect(page.getByText('Pintando las miniaturas…')).toHaveCount(0);
  expect(await page.evaluate(() => [...(window as unknown as { medidas: Set<string> }).medidas])).toHaveLength(1);
});

test('organiza un PDF sin red y conserva el índice al quitar la página del marcador padre', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.addInitScript(() => {
    // WebView 133 no trae estas extensiones que usa PDF.js en su build moderno.
    Reflect.deleteProperty(Map.prototype, 'getOrInsertComputed');
    Reflect.deleteProperty(Uint8Array.prototype, 'toBase64');
  });
  await page.goto('/herramientas/organizar-pdf');
  const muestra = fileURLToPath(new URL('../../../docs/paridad/organizar-referencia.pdf', import.meta.url));
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles(muestra);
  const filas = page.locator('.pagina-fila');
  await expect(filas).toHaveCount(5);
  for (let n = 1; n <= 5; n++) await page.getByRole('button', { name: `Quitar la página ${n}` }).click();
  await expect(filas).toHaveCount(0);
  await page.getByRole('button', { name: 'Deshacer los cambios' }).click();
  await expect(filas).toHaveCount(5);

  for (const n of [2, 4]) await page.getByRole('button', { name: `Quitar la página ${n}` }).click();
  const asa = filas.nth(1).locator('.asa');
  await asa.scrollIntoViewIfNeeded();
  // Quitar una página lleva el foco al botón siguiente con desplazamiento suave:
  // medir a mitad de la animación pulsaría fuera del asa.
  await page.evaluate(() => new Promise<void>(listo => {
    let anterior = -1, quietos = 0;
    const mirar = () => {
      quietos = scrollY === anterior ? quietos + 1 : 0;
      anterior = scrollY;
      if (quietos >= 10) listo(); else requestAnimationFrame(mirar);
    };
    mirar();
  }));
  const origen = (await asa.boundingBox())!, destino = (await filas.first().boundingBox())!;
  const x = origen.x + origen.width / 2;
  await page.mouse.move(x, origen.y + origen.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, destino.y + destino.height / 4, { steps: 12 });
  await page.mouse.up();
  await expect(filas.first().getByText('Página 3', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Girar la página 3' }).click();
  await page.getByRole('button', { name: 'Guardar el documento', exact: true }).click();

  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar organizar-referencia-organizado.pdf', exact: true }).click()]);
  const buffer = await readFile((await descarga.path())!);
  const doc = new m.PDFDocument(new Uint8Array(buffer));
  try {
    expect(doc.countPages()).toBe(3);
    expect(doc.findPage(0).get('Rotate').asNumber()).toBe(180);
    const marcador = doc.loadOutline()?.[0];
    expect(marcador?.title).toBe('Grupo plegado');
    expect(marcador?.down?.[0]).toMatchObject({ title: 'Sección retenida', page: 0 });
    expect(doc.findPage(1).get('Annots').length).toBe(6);
  } finally { doc.destroy(); }

  await page.goto('/visor');
  await page.locator('input[type=file]').setInputFiles({ name: descarga.suggestedFilename(), mimeType: 'application/pdf', buffer });
  const actual = page.getByRole('spinbutton', { name: 'Página actual' });
  await expect(actual).toHaveValue('1');
  const indice = page.getByTitle('Índice del documento', { exact: true });
  if (!(await indice.isVisible())) await page.getByTitle('Panel lateral', { exact: true }).click();
  await indice.click();
  const panel = page.getByRole('complementary', { name: 'Panel lateral' });
  const grupo = panel.locator('.lista-indice > li').filter({ has: page.getByText('Grupo plegado', { exact: true }) });
  await expect(grupo.getByText('Grupo plegado', { exact: true })).toBeVisible();
  await expect(grupo.getByRole('button', { name: /Grupo plegado/ })).toHaveCount(0);
  await expect(grupo.getByRole('list').getByRole('button', { name: 'Sección retenida 1' })).toBeVisible();
  await expect(panel.getByText('Sólo eliminado', { exact: true })).toHaveCount(0);
  const externo = panel.getByRole('link', { name: 'Web de referencia' });
  await expect(externo).toHaveAttribute('href', 'https://example.org/indice');
  await expect(externo).toHaveAttribute('target', '_blank');
  await panel.getByRole('button', { name: 'Ir a portada 2' }).click();
  await expect(actual).toHaveValue('2');
  if (!(await indice.isVisible())) await page.getByTitle('Panel lateral', { exact: true }).click();
  await panel.getByRole('button', { name: 'Sección retenida 1' }).click();
  await expect(actual).toHaveValue('1');
});

test('divide por rango y miniaturas, y exporta el orden escrito sin API', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/herramientas/dividir-pdf');
  const muestra = fileURLToPath(new URL('../../../docs/paridad/organizar-referencia.pdf', import.meta.url));
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles(muestra);
  const rangos = page.getByLabel('Páginas', { exact: true });
  await expect(rangos).toHaveValue('1-5');
  await page.getByRole('button', { name: 'Ninguna', exact: true }).click();
  const paginaTres = page.getByRole('button', { name: 'Página 3', exact: true });
  await paginaTres.click();
  await expect(rangos).toHaveValue('3');
  const extraer = page.getByRole('button', { name: 'Extraer las páginas', exact: true });

  await rangos.fill('3,²');
  await extraer.click();
  await expect(page.getByText('No entiendo "²".', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: /Descargar organizar-referencia/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Entendido', exact: true }).click();

  await rangos.fill('٣\u00a0١');
  await expect(paginaTres).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Página 2', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await extraer.click();
  const descargar = async (nombre: string) => {
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}`, exact: true }).click()]);
    return new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  };
  const documento = await descargar('organizar-referencia-paginas.pdf');
  try {
    expect(documento.countPages()).toBe(2);
    expect(documento.loadPage(0).toStructuredText().asText()).toContain('Hoja 3');
    expect(documento.loadPage(1).toStructuredText().asText()).toContain('Hoja 1');
    expect(documento.loadOutline()?.[0].down?.[0]).toMatchObject({ title: 'Sección retenida', page: 0 });
    expect(documento.loadPage(0).getWidgets().map(campo => campo.getValue())).toContain('Valor retenido');
    expect(documento.loadPage(1).getLinks()).toHaveLength(4);
  } finally { documento.destroy(); }

  await page.getByLabel('Resultado', { exact: true }).selectOption('por-pagina');
  await extraer.click();
  for (const n of [3, 1]) {
    const pagina = await descargar(`organizar-referencia-pagina-${n}.pdf`);
    try {
      expect(pagina.countPages()).toBe(1);
      expect(pagina.loadPage(0).toStructuredText().asText()).toContain(`Hoja ${n}`);
    } finally { pagina.destroy(); }
  }
});

test('cambia y quita las contraseñas de un PDF con permisos cifrados sin API', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  const buffer = await readFile(new URL('../../../docs/paridad/proteger-permisos-referencia.pdf', import.meta.url));
  const original = { name: 'permisos.pdf', mimeType: 'application/pdf', buffer };
  const subida = page.locator('app-file-queue input[type=file]:not([webkitdirectory])');
  const nueva = '🙂'.repeat(31) + 'abc';
  await page.goto('/herramientas/proteger-pdf');
  await subida.setInputFiles(original);
  await page.getByLabel('Contraseña nueva', { exact: true }).fill(nueva);
  await page.getByLabel('Repítela', { exact: true }).fill(nueva);
  await page.getByRole('button', { name: 'Proteger el PDF', exact: true }).click();
  await expect(page.getByText('Escribe la contraseña de propietario del PDF.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Entendido', exact: true }).click();

  await page.locator('#actual').fill('permiso-de-prueba');
  await page.getByRole('button', { name: 'Proteger el PDF', exact: true }).click();
  const [protegido] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar permisos-protegido.pdf', exact: true }).click()]);
  const cifrado = await readFile((await protegido.path())!);

  await page.goto('/herramientas/proteger-pdf');
  await subida.setInputFiles({ ...original, name: protegido.suggestedFilename(), buffer: cifrado });
  await page.getByRole('button', { name: 'Quitarla', exact: true }).click();
  const clave = page.getByLabel('Contraseña actual', { exact: true });
  const quitar = page.getByRole('button', { name: 'Quitar la contraseña', exact: true });
  await clave.fill('permiso-de-prueba');
  await quitar.click();
  await expect(page.getByText('La contraseña no es correcta.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Entendido', exact: true }).click();
  await clave.fill(nueva);
  await quitar.click();
  const [claro] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar permisos-protegido-sin-contrasena.pdf', exact: true }).click()]);
  const pdfClaro = new m.PDFDocument(new Uint8Array(await readFile((await claro.path())!)));
  try {
    expect(pdfClaro.getTrailer().get('Encrypt').isNull()).toBe(true);
    expect(pdfClaro.countPages()).toBe(4);
    expect(pdfClaro.loadOutline()?.map(marcador => marcador.title)).toEqual(['Primera', 'Tercera']);
    expect(pdfClaro.loadPage(2).getWidgets().map(campo => campo.getValue())).toContain('Valor de prueba');
  } finally { pdfClaro.destroy(); }
});

test('efecto escáner previsualiza y exporta PNG sin API', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/herramientas/efecto-escaner');
  const bytes=await page.evaluate(async()=>{
    const canvas=new OffscreenCanvas(350,1050),ctx=canvas.getContext('2d')!;
    ctx.fillStyle='#141414';ctx.fillRect(25,50,296,21);
    return Array.from(new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer()));
  });
  await page.locator('app-file-queue input[type=file]').setInputFiles({name:'papel.png',mimeType:'image/png',buffer:Buffer.from(bytes)});
  const previa = page.locator('app-vista-pagina img');
  await expect(previa).toBeVisible();
  const pixeles = await previa.evaluate(async (imagen: HTMLImageElement) => {
    await imagen.decode();
    const { naturalWidth: ancho, naturalHeight: alto } = imagen;
    const canvas = new OffscreenCanvas(ancho, alto), contexto = canvas.getContext('2d')!;
    contexto.drawImage(imagen, 0, 0);
    return { ancho, alto, fondo: contexto.getImageData(20, 900, 1, 1).data[0], tinta: contexto.getImageData(150, 60, 1, 1).data[0] };
  });
  expect([pixeles.ancho, pixeles.alto]).toEqual([350, 1050]);
  expect(pixeles.fondo).toBeGreaterThanOrEqual(250);
  expect(pixeles.tinta).toBeLessThanOrEqual(10);
  await page.getByRole('button',{name:/Limpiar las fotos/}).click();
  await expect(page.getByText('Tu archivo está listo',{exact:true})).toBeVisible();
  const descarga=page.waitForEvent('download');
  await page.getByRole('button',{name:/Descargar papel-escaneado.png/}).click();
  const d=await descarga;
  const png = await readFile((await d.path())!);
  expect(png.subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));
  expect([...png.subarray(24, 26)]).toEqual([8, 0]);
});

test('coloca una firma TIFF con el recorte vigente y guarda el fondo transparente', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/firmar');
  const selectores = page.locator('app-file-queue input[type=file]');
  const cargar = async (n: number, muestra: string, name: string) => {
    const url = new URL(`../../../docs/paridad/${muestra}`, import.meta.url);
    await selectores.nth(n).setInputFiles({ name, mimeType: 'application/octet-stream', buffer: await readFile(url) });
  };
  await cargar(0, 'firma-fondo-referencia.tiff', 'fondo.TIF');
  await cargar(1, 'firma-trazo-referencia.tiff', 'trazo.tiff');
  const fondo = page.getByRole('img', { name: 'Página del documento', exact: true });
  const estampa = page.getByRole('img', { name: 'Firma', exact: true });
  const firmar = page.getByRole('button', { name: 'Firmar el documento', exact: true });
  await expect(fondo).toHaveJSProperty('naturalWidth', 160);
  await expect(fondo).toHaveJSProperty('naturalHeight', 100);
  await expect(estampa).toHaveJSProperty('naturalWidth', 60);
  const alfas = await estampa.evaluate((img: HTMLImageElement) => {
    const contexto = new OffscreenCanvas(img.naturalWidth, img.naturalHeight).getContext('2d')!;
    contexto.drawImage(img, 0, 0);
    return [10, 30, 50].map(x => contexto.getImageData(x, 10, 1, 1).data[3]);
  });
  expect(alfas).toEqual([255, 255, 212]);
  await expect(firmar).toBeEnabled();
  await page.locator('#umbral').fill('210');
  await expect(firmar).toBeDisabled();
  await expect(estampa).toHaveCount(0);
  await expect(estampa).toHaveJSProperty('naturalWidth', 40);
  await expect(firmar).toBeEnabled();
  await firmar.click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar fondo-firmado.tif', exact: true }).click()]);
  expect(descarga.suggestedFilename()).toBe('fondo-firmado.tif');
  const imagen = new m.Image(Uint8Array.from(await readFile((await descarga.path())!)));
  const pix = imagen.toPixmap();
  try {
    expect([pix.getWidth(), pix.getHeight(), pix.getNumberOfComponents()]).toEqual([160, 100, 4]);
    const pixel = (x: number, y: number) => {
      const inicio = pix.getStride() * y + x * 4;
      return [...pix.getPixels().subarray(inicio, inicio + 4)];
    };
    expect(pixel(65, 80)).toEqual([0, 0, 0, 255]);
    expect(pixel(95, 80)).toEqual([0, 0, 255, 255]);
    expect(pixel(150, 90)).toEqual([0, 64, 127, 128]);
  } finally { pix.destroy(); imagen.destroy(); }
  expect(peticiones).toEqual([]);
});

test('pone dos firmas, cada una en su página', async ({ page }) => {
  await page.goto('/herramientas/firmar');
  const doc = new m.PDFDocument();
  for (let n = 0; n < 2; n++) doc.insertPage(-1, doc.addPage([0, 0, 300, 200], n * 90, doc.addObject({}), ''));
  const selectores = page.locator('app-file-queue input[type=file]');
  await selectores.nth(0).setInputFiles({ name: 'contrato.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from(doc.saveToBuffer().asUint8Array()) });
  doc.destroy();
  const color = async (nombre: string, rgb: [number, number, number]) => {
    const pix = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, 40, 20], false);
    const datos = pix.getPixels();
    for (let i = 0; i < datos.length; i++) datos[i] = rgb[i % 3];
    const buffer = Buffer.from(pix.asPNG());
    pix.destroy();
    await selectores.nth(1).setInputFiles({ name: nombre, mimeType: 'image/png', buffer });
  };
  const boton = (name: string) => page.getByRole('button', { name, exact: true });
  await color('ana.png', [255, 0, 0]);
  await expect(page.getByRole('img', { name: 'Firma', exact: true })).toBeVisible();
  await page.locator('#pagina').selectOption({ index: 0 });
  await boton('Añadir otra firma').click();
  await expect(boton('Firmar el documento')).toBeDisabled();
  await color('luis.png', [0, 0, 255]);
  await expect(page.getByRole('img', { name: 'Firma 2', exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Firma 1', exact: true })).toBeVisible();
  await expect(boton('Añadir otra firma')).toHaveCount(0);
  await page.locator('#pagina').selectOption({ index: 1 });
  await expect(page.getByRole('img', { name: 'Firma 1', exact: true })).toHaveCount(0);
  await boton('Firmar el documento').click();
  const [descarga] = await Promise.all([page.waitForEvent('download'), boton('Descargar contrato-firmado.pdf').click()]);
  const firmado = m.PDFDocument.openDocument(await readFile((await descarga.path())!), 'application/pdf');
  try {
    const vistos = [0, 1].map(n => {
      const hoja = firmado.loadPage(n);
      const pix = hoja.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
      const punto = (x: number, y: number) => {
        const inicio = pix.getStride() * Math.floor(pix.getHeight() * y) + Math.floor(pix.getWidth() * x) * 3;
        return [...pix.getPixels().subarray(inicio, inicio + 3)];
      };
      const colores = [punto(.5, .8), punto(.8, .8)];
      pix.destroy(); hoja.destroy();
      return colores;
    });
    const blanco = [255, 255, 255];
    expect(vistos).toEqual([[[255, 0, 0], blanco], [blanco, [0, 0, 255]]]);
  } finally { firmado.destroy(); }
});

test('firma un HEIC de 27 MP con el tamaño original y una vista previa orientada sin API', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/firmar');
  const selectores = page.locator('app-file-queue input[type=file]:not([webkitdirectory])');
  const [motor] = await Promise.all([
    page.waitForResponse('**/assets/heif/libheif-bundle.mjs'),
    selectores.nth(0).setInputFiles({
      name: 'fondo.heic', mimeType: 'image/heic',
      buffer: await readFile(new URL('../../../docs/paridad/heic-elemento-unico-27mp.heic', import.meta.url)),
    }),
  ]);
  expect(motor.ok()).toBe(true);
  const fondo = page.getByRole('img', { name: 'Página del documento', exact: true });
  await expect(fondo).toHaveJSProperty('naturalWidth', 700);
  await expect(fondo).toHaveJSProperty('naturalHeight', 493);
  const tinta = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(160, 80), ctx = canvas.getContext('2d')!;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return Array.from(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
  });
  await selectores.nth(1).setInputFiles({ name: 'trazo.png', mimeType: 'image/png', buffer: Buffer.from(tinta) });
  await page.getByRole('button', { name: 'Firmar el documento', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar fondo-firmado.png', exact: true }).click()]);
  const imagen = new m.Image(new Uint8Array(await readFile((await descarga.path())!)));
  const pix = imagen.toPixmap();
  try {
    expect([pix.getWidth(), pix.getHeight()]).toEqual([6250, 4400]);
    const centro = 3520 * pix.getStride() + 3125 * pix.getNumberOfComponents();
    expect([...pix.getPixels().subarray(centro, centro + 3)]).toEqual([0, 0, 0]);
    expect([...pix.getPixels().subarray(0, 3)]).toEqual([236, 28, 16]);
  } finally { pix.destroy(); imagen.destroy(); }
  await page.goto('/herramientas/firmar');
  const vertical = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(500, 800);
    const ctx = canvas.getContext('2d')!;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await selectores.nth(0).setInputFiles({ name: 'vertical.png', mimeType: 'image/png', buffer: Buffer.from(vertical) });
  await expect(fondo).toHaveJSProperty('naturalWidth', 437);
  await expect(fondo).toHaveJSProperty('naturalHeight', 700);
  expect(peticiones).toEqual([]);
});

test('firma manuscrita y lectura QR usan recursos locales', async ({ page }) => {
  const externas:string[]=[];
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.hostname!=='127.0.0.1'||u.pathname.startsWith('/api/')){externas.push(u.href);return route.abort();}
    return route.continue();
  });
  await page.goto('/');
  const worker=(await readdir('dist/android/browser')).find(n=>n.startsWith('worker-')&&n.endsWith('.js'))!;
  const entrada=pdf('original.pdf','Texto que permanece');
  const girado = new m.PDFDocument(Uint8Array.from(entrada.buffer));
  const original = girado.findPage(0);
  original.put('Rotate', 90);
  original.destroy();
  const bytesGirados = girado.saveToBuffer();
  const originalGirado = Array.from(bytesGirados.asUint8Array());
  bytesGirados.destroy();
  girado.destroy();
  const result=await page.evaluate(async ({worker,bytes})=>{
    const ejecutar=(p:any)=>new Promise<any>((resolve,reject)=>{
      const w=new Worker('/'+worker,{type:'module'});
      w.onerror=()=>{w.terminate();reject(new Error('Worker fallido'));};
      w.onmessage=({data})=>{if(data.tipo==='progreso')return;w.terminate();if(data.tipo==='error')reject(new Error(data.mensaje));else resolve(data.resultado);};
      w.postMessage(p);
    });
    const canvas=new OffscreenCanvas(120,60),ctx=canvas.getContext('2d')!;
    ctx.fillStyle='#fff';ctx.fillRect(0,0,120,60);ctx.fillStyle='blue';ctx.fillRect(20,20,80,5);
    const blob=await canvas.convertToBlob({type:'image/png'});
    const recursos={firma_id:{name:'firma.png',blob}},opciones={quitar_fondo:true,umbral:240};
    const preparado=await ejecutar({slug:'firmar/preparar',archivos:[],recursos,opciones});
    const bitmap=await createImageBitmap(preparado.archivos[0].blob);
    const medidas=[bitmap.width,bitmap.height];bitmap.close();
    const firmado=await ejecutar({slug:'firmar',archivos:[{name:'original.pdf',blob:new Blob([new Uint8Array(bytes)],{type:'application/pdf'})}],recursos,opciones:{...opciones,rotacion:90}});
    const qr=await ejecutar({slug:'generar-qr',archivos:[],opciones:{tipo:'texto',texto:'https://example.com/local',formato:'png'}});
    const leido=await ejecutar({slug:'leer-codigo/inspeccionar',archivos:qr.archivos,opciones:{file_ids:['qr']}});
    const marca=await ejecutar({slug:'marca-de-agua',archivos:[{name:'original.pdf',blob:new Blob([new Uint8Array(bytes)],{type:'application/pdf'})}],recursos:{imagen_id:{name:'logo.png',blob}},opciones:{modo:'imagen',opacidad:50,giro:30,mosaico:true}});
    return {medidas,firmado:Array.from(new Uint8Array(await firmado.archivos[0].blob.arrayBuffer())),informe:leido.datos,marca:Array.from(new Uint8Array(await marca.archivos[0].blob.arrayBuffer()))};
  },{worker,bytes:originalGirado});
  expect(result.medidas).toEqual([80,5]);
  for(const bytes of [result.firmado,result.marca]) {
    const doc=new m.PDFDocument(new Uint8Array(bytes)),p=doc.loadPage(0),text=p.toStructuredText();
    expect(text.asText()).toContain('Texto que permanece');
    text.destroy();p.destroy();doc.destroy();
  }
  const firmado = new m.PDFDocument(new Uint8Array(result.firmado));
  const pagina = firmado.loadPage(0);
  const imagen = firmado.findPage(0).getInheritable('Resources').get('XObject', 'CajaEstampa', 'Resources', 'XObject', 'Im');
  try {
    expect(imagen.get('Width').asNumber()).toBe(26);
    expect(imagen.get('Height').asNumber()).toBe(417);
    const pixmap = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false, false);
    try {
      expect([pixmap.getWidth(), pixmap.getHeight()]).toEqual([400, 300]);
      const pixels = pixmap.getPixels();
      const tinta = (x: number, y: number) => {
        const i = y * pixmap.getStride() + 3 * x;
        return pixels[i] < 100 && pixels[i + 1] < 100 && pixels[i + 2] > 170;
      };
      expect(tinta(200, 200)).toBe(true);
      expect(tinta(200, 280)).toBe(true);
      expect(tinta(180, 240)).toBe(false);
    } finally { pixmap.destroy(); }
  } finally { imagen.destroy(); pagina.destroy(); firmado.destroy(); }
  expect(result.informe.informes[0].codigos[0].contenido).toBe('https://example.com/local');
  expect(externas).toEqual([]);
});

test('firma un PDF con giro oblicuo y reutiliza la estampa de hasta 40 MP', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  const original = new m.PDFDocument();
  for (const [ancho, alto, giro] of [[2500, 2000, 0], [600, 350, 90]]) {
    const pagina = original.addPage([0, 0, ancho, alto], giro, {}, '');
    try { original.insertPage(-1, pagina); } finally { pagina.destroy(); }
  }
  const bytes = original.saveToBuffer('compress');
  const entrada = Array.from(bytes.asUint8Array());
  bytes.destroy();
  original.destroy();
  await page.goto('/');
  const worker = (await readdir('dist/android/browser')).find(n => n.startsWith('worker-') && n.endsWith('.js'))!;
  const salida = await page.evaluate(async ({ worker, entrada }) => {
    const firma = new OffscreenCanvas(48, 48);
    const ctx = firma.getContext('2d')!;
    ctx.fillStyle = '#0080ff'; ctx.fillRect(0, 0, 48, 48);
    ctx.fillStyle = '#ff3000'; ctx.fillRect(0, 0, 24, 24);
    const blob = await firma.convertToBlob({ type: 'image/png' });
    const pdf = new Blob([new Uint8Array(entrada)], { type: 'application/pdf' });
    const motor = new Worker('/' + worker, { type: 'module' });
    try {
      return await new Promise<number[]>((resolve, reject) => {
        motor.onerror = () => reject(new Error('Falló el worker de firma'));
        motor.onmessage = async ({ data }) => {
          if (data.tipo === 'progreso') return;
          if (data.tipo === 'error') { reject(new Error(data.mensaje)); return; }
          resolve(Array.from(new Uint8Array(await data.resultado.archivos[0].blob.arrayBuffer())));
        };
        motor.postMessage({ slug: 'firmar', archivos: [{ name: 'entrada.pdf', blob: pdf }],
          opciones: { x: .5, y: .5, ancho: .8, rotacion: 37, todas: true, quitar_fondo: false },
          recursos: { firma_id: { name: 'firma.png', blob } } });
      });
    } finally { motor.terminate(); }
  }, { worker, entrada });
  const firmado = new m.PDFDocument(new Uint8Array(salida));
  const recursos = [0, 1].map(n => firmado.findPage(n).getInheritable('Resources')
    .get('XObject', 'CajaEstampa', 'Resources', 'XObject', 'Im'));
  try {
    expect(recursos[0].asIndirect()).toBe(recursos[1].asIndirect());
    expect([recursos[0].get('Width').asNumber(), recursos[0].get('Height').asNumber()]).toEqual([6322, 6322]);
    for (const n of [0, 1]) {
      const pagina = firmado.loadPage(n);
      const raster = pagina.toPixmap(m.Matrix.scale(.2, .2), m.ColorSpace.DeviceRGB, false, false);
      try {
        const x = Math.floor(raster.getWidth() * .5), y = Math.floor(raster.getHeight() * .37);
        const inicio = y * raster.getStride() + 3 * x;
        const [rojo, verde, azul] = raster.getPixels().subarray(inicio, inicio + 3);
        expect(rojo).toBeGreaterThan(240);
        expect(verde).toBeLessThan(80);
        expect(azul).toBeLessThan(20);
      } finally { raster.destroy(); pagina.destroy(); }
    }
  } finally { recursos.forEach(obj => obj.destroy()); firmado.destroy(); }
});

test('limpia a fondo un PDF desde la interfaz y conserva su enlace y formulario', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/limpiar-metadatos');
  const buffer = await readFile(new URL('../../../docs/paridad/metadatos-referencia.pdf', import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'referencia.pdf', mimeType: 'application/pdf', buffer,
  });
  await page.getByRole('checkbox', { name: /Limpieza a fondo de los PDF/ }).check();
  await page.getByRole('button', { name: 'Aplicar los cambios', exact: true }).click();
  const boton = page.getByRole('button', { name: /Descargar referencia-sin-metadatos.pdf/ });
  const [descarga] = await Promise.all([page.waitForEvent('download'), boton.click()]);
  const doc = new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  const resultado = doc.loadPage(0);
  const raiz = doc.getTrailer().get('Root');
  const texto = resultado.toStructuredText();
  try {
    expect(texto.asText().trim()).toBe('Contenido visible');
    expect(doc.resolveLink(resultado.getLinks()[0])).toBe(1);
    expect(raiz.get('AF').isNull()).toBe(true);
    expect(raiz.get('AA', 'WC', 'JS').isNull()).toBe(true);
    expect(raiz.get('AcroForm', 'Fields', 0, 'V').asString()).toBe('Valor privado del formulario');
  } finally { texto.destroy(); raiz.destroy(); resultado.destroy(); doc.destroy(); }
  expect(peticiones).toEqual([]);
});

test('visor Markdown local muestra tablas y descarga el PDF del texto pegado',async({page})=>{
  const externas:string[]=[];
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.hostname!=='127.0.0.1'||u.pathname.startsWith('/api/')){externas.push(u.href);return route.abort();}
    return route.continue();
  });
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill('# Informe local\n\n| Producto | Precio |\n|---|---|\n| Pan | 2 € |\n\n- [x] Hecho');
  const frame=page.frameLocator('iframe');
  await expect(frame.getByRole('heading',{name:'Informe local'})).toBeVisible();
  await expect(frame.getByRole('cell',{name:'Pan',exact:true})).toBeVisible();
  const descarga=page.waitForEvent('download');
  await page.getByRole('button',{name:'Descargar como PDF',exact:true}).click();
  const archivo=await descarga;
  const doc=new m.PDFDocument(new Uint8Array(await readFile((await archivo.path())!))),p=doc.loadPage(0),texto=p.toStructuredText();
  expect(texto.asText()).toContain('Informe local');expect(texto.asText()).toContain('Pan');
  texto.destroy();p.destroy();doc.destroy();
  expect(externas).toEqual([]);
});

test('el visor Markdown conserva el resaltado en pantalla y en el PDF sin conexión', async ({ page, baseURL }) => {
  const externas: string[] = [];
  let cargasDePygments = 0;
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', ruta => {
    const url = new URL(ruta.request().url());
    if (url.pathname === '/assets/pyodide/resaltado-markdown.zip') cargasDePygments++;
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return ruta.continue();
    externas.push(url.href);
    return ruta.abort();
  });
  const muestra = await readFile(new URL('../../../docs/paridad/resaltado-referencia.md', import.meta.url), 'utf8');
  await page.goto('/herramientas/visor-markdown');
  await page.evaluate(() => { document.documentElement.dataset['bsTheme'] = 'light'; });
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(muestra);

  const visor = page.frameLocator('iframe');
  const python = visor.locator('code.language-python');
  const palabra = python.locator('.k').first();
  await expect(palabra).toHaveText('def');
  await expect(palabra).toHaveCSS('color', 'rgb(0, 112, 32)');
  expect(await python.textContent()).toBe('\ndef preparar():\n    return "á"\n\n');
  await expect(visor.locator('code.language-console .gp')).toHaveText('$');
  await expect(visor.locator('code.language-sin-lexico')).toHaveText('<span>tal & cual</span>');
  await page.evaluate(() => { document.documentElement.dataset['bsTheme'] = 'dark'; });
  await expect(palabra).toHaveCSS('color', 'rgb(102, 217, 239)');

  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  try {
    const caracteres: { texto: string; color: string }[] = [];
    texto.walk({
      onChar: (caracter, _punto, fuente, _tamano, _caja, color) => {
        fuente.destroy();
        caracteres.push({ texto: caracter, color: color.map(c => Math.round(c * 255)).join(',') });
      },
    });
    const palabrasConColor = (color: string) => caracteres
      .map(c => c.color === color ? c.texto : ' ').join('');
    expect(palabrasConColor('0,112,32')).toContain('def');
    expect(palabrasConColor('64,112,160')).toContain('"á"');
    expect(texto.asText()).toContain('<span>tal & cual</span>');
  } finally { texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(cargasDePygments).toBe(1);
  expect(externas).toEqual([]);
});

test('compara dos PDF sin conexión y descarga el informe con los cambios',async({page})=>{
  const externas:string[]=[];
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.hostname!=='127.0.0.1'||u.pathname.startsWith('/api/')){externas.push(u.href);return route.abort();}
    return route.continue();
  });
  await page.goto('/herramientas/comparar-pdf');
  await page.locator('app-file-queue input[type=file][multiple]').setInputFiles([pdf('antes.pdf','Precio 100'),pdf('despues.pdf','Precio 200')]);
  await page.getByRole('button',{name:'Comparar',exact:true}).click();
  await expect(page.getByText(/1 páginas cambiadas/)).toBeVisible();
  const descarga=page.waitForEvent('download');
  await page.getByRole('button',{name:'Descargar antes-vs-despues.pdf',exact:true}).click();
  const archivo=await descarga,doc=new m.PDFDocument(new Uint8Array(await readFile((await archivo.path())!)));
  try {
    expect(doc.countPages()).toBeGreaterThan(1);
    const p=doc.loadPage(0),t=p.toStructuredText();
    expect(t.asText()).toContain('Precio 100');expect(t.asText()).toContain('Precio 200');
    t.destroy();p.destroy();
  }finally{doc.destroy();}
  expect(externas).toEqual([]);
});

test('compara cambios visuales, una página añadida y su edición contigua sin confundir el salto de línea', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/api/**', route => { externas.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/comparar-pdf');
  const archivos = await Promise.all(['comparar-antes.pdf', 'comparar-despues.pdf'].map(async name => ({
    name, mimeType: 'application/pdf', buffer: await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url)),
  })));
  await page.locator('app-file-queue input[type=file][multiple]').setInputFiles(archivos);
  await page.getByRole('button', { name: 'Comparar', exact: true }).click();
  const recuento = page.getByText('4 páginas cambiadas, 1 añadidas y 0 quitadas; 2 cambios en el texto.');
  await expect(recuento).toBeVisible();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar comparar-antes-vs-comparar-despues.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(6);
    const resumen = documento.loadPage(0), texto = resumen.toStructuredText();
    try {
      expect(texto.asText()).toContain('Apéndice añadido al informe.');
      expect(texto.asText()).toContain('Se aprueba el borrador final.');
      expect(texto.asText()).not.toContain('El plazo de entrega');
    } finally { texto.destroy(); resumen.destroy(); }
    const pagina = documento.loadPage(2), captura = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
    const nota = pagina.toStructuredText();
    try {
      expect(nota.asText()).toContain('Página 2 · cambiada');
      const datos = captura.getPixels();
      let bordeRojo = 0;
      for (let i = 0; i < datos.length; i += 3) if (datos[i] > 170 && datos[i + 1] < 95 && datos[i + 2] < 95) bordeRojo++;
      expect(bordeRojo).toBeGreaterThan(50);
    } finally { captura.destroy(); nota.destroy(); pagina.destroy(); }
  } finally { documento.destroy(); }
  await page.getByLabel('Incluir las páginas con lo cambiado recuadrado').uncheck();
  await expect(recuento).toHaveCount(0);
  expect(externas).toEqual([]);
});

test('compara páginas de 40 MP sin conexión y conserva el recuadro de un cambio fino', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const puntos = 72 / 110;
  const archivos = ['antes', 'despues'].map((nombre, indice) => {
    const doc = new m.PDFDocument();
    const flujo = indice ? `0 g ${1000 * puntos} ${(5000 - 127) * puntos} ${50 * puntos} ${3 * puntos} re f` : '';
    const pagina = doc.addPage([0, 0, 8000 * puntos, 5000 * puntos], 0, {}, flujo);
    try { doc.insertPage(-1, pagina); }
    finally { pagina.destroy(); }
    const bytes = doc.saveToBuffer('compress');
    try { return { name: `${nombre}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(bytes.asUint8Array()) }; }
    finally { bytes.destroy(); doc.destroy(); }
  });

  await page.goto('/herramientas/comparar-pdf');
  await page.locator('app-file-queue input[type=file][multiple]').setInputFiles(archivos);
  await page.getByRole('button', { name: 'Comparar', exact: true }).click();
  await expect(page.getByText('1 páginas cambiadas, 0 añadidas y 0 quitadas; 0 cambios en el texto.')).toBeVisible({ timeout: 25_000 });
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar antes-vs-despues.pdf', exact: true }).click()]);
  const informe = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(informe.countPages()).toBe(2);
    const pagina = informe.findPage(1), objetos = pagina.get('Resources', 'XObject');
    const medidas: number[][] = [];
    objetos.forEach(objeto => {
      const ancho = objeto.get('Width'), alto = objeto.get('Height');
      if (ancho.isNumber()) medidas.push([ancho.asNumber(), alto.asNumber()]);
      alto.destroy();
      ancho.destroy();
    });
    objetos.destroy();
    pagina.destroy();
    expect(medidas).toEqual([[8000, 5000]]);
  } finally { informe.destroy(); }
  expect(peticiones).toEqual([]);
});

for (const caso of ['encuadre', 'cabecera'] as const) {
  test(`empareja escaneos y señala la página insertada en el informe sin conexión (${caso})`, async ({ page }) => {
    const peticiones: string[] = [];
    await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
    const archivos = await Promise.all(['antes', 'despues'].map(async variante => {
      const name = `comparar-${caso}-${variante}.pdf`;
      return { name, mimeType: 'application/pdf', buffer: await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url)) };
    }));
    await page.goto('/herramientas/comparar-pdf');
    await page.locator('app-file-queue input[type=file][multiple]').setInputFiles(archivos);
    await page.getByRole('button', { name: 'Comparar', exact: true }).click();
    const cambiosEnTexto = caso === 'encuadre' ? 0 : 1;
    await expect(page.getByText(`1 páginas cambiadas, 1 añadidas y 0 quitadas; ${cambiosEnTexto} cambios en el texto.`)).toBeVisible();
    const [descarga] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', {
      name: `Descargar comparar-${caso}-antes-vs-comparar-${caso}-despues.pdf`, exact: true,
    }).click()]);
    const informe = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const pagina = informe.loadPage(0), texto = pagina.toStructuredText();
      try {
        expect(texto.asText()).toContain('Página 1 · añadida');
        expect(texto.asText()).toContain('Página 2 · cambiada');
        expect(informe.countPages()).toBe(3);
      } finally { texto.destroy(); pagina.destroy(); }
    } finally { informe.destroy(); }
    expect(peticiones).toEqual([]);
  });
}

for (const caso of ['estructural', 'en-linea'] as const) {
  test(`guarda desde el visor sólo el tachado elegido de dos etiquetas iguales (${caso})`, async ({ page }) => {
    const peticiones: string[] = [];
    await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
    let arranqueDemorado = false;
    if (caso === 'estructural') {
      await page.route('**/assets/pyodide/patrones.py', async route => {
        // Simula un arranque en frío que tarda más que el plazo de búsqueda.
        await new Promise(resolve => setTimeout(resolve, 11_000));
        arranqueDemorado = true;
        await route.continue();
      }, { times: 1 });
    }
    const nombre = `tachado-${caso}-referencia`;
    const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}.pdf`, import.meta.url));
    await page.goto('/visor');
    await page.locator('input[type=file]').setInputFiles({ name: `${nombre}.pdf`, mimeType: 'application/pdf', buffer });
    await page.getByTitle('Buscar DNI, teléfonos, correos y cuentas, y marcarlos para revisarlos').click();
    await page.getByRole('button', { name: 'Marcarlos', exact: true }).click({ timeout: 25_000 });
    if (caso === 'estructural') expect(arranqueDemorado).toBe(true);
    const marcas = page.locator('app-visor-pagina .marca--tachado');
    await expect(marcas).toHaveCount(2);
    await page.getByTitle('Ajustar la página entera', { exact: true }).click();
    const [a, b] = await Promise.all([marcas.nth(0).boundingBox(), marcas.nth(1).boundingBox()]);
    const inferior = marcas.nth(a!.y > b!.y ? 0 : 1);
    await inferior.scrollIntoViewIfNeeded();
    const caja = (await inferior.boundingBox())!;
    await page.mouse.click(caja.x + caja.width / 2, caja.y + caja.height / 2);
    await page.getByTitle('Quitar la marca', { exact: true }).click({ timeout: 5000 });
    await expect(marcas).toHaveCount(1);
    await page.getByRole('button', { name: 'Guardar', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar', exact: true }).click()]);
    const doc = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const pagina = doc.loadPage(0);
      const texto = pagina.toStructuredText();
      try {
        expect(texto.asText().split('12345678Z')).toHaveLength(2);
        expect(texto.asText().replace(/\s/g, '')).toContain('AntesDespués');
      } finally { texto.destroy(); pagina.destroy(); }
    } finally { doc.destroy(); }
    expect(peticiones).toEqual([]);
  });
}

test('inspecciona datos personales y descarga el PDF con el texto realmente eliminado',async({page})=>{
  const externas:string[]=[];
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.hostname!=='127.0.0.1'||u.pathname.startsWith('/api/')){externas.push(u.href);return route.abort();}
    return route.continue();
  });
  await page.goto('/herramientas/anonimizar-pdf');
  await page.locator('app-file-queue input[type=file]').setInputFiles(pdf('datos.pdf','DNI 12345678Z'));
  // La primera inspección inicializa CPython y MuPDF en el worker.
  await expect(page.getByText('Se van a tachar 1 cosa:',{exact:true})).toBeVisible({timeout:15_000});
  await page.getByRole('button',{name:'Tachar los datos',exact:true}).click();
  const boton=page.getByRole('button',{name:'Descargar datos-anonimizado.pdf',exact:true});
  await expect(boton).toBeVisible({timeout:15_000});
  const descarga=page.waitForEvent('download');await boton.click();
  const archivo=await descarga,doc=new m.PDFDocument(new Uint8Array(await readFile((await archivo.path())!)));
  try {
    const p=doc.loadPage(0),t=p.toStructuredText();
    expect(t.asText()).not.toContain('12345678');expect(t.asText()).toContain('DNI');
    expect(p.getAnnotations()).toHaveLength(0);t.destroy();p.destroy();
  }finally{doc.destroy();}
  expect(externas).toEqual([]);
});

test('el probador de expresiones funciona localmente y corta un patrón atascado sin bloquear la interfaz',async({page})=>{
  const externas:string[]=[];
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.hostname!=='127.0.0.1'||u.pathname.startsWith('/api/')){externas.push(u.href);return route.abort();}
    return route.continue();
  });
  await page.goto('/herramientas/anonimizar-pdf');
  await page.getByRole('button',{name:'No sé escribirla: ayúdame',exact:true}).click();
  await page.locator('#anon-patron').fill('^(a+)+$');
  await page.locator('app-constructor-regex textarea').fill('a'.repeat(100)+'!');
  // Esperar al arranque del worker y comprobar que la interfaz sigue atendiendo.
  await page.waitForTimeout(800);
  const blanco=page.getByRole('button',{name:'Un hueco en blanco',exact:true});await blanco.click();
  await expect(blanco).toHaveClass(/btn-primary/);
  await expect(page.locator('app-constructor-regex [role=alert]')).toContainText('diez segundos',{timeout:15_000});
  const patron = String.raw`(?P<codigo>EXP-\d{4})/(?P=codigo)`;
  await page.locator('#anon-patron').fill(patron);
  await page.locator('app-constructor-regex textarea').fill('🙂 EXP-2026/EXP-2026\nEXP-26');
  await expect(page.locator('app-constructor-regex mark')).toHaveText('EXP-2026/EXP-2026');
  await page.locator('app-file-queue input[type=file]').setInputFiles(pdf('referencia.pdf', 'Referencia EXP-2026/EXP-2026'));
  await expect(page.getByText('Se van a tachar 1 cosa:', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Tachar los datos', exact: true }).click();
  const resultado = page.getByRole('button', { name: 'Descargar referencia-anonimizado.pdf' });
  const [descarga] = await Promise.all([page.waitForEvent('download'), resultado.click()]);
  const doc = new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  const hoja = doc.loadPage(0), texto = hoja.toStructuredText();
  try {
    expect(texto.asText()).toContain('Referencia');
    expect(texto.asText()).not.toContain('EXP-2026');
  } finally { texto.destroy(); hoja.destroy(); doc.destroy(); }
  expect(externas).toEqual([]);
});

test('rehace el OCR sin red y conserva el texto visible, los enlaces y las anotaciones', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', ruta => {
    const url = new URL(ruta.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return ruta.abort();
    }
    return ruta.continue();
  });
  await page.goto('/herramientas/ocr-pdf');
  const muestra = fileURLToPath(new URL('../../../docs/paridad/ocr-referencia.pdf', import.meta.url));
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles(muestra);
  await page.getByLabel('Rehacer el reconocimiento').check();
  await page.getByRole('button', { name: 'Reconocer el texto', exact: true }).click();
  const boton = page.getByRole('button', { name: 'Descargar ocr-referencia-con-texto.pdf' });
  const [descarga] = await Promise.all([page.waitForEvent('download'), boton.click()]);
  const doc = new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  try {
    expect(doc.countPages()).toBe(3);
    const primera = doc.loadPage(0), segunda = doc.loadPage(1), tercera = doc.loadPage(2);
    const textos = [primera, segunda, tercera].map(pagina => pagina.toStructuredText());
    const enlaces = primera.getLinks(), anotaciones = primera.getAnnotations();
    try {
      expect(textos[0].asText()).toContain('ARCHIVO CENTRAL');
      expect(textos[0].asText()).toContain('Página visible · índice');
      expect(textos[0].asText()).not.toContain('CAPA DESFASADA');
      expect(textos[1].asText()).toContain('SEGUNDO REGISTRO');
      expect(textos[2].asText()).toContain('Índice y número de página');
      expect(tercera.getBounds()).toEqual([0, 0, 220, 315]);
      expect(enlaces).toHaveLength(1);
      expect(anotaciones.map(a => a.getContents())).toContain('Nota del original');
    } finally {
      [...textos, ...enlaces, ...anotaciones, primera, segunda, tercera].forEach(objeto => objeto.destroy());
    }
  } finally { doc.destroy(); }
  expect(externas).toEqual([]);
});

test('el OCR deja pasar una página en blanco y reconoce las demás', async ({ page }) => {
  const doc = new m.PDFDocument(await readFile(fileURLToPath(new URL('../../../docs/paridad/ocr-referencia.pdf', import.meta.url))));
  const enBlanco = doc.addPage([0, 0, 300, 400], 0, {}, '');
  doc.insertPage(0, enBlanco);
  enBlanco.destroy();
  const buffer = Buffer.from(doc.saveToBuffer('').asUint8Array().slice());
  doc.destroy();
  await page.goto('/herramientas/ocr-pdf');
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])')
    .setInputFiles({ name: 'con-blanco.pdf', mimeType: 'application/pdf', buffer });
  await page.getByLabel('Rehacer el reconocimiento').check();
  await page.getByRole('button', { name: 'Reconocer el texto', exact: true }).click();
  const boton = page.getByRole('button', { name: 'Descargar con-blanco-con-texto.pdf' });
  const [descarga] = await Promise.all([page.waitForEvent('download'), boton.click()]);
  const salida = new m.PDFDocument(new Uint8Array(await readFile((await descarga.path())!)));
  try {
    const textos = [0, 1, 2].map(n => {
      const pagina = salida.loadPage(n), texto = pagina.toStructuredText();
      try { return texto.asText(); } finally { texto.destroy(); pagina.destroy(); }
    });
    expect(textos[0].trim()).toBe('');
    expect(textos[1]).toContain('ARCHIVO CENTRAL');
    expect(textos[2]).toContain('SEGUNDO REGISTRO');
  } finally { salida.destroy(); }
});

test('en PDF/A-1b sólo reconvierte el archivo que recupera texto y mantiene los nombres', async ({ page }) => {
  const intacto = pdf('intacto.pdf', 'Documento de control');
  const archivoPdfa = (conTexto: boolean) => {
    const doc = conTexto ? new m.PDFDocument(intacto.buffer) : new m.PDFDocument();
    if (!conTexto) doc.insertPage(-1, doc.addPage([0, 0, 300, 400], 0, {}, ''));
    const xml = doc.addStream('<pdfaid:part>1</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>', {});
    doc.getTrailer().get('Root').put('Metadata', xml);
    const buffer = doc.saveToBuffer('compress');
    try { return Buffer.from(buffer.asUint8Array()).toString('base64'); }
    finally { buffer.destroy(); xml.destroy(); doc.destroy(); }
  };
  await page.addInitScript(salidas => {
    let identificador = 0;
    const entradas = new Map<string, string>();
    const plugins = {
      App: ['addListener', 'getLaunchUrl'], Atajos: ['fijar'], Filesystem: ['readdir'], Llegadas: ['addListener'],
      Documentos: ['inicioDeAplicacion'], Ghostscript: ['crear', 'escribir', 'pdfa', 'leer', 'liberar'],
    };
    const salida = (id: string) => salidas[Number(id) - 1] ?? entradas.get(id)!;
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: Object.entries(plugins).map(([name, metodos]) => ({
          name, methods: metodos.map(metodo => ({ name: metodo, rtype: metodo === 'addListener' ? 'callback' : 'promise' })),
        })),
        nativeCallback: () => 'suscripcion',
        nativePromise: async (plugin: string, metodo: string, opciones?: { id: string; data?: string; perfil?: string }) => {
          if (plugin === 'Filesystem') return { files: [] };
          if (plugin === 'Documentos') return { id: 'primera' };
          if (plugin !== 'Ghostscript') return;
          if (metodo === 'crear') return { id: String(++identificador) };
          const id = opciones!.id;
          if (metodo === 'escribir') entradas.set(id, opciones!.data!);
          if (metodo === 'pdfa') {
            if (opciones!.perfil !== '1b') throw new Error('Perfil distinto del solicitado');
            sessionStorage.setItem('conversiones-pdfa', id);
            return { size: atob(salida(id)).length };
          }
          if (metodo === 'leer') return { data: salida(id) };
          if (metodo === 'liberar') entradas.delete(id);
        },
      },
    });
  }, [archivoPdfa(false), archivoPdfa(true)]);
  await page.goto('/herramientas/pdf-a-pdfa');
  await page.locator('#perfil-1b').check();
  await page.locator('app-file-queue input[type=file]:not([webkitdirectory])').setInputFiles([
    pdf('transparente.pdf', 'Texto recuperado'), intacto,
  ]);
  await page.getByRole('button', { name: 'Convertir a PDF/A', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Descargar transparente-pdfa.pdf', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descargar intacto-pdfa.pdf', exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('conversiones-pdfa'))).toBe('3');
});

test('las trece herramientas portadas abren sus controles sin errores de ejecución', async ({page}) => {
  const errores:string[]=[];
  page.on('pageerror',e=>errores.push(e.message));
  for(const slug of ['comprimir-pdf','correo-a-pdf','limpiar-metadatos','extraer-tablas','pdf-a-epub','a-markdown','pdf-a-word','ocr-pdf','pdf-a-pdfa','comprobar-firmas','firmar-certificado','marca-de-tiempo','documento-a-pdf']) {
    await page.goto('/herramientas/'+slug);
    await expect(page.locator('app-tool-page')).toBeVisible();
    await expect(page.locator('app-file-queue').first()).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/herramientas/'+slug);
  }
  expect(errores).toEqual([]);
});

test('avisa de un PDF dañado al buscar tablas sin conexión', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/extraer-tablas');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'roto.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\ntruncado\n%%EOF\n'),
  });
  await expect(page.getByRole('status').filter({ hasText: 'No se ha podido abrir el PDF. Puede estar dañado.' })).toBeVisible();
  expect(peticiones).toEqual([]);
});

test('descarga un Word con una tabla sin bordes y filas tabuladas sin conexión', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../../../docs/paridad/word-tabla-sin-bordes.pdf', import.meta.url));
  await page.goto('/herramientas/pdf-a-word');
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: 'suministros.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Convertir a Word', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar suministros.docx', exact: true }).click()]);
  const archivo = unzipSync(Uint8Array.from(await readFile((await descarga.path())!)));
  const documento = strFromU8(archivo['word/document.xml']);
  expect(documento.match(/<w:tbl>/g)).toHaveLength(1);
  expect(documento.match(/<w:tab\s*\/>/g)).toHaveLength(5);
  expect(documento.match(/<w:jc w:val="right"\s*\/>/g)).toHaveLength(10);
  expect(documento).toContain('Cable de alimentación');
  expect(peticiones).toEqual([]);
});

test('descarga Markdown de PowerPoint con las notas del presentador en orden', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  const buffer = await readFile(new URL('../local/fixtures/markdown/orden.pptx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'orden.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar orden.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  const diapositivas = texto.split(/^<!-- Slide number: \d+ -->$/m).slice(1);
  expect(diapositivas).toHaveLength(3);
  expect(diapositivas[0]).toContain('### Notes:\nGuion de apertura para el equipo.\n\nRevisar el total y pasar a preguntas.');
  expect(diapositivas[1]).toContain('### Notes:\nRecordatorio de la primera diapositiva.');
  expect(diapositivas[2].trim()).toBe('# Segunda\n\nContenido Segunda');
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  await expect(visor.getByRole('heading', { name: 'Notes:', exact: true })).toHaveCount(2);
  await expect(visor.getByText('Revisar el total y pasar a preguntas.', { exact: true })).toBeVisible();
  expect(peticiones).toEqual([]);
});

test('descarga Markdown de PowerPoint con ilustraciones y las imprime sin conexión', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const buffer = await readFile(new URL('../../../docs/paridad/powerpoint-ilustraciones-referencia.pptx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'ilustrado.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar ilustrado.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  expect(texto.match(/\]: data:image\//g)).toHaveLength(3);
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  const plano = visor.getByRole('img', { name: 'Plano [azul] & entrada', exact: true });
  await expect(plano).toHaveJSProperty('naturalWidth', 16);
  await expect(visor.getByRole('img', { name: 'Plano repetido en un grupo', exact: true }))
    .toHaveAttribute('src', (await plano.getAttribute('src'))!);
  const foto = visor.getByRole('link', { name: 'Fotografía enlazada', exact: true });
  await expect(foto).toHaveAttribute('href', 'https://example.com/estudio%28a%29?dato=A%20B&seccion=1');
  await expect(foto.getByRole('img')).toHaveJSProperty('naturalWidth', 24);
  await expect(visor.getByRole('img', { name: 'Señal vectorial', exact: true })).toHaveJSProperty('naturalWidth', 28);
  await expect(visor.getByText('Imagen facilitada por un servidor externo', { exact: true })).toBeVisible();
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    let ilustraciones = 0;
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), contenido = pagina.toStructuredText('preserve-images');
      try { contenido.walk({ onImageBlock() { ilustraciones++; } }); }
      finally { contenido.destroy(); pagina.destroy(); }
    }
    expect(ilustraciones).toBe(4);
  } finally { pdf.destroy(); }
  expect(externas).toEqual([]);
});

test('descarga Markdown de PowerPoint con tablas de los gráficos combinados y las imprime sin conexión', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const buffer = await readFile(new URL('../../../docs/paridad/powerpoint-graficos-referencia.pptx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'graficos.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar graficos.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  const tablas = visor.getByRole('table');
  await expect(tablas).toHaveCount(4);
  await expect(tablas.nth(0).getByRole('columnheader')).toHaveText(['Category', '2025 | real', '2026']);
  const almacen = tablas.nth(0).getByRole('row').filter({ hasText: 'Almacén' });
  await expect(almacen.getByRole('cell')).toHaveText(['Zona Norte / Almacén', '', '12']);
  await expect(tablas.nth(2).getByRole('row').filter({ hasText: 'Turno B' }).getByRole('cell')).toHaveText(['Turno B', '0.5', '6']);
  await expect(tablas.nth(3).getByRole('row').last().getByRole('cell')).toHaveText(['Grupo Z', '-1', '0', '5']);
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    const contenido: string[] = [];
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), estructura = pagina.toStructuredText();
      try { contenido.push(estructura.asText()); }
      finally { estructura.destroy(); pagina.destroy(); }
    }
    const impreso = contenido.join(' ');
    for (const cadena of ['Café | Local', '-3.25', 'Turno B', '9.125', 'Grupo Z', '3.125']) expect(impreso).toContain(cadena);
  } finally { pdf.destroy(); }
  expect(externas).toEqual([]);
});

test('descarga Markdown de PowerPoint con ChartEx y lee el libro local sin conexión', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const buffer = await readFile(new URL('../../../docs/paridad/powerpoint-chartex-referencia.pptx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'chartex.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar chartex.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  const tablas = visor.getByRole('table');
  await expect(tablas).toHaveCount(2);
  await expect(visor.getByRole('heading', { name: 'Chart: Saldo acumulado' })).toBeVisible();
  await expect(tablas.nth(0).getByRole('row').filter({ hasText: 'Ventas' }).getByRole('cell')).toHaveText(['Ventas | Norte', '12']);
  await expect(tablas.nth(0).getByRole('row').last().getByRole('cell')).toHaveText(['Ajustes', '0']);
  await expect(tablas.nth(1).getByRole('row').filter({ hasText: 'Interior' }).getByRole('cell')).toHaveText(['Región A / Interior', '']);
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    const contenido: string[] = [];
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), estructura = pagina.toStructuredText();
      try { contenido.push(estructura.asText()); }
      finally { estructura.destroy(); pagina.destroy(); }
    }
    for (const cadena of ['Ventas | Norte', '-5', 'Costa | Este', '100']) expect(contenido.join(' ')).toContain(cadena);
  } finally { pdf.destroy(); }
  expect(externas).toEqual([]);
});

test('descarga Markdown de DOCX conservando recortes, giros y volteos de las imágenes', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const buffer = await readFile(new URL('../../../docs/paridad/word-encuadres-referencia.docx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'encuadres.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar encuadres.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  expect(texto.match(/\]: data:image\/png;base64,/g)).toHaveLength(5);
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  const girada = visor.getByRole('img', { name: 'Derecha girada [90°] & recortada', exact: true });
  await expect(girada).toHaveJSProperty('naturalWidth', 60);
  await expect(girada).toHaveJSProperty('naturalHeight', 40);
  await expect(visor.getByRole('table').getByRole('img', { name: 'El mismo encuadre en una celda' }))
    .toHaveAttribute('src', (await girada.getAttribute('src'))!);

  const leerPixel = (alt: string, x: number, y: number) => visor
    .getByRole('img', { name: alt, exact: true }).evaluate(async (nodo, [x, y]) => {
      const img = nodo as HTMLImageElement;
      await img.decode();
      const lienzo = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
      const ctx = lienzo.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(x, y, 1, 1).data];
    }, [x, y] as const);
  for (const [alt, x, y, esperado] of [
    ['Plano original', 10, 8, [220, 32, 32, 255]],
    ['Derecha girada [90°] & recortada', 10, 10, [34, 79, 211, 255]],
    ['Derecha girada [90°] & recortada', 50, 10, [32, 184, 60, 255]],
    ['Plano reflejado', 10, 8, [32, 184, 60, 255]],
    ['Plano en diagonal', 0, 0, [0, 0, 0, 0]],
    ['Plano con margen transparente', 10, 8, [0, 0, 0, 0]],
    ['Plano con margen transparente', 25, 8, [220, 32, 32, 255]],
  ] as const) {
    expect(await leerPixel(alt, x, y)).toEqual(esperado);
  }
  const [rojo, , azul, alfa] = await leerPixel('Plano en diagonal', 27, 48);
  expect(rojo).toBeGreaterThan(200);
  expect(azul).toBeLessThan(45);
  expect(alfa).toBeGreaterThan(100);
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    let ilustraciones = 0;
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), contenido = pagina.toStructuredText('preserve-images');
      try { contenido.walk({ onImageBlock() { ilustraciones++; } }); }
      finally { contenido.destroy(); pagina.destroy(); }
    }
    expect(ilustraciones).toBe(6);
  } finally { pdf.destroy(); }
  expect(externas).toEqual([]);
});

test('descarga Markdown de DOCX con imágenes VML y las alternativas compatibles', async ({ page }) => {
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
      externas.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  const buffer = await readFile(new URL('../../../docs/paridad/word-vml-referencia.docx', import.meta.url));
  await page.goto('/herramientas/a-markdown');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'vml.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer,
  });
  await page.getByRole('button', { name: 'Convertir a Markdown', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar vml.md', exact: true }).click()]);
  const texto = await readFile((await descarga.path())!, 'utf8');
  expect(texto.match(/\]: data:image\/png;base64,/g)).toHaveLength(4);
  await page.goto('/herramientas/visor-markdown');
  await page.locator('label[for="modo-texto"]').click();
  await page.locator('#texto-md').fill(texto);
  const visor = page.frameLocator('iframe');
  await expect(visor.getByRole('img')).toHaveCount(5);
  const girada = visor.getByRole('img', { name: 'Plano VML girado [90°]', exact: true });
  await expect(girada).toHaveJSProperty('naturalWidth', 60);
  await expect(girada).toHaveJSProperty('naturalHeight', 40);
  await expect(visor.getByRole('table').getByRole('img', { name: 'Encuadre VML en una celda' }))
    .toHaveAttribute('src', (await girada.getAttribute('src'))!);

  for (const [alt, esperado] of [['Plano VML girado [90°]', [34, 79, 211, 255]], ['Plano VML reflejado', [32, 184, 60, 255]],
    ['Elección DrawingML', [32, 184, 60, 255]], ['Plano VML alternativo', [220, 32, 32, 255]]] as const) {
    const pixel = await visor.getByRole('img', { name: alt, exact: true }).evaluate(async nodo => {
      const img = nodo as HTMLImageElement;
      await img.decode();
      const lienzo = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
      const ctx = lienzo.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(10, 10, 1, 1).data];
    });
    expect(pixel).toEqual(esperado);
  }
  const [impreso] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar como PDF', exact: true }).click()]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await impreso.path())!)));
  try {
    let ilustraciones = 0;
    for (let i = 0; i < pdf.countPages(); i++) {
      const pagina = pdf.loadPage(i), contenido = pagina.toStructuredText('preserve-images');
      try { contenido.walk({ onImageBlock() { ilustraciones++; } }); }
      finally { contenido.destroy(); pagina.destroy(); }
    }
    expect(ilustraciones).toBe(5);
  } finally { pdf.destroy(); }
  expect(externas).toEqual([]);
});

test('organiza y exporta un PDF con el teclado y mantiene el foco en la página editada', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/organizar-pdf');
  await page.locator('app-file-queue .zona').focus();
  const [selector] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')]);
  await selector.setFiles(fileURLToPath(new URL('../../../docs/paridad/organizar-referencia.pdf', import.meta.url)));
  const filas = page.locator('.pagina-fila');
  await expect(filas).toHaveCount(5);

  const subir = page.getByRole('button', { name: 'Subir la página 3', exact: true });
  await subir.focus();
  await page.keyboard.press('Enter');
  await expect(filas.nth(1).getByText('Página 3', { exact: true })).toBeVisible();
  await expect(subir).toBeFocused();
  await page.keyboard.press('Space');
  await expect(filas.first().getByText('Página 3', { exact: true })).toBeVisible();
  await expect(subir).toBeFocused();
  await expect(subir).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('.cdk-live-announcer-element')).toHaveText('Página 3, posición 1 de 5.');
  await page.keyboard.press('Enter');
  await expect(filas.first().getByText('Página 3', { exact: true })).toBeVisible();

  const quitar4 = page.getByRole('button', { name: 'Quitar la página 4', exact: true });
  await page.getByRole('button', { name: 'Quitar la página 2', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(quitar4).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Quitar la página 5', exact: true })).toBeFocused();
  await expect(filas).toHaveCount(3);

  await page.getByRole('button', { name: 'Girar la página 3', exact: true }).focus();
  await page.keyboard.press('Enter');
  const guardar = page.getByRole('button', { name: 'Guardar el documento', exact: true });
  await expect(guardar).toBeEnabled();
  await guardar.focus();
  await page.keyboard.press('Enter');
  const boton = page.getByRole('button', { name: 'Descargar organizar-referencia-organizado.pdf', exact: true });
  await expect(boton).toBeVisible();
  await boton.focus();
  const [descarga] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  const pdf = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(pdf.countPages()).toBe(3);
    expect(pdf.findPage(0).get('Rotate').asNumber()).toBe(180);
    expect(pdf.loadOutline()?.[0]?.down?.[0]).toMatchObject({ title: 'Sección retenida', page: 0 });
  } finally { pdf.destroy(); }
  expect(peticiones).toEqual([]);
});

test('exporta HTML con estilos de impresión y lleva el enlace al ancla', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-impresion-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.locator('label[for="tam-carta"]').click();
  await page.locator('#margen').fill('25');
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-impresion-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(2);
    const portada = documento.loadPage(0), siguiente = documento.loadPage(1);
    const texto = portada.toStructuredText(), enlaces = portada.getLinks();
    try {
      expect(portada.getBounds()).toEqual([0, 0, 612, 792]);
      expect(texto.asText()).toContain('Texto para imprimir');
      expect(texto.asText()).not.toContain('Texto para pantalla');
      expect(enlaces).toHaveLength(1);
      const destino = documento.resolveLinkDestination(enlaces[0]);
      expect(destino.page).toBe(1);
      const [, altura] = siguiente.search('Observaciones del informe')[0][0];
      expect(Math.abs(destino.y - altura)).toBeLessThan(18);
    } finally { enlaces.forEach(enlace => enlace.destroy()); texto.destroy(); portada.destroy(); siguiente.destroy(); }
  } finally { documento.destroy(); }
  expect(peticiones).toEqual([]);
});

test('convierte HTML con SVG en línea y en datos incrustados como vectores', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-svg-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-svg-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(1);
    const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
    const ilustraciones = new Map<string, m.Rect>();
    let imagenes = 0;
    const dispositivo = new m.Device({
      fillPath: (ruta, _parImpar, matriz, espacio, color) => {
        try { ilustraciones.set(color.map(canal => Math.round(canal * 255)).join(','), limiteTrazado(ruta, matriz)); }
        finally { ruta.destroy(); espacio.destroy(); }
      },
      fillImage: imagen => { imagenes++; imagen.destroy(); },
    });
    try {
      expect(texto.asText()).toContain('Ilustraciones del informe');
      expect(texto.asText()).toContain('Diagrama no disponible');
      pagina.run(dispositivo, m.Matrix.identity);
      dispositivo.close();
      expect(imagenes).toBe(0);
      for (const [color, ancho, alto] of [['208,32,160', 30, 22.5], ['0,176,96', 36, 24], ['48,96,192', 42, 27]] as const) {
        expect(ilustraciones.has(color)).toBe(true);
        const [x0, y0, x1, y1] = ilustraciones.get(color)!;
        expect(x1 - x0).toBeCloseTo(ancho, 1);
        expect(y1 - y0).toBeCloseTo(alto, 1);
      }
    } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('conserva los estilos de impresión y el texto de un SVG vectorial', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-svg-estilos-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-svg-estilos-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const rellenos = new Map<string, m.Rect>(), contornos: string[] = [], textos: string[] = [];
  const colorRgb = (color: m.Color) => color.map(canal => Math.round(canal * 255)).join(',');
  const mapa = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
  let imagenes = 0;
  const dispositivo = new m.Device({
    fillPath: (ruta, _parImpar, matriz, espacio, color) => {
      try { rellenos.set(colorRgb(color), limiteTrazado(ruta, matriz)); }
      finally { ruta.destroy(); espacio.destroy(); }
    },
    strokePath: (ruta, trazo, _matriz, espacio, color) => {
      contornos.push(colorRgb(color)); ruta.destroy(); trazo.destroy(); espacio.destroy();
    },
    fillText: (tramo, _matriz, espacio, color) => { textos.push(colorRgb(color)); tramo.destroy(); espacio.destroy(); },
    fillImage: imagen => { imagenes++; imagen.destroy(); },
  });
  try {
    expect(documento.countPages()).toBe(1);
    expect(texto.asText()).toContain('PLANO NORTE');
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(imagenes).toBe(0);
    expect(contornos).toContain('85,34,170');
    expect(textos).toContain('41,94,134');
    expect(rellenos.has('216,41,37')).toBe(false);
    expect(rellenos.has('234,172,48')).toBe(true);
    const [x0, y0, x1, y1] = rellenos.get('234,172,48')!;
    expect(x1 - x0).toBeCloseTo(72, 1);
    expect(y1 - y0).toBeCloseTo(36, 1);
    const fila = Math.round(y0 + 7) * mapa.getStride(), pixeles = mapa.getPixels();
    expect(pixeles[fila + 3 * Math.round(x0 + 8)] - pixeles[fila + 3 * Math.round(x1 - 8)]).toBeGreaterThan(100);
  } finally { dispositivo.destroy(); mapa.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('aplica las hojas CSS importadas que incluye el HTML', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-css-importado-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-css-importado-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const colores: number[][] = [];
  const dispositivo = new m.Device({ fillText: (_texto, _matriz, _espacio, canales) => {
    colores.push(canales.map(canal => Math.round(canal * 255)));
  } });
  try {
    expect(texto.asText()).toContain('Total de la factura');
    expect(texto.asText()).toContain('Vencimiento a treinta días');
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(colores).toEqual([[22, 96, 136], [129, 54, 22], [23, 32, 42], [62, 72, 80]]);
  } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('convierte una factura con atributos de presentación del HTML antiguo', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-presentacion-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-presentacion-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0);
  const colores: number[][] = [];
  const dispositivo = new m.Device({ fillText: (_texto, _matriz, _espacio, canales) => {
    colores.push(canales.map(canal => Math.round(canal * 255)));
  } });
  try {
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(colores.slice(0, 5)).toEqual([[106, 56, 24], [170, 0, 170], [25, 96, 80], [38, 79, 188], [0, 80, 189]]);
    expect(pagina.search('Factura del taller')[0][0][0]).toBeCloseTo(60.5, 0);
    const conRelleno = pagina.search('Detalle con relleno')[0][0][0];
    const sinRelleno = pagina.search('Detalle alineado')[0][0][0];
    expect(conRelleno - sinRelleno).toBeCloseTo(6, 1);
  } finally { dispositivo.destroy(); pagina.destroy(); documento.destroy(); }
  expect(peticiones).toEqual([]);
});

test('respeta el CSS explícito de una factura con bgcolor y align', async ({ page }) => {
  const peticiones: string[] = [];
  await page.route('**/api/**', route => { peticiones.push(route.request().url()); return route.abort(); });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-atributos-cascada-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-atributos-cascada-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0);
  const fondos = new Set<string>();
  const dispositivo = new m.Device({ fillPath: (_ruta, _regla, _matriz, _espacio, canales) => {
    fondos.add(canales.map(c => Math.round(c * 255)).join(','));
  } });
  try {
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(pagina.search('Izquierda por CSS')[0][0][0]).toBeLessThan(60);
    expect(pagina.search('Derecha por atributo')[0][0][2]).toBeGreaterThan(540);
    expect(pagina.search('Derecha en línea')[0][0][2]).toBeGreaterThan(540);
    expect(fondos).toEqual(new Set(['129,148,204', '244,218,175', '240,179,222']));
  } finally { dispositivo.destroy(); pagina.destroy(); documento.destroy(); }
  expect(peticiones).toEqual([]);
});

test('combina saltos antes y después sin páginas en blanco adicionales', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-saltos-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-saltos-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(6);
    const textos: string[] = [];
    for (let i = 0; i < documento.countPages(); i++) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      try { textos.push(texto.asText()); }
      finally { texto.destroy(); pagina.destroy(); }
    }
    expect(textos[0]).toContain('Portada del informe');
    expect(textos[1]).toContain('Detalle de la factura');
    expect(textos[1]).toContain('Detalle en la misma página');
    expect(textos[1]).not.toContain('Párrafo oculto');
    expect(textos[2]).toContain('Condiciones de pago');
    expect(textos[2]).toContain('Transferencia bancaria');
    expect(textos[3]).toContain('Apéndice de la factura');
    expect(textos[4].trim()).toBe('');
    expect(textos[5]).toContain('Anexo en página izquierda');
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
  await expect(page.locator('iframe[sandbox="allow-same-origin"]')).toHaveCount(0);
});

test('pinta los fondos HTML incrustados detrás del texto seleccionable', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-fondos-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-fondos-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const mapa = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
  try {
    expect(documento.countPages()).toBe(1);
    expect(texto.asText().replace(/\s+/g, ' ')).toContain('Etiqueta sobre un fondo');
    const pixels = mapa.getPixels();
    const muestra = (x: number, y: number) => {
      const inicio = y * mapa.getStride() + 3 * x;
      return Array.from(pixels.slice(inicio, inicio + 3));
    };
    const puntos = [[50, 90, [245, 221, 176]], [138, 83, [188, 42, 48]], [46, 132, [28, 138, 72]],
      [146, 132, [72, 196, 205]], [101, 122, [188, 42, 48]], [90, 149, [228, 237, 247]],
      [44, 187, [255, 255, 255]], [91, 186, [248, 230, 227]], [152, 184, [208, 32, 160]]] as const;
    for (const [x, y, esperado] of puntos) {
      expect(Math.max(...muestra(x, y).map((canal, i) => Math.abs(canal - esperado[i]))), `Píxel en ${x}, ${y}`).toBeLessThanOrEqual(1);
    }
  } finally { mapa.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
  await expect(page.locator('iframe[sandbox="allow-same-origin"]')).toHaveCount(0);
});

test('pinta los fondos HTML bajo bordes transparentes, discontinuos y semitransparentes', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-fondos-bordes-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: `Descargar ${nombre.replace(/\.html$/, '.pdf')}`, exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const cajas = new Map<string, { caja: m.Rect; alfa: number }>();
  const lienzo = new m.Device({ fillPath: (ruta, _regla, matriz, espacio, canales, alfa) => {
    try {
      const color = canales.map(c => Math.round(c * 255)).join(',');
      const caja = limiteTrazado(ruta, matriz);
      if (!cajas.has(color) && caja[2] - caja[0] > 45 && caja[3] - caja[1] > 9) cajas.set(color, { caja, alfa });
    } finally { ruta.destroy(); espacio.destroy(); }
  } });
  try {
    expect(documento.countPages()).toBe(1);
    expect(texto.asText()).toContain('Detalle del informe');
    const enlaces = pagina.getLinks();
    try { expect(enlaces.map(enlace => enlace.getURI())).toEqual(['https://ejemplo.es/detalle']); }
    finally { enlaces.forEach(enlace => enlace.destroy()); }
    pagina.run(lienzo, m.Matrix.identity);
    lienzo.close();
    for (const [color, alto] of [['186,222,212', 40], ['240,194,121', 14], ['191,222,224', 30]] as const) {
      const { caja } = cajas.get(color)!;
      expect(caja[3] - caja[1]).toBeCloseTo(alto, 1);
    }
    expect(cajas.get('231,184,94')?.alfa).toBeCloseTo(0.6, 2);
    expect(cajas.get('128,24,64')?.alfa).toBeCloseTo(0.4, 2);
    const escala = 3, mapa = pagina.toPixmap(m.Matrix.scale(escala, escala), m.ColorSpace.DeviceRGB, false);
    try {
      const datos = mapa.getPixels();
      const pixel = (x: number, y: number) => {
        const i = (Math.floor(y * escala) - mapa.getY()) * mapa.getStride() + (Math.floor(x * escala) - mapa.getX()) * 3;
        return [...datos.subarray(i, i + 3)];
      };
      const [x0, y0, x1] = cajas.get('226,203,216')!.caja;
      const ancho = x1 - x0, paso = ancho / (2 * Math.floor(ancho / 30) + 1);
      expect(pixel(x0 + paso / 2, y0 + 2.5)).toEqual([16, 24, 32]);
      expect(pixel(x0 + 1.5 * paso, y0 + 2.5)).toEqual([226, 203, 216]);
      const [px0, py0, px1] = cajas.get('204,223,238')!.caja;
      const distancia = (px1 - px0 - 5) / Math.floor((px1 - px0) / 10);
      expect(pixel(px0 + 2.5 + distancia, py0 + 2.5)).toEqual([35, 53, 72]);
      expect(pixel(px0 + 2.5 + distancia / 2, py0 + 2.5)).toEqual([204, 223, 238]);
      expect(pixel(10, 10)).toEqual([255, 255, 255]);
      expect(pixel(50, 180)).toEqual([53, 86, 116]);
    } finally { mapa.destroy(); }
  } finally { lienzo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('recorta los fondos HTML según los radios de cada esquina', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-esquinas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-esquinas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const escala = 3, mapa = pagina.toPixmap(m.Matrix.scale(escala, escala), m.ColorSpace.DeviceRGB, false);
  let curvasDelBorde = 0, degradados = 0;
  const lienzo = new m.Device({
    fillPath: (ruta, _regla, _matriz, espacio, color, alfa) => {
      try {
        if (alfa === 0.5 && color.map(c => Math.round(c * 255)).join(',') === '96,16,48') {
          ruta.walk({ curveTo: () => { curvasDelBorde++; } });
        }
      } finally { ruta.destroy(); espacio.destroy(); }
    },
    fillShade: (sombreado) => { degradados++; olvidarSombreado(m, sombreado); },
  });
  try {
    expect(documento.countPages()).toBe(1);
    expect(texto.asText()).toContain('Radios porcentuales');
    const enlaces = pagina.getLinks();
    try { expect(enlaces.map(enlace => enlace.getURI())).toEqual(['https://ejemplo.es/esquinas']); }
    finally { enlaces.forEach(enlace => enlace.destroy()); }
    pagina.run(lienzo, m.Matrix.identity);
    lienzo.close();
    expect(curvasDelBorde).toBe(8);
    expect(degradados).toBe(1);
    const datos = mapa.getPixels();
    const papel = [53, 76, 98];
    const muestras = [
      [53, 53, papel], [90, 53, [190, 222, 225]], [233, 53, [190, 222, 225]],
      [236, 96, papel], [55, 95, [190, 222, 225]],
      [263, 57, papel], [330, 54, [161, 110, 132]], [330, 59, [226, 203, 216]],
      [69, 123, papel], [94, 123, [240, 194, 121]], [200, 140, papel],
      [254, 114, papel], [270, 116, [49, 181, 128]], [390, 119, [45, 158, 183]],
      [54, 163, papel], [79, 163, [173, 120, 223]],
      [250, 163, papel], [280, 163, [58, 33, 46]], [280, 172, [255, 240, 188]],
    ] as const;
    for (const [x, y, esperado] of muestras) {
      const inicio = (y * escala - mapa.getY()) * mapa.getStride() + (x * escala - mapa.getX()) * 3;
      const actual = datos.subarray(inicio, inicio + 3);
      expect(actual.every((canal, i) => Math.abs(canal - esperado[i]) <= 2), `Color en ${x},${y}: ${[...actual]}`).toBe(true);
    }
  } finally { lienzo.destroy(); mapa.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('respeta los anchos fijos y las celdas combinadas de las tablas HTML', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-columnas-fijas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-columnas-fijas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const posiciones = new Map<string, [number, number][]>();
  const lienzo = new m.Device({ fillPath: (ruta, _regla, matriz, espacio, canales) => {
    try {
      const color = canales.map(c => Math.round(c * 255)).join(',');
      const [x0, , x1] = limiteTrazado(ruta, matriz);
      const celdas = posiciones.get(color) ?? [];
      celdas.push([x0, x1 - x0]);
      posiciones.set(color, celdas);
    } finally { ruta.destroy(); espacio.destroy(); }
  } });
  try {
    expect(documento.countPages()).toBe(1);
    expect(texto.asText()).toContain('Saldo');
    const enlaces = pagina.getLinks();
    try { expect(enlaces.map(enlace => enlace.getURI())).toEqual(['https://ejemplo.es/detalle']); }
    finally { enlaces.forEach(enlace => enlace.destroy()); }
    pagina.run(lienzo, m.Matrix.identity);
    lienzo.close();
    const esperado = [
      ['186,222,212', [[50.52, 80], [50.52, 100], [50.52, 100], [43.52, 132.67]]],
      ['240,194,121', [[138.52, 100], [158.52, 148], [176.19, 132.67]]],
      ['226,203,216', [[246.52, 188], [246.52, 188], [314.52, 120], [308.85, 132.67], [308.85, 132.67]]],
      ['204,223,238', [[50.52, 188], [158.52, 276], [43.52, 265.33]]],
    ] as const;
    for (const [color, celdas] of esperado) {
      const medidas = posiciones.get(color)!;
      expect(medidas).toHaveLength(celdas.length);
      for (const [i, [x, ancho]] of celdas.entries()) {
        expect(medidas[i][0]).toBeCloseTo(x, 1);
        expect(medidas[i][1]).toBeCloseTo(ancho, 1);
      }
    }
    expect(posiciones.get('173,120,223')?.length).toBeGreaterThan(0);
  } finally { lienzo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('pinta los fondos HTML de grupos, columnas, filas y celdas en orden', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-fondos-columnas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-fondos-columnas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0);
  const escala = 3, mapa = pagina.toPixmap(m.Matrix.scale(escala, escala), m.ColorSpace.DeviceRGB, false);
  try {
    expect(documento.countPages()).toBe(1);
    const enlaces = pagina.getLinks();
    try { expect(enlaces.map(enlace => enlace.getURI())).toEqual(['https://ejemplo.es/detalle']); }
    finally { enlaces.forEach(enlace => enlace.destroy()); }
    expect(pagina.search('Cantidad').at(0)?.at(0)?.[0]).toBeCloseTo(148.52, 1);
    const papel = [53, 86, 116], morado = [173, 120, 223], grupo = [177, 209, 228];
    const muestras = [
      [54, 54, morado], [127, 73, morado], [134, 73, papel], [141, 73, grupo], [260, 73, grupo],
      [235, 103, morado], [280, 103, [240, 194, 121]],
      [51, 116, papel], [90, 120, [152, 102, 122]], [61, 121, [203, 166, 135]],
      [145, 120, [154, 137, 124]], [260, 120, [154, 137, 124]],
      [53, 161, [190, 222, 212]], [250, 161, [190, 222, 212]],
    ] as const;
    const datos = mapa.getPixels();
    for (const [x, y, esperado] of muestras) {
      const inicio = (y * escala - mapa.getY()) * mapa.getStride() + (x * escala - mapa.getX()) * 3;
      const actual = datos.subarray(inicio, inicio + 3);
      expect(actual.every((canal, i) => Math.abs(canal - esperado[i]) <= 2), `Color en ${x},${y}: ${[...actual]}`).toBe(true);
    }
  } finally { mapa.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

for (const { modo, cortes, limites } of [
  { modo: 'simple', cortes: [14, 14, 14, 14, 6], limites: [552.52, 544.52, 340.52] },
  { modo: 'doble', cortes: [10, 10, 10, 10, 10, 10, 2], limites: [556.52, 548.52, 232.52] },
  { modo: 'mixto', cortes: [12, 12, 12, 12, 12, 2], limites: [540.52, 532.52, 204.52] },
]) {
  test(`pagina las tablas HTML por el borde de las filas con texto ${modo}`, async ({ page }) => {
    await page.goto('/herramientas/html-a-pdf');
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
    const muestra = await readFile(new URL('../../../docs/paridad/html-fondos-columnas-referencia.html', import.meta.url), 'utf8');
    const filas = Array.from({ length: 62 }, (_, indice) => {
      const i = indice + 1;
      const etiqueta = modo === 'doble' ? 'Movimiento' : 'Mov.';
      const alta = modo === 'mixto' && i % 3 === 0;
      const ancla = i === 61 ? ' id="mov-61"' : '';
      return `<tr><td${alta ? ' style="vertical-align:bottom"' : ''}${ancla}>${etiqueta} ${String(i).padStart(2, '0')}</td>
        <td>12</td><td>${alta ? 'Importe<br>Comprobado' : 'Importe'}</td></tr>`;
    }).join('');
    const inicio = '<tr><td colspan="2"><a';
    const html = muestra.replace('<th>Código</th>', '<th><a href="#mov-61">Código</a></th>').replace(inicio, filas + inicio);
    await page.locator('app-file-queue input[type=file]').setInputFiles({
      name: 'movimientos.html', mimeType: 'text/html', buffer: Buffer.from(html),
    });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar movimientos.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      expect(documento.countPages()).toBe(cortes.length);
      const consecutivos: number[] = [];
      for (const [i, corte] of cortes.entries()) {
        const pagina = documento.loadPage(i);
        const texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks(), morados: m.Rect[] = [];
        const lienzo = new m.Device({ fillPath: (ruta, _regla, matriz, espacio, color) => {
          try { if (color.map(c => Math.round(c * 255)).join(',') === '173,120,223') morados.push(limiteTrazado(ruta, matriz)); }
          finally { ruta.destroy(); espacio.destroy(); }
        } });
        try {
          const palabras = [...texto.asText().matchAll(/(?:Mov\.|Movimiento)\s+(\d+)/g)].map(movimiento => Number(movimiento[1]));
          consecutivos.push(...palabras);
          expect(palabras).toHaveLength(corte);
          expect(pagina.search('Código')).toHaveLength(1);
          expect(enlaces.filter(enlace => !enlace.isExternal()).map(enlace => documento.resolveLinkDestination(enlace).page))
            .toEqual([cortes.length - 1]);
          const ultima = i === cortes.length - 1;
          expect(enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI()))
            .toEqual(ultima ? ['https://ejemplo.es/detalle'] : []);
          pagina.run(lienzo, m.Matrix.identity);
          lienzo.close();
          expect(Math.min(...morados.map(caja => caja[1]))).toBeCloseTo(i === 0 ? 50.52 : 42.52, 1);
          expect(Math.max(...morados.map(caja => caja[3]))).toBeCloseTo(limites[i === 0 ? 0 : ultima ? 2 : 1], 1);
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          lienzo.destroy(); texto.destroy(); pagina.destroy();
        }
      }
      expect(consecutivos).toEqual(Array.from({ length: 62 }, (_, i) => i + 1));
    } finally { documento.destroy(); }
  });
}

test('pinta los degradados CSS como sombreados PDF detrás del texto seleccionable', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-degradados-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-degradados-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const mapa = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
  let sombreados = 0, imagenes = 0;
  const dispositivo = new m.Device({ fillShade: sombreado => { sombreados++; olvidarSombreado(m, sombreado); }, fillImage: () => { imagenes++; } });
  try {
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(documento.countPages()).toBe(1);
    expect(sombreados).toBeGreaterThanOrEqual(4);
    expect(imagenes).toBe(0);
    expect(texto.asText()).toContain('Trama del informe');
    const pixeles = mapa.getPixels();
    const puntos = [[49, 71, [178, 67, 81]], [72, 71, [133, 80, 123]], [145, 71, [58, 103, 191]],
      [72, 96, [146, 54, 162]], [92, 96, [190, 162, 198]], [72, 104, [178, 133, 188]], [46, 140, [249, 173, 50]],
      [53, 140, [36, 136, 71]], [61, 140, [249, 173, 50]], [68, 140, [36, 136, 71]],
      [50, 180, [47, 59, 175]], [105, 180, [148, 150, 199]], [155, 180, [239, 232, 222]]] as const;
    for (const [x, y, esperado] of puntos) {
      const inicio = y * mapa.getStride() + 3 * x;
      const obtenido = Array.from(pixeles.slice(inicio, inicio + 3));
      const diferencias = obtenido.map((canal, i) => Math.abs(canal - esperado[i]));
      expect(Math.max(...diferencias), `Píxel en ${x}, ${y}: ${obtenido.join(', ')}`).toBeLessThanOrEqual(5);
    }
  } finally { dispositivo.destroy(); mapa.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('mantiene los fondos fijos y ajusta los fondos de bloque en cada página', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-fondos-paginados-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-fondos-paginados-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(3);
    const degradado = [[199, 61, 62], [187, 64, 74], [151, 75, 106]];
    const filas: string[] = [];
    for (let i = 0; i < documento.countPages(); i++) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const imagen = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
      try {
        filas.push(...(texto.asText().match(/Fila \d{2}/g) ?? []));
        const pixeles = imagen.getPixels();
        const puntos = [[15, 20, [255, 255, 255]], [75, 820, [255, 255, 255]], [100, 185, degradado[i]],
          [170, 180, [33, 115, 69]], [518, 72, [230, 171, 43]], [500, 72, [246, 250, 241]],
          [107, i < 2 ? 794 : 397, [230, 171, 43]]] as const;
        for (const [x, y, esperado] of puntos) {
          const inicio = y * imagen.getStride() + 3 * x;
          const real = Array.from(pixeles.slice(inicio, inicio + 3));
          const diferencia = Math.max(...real.map((canal, c) => Math.abs(canal - esperado[c])));
          expect(diferencia, `Página ${i + 1}, píxel ${x}, ${y}: ${real.join(', ')}`).toBeLessThanOrEqual(5);
        }
      } finally { imagen.destroy(); texto.destroy(); pagina.destroy(); }
    }
    expect(filas).toEqual(Array.from({ length: 60 }, (_, i) => `Fila ${String(i + 1).padStart(2, '0')}`));
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('imprime el contenido de los atributos en antes y después sin conexión', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-contenido-atributos-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-contenido-atributos-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const colores: number[][] = [];
  const dispositivo = new m.Device({ fillText: (_texto, _matriz, _espacio, color) => {
    colores.push(color.map(canal => Math.round(canal * 255)));
  } });
  try {
    expect(documento.countPages()).toBe(1);
    const extraido = texto.asText().replace(/\s+/g, ' ');
    expect(extraido).toContain('Ref. A"4 </style> — Preparación [envío]');
    expect(extraido).toContain('Ref. B-26 — Validación [recogida]');
    expect(extraido).toContain('Sin cabecera [control]');
    expect(extraido).toContain('Nota fija: Importe sin impuestos');
    expect(extraido).toContain('Tono #d4ead9: Clasificación');
    expect(extraido).not.toMatch(/SUPRIMIDO|Solo pantalla/);
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(colores).toContainEqual([41, 94, 134]);
  } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
  await expect(page.locator('iframe[sandbox="allow-same-origin"]')).toHaveCount(0);
});

test('resuelve los contadores CSS del informe de impresión sin conexión', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-contadores-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-contadores-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const colores: number[][] = [];
  const dispositivo = new m.Device({ fillText: (_texto, _matriz, _espacio, color) => {
    colores.push(color.map(canal => Math.round(canal * 255)));
  } });
  try {
    expect(documento.countPages()).toBe(1);
    expect(texto.asText().split('\n').map(linea => linea.trim()).filter(Boolean)).toEqual([
      'Sección I: Preparación', '1 · E: Entrada (a)', '1.1 · A: Anexo (a)', '1.2 · R: Revisión (a)',
      '2 · V: Validación (a)', 'Ajuste (a)', '9 · M: Reinicio manual (a)', 'Sección II: Entrega',
      '[4] Pliego', '[4] Mismo número', '[8] Acuse', '[9] Archivo',
      'A-4: Copia interna', 'A-5: Copia externa', '06: Copia adicional', '[2]: Saldo', 'Fin · ii',
    ]);
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(colores).toContainEqual([41, 94, 134]);
  } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
  await expect(page.locator('iframe[sandbox="allow-same-origin"]')).toHaveCount(0);
});

test('pagina la tabla con su cabecera, su pie y los enlaces de cada fragmento', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tablas-paginadas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tablas-paginadas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const grupos: number[][] = [], cabeceras: number[] = [];
  try {
    expect(documento.countPages()).toBe(4);
    for (let i = 0; i < documento.countPages(); i++) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText(), enlaces = pagina.getLinks();
      const colores: number[][] = [];
      const dispositivo = new m.Device({ fillPath: (_ruta, _parImpar, _matriz, _espacio, color) => {
        colores.push(color.map(canal => Math.round(canal * 255)));
      } });
      try {
        const extraido = texto.asText().replace(/\s+/g, ' ');
        grupos.push([...extraido.matchAll(/Movimiento (\d{2})/g)].map(fila => Number(fila[1])));
        expect(extraido.match(/Referencia del registro/g)).toHaveLength(1);
        expect(extraido.match(/Importe provisional/g)).toHaveLength(1);
        expect(extraido.lastIndexOf('Movimiento')).toBeLessThan(extraido.indexOf('Importe provisional'));
        expect(extraido.includes('Origen del registro')).toBe(i === 3);
        expect(extraido.includes('Fin del informe')).toBe(i === 3);
        cabeceras.push(pagina.search('Cifra')[0][0][0]);
        expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/detalle')).toHaveLength(1);
        const internos = enlaces.filter(enlace => !enlace.isExternal());
        expect(internos).toHaveLength(i === 0 ? 1 : 0);
        if (i === 0) expect(documento.resolveLinkDestination(internos[0]).page).toBe(2);
        pagina.run(dispositivo, m.Matrix.identity);
        dispositivo.close();
        expect(colores).toContainEqual([201, 230, 244]);
        expect(colores).toContainEqual([236, 211, 160]);
      } finally { dispositivo.destroy(); enlaces.forEach(enlace => enlace.destroy()); texto.destroy(); pagina.destroy(); }
    }
    expect(grupos.map(filas => [filas[0], filas.at(-1), filas.length])).toEqual([[1, 6, 6], [7, 16, 10], [17, 45, 29], [46, 52, 7]]);
    expect(grupos.flat()).toEqual(Array.from({ length: 52 }, (_, i) => i + 1));
    expect(Math.max(...cabeceras) - Math.min(...cabeceras)).toBeLessThan(2);
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('repite las cadenas CSS de cabeceras y pies al paginar tablas HTML', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) {
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  const nombre = 'html-cadenas-tablas-referencia';
  const html = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
  const sinGrupos = html.replace(/ data-cadena="[HRP]"/g, '');
  const margenes = html.slice(html.indexOf('  @page'), html.indexOf('  body'));
  const baseInterior = await readFile(new URL('../../../docs/paridad/html-tabla-interior-paginada-referencia.html', import.meta.url), 'utf8');
  const interior = baseInterior.replace('</head>', `<style>${margenes}[data-cadena] {string-set: seccion attr(data-cadena)}</style></head>`)
    .replace('<table class="resumen">', '<table class="resumen" data-cadena="T">')
    .replace('<thead><tr><th>Cabecera general', '<thead data-cadena="H"><tr><th>Cabecera general')
    .replace('<tfoot><tr><td colspan="2">Subtotal general', '<tfoot data-cadena="P"><tr><td colspan="2">Subtotal general')
    .replace('<caption>Título del detalle', '<caption data-cadena="C">Título del detalle')
    .replace('<thead><tr><th><a href="https://ejemplo.es/detalle">', '<thead data-cadena="D"><tr><th><a href="https://ejemplo.es/detalle">')
    .replace('<tfoot><tr><td colspan="2">Subtotal del detalle', '<tfoot data-cadena="S"><tr><td colspan="2">Subtotal del detalle');
  const casos = [
    ['grupos', html, 'HRCI', 'PS'],
    ['celdas', sinGrupos.replace('Previo ', '').replace(' data-cadena="C"', ''), 'I', 'S'],
    ['primera-vacia', sinGrupos.replace(/<th data-cadena="C">.*?<\/th>/, '<th><b></b></th>'), '', 'S'],
    ['contenedores', html.replace('<table id="inventario">', '<table id="inventario" data-cadena="T">')
      .replace('<tbody>', '<tbody data-cadena="M">'), 'THRCIM', 'PS'],
    ['interior', interior, 'THD', 'SP'],
  ] as const;
  await page.locator('app-file-queue input[type=file]').setInputFiles(casos.map(([variante, contenido]) => ({
    name: `${nombre}-${variante}.html`, mimeType: 'text/html', buffer: Buffer.from(contenido),
  })));
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  for (const [variante, , cabecera, pie] of casos) {
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}-${variante}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    const anidada = variante === 'interior';
    const filas = horizontal ? [34, 35, 35, 6, 0] : [51, 52, 7, 0];
    const registros: number[] = [];
    try {
      expect(documento.countPages(), variante).toBe(anidada ? horizontal ? 4 : 3 : filas.length);
      for (let i = 0; i < documento.countPages(); i++) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const [, , , alto] = pagina.getBounds(), margen = 15 * 72 / 25.4;
          const arriba: string[] = [], cuerpo: string[] = [], abajo: string[] = [];
          let linea = '', posicion = 0;
          texto.walk({
            beginLine: bbox => { linea = ''; posicion = (bbox[1] + bbox[3]) / 2; },
            onChar: (caracter, _punto, fuente) => { fuente.destroy(); linea += caracter; },
            endLine: () => { (posicion < margen ? arriba : posicion > alto - margen ? abajo : cuerpo).push(linea.trim()); },
          });
          const numeros = [...cuerpo.join('\n').matchAll(/Registro (\d{2,3})/g)].map(m => Number(m[1]));
          if (anidada) {
            expect(numeros).toHaveLength((horizontal ? [15, 16, 16, 13] : [24, 26, 10])[i]);
            expect(arriba, `Tabla interior, folio ${i + 1}`).toEqual(['Primero T', 'Inicio T', 'Último P']);
            expect(abajo).toEqual(['Excepto', 'Asignaciones ' + (i === 0 ? 'THCDSP' : 'THDSP'), 'Columna /']);
            const externos = enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI()).sort();
            expect(externos).toEqual(['https://ejemplo.es/detalle', 'https://ejemplo.es/inventario']);
            expect(enlaces.filter(enlace => !enlace.isExternal()).map(enlace => documento.resolveLinkDestination(enlace.getURI()).page))
              .toEqual(i === 0 ? [documento.countPages() - 1] : []);
          } else {
            const cantidad = filas[i];
            expect(numeros).toHaveLength(cantidad);
            const asignadas = numeros.filter(n => n === 3 || n === 55 || n === 87).map(() => 'V').join('');
            const primero = i === 0 ? 'Base' : cantidad ? (cabecera || asignadas || 'S')[0] : 'S';
            const inicio = i === 0 ? 'Base' : (cabecera || 'S')[0];
            expect(arriba, `${variante}, folio ${i + 1}`).toEqual([
              `Primero ${primero}`, `Inicio ${cantidad ? inicio : 'S'}`, 'Último S',
            ]);
            const todas = cantidad ? (i === 0 ? 'Base' : '') + cabecera + asignadas + pie : '';
            expect(abajo).toEqual([
              cantidad ? 'Excepto' : 'Excepto S', `Asignaciones ${todas}`.trim(),
              i === 0 ? 'Columna Base / Control' : 'Columna Control / Control',
            ]);
            expect(cuerpo.includes('Subtotal')).toBe(cantidad > 0);
            expect(enlaces.map(enlace => documento.resolveLinkDestination(enlace.getURI()).page))
              .toEqual(!cantidad || variante !== 'primera-vacia' ? [0] : []);
          }
          registros.push(...numeros);
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
      expect(registros).toEqual(Array.from({ length: anidada ? 60 : 110 }, (_, i) => i + 1));
    } finally { documento.destroy(); }
  }
  expect(externas).toEqual([]);
});

test('aplica las capas CSS de impresión con su prioridad y sus variables', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-capas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-capas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const lineas: { texto: string; color: number[]; x: number }[] = [], fondos: number[][] = [];
  const dispositivo = new m.Device({
    fillPath: (ruta, _parImpar, _matriz, espacio, color) => {
      try { fondos.push(color.map(canal => Math.round(canal * 255))); }
      finally { ruta.destroy(); espacio.destroy(); }
    },
  });
  try {
    expect(documento.countPages()).toBe(1);
    texto.walk({
      beginLine: () => { lineas.push({ texto: '', color: [], x: 0 }); },
      onChar: (caracter, punto, fuente, _tamano, _caja, color) => {
        fuente.destroy();
        const linea = lineas.at(-1)!;
        if (!linea.texto) {
          linea.color = color.map(canal => Math.round(canal * 255));
          linea.x = punto[0];
        }
        linea.texto += caracter;
      },
    });
    const linea = (buscar: string) => lineas.find(l => l.texto.startsWith(buscar));
    for (const [buscar, rgb] of [
      ['Orden de capas', [36, 103, 74]], ['Regla sin capa', [87, 66, 161]],
      ['Prioridad importante', [40, 85, 132]], ['Estilo en línea', [36, 82, 73]],
      ['Detalle anidado', [0, 89, 136]], ['Capa anónima', [122, 44, 110]], ['Hoja importada', [22, 120, 120]],
      ['Valor restaurado', [89, 130, 10]], ['Variable heredada', [25, 79, 135]], ['Archivo ', [118, 35, 72]],
    ] as const) expect(linea(buscar)?.color, buscar).toEqual(rgb);
    expect(texto.asText().replace(/\s+/g, ' ')).toContain('Archivo del informe');
    expect(texto.asText()).not.toContain('Solo pantalla');
    expect(linea('Variable heredada')!.x - linea('Texto sin sangría')!.x).toBeCloseTo(6 * 72 / 25.4, 1);
    expect(linea('Alineación y fondo')!.x).toBeLessThan(60);
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(fondos).toContainEqual([214, 224, 233]);
    expect(fondos).not.toContainEqual([212, 234, 217]);
  } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
  expect(externas).toEqual([]);
});

test('imprime los márgenes y contadores de página de HTML', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-margenes-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-margenes-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(4);
    for (const [i, romano] of ['IV', 'V', 'VI', 'VII'].entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const [, , ancho, alto] = pagina.getBounds(), margen = 15 * 72 / 25.4;
      const lineas: { texto: string; caja: number[]; color: number[]; tamano: number; base: number }[] = [];
      try {
        texto.walk({
          beginLine: caja => { lineas.push({ texto: '', caja, color: [], tamano: 0, base: 0 }); },
          onChar: (caracter, punto, fuente, tamano, _caja, color) => {
            fuente.destroy();
            const linea = lineas.at(-1)!;
            if (!linea.texto) {
              linea.color = color.map(canal => Math.round(canal * 255));
              linea.tamano = tamano;
              linea.base = punto[1];
            }
            linea.texto += caracter;
          },
        });
        const linea = (valor: string) => {
          const encontrada = lineas.find(l => l.texto.trim() === valor);
          expect(encontrada, `Página ${i + 1}, texto ${valor}: ${texto.asText()}`).toBeDefined();
          return encontrada!;
        };
        expect(texto.asText()).not.toContain('Solo pantalla');
        expect(texto.asText().includes('Contabilidad')).toBe(i === 1 || i === 3);
        expect(texto.asText().includes('Sin movimientos')).toBe(i === 2);
        linea(`Archivo ${'BCD8'[i]} / ${i + 5}`);
        const centro = linea(['Informe mensual', 'Página izquierda', 'Informe mensual', 'Cierre mensual'][i]);
        expect((centro.caja[0] + centro.caja[2]) / 2).toBeCloseTo(ancho / 2, 0);
        const folio = linea(`Folio ${romano}`);
        expect(folio.color).toEqual([103, 44, 76]);
        expect(folio.caja[3]).toBeLessThan(margen);
        expect(folio.caja[2]).toBeCloseTo(ancho - margen, 0);
        const contador = linea(`${i + 4} de 4`);
        expect(contador.tamano).toBeCloseTo(12, 1);
        expect(contador.caja[1]).toBeGreaterThan(alto - margen);
        expect(contador.caja[2]).toBeCloseTo(ancho - margen, 0);
        expect(linea('+').caja[0]).toBeGreaterThan(ancho - margen - 0.1);
        const lateral = linea('L');
        expect(lateral.caja[0]).toBeGreaterThan(0);
        expect(lateral.caja[2]).toBeLessThan(margen);
        expect((lateral.caja[1] + lateral.caja[3]) / 2).toBeCloseTo(alto / 2, 0);
        const cuerpo = ['Apertura del informe', 'Detalle de movimientos', '', 'Cierre del informe'][i];
        if (cuerpo) expect(linea(cuerpo).base).toBeGreaterThan(margen);
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('recupera las cadenas de las secciones para los márgenes de HTML', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-cadenas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-cadenas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(4);
    const esperados = [
      ['A I Actas iniciales', 'A I Actas iniciales', 'A I Actas iniciales', '', '[A] / [A]', 'A'],
      ['B II Balance', 'A I Actas iniciales', 'En línea', '', '[B] / [B]', 'BC'],
      ['En línea', 'En línea', 'En línea', 'En línea', '[C] / [C]', ''],
      ['Final', 'Final', 'Final', '', 'Archivo', ''],
    ];
    for (const [i, [primero, inicio, ultimo, anterior, signos, letra]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const [, , , alto] = pagina.getBounds(), margen = 15 * 72 / 25.4;
      try {
        const cabecera: string[] = [], pie: string[] = [];
        let linea = '', posicion = 0;
        texto.walk({
          beginLine: bbox => { linea = ''; posicion = (bbox[1] + bbox[3]) / 2; },
          onChar: (caracter, _punto, fuente) => { fuente.destroy(); linea += caracter; },
          endLine: () => {
            if (posicion < margen) cabecera.push(linea.trim());
            if (posicion > alto - margen) pie.push(linea.trim());
          },
        });
        expect(cabecera, `Cabecera de la página ${i + 1}`).toEqual([
          `Primero: ${primero}`, `Inicio: ${inicio}`, `Último: ${ultimo}`,
        ]);
        expect(pie, `Pie de la página ${i + 1}`).toEqual([
          `Anterior: ${anterior}`.trim(), `Signos: ${signos}`, `Letra: ${letra} · ${i + 1}/4`.replace('  ', ' '),
        ]);
        expect(texto.asText()).not.toContain('Solo pantalla');
        expect(texto.asText()).not.toContain('oculto');
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('elige la cadena inicial por el orden de las cajas en línea de HTML', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin;
  const externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-cadenas-en-linea-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) await page.locator('label[for="ori-horizontal"]').click();
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-cadenas-en-linea-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const esperados = [
    ['Base', 'Base'], ['Segundo RTL', 'Base'], ['Primero RTL', 'Primero RTL'],
    ['Segundo anidado', 'Primero RTL'], ['Tras caja vacía', 'Segundo anidado'], ['Primero anidado', 'Primero anidado'],
  ];
  try {
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, [asignacion, inicio]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      try {
        const [, , ancho, alto] = pagina.getBounds();
        expect(ancho > alto).toBe(horizontal);
        const margen = 15 * 72 / 25.4, cabecera: string[] = [];
        let linea = '', posicion = 0;
        texto.walk({
          beginLine: bbox => { linea = ''; posicion = (bbox[1] + bbox[3]) / 2; },
          onChar: (caracter, _punto, fuente) => { fuente.destroy(); linea += caracter; },
          endLine: () => { if (posicion < margen) cabecera.push(linea.trim()); },
        });
        expect(cabecera, `Cabecera de la página ${i + 1}`).toEqual([
          `Primero ${asignacion}`, `Inicio ${inicio}`, `Último ${asignacion}`,
        ]);
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('repite las cadenas de bloques fragmentados y conserva el valor al saltar un folio vacío', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-cadenas-fragmentadas-referencia';
  const html = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) {
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  const lineas = Array.from({ length: 110 }, (_, i) => `Registro ${String(i + 1).padStart(3, '0')}`);
  const parrafo = [...lineas], anonimo = [...lineas];
  const enlace = (texto: string) => `<a href="#inicio">${texto}</a>`;
  parrafo[109] = enlace(parrafo[109]);
  anonimo[108] = enlace(anonimo[108]);
  const movimientos = lineas.map((_, i) => `<p>Movimiento ${String(i + 1).padStart(3, '0')}</p>`).join('');
  const caja = /<section id="serie"[\s\S]*?<\/section>/;
  const casos = {
    bloques: html,
    parrafo: html.replace(caja, `<p class="lineas" id="serie" data-seccion="Serie">${parrafo.join('\n')}\n</p>`),
    flotante: html.replace('<section id="serie"', '<aside class="nota" id="serie"').replace('</section>', '</aside>' + movimientos),
    blanco: html.replace('<p>Registro 035</p>', '<p class="derecha">Registro 035</p>'),
    anonimo: html.replace(caja, '<section class="lineas" id="serie" data-seccion="Serie">'
      + `<aside class="nota">Nota auxiliar</aside>${anonimo.join('\n')}</section>`),
  };
  await page.locator('app-file-queue input[type=file]').setInputFiles(Object.entries(casos).map(([variante, contenido]) => ({
    name: `${nombre}-${variante}.html`, mimeType: 'text/html', buffer: Buffer.from(contenido),
  })));
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  for (const variante of Object.keys(casos)) {
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}-${variante}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    const conRevision = variante !== 'parrafo' && variante !== 'anonimo';
    const esperados = [['Base', 'Base', conRevision ? 'Revisión' : 'Serie', '', conRevision ? 'BaseSerieRevisión' : 'BaseSerie']];
    if (variante === 'blanco') esperados.push(['Revisión', 'Revisión', 'Revisión', 'Revisión', '']);
    esperados.push(['Serie', 'Serie', 'Serie', '', 'Serie']);
    if (horizontal) esperados.push(['Serie', 'Serie', 'Serie', '', 'Serie']);
    esperados.push(['Serie', 'Serie', 'Cierre', '', 'SerieCierre'], ['Cierre', 'Cierre', 'Cierre', 'Cierre', '']);
    let cantidades = [52, 54, 4, 0];
    if (horizontal) cantidades = conRevision ? [35, 37, 37, 1, 0] : [35, 37, 36, 2, 0];
    if (variante === 'blanco') cantidades = horizontal ? [34, 0, 37, 37, 2, 0] : [34, 0, 54, 22, 0];
    const registros: string[] = [];
    try {
      expect(documento.countPages(), variante).toBe(esperados.length);
      for (const [i, [primero, inicio, ultimo, excepto, todas]] of esperados.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const [, , , alto] = pagina.getBounds(), margen = 15 * 72 / 25.4;
          const cabecera: string[] = [], cuerpo: string[] = [], pie: string[] = [];
          let linea = '', posicion = 0;
          texto.walk({
            beginLine: bbox => { linea = ''; posicion = (bbox[1] + bbox[3]) / 2; },
            onChar: (caracter, _punto, fuente) => { fuente.destroy(); linea += caracter; },
            endLine: () => (posicion < margen ? cabecera : posicion > alto - margen ? pie : cuerpo).push(linea.trim()),
          });
          expect(cabecera, `${variante}, folio ${i + 1}`).toEqual([`Primero ${primero}`, `Inicio ${inicio}`, `Último ${ultimo}`]);
          expect(pie).toEqual([`Excepto ${excepto}`.trim(), `Asignaciones ${todas}`.trim()]);
          if (variante === 'blanco' && i === 1) expect(cuerpo).toEqual([]);
          const delFolio = cuerpo.filter(linea => linea.startsWith('Registro '));
          expect(delFolio, `${variante}, folio ${i + 1}`).toHaveLength(cantidades[i]);
          registros.push(...delFolio);
          const enlazado = variante === 'anonimo' ? 'Registro 109' : 'Registro 110';
          expect(enlaces.map(l => documento.resolveLinkDestination(l.getURI()).page))
            .toEqual(cuerpo.includes(enlazado) || cuerpo.includes('Tras el salto') ? [0] : []);
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
      expect(registros).toEqual(lineas);
    } finally { documento.destroy(); }
  }
  expect(externas).toEqual([]);
});

test('respeta las viudas y huérfanas de los párrafos HTML antes de paginar la tabla siguiente', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) {
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  const nombre = 'html-parrafos-viudas-referencia';
  const plantilla = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
  const viudas = plantilla.replace('658pt', horizontal ? '428pt' : '658pt');
  const huerfanas = plantilla.replace('658pt', horizontal ? '498pt' : '728pt')
    .replace('orphans: 1; widows: 4', 'orphans: 3; widows: 2');
  const casos = [
    { variante: 'viudas', html: viudas, cantidades: [5, 4] },
    { variante: 'huerfanas', html: huerfanas, cantidades: [0, 9] },
    { variante: 'libre', html: viudas.replace('widows: 4', 'widows: 1'), cantidades: [7, 2] },
  ];
  await page.locator('app-file-queue input[type=file]').setInputFiles(casos.map(({ variante, html }) => ({
    name: `${nombre}-${variante}.html`, mimeType: 'text/html', buffer: Buffer.from(html),
  })));
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  for (const { variante, cantidades } of casos) {
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}-${variante}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    let registro = 1;
    try {
      expect(documento.countPages()).toBe(2);
      for (const [i, cantidad] of cantidades.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const numeros = [...texto.asText().matchAll(/Bloque-(\d{3})/g)].map(m => Number(m[1]));
          expect(numeros, `${variante}, folio ${i + 1}`).toEqual(Array.from({ length: cantidad }, (_, k) => registro + k));
          expect(enlaces.map(l => documento.resolveLinkDestination(l.getURI()).page)).toEqual(Array.from({ length: cantidad }, () => 0));
          if (i === 1) {
            const primero = texto.search(`Bloque-${String(registro).padStart(3, '0')}`, {})[0][0];
            const cabecera = texto.search('Cabecera posterior', {})[0][0];
            expect(Math.abs(cabecera[1] - primero[1] - cantidad * 14)).toBeLessThan(1.5);
            for (const contenido of ['Registro A', 'Registro B', 'Fin del informe']) expect(texto.asText()).toContain(contenido);
          } else {
            expect(texto.asText()).not.toContain('Cabecera posterior');
          }
          registro += cantidad;
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
  }
  expect(externas).toEqual([]);
});

test('rodea flotantes HTML y recupera el ancho completo del párrafo', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-flotantes-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) await page.locator('label[for="ori-horizontal"]').click();
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-flotantes-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const esperados = [['Base', 'Base'], ['Movimientos', 'Base'], ['Inventario', 'Inventario']];
  const margen = 15 * 72 / 25.4;
  const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
  try {
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, [primero, inicio]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const [, , ancho, alto] = pagina.getBounds();
      const enlaces = pagina.getLinks();
      try {
        expect(ancho > alto).toBe(horizontal);
        type Linea = { x: number; y: number; text: string };
        const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
        const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
        expect(lineas.filter(l => l.y < margen).map(l => l.text)).toEqual([`Primero ${primero}`, `Inicio ${inicio}`]);
        const buscar = (valor: string) => lineas.find(linea => linea.text.includes(valor))!;
        if (i === 1) {
          const nota = buscar('Nota derecha'), detalle = buscar('Detalle al lado'), limpio = buscar('Línea que limpia');
          cerca(nota.x, ancho - margen - 78);
          cerca(detalle.x, margen);
          cerca(detalle.y, nota.y);
          cerca(limpio.y - detalle.y, 28);
          expect(enlaces.map(e => e.getURI())).toEqual(['https://ejemplo.es/derecha']);
        }
        if (i === 2) {
          cerca(buscar('Nota izquierda').x, margen);
          const alLado = lineas.filter(linea => Math.abs(linea.x - margen - 124) < 1.5);
          expect(alLado).toHaveLength(4);
          expect(alLado[0].text).toMatch(/^ALFA /);
          cerca(alLado[3].y - alLado[0].y, 42);
          const debajo = lineas.find(linea => linea.y > alLado[3].y + 1)!;
          cerca(debajo.x, margen);
          cerca(debajo.y - alLado[3].y, 14);
          expect(texto.asText().match(/OMEGA/g)).toHaveLength(1);
          expect(new Set(enlaces.filter(e => e.isExternal()).map(e => e.getURI())))
            .toEqual(new Set(['https://ejemplo.es/izquierda', 'https://ejemplo.es/detalle']));
          expect(enlaces.filter(e => !e.isExternal()).map(e => documento.resolveLinkDestination(e.getURI()).page)).toEqual([0]);

          const graficos: m.Rect[] = [];
          const lienzo = new m.Device({
            fillPath: (ruta, _relleno, matriz, espacio, color) => {
              try {
                if (color.map(c => Math.round(c * 255)).join(',') === '41,94,134') graficos.push(limiteTrazado(ruta, matriz));
              } finally { ruta.destroy(); espacio.destroy(); }
            },
          });
          try { pagina.run(lienzo, m.Matrix.identity); lienzo.close(); }
          finally { lienzo.destroy(); }
          expect(graficos).toHaveLength(1);
          const [x0, y0, x1, y1] = graficos[0];
          cerca(x0, margen);
          cerca(x1 - x0, 24);
          cerca(y1 - y0, 12);
        }
      } finally {
        for (const enlace of enlaces) enlace.destroy();
        texto.destroy();
        pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('rodea flotantes HTML simultáneos y amplía el párrafo por etapas', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-flotantes-dobles-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) await page.locator('label[for="ori-horizontal"]').click();
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-flotantes-dobles-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const esperados = [
    ['Base', 'Base', 'Base'], ['Corto primero', 'Corto primero', 'Largo segundo'],
    ['Derecho segundo', 'Largo segundo', 'Derecho segundo'], ['Derecho segundo', 'Derecho segundo', 'Derecho segundo'],
  ];
  const margen = 15 * 72 / 25.4;
  const contenido = buffer.toString().match(/<p>(<strong>ALFA[\s\S]*?OMEGA)<\/p>/)![1].replace(/<[^>]+>|\s+/g, '');
  const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
  try {
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, [primero, inicio, ultimo]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
      try {
        expect(ancho > alto).toBe(horizontal);
        type Linea = { x: number; y: number; text: string; bbox: { x: number; w: number } };
        const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
        const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
        expect(lineas.filter(l => l.y < margen).map(l => l.text)).toEqual([
          `Primero ${primero}`, `Inicio ${inicio}`, `Último ${ultimo}`,
        ]);
        if (i === 0) continue;
        const buscar = (valor: string) => lineas.find(linea => linea.text === valor)!;
        const izquierda = buscar('Nota izquierda'), derecha = buscar('Nota derecha');
        cerca(izquierda.x, margen);
        cerca(derecha.x, ancho - margen - 110);
        cerca(izquierda.y, derecha.y);
        if (i === 3) {
          const inicial = buscar('Línea central inicial.'), siguiente = buscar('Línea central siguiente.');
          const limpia = buscar('Línea después de ambos flotantes.');
          cerca(inicial.x, margen + 114);
          cerca(siguiente.x, margen + 114);
          cerca(limpia.x, margen);
          cerca(limpia.y - inicial.y, 28);
          continue;
        }
        const excluidos = ['Nota izquierda', 'Nota derecha', 'Línea después de ambos flotantes.'];
        const cuerpo = lineas.filter(l => l.y >= margen && !excluidos.includes(l.text)).sort((a, b) => a.y - b.y || a.x - b.x);
        expect(cuerpo.map(l => l.text).join('').replace(/\s+/g, '')).toEqual(contenido);
        for (const [n, linea] of cuerpo.slice(0, 7).entries()) {
          cerca(linea.x, n < (i === 1 ? 6 : 2) ? margen + 114 : margen);
          cerca(linea.y - cuerpo[0].y, 14 * n);
        }
        const extremo = (grupo: Linea[]) => Math.max(...grupo.map(l => l.bbox.x + l.bbox.w));
        expect(extremo(cuerpo.slice(0, 2))).toBeLessThan(ancho - margen - 122 + 1.5);
        expect(extremo(i === 1 ? cuerpo.slice(2, 6) : cuerpo.slice(6))).toBeGreaterThan(ancho - margen - 122 + 5);
        expect(new Set(enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI())))
          .toEqual(new Set(['https://ejemplo.es/derecha', 'https://ejemplo.es/izquierda']));
        expect(new Set(enlaces.filter(enlace => !enlace.isExternal())
          .map(enlace => documento.resolveLinkDestination(enlace.getURI()).page))).toEqual(new Set([0]));
      } finally {
        for (const enlace of enlaces) enlace.destroy();
        texto.destroy();
        pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('rodea flotantes HTML situados en el mismo lado', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-flotantes-mismo-lado-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) {
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-flotantes-mismo-lado-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const margen = 15 * 72 / 25.4;
  const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
  try {
    expect(documento.countPages()).toBe(4);
    for (let i = 0; i < documento.countPages(); i++) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
      try {
        expect(ancho > alto).toBe(horizontal);
        cerca(ancho, horizontal ? 792 : 210 * 72 / 25.4);
        type Linea = { x: number; y: number; text: string; bbox: { x: number; w: number } };
        const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
        const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
        const buscar = (valor: string) => {
          const halladas = lineas.filter(linea => linea.text === valor);
          expect(halladas).toHaveLength(1);
          return halladas[0];
        };
        const exterior = buscar('Nota exterior'), interior = buscar('Nota interior');
        const derecha = i >= 2, borde = derecha ? ancho - margen : margen;
        const extremo = (linea: Linea) => derecha ? linea.bbox.x + linea.bbox.w : linea.x;
        cerca(exterior.y, interior.y);
        cerca(extremo(exterior), borde);
        cerca(extremo(interior), borde + (derecha ? -80 : 80));
        const reservas = i % 2 === 0 ? [192, 192, 80, 80, 0, 0] : [192, 192, 192, 192, 0, 0];
        for (const [n, reserva] of reservas.entries()) {
          const linea = buscar(`Movimiento ${n + 1}`);
          cerca(linea.y, exterior.y + n * 14);
          cerca(extremo(linea), borde + (derecha ? -reserva : reserva));
        }
        expect(new Set(enlaces.map(enlace => enlace.getURI())))
          .toEqual(new Set(['https://ejemplo.es/exterior', 'https://ejemplo.es/interior']));
      } finally {
        for (const enlace of enlaces) enlace.destroy();
        texto.destroy();
        pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('rodea flotantes HTML escalonados desde el inicio de cada nota', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-flotantes-escalonados-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) {
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-flotantes-escalonados-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const margen = 15 * 72 / 25.4;
  const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(2);
  try {
    expect(documento.countPages()).toBe(8);
    for (let i = 0; i < documento.countPages(); i++) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
      try {
        expect(ancho > alto).toBe(horizontal);
        cerca(ancho, horizontal ? 792 : 210 * 72 / 25.4);
        type Linea = { x: number; y: number; text: string; bbox: { x: number; w: number } };
        const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
        const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
        const buscar = (valor: string) => {
          const halladas = lineas.filter(linea => linea.text === valor);
          expect(halladas).toHaveLength(1);
          return halladas[0];
        };
        const primero = [0, 1, 4, 5].includes(i) ? 'izquierda' : 'derecha';
        const segundo = i >= 2 && i <= 5 ? 'izquierda' : 'derecha';
        const lados = ['izquierda', 'derecha'] as const;
        type Lado = typeof lados[number];
        type Reservas = Partial<Record<Lado, number>>;
        const bordes = { izquierda: margen, derecha: ancho - margen }, sentidos = { izquierda: 1, derecha: -1 };
        const extremo = (linea: Linea, lado: Lado) => lado === 'izquierda' ? linea.x : linea.bbox.x + linea.bbox.w;
        const primera = buscar('Nota primera'), segunda = buscar('Nota segunda');
        cerca(segunda.y - primera.y, 28);
        cerca(extremo(primera, primero), bordes[primero]);
        cerca(extremo(segunda, segundo), bordes[segundo] + sentidos[segundo] * (primero === segundo ? 80 : 0));
        const una: Reservas = { [primero]: 80 };
        const dos: Reservas = { ...una, [segundo]: 112 + (una[segundo] ?? 0) };
        const final: Reservas = i % 2 === 0 ? una : { [segundo]: dos[segundo] };
        const etapas: [string, Reservas][] = [
          ['Antes', una], ['Durante', dos], ['Después', final], ['Libre', {}],
        ];
        for (const [n, [nombre, reservas]] of etapas.entries()) {
          for (const [d, lado] of lados.entries()) {
            const linea = buscar(`${nombre} a la ${lado}`);
            cerca(linea.y - primera.y, 28 * n + 14 * d);
            cerca(extremo(linea, lado), bordes[lado] + sentidos[lado] * (reservas[lado] ?? 0));
          }
        }
        expect(new Set(enlaces.map(enlace => enlace.getURI())))
          .toEqual(new Set(['https://ejemplo.es/primera', 'https://ejemplo.es/segunda']));
      } finally {
        for (const enlace of enlaces) enlace.destroy();
        texto.destroy();
        pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('mantiene el texto inicial de flotantes HTML escalonados al pie del folio', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-flotantes-escalonados-salto-referencia.html';
  let html = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
  if (prueba.project.name === 'horizontal') {
    html = html.replace('height: 728pt', 'height: 490pt');
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-flotantes-escalonados-salto-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const margen = 15 * 72 / 25.4;
  const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(2);
  try {
    expect(documento.countPages()).toBe(2);
    for (const [i, esperadas] of [
      ['Inicio del documento', 'Nota primera', 'Texto entre las notas'],
      ['Nota segunda', 'Texto junto a la nota', 'Línea al margen derecho', 'Siguiente línea derecha', 'Fin del documento'],
    ].entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
      try {
        type Linea = { x: number; y: number; text: string; bbox: { x: number; w: number } };
        const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
        const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
        expect(lineas.map(linea => linea.text).sort()).toEqual([...esperadas].sort());
        const buscar = (valor: string) => lineas.find(linea => linea.text === valor)!;
        const nota = buscar(i ? 'Nota segunda' : 'Nota primera');
        const cuerpo = buscar(i ? 'Texto junto a la nota' : 'Texto entre las notas');
        cerca(cuerpo.x, margen + (i ? 0 : 80));
        cerca(cuerpo.y, nota.y);
        if (i === 0) cerca(nota.y - buscar('Inicio del documento').y, ancho > alto ? 490 : 728);
        else {
          expect(nota.y).toBeLessThan(margen + 14);
          const derecha = buscar('Línea al margen derecho').bbox;
          cerca(derecha.x + derecha.w, ancho - margen - 112);
        }
        expect(enlaces).toHaveLength(1);
        expect(documento.resolveLinkDestination(enlaces[0].getURI()).page).toBe(0);
      } finally {
        for (const enlace of enlaces) enlace.destroy();
        texto.destroy();
        pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

for (const paginados of [false, true]) {
  test(`rodea tres o más flotantes HTML ${paginados ? 'entre folios' : 'en el folio'}`, async ({ page, baseURL }, prueba) => {
    const origen = new URL(baseURL!).origin, externas: string[] = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = `html-flotantes-multiples${paginados ? '-paginados' : ''}-referencia`;
    const horizontal = prueba.project.name === 'horizontal';
    let html = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
    if (horizontal) {
      html = html.replace('height: 728pt', 'height: 490pt');
      await page.locator('label[for="ori-horizontal"]').click();
      await page.locator('label[for="tam-carta"]').click();
    }
    await page.locator('app-file-queue input[type=file]').setInputFiles({
      name: nombre + '.html', mimeType: 'text/html', buffer: Buffer.from(html),
    });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    type Linea = { x: number; y: number; text: string; bbox: { x: number; w: number } };
    const margen = 15 * 72 / 25.4, capacidad = horizontal ? 37 : 54;
    const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(2);
    const reservas = [
      [[172, 112], [172, 0], [80, 0], [0, 0]],
      [[172, 112], [172, 112], [172, 0], [0, 0]],
      [[172, 200], [172, 112], [80, 112], [80, 0], [0, 0]],
      [[0, 292], [0, 292], [0, 292], [0, 0]],
    ];
    let inicio = 1;
    try {
      expect(documento.countPages()).toBe(paginados && horizontal ? 6 : 5);
      for (let i = 0; i < documento.countPages(); i++) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
        try {
          expect(ancho > alto).toBe(horizontal);
          const bordeDerecho = ancho - margen;
          const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
          const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
          const buscar = (valor: string) => {
            const halladas = lineas.filter(linea => linea.text === valor);
            expect(halladas).toHaveLength(1);
            return halladas[0];
          };
          const extremo = ({ bbox }: Linea) => bbox.x + bbox.w;
          if (paginados) {
            const destinos = enlaces.map(enlace => documento.resolveLinkDestination(enlace.getURI()).page);
            if (i === 0) {
              expect(lineas.map(l => l.text).sort()).toEqual([
                'Detalle A', 'Inicio de las notas breves', 'Nota breve A', 'Nota breve B',
              ]);
              cerca(buscar('Nota breve B').x, margen + 80);
              expect(destinos).toEqual([0, 0]);
            } else if (i === 1) {
              expect(lineas.map(l => l.text).sort()).toEqual(['Línea al margen derecho', 'Nota breve C', 'Texto junto a la nota']);
              cerca(extremo(buscar('Línea al margen derecho')), bordeDerecho - 112);
              expect(destinos).toEqual([0]);
            } else {
              const cantidad = i === 2 ? 2 : capacidad;
              for (const [etiqueta, total] of [['Nota A', 75], ['Nota B', 45], ['Nota C', 75], ['Nota D', 2], ['Movimiento', 80]] as const) {
                const numeros = [...texto.asText().matchAll(new RegExp(`${etiqueta} (\\d{3})`, 'g'))].map(m => Number(m[1]));
                expect(numeros).toEqual(Array.from({ length: Math.max(0, Math.min(cantidad, total - inicio + 1)) }, (_, n) => inicio + n));
              }
              for (let n = inicio; n < Math.min(inicio + cantidad, 81); n++) {
                const linea = buscar(`Movimiento ${String(n).padStart(3, '0')}`);
                cerca(linea.x, margen + (n <= 45 ? 172 : n <= 75 ? 80 : 0));
              }
              expect(destinos).toEqual(i === 2 ? [4] : []);
              inicio += cantidad;
            }
          } else {
            const notas = i === 3 ? ['c', 'd', 'b'] : i === 2 || i === 4 ? ['a', 'b', 'c', 'd'] : ['a', 'b', 'c'];
            const arriba = buscar(`Nota ${notas[0].toUpperCase()}`).y;
            for (const nota of notas) {
              const linea = buscar(`Nota ${nota.toUpperCase()}`);
              cerca(linea.y, arriba);
              if (i === 3 || nota === 'c' || nota === 'd') cerca(extremo(linea), bordeDerecho - (nota === 'c' ? 0 : nota === 'd' ? 112 : 200));
              else cerca(linea.x, margen + (nota === 'b' ? 80 : 0));
            }
            if (i < reservas.length) {
              for (const [n, [izquierda, derecha]] of reservas[i].entries()) {
                const a = buscar(`Movimiento ${n + 1} A`), b = buscar(`Movimiento ${n + 1} B`);
                cerca(a.x, margen + izquierda);
                cerca(extremo(b), bordeDerecho - derecha);
                cerca(a.y, arriba + 28 * n);
                cerca(b.y, a.y + 14);
              }
            } else {
              for (const [n, izquierda] of [172, 172, 172, 172, 80, 80, 80, 80, 0, 0].entries()) {
                const linea = buscar(`Movimiento ${String(n + 1).padStart(2, '0')}`);
                cerca(linea.x, margen + izquierda);
                cerca(linea.y, arriba + 14 * n);
              }
              notas.push('texto');
            }
            expect(new Set(enlaces.map(enlace => enlace.getURI()))).toEqual(new Set(notas.map(nota => `https://ejemplo.es/${nota}`)));
          }
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

for (const paginados of [false, true]) {
  test(`rodea tres o más flotantes HTML escalonados ${paginados ? 'entre folios' : 'en el folio'}`, async ({ page, baseURL }, prueba) => {
    const origen = new URL(baseURL!).origin, externas: string[] = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = `html-flotantes-tramos${paginados ? '-paginados' : ''}-referencia`;
    const horizontal = prueba.project.name === 'horizontal';
    let html = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
    if (horizontal) {
      html = html.replace('height: 700pt', 'height: 448pt');
      await page.locator('label[for="ori-horizontal"]').click();
      await page.locator('label[for="tam-carta"]').click();
    }
    await page.locator('app-file-queue input[type=file]').setInputFiles({
      name: nombre + '.html', mimeType: 'text/html', buffer: Buffer.from(html),
    });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    type Linea = { x: number; y: number; text: string; bbox: { x: number; w: number } };
    const margen = 15 * 72 / 25.4, cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(2);
    const notas = [
      [['A', false, 0, 0], ['C', true, 0, 28], ['B', false, 80, 56]],
      [['A', true, 0, 0], ['C', false, 0, 28], ['B', true, 80, 56], ['D', false, 112, 84]],
      [['A', false, 0, 0], ['B', false, 80, 14], ['C', true, 0, 70]],
      [['A', false, 0, 0], ['B', false, 80, 14], ['C', true, 0, 98]],
    ] as const;
    const reservas = [
      [[80, 0], [80, 112], [172, 112], [80, 0], [0, 0]],
      [[0, 80], [112, 80], [112, 172], [200, 172], [200, 172], [0, 0]],
      [[172, 0], [172, 0], [172, 112], [0, 112], [0, 0], [0, 0]],
    ];
    const cantidades = horizontal
      ? [[5, 3, 4, 2, 2], [37, 37, 37, 6, 37], [33, 5, 34, 0, 37], [0, 0, 0, 0, 4]]
      : [[4, 2, 3, 1, 0], [54, 43, 54, 7, 54], [17, 0, 18, 0, 26]];
    const indices = [1, 1, 1, 1, 1];
    try {
      expect(documento.countPages()).toBe(paginados ? cantidades.length : notas.length);
      for (let i = 0; i < documento.countPages(); i++) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
        try {
          expect(ancho > alto).toBe(horizontal);
          const bordeDerecho = ancho - margen;
          const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
          const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
          const buscar = (valor: string) => {
            const halladas = lineas.filter(linea => linea.text === valor);
            expect(halladas).toHaveLength(1);
            return halladas[0];
          };
          if (paginados) {
            const comienzo = indices[4];
            for (const [j, etiqueta] of ['Nota A', 'Nota B', 'Nota C', 'Nota D', 'Movimiento'].entries()) {
              const numeros = [...texto.asText().matchAll(new RegExp(`${etiqueta} (\\d{3})`, 'g'))].map(m => Number(m[1]));
              expect(numeros).toEqual(Array.from({ length: cantidades[i][j] }, (_, n) => indices[j] + n));
              indices[j] += cantidades[i][j];
            }
            let arriba: number | undefined;
            for (let n = comienzo; n < indices[4]; n++) {
              const linea = buscar(`Movimiento ${String(n).padStart(3, '0')}`);
              arriba ??= linea.y;
              const reserva = n <= (horizontal ? 44 : 43) ? 172 : n <= (horizontal ? 72 : 71) ? 80 : 0;
              cerca(linea.x, margen + reserva);
              cerca(linea.y, arriba + 14 * (n - comienzo));
            }
            expect(new Set(enlaces.filter(enlace => !enlace.isExternal())
              .map(enlace => documento.resolveLinkDestination(enlace.getURI()).page)))
              .toEqual(new Set(i === 0 ? horizontal ? [0, 2] : [0] : i === 1 && !horizontal ? [2] : []));
            expect(enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI()))
              .toEqual(i === (horizontal ? 2 : 1) ? ['https://ejemplo.es/detalle'] : []);
          } else {
            const arriba = buscar('Nota A').y, extremo = ({ bbox }: Linea) => bbox.x + bbox.w;
            for (const [nombre, derecha, reserva, desfase] of notas[i]) {
              const nota = buscar(`Nota ${nombre}`);
              cerca(nota.y, arriba + desfase);
              cerca(derecha ? extremo(nota) : nota.x, derecha ? bordeDerecho - reserva : margen + reserva);
            }
            const urls = notas[i].map(([n]) => `https://ejemplo.es/${n.toLowerCase()}`);
            if (i < reservas.length) {
              for (const [n, [izquierda, derecha]] of reservas[i].entries()) {
                const a = buscar(`Movimiento ${n + 1} A`), b = buscar(`Movimiento ${n + 1} B`);
                cerca(a.x, margen + izquierda);
                cerca(extremo(b), bordeDerecho - derecha);
                cerca(a.y, arriba + 28 * n + (i === 2 ? 14 : 0));
                cerca(b.y, a.y + 14);
              }
            } else {
              for (let n = 1; n <= 6; n++) {
                const linea = buscar(`Movimiento ${String(n).padStart(2, '0')}`);
                cerca(linea.x, margen + 172);
                cerca(linea.y, arriba + 14 * n);
              }
              urls.push('https://ejemplo.es/texto');
            }
            expect(new Set(enlaces.map(enlace => enlace.getURI()))).toEqual(new Set(urls));
          }
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

for (const paginados of [false, true]) {
  test(`reutiliza el margen de flotantes HTML ${paginados ? 'entre folios' : 'en el folio'}`, async ({ page, baseURL }, prueba) => {
    const origen = new URL(baseURL!).origin, externas: string[] = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = `html-flotantes-relevo${paginados ? '-paginados' : ''}-referencia`;
    const horizontal = prueba.project.name === 'horizontal';
    let html = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
    if (horizontal) {
      if (paginados) html = html.replace('height: 700pt', 'height: 448pt').replace('<body>', '<body class="reflejo">');
      await page.locator('label[for="ori-horizontal"]').click();
      await page.locator('label[for="tam-carta"]').click();
    }
    await page.locator('app-file-queue input[type=file]').setInputFiles({
      name: nombre + '.html', mimeType: 'text/html', buffer: Buffer.from(html),
    });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    const margen = 15 * 72 / 25.4, cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(2);
    const notas = [
      [['A', false, 0, 0], ['C', true, 0, 0], ['B', false, 0, 28]],
      [['A', true, 0, 0], ['C', false, 0, 0], ['B', true, 0, 28], ['D', true, 92, 56]],
      [['A', false, 0, 0], ['C', true, 0, 0], ['B', false, 0, 28], ['D', false, 58, 56]],
      [['A', true, 0, 0], ['C', false, 0, 0], ['B', true, 0, 28], ['E', true, 0, 84]],
      [['A', false, 0, 0], ['B', false, 200, 0], ['C', true, 0, 0], ['E', false, 0, 28], ['D', true, 0, 56]],
    ] as const;
    const reservas = [
      [[80, 112], [80, 112], [80, 112], [0, 112], [0, 0]],
      [[112, 80], [112, 92], [112, 180], [112, 180], [0, 0]],
      [[112, 112], [58, 112], [168, 112], [168, 112], [0, 0]],
      [[112, 80], [112, 80], [112, 0], [112, 80], [0, 0]],
      [[280, 102], [70, 102], [70, 310], [0, 310], [0, 0]],
    ];
    const cantidades = horizontal ? [[3, 5, 3], [37, 37, 37], [35, 33, 37], [0, 0, 3]]
      : [[2, 4, 2], [54, 54, 54], [19, 17, 24]];
    const indices = [1, 1, 1];
    try {
      expect(documento.countPages()).toBe(paginados ? cantidades.length : notas.length);
      for (let i = 0; i < documento.countPages(); i++) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
        try {
          expect(ancho > alto).toBe(horizontal);
          const bordeDerecho = ancho - margen;
          const buscar = (valor: string) => {
            const halladas = texto.search(valor, {});
            expect(halladas).toHaveLength(1);
            const xs = halladas[0].flatMap(q => [q[0], q[2], q[4], q[6]]);
            const ys = halladas[0].flatMap(q => [q[1], q[3], q[5], q[7]]);
            return { izquierda: Math.min(...xs), derecha: Math.max(...xs), arriba: Math.min(...ys) };
          };
          if (paginados) {
            const comienzo = indices[2];
            for (const [j, etiqueta] of ['Nota B', 'Nota C', 'Movimiento'].entries()) {
              const numeros = [...texto.asText().matchAll(new RegExp(`${etiqueta} (\\d{3})`, 'g'))].map(m => Number(m[1]));
              expect(numeros).toEqual(Array.from({ length: cantidades[i][j] }, (_, n) => indices[j] + n));
              indices[j] += cantidades[i][j];
            }
            if (i === 0) {
              const primera = buscar('Nota inicial'), segunda = buscar('Nota B 001');
              cerca(horizontal ? primera.derecha : primera.izquierda, horizontal ? bordeDerecho : margen);
              cerca(horizontal ? segunda.derecha : segunda.izquierda, horizontal ? bordeDerecho : margen);
              cerca(segunda.arriba - primera.arriba, 28);
            }
            let arriba: number | undefined;
            for (let n = comienzo; n < indices[2]; n++) {
              const linea = buscar(`Movimiento ${String(n).padStart(3, '0')}`);
              arriba ??= linea.arriba;
              const reserva = n <= 75 ? horizontal ? 92 : 80 : 0;
              cerca(horizontal ? linea.derecha : linea.izquierda, horizontal ? bordeDerecho - reserva : margen + reserva);
              cerca(linea.arriba, arriba + 14 * (n - comienzo));
            }
            expect(new Set(enlaces.filter(enlace => !enlace.isExternal())
              .map(enlace => documento.resolveLinkDestination(enlace.getURI()).page)))
              .toEqual(new Set(i === 0 ? [0, 2] : []));
            expect(enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI()))
              .toEqual(i === 2 ? ['https://ejemplo.es/detalle'] : []);
          } else {
            const arriba = buscar('Nota A').arriba;
            for (const [letra, derecha, reserva, desfase] of notas[i]) {
              const nota = buscar(`Nota ${letra}`);
              cerca(nota.arriba, arriba + desfase);
              cerca(derecha ? nota.derecha : nota.izquierda, derecha ? bordeDerecho - reserva : margen + reserva);
            }
            for (const [n, [izquierda, derecha]] of reservas[i].entries()) {
              const a = buscar(`Movimiento ${n + 1} A`), b = buscar(`Movimiento ${n + 1} B`);
              cerca(a.izquierda, margen + izquierda);
              cerca(b.derecha, bordeDerecho - derecha);
              cerca(a.arriba, arriba + 28 * n);
              cerca(b.arriba, a.arriba + 14);
            }
            expect(new Set(enlaces.map(enlace => enlace.getURI())))
              .toEqual(new Set(notas[i].map(([letra]) => `https://ejemplo.es/${letra.toLowerCase()}`)));
          }
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

const bordesDeLaNota = [
  ['un punto de solape', 'padding-bottom: 1pt;', 19],
  ['un cuarto de punto de solape', 'padding-bottom: 0.25pt;', 19],
  ['un cuarto de punto de separación', 'margin-bottom: -0.25pt;', 18],
] as const;
for (const [variacion, borde, estrechos] of bordesDeLaNota) {
  test(`reparte el texto HTML antes de empezar otro flotante en el folio siguiente con ${variacion}`, async ({ page, baseURL }, prueba) => {
    const origen = new URL(baseURL!).origin, externas: string[] = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = 'html-flotantes-inicio-paginado-referencia';
    const horizontal = prueba.project.name === 'horizontal';
    let html = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
    html = html.replace('padding-bottom: 1pt;', borde);
    if (horizontal) {
      html = html.replace('height: 728pt', 'height: 490pt');
      await page.locator('label[for="ori-horizontal"]').click();
      await page.locator('label[for="tam-carta"]').click();
    }
    await page.locator('app-file-queue input[type=file]').setInputFiles({
      name: nombre + '.html', mimeType: 'text/html', buffer: Buffer.from(html),
    });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    const margen = 15 * 72 / 25.4, cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(2);
    const cantidades = horizontal ? [[2, 2, 0, 0, 0], [37, 3, 2, 18, 32], [36, 0, 0, 0, 37], [0, 0, 0, 0, 1]]
      : [[2, 2, 0, 0, 0], [54, 3, 2, 18, 49], [19, 0, 0, 0, 21]];
    const indices = [1, 1, 1, 1, 1];
    try {
      expect(documento.countPages()).toBe(cantidades.length);
      for (let i = 0; i < documento.countPages(); i++) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
        try {
          expect(ancho > alto).toBe(horizontal);
          const comienzo = indices[4];
          for (const [j, etiqueta] of ['Nota A', 'Antes de B', 'Antes de C', 'Nota C', 'Movimiento'].entries()) {
            const numeros = [...texto.asText().matchAll(new RegExp(`${etiqueta} (\\d{3})`, 'g'))].map(m => Number(m[1]));
            expect(numeros).toEqual(Array.from({ length: cantidades[i][j] }, (_, n) => indices[j] + n));
            indices[j] += cantidades[i][j];
          }
          const buscar = (valor: string) => {
            const halladas = texto.search(valor, {});
            expect(halladas).toHaveLength(1);
            const xs = halladas[0].flatMap(q => [q[0], q[2], q[4], q[6]]);
            return {
              izquierda: Math.min(...xs), derecha: Math.max(...xs),
              arriba: Math.min(...halladas[0].flatMap(q => [q[1], q[3], q[5], q[7]])),
            };
          };
          expect(texto.search('Nota B', {})).toHaveLength(i === 1 ? 1 : 0);
          if (i === 1) {
            const nota = buscar('Nota B');
            cerca(nota.derecha, ancho - margen);
            cerca(nota.arriba - buscar('Antes de B 005').arriba, 14);
            cerca(nota.arriba, buscar('Antes de C 001').arriba);
          }
          let arriba: number | undefined;
          for (let n = comienzo; n < indices[4]; n++) {
            const linea = buscar(`Movimiento ${String(n).padStart(3, '0')}`);
            arriba ??= linea.arriba;
            cerca(linea.izquierda, margen + (n <= estrechos ? 172 : n <= 68 ? 80 : 0));
            cerca(linea.arriba, arriba + 14 * (n - comienzo));
          }
          expect(new Set(enlaces.filter(enlace => !enlace.isExternal())
            .map(enlace => documento.resolveLinkDestination(enlace.getURI()).page))).toEqual(new Set(i === 1 ? [0, 2] : []));
          expect(enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI()))
            .toEqual(i === (horizontal ? 2 : 1) ? ['https://ejemplo.es/detalle'] : []);
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

test('rodea flotantes HTML con texto y enlaces sin párrafo incluso al cambiar de folio', async ({ page, baseURL }, prueba) => {
  const origen = new URL(baseURL!).origin, externas: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) {
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  const nombre = 'html-flotantes-texto-anonimo-referencia';
  const html = await readFile(new URL(`../../../docs/paridad/${nombre}.html`, import.meta.url), 'utf8');
  const notas = Array.from({ length: 7 }, (_, i) => `<p>Nota ${String(i + 6).padStart(3, '0')}</p>`).join('');
  const movimientos = Array.from({ length: 56 }, (_, i) => `\nMovimiento ${String(i + 9).padStart(3, '0')}`).join('');
  const largo = html.replace('<p id="inicio">', `<p id="inicio" style="height:${horizontal ? 434 : 672}pt">`)
    .replace('</aside>', notas + '</aside>').replace('Movimiento 008<p>', 'Movimiento 008' + movimientos + '<p>');
  await page.locator('app-file-queue input[type=file]').setInputFiles([html, largo].map((buffer, i) => ({
    name: `${nombre}-${i}.html`, mimeType: 'text/html', buffer: Buffer.from(buffer),
  })));
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const margen = 15 * 72 / 25.4, cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
  for (const [j, cantidades] of [[[5, 8]], [[6, 6], [6, horizontal ? 37 : 54], [0, horizontal ? 21 : 4]]].entries()) {
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: `Descargar ${nombre}-${j}.pdf`, exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    const indices = [1, 1];
    try {
      expect(documento.countPages()).toBe(cantidades.length);
      for (const [i, [notasEnPagina, movimientosEnPagina]] of cantidades.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          for (const [k, etiqueta] of ['Nota', 'Movimiento'].entries()) {
            const cantidad = k === 0 ? notasEnPagina : movimientosEnPagina;
            const numeros = [...texto.asText().matchAll(new RegExp(`${etiqueta} (\\d{3})`, 'g'))].map(m => Number(m[1]));
            expect(numeros).toEqual(Array.from({ length: cantidad }, (_, n) => indices[k] + n));
            let arriba: number | undefined;
            for (const numero of numeros) {
              const cajas = texto.search(`${etiqueta} ${String(numero).padStart(3, '0')}`, {})[0];
              const izquierda = Math.min(...cajas.map(caja => caja[0]));
              const y = Math.min(...cajas.map(caja => caja[1]));
              arriba ??= y;
              cerca(y, arriba + 14 * (numero - numeros[0]));
              cerca(izquierda, margen + (k === 1 && numero <= (j === 0 ? 6 : 13) ? 96 : 0));
            }
            indices[k] += cantidad;
          }
          expect(texto.search('Fin del informe', {})).toHaveLength(i === cantidades.length - 1 ? 1 : 0);
          expect(enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI()))
            .toEqual(i === 0 ? ['https://ejemplo.es/detalle'] : []);
          expect(enlaces.filter(enlace => !enlace.isExternal()).map(enlace => documento.resolveLinkDestination(enlace.getURI()).page))
            .toEqual(i === 0 ? [0] : []);
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
  }
  expect(externas).toEqual([]);
});

for (const papel of ['a4', 'carta'] as const) {
  test(`reparte flotantes HTML al cambiar de página en ${papel}`, async ({ page, baseURL }, prueba) => {
    const origen = new URL(baseURL!).origin, externas: string[] = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = 'html-flotantes-salto-referencia.html';
    const plantilla = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
    const horizontal = prueba.project.name === 'horizontal';
    const relleno = papel === 'a4' ? (horizontal ? 34 : 52) : (horizontal ? 35 : 48);
    const lineasPrevias = Array.from({ length: relleno }, (_, i) =>
      `<p>Movimiento previo ${String(i + 1).padStart(2, '0')}.</p>`).join('');
    const html = plantilla.replace(/(<!-- Inicio del relleno -->)[\s\S]*?(<!-- Fin del relleno -->)/, `$1${lineasPrevias}$2`);
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
    if (papel === 'carta') await page.locator('label[for="tam-carta"]').click();
    if (horizontal) await page.locator('label[for="ori-horizontal"]').click();
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-flotantes-salto-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    const esperados = [
      ['Base', 'Base', 'Base'], ['Corto primero', 'Base', 'Corto primero'], ['Largo segundo', 'Largo segundo', 'Largo segundo'],
    ];
    const margen = 15 * 72 / 25.4;
    const medidas = papel === 'a4' ? [210 * 72 / 25.4, 297 * 72 / 25.4] : [612, 792];
    const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
    try {
      expect(documento.countPages()).toBe(esperados.length);
      for (const [i, [primero, inicio, ultimo]] of esperados.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
        try {
          cerca(ancho, medidas[horizontal ? 1 : 0]);
          cerca(alto, medidas[horizontal ? 0 : 1]);
          type Linea = { x: number; y: number; text: string };
          const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
          const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
          expect(lineas.filter(l => l.y < margen).map(l => l.text)).toEqual([
            `Primero ${primero}`, `Inicio ${inicio}`, `Último ${ultimo}`,
          ]);
          if (i === 1) {
            const corto = lineas.filter(l => l.text === 'Nota derecha');
            const previo = lineas.find(l => l.text === `Movimiento previo ${relleno}.`)!;
            expect(corto).toHaveLength(1);
            cerca(corto[0].x, ancho - margen - 110);
            cerca(corto[0].y - previo.y, 14);
            expect(texto.asText()).not.toMatch(/Nota izquierda|ALFA/);
            expect(enlaces.map(enlace => enlace.getURI())).toEqual(['https://ejemplo.es/derecha']);
          }
          if (i === 2) {
            const largo = lineas.filter(l => l.text === 'Nota izquierda'), primero = lineas.find(l => l.text.startsWith('ALFA '))!;
            expect(largo).toHaveLength(1);
            cerca(largo[0].x, margen);
            cerca(primero.x, margen + 114);
            cerca(primero.y, largo[0].y);
            expect(texto.asText()).not.toContain('Nota derecha');
            const cuerpo = html.match(/<p>(<strong>ALFA[\s\S]*?OMEGA)<\/p>/)![1].replace(/<[^>]+>|\s+/g, '');
            expect(texto.asText().match(/ALFA[\s\S]*?OMEGA/)![0].replace(/\s+/g, '')).toEqual(cuerpo);
            expect(enlaces.filter(enlace => enlace.isExternal()).map(enlace => enlace.getURI()))
              .toEqual(['https://ejemplo.es/izquierda']);
            expect(new Set(enlaces.filter(enlace => !enlace.isExternal())
              .map(enlace => documento.resolveLinkDestination(enlace.getURI()).page))).toEqual(new Set([0, 1, 2]));
          }
        } finally {
          for (const enlace of enlaces) enlace.destroy();
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

for (const papel of ['a4', 'carta'] as const) {
  for (const conservaCorto of [true, false]) {
    test(`pagina los flotantes de HTML tras la tabla en ${papel} con ${conservaCorto ? 'espacio' : 'el folio lleno'}`,
      async ({ page, baseURL }, prueba) => {
        const origen = new URL(baseURL!).origin, externas: string[] = [];
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
          externas.push(url.href);
          return route.abort();
        });
        await page.goto('/herramientas/html-a-pdf');
        const nombre = 'html-flotantes-despues-de-tabla-referencia.html';
        const plantilla = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
        const horizontal = prueba.project.name === 'horizontal';
        const opciones = papel === 'a4' ? (horizontal ? [65, 67, 34] : [99, 103, 52])
          : (horizontal ? [67, 70, 35] : [94, 95, 48]);
        const filas = opciones[conservaCorto ? 0 : 1], corte = opciones[2];
        const registros = Array.from({ length: filas }, (_, i) => {
          const etiqueta = `Registro ${String(i + 1).padStart(3, '0')}`;
          const referencia = i === 0 ? `<a href="#registro-final">${etiqueta}</a>` : etiqueta;
          const id = i === filas - 1 ? ' id="registro-final"' : '';
          return `<tr${id}><td>${referencia}</td><td>Movimiento ordinario</td></tr>`;
        }).join('');
        const html = plantilla.replace(/(<!-- Inicio de filas -->)[\s\S]*?(<!-- Fin de filas -->)/, `$1${registros}$2`);
        await page.locator('app-file-queue input[type=file]').setInputFiles({
          name: nombre, mimeType: 'text/html', buffer: Buffer.from(html),
        });
        if (papel === 'carta') await page.locator('label[for="tam-carta"]').click();
        if (horizontal) await page.locator('label[for="ori-horizontal"]').click();
        await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
        const [descarga] = await Promise.all([page.waitForEvent('download'),
          page.getByRole('button', { name: 'Descargar html-flotantes-despues-de-tabla-referencia.pdf', exact: true }).click()]);
        const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
        const base = ['Base', 'Base', 'Base'];
        const esperados = [
          base, base, conservaCorto ? ['Corto primero', 'Base', 'Corto primero'] : base,
          conservaCorto ? ['Largo segundo', 'Largo segundo', 'Largo segundo'] : ['Corto primero', 'Corto primero', 'Largo segundo'],
        ];
        const margen = 15 * 72 / 25.4, folioCorto = conservaCorto ? 2 : 3;
        const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
        try {
          expect(documento.countPages()).toBe(esperados.length);
          for (const [i, [primero, inicio, ultimo]] of esperados.entries()) {
            const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
            const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
            try {
              expect(ancho > alto).toBe(horizontal);
              type Linea = { x: number; y: number; text: string };
              const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
              const lineas = blocks.flatMap(bloque => bloque.lines ?? []), contenido = texto.asText();
              expect(lineas.filter(l => l.y < margen).map(l => l.text)).toEqual([
                `Primero ${primero}`, `Inicio ${inicio}`, `Último ${ultimo}`,
              ]);
              const intervalo = i === 1 ? [1, corte] : i === 2 ? [corte + 1, filas] : [1, 0];
              expect([...contenido.matchAll(/Registro (\d{3})/g)].map(m => Number(m[1]))).toEqual(
                Array.from({ length: intervalo[1] - intervalo[0] + 1 }, (_, n) => intervalo[0] + n),
              );
              for (const texto of ['Cabecera del inventario', 'Subtotal de la tabla']) {
                expect(lineas.filter(l => l.text === texto)).toHaveLength(i === 1 || i === 2 ? 1 : 0);
              }
              const corto = lineas.filter(l => l.text === 'Nota derecha'), largo = lineas.filter(l => l.text === 'Nota izquierda');
              expect(corto).toHaveLength(i === folioCorto ? 1 : 0);
              expect(largo).toHaveLength(i === 3 ? 1 : 0);
              if (i === 1) expect(enlaces.map(enlace => documento.resolveLinkDestination(enlace.getURI()).page)).toEqual([2]);
              if (corto.length) {
                cerca(corto[0].x, ancho - margen - 110);
                const linea = conservaCorto ? lineas.find(l => l.text === 'Subtotal de la tabla')! : largo[0];
                cerca(corto[0].y - linea.y, conservaCorto ? 14 : 0);
                expect(enlaces.some(enlace => enlace.getURI() === 'https://ejemplo.es/derecha')).toBe(true);
              }
              if (largo.length) {
                const alfa = lineas.find(l => l.text.startsWith('ALFA '))!;
                cerca(largo[0].x, margen);
                cerca(alfa.x, margen + 114);
                cerca(alfa.y, largo[0].y);
                const esperado = html.match(/<p>(<strong>ALFA[\s\S]*?OMEGA)<\/p>/)![1].replace(/<[^>]+>|\s+/g, '');
                const real = contenido.replace(/Nota (derecha|izquierda)/g, '').match(/ALFA[\s\S]*?OMEGA/)![0].replace(/\s+/g, '');
                expect(real).toEqual(esperado);
                expect(enlaces.some(enlace => enlace.getURI() === 'https://ejemplo.es/izquierda')).toBe(true);
                const destinos = new Set(enlaces.filter(enlace => !enlace.isExternal())
                  .map(enlace => documento.resolveLinkDestination(enlace.getURI()).page));
                expect(destinos).toEqual(new Set(conservaCorto ? [0, 2, 3] : [0, 3]));
              }
            } finally {
              for (const enlace of enlaces) enlace.destroy();
              texto.destroy();
              pagina.destroy();
            }
          }
        } finally { documento.destroy(); }
        expect(externas).toEqual([]);
      });
  }
}

for (const papel of ['a4', 'carta'] as const) {
  for (const parrafo of [false, true]) {
    test(`fragmenta un flotante HTML desde el primer folio en ${papel} con ${parrafo ? 'un párrafo' : 'bloques'}`,
      async ({ page, baseURL }, prueba) => {
        const origen = new URL(baseURL!).origin, externas: string[] = [];
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
          externas.push(url.href);
          return route.abort();
        });
        await page.goto('/herramientas/html-a-pdf');
        const nombre = 'html-flotante-fragmentado-referencia.html';
        let html = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
        const horizontal = prueba.project.name === 'horizontal';
        const previos = papel === 'a4' ? (horizontal ? 34 : 52) : (horizontal ? 35 : 48);
        const capacidad = papel === 'a4' ? (horizontal ? 36 : 54) : (horizontal ? 37 : 50);
        const editar = (grupo: string, limite: number, id = '') => {
          const patron = new RegExp(`(<!-- Inicio de ${grupo} -->)([\\s\\S]*?)(<!-- Fin de ${grupo} -->)`);
          html = html.replace(patron, (_, inicio, cuerpo, fin) => {
            const lineas = [...cuerpo.matchAll(/<p[^>]*>(.*?)<\/p>/g)].slice(0, limite).map(m => m[1]);
            const bloques = parrafo ? `<p${id}>${lineas.join('<br>')}</p>`
              : lineas.map((linea, i) => `<p${i === 0 ? id : ''}>${linea}</p>`).join('');
            return inicio + bloques + fin;
          });
        };
        editar('anteriores', previos, ' id="inicio"');
        editar('notas', 75);
        editar('movimientos', 70);
        if (parrafo) html = html.replace('<aside id="lateral">', '<aside id="lateral" class="derecha">');
        await page.locator('app-file-queue input[type=file]').setInputFiles({
          name: nombre, mimeType: 'text/html', buffer: Buffer.from(html),
        });
        if (papel === 'carta') await page.locator('label[for="tam-carta"]').click();
        if (horizontal) await page.locator('label[for="ori-horizontal"]').click();
        await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
        const [descarga] = await Promise.all([page.waitForEvent('download'),
          page.getByRole('button', { name: 'Descargar html-flotante-fragmentado-referencia.pdf', exact: true }).click()]);
        const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
        const notas = [2, capacidad];
        if (papel === 'a4' && horizontal) {
          const ultimo = parrafo ? 2 : 1;
          notas.push(75 - 2 - capacidad - ultimo, ultimo);
        } else notas.push(75 - 2 - capacidad);
        const margen = 15 * 72 / 25.4, externos: string[] = [], destinos = new Set<string>();
        const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
        let inicio = 1, paginaNota = 0;
        try {
          expect(documento.countPages()).toBe(notas.length);
          for (const [i, cantidad] of notas.entries()) {
            const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
            const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
            try {
              expect(ancho > alto).toBe(horizontal);
              const contenido = texto.asText();
              expect([...contenido.matchAll(/Nota lateral (\d{3})/g)].map(m => Number(m[1]))).toEqual(
                Array.from({ length: cantidad }, (_, n) => inicio + n),
              );
              const movimientos = Math.max(0, Math.min(71, inicio + cantidad) - inicio);
              expect([...contenido.matchAll(/Movimiento principal (\d{3})/g)].map(m => Number(m[1]))).toEqual(
                Array.from({ length: movimientos }, (_, n) => inicio + n),
              );
              expect(contenido.includes('Final de revisión.')).toBe(i === notas.length - 1);
              if (inicio <= 57 && 57 < inicio + cantidad) paginaNota = i;
              if (i === 0) {
                type Linea = { x: number; y: number; text: string };
                const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
                const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
                const buscar = (valor: string) => lineas.find(linea => linea.text === valor)!;
                const nota = buscar('Nota lateral 001'), previo = buscar(`Texto anterior ${previos}`);
                const movimiento = buscar('Movimiento principal 001');
                cerca(nota.y - previo.y, 14);
                cerca(nota.y, movimiento.y);
                cerca(nota.x, parrafo ? ancho - margen - 122 : margen);
                cerca(movimiento.x, parrafo ? margen : margen + 134);
              }
              for (const enlace of enlaces) {
                if (enlace.isExternal()) externos.push(enlace.getURI());
                else destinos.add(`${i}:${documento.resolveLinkDestination(enlace.getURI()).page}`);
              }
              inicio += cantidad;
            } finally {
              for (const enlace of enlaces) enlace.destroy();
              texto.destroy();
              pagina.destroy();
            }
          }
        } finally { documento.destroy(); }
        expect(destinos).toEqual(new Set(['0:0', `0:${paginaNota}`, `${notas.length - 1}:0`]));
        expect(externos).toEqual(['https://ejemplo.es/detalle']);
        expect(externas).toEqual([]);
      });
  }
}

for (const papel of ['a4', 'carta'] as const) {
  for (const [parrafo, mismoLado] of [[false, false], [true, false], [false, true]]) {
    const contenido = parrafo ? 'párrafos' : mismoLado ? 'bloques al mismo lado' : 'bloques';
    test(`fragmenta dos flotantes HTML simultáneos en ${papel} con ${contenido}`,
      async ({ page, baseURL }, prueba) => {
        const origen = new URL(baseURL!).origin, externas: string[] = [];
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
          externas.push(url.href);
          return route.abort();
        });
        await page.goto('/herramientas/html-a-pdf');
        const nombre = 'html-flotantes-simultaneos-fragmentados-referencia.html';
        let html = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
        const horizontal = prueba.project.name === 'horizontal';
        const [previos, capacidad, izq, der] = papel === 'a4'
          ? (horizontal ? [34, 36, 75, parrafo ? 75 : 45] : [52, 54, parrafo ? 75 : 45, 75])
          : (horizontal ? [35, 37, parrafo ? 75 : 2, 75] : [48, 50, 75, parrafo ? 75 : 45]);
        const editar = (grupo: string, cantidad: number, lineaUnica = false, idInicial = '', idFinal = '') => {
          const patron = new RegExp(`(<!-- Inicio de ${grupo} -->)([\\s\\S]*?)(<!-- Fin de ${grupo} -->)`);
          html = html.replace(patron, (_, inicio, cuerpo, fin) => {
            const lineas = [...cuerpo.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].flatMap((m: RegExpMatchArray) => m[1].split('\n'))
              .slice(0, cantidad);
            if (idFinal) {
              const i = lineas.length - 1;
              for (const [j, linea] of lineas.entries()) lineas[j] = linea.replace(/<\/?span[^>]*>/g, '');
              lineas[i] = `<span id="${idFinal}">${lineas[i]}</span>`;
            }
            const bloques = lineaUnica ? `<p class="lineas">${lineas.join('\n')}</p>`
              : lineas.map((linea, i) => `<p${i === 0 ? idInicial : ''}>${linea}</p>`).join('');
            return inicio + bloques + fin;
          });
        };
        editar('anteriores', previos, false, ' id="inicio"');
        editar('izquierdas', izq, parrafo, '', 'nota-izquierda-final');
        editar('derechas', der, parrafo);
        editar('movimientos', 80, parrafo);
        if (mismoLado) html = html.replace('float: right; width: 99pt; margin-left: 10pt;',
          'float: left; width: 99pt; margin-right: 10pt;');
        await page.locator('app-file-queue input[type=file]').setInputFiles({
          name: nombre, mimeType: 'text/html', buffer: Buffer.from(html),
        });
        if (papel === 'carta') await page.locator('label[for="tam-carta"]').click();
        if (horizontal) await page.locator('label[for="ori-horizontal"]').click();
        await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
        const [descarga] = await Promise.all([page.waitForEvent('download'),
          page.getByRole('button', { name: 'Descargar html-flotantes-simultaneos-fragmentados-referencia.pdf', exact: true }).click()]);
        const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
        const margen = 15 * 72 / 25.4, externos: string[] = [], destinos = new Set<string>();
        const capacidades = [2, capacidad, capacidad, capacidad];
        const laterales = [...capacidades];
        if (horizontal && papel === 'a4' && parrafo) laterales[2]--;
        const paginas = 2 + 2 * capacidad >= 80 ? 3 : 4;
        const paginaFinIzq = laterales.findIndex((_, i) => laterales.slice(0, i + 1).reduce((a, b) => a + b, 0) >= izq);
        const cerca = (real: number, esperado: number) => expect(Math.abs(real - esperado)).toBeLessThan(1.5);
        let inicio = 1, inicioLateral = 1;
        try {
          expect(documento.countPages()).toBe(paginas);
          for (let i = 0; i < paginas; i++) {
            const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
            const enlaces = pagina.getLinks(), [, , ancho, alto] = pagina.getBounds();
            try {
              expect(ancho > alto).toBe(horizontal);
              const contenido = texto.asText();
              for (const [etiqueta, total, desde, cantidad] of [
                ['Nota izquierda', izq, inicioLateral, laterales[i]],
                ['Nota derecha', der, inicioLateral, laterales[i]],
                ['Movimiento principal', 80, inicio, capacidades[i]],
              ] as const) {
                const esperados = Math.max(0, Math.min(total + 1, desde + cantidad) - desde);
                expect([...contenido.matchAll(new RegExp(`${etiqueta} (\\d{3})`, 'g'))].map(m => Number(m[1]))).toEqual(
                  Array.from({ length: esperados }, (_, n) => desde + n),
                );
              }
              type Linea = { x: number; y: number; text: string };
              const { blocks } = JSON.parse(texto.asJSON()) as { blocks: { lines?: Linea[] }[] };
              const lineas = blocks.flatMap(bloque => bloque.lines ?? []);
              const buscar = (valor: string) => lineas.find(linea => linea.text === valor)!;
              if (i === 0) {
                const izquierda = buscar('Nota izquierda 001'), derecha = buscar('Nota derecha 001');
                cerca(izquierda.x, margen);
                cerca(derecha.x, mismoLado ? margen + 124 : ancho - margen - 99);
                cerca(izquierda.y - buscar(`Texto anterior ${String(previos).padStart(3, '0')}`).y, 14);
                cerca(derecha.y, izquierda.y);
              }
              const estrechas = i === paginaFinIzq ? izq - inicioLateral + 1 : i < paginaFinIzq ? capacidades[i] : 0;
              if (mismoLado && inicioLateral <= der) {
                cerca(buscar(`Nota derecha ${String(inicioLateral).padStart(3, '0')}`).x,
                  margen + (inicioLateral <= izq ? 124 : 0));
              }
              for (let n = inicio; n < Math.min(81, inicio + capacidades[i]); n++) {
                const linea = buscar(`Movimiento principal ${String(n).padStart(3, '0')}`);
                const reserva = mismoLado && n <= der ? 109 + (inicioLateral <= izq ? 124 : 0)
                  : n - inicio < estrechas ? 124 : 0;
                cerca(linea.x, margen + reserva);
              }
              expect(contenido.includes('Final de revisión.')).toBe(i === paginas - 1);
              for (const enlace of enlaces) {
                if (enlace.isExternal()) externos.push(enlace.getURI());
                else destinos.add(`${i}:${documento.resolveLinkDestination(enlace.getURI()).page}`);
              }
              inicio += capacidades[i];
              inicioLateral += laterales[i];
            } finally {
              for (const enlace of enlaces) enlace.destroy();
              texto.destroy();
              pagina.destroy();
            }
          }
        } finally { documento.destroy(); }
        expect(destinos).toEqual(new Set(['0:0', `0:${paginaFinIzq}`, `${paginas - 1}:0`]));
        expect(externos).toEqual(['https://ejemplo.es/detalle']);
        expect(externas).toEqual([]);
      });
  }
}

test('compone bloques con texto y SVG en los márgenes de HTML', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-elementos-margen-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-elementos-margen-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(3);
    for (const [i, serie] of ['Norte', 'Norte', 'Sur'].entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const [, , , alto] = pagina.getBounds(), margen = 15 * 72 / 25.4;
      const logos: m.Rect[] = [];
      let imagenes = 0;
      const lienzo = new m.Device({
        fillPath: (ruta, _relleno, matriz, espacio, color) => {
          try {
            if (color.map(c => Math.round(c * 255)).join(',') === '234,176,48') logos.push(limiteTrazado(ruta, matriz));
          } finally { ruta.destroy(); espacio.destroy(); }
        },
        fillImage: imagen => { imagenes++; imagen.destroy(); },
      });
      try {
        const cantidad = i === 1 ? 2 : 1, lineas: { texto: string; y: number; colores: string[] }[] = [];
        texto.walk({
          beginLine: bbox => { lineas.push({ texto: '', y: (bbox[1] + bbox[3]) / 2, colores: [] }); },
          onChar: (caracter, _punto, fuente, _tamano, _caja, color) => {
            fuente.destroy();
            const linea = lineas.at(-1)!;
            linea.texto += caracter;
            linea.colores.push(color.map(c => Math.round(c * 255)).join(','));
          },
        });
        expect(texto.asText()).not.toContain('Firma preliminar');
        expect(texto.asText().includes('Nota visible en el cuerpo.')).toBe(i === 0);
        const avisos = lineas.filter(linea => linea.texto.trim() === 'Solo márgenes');
        expect(avisos).toHaveLength(1);
        expect(avisos[0].y).toBeGreaterThan(alto - margen);
        const cabeceras = lineas.filter(linea => linea.texto.includes(`Serie ${serie}`));
        expect(cabeceras, texto.asText()).toHaveLength(cantidad);
        for (const linea of cabeceras) {
          expect(linea.y).toBeLessThan(margen);
          expect(linea.colores[linea.texto.indexOf(serie)]).toBe('103,44,76');
        }
        const firma = lineas.find(linea => linea.texto.replace(/\s+/g, ' ').trim() ===
          `Firma ${i === 2 ? 'de cierre' : 'aprobada'} · ${i + 1}/3`);
        expect(firma?.y, texto.asText()).toBeGreaterThan(alto - margen);
        const enlaces = pagina.getLinks();
        try {
          expect(enlaces.length).toBeGreaterThanOrEqual(cantidad);
          for (const enlace of enlaces) {
            expect(enlace.getURI()).toBe('https://ejemplo.es/serie');
            expect(enlace.getBounds()[3]).toBeLessThan(margen);
          }
        } finally { for (const enlace of enlaces) enlace.destroy(); }
        pagina.run(lienzo, m.Matrix.identity);
        lienzo.close();
        expect(imagenes).toBe(0);
        expect(logos).toHaveLength(cantidad);
        for (const [x0, y0, x1, y1] of logos) {
          expect(x1 - x0).toBeCloseTo(18, 1);
          expect(y1 - y0).toBeCloseTo(9, 1);
          expect(y0).toBeGreaterThan(0);
          expect(y1).toBeLessThan(margen);
        }
      } finally { lienzo.destroy(); texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('pagina las secciones nombradas de HTML con sus márgenes', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-paginas-nombradas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-paginas-nombradas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const esperados = [
      ['Portada', '', 'Cubierta del documento'],
      ['Cuerpo izquierdo', 'Primera del cuerpo', 'Primer movimiento del informe'],
      ['Cuerpo', 'Segunda del cuerpo', 'Segundo movimiento del informe'],
      ['Informe general', 'Página en blanco', ''],
      ['Anexo', '', 'Inventario del anexo'],
      ['Informe general', '', 'Cláusulas generales del informe'],
      ['Cuerpo', 'Primera del cuerpo', 'Vuelta al cuerpo del informe'],
      ['Cuerpo izquierdo', 'Segunda del cuerpo', 'Último registro consecutivo'],
    ];
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, [titulo, detalle, cuerpo]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const [, , , alto] = pagina.getBounds(), margen = 15 * 72 / 25.4;
      try {
        const cabecera: string[] = [], central: string[] = [], pie: string[] = [];
        let linea = '', posicion = 0, color = '';
        texto.walk({
          beginLine: bbox => { linea = ''; posicion = (bbox[1] + bbox[3]) / 2; },
          onChar: (caracter, _punto, fuente, _tamano, _caja, rgb) => {
            fuente.destroy();
            if (!linea) color = rgb.map(canal => Math.round(canal * 255)).join(',');
            linea += caracter;
          },
          endLine: () => {
            if (linea === 'Cuerpo izquierdo') expect(color).toBe('103,44,76');
            if (posicion < margen) cabecera.push(linea.trim());
            else if (posicion > alto - margen) pie.push(linea.trim());
            else central.push(linea.trim());
          },
        });
        expect(cabecera, `Cabecera de la página ${i + 1}`).toEqual([titulo, detalle].filter(Boolean));
        if (cuerpo) expect(central).toContain(cuerpo);
        else expect(central).toEqual([]);
        const numero = `${i + 1} de ${esperados.length}`;
        expect(pie).toEqual(i === 0 || i === 4 ? ['Archivo', numero] : [numero]);
        expect(central.includes('Nota sin nombre en la misma página')).toBe(i === 4);
        expect(texto.asText()).not.toContain('Bloque descartado');
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('coloca el título superior antes de la tabla paginada de HTML', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tabla-titulo-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tabla-titulo-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    expect(documento.countPages()).toBe(2);
    for (let i = 0; i < 2; i++) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      try {
        const plano = texto.asText();
        const filas = [...plano.matchAll(/Artículo (\d+)/g)].map(movimiento => Number(movimiento[1]));
        expect(filas).toEqual(Array.from({ length: i === 0 ? 24 : 26 }, (_, n) => n + (i === 0 ? 1 : 25)));
        expect(plano.match(/Referencia/g)).toHaveLength(1);
        expect(plano.match(/Subtotal de la página/g)).toHaveLength(1);
        expect(plano.includes('Existencias del almacén')).toBe(i === 0);
        expect(plano.includes('Unidades disponibles al cierre')).toBe(i === 0);
        const enlaces = pagina.getLinks();
        try {
          expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/almacen')).toHaveLength(1);
          if (i === 0) expect(enlaces.some(enlace => !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === 0)).toBe(true);
        } finally { for (const enlace of enlaces) enlace.destroy(); }
        if (i === 0) {
          const lineas: { texto: string; caja: m.Rect; color: string }[] = [];
          texto.walk({
            beginLine: caja => { lineas.push({ texto: '', caja, color: '' }); },
            onChar: (caracter, _punto, fuente, _tamano, _caja, rgb) => {
              fuente.destroy();
              const linea = lineas.at(-1)!;
              if (!linea.texto) linea.color = rgb.map(canal => Math.round(canal * 255)).join(',');
              linea.texto += caracter;
            },
          });
          const titulo = lineas.find(linea => linea.texto === 'Existencias del almacén')!;
          const cabecera = lineas.find(linea => linea.texto === 'Referencia')!;
          expect(titulo.caja[3]).toBeLessThan(cabecera.caja[1]);
          expect(Math.abs(titulo.caja[0] - cabecera.caja[0])).toBeLessThan(1.5);
          expect(titulo.caja[0]).toBeGreaterThan(95);
          expect(titulo.color).toBe('41,94,134');
        }
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

for (const espaciado of [undefined, '2pt', '1pt 2pt']) test(
  `conserva la geometría al partir celdas que abarcan varias filas de HTML${espaciado ? ' con espaciado de ' + espaciado : ''}`,
  async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tabla-celdas-extendidas-referencia.html';
  let html = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
  if (espaciado) {
    html = html.replace('border-collapse: collapse;', `border-collapse: separate; border-spacing: ${espaciado};`);
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tabla-celdas-extendidas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const esperados = espaciado ? [[1, 11], [12, 27], [28, 43], [44, 48], [49, 52]] : [[1, 11], [12, 39], [40, 48], [49, 52]];
    const paso = espaciado ? 28 : 25;
    expect(documento.countPages()).toBe(esperados.length);
    let base: number[] = [];
    let derecha = 0;
    for (const [i, [primera, ultima]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      try {
        const plano = texto.asText().normalize('NFKC');
        const filas = [...plano.matchAll(/Operación (\d+)/g)].map(fila => Number(fila[1]));
        expect(filas).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
        expect(plano.match(/Referencia/g)).toHaveLength(1);
        expect(plano.match(/Subtotal del informe/g)).toHaveLength(1);
        expect(plano.includes('Bloque Norte')).toBe(i === 0);
        expect(plano.includes('Zona compartida')).toBe(i === 0);
        expect(plano.includes('Centro unificado')).toBe(filas.includes(37));
        expect(plano.includes('Estantería común')).toBe(filas.includes(37));
        expect(plano.includes('Área final')).toBe(filas.includes(46));
        const lineas: { texto: string; caja: m.Rect }[] = [];
        texto.walk({
          beginLine: caja => { lineas.push({ texto: '', caja }); },
          onChar: (caracter, _punto, fuente) => { fuente.destroy(); lineas.at(-1)!.texto += caracter; },
        });
        const cajaDe = (valor: string) => {
          const caja = lineas.find(linea => linea.texto.trim() === valor)?.caja;
          expect(caja, `Página ${i + 1}, texto ${valor}`).toBeDefined();
          return caja!;
        };
        const columnas = ['Referencia', 'Área', 'Centro', 'Importe'].map(valor => cajaDe(valor)[0]);
        const actualDerecha = cajaDe(`Total ${primera.toString().padStart(2, '0')}`)[2];
        const alturas = filas.map(fila => cajaDe(`Operación ${String(fila).padStart(2, '0')}`)[1]);
        for (const [j, altura] of alturas.entries()) expect(Math.abs(altura - alturas[0] - j * paso)).toBeLessThan(0.25);
        if (i === 0) { base = columnas; derecha = actualDerecha; }
        columnas.forEach((columna, n) => expect(Math.abs(columna - base[n])).toBeLessThan(1.5));
        expect(Math.abs(actualDerecha - derecha)).toBeLessThan(1.5);
        if (filas.includes(40)) expect(Math.abs(cajaDe('Área 40')[0] - columnas[1])).toBeLessThan(1.5);
        if (filas.includes(49)) expect(Math.abs(cajaDe('Centro 49')[0] - columnas[2])).toBeLessThan(1.5);
        const enlaces = pagina.getLinks();
        try { expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/norte')).toHaveLength(i === 0 ? 1 : 0); }
        finally { enlaces.forEach(enlace => enlace.destroy()); }
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('conserva el fondo de la última fila cubierta por una celda alta en HTML', async ({ page, baseURL }) => {
  const peticiones: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    peticiones.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const html = `<!doctype html><meta charset="utf-8"><style>
    body { font: 10pt/14pt sans-serif; margin: 0; }
    table { border-collapse: separate; border-spacing: 1pt 2pt; table-layout: fixed; width: 100%; }
    td { padding: 5pt 8pt; border: 1pt solid #456; vertical-align: top; background: #baded4; }
    .combinada { background: #f0c279; }
  </style><table><tbody>
    <tr><td class="combinada" rowspan="2" colspan="2">Texto combinado<br>Tramo adicional<br>Nota uno<br>Nota dos<br>Nota tres</td><td>Fila 01</td></tr>
    <tr><td>Fila 02</td></tr><tr><td>Fila 03</td><td>Valor 03</td><td>Detalle 03</td></tr>
  </tbody></table>`;
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'fila-cubierta.html', mimeType: 'text/html', buffer: Buffer.from(html),
  });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar fila-cubierta.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  const pagina = documento.loadPage(0);
  const fondos: { caja: m.Rect; color: string }[] = [];
  const lienzo = new m.Device({ fillPath: (ruta, _regla, matriz, espacio, canales) => {
    try { fondos.push({ caja: limiteTrazado(ruta, matriz), color: canales.map(c => Math.round(c * 255)).join(',') }); }
    finally { ruta.destroy(); espacio.destroy(); }
  } });
  try {
    expect(documento.countPages()).toBe(1);
    const alturas = ['Fila 01', 'Fila 02', 'Fila 03'].map(texto => pagina.search(texto)[0][0][1]);
    expect(alturas[1] - alturas[0]).toBeCloseTo(28, 1);
    expect(alturas[2] - alturas[1]).toBeCloseTo(56, 1);
    pagina.run(lienzo, m.Matrix.identity);
    lienzo.close();
    const fondoCombinado = fondos.find(({ caja: [x0, , x1], color }) => x1 - x0 > 100 && color === '240,194,121');
    const fondoFilaFinal = fondos.find(({ caja: [, y0, , y1], color }) => y1 - y0 > 40 && color === '186,222,212');
    expect(fondoCombinado).toBeDefined();
    expect(fondoFilaFinal).toBeDefined();
    expect(fondoFilaFinal!.caja[3]).toBeCloseTo(fondoCombinado!.caja[3], 1);
  } finally { lienzo.destroy(); pagina.destroy(); documento.destroy(); }
  expect(peticiones).toEqual([]);
});

test('pagina la tabla exterior y conserva los detalles anidados de HTML', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tablas-anidadas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tablas-anidadas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const esperados = [[1, 12], [13, 33], [34, 42]];
    expect(documento.countPages()).toBe(esperados.length);
    let base = 0;
    for (const [i, [primera, ultima]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      try {
        const plano = texto.asText();
        const filas = [...plano.matchAll(/Componente (\d+)/g)].map(fila => Number(fila[1]));
        expect(filas).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
        expect(plano.match(/Referencia exterior/g)).toHaveLength(1);
        expect(plano.match(/Subtotal exterior/g)).toHaveLength(1);
        expect(plano.includes('Título interior norte')).toBe(i === 0);
        expect(plano.includes('Tornillo norte')).toBe(i === 0);
        expect(plano.includes('Título interior sur')).toBe(i === 1);
        expect(plano.includes('Título de tercer nivel')).toBe(i === 1);
        const lineas: { texto: string; caja: m.Rect }[] = [];
        texto.walk({
          beginLine: caja => { lineas.push({ texto: '', caja }); },
          onChar: (caracter, _punto, fuente) => { fuente.destroy(); lineas.at(-1)!.texto += caracter; },
        });
        const cajaDe = (valor: string) => {
          const caja = lineas.find(linea => linea.texto.trim() === valor)?.caja;
          expect(caja, `Página ${i + 1}, texto ${valor}`).toBeDefined();
          return caja!;
        };
        const xDetalle = cajaDe('Descripción exterior')[0];
        if (i === 0) base = xDetalle;
        expect(Math.abs(xDetalle - base)).toBeLessThan(1.5);
        if (i === 0) {
          expect(cajaDe('Título interior norte')[3]).toBeLessThan(cajaDe('Clave norte')[1]);
          expect(cajaDe('Título interior norte')[0]).toBeGreaterThan(xDetalle - 1);
        }
        if (i === 1) {
          expect(cajaDe('Título de tercer nivel')[3]).toBeLessThan(cajaDe('Junta sur')[1]);
          expect(cajaDe('Subtotal sur')[3]).toBeLessThan(cajaDe('Título interior sur')[1]);
        }
        const enlaces = pagina.getLinks();
        try {
          expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/inventario')).toHaveLength(1);
          if (i === 0) {
            expect(enlaces.some(enlace => enlace.getURI() === 'https://ejemplo.es/norte')).toBe(true);
            expect(enlaces.some(enlace => !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === 0)).toBe(true);
          }
          if (i === 1) expect(enlaces.some(enlace => enlace.getURI() === 'https://ejemplo.es/sur')).toBe(true);
        } finally { enlaces.forEach(enlace => enlace.destroy()); }
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('repite ambas cabeceras al partir una tabla interior de HTML', async ({ page, baseURL }, prueba) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tabla-interior-paginada-referencia.html';
  const html = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
  const separado = html.replace('border-collapse: collapse;', 'border-collapse: separate; border-spacing: 1pt;')
    .replace('border: 1pt solid #456', 'border: 0');
  const horizontal = prueba.project.name === 'horizontal';
  if (horizontal) {
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  const casos: { variante: string; html: string; cortes: number[]; pie: number[]; distanciaFinal?: number;
    ejes?: [number, number]; colores?: boolean; bloques?: boolean }[] = [
    { variante: 'normal', html, cortes: horizontal ? [15, 31, 47, 60] : [24, 50, 60], pie: [25.5, 25.5, 25.5] },
  ];
  if (horizontal) casos.push(
    { variante: 'sin-borde', html: html.replace('padding: 5pt 8pt; border: 1pt solid #456', 'padding: 5.5pt 8pt; border: 0'),
      cortes: [15, 32, 49, 60], pie: [25, 25, 25] },
    { variante: 'dos-puntos', html: html.replace('padding: 5pt 8pt; border: 1pt solid #456', 'padding: 4.5pt 8pt; border: 2pt solid #456'),
      cortes: [15, 31, 47, 60], pie: [26, 26, 26] },
    { variante: 'separado', html: separado, cortes: [15, 32, 49, 60], pie: [26, 25, 25], distanciaFinal: 381 },
    { variante: 'separado-medio-punto', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 0.5pt;'),
      cortes: [15, 32, 49, 60], pie: [25, 24.5, 24.5] },
    { variante: 'separado-dos-puntos', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 2pt;'),
      cortes: [14, 30, 46, 60], pie: [28, 26, 26], distanciaFinal: 475 },
    { variante: 'separado-con-marco', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 1pt; border: 0.5pt solid #456;'),
      cortes: [15, 32, 49, 60], pie: [26.5, 25.5, 25.5], distanciaFinal: 382 },
    { variante: 'separado-con-marco-un-punto', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 1pt; border: 1pt solid #456;'),
      cortes: [15, 31, 47, 60], pie: [27, 26, 26], distanciaFinal: 433 },
    { variante: 'espaciado-vertical', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 0 1pt;'),
      ejes: [0, 1], cortes: [15, 32, 49, 60], pie: [26, 25, 25] },
    { variante: 'espaciado-horizontal', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 1pt 0;'),
      ejes: [1, 0], cortes: [16, 33, 50, 60], pie: [24, 24, 24] },
    { variante: 'dos-ejes', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 2pt 1pt;'),
      ejes: [2, 1], cortes: [15, 32, 49, 60], pie: [26, 25, 25] },
    { variante: 'selectores-con-espaciado', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 1pt 2pt;')
        .replace('</style>', `tbody tr:nth-child(even) > td:first-child { color: #a64b37; }
          tbody tr:nth-child(odd) > td:first-child { color: #126935; } tr.oculta { display:none; }</style>`)
        .replace('<tr><td>Registro 03', '<tr class="oculta"><td>Fila oculta</td><td>6</td></tr><tr><td>Registro 03'),
      ejes: [1, 2], colores: true, cortes: [14, 30, 46, 60], pie: [28, 26, 26] },
    { variante: 'espaciado-con-bloques', html: separado.replace('border-spacing: 1pt;', 'border-spacing: 1pt 2pt;')
        .replace('<body>', '<body><div style="height:25pt">Inicio antes de la tabla</div>')
        .replace('</body>', '<div style="height:38pt">Cierre tras la tabla</div></body>'),
      bloques: true, cortes: [13, 29, 45, 60, 60], pie: [53, 26, 26, 51.961], distanciaFinal: 52 },
  );
  await page.locator('app-file-queue input[type=file]').setInputFiles(casos.map(caso => ({
    name: `${caso.variante}-${nombre}`, mimeType: 'text/html', buffer: Buffer.from(caso.html),
  })));
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const normal = `normal-${nombre.replace(/\.html$/, '.pdf')}`;
  const [descarga] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', {
    name: horizontal ? 'Descargar todo en un ZIP' : `Descargar ${normal}`, exact: true,
  }).click()]);
  const bytes = Uint8Array.from(await readFile((await descarga.path())!));
  const pdfs = horizontal ? unzipSync(bytes) : { [normal]: bytes };
  for (const { variante, cortes, pie, distanciaFinal, ejes, colores, bloques } of casos) {
    const pdf = pdfs[`${variante}-${nombre.replace(/\.html$/, '.pdf')}`];
    expect(pdf, variante).toBeDefined();
    const documento = new m.PDFDocument(pdf);
    try {
      expect(documento.countPages(), variante).toBe(cortes.length);
      for (const [i, ultima] of cortes.entries()) {
        const primera = i ? cortes[i - 1] + 1 : 1;
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        try {
          const plano = texto.asText();
          const filas = [...plano.matchAll(/Registro (\d+)/g)].map(fila => Number(fila[1]));
          expect(filas, `${variante}, folio ${i + 1}`).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
          const lineas = plano.split('\n').map(linea => linea.trim());
          for (const marca of ['Cabecera general', 'Subtotal general']) {
            expect(lineas.filter(linea => linea === marca), plano).toHaveLength(1);
          }
          for (const marca of ['Detalle', 'Subtotal del detalle']) {
            expect(lineas.filter(linea => linea === marca), plano).toHaveLength(filas.length ? 1 : 0);
          }
          expect(plano.includes('Título del detalle')).toBe(i === 0);
          expect(plano.includes('Entrada previa')).toBe(i === 0);
          expect(plano.includes('Grupo del inventario')).toBe(i === 0);
          expect(plano.includes('Entrada posterior')).toBe(i === cortes.length - 1);
          if (bloques) {
            expect(plano.includes('Inicio antes de la tabla')).toBe(i === 0);
            expect(plano.includes('Cierre tras la tabla')).toBe(i === cortes.length - 1);
          }
          if (ejes) {
            const [horizontal, vertical] = ejes;
            const izquierda = texto.search('Cabecera general', {})[0][0][0];
            const primeraBase = texto.search(`Registro ${String(primera).padStart(2, '0')}`, {})[0][0][1];
            const segundaBase = texto.search(`Registro ${String(primera + 1).padStart(2, '0')}`, {})[0][0][1];
            expect(Math.abs(izquierda - (15 * 72 / 25.4 + 8 + horizontal))).toBeLessThan(0.25);
            expect(Math.abs(segundaBase - primeraBase - (24 + vertical))).toBeLessThan(0.25);
          }
          if (colores) {
            expect(plano).not.toContain('Fila oculta');
            const renglones: { linea: string; rgb: number[] }[] = [];
            texto.walk({
              beginLine: () => { renglones.push({ linea: '', rgb: [] }); },
              onChar: (caracter, _punto, fuente, _tamano, _caja, color) => {
                fuente.destroy();
                const renglon = renglones.at(-1)!;
                if (!renglon.linea) renglon.rgb = color.map(canal => Math.round(canal * 255));
                renglon.linea += caracter;
              },
            });
            const visibles = renglones.filter(renglon => renglon.linea.startsWith('Registro '));
            expect(visibles.map(renglon => renglon.rgb)).toEqual(filas.map(fila => {
              const original = fila >= 3 ? fila + 1 : fila;
              return original % 2 ? [18, 105, 53] : [166, 75, 55];
            }));
          }
          if (i < cortes.length - 1) {
            const abajo = texto.search('Subtotal general', {})[0][0][1];
            const arriba = texto.search('Cabecera general', {})[0][0][1];
            const altoUtil = pagina.getBounds()[3] - 30 * 72 / 25.4;
            expect(Math.abs(abajo - arriba - (altoUtil - pie[i]))).toBeLessThan(1.5);
          } else if (distanciaFinal !== undefined) {
            const abajo = texto.search('Subtotal general', {})[0][0][1];
            const arriba = texto.search('Cabecera general', {})[0][0][1];
            expect(Math.abs(abajo - arriba - distanciaFinal)).toBeLessThan(1);
          }
          const enlaces = pagina.getLinks();
          try {
            expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/inventario')).toHaveLength(1);
            expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/detalle')).toHaveLength(filas.length ? 1 : 0);
            if (i === 0) expect(enlaces.some(enlace => !enlace.isExternal()
              && documento.resolveLinkDestination(enlace).page === cortes.findIndex(corte => corte >= 56))).toBe(true);
          } finally { enlaces.forEach(enlace => enlace.destroy()); }
        } finally { texto.destroy(); pagina.destroy(); }
      }
    } finally { documento.destroy(); }
  }
  expect(externas).toEqual([]);
});

test('pagina de forma independiente las tablas interiores de una misma fila', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tablas-paralelas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tablas-paralelas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const esperados = [[[1, 11], [1, 20]], [[12, 37], [21, 27]], [[38, 60], [0, -1]]];
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, cortes] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      try {
        const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
        const enlaces = pagina.getLinks();
        try {
          for (const [j, [primera, ultima]] of cortes.entries()) {
            const lado = j === 0 ? 'A' : 'B';
            const registros = [...plano.matchAll(new RegExp(`\\b${lado}-(\\d+)`, 'g'))].map(fila => Number(fila[1]));
            expect(registros, `Página ${i + 1}, tabla ${lado}`).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
            const repeticiones = registros.length ? 1 : 0;
            expect(lineas.filter(linea => linea === `Cabecera ${lado}`)).toHaveLength(repeticiones);
            expect(lineas.filter(linea => linea === `Subtotal ${lado}`)).toHaveLength(repeticiones);
            expect(lineas.includes(`Título ${lado}`)).toBe(i === 0);
            expect(enlaces.filter(enlace => enlace.getURI() === `https://ejemplo.es/lote-${lado.toLowerCase()}`)).toHaveLength(repeticiones);
          }
          if (i === 0) expect(enlaces.some(enlace => !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === 1)).toBe(true);
        } finally { enlaces.forEach(enlace => enlace.destroy()); }
        for (const marca of ['Cabecera general', 'Subtotal general']) expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
        expect(lineas.includes('Entrada anterior')).toBe(i === 0);
        expect(lineas.includes('Entrada posterior')).toBe(i === 2);
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('pagina tablas sucesivas dentro de una misma celda', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tablas-sucesivas-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tablas-sucesivas-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const esperados = [[[1, 24], [0, -1], [1, 20]], [[25, 42], [1, 5], [21, 30]],
      [[0, -1], [6, 29], [0, -1]], [[0, -1], [30, 30], [0, -1]]];
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, cortes] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const enlaces = pagina.getLinks();
      try {
        const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
        for (const [j, [primera, ultima]] of cortes.entries()) {
          const letra = 'ABC'[j];
          const registros = [...plano.matchAll(new RegExp(`\\b${letra}-(\\d+)`, 'g'))].map(fila => Number(fila[1]));
          expect(registros, `Página ${i + 1}, tabla ${letra}`).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
          const repeticiones = registros.length ? 1 : 0;
          expect(lineas.filter(linea => linea === `Cabecera ${letra}`)).toHaveLength(repeticiones);
          expect(lineas.filter(linea => linea === `Subtotal ${letra}`)).toHaveLength(repeticiones);
          expect(lineas.includes(`Título ${letra}`)).toBe(i === (letra === 'B' ? 3 : 0));
          expect(enlaces.filter(enlace => enlace.getURI() === `https://ejemplo.es/lote-${letra.toLowerCase()}`)).toHaveLength(repeticiones);
        }
        for (const marca of ['Cabecera general', 'Subtotal general']) expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
        expect(lineas.filter(linea => linea === 'Importe agrupado')).toHaveLength(i === 0 ? 1 : 0);
        expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/agrupado')).toHaveLength(i === 0 ? 1 : 0);
        expect(lineas.includes('Entrada anterior')).toBe(i === 0);
        expect(lineas.includes('Entrada posterior')).toBe(i === 3);
        if (i === 0) expect(enlaces.some(enlace => !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === 3)).toBe(true);
        if (i === 1) {
          expect(pagina.search('Subtotal A')[0][0][5]).toBeLessThan(pagina.search('Cabecera B')[0][0][1]);
          expect(pagina.search('Cabecera A')[0][0][2]).toBeLessThan(pagina.search('Cabecera C')[0][0][0]);
          expect(pagina.search('A-25')[0][0][0]).toBeCloseTo(pagina.search('A-29')[0][0][0], 0);
        }
        if (i === 3) expect(pagina.search('Subtotal B')[0][0][5]).toBeLessThan(pagina.search('Título B')[0][0][1]);
      } finally {
        enlaces.forEach(enlace => enlace.destroy());
        texto.destroy();
        pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

for (const espaciadoIndependiente of [false, true]) test(
  `pagina el detalle con celdas exteriores extendidas${espaciadoIndependiente ? ' y espaciado independiente' : ''}`,
  async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tabla-extension-exterior-referencia.html';
  let html = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
  if (espaciadoIndependiente) {
    html = html.replace('border-collapse: collapse;', 'border-collapse: separate; border-spacing: 1pt 2pt;');
    await page.locator('label[for="ori-horizontal"]').click();
    await page.locator('label[for="tam-carta"]').click();
  }
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tabla-extension-exterior-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const esperados = espaciadoIndependiente ? [[1, 12], [13, 26], [27, 40], [41, 54], [55, 60]] : [[1, 24], [25, 50], [51, 60]];
    const ultimo = esperados.length - 1;
    const columnas: number[] = [];
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, [primera, ultima]] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const enlaces = pagina.getLinks();
      try {
        const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
        const registros = [...plano.matchAll(/\bRegistro (\d+)/g)].map(fila => Number(fila[1]));
        expect(registros).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
        for (const marca of ['Cabecera general', 'Detalle', 'Subtotal del detalle', 'Subtotal general']) {
          expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
        }
        for (const marca of ['Grupo central', 'Control agrupado', 'Título del detalle', 'Entrada previa']) {
          expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 0 ? 1 : 0);
        }
        for (const marca of ['Revisión del detalle', 'Entrada posterior', 'Cierre del inventario', 'Otro grupo']) {
          expect(lineas.filter(linea => linea === marca)).toHaveLength(i === ultimo ? 1 : 0);
        }
        for (const ruta of ['inventario', 'detalle', 'almacen', 'control']) {
          expect(enlaces.filter(enlace => enlace.getURI() === `https://ejemplo.es/${ruta}`))
            .toHaveLength(ruta === 'inventario' || ruta === 'detalle' || i === 0 ? 1 : 0);
        }
        if (i === 0) expect(enlaces.some(enlace => !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === ultimo)).toBe(true);
        columnas.push(pagina.search(`Registro ${String(primera).padStart(2, '0')}`)[0][0][0]);
        if (i === ultimo) {
          const xEntrada = pagina.search('Entrada posterior')[0][0][0];
          expect(pagina.search('Otro grupo')[0][0][0]).toBeLessThan(xEntrada);
          expect(xEntrada).toBeLessThan(columnas[i]);
        }
      } finally {
        enlaces.forEach(enlace => enlace.destroy());
        texto.destroy();
        pagina.destroy();
      }
    }
    expect(Math.max(...columnas) - Math.min(...columnas)).toBeLessThan(1);
    expect(Math.abs(columnas[0] - (espaciadoIndependiente ? 285.52 : 280.5))).toBeLessThan(1.5);
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

test('pagina texto y tablas en la misma celda', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const nombre = 'html-tablas-contenido-mixto-referencia.html';
  const buffer = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url));
  await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar html-tablas-contenido-mixto-referencia.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const esperados = [[[1, 22], [0, -1], [1, 20]], [[23, 42], [1, 2], [21, 30]],
      [[0, -1], [3, 26], [0, -1]], [[0, -1], [27, 30], [0, -1]]];
    const bloques = [['Contexto del inventario', 'Inicio de la revisión', 'Columna de contraste'],
      ['Paso al segundo lote', 'Nota de contraste', 'Fin del contraste'], [],
      ['Validación del segundo lote', 'Volver a la nota', 'Entrada posterior']];
    expect(documento.countPages()).toBe(esperados.length);
    for (const [i, cortes] of esperados.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
      const enlaces = pagina.getLinks();
      try {
        const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
        for (const [j, [primera, ultima]] of cortes.entries()) {
          const letra = 'ABC'[j];
          const registros = [...plano.matchAll(new RegExp(`\\b${letra}-(\\d+)`, 'g'))].map(fila => Number(fila[1]));
          expect(registros, `Página ${i + 1}, tabla ${letra}`).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
          for (const marca of [`Cabecera ${letra}`, `Subtotal ${letra}`]) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(registros.length ? 1 : 0);
          }
        }
        for (const [j, grupo] of bloques.entries()) {
          for (const bloque of grupo) expect(plano.split(bloque)).toHaveLength(i === j ? 2 : 1);
        }
        for (const marca of ['Cabecera general', 'Subtotal general']) expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
        expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/contexto')).toHaveLength(i === 0 ? 1 : 0);
        expect(lineas.filter(linea => linea === 'Importe agrupado')).toHaveLength(i === 0 ? 1 : 0);
        expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/agrupado')).toHaveLength(i === 0 ? 1 : 0);
        const enlaceAPagina = (destino: number) => enlaces.some(enlace =>
          !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === destino);
        const comprobarOrden = (anterior: string, siguiente: string) =>
          expect(pagina.search(anterior)[0][0][5]).toBeLessThan(pagina.search(siguiente)[0][0][1]);
        if (i === 0) {
          expect(enlaceAPagina(3)).toBe(true);
          comprobarOrden('Inicio de la revisión', 'Título A');
        }
        if (i === 1) {
          comprobarOrden('Subtotal A', 'Paso al segundo lote');
          comprobarOrden('Nota de contraste', 'Cabecera B');
          comprobarOrden('Subtotal C', 'Fin del contraste');
        }
        if (i === 3) {
          expect(enlaceAPagina(1)).toBe(true);
          comprobarOrden('Título B', 'Validación del segundo lote');
        }
      } finally {
        enlaces.forEach(enlace => enlace.destroy());
        texto.destroy();
        pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

for (const registrosC of [30, 45]) {
  test(`pagina las tablas alojadas en celdas extendidas con ${registrosC} registros de contraste`, async ({ page, baseURL }) => {
    const externas: string[] = [];
    const origen = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = 'html-tablas-en-celdas-extendidas-referencia.html';
    const html = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
    const ultimo = '<tr><td>C-30</td><td>60</td></tr>';
    const adicionales = Array.from({ length: registrosC - 30 }, (_, j) => {
      const registro = j + 31;
      return `<tr><td>C-${registro}</td><td>${2 * registro}</td></tr>`;
    }).join('\n');
    const buffer = Buffer.from(html.replace(ultimo, ultimo + adicionales));
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-tablas-en-celdas-extendidas-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const esperados = [[[1, 24], [1, 20]], [[25, 50], [21, Math.min(42, registrosC)]], [[51, 60], [43, registrosC]]];
      const columnas: number[][] = [[], []];
      expect(documento.countPages()).toBe(esperados.length);
      for (const [i, cortes] of esperados.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
          for (const [j, [primera, ultima]] of cortes.entries()) {
            const prefijo = ['Registro ', 'C-'][j];
            const registros = [...plano.matchAll(new RegExp(`\\b${prefijo}(\\d+)`, 'g'))].map(fila => Number(fila[1]));
            expect(registros, `Página ${i + 1}, tabla ${prefijo}`).toEqual(Array.from({ length: ultima - primera + 1 }, (_, n) => primera + n));
            const marcas = j === 0 ? ['Detalle', 'Subtotal del detalle'] : ['Datos C', 'Subtotal C'];
            for (const marca of marcas) expect(lineas.filter(linea => linea === marca)).toHaveLength(registros.length ? 1 : 0);
            if (registros.length) columnas[j].push(pagina.search(`${prefijo}${String(primera).padStart(2, '0')}`)[0][0][0]);
          }
          for (const marca of ['Cabecera general', 'Subtotal general']) expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
          for (const marca of ['Grupo base', 'Alta del grupo', 'Título del detalle', 'Título C', 'Control inicial']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 0 ? 1 : 0);
          }
          for (const marca of ['Control posterior', 'Cierre de C', 'Control final', 'Otro grupo', 'Entrada posterior']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 2 ? 1 : 0);
          }
          const repetidos = { inventario: 1, detalle: 1, 'lote-c': Number(i < 2 || registrosC > 42), grupo: Number(i === 0) };
          for (const [ruta, cantidad] of Object.entries(repetidos)) {
            expect(enlaces.filter(enlace => enlace.getURI() === `https://ejemplo.es/${ruta}`)).toHaveLength(cantidad);
          }
          const enlaceAPagina = (destino: number) => enlaces.some(enlace =>
            !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === destino);
          if (i === 0) expect(enlaceAPagina(2)).toBe(true);
          if (i === 2) {
            expect(enlaceAPagina(0)).toBe(true);
            const yDetalle = pagina.search('Registro 51')[0][0][1];
            const yControl = pagina.search('Control posterior')[0][0][1];
            const yCierre = pagina.search('Cierre de C')[0][0][1];
            expect(Math.abs(yDetalle - yControl - 20)).toBeLessThan(2);
            if (registrosC > 42) expect(pagina.search('Subtotal C')[0][0][5]).toBeLessThan(yCierre);
            else expect(Math.abs(yCierre - yDetalle - 5)).toBeLessThan(2);
            expect(pagina.search('Control posterior')[0][0][5]).toBeLessThan(pagina.search('Control final')[0][0][1]);
            expect(pagina.search('Control final')[0][0][5]).toBeLessThan(pagina.search('Entrada posterior')[0][0][1]);
            expect(pagina.search('Cierre de C')[0][0][0]).toBeLessThan(pagina.search('Control final')[0][0][0]);
            expect(pagina.search('Otro grupo')[0][0][0]).toBeLessThan(pagina.search('Entrada posterior')[0][0][0]);
          }
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          texto.destroy();
          pagina.destroy();
        }
      }
      for (const posiciones of columnas) expect(Math.max(...posiciones) - Math.min(...posiciones)).toBeLessThan(1);
      expect(columnas[0][0]).toBeLessThan(columnas[1][0]);
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

for (const extensionExterior of [false, true]) {
  test(`pagina el detalle en una celda intermedia extendida ${extensionExterior ? 'y otra exterior' : 'en tres niveles'}`, async ({ page, baseURL }) => {
    const externas: string[] = [];
    const origen = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = 'html-rowspan-intermedio-referencia.html';
    const original = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
    const html = extensionExterior ? original.replace('<td>\n          <table class="intermedia">', '<td rowspan="3">\n          <table class="intermedia">')
      .replace('      <tr><td>Entrada posterior', '      <tr><td>Seguimiento</td></tr>\n'
        + '      <tr><td><a href="https://ejemplo.es/cotejo">Cotejar</a></td></tr>\n      <tr><td>Entrada posterior') : original;
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-rowspan-intermedio-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const cortes = [[1, 11], [12, 35], [36, 59], [60, 60]];
      const columna: number[] = [];
      expect(documento.countPages()).toBe(cortes.length);
      for (const [i, [primera, ultima]] of cortes.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
          const registros = [...plano.matchAll(/\bMov (\d+)/g)].map(fila => Number(fila[1]));
          expect(registros).toEqual(Array.from({ length: ultima - primera + 1 }, (_, j) => primera + j));
          const posicion = (marca: string) => pagina.search(marca)[0][0];
          const movimiento = posicion(`Mov ${String(primera).padStart(2, '0')}`);
          columna.push(movimiento[0]);
          for (const marca of ['Cabecera general', 'Subtotal general', 'Cabecera intermedia', 'Subtotal intermedio', 'Datos', 'Subtotal del detalle']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
          }
          for (const marca of ['Título intermedio', 'Antes del detalle', 'Alta']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 0 ? 1 : 0);
          }
          for (const marca of ['Título del detalle', 'Después del detalle', 'Revisión', 'Validar', 'Entrada posterior']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 3 ? 1 : 0);
          }
          for (const marca of ['Seguimiento', 'Cotejar']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(extensionExterior && i === 3 ? 1 : 0);
          }
          const repeticiones = { inventario: 1, intermedia: 1, detalle: 1, grupo: Number(i === 0), control: Number(i === 3),
            cotejo: Number(extensionExterior && i === 3) };
          for (const [ruta, cantidad] of Object.entries(repeticiones)) {
            expect(enlaces.filter(enlace => enlace.getURI() === `https://ejemplo.es/${ruta}`)).toHaveLength(cantidad);
          }
          if (i === 0 || i === 3) expect(enlaces.some(enlace =>
            !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === (i === 0 ? 2 : 0))).toBe(true);
          if (i === 3) {
            const revision = posicion('Revisión'), validar = posicion('Validar');
            expect(Math.abs(movimiento[1] - revision[1] - 20)).toBeLessThan(3);
            expect(Math.abs(validar[1] - movimiento[1] - 5)).toBeLessThan(3);
            expect(movimiento[2]).toBeLessThan(revision[0]);
            expect(Math.abs(revision[0] - validar[0])).toBeLessThan(1);
            const separacion = posicion('Entrada posterior')[1] - posicion('Después del detalle')[1];
            expect(separacion).toBeGreaterThanOrEqual(50);
            expect(separacion).toBeLessThanOrEqual(57);
            if (extensionExterior) {
              const seguimiento = posicion('Seguimiento'), cotejar = posicion('Cotejar');
              expect(Math.abs(cotejar[1] - seguimiento[1] - 25)).toBeLessThan(3);
              expect(Math.abs(seguimiento[0] - cotejar[0])).toBeLessThan(1);
              expect(cotejar[0]).toBeLessThan(movimiento[0]);
            }
          }
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          texto.destroy();
          pagina.destroy();
        }
      }
      expect(Math.max(...columna) - Math.min(...columna)).toBeLessThan(1);
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

for (const niveles of [3, 4]) {
  test(`pagina el detalle de tercer y cuarto nivel con ${niveles} tablas`, async ({ page, baseURL }) => {
    const externas: string[] = [];
    const origen = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = 'html-detalle-tercer-nivel-referencia.html';
    const original = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
    const html = niveles === 3 ? original : original.replace('<table class="detalle">',
      '<table><thead><tr><th>Cabecera auxiliar</th></tr></thead><tfoot><tr><td>Subtotal auxiliar</td></tr></tfoot>'
      + '<tbody><tr><td><table class="detalle">').replace(
      '                </table>\n              </td></tr>',
      '                </table></td></tr></tbody></table>\n              </td></tr>');
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-detalle-tercer-nivel-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const cortes = niveles === 3 ? [11, 35, 59, 60] : [11, 33, 55, 60];
      const marcas = ['Cabecera general', 'Subtotal general', 'Cabecera intermedia', 'Subtotal intermedio',
        'Registros', 'Subtotal del detalle'];
      if (niveles === 4) marcas.push('Cabecera auxiliar', 'Subtotal auxiliar');
      const columna: number[] = [];
      expect(documento.countPages()).toBe(cortes.length);
      for (const [i, ultima] of cortes.entries()) {
        const primera = i ? cortes[i - 1] + 1 : 1;
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
          const registros = [...plano.matchAll(/\bRegistro (\d+)/g)].map(fila => Number(fila[1]));
          expect(registros).toEqual(Array.from({ length: ultima - primera + 1 }, (_, j) => primera + j));
          columna.push(pagina.search(`Registro ${String(primera).padStart(2, '0')}`)[0][0][0]);
          for (const marca of marcas) expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
          for (const marca of ['Entrada previa', 'Grupo del inventario', 'Título intermedio', 'Antes del detalle']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 0 ? 1 : 0);
          }
          for (const marca of ['Título del detalle', 'Después del detalle', 'Entrada posterior', 'Cierre del inventario']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 3 ? 1 : 0);
          }
          for (const ruta of ['inventario', 'intermedia', 'detalle']) {
            expect(enlaces.filter(enlace => enlace.getURI() === `https://ejemplo.es/${ruta}`)).toHaveLength(1);
          }
          expect(enlaces.filter(enlace => enlace.getURI() === 'https://ejemplo.es/grupo')).toHaveLength(i === 0 ? 1 : 0);
          if (i === 0) {
            expect(enlaces.some(enlace =>
              !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === niveles - 1)).toBe(true);
            expect(pagina.search('Antes del detalle')[0][0][5]).toBeLessThan(pagina.search('Registros')[0][0][1]);
          }
          if (i === 3) {
            const pie = pagina.search('Subtotal del detalle')[0][0];
            const titulo = pagina.search('Título del detalle')[0][0];
            expect(pie[5]).toBeLessThan(titulo[1]);
            expect(titulo[5]).toBeLessThan(pagina.search('Después del detalle')[0][0][1]);
          }
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          texto.destroy();
          pagina.destroy();
        }
      }
      expect(Math.max(...columna) - Math.min(...columna)).toBeLessThan(1);
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

for (const saltosExplicitos of [false, true]) {
  test(`pagina un párrafo largo en una celda con ${saltosExplicitos ? 'saltos explícitos' : 'ajuste de línea'}`, async ({ page, baseURL }) => {
    const externas: string[] = [];
    const origen = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = 'html-parrafo-en-celda-referencia.html';
    const original = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
    const html = saltosExplicitos ? original.replace('widows: 3', 'widows: 15').replace(
      /Nota-(\d+) control A/g, (texto, nota: string) => Number(nota) % 2 === 0 && Number(nota) < 220 ? texto + '<br>' : texto) : original;
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-parrafo-en-celda-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const corte = saltosExplicitos ? 190 : 194;
      const esperados = [[1, 94], [95, corte], [corte + 1, 220]];
      expect(documento.countPages()).toBe(esperados.length);
      for (const [i, [primera, ultima]] of esperados.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
          const notas = [...plano.matchAll(/\bNota-(\d+)/g)].map(nota => Number(nota[1]));
          expect(notas).toEqual(Array.from({ length: ultima - primera + 1 }, (_, j) => primera + j));
          for (const marca of ['Cabecera general', 'Subtotal general']) expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
          for (const marca of ['Cabecera C', 'Subtotal C']) expect(lineas.includes(marca)).toBe(i < 2);
          for (const marca of ['Cabecera A', 'Subtotal A', 'Entrada posterior', 'Volver a la primera nota']) {
            expect(lineas.includes(marca)).toBe(i === 2);
          }
          expect(enlaces.some(enlace => enlace.getURI() === 'https://ejemplo.es/revision')).toBe(i < 2);
          if (i !== 1) expect(enlaces.some(enlace =>
            !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === (i === 0 ? 2 : 0))).toBe(true);
          if (i === 2) {
            expect([...plano.matchAll(/\bA-(\d+)/g)].map(fila => Number(fila[1])))
              .toEqual(Array.from({ length: 12 }, (_, j) => j + 1));
            expect(pagina.search('Nota-220')[0][0][5]).toBeLessThan(pagina.search('Cabecera A')[0][0][1]);
          }
          if (i > 0) {
            let conFormato = '';
            texto.walk({
              onChar: (caracter, _punto, fuente) => {
                try { conFormato += (i === 1 ? fuente.isBold() : fuente.isItalic()) ? caracter : ' '; }
                finally { fuente.destroy(); }
              },
            });
            expect(conFormato).toContain(i === 1 ? 'Nota-105' : 'Nota-200');
          }
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          texto.destroy();
          pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

const alturasDeFila = [
  { altoCss: 30, altoReal: 30, caja: '', cortes: [23, 48, 60] },
  { altoCss: 31, altoReal: 31, caja: '', cortes: [22, 46, 60] },
  { altoCss: 31.5, altoReal: 31.5, caja: 'box-sizing: border-box; padding: 2pt 4pt; border: 1pt solid #456;', cortes: [22, 46, 60] },
  { altoCss: 25.5, altoReal: 31.5, caja: 'padding: 2pt 4pt; border: 1pt solid #456;', cortes: [22, 46, 60] },
];

for (const { altoCss, altoReal, caja, cortes } of alturasDeFila) {
  test(`pagina bloques de altura fija de ${altoCss} puntos con el fondo y sus enlaces`, async ({ page, baseURL }) => {
    const externas: string[] = [];
    const origen = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    const nombre = 'html-fondos-paginados-referencia.html';
    const original = await readFile(new URL(`../../../docs/paridad/${nombre}`, import.meta.url), 'utf8');
    let html = original.replace('.fila { line-height: 30pt; }', `.fila { height: ${altoCss}pt; ${caja} }`)
      .replace('Detalle del informe</div>', '<a href="#fila-49">Detalle del informe</a></div>')
      .replace('<div class="fila">Fila 49', '<div class="fila" id="fila-49">Fila 49');
    if (!caja) html = html.replace('Fila 24</div>', 'Fila 24<br>Segunda línea</div>');
    await page.locator('app-file-queue input[type=file]').setInputFiles({ name: nombre, mimeType: 'text/html', buffer: Buffer.from(html) });
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-fondos-paginados-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      expect(documento.countPages()).toBe(3);
      for (const [i, ultima] of cortes.entries()) {
        const primera = i ? cortes[i - 1] + 1 : 1;
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const imagen = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false), enlaces = pagina.getLinks();
        try {
          const plano = texto.asText();
          expect([...plano.matchAll(/Fila (\d+)/g)].map(fila => Number(fila[1])))
            .toEqual(Array.from({ length: ultima - primera + 1 }, (_, j) => primera + j));
          const y = (n: number) => pagina.search(`Fila ${String(n).padStart(2, '0')}`)[0][0][1];
          expect(Math.abs(y(ultima) - y(primera) - (ultima - primera) * altoReal)).toBeLessThan(0.25);
          expect(plano.includes('Segunda línea')).toBe(i === 1 && !caja);
          if (i === 0) expect(enlaces.some(enlace =>
            !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === 2)).toBe(true);
          const pixeles = imagen.getPixels();
          const yInsignia = i < 2 ? 790 : Math.round(42.52 + (ultima - primera + 1) * altoReal - 4);
          for (const [x, y] of [[518, 72], [107, yInsignia]]) {
            const inicio = y * imagen.getStride() + 3 * x;
            const real = Array.from(pixeles.slice(inicio, inicio + 3));
            const diferencia = Math.max(...real.map((canal, c) => Math.abs(canal - [230, 171, 43][c])));
            expect(diferencia, `Página ${i + 1}, píxel ${x}, ${y}: ${real.join(', ')}`).toBeLessThanOrEqual(5);
          }
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          imagen.destroy(); texto.destroy(); pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

test('pagina bloques de altura fija antes y después de una tabla', async ({ page, baseURL }) => {
  const externas: string[] = [];
  const origen = new URL(baseURL!).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
    externas.push(url.href);
    return route.abort();
  });
  await page.goto('/herramientas/html-a-pdf');
  const original = await readFile(new URL('../../../docs/paridad/html-fondos-paginados-referencia.html', import.meta.url), 'utf8');
  const movimientos = Array.from({ length: 36 }, (_, i) =>
    `<tr><td>Movimiento ${String(i + 1).padStart(2, '0')}</td><td>${2 * (i + 1)}</td></tr>`).join('')
    .replace('<tr><td>Movimiento 36', '<tr id="mov-36"><td>Movimiento 36');
  const tabla = '<table><thead><tr><th><a href="#mov-36">Cabecera</a></th><th>Importe</th></tr></thead>'
    + '<tfoot><tr><td colspan="2">Subtotal</td></tr></tfoot><tbody>' + movimientos + '</tbody></table>';
  const html = original.replace('.fila { line-height: 30pt; }',
    '.fila { height: 31pt; } table { width: 100%; border-collapse: collapse; }'
    + ' td, th { font: 10pt/14pt sans-serif; padding: 5pt; border: 1pt solid #456; }')
    .replace('    <div class="fila">Fila 26', tabla + '\n    <div class="fila">Fila 26');
  await page.locator('app-file-queue input[type=file]').setInputFiles({
    name: 'bloques-y-tabla.html', mimeType: 'text/html', buffer: Buffer.from(html),
  });
  await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
  const [descarga] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('button', { name: 'Descargar bloques-y-tabla.pdf', exact: true }).click()]);
  const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
  try {
    const filas = [[1, 22], [23, 25], [26, 38], [39, 60]];
    const detalle = [[0, -1], [1, 24], [25, 36], [0, -1]];
    expect(documento.countPages()).toBe(filas.length);
    for (const [i, [primera, ultima]] of filas.entries()) {
      const pagina = documento.loadPage(i), texto = pagina.toStructuredText(), enlaces = pagina.getLinks();
      try {
        const plano = texto.asText(), [desde, hasta] = detalle[i];
        expect([...plano.matchAll(/Fila (\d+)/g)].map(fila => Number(fila[1])))
          .toEqual(Array.from({ length: ultima - primera + 1 }, (_, j) => primera + j));
        expect([...plano.matchAll(/Movimiento (\d+)/g)].map(fila => Number(fila[1])))
          .toEqual(Array.from({ length: hasta - desde + 1 }, (_, j) => desde + j));
        const lineas = plano.split('\n').map(linea => linea.trim());
        for (const marca of ['Cabecera', 'Subtotal']) expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 1 || i === 2 ? 1 : 0);
        if (i === 1) {
          expect(pagina.search('Fila 25')[0][0][5]).toBeLessThan(pagina.search('Cabecera')[0][0][1]);
          expect(enlaces.some(enlace => !enlace.isExternal() && documento.resolveLinkDestination(enlace).page === 2)).toBe(true);
        }
        if (i === 2) expect(pagina.search('Subtotal')[0][0][5]).toBeLessThan(pagina.search('Fila 26')[0][0][1]);
      } finally {
        enlaces.forEach(enlace => enlace.destroy());
        texto.destroy(); pagina.destroy();
      }
    }
  } finally { documento.destroy(); }
  expect(externas).toEqual([]);
});

async function archivoBloquesCompuestos(variante: string) {
  const name = 'html-parrafo-en-celda-referencia.html';
  const original = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url), 'utf8');
  const parrafo = '<p class="revision" id="nota-revision">';
  const vuelta = '<p><a href="#nota-revision">Volver a la primera nota</a></p>';
  const cierre = vuelta + '<div><a href="#cuaderno">Fin de control</a></div>';
  let html = original.replace(parrafo,
    '<div id="cuaderno" style="border-top:1pt solid #456;padding-top:1pt"><div>Inicio de control</div>' + parrafo);
  if (variante === 'doble') {
    html = html.replace(vuelta, cierre + '<div>')
      .replace('</table>\n        </td>\n        <td>', '</table></div></div>\n        </td>\n        <td>')
      .replace('<table class="lote-c"', '<div><table class="lote-c"')
      .replace('</table>\n        </td>\n      </tr>', '</table></div>\n        </td>\n      </tr>');
  } else html = html.replace(vuelta, cierre + '</div>');
  if (variante === 'simple') {
    html = html.replace(/<table class="lote-a"[\s\S]*?<\/table>/, '<p id="fin-revision">Fin del inventario</p>')
      .replace(/<table class="lote-c"[\s\S]*?<\/table>/, 'Grupo auxiliar');
  }
  return { name, mimeType: 'text/html', buffer: Buffer.from(html) };
}

for (const variante of ['compuesto', 'doble', 'simple']) {
  test(`pagina bloques compuestos en una celda con el caso ${variante}`, async ({ page, baseURL }) => {
    const externas: string[] = [];
    const origen = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    await page.locator('app-file-queue input[type=file]').setInputFiles(await archivoBloquesCompuestos(variante));
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-parrafo-en-celda-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const cortes = [[1, 92], [93, 192], [193, 220]];
      const columna: number[] = [];
      expect(documento.countPages()).toBe(cortes.length);
      for (const [i, [primera, ultima]] of cortes.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
          const notas = [...plano.matchAll(/Nota-(\d+)/g)].map(nota => Number(nota[1]));
          expect(notas).toEqual(Array.from({ length: ultima - primera + 1 }, (_, j) => primera + j));
          const posicion = (marca: string) => pagina.search(marca)[0][0];
          const nota = posicion(`Nota-${String(primera).padStart(3, '0')}`);
          columna.push(nota[0]);
          for (const marca of ['Cabecera general', 'Subtotal general']) expect(lineas.filter(linea => linea === marca)).toHaveLength(1);
          expect(lineas.filter(linea => linea === 'Inicio de control')).toHaveLength(i === 0 ? 1 : 0);
          for (const marca of ['Fin de control', 'Volver a la primera nota', 'Entrada posterior']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(i === 2 ? 1 : 0);
          }
          for (const marca of ['Cabecera C', 'Subtotal C']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(variante !== 'simple' && i < 2 ? 1 : 0);
          }
          for (const marca of ['Cabecera A', 'Subtotal A']) {
            expect(lineas.filter(linea => linea === marca)).toHaveLength(variante !== 'simple' && i === 2 ? 1 : 0);
          }
          expect(enlaces.some(enlace => enlace.getURI() === 'https://ejemplo.es/revision')).toBe(i < 2);
          expect(enlaces.filter(enlace => !enlace.isExternal()).map(enlace => documento.resolveLinkDestination(enlace).page))
            .toEqual(i === 0 ? [2] : i === 2 ? [0, 0] : []);
          if (i === 0) expect(posicion('Inicio de control')[5]).toBeLessThan(nota[1]);
          if (i === 2) {
            expect(posicion('Nota-220')[5]).toBeLessThan(posicion('Fin de control')[1]);
            expect(posicion('Fin de control')[5]).toBeLessThan(posicion(variante === 'simple' ? 'Fin del inventario' : 'Cabecera A')[1]);
          }
          if (i > 0) {
            let conFormato = '';
            texto.walk({
              onChar: (caracter, _punto, fuente) => {
                try { conFormato += (i === 1 ? fuente.isBold() : fuente.isItalic()) ? caracter : ' '; }
                finally { fuente.destroy(); }
              },
            });
            expect(conFormato).toContain(i === 1 ? 'Nota-105' : 'Nota-200');
          }
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          texto.destroy(); pagina.destroy();
        }
      }
      expect(Math.max(...columna) - Math.min(...columna)).toBeLessThan(1);
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

for (const vertical of [true, false]) {
  test(`conserva los cortes y subtotales del fragmento Carta ${vertical ? 'vertical' : 'horizontal'}`, async ({ page, baseURL }) => {
    const externas: string[] = [];
    const origen = new URL(baseURL!).origin;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origen && !url.pathname.startsWith('/api/')) return route.continue();
      externas.push(url.href);
      return route.abort();
    });
    await page.goto('/herramientas/html-a-pdf');
    await page.locator('app-file-queue input[type=file]').setInputFiles(await archivoBloquesCompuestos('doble'));
    const margen = page.locator('#margen');
    await expect(margen).toBeEnabled();
    await page.locator('label[for="tam-carta"]').click();
    if (!vertical) await page.locator('label[for="ori-horizontal"]').click();
    await margen.press('ArrowLeft');
    await expect(margen).toHaveValue('10');
    await page.getByRole('button', { name: 'Crear el PDF', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: 'Descargar html-parrafo-en-celda-referencia.pdf', exact: true }).click()]);
    const documento = new m.PDFDocument(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      const cortes = vertical ? [[1, 90], [91, 186], [187, 220], [0, -1]] : [[1, 96], [97, 204], [205, 220], [0, -1]];
      const contraste = vertical ? [[1, 20], [21, 30], [0, -1], [0, -1]] : [[1, 13], [14, 28], [29, 30], [0, -1]];
      expect(documento.countPages()).toBe(cortes.length);
      for (const [i, [primera, ultima]] of cortes.entries()) {
        const pagina = documento.loadPage(i), texto = pagina.toStructuredText();
        const enlaces = pagina.getLinks();
        try {
          const [, , ancho, alto] = pagina.getBounds();
          expect(ancho).toBeCloseTo(vertical ? 612 : 792, 1);
          expect(alto).toBeCloseTo(vertical ? 792 : 612, 1);
          const plano = texto.asText(), lineas = plano.split('\n').map(linea => linea.trim());
          expect([...plano.matchAll(/Nota-(\d+)/g)].map(nota => Number(nota[1])))
            .toEqual(Array.from({ length: ultima - primera + 1 }, (_, j) => primera + j));
          const [desde, hasta] = contraste[i];
          expect([...plano.matchAll(/\bC-(\d+)/g)].map(fila => Number(fila[1])))
            .toEqual(Array.from({ length: hasta - desde + 1 }, (_, j) => desde + j));
          expect([...plano.matchAll(/\bA-(\d+)/g)].map(fila => Number(fila[1])))
            .toEqual(i === 2 ? Array.from({ length: 12 }, (_, j) => j + 1) : []);
          expect(lineas.filter(linea => linea === 'Cabecera general')).toHaveLength(1);
          expect(lineas.filter(linea => linea === 'Subtotal general')).toHaveLength(vertical || i !== 2 ? 1 : 0);
          expect(plano.includes('Entrada posterior')).toBe(i === 3);
          const internos = enlaces.filter(enlace => !enlace.isExternal()).map(enlace => documento.resolveLinkDestination(enlace).page);
          expect(internos).toEqual(i === 0 ? [2] : i === 2 ? [0, 0] : []);
        } finally {
          enlaces.forEach(enlace => enlace.destroy());
          texto.destroy(); pagina.destroy();
        }
      }
    } finally { documento.destroy(); }
    expect(externas).toEqual([]);
  });
}

test('las imágenes del corpus conservan los colores que da Flask', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  const carpeta = new URL('../../../docs/paridad/imagenes/', import.meta.url);
  const esperado: Record<string, number[][]> = JSON.parse(await readFile(new URL('esperado.json', carpeta), 'utf8'));
  for (const [nombre, colores] of Object.entries(esperado)) {
    await page.goto('/herramientas/convertir-imagen');
    await page.locator('app-file-queue input[type=file]').setInputFiles(fileURLToPath(new URL(nombre, carpeta)));
    await page.getByRole('button', { name: 'Convertir imágenes', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: /^Descargar .*\.jpg$/ }).click()]);
    const jpg = (await readFile((await descarga.path())!)).toString('base64');
    const obtenidos = await page.evaluate(async datos => {
      const mapa = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + datos)).blob());
      const contexto = new OffscreenCanvas(mapa.width, mapa.height).getContext('2d')!;
      contexto.drawImage(mapa, 0, 0);
      return [[30, 20], [90, 20], [30, 60], [90, 60]].map(([x, y]) => [...contexto.getImageData(x, y, 1, 1).data].slice(0, 3));
    }, jpg);
    const diferencia = Math.max(...obtenidos.flatMap((color, i) => color.map((v, c) => Math.abs(v - colores[i][c]))));
    expect(diferencia, `${nombre}: ${JSON.stringify(obtenidos)}`).toBeLessThanOrEqual(6);
  }
});

test('Editar imagen gira GIF, TIFF y HEIC transparente, y el fondo del JPG queda en blanco', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  for (const [nombre, extension] of [['transparente.heic', 'jpg'], ['transparente.gif', 'png'], ['cmyk.tif', 'tiff']]) {
    await page.goto('/herramientas/editar-imagen');
    await page.locator('app-file-queue input[type=file]').setInputFiles(
      fileURLToPath(new URL(`../../../docs/paridad/imagenes/${nombre}`, import.meta.url)));
    await page.getByTitle('Girar a la derecha').click();
    await page.getByRole('button', { name: 'Guardar la imagen', exact: true }).click();
    const [descarga] = await Promise.all([page.waitForEvent('download'),
      page.getByRole('button', { name: new RegExp(`^Descargar .*-editada\\.${extension}$`) }).click()]);
    const imagen = new m.Image(Uint8Array.from(await readFile((await descarga.path())!)));
    try {
      expect([imagen.getWidth(), imagen.getHeight()]).toEqual([80, 120]);
      if (extension !== 'jpg') continue;
      // El cuadrante transparente estaba arriba a la derecha: girado, queda abajo a la derecha.
      const mapa = imagen.toPixmap();
      try {
        const inicio = 90 * mapa.getStride() + 60 * mapa.getNumberOfComponents();
        expect(Math.min(...mapa.getPixels().slice(inicio, inicio + 3))).toBeGreaterThan(245);
      } finally { mapa.destroy(); }
    } finally { imagen.destroy(); }
  }
});

test('Leer códigos entiende un QR de fondo transparente', async ({ page }) => {
  await page.route('**/api/**', route => route.abort());
  await page.goto('/herramientas/leer-codigo');
  await page.locator('app-file-queue input[type=file]').setInputFiles(
    fileURLToPath(new URL('../../../docs/paridad/imagenes/qr-transparente.png', import.meta.url)));
  await expect(page.getByText('https://ejemplo.es/a').first()).toBeVisible();
});
