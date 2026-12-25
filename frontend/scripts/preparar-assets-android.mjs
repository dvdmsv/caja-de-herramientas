import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, readFile, writeFile, readdir, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';

const enWindows = process.platform === 'win32';
const pythonBackend = join('..', 'backend', '.venv', enWindows ? 'Scripts/python.exe' : 'bin/python');
const python = existsSync(pythonBackend) ? pythonBackend : enWindows ? 'python' : 'python3';
const rutaResaltado = join('dist/android/browser/assets/pyodide', 'resaltado-markdown.zip');
execFileSync(python, ['../scripts/android/preparar-resaltado.py', rutaResaltado], { stdio: 'inherit' });
if (process.argv.includes('--solo-resaltado')) process.exit(0);

// Se compila siempre con mapas porque activarlos cambia los nombres de los
// archivos: así `scripts/descifrar-informe.mjs` puede recompilar una revisión y
// dar con los mismos nombres de un informe de fallos. En la APK no van: ocupan
// varias veces lo que la aplicación.
if (!process.env.CAJA_CONSERVAR_MAPAS) {
  for (const archivo of await readdir('dist/android/browser', { recursive: true })) {
    if (/\.m?js\.map$/.test(archivo)) await rm(join('dist/android/browser', archivo));
  }
}

const piezas = ['tesseract.js', 'tesseract.js-core', 'xml-js', 'xlsx', 'docx', 'buffer', 'postal-mime', '@kenjiuno/msgreader', 'mupdf', '@capacitor/core', '@capacitor/android', '@capacitor/app',
  '@capacitor/filesystem', 'fflate', 'qrcode', 'zxing-wasm', 'markdown-it', 'parse5', 'pdfjs-dist', '@jsquash/avif',
  'libheif-js', 'jspdf', 'svg2pdf.js'];
const avisos = ['Caja de herramientas para Android\nCódigo fuente: https://github.com/dvdmsv/caja-de-herramientas\nLicencia: AGPL-3.0-or-later\n'];
for (const nombre of piezas) {
  const raiz = join('node_modules', nombre);
  const paquete = JSON.parse(await readFile(join(raiz, 'package.json'), 'utf8'));
  const archivos = (await readdir(raiz, { withFileTypes: true }))
    .filter(a => a.isFile() && /^(license|licence|copying|notice)(\.|$)/i.test(a.name));
  if (!archivos.length) throw new Error(`No se encuentra la licencia de ${nombre}`);
  avisos.push(`\n${nombre} ${paquete.version}\n`);
  for (const archivo of archivos) avisos.push(await readFile(join(raiz, archivo.name), 'utf8'));
}
avisos.push('Bouncy Castle bcprov/bcpkix/bcutil 1.79 (componentes Android)');
avisos.push(await readFile('src/assets/legal/BOUNCY-CASTLE.txt', 'utf8'));
avisos.push(await readFile('src/assets/legal/GHOSTSCRIPT.txt', 'utf8'));
avisos.push(await readFile('src/assets/legal/QPDF.txt', 'utf8'));
avisos.push(await readFile('src/assets/legal/TESSDATA.txt', 'utf8'));
avisos.push(await readFile('src/assets/legal/METADATOS.txt', 'utf8'));
avisos.push(await readFile('src/assets/legal/AVIF.txt', 'utf8'));
avisos.push(await readFile('src/assets/legal/DEJAVU.txt', 'utf8'));
avisos.push([
  'libheif 1.23.7 y libde265 1.0.15 (decodificador HEIC local)',
  'Fuentes del paquete: https://github.com/catdad-experiments/libheif-js/tree/58e826020e6d52021d9351427a4c037cbc554212',
  'Receta de compilación: https://github.com/catdad-experiments/libheif-emscripten/tree/v1.23.7',
  'Fuentes: https://github.com/strukturag/libheif/tree/v1.23.7',
  'Fuentes y licencia LGPL de libde265: https://github.com/strukturag/libde265/tree/v1.0.15',
].join('\n'));
avisos.push(await readFile('node_modules/libheif-js/libheif-wasm/LICENSE', 'utf8'));
const resaltado = unzipSync(await readFile(rutaResaltado), { filter: ({ name }) => ['VERSION', 'LICENSE'].includes(name) });
avisos.push(`Pygments ${strFromU8(resaltado.VERSION)}\nCódigo fuente: https://github.com/pygments/pygments`, strFromU8(resaltado.LICENSE));
avisos.push('Pyodide 0.27.7 y CPython 3.12.7 (motor local de expresiones regulares, metadatos TIFF y resaltado Markdown)\nCódigo fuente: https://github.com/pyodide/pyodide/tree/0.27.7\nhttps://github.com/python/cpython/tree/v3.12.7');
avisos.push(await readFile('src/assets/legal/PYODIDE.txt', 'utf8'));
avisos.push(await readFile('src/assets/legal/CPYTHON.txt', 'utf8'));
for (const name of (await readdir('src/assets/legal')).filter(n => /^(PDFBOX|LIBREOFFICE)/.test(n))) {
  avisos.push(await readFile(join('src/assets/legal', name), 'utf8'));
}
avisos.push(await readFile('dist/android/3rdpartylicenses.txt', 'utf8'));
const destino = 'dist/android/browser/assets/legal';
await mkdir(destino, { recursive: true });
await writeFile(join(destino, 'AVISOS.txt'), avisos.join('\n'));
for (const fuente of ['patrones.py', 'metadatos_tiff.py']) {
  await copyFile(join('../backend/api', fuente), join('dist/android/browser/assets/pyodide', fuente));
}
