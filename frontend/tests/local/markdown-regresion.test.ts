import { prepararSvgEpub } from '../../src/app/core/local/svg-epub';
import {it,expect,vi} from 'vitest';
import * as m from 'mupdf';
import * as XLSX from 'xlsx';
import MarkdownIt from 'markdown-it';
import {zipSync,unzipSync,strToU8} from 'fflate';
import {readFileSync,writeFileSync} from 'node:fs';
import {aMarkdown} from '../../src/app/core/local/a-markdown';
import {geometriaImagenOffice,geometriaImagenVml} from '../../src/app/core/local/geometria-imagen-office';
import {pdfEpub} from '../../src/app/core/local/pdf-a-epub';
import {guardarPdf} from '../../src/app/core/local/pdf';
import {hijo,leerXml,todos} from '../../src/app/core/local/xml-office';
const file=(name:string,body:string|Uint8Array)=>({name,blob:new Blob([body as BlobPart])});
const real=(name:string)=>file(name,readFileSync('tests/local/fixtures/markdown/'+name));
const run=(files:ReturnType<typeof file>[],opciones={})=>aMarkdown(m,{slug:'a-markdown',archivos:files,opciones},()=>{});
const text=async(name:string,body:string|Uint8Array)=>await (await run([file(name,body)])).archivos[0].blob.text();
const zipped=(files:Record<string,string>)=>zipSync(Object.fromEntries(Object.entries(files).map(([n,s])=>[n,strToU8(s)])));
it('DOCX real titulo tabla unicode',async()=>{const r=await run([real('real.docx')]);const s=await r.archivos[0].blob.text();expect(s.replaceAll('**','')).toContain('# Título real');expect(s).toContain('Texto español básico.');expect(s).toContain('| Nombre | Valor |');expect(s).toContain('| Uno | Dos |');});
it('DOCX no aplica negrita con w:b val=0',async()=>{const s=await (await run([real('real.docx')])).archivos[0].blob.text();expect(s).not.toContain('**No negrita**');});
it('DOCX conserva estilo combinado',async()=>{const s=await (await run([real('real.docx')])).archivos[0].blob.text();expect(s).toMatch(/\*{3}Estilo doble\*{3}/);});
it('DOCX lista por estilo ListBullet',async()=>{const s=await (await run([real('real.docx')])).archivos[0].blob.text();expect(s).toMatch(/^[*-] Elemento primero$/m);});
it('PPTX sigue orden real de diapositivas',async()=>{const s=await (await run([real('orden.pptx')])).archivos[0].blob.text();expect(s.indexOf('Tercera')).toBeLessThan(s.indexOf('Primera'));expect(s.indexOf('Primera')).toBeLessThan(s.indexOf('Segunda'));});
it.each(['xlsx','xls'] as const)('libro %s real conserva hojas valores',async(ext)=>{const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Nombre','Precio'],['Café',3.5]]),'Ventas');XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Código'],['B']]),'Segunda');const s=await text('libro.'+ext,XLSX.write(book,{type:'array',bookType:ext}));expect(s).toContain('# Ventas');expect(s).toContain('Café');expect(s).toContain('3.5');expect(s.indexOf('Ventas')).toBeLessThan(s.indexOf('Segunda'));});
it('CSV citado y unicode',async()=>{const s=await text('tabla.csv','Nombre,Valor\n"Café, té",2\n');expect(s).toContain('Café, té');expect(s).toContain('|');});
it('HTML limpia activo conserva enlaces tabla y encabezados',async()=>{const s=await text('doc.html','<h1>Año</h1><p><strong>Fuerte</strong> <a href="https://example.com/">web</a></p><script>MALICIOSO</script><table><tr><th>A</th><th>B</th></tr><tr><td>uno</td><td>dos</td></tr></table>');expect(s).toContain('# Año');expect(s).toContain('**Fuerte**');expect(s).toContain('[web](https://example.com/)');expect(s).not.toContain('MALICIOSO');expect(s).toContain('| uno | dos |');});
it('MD literal sin tocar',async()=>{const s=await (await run([real('literal.md')])).archivos[0].blob.text();expect(s.trim()).toBe(readFileSync('tests/local/fixtures/markdown/literal.md','utf8').trim());});
it('JSON contenido sin reinterpretar y XML presente',async()=>{expect(await text('datos.json','{"a":1}')).toContain('{"a":1}');expect(await text('datos.xml','<root>á</root>')).toContain('<root>á</root>');});
it('EPUB respeta spine frente a orden ZIP y rutas relativas',async()=>{const b=zipped({'META-INF/container.xml':'<container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>','OPS/package.opf':'<package><manifest><item id="a" href="../Text/a.xhtml"/><item id="b" href="../Text/b.xhtml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>','Text/a.xhtml':'<h1>Primero ZIP</h1>','Text/b.xhtml':'<h1>Primero lectura</h1>'});const s=await text('libro.epub',b);expect(s.indexOf('Primero lectura')).toBeLessThan(s.indexOf('Primero ZIP'));});
it('preview unicode bytes y union orden',async()=>{const files=[file('uno.txt','Año 😀'),file('dos.txt','Segundo')];const r=await run(files);const v=r.datos?.vistas_previas as any[];expect(v[0]).toMatchObject({nombre:'uno.txt',texto:'Año 😀',caracteres:5,palabras:2,original:9,markdown:10});const u=await run(files,{unir:true});expect(u.archivos[0].name).toBe('documentos.md');expect(await u.archivos[0].blob.text()).toBe('# uno.txt\n\nAño 😀\n\n# dos.txt\n\nSegundo\n');});
it('preview presupuesto acumulado conserva documento pequeño posterior',async()=>{const r=await run([file('a.txt','a'.repeat(1024*1024)),file('b.txt','no cabe'),file('c.txt','x')]);const v=r.datos?.vistas_previas as any[];expect(v[0].texto).not.toBeNull();expect(v[1].texto).toBeNull();expect(v[2].texto).toBeNull();});
it('ZIP rechaza mas de 10000 entradas sin descomprimir',async()=>{const entries:Record<string,string>={'word/document.xml':'<w:document xmlns:w="w"><w:p><w:r><w:t>texto</w:t></w:r></w:p></w:document>'};for(let i=0;i<10000;i++)entries['x'+i]='';await expect(run([file('limite.docx',zipped(entries))])).rejects.toThrow('límites');});
it('Office XML rechaza DTD',async()=>{await expect(run([file('entidad.docx',zipped({'word/document.xml':'<!DOCTYPE foo [<!ENTITY x "hola">]><foo>&x;</foo>'}))])).rejects.toThrow('XML');});
it('errores sin entrada opcion invalida y formato no admitido',async()=>{await expect(run([])).rejects.toThrow();await expect(run([file('a.txt','hola')],{unir:'si'})).rejects.toThrow();await expect(run([file('a.exe','hola')])).rejects.toThrow('formato');});
it('PDF real texto y escaneado sin texto',async()=>{const d=new m.PDFDocument(),f=new m.Font('Helvetica');const p=d.addPage([0,0,200,200],0,{Font:{F:d.addSimpleFont(f)}},'BT /F 12 Tf 20 100 Td (Texto PDF real) Tj ET');d.insertPage(-1,p);p.destroy();expect(await (await run([{name:'real.pdf',blob:guardarPdf(d)}])).archivos[0].blob.text()).toContain('Texto PDF real');d.destroy();f.destroy();const e=new m.PDFDocument(),blank=e.addPage([0,0,200,200],0,{},'');e.insertPage(-1,blank);blank.destroy();const input={name:'sin-texto.pdf',blob:guardarPdf(e)};e.destroy();await expect(run([input])).rejects.toThrow('OCR');});
it('EML cabeceras adjunto y MSG cuerpo real',async()=>{const eml='From: a@example.com\r\nSubject: Correo\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=X\r\n\r\n--X\r\nContent-Type: text/plain\r\n\r\nCuerpo correo\r\n--X\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="dato.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\nAAH/\r\n--X--';const r=await run([file('mail.eml',eml)]);expect(await r.archivos[0].blob.text()).toContain('Cuerpo correo');expect(r.archivos[1].name).toBe('dato.bin');expect([...new Uint8Array(await r.archivos[1].blob.arrayBuffer())]).toEqual([0,1,255]);const msg=readFileSync(new URL('../../../backend/tests/archivos/outlook.msg',import.meta.url));expect(await text('real.msg',msg)).toContain('This is the body of the test email message');});
it('ZIP rechaza tamaño declarado superior a cuota antes de inflar',async()=>{const b=zipped({'word/document.xml':'<doc>Hola</doc>'});const view=new DataView(b.buffer,b.byteOffset,b.byteLength);for(let i=0;i<b.length-28;i++)if(view.getUint32(i,true)===0x02014b50){view.setUint32(i+24,251*1024*1024,true);break;}await expect(run([file('enorme.docx',b)])).rejects.toThrow(/límites|invalid zip data/);});
it('preview presupuesto omite documento grande y permite posterior pequeño',async()=>{const r=await run([file('a.txt','a'.repeat(1024*1024-2)),file('b.txt','no cabe'),file('c.txt','😀')]);const v=r.datos?.vistas_previas as any[];expect(v[1].texto).toBeNull();expect(v[2].texto).toBe('😀');expect(v[2].caracteres).toBe(1);});

it('retira la numeración, conserva una sola copia de las notas y reconstruye los párrafos del corpus', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/margenes-referencia.pdf', import.meta.url));
  const resultado = await text('margenes.pdf', muestra);
  expect(resultado.match(/El equipo revisó los datos de este informe y publicó los resultados completos\./g)).toHaveLength(3);
  expect(resultado.match(/Equipo editorial/g)).toHaveLength(1);
  expect(resultado.match(/Informe interno 2026/g)).toHaveLength(1);
  expect(resultado).not.toMatch(/Página \d de 3/);
  expect(resultado.indexOf('Conclusiones')).toBeLessThan(resultado.indexOf('Equipo editorial'));
});

it('lee las columnas por separado y conserva las tablas sin bordes como filas', async () => {
  const columnas = readFileSync(new URL('../../../docs/paridad/word-bloques-columnas.pdf', import.meta.url));
  const resultado = await text('columnas.pdf', columnas);
  const paginas = resultado.split(/^# Informe de seguimiento con dos bloques a doble columna\. Página [12]/m).slice(1);
  expect(paginas).toHaveLength(2);
  for (const pagina of paginas) {
    expect(pagina.indexOf('El responsable deja constancia')).toBeLessThan(pagina.indexOf('Calendario previsto'));
    expect(pagina.indexOf('Una copia firmada')).toBeLessThan(pagina.indexOf('Esta nota se aplica'));
    expect(pagina.indexOf('Al terminar se incorpora')).toBeLessThan(pagina.indexOf('Registro de las comprobaciones'));
    expect(pagina.trim().split(/\s+/)).toHaveLength(201);
  }
  expect(resultado.match(/Calendario previsto/g)).toHaveLength(2);
  const tabla = readFileSync(new URL('../../../docs/paridad/word-tabla-sin-bordes.pdf', import.meta.url));
  const suministros = await text('inventario.pdf', tabla);
  expect(suministros).toContain('| Referencia | Artículo | Unidades | Importe |');
  expect(suministros).toContain('| 08002 | Conector industrial | 3 | (35,50) |');
  expect(suministros).toContain('| Concepto | Importe |\n| --- | ---: |\n| Repuestos | 1.234,56 |');
  expect(suministros).toContain('| **Total** | **1.244,81** |');
});

it('reúne solo las tablas que continúan y conserva las filas de datos sin cabecera repetida', async () => {
  const calc = readFileSync(new URL('../../../docs/paridad/tablas-calc-referencia.pdf', import.meta.url));
  const resultado = await text('calc.pdf', calc);
  const tablas = resultado.trimEnd().split('\n\n').filter(bloque => bloque.startsWith('|'));
  expect(tablas.map(bloque => bloque.split('\n').length - 1)).toEqual([6, 6, 6, 6, 6, 58]);
  expect(tablas[5].replaceAll('**', '').match(/Referencia \| Descripción/g)).toHaveLength(1);
  expect(tablas[5].match(/L-\d{3}/g)).toEqual(Array.from({ length: 52 }, (_, i) => 'L-' + String(i + 7).padStart(3, '0')));
  const limites = readFileSync(new URL('../../../docs/paridad/tablas-limites-pagina.pdf', import.meta.url));
  const separadas = (await text('limites.pdf', limites)).trimEnd().split('\n\n').filter(bloque => bloque.startsWith('|'));
  expect(separadas.map(bloque => bloque.split('\n').length - 1)).toEqual([13, 10, 4]);
  expect(separadas[0]).toContain('| A-010 | 10,50 |');
  expect(separadas.slice(1).every(tabla => tabla.startsWith('| Inventario por centro |  |'))).toBe(true);
  expect(separadas[1]).toContain('| **Clave** | **Valor** |');
  expect(separadas[2]).toContain('| **Artículo** | **Precio** |');
});

it('conserva estilos y caracteres literales en celdas y alinea importes contables', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/tablas-formato-referencia.pdf', import.meta.url));
  const resultado = await text('formato.pdf', muestra);
  expect(resultado).toMatch(/^# Liquidación de material$/m);
  expect(resultado).toContain('| Referencia | Detalle | Importe |\n| --- | --- | ---: |');
  expect(resultado).toContain('| A \\| B | **Revision** *urgente* | $ 1 234,56 |');
  expect(resultado).toContain('| B-002 | ``R`\\|7`` | (35,50) |');
  expect(resultado).toContain('| C-003 | ***Combinado*** | -2,50 |');
  expect(resultado).toContain('| **T-004** | **Total** | **1 196,56** |');
});

it('reconstruye la jerarquía del PDF y conserva las listas y las marcas literales', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/encabezados-referencia.pdf', import.meta.url));
  const resultado = await text('encabezados.pdf', muestra);
  expect(resultado.match(/^#{1,4} .+$/gm)).toEqual([
    '# Manual de gestión documental',
    '## 1. Entrada de expedientes',
    '### 1.1. Criterios de revisión',
    '## 2. Custodia de documentos',
    '### 2.1. Criterios de revisión',
  ]);
  expect(resultado.match(/^\*\*Control interno:\*\*$/gm)).toHaveLength(2);
  expect(resultado.match(/^1\. Revisar la referencia del expediente\.$/gm)).toHaveLength(2);
  expect(resultado.match(/^\\# marca literal del manual$/gm)).toHaveLength(2);
});

it('reconstruye la lista anidada, sus casillas y el salto de portada del PDF', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/listas-referencia.pdf', import.meta.url));
  const resultado = await text('listas.pdf', muestra);
  expect(resultado.trim()).toBe([
    '# Guía de envío', '', 'Procedimiento para preparar la documentación.', '',
    '<div style="page-break-after: always"></div>', '', '## Lista para envío', '',
    '1. Preparar el expediente con todos los justificantes.', '   - Guardar una copia descargable',
    '   - Revisar que la copia sea legible', '2. Cerrar la revisión', '',
    '- [x] Anexos recibidos', '- [ ] Firma pendiente', '- [x] Registrar el número de referencia',
    '- [ ] Archivar el documento definitivo', '', 'La documentación se envía al cerrar el expediente.',
  ].join('\n'));
});

it('preserva la sangría y el delimitador literal de un bloque de código del PDF', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/codigo-citas-referencia.pdf', import.meta.url));
  const resultado = await text('codigo.pdf', muestra);
  expect(resultado).toContain([
    '`````', 'def ejemplo():', '    return "valor < 2"', '````', '## comentario de código',
    '~~~', '## otro comentario', '`````',
  ].join('\n'));
  expect(resultado.replaceAll('*', '')).toContain('> Conserva una copia del documento hasta que termine la revisión.\n\n## Segundo ejemplo');
});

it('conserva los enlaces externos del PDF en párrafos y celdas', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/word-enlaces-referencia.pdf', import.meta.url));
  const resultado = await text('enlaces.pdf', muestra);
  expect(resultado).toContain('Consulta el [**anexo** *técnico*](https://example.com/anexo?exp=AR-004&vista=detalle) antes de enviar.');
  expect(resultado).toContain('[Escribe al equipo](mailto:equipo@example.com?subject=Revisi%C3%B3n) o [llama a central](tel:+34910000000).');
  expect(resultado).toContain('[archivo histórico](ftp://example.com/archivo)');
  expect(resultado).toContain('| AR-004 | [Ficha del expediente](https://example.com/expedientes/AR-004) |');
});

it('mantiene enlaces en títulos y pies repetidos y escapa los caracteres del destino', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/enlaces-margenes-referencia.pdf', import.meta.url));
  const resultado = await text('enlaces-margenes.pdf', muestra);
  expect(resultado).toContain('# [Documentación externa](https://example.com/doc%281%29%7Cx?label=&amp;copy;)');
  expect(resultado.match(/\[Soporte técnico\]\(mailto:soporte@example\.com\)/g)).toHaveLength(1);
  expect(resultado).toMatch(/^Etiqueta visible$/m);
  expect(resultado).not.toContain('javascript:');
});

it('preserva saltos a los bloques de destino y reutiliza sus anclas', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/enlaces-internos-referencia.pdf', import.meta.url));
  const resultado = await text('saltos.pdf', muestra);
  expect(resultado).toContain('[Ver sección especial](#pdf-dest-1-1)');
  expect(resultado).toContain('<a id="pdf-dest-1-1"></a>\n\n## Sección especial');
  expect(resultado).toContain('[Abrir el apéndice](#pdf-dest-2-1)');
  expect(resultado).toContain('[Otra referencia al apéndice](#pdf-dest-2-1)');
  expect(resultado.match(/<a id="pdf-dest-2-1"><\/a>/g)).toHaveLength(1);
  expect(resultado).toContain('<a id="pdf-dest-2-1"></a>\n\n# Apéndice de consulta');
  expect(resultado).toContain('[Volver a la sección especial](#pdf-dest-1-1)');
  expect(resultado).toContain('[Volver al inicio](#pdf-dest-1-2)');
});

it('mantiene destinos separados al unir dos PDF con las mismas anclas', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/enlaces-internos-referencia.pdf', import.meta.url));
  const resultado = await run([file('primero.pdf', muestra), file('segundo.pdf', muestra)], { unir: true });
  const unido = await resultado.archivos[0].blob.text();
  for (const i of [1, 2]) {
    expect(unido).toContain(`[Ver sección especial](#pdf-doc-${i}-pdf-dest-1-1)`);
    expect(unido).toContain(`<a id="pdf-doc-${i}-pdf-dest-1-1"></a>\n\n## Sección especial`);
  }
  expect(unido).not.toContain('](#pdf-dest-');
});

it('reconstruye los enlaces y los metadatos de un EPUB en el orden del spine', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/libro-enlaces-referencia.epub', import.meta.url));
  const resultado = await text('libro.epub', muestra);
  expect(resultado).toContain('**Title:** Manual de campo\n**Authors:** Ana Pérez\n**Language:** es');
  expect(resultado.indexOf('# Consulta inicial')).toBeLessThan(resultado.indexOf('# Apéndice práctico'));
  expect(resultado).toContain('<a id="epub-dest-2-0"></a>\n\n# Apéndice práctico');
  expect(resultado).toContain('<a id="epub-dest-2-1"></a>Segundo bloque de lectura.');
  expect(resultado).toContain('[Ir al apartado del apéndice](#epub-dest-2-1), [abrir el capítulo](#epub-dest-2-0) o [leer la nota](#epub-dest-1-2).');
  expect(resultado).toContain('[Volver al apartado original](#epub-dest-1-1) y [escribir al equipo](mailto:equipo@example.com).');
  expect(resultado).toContain('| <a id="epub-dest-1-3"></a>A-7 | <a id="epub-dest-1-4"></a>[Revisar ficha](#epub-dest-2-1) |');
  expect(resultado).toContain('[Volver a la fila](#epub-dest-1-3) o [ir a la celda](#epub-dest-1-4).');
  expect(resultado).toMatch(/^Destino inexistente$/m);
  expect(resultado).toMatch(/^Acción descartada$/m);
  expect(resultado).not.toMatch(/javascript:|Metadato duplicado/);
  const { archivos: [unido] } = await run([file('primero.epub', muestra), file('segundo.epub', muestra)], { unir: true });
  const lote = await unido.blob.text();
  for (const i of [1, 2]) {
    expect(lote).toContain(`[ir a la celda](#epub-doc-${i}-epub-dest-1-4)`);
    expect(lote).toContain(`<a id="epub-doc-${i}-epub-dest-1-4"></a>`);
  }
});

it('conserva los cinco saltos de un PDF en la ida a EPUB y la vuelta a Markdown', async () => {
  const pdf = readFileSync(new URL('../../../docs/paridad/enlaces-internos-referencia.pdf', import.meta.url));
  const { archivos: [epub] } = await pdfEpub(m, {
    slug: 'pdf-a-epub', archivos: [file('saltos.pdf', pdf)], opciones: { portada: false },
  }, () => {});
  const { archivos: [markdown] } = await run([epub]);
  const resultado = await markdown.blob.text();
  expect([...resultado.matchAll(/\]\(#(epub-dest-\d+-\d+)\)/g)].map(([, destino]) => destino)).toEqual([
    'epub-dest-1-2', 'epub-dest-2-1', 'epub-dest-2-1', 'epub-dest-1-2', 'epub-dest-1-1',
  ]);
  expect(resultado.match(/<a id="epub-dest-\d+-\d+"><\/a>/g)).toHaveLength(3);
});
it('conserva listas, citas y código al pasar un EPUB a Markdown separado o unido', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/libro-estructura-referencia.epub', import.meta.url));
  const lector = new MarkdownIt('commonmark', { html: true }).enable('strikethrough');
  const resultado = await text('taller.epub', muestra);
  const tokens = lector.parse(resultado, {});
  expect(tokens.filter(t => t.type === 'ordered_list_open').map(t => [t.attrGet('start'), t.level])).toEqual([
    [9, 0], [4, 4], [14, 0], [3, 0], [2, 0], [28, 0], [4000, 0], [2, 0], [7, 0], [0, 0],
  ]);
  const ejemplo = '  valor = "<literal>"\n\n\n```\n[aquí](#epub-dest-1-2)\n<a id="epub-dest-1-2"></a>\n';
  expect(tokens.filter(t => t.type === 'fence')).toMatchObject([{ info: 'text', level: 2, content: ejemplo }]);
  const html = lector.render(resultado);
  expect(html).toContain('<code>`x` &amp; y</code>');
  expect(html).toContain('<s>una corrección</s>');
  expect(html).toContain('<li>-1. Posición negativa.</li>');
  expect(html).toContain('<a href="#epub-dest-1-1">Ir al primer paso</a>');
  expect(html).toContain('Y. <a id="epub-dest-1-3"></a>Primera letra.');
  expect(html).toContain('<ul>\n<li>ix. Primer romano.</li>\n<li>iv. Reinicio romano.</li>\n<li>ab. Cambio a minúsculas.</li>\n<li>xxvii. Vuelta al romano.</li>');
  expect(html).toContain('AA. Doble letra.');
  expect(html).toContain('<li>AZ. Reinicio alfabético.</li>');
  expect(html).toContain('<li>MMMCMXCIX. Romano mayor.</li>');
  expect(html).toContain('<li>-01. Negativo con cero.</li>\n<li>00. Cero con relleno.</li>\n<li>01. Positivo con cero.</li>');
  const { archivos: [unido] } = await run([file('primero.epub', muestra), file('segundo.epub', muestra)], { unir: true });
  const lote = await unido.blob.text();
  expect(lector.parse(lote, {}).filter(t => t.type === 'fence').map(t => t.content)).toEqual([ejemplo, ejemplo]);
  for (const i of [1, 2]) {
    expect(lote).toContain(`[Volver al ejemplo](#epub-doc-${i}-epub-dest-1-2)`);
    expect(lote).toContain(`[Ir a la letra Y](#epub-doc-${i}-epub-dest-1-3)`);
    expect(lote).toContain(`Y\\. <a id="epub-doc-${i}-epub-dest-1-3"></a>Primera letra.`);
  }
});

it('reutiliza las ilustraciones de un EPUB y conserva los bytes dentro del Markdown', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/libro-ilustraciones-referencia.epub', import.meta.url));
  const png = Buffer.from(unzipSync(muestra)['OPS/Imagenes/esquema azul']).toString('base64');
  const { archivos: [unido] } = await run([file('primero.epub', muestra), file('segundo.epub', muestra)], { unir: true });
  const resultado = await unido.blob.text();
  expect([...resultado.matchAll(/^\[md-img-[0-9a-f]{64}\]: data:image\/(\w+);base64,/gm)].map(([, formato]) => formato))
    .toEqual(['png', 'jpeg', 'gif', 'webp']);
  const html = new MarkdownIt('commonmark', { html: true }).render(resultado);
  for (const etiqueta of ['Esquema [azul]', 'Miniatura', 'Copia del esquema']) {
    expect(html.split(`src="data:image/png;base64,${png}" alt="${etiqueta}"`)).toHaveLength(3);
  }
  expect(html).toContain('<a href="#epub-doc-2-epub-dest-1-1">Ir al esquema</a>');
  expect(html).toContain('<p>Vector con texto alternativo</p>');
  expect(html).toContain('<p>Archivo fuera del libro</p>');
  expect(html).toContain('src="https://ejemplo.invalid/imagen.jpg" alt="Imagen remota"');
});

it('conserva los hipervínculos, campos y marcadores de un DOCX, también dentro de tablas', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/libro-word-enlaces-referencia.docx', import.meta.url));
  const lector = new MarkdownIt('commonmark', { html: true }).enable('table');
  const resultado = await text('guia.docx', muestra);
  expect(resultado).toContain('[**manual** (edición 2)](https://example.com/manual%28edicion%202%29?version=2#capitulo)');
  expect(resultado).toContain('[*Campo al apéndice*](#docx-dest-1-1)');
  expect(resultado).toContain('[*campo al plano*](https://example.com/plano)');
  expect(resultado).toContain('[Otro documento](guias/otra.docx)');
  expect(resultado).toContain('[Plano por sección](https://example.com/plano#nueva)');
  expect(resultado).toContain('Referencia sin destino y referencia de catálogo.');
  expect(resultado).toContain('Destino del apéndice.\n\n<a id="docx-dest-1-1"></a>Destino del apéndice.');
  expect(resultado).toContain('| <a id="docx-dest-1-2"></a>B-17 | [A \\| B](mailto:equipo@example.com) y [**volver al apéndice**](#docx-dest-1-1) |');
  expect(lector.render(resultado)).toContain('<th>Código</th>\n<th>Consulta</th>');
  expect(lector.render(resultado)).toContain('<td><a href="mailto:equipo@example.com">A | B</a>');
  const { archivos: [unido] } = await run([file('uno.docx', muestra), file('dos.docx', muestra)], { unir: true });
  const lote = await unido.blob.text();
  for (const i of [1, 2]) {
    expect(lote).toContain(`[saltar a la fila](#docx-doc-${i}-docx-dest-1-2)`);
    expect(lote).toContain(`<a id="docx-doc-${i}-docx-dest-1-2"></a>B-17`);
  }
});

it('conserva la numeración, la jerarquía y los reinicios de las listas de Word', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/word-listas-referencia.docx', import.meta.url));
  const resultado = await text('listas.docx', muestra);
  const lector = new MarkdownIt('commonmark', { html: true });
  const tokens = lector.parse(resultado, {});
  expect(tokens.filter(t => t.type === 'ordered_list_open').map(t => [t.attrGet('start'), t.level])).toEqual([
    [9, 0], [31, 0], [null, 0], [null, 0],
  ]);
  const html = lector.render(resultado);
  expect(html).toContain('<ul>\n<li>Preparar el equipo.</li>\n</ul>');
  expect(html).toContain('9.c) Tarea heredada del estilo.');
  expect(html).toContain('10.b) Subapartado reiniciado.');
  expect(html).toContain('<h2>30. Encabezado numerado</h2>');
  expect(html).toContain('31 / iv. Numeración romana sustituida.');
  expect(html).toContain('31 / v. Segunda romana de la instancia.');
  expect(html).toContain('III. Primera sección romana.');
  expect(html).toContain('3.8. Inciso legal.');
  expect(html).toContain('4.9. Inciso que continúa.');
  expect(html).toContain('<p>Párrafo que cancela la numeración heredada.</p>');
  expect(html).toContain('<p>Formato explícito sin marcador.</p>');
  expect(html).toContain('AA. Primera letra doble.');
  expect(html).toContain('BB. Segunda letra doble.');
});

it('incrusta las imágenes de Word y comparte su definición con el mismo archivo en un EPUB', async () => {
  const word = readFileSync(new URL('../../../docs/paridad/word-ilustraciones-referencia.docx', import.meta.url));
  const epub = readFileSync(new URL('../../../docs/paridad/libro-ilustraciones-referencia.epub', import.meta.url));
  const png = Buffer.from(unzipSync(epub)['OPS/Imagenes/esquema azul']).toString('base64');
  const markdown = await text('ilustrado.docx', word);
  expect(markdown.match(/\]: data:image\//g)).toHaveLength(2);
  const html = new MarkdownIt('commonmark', { html: true }).enable('table').render(markdown);
  expect(html).toContain(`Antes del plano. <img src="data:image/png;base64,${png}" alt="Plano [azul] &amp; detalle" /> Después del plano.`);
  expect(html).toContain(`<td><img src="data:image/png;base64,${png}" alt="Copia del plano" /> Pie dentro de la tabla.</td>`);
  expect(html).toContain('<a href="https://example.com/lamina"><img src="data:image/jpeg;base64,');
  expect(html).toContain('<p>Imagen de un servidor externo</p>');
  const { archivos: [unido] } = await run([file('ilustrado.docx', word), file('libro.epub', epub)], { unir: true });
  const lote = await unido.blob.text();
  expect(lote.split(png)).toHaveLength(2);
  expect(new MarkdownIt('commonmark', { html: true }).render(lote)).toContain(`src="data:image/png;base64,${png}" alt="Copia del esquema"`);
});

it('PPTX sigue el orden real de diapositivas y coloca sus notas debajo', async () => {
  const resultado = await (await run([real('orden.pptx')])).archivos[0].blob.text();
  const diapositivas = resultado.split(/^<!-- Slide number: \d+ -->$/m).slice(1);
  expect(diapositivas).toHaveLength(3);
  expect(diapositivas[0]).toMatch(/Tercera\n\n### Notes:\nGuion de apertura para el equipo\.\n\nRevisar el total y pasar a preguntas\./);
  expect(diapositivas[1]).toMatch(/Primera\n\n### Notes:\nRecordatorio de la primera diapositiva\./);
  expect(diapositivas[2].trim()).toBe('# Segunda\n\nContenido Segunda');
  expect(resultado).not.toContain('Numeración de la página de notas');
});

it('PPTX incrusta las ilustraciones de las diapositivas y reutiliza las de Word', async () => {
  const corpus = new URL('../../../docs/paridad/', import.meta.url);
  const slides = readFileSync(new URL('powerpoint-ilustraciones-referencia.pptx', corpus));
  const word = readFileSync(new URL('word-ilustraciones-referencia.docx', corpus));
  const png = Buffer.from(unzipSync(word)['word/media/image1.png']).toString('base64');
  const markdown = await text('ilustrado.pptx', slides);
  expect(markdown.match(/\]: data:image\//g)).toHaveLength(2);
  expect(markdown.indexOf('Plano \\[azul\\] &amp; entrada')).toBeLessThan(markdown.indexOf('Fotografía enlazada'));
  expect(markdown.indexOf('Detalle de la entrada')).toBeLessThan(markdown.indexOf('Plano repetido en un grupo'));
  const visor = new MarkdownIt('commonmark');
  const html = visor.render(markdown);
  expect(html).toContain(`<img src="data:image/png;base64,${png}" alt="Plano [azul] &amp; entrada"`);
  expect(html).toContain(`<img src="data:image/png;base64,${png}" alt="Plano repetido en un grupo"`);
  expect(html).toContain('<a href="https://example.com/estudio%28a%29?dato=A%20B&amp;seccion=1"><img src="data:image/jpeg;base64,');
  expect(html).toContain('<p>Imagen facilitada por un servidor externo</p>');
  const { archivos: [unido] } = await run([file('guia.docx', word), file('ilustrado.pptx', slides)], { unir: true });
  const lote = await unido.blob.text();
  expect(lote.split(png)).toHaveLength(2);
  expect(visor.render(lote)).toContain(`src="data:image/png;base64,${png}" alt="Plano repetido en un grupo"`);
});

it('PPTX conserva los datos de gráficos combinados, de dispersión y de burbujas', async () => {
  const archivo = readFileSync(new URL('../../../docs/paridad/powerpoint-graficos-referencia.pptx', import.meta.url));
  const markdown = await text('graficos.pptx', archivo);
  const tablas = markdown.split(/\n\n/).filter(bloque => bloque.startsWith('| '));
  expect(tablas.map(tabla => tabla.split('\n'))).toEqual([
    ['| Category | 2025 \\| real | 2026 |', '| --- | --- | --- |', '| Zona Norte / Café \\| Local | 10.5 | 0 |',
      '| Zona Norte / Almacén |  | 12 |', '| Zona Sur / Taller | -3.25 | 4 |'],
    ['| Observación |', '| --- |', '| Fin del gráfico de ventas. |'],
    ['| Series | X | Y |', '| --- | --- | --- |', '| Turno A | 0.5 | -2 |', '| Turno A | 4 | 9.125 |', '| Turno B | 0.5 | 6 |'],
    ['| Series | X | Y | Size |', '| --- | --- | --- | --- |', '| Grupo Z | 3.125 | 8 | 24 |', '| Grupo Z | -1 | 0 | 5 |'],
  ]);
  const html = new MarkdownIt('commonmark').enable('table').render(markdown);
  expect(html).toContain('<h3>Chart: Balance de ventas [mensual]</h3>');
  expect(html).toContain('<h3>Chart: Ensayos XY</h3>');
  expect(html).toContain('<h3>Chart: Tamaño de grupos</h3>');
  expect(markdown.indexOf('| Grupo Z | -1 | 0 | 5 |')).toBeLessThan(markdown.indexOf('### Notes:'));
});

it('PPTX usa el orden de las series y mantiene separadas las categorías diferentes', async () => {
  const archivo = readFileSync(new URL('../../../docs/paridad/powerpoint-graficos-referencia.pptx', import.meta.url));
  const paquete = unzipSync(archivo);
  const parte = 'ppt/charts/chart1.xml';
  const grafico = new TextDecoder().decode(paquete[parte]);
  const reordenado = grafico.replace(/<c:order val="([01])"\/>/g, (_, valor) => `<c:order val="${Number(valor) === 0 ? 1 : 0}"/>`);
  paquete[parte] = strToU8(reordenado);
  const ordenado = await text('ordenado.pptx', zipSync(paquete));
  expect(ordenado).toContain('| Category | 2026 | 2025 \\| real |');
  expect(ordenado).toContain('| Zona Norte / Café \\| Local | 0 | 10.5 |');

  const distinto = grafico.replace(/<c:lineChart>.*?<\/c:lineChart>/s, linea => linea.replace('<c:v>Taller</c:v>', '<c:v>Muelle</c:v>'));
  paquete[parte] = strToU8(distinto);
  const separado = await text('separado.pptx', zipSync(paquete));
  expect(separado).toContain('| Category | 2025 \\| real |\n| --- | --- |');
  expect(separado).toContain('| Zona Sur / Taller | -3.25 |');
  expect(separado).toContain('| Category | 2026 |\n| --- | --- |');
  expect(separado).toContain('| Zona Sur / Muelle | 4 |');
});

it('PPTX lee ChartEx desde su caché o desde el libro adjunto que corresponde', async () => {
  const archivo = readFileSync(new URL('../../../docs/paridad/powerpoint-chartex-referencia.pptx', import.meta.url));
  const markdown = await text('chartex.pptx', archivo);
  const tablas = markdown.split(/\n\n/).filter(bloque => bloque.startsWith('| '));
  expect(tablas.map(tabla => tabla.split('\n'))).toEqual([
    ['| Category | Value |', '| --- | --- |', '| Saldo inicial | 24 |', '| Ventas \\| Norte | 12 |', '| Gastos | -5 |', '| Ajustes | 0 |'],
    ['| Category | Value |', '| --- | --- |', '| Región A / Costa \\| Este | 100 |', '| Región A / Interior |  |', '| Región B / Norte | -3 |'],
  ]);
  expect(markdown.indexOf('Chart: Previsión por regiones')).toBeLessThan(markdown.indexOf('Fin de los gráficos.'));
  expect(markdown).not.toContain('Aviso de compatibilidad');

  const paquete = unzipSync(archivo);
  const relaciones = 'ppt/charts/_rels/chartEx1.xml.rels';
  paquete[relaciones] = strToU8(new TextDecoder().decode(paquete[relaciones]).replace(
    'Target="../embeddings/datos.xlsx"', 'TargetMode="External" Target="https://example.com/datos.xlsx"'));
  const sinLibro = await text('chartex-remoto.pptx', zipSync(paquete));
  expect(sinLibro).toContain('[unsupported chart]');
  expect(sinLibro).not.toContain('Saldo inicial | 24');
  expect(sinLibro).toContain('| Región A / Costa \\| Este | 100 |');
});

it('DOCX distingue los encuadres de una misma imagen y normaliza sus proporciones', () => {
  const archivo = readFileSync(new URL('../../../docs/paridad/word-encuadres-referencia.docx', import.meta.url));
  const partes = unzipSync(archivo);
  const dibujos = todos(leerXml(partes['word/document.xml']), 'pic').map(geometriaImagenOffice);
  expect(dibujos).toEqual([
    undefined,
    { margenes: [.5, 0, 0, 0], giro: 90, invertirX: false, invertirY: false, proporcion: 2 / 3 },
    { margenes: [.5, 0, 0, 0], giro: 90, invertirX: false, invertirY: false, proporcion: 2 / 3 },
    { margenes: [0, 0, 0, 0], giro: 0, invertirX: true, invertirY: false, proporcion: 4 / 3 },
    { margenes: [0, 0, 0, .5], giro: 45, invertirX: false, invertirY: false, proporcion: 8 / 3 },
    { margenes: [-.25, 0, 0, 0], giro: 0, invertirX: false, invertirY: false, proporcion: 5 / 3 },
  ]);
});

it('DOCX entiende los encuadres VML y elige una sola rama cuando hay dibujos alternativos', async () => {
  const archivo = readFileSync(new URL('../../../docs/paridad/word-vml-referencia.docx', import.meta.url));
  const partes = unzipSync(archivo);
  const formas = todos(leerXml(partes['word/document.xml']), 'shape');
  const encuadres = formas.map(forma => geometriaImagenVml(hijo(forma, 'imagedata')!, forma));
  expect(encuadres).toEqual([
    { margenes: [.5, 0, 0, 0], giro: 90, invertirX: false, invertirY: false, proporcion: 2 / 3 },
    { margenes: [.5, 0, 0, 0], giro: 90, invertirX: false, invertirY: false, proporcion: 2 / 3 },
    { margenes: [0, 0, 0, 0], giro: 0, invertirX: true, invertirY: false, proporcion: 4 / 3 },
    undefined,
    { margenes: [0, 0, .5, 0], giro: 0, invertirX: false, invertirY: false, proporcion: 2 / 3 },
  ]);
  const markdown = await text('vml.docx', archivo);
  const html = new MarkdownIt('commonmark', { html: true }).enable('table').render(markdown);
  expect(html).toContain('<th></th>');
  expect(html).toContain('<td>Copia del encuadre</td>');
  expect(html).toContain('alt="Plano VML girado [90°]"');
  expect(html).toContain('alt="Encuadre VML en una celda"');
  expect(html).toContain('alt="Elección DrawingML"');
  expect(html).toContain('alt="Plano VML alternativo"');
  expect(html).not.toContain('Compatibilidad descartada');
  expect(html).not.toContain('Imagen BMP de la rama moderna');
});

it('numera las listas de un EPUB según la cascada de sus hojas de estilo', async () => {
  const muestra = readFileSync(new URL('../../../docs/paridad/libro-listas-css-referencia.epub', import.meta.url));
  const resultado = await text('manual.epub', muestra);
  expect(resultado.split('\n').filter(linea => /^\s*(?:-|\d+[.)]) /.test(linea)).map(linea => linea.trim())).toEqual([
    '- A\\. Abrir el registro 17',
    '- B\\. Contar los bultos',
    '- C\\. Firmar el acta',
    '1. Zona norte',
    '- i\\. Muelle uno',
    '- ii\\. Muelle dos',
    '2. Zona sur',
    '- Z\\. Plazo de aviso',
    '- AA\\. Plazo de cierre',
    '- 01\\. Lectura 39',
    '- 02\\. Recuento',
    '- i\\. Entrada',
    '- ii\\. Salida',
    '- A\\. Llave',
    '- B\\. Candado',
    '1. Primera',
    '2. Segunda',
    '- a\\. Viñeta con letra',
    '- I\\. Uno romano',
    '- II\\. Dos romano',
    '1. Uno decimal',
    '- I\\. Romano',
    '2. Decimal',
  ]);
});

it('admite el DOCTYPE de un estándar y rechaza el que declara entidades', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>';
  const estandar = '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">';
  expect(prepararSvgEpub(estandar + svg)?.serializar()).toBe(prepararSvgEpub(svg)!.serializar());
  expect(prepararSvgEpub('<!DOCTYPE svg [<!ENTITY color "red">]>' + svg)).toBeUndefined();
});

it('una página HTML da el mismo Markdown que en Flask', async () => {
  const paridad = new URL('../../../docs/paridad/', import.meta.url);
  const pagina = readFileSync(new URL('html-a-markdown-referencia.html', paridad));
  expect(await text('pagina.html', pagina)).toBe(readFileSync(new URL('html-a-markdown-esperado.md', paridad), 'utf8'));
  const latin1 = Uint8Array.from('<meta charset="iso-8859-1"><p>Señal cañón</p>', c => c.charCodeAt(0));
  expect((await text('antigua.html', latin1)).trim()).toBe('Señal cañón');
});

const hojas = new URL('../../../docs/paridad/hojas/', import.meta.url);
const hojasEsperadas: Record<string, string[]> = JSON.parse(readFileSync(new URL('esperado.json', hojas), 'utf8'));

// `backend/tests/test_a_markdown.py` compara los mismos archivos con el mismo resultado.
it.each(Object.keys(hojasEsperadas))('textos y hojas de cálculo: %s', async nombre => {
  expect((await text(nombre, readFileSync(new URL(nombre, hojas)))).trimEnd().split('\n')).toEqual(hojasEsperadas[nombre]);
});

const paridad = new URL('../../../docs/paridad/', import.meta.url);
const pdfEsperados: Record<string, string[]> = JSON.parse(readFileSync(new URL('pdf-a-markdown-esperado.json', paridad), 'utf8'));

// `backend/tests/test_a_markdown.py` compara los mismos PDF con el mismo resultado.
it.each(Object.keys(pdfEsperados))('PDF a Markdown: %s', async nombre => {
  expect((await text('muestra.pdf', readFileSync(new URL(nombre, paridad)))).trim().split('\n')).toEqual(pdfEsperados[nombre]);
});

it.each(['word-formato-referencia.docx', 'word-titulos-espanol-referencia.docx', 'powerpoint-formato-referencia.pptx'])(
  '%s conserva el formato igual que en la Web', async nombre => {
    // `backend/tests/test_a_markdown.py` compara las mismas muestras con el mismo `.md`.
    const esperado = readFileSync(`../docs/paridad/${nombre}.md`, 'utf8');
    expect(await text(nombre, readFileSync(`../docs/paridad/${nombre}`))).toBe(esperado);
  });
