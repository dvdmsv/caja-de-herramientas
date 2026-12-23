import { cargarPython } from './python-local';
import { ErrorMotor } from './tipos';

type Codigo = readonly [contenido: string, lenguaje: string];
type ResaltarBloques = (bloquesJson: string, tema: 'claro' | 'oscuro') => string;

const ARCHIVO = 'resaltado-markdown.zip';
let resaltador: Promise<ResaltarBloques> | undefined;

async function leerArchivo(): Promise<Uint8Array> {
  if (typeof globalThis.location === 'undefined') {
    const nombre = 'node:fs/promises';
    const { readFile } = await import(/* @vite-ignore */ nombre);
    return readFile(new URL(`../../../../dist/android/browser/assets/pyodide/${ARCHIVO}`, import.meta.url));
  }
  const respuesta = await fetch(`/assets/pyodide/${ARCHIVO}`);
  if (!respuesta.ok) throw new Error('No se encuentra el resaltador local.');
  return new Uint8Array(await respuesta.arrayBuffer());
}

async function cargarResaltador(): Promise<ResaltarBloques> {
  try {
    const [python, archivo] = await Promise.all([cargarPython(), leerArchivo()]);
    python.FS.writeFile(`/${ARCHIVO}`, archivo);
    return python.runPython(`
import json
import sys

sys.path.insert(0, "/${ARCHIVO}")
from resaltado_markdown import bloques

def resaltar_bloques(codigos_json, tema):
    return json.dumps(bloques(json.loads(codigos_json), tema))

resaltar_bloques
    `) as ResaltarBloques;
  } catch {
    throw new ErrorMotor(503, 'No se ha podido cargar el resaltador local de Markdown.');
  }
}

export async function resaltarBloques(codigos: readonly Codigo[], tema: 'claro' | 'oscuro'): Promise<[string[], string]> {
  if (!codigos.length) return [[], ''];
  const resaltar = await (resaltador ??= cargarResaltador());
  return JSON.parse(resaltar(JSON.stringify(codigos), tema));
}
