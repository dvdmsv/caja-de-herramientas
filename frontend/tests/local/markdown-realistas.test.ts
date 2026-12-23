import * as mupdf from 'mupdf';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { aMarkdown } from '../../src/app/core/local/a-markdown';
import type { PeticionMotor } from '../../src/app/core/local/tipos';

async function convertir(datos: Uint8Array): Promise<string> {
  const { archivos } = await aMarkdown(mupdf, {
    slug: 'a-markdown', opciones: {}, archivos: [{ name: 'documento.pdf', blob: new Blob([datos.slice()]) }],
  } as unknown as PeticionMotor, () => undefined);
  return archivos[0].blob.text();
}

/** Un PDF de una página con las fuentes base y el contenido que se le pase. */
function pdf(contenido: string, fuentes: Record<string, string>): Uint8Array {
  const doc = new mupdf.PDFDocument(), recursos = doc.newDictionary(), Font = doc.newDictionary();
  for (const [nombre, BaseFont] of Object.entries(fuentes)) {
    Font.put(nombre, doc.addObject({ Type: doc.newName('Font'), Subtype: doc.newName('Type1'), BaseFont: doc.newName(BaseFont) }));
  }
  recursos.put('Font', Font);
  doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, doc.addObject(recursos), contenido));
  return doc.saveToBuffer().asUint8Array().slice();
}

// Las mismas muestras que `backend/tests/test_markdown_realistas.py`.
describe('PDF realistas a Markdown', () => {
  it.each<[string, string[]]>([
    ['contrato', ['1. Duración de un año.', '- Agua\n- Comunidad', '- Sólo la ordinaria',
      '<p align="right">En Valladolid, a 3 de enero de 2027</p>']],
    ['listas', ['1. Uno\n   - a. Primero\n   - b. Segundo\n2. Dos', '<p align="center">Figura 1</p>']],
    ['justificado', ['Ut enim ad minim veniam, quis nostrud exercitation ullamco']],
    ['tarjetas', ['| Ventas | Clientes | Devoluciones |', '| **1.240** | **87** | **3** |']],
  ])('%s', async (nombre, trozos) => {
    const texto = await convertir(await readFile(new URL(`../../../docs/paridad/markdown-${nombre}-referencia.pdf`, import.meta.url)));
    for (const trozo of trozos) expect(texto).toContain(trozo);
    expect(texto).not.toMatch(/[\uf020-\uf0ff]/);
    // Ningún renglón justificado se queda como párrafo suelto.
    if (nombre === 'justificado') expect(texto).not.toContain('\n\nexercitation');
  });

  it('la celda de dos filas no baja a la segunda por el fondo de la fila', async () => {
    const celda = (x: number, y: number, ancho: number, alto: number) => `${x} ${y} ${ancho} ${alto} re S\n`;
    const letra = (x: number, y: number, valor: string) => `BT /F1 10 Tf ${x} ${y} Td (${valor}) Tj ET\n`;
    const texto = await convertir(pdf('0.9 g 50 700 200 20 re f 0 g\n'
      + celda(50, 740, 100, 20) + celda(150, 740, 100, 20) + celda(50, 700, 100, 40) + celda(150, 720, 100, 20) + celda(150, 700, 100, 20)
      + letra(55, 746, 'Dia') + letra(155, 746, 'Aula') + letra(55, 716, 'Taller') + letra(155, 726, 'Uno') + letra(155, 706, 'Dos'), { F1: 'Helvetica' }));
    expect(texto).toContain('| Taller | Uno |\n|  | Dos |');
  });

  it('un filete doble no impide convertir', async () => {
    const texto = await convertir(pdf('50 700 m 500 700 l S 50 697 m 500 697 l S BT /F1 11 Tf 50 720 Td (Encabezado) Tj ET', { F1: 'Helvetica' }));
    expect(texto).toContain('Encabezado');
  });

  it('la «o» de Courier de Word es una viñeta', async () => {
    const texto = await convertir(pdf('BT /F1 11 Tf 72 740 Td (Un parrafo normal de este documento, con su texto.) Tj ET '
      + 'BT /F2 11 Tf 90 710 Td (o) Tj ET BT /F1 11 Tf 108 710 Td (Segundo nivel) Tj ET', { F1: 'Helvetica', F2: 'Courier' }));
    expect(texto).toContain('- Segundo nivel');
  });
});
