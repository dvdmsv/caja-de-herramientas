// Traduce un informe de fallos de Android a líneas del código fuente.
//
//   node scripts/descifrar-informe.mjs informe.txt      (o el texto por la entrada)
//     --revision abc123   si el informe no la trae
//     --mapas carpeta     una compilación con mapas, en vez de recompilar
//
// La aplicación va comprimida, así que «chunk-X.js:1:2345» no dice nada. Se
// recompila en una carpeta temporal la revisión del informe, que da los mismos
// nombres de archivo, y con sus mapas se busca cada punto. Los de la Web y
// Windows vienen de Python y los de los motores nativos, de Java: ésos ya se leen
// y salen tal cual.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUNTO = /\b((?:chunk|main|worker|polyfills)-[\w-]+\.js):(\d+):(\d+)/g;

const { values: opciones, positionals: [archivo] } = parseArgs({
  allowPositionals: true, options: { revision: { type: 'string' }, mapas: { type: 'string' } },
});
const informe = readFileSync(archivo ?? 0, 'utf8');

function ejecutar(programa, argumentos, cwd = raiz) {
  // Lo que cuentan va a la salida de errores, para poder guardar sólo el informe.
  execFileSync(programa, argumentos, { cwd, stdio: ['ignore', 2, 2], env: { ...process.env, CAJA_CONSERVAR_MAPAS: '1' } });
}

function recompilar(carpeta) {
  const revision = opciones.revision ?? /revisión ([0-9a-f]{7,64})\b/.exec(informe)?.[1];
  if (!/^[0-9a-f]{7,64}$/.test(revision ?? '')) throw new Error('El informe no dice la revisión: indícala con --revision.');
  ejecutar('git', ['worktree', 'add', '--detach', carpeta, revision]);
  const frontend = join(carpeta, 'frontend');
  ejecutar('npm', ['ci', '--no-audit', '--no-fund'], frontend);
  ejecutar('npx', ['ng', 'build', '--configuration', 'production,android'], frontend);
  return join(frontend, 'dist/android/browser');
}

const temporal = PUNTO.test(informe) && !opciones.mapas ? join(mkdtempSync(join(tmpdir(), 'informe-')), 'caja') : undefined;
PUNTO.lastIndex = 0;
try {
  const carpeta = opciones.mapas ?? (temporal && recompilar(temporal));
  const mapas = new Map();
  const perdidos = new Set();
  const texto = informe.replace(PUNTO, (punto, nombre, fila, columna) => {
    const ruta = join(carpeta, `${basename(nombre)}.map`);
    if (!mapas.has(nombre)) mapas.set(nombre, existsSync(ruta) ? new SourceMap(JSON.parse(readFileSync(ruta, 'utf8'))) : null);
    const { originalSource, originalLine, originalColumn } = mapas.get(nombre)?.findEntry(fila - 1, columna - 1) ?? {};
    if (!originalSource) {
      if (!mapas.get(nombre)) perdidos.add(nombre);
      return punto;
    }
    return `${originalSource.replace(/^(\.\.\/)+/, '')}:${originalLine + 1}:${originalColumn + 1}`;
  });
  process.stdout.write(texto.endsWith('\n') ? texto : `${texto}\n`);
  if (perdidos.size) {
    console.error(`\nNo están en esta compilación: ${[...perdidos].join(', ')}. Comprueba la revisión.`);
    process.exitCode = 1;
  }
} finally {
  if (temporal) {
    execFileSync('git', ['worktree', 'remove', '--force', temporal], { cwd: raiz, stdio: 'ignore' });
    rmSync(dirname(temporal), { recursive: true, force: true });
  }
}
