import type { PyodideInterface } from 'pyodide';

let interprete: Promise<PyodideInterface> | undefined;

export async function leerFuentePython(archivo: string, origenNode: URL): Promise<string> {
  if (typeof globalThis.location === 'undefined') {
    const nombre = 'node:fs/promises';
    const { readFile }: typeof import('node:fs/promises') = await import(/* @vite-ignore */ nombre);
    return readFile(origenNode, 'utf8');
  }
  const respuesta = await fetch(`/assets/pyodide/${archivo}`);
  if (!respuesta.ok) throw new Error(`No se ha podido leer ${archivo}.`);
  return respuesta.text();
}

async function iniciarPython(): Promise<PyodideInterface> {
  const origen = typeof globalThis.location === 'undefined'
    ? 'pyodide' : new URL('/assets/pyodide/pyodide.mjs', globalThis.location.origin).href;
  const { loadPyodide }: typeof import('pyodide') = await import(/* @vite-ignore */ origen);
  return loadPyodide();
}

export function cargarPython(): Promise<PyodideInterface> {
  return interprete ??= iniciarPython();
}
