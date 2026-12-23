import { it, expect } from 'vitest';
import { cuerpoMarkdown, documentoMarkdown, leerMarkdown, visorMarkdown } from '../../src/app/core/local/markdown';

it('interpreta tareas, tablas numéricas, tachado y código sin red', async () => {
  const { html, estilosCodigo } = await cuerpoMarkdown('- [x] Hecho\n- [ ] Pendiente\n\n~~Viejo~~\n\n| Concepto | Precio |\n|---|---|\n| Pan | 2 € |\n| **Total** | **2 €** |\n\n```javascript\nconst x = 1;\n```');
  expect(html).toContain('casilla marcada');expect(html).toContain('class="tarea"');
  expect(html).toContain('class="numero"');expect(html).toContain('class="total"');
  expect(html).toContain('<s>Viejo</s>');
  expect(html).toContain('<pre class="resaltado"><code class="language-javascript"><span class="kd">const</span>');
  expect(estilosCodigo).toContain('.resaltado .kd { color: #007020; font-weight: bold }');
});

it('clasifica las tablas con cifras Unicode y rótulos de hasta 32 caracteres como Flask', async () => {
  const rotulo = '😀'.repeat(32);
  const { html } = await cuerpoMarkdown(`| Concepto | Importe |\n|---|---|\n| ${rotulo} | ١٢ € |\n| Saldo | ३४ € |`);
  expect(html).toContain('<table class="cuadro">');
  expect(html).toContain('<td class="numero">١٢ €</td>');
  expect(html).toContain('<td class="numero">३४ €</td>');
});
it('preserva opciones de tema y elimina redirecciones del contenido',async()=>{
  const html=await documentoMarkdown('<meta http-equiv="refresh" content="0;url=https://example.com"><base href="https://example.com"><link rel="stylesheet" href="https://example.com/x.css">\n\n# Hola',{tema:'oscuro',acento:'verde',familia:'serif'});
  expect(html).toContain("default-src 'none'");expect(html).toContain("img-src data:");
  expect(html).not.toContain('http-equiv="refresh"');expect(html).not.toContain('href="https://example.com');
  expect(html).toContain('color-scheme:dark');expect(html).toContain('Charis SIL');
});
it('lee archivos Windows-1252 y devuelve el informe sin archivos nuevos',async()=>{
  const r=await visorMarkdown({slug:'visor-markdown/previsualizar',archivos:[{name:'nota.md',blob:new Blob([new Uint8Array([35,32,65,241,111])])}],opciones:{}});
  expect(r.archivos).toEqual([]);expect(r.datos?.['html']).toContain('Año');expect(r.datos?.['palabras']).toBe(1);
});
it('devuelve los errores de entrada del visor Flask', async () => {
  const peticion = { slug: 'visor-markdown/previsualizar', archivos: [], opciones: { texto: 'otro' } };
  await expect(visorMarkdown({ ...peticion, archivos: [{ name: 'a.md', blob: new Blob(['hola']) }] }))
    .rejects.toMatchObject({ estado: 400, message: 'Envía el texto o el archivo, no los dos a la vez.' });
  await expect(visorMarkdown({ ...peticion, opciones: { texto: 'Hola', saltos: 'si' } }))
    .rejects.toMatchObject({ estado: 400, message: 'El valor de "saltos" debe ser verdadero o falso.' });
  await expect(visorMarkdown({ ...peticion, opciones: { texto: 'Hola', tema: null } }))
    .rejects.toMatchObject({ estado: 400, message: 'Opción no válida para "tema". Admitidas: claro, oscuro.' });
  await expect(visorMarkdown({ ...peticion, opciones: { texto: '\u0085' } })).rejects.toMatchObject({ estado: 422 });
});

it('lee BOM UTF-8 y aplica el mismo Windows-1252 estricto que Flask', async () => {
  const leer = (bytes: number[]) => leerMarkdown({ name: 'nota.md', blob: new Blob([Uint8Array.from(bytes)]) });
  await expect(leer([0xef, 0xbb, 0xbf, 0xc3, 0xa9])).resolves.toBe('é');
  await expect(leer([0x0d, 0x0a, 0x20])).rejects.toMatchObject({ estado: 422, message: '"nota.md" está vacío: no hay nada que maquetar.' });
  await expect(leer([0x81])).rejects.toMatchObject({ estado: 422, message: 'No se ha podido leer el texto de "nota.md": no parece un archivo de texto.' });
  await expect(leer([0xc2, 0x81])).resolves.toBe('\u0081');
});

it('cuenta los caracteres suplementarios como un solo punto de código', async () => {
  const emoji = '😀'.repeat(1_000_001);
  const peticion = { slug: 'visor-markdown/previsualizar', archivos: [] };
  const resultado = await visorMarkdown({ ...peticion, opciones: { texto: emoji } });
  expect(resultado.datos?.['html']).toContain(emoji);
  await expect(visorMarkdown({ ...peticion, opciones: { texto: emoji + 'a'.repeat(1_000_000) } }))
    .rejects.toMatchObject({ estado: 413 });
});
