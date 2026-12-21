import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as m from 'mupdf';
import type { ZonasAnonimizado } from '../../src/app/core/api.service';
import { anonimizar } from '../../src/app/core/local/anonimizar';
import { abrirPdf } from '../../src/app/core/local/pdf';
import type { EntradaMotor } from '../../src/app/core/local/tipos';
import { guardarVisorPdf } from '../../src/app/core/local/visor-pdf';
import { TIPOS_DE_DATO } from '../../src/app/shared/datos-personales';

// El mismo archivo que comprueba Flask en `test_anonimizar.py`.
const bytes = readFileSync(new URL('../../../docs/paridad/anonimizar-encima-referencia.pdf', import.meta.url));
const original = { name: 'encima.pdf', blob: new Blob([new Uint8Array(bytes)]) };
const opciones = { tipos: TIPOS_DE_DATO.map(dato => dato.id) };

async function inspeccionar(): Promise<ZonasAnonimizado> {
  const { datos } = await anonimizar(m, { slug: 'anonimizar-pdf/inspeccionar', archivos: [original], opciones }, () => {});
  return datos as unknown as ZonasAnonimizado;
}

/** Mira cada objeto y cada flujo: que no se vea no significa que no esté. */
async function comprobar(archivo: EntradaMotor, documentoEntero: boolean) {
  const doc = await abrirPdf(m, archivo);
  try {
    let contenido = '';
    for (let i = 1; i < doc.countObjects(); i++) {
      const objeto = doc.newIndirect(i);
      contenido += objeto.resolve().toString();
      if (objeto.isStream()) contenido += Buffer.from(objeto.readStream().asUint8Array()).toString('latin1');
    }
    for (const resto of ['ana.lopez', '612 345 678', ...documentoEntero ? ['12345678'] : []]) expect(contenido).not.toContain(resto);
    const [una, dos] = [0, 1].map(n => doc.loadPage(n));
    expect(una.getWidgets().map(campo => campo.getValue()).sort()).toEqual(['', 'Valor ajeno']);
    expect(dos.getWidgets().map(campo => campo.getValue())).toEqual(['']);
    expect(una.getAnnotations().map(nota => nota.getContents())).toEqual(['Nota ajena']);
    expect(una.getLinks().map(enlace => enlace.getURI())).toEqual(['https://ejemplo.org/']);
    const texto = una.toStructuredText().asText();
    expect(texto).toContain('Texto que se conserva');
    expect(texto).toContain('Web ajena');
    expect(texto + dos.toStructuredText().asText()).not.toContain('12345678');
    return { titulo: doc.getMetaData('info:Title'), autor: doc.getMetaData('info:Author'), indice: doc.loadOutline() };
  } finally { doc.destroy(); }
}

it('tacha campos, notas, enlaces, índice y metadatos', async () => {
  const informe = await inspeccionar();
  expect(Object.fromEntries(informe.recuento.map(f => [f.tipo, f.cuantas]))).toEqual({ dni: 4, correo: 2, telefono: 1 });
  expect(informe.fuera_de_pagina).toEqual(['metadatos', 'índice']);

  const { archivos } = await anonimizar(m, { slug: 'anonimizar-pdf', archivos: [original], opciones }, () => {});
  const { titulo, autor, indice } = await comprobar(archivos[0], true);
  expect([titulo, autor]).toEqual(['Expediente [borrado]', 'Autora ajena']);
  expect(indice!.map(m => [m.title, m.down?.map(h => h.title)])).toEqual([['Capítulo ajeno', ['Ficha [borrado]']]]);
});

it('el visor vacía el campo y quita la nota que se tachan', async () => {
  const { paginas } = await inspeccionar();
  const { archivos } = await guardarVisorPdf(m, { slug: 'visor/guardar', archivos: [original], opciones: {
    tachados: paginas.flatMap(({ pagina, marcas }) => marcas.map(({ rect }) => ({ pagina, color: 'negro', rects: [rect] }))),
  } });
  await comprobar(archivos[0], false);
});
