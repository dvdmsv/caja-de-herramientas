import {describe,it,expect} from 'vitest';
import * as m from 'mupdf';
import {unzipSync,strFromU8} from 'fflate';
import {JSDOM} from 'jsdom';
import {readFile} from 'node:fs/promises';
import {pdfWord} from '../../src/app/core/local/pdf-a-word';
import {guardarPdf} from '../../src/app/core/local/pdf';

const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const tags=(node:Document|Element,name:string)=>Array.from(node.getElementsByTagNameNS(ns,name));
const text=(x:Document|Element)=>tags(x,'t').map(n=>n.textContent).join('');
function documento(paginas=['BT /F1 12 Tf 40 500 Td (Texto editable) Tj ET'],imagen=false,soloImagen=false,transform='80 0 0 40 40 400') {
 const d=new m.PDFDocument(),fonts=['Helvetica','Helvetica-Bold','Helvetica-Oblique'].map(n=>new m.Font(n));
 const fontDict=Object.fromEntries(fonts.map((f,i)=>['F'+(i+1),d.addSimpleFont(f)]));
 let img:m.Image|undefined,ref:m.PDFObject|undefined;
 if(imagen){const pix=new m.Pixmap(m.ColorSpace.DeviceRGB,[0,0,80,40],false);const pixels=pix.getPixels();for(let y=0;y<40;y++)for(let x=0;x<80;x++){const i=(y*80+x)*3;pixels[i]=x<40?255:0;pixels[i+1]=0;pixels[i+2]=x<40?0:255;}img=new m.Image(pix.asPNG());ref=d.addImage(img);pix.destroy();}
 for(const contenido of paginas){const p=d.addPage([0,0,600,600],0,{Font:fontDict,...(ref?{XObject:{Im:ref}}:{})},(soloImagen?'':contenido)+(ref?`\nq ${transform} cm /Im Do Q` :''));d.insertPage(-1,p);p.destroy();}
 d.setMetaData('info:Title','Título de prueba');d.setMetaData('info:Author','María');
 const e={name:'prueba.pdf',blob:guardarPdf(d)};ref?.destroy();img?.destroy();for(const f of fonts)f.destroy();d.destroy();return e;
}
const run=(entradas=[documento()])=>pdfWord(m,{slug:'pdf-a-word',archivos:entradas,opciones:{}},()=>{});
async function docx(e=documento(),nombre='salida') {
 const r=await run([e]),bytes=new Uint8Array(await r.archivos[0].blob.arrayBuffer());

 const zip=unzipSync(bytes),document=new JSDOM(strFromU8(zip['word/document.xml']),{contentType:'text/xml'}).window.document;
 return {r,zip,document};
}

describe('Auditoria independiente Word editable',()=>{
 it('genera ZIP DOCX con texto editable y relaciones',async()=>{
  const {r,zip,document}=await docx();expect(r.archivos[0].name).toBe('prueba.docx');expect(text(document)).toBe('Texto editable');expect(tags(document,'r')).not.toHaveLength(0);
  expect(zip['[Content_Types].xml']).toBeDefined();expect(zip['_rels/.rels']).toBeDefined();expect(zip['word/_rels/document.xml.rels']).toBeDefined();
 });
 it('preserva caracteres españoles y XML escapado',async()=>{
  const contenido='BT /F1 12 Tf 40 500 Td <45737061f16f6c3a20e1e9edf3fa20bf5175e93f203c41202620423e> Tj ET';
  const {document}=await docx(documento([contenido]),'espanol');expect(text(document)).toBe('Español: áéíóú ¿Qué? <A & B>');
 });
 it('preserva negrita cursiva y tamaño de texto',async()=>{
  const s='BT /F2 18 Tf 40 500 Td (Negrita) Tj ET\nBT /F3 12 Tf 40 470 Td (Cursiva) Tj ET';
  const {document}=await docx(documento([s]),'estilos');const runs=tags(document,'r');
  const bold=runs.find(r=>text(r)==='Negrita')!,italic=runs.find(r=>text(r)==='Cursiva')!;
  expect(tags(bold,'b')).toHaveLength(1);expect(tags(italic,'i')).toHaveLength(1);expect(tags(bold,'sz')[0].getAttributeNS(ns,'val')).toBe('36');
 });
 it('conserva título y autor en propiedades del DOCX',async()=>{
  const {zip}=await docx();const core=new JSDOM(strFromU8(zip['docProps/core.xml']),{contentType:'text/xml'}).window.document;
  expect(core.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/','title')[0].textContent).toBe('Título de prueba');expect(core.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/','creator')[0].textContent).toBe('María');
 });
 it('conserva el texto y el destino de enlaces externos en párrafos y celdas', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/word-enlaces-referencia.pdf', import.meta.url));
  const {document, zip} = await docx({ name: 'enlaces.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const relaciones = new JSDOM(strFromU8(zip['word/_rels/document.xml.rels']), { contentType: 'text/xml' }).window.document;
  const destinos = new Map(Array.from(relaciones.getElementsByTagName('Relationship'))
   .filter(n => n.getAttribute('TargetMode') === 'External')
   .map(n => [n.getAttribute('Id'), n.getAttribute('Target')]));
  const id = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const enlaces = tags(document, 'hyperlink').filter(enlace => enlace.hasAttributeNS(id, 'id'));
  expect(enlaces.map(enlace => [text(enlace), destinos.get(enlace.getAttributeNS(id, 'id'))])).toEqual([
   ['anexo técnico', 'https://example.com/anexo?exp=AR-004&vista=detalle'],
   ['Escribe al equipo', 'mailto:equipo@example.com?subject=Revisi%C3%B3n'],
   ['llama a central', 'tel:+34910000000'],
   ['archivo histórico', 'ftp://example.com/archivo'],
   ['Ficha del expediente', 'https://example.com/expedientes/AR-004'],
  ]);
  expect(tags(enlaces[0], 'b').filter(n => !['false', '0'].includes(n.getAttributeNS(ns, 'val') ?? ''))).toHaveLength(1);
  expect(tags(enlaces[0], 'i').filter(n => !['false', '0'].includes(n.getAttributeNS(ns, 'val') ?? ''))).toHaveLength(1);
  expect(tags(tags(document, 'tbl')[0], 'hyperlink')).toEqual([enlaces[4]]);
  expect(tags(document, 'p').map(text)).toContain('Consulta el anexo técnico antes de enviar.');
  expect(tags(document, 'p').map(text)).toContain('Abre el archivo histórico o ve al apéndice.');
 });
 it('conserva los saltos internos y coloca marcadores distintos junto a sus destinos', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/word-saltos-internos-referencia.pdf', import.meta.url));
  const {document} = await docx({ name: 'saltos.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const inicios = tags(document, 'bookmarkStart');
  const marcas = new Map(inicios.map(marca => {
   const fin = marca.nextElementSibling!;
   expect(fin.localName).toBe('bookmarkEnd');
   expect(fin.getAttributeNS(ns, 'id')).toBe(marca.getAttributeNS(ns, 'id'));
   return [marca.getAttributeNS(ns, 'name'), text(fin.nextElementSibling!).trim()];
  }));
  expect(new Set(inicios.map(marca => marca.getAttributeNS(ns, 'id'))).size).toBe(3);
  expect(marcas.size).toBe(3);
  const internos = tags(document, 'hyperlink').filter(enlace => enlace.hasAttributeNS(ns, 'anchor'));
  expect(Object.fromEntries(internos.map(enlace => [text(enlace).trim(), marcas.get(enlace.getAttributeNS(ns, 'anchor'))]))).toEqual({
   've al apéndice': 'Apéndice de la guía',
   'Volver a la guía': 'Guía de consulta con enlaces',
   'Ir al detalle': 'Detalle de la revisión del expediente.',
   'Volver por nombre': 'Guía de consulta con enlaces',
  });
 });
 it('crea tabla editable con posiciones de celdas correctas',async()=>{
  let s='40 340 200 60 re S\n140 340 m 140 400 l S\n40 370 m 240 370 l S\n';
  for(const [x,y,v] of [[74,382,'Codigo'],[145,382,'Valor'],[45,352,'08001'],[145,352,'12,50']] as const)s+=`BT /F1 10 Tf ${x} ${y} Td (${v}) Tj ET\n`;
  const {document}=await docx(documento([s]),'tabla');expect(tags(document,'tbl')).toHaveLength(1);
  const celdas=tags(document,'tr').map(r=>tags(r,'tc'));
  expect(celdas.map(fila=>fila.map(text))).toEqual([['Codigo','Valor'],['08001','12,50']]);
  expect(tags(celdas[0][0],'jc')[0].getAttributeNS(ns,'val')).toBe('center');
  expect(tags(celdas[1][1],'jc')[0].getAttributeNS(ns,'val')).toBe('left');
 });
 it('incrusta imagen PNG real junto a texto editable',async()=>{
  const {zip,document}=await docx(documento(undefined,true),'imagen');const media=Object.entries(zip).filter(([p])=>p.startsWith('word/media/')&&p.endsWith('.png'));
  expect(media).toHaveLength(1);expect([...media[0][1].subarray(0,8)]).toEqual([137,80,78,71,13,10,26,10]);expect(tags(document,'drawing')).toHaveLength(1);expect(text(document)).toContain('Texto editable');
 });
 it('preserva orientación visual de imagen girada 90 grados',async()=>{
  const original=documento(undefined,true,false,'0 80 -40 0 100 400');
  const {zip,document}=await docx(original,'imagen-girada');const image=Object.entries(zip).find(([p])=>p.startsWith('word/media/')&&p.endsWith('.png'))!;
  const im=new m.Image(image[1]);const shape=document.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main','xfrm')[0];
  const rot=Number(shape?.getAttribute('rot')??0);
  try {expect(im.getWidth()<im.getHeight() || rot===90*60000 || rot===270*60000).toBe(true);}finally{im.destroy();}
 });
 it('inicia cada sección en una página nueva',async()=>{
  const {document}=await docx(documento(['BT /F1 12 Tf 40 500 Td (Primera) Tj ET','BT /F1 12 Tf 40 500 Td (Segunda) Tj ET']),'paginas');
  expect(text(document)).toBe('PrimeraSegunda');
  const secciones=tags(document,'sectPr');
  expect(secciones).toHaveLength(2);
  expect(secciones.every(seccion=>tags(seccion,'type')[0].getAttributeNS(ns,'val')==='nextPage')).toBe(true);
 });
 it('convierte varios archivos conservando nombres',async()=>{const e=documento();const r=await run([e,{...e,name:'segundo.pdf'}]);expect(r.archivos.map(x=>x.name)).toEqual(['prueba.docx','segundo.docx']);});
 it('conserva un escaneado como imagen dentro del DOCX',async()=>{
  const {document}=await docx(documento(undefined,true,true));
  expect(tags(document,'drawing')).toHaveLength(1);
  expect(tags(document,'t')).toHaveLength(0);
 });
 it('conserva el tamaño de cada página, reúne el párrafo y reproduce la rejilla desigual', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/word-referencia.pdf', import.meta.url));
  const {document} = await docx({ name: 'word.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const tamanos = tags(document,'pgSz');
  expect(tamanos.map(n=>[n.getAttributeNS(ns,'w'), n.getAttributeNS(ns,'h')])).toEqual([
   ['8400','12000'], ['12000','7200'], ['6400','4600'],
  ]);
  expect(tamanos[1].getAttributeNS(ns,'orient')).toBe('landscape');
  const parrafos = tags(document,'p').map(text);
  expect(parrafos).toContain('Este párrafo contiene una frase que sigue en una segunda línea de texto editable.');
  expect(parrafos).toContain('Párrafo separado.');
  const titulo = tags(document,'r').find(n => text(n) === 'Informe editable')!;
  const color = tags(titulo,'color')[0].getAttributeNS(ns,'val')!;
  expect(parseInt(color.slice(0,2),16)).toBeGreaterThan(170);
  expect(parseInt(color.slice(2,4),16)).toBeLessThan(32);
  expect(tags(document,'gridCol').map(n=>n.getAttributeNS(ns,'w'))).toEqual(['1200','2400','3200']);
  expect(tags(document,'gridSpan').some(n=>n.getAttributeNS(ns,'val')==='2')).toBe(true);
  expect(tags(document,'tr').map(n=>tags(n,'tc').map(text))).toEqual([
   ['Identificación','Cantidad'], ['08001','Estuche','12'], ['08002','Agenda','23'],
  ]);
  expect(tags(document,'drawing')).toHaveLength(1);
 });
 it('reconstruye dos columnas de Word con título y conclusión a todo el ancho', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/word-columnas-referencia.pdf', import.meta.url));
  const {document} = await docx({ name: 'columnas.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const parrafos = tags(document,'p').map(text).filter(Boolean);
  expect(parrafos).toEqual([
   'Informe de referencia con dos columnas editables',
   'Primera columna: punto de partida La lectura continúa en esta línea y termina en el margen izquierdo.',
   'Segunda columna: recomendaciones El orden se conserva al editar el texto y seguir leyendo hacia abajo.',
   'Conclusión común a las dos columnas del informe, con el cierre del documento.',
  ]);
  expect(tags(document,'cols').some(n=>n.getAttributeNS(ns,'num')==='2')).toBe(true);
  expect(tags(document,'type').filter(n=>n.getAttributeNS(ns,'val')==='continuous')).toHaveLength(2);
  expect(tags(document,'br').filter(n=>n.getAttributeNS(ns,'type')==='column')).toHaveLength(1);
 });
 it('reconstruye bloques de dos columnas antes y después de un párrafo a todo el ancho', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/word-bloques-columnas.pdf', import.meta.url));
  const {document} = await docx({ name: 'bloques.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const columnas = tags(document, 'cols').filter(n => n.getAttributeNS(ns, 'num') === '2');
  expect(columnas).toHaveLength(4);
  expect(tags(document, 'br').filter(n => n.getAttributeNS(ns, 'type') === 'column')).toHaveLength(4);
  expect(tags(document, 'type').filter(n => n.getAttributeNS(ns, 'val') === 'nextPage')).toHaveLength(2);
  const margenDerecho = columnas.map(col => ['w', 'space']
   .reduce((suma, atributo) => suma + Number(tags(col, 'col')[0].getAttributeNS(ns, atributo)), 0));
  expect(margenDerecho).toEqual([6220, 6220, 6220, 7220]);
  const paginas = tags(document, 'p').map(text).join(' ').split(/Informe de seguimiento con dos bloques a doble columna\. Página [12]/);
  expect(paginas).toHaveLength(3);
  for (const pagina of paginas.slice(1)) {
   const fragmentos = [
    'Alcance del proyecto', 'El responsable deja constancia', 'Calendario previsto',
    'Una copia firmada', 'Esta nota se aplica a los dos equipos', 'Método de contraste',
    'Al terminar se incorpora el resumen', 'Registro de las comprobaciones',
    'El acta queda disponible', 'Esta conclusión resume el alcance',
   ];
   const posiciones = fragmentos.map(fragmento => pagina.indexOf(fragmento));
   expect(posiciones.every((posicion, i) => posicion >= 0 && (i === 0 || posicion > posiciones[i - 1]))).toBe(true);
   expect(pagina.trim().split(/\s+/)).toHaveLength(201);
  }
 });
 it('rechaza selección vacía',async()=>{await expect(run([])).rejects.toThrow('Selecciona');});
 it('rechaza PDF corrupto',async()=>{await expect(run([{name:'roto.pdf',blob:new Blob(['%PDF basura'])}])).rejects.toThrow();});
 it('rechaza documento protegido',async()=>{const e=documento(),d=new m.PDFDocument(await e.blob.arrayBuffer());try{e.blob=guardarPdf(d,{encrypt:'aes-256','user-password':'secreto','owner-password':'owner'});}finally{d.destroy();}await expect(run([e])).rejects.toThrow('contraseña');});
 it('no entrega resultados parciales cuando falla el segundo archivo',async()=>{await expect(run([documento(),{name:'roto.pdf',blob:new Blob(['%PDF basura'])}])).rejects.toThrow();});
 it('reconstruye una tabla sin bordes y las parejas de concepto e importe', async () => {
   const bytes = await readFile(new URL('../../../docs/paridad/word-tabla-sin-bordes.pdf', import.meta.url));
   const { document } = await docx({ name: 'suministros.pdf', blob: new Blob([new Uint8Array(bytes)]) });
   const tablas = tags(document, 'tbl');
   expect(tablas).toHaveLength(1);
   expect(tags(tablas[0], 'tr').map(fila => tags(fila, 'tc').map(text))).toEqual([
     ['Referencia', 'Artículo', 'Unidades', 'Importe'],
     ['08001', 'Material de reposición', '12', '1.234,56'],
     ['08002', 'Conector industrial', '3', '(35,50)'],
     ['08030', 'Tornillería', '20', '45,75'],
     ['08042', 'Cable de alimentación', '1', '9,95'],
   ]);
   for (const fila of tags(tablas[0], 'tr').slice(1)) {
     expect(tags(fila, 'tc').map(celda => tags(celda, 'jc')[0].getAttributeNS(ns, 'val')))
       .toEqual(['left', 'left', 'right', 'right']);
   }
   const bordes = tags(tablas[0], 'tblBorders').flatMap(grupo => Array.from(grupo.children));
   expect(bordes).toHaveLength(6);
   expect(bordes.every(borde => ['none', 'nil'].includes(borde.getAttributeNS(ns, 'val') ?? ''))).toBe(true);
   const renglones = tags(document, 'p').filter(p => tags(p, 'r').some(r => tags(r, 'tab').length));
   expect(renglones.map(text)).toEqual([
     'ConceptoImporte', 'Repuestos1.234,56', 'Ajustes(35,50)', 'Transporte45,75', 'Total1.244,81',
   ]);
   expect(renglones.every(p => tags(p, 'tab').some(t => t.getAttributeNS(ns, 'val') === 'right'))).toBe(true);
   expect(tags(document, 'p').map(text)).toContain('Fin del resumen.');
   expect(tags(document, 'p').filter(p => text(p) === '08001')).toHaveLength(1);
 });
 it('conserva las cabeceras, las filas y los importes de una tabla que continúa en otra página', async () => {
   const bytes = await readFile(new URL('../../../docs/paridad/tablas-calc-referencia.pdf', import.meta.url));
   const { document } = await docx({ name: 'calc.pdf', blob: new Blob([new Uint8Array(bytes)]) });
   expect(tags(document, 'sectPr')).toHaveLength(7);
   const tablas = tags(document, 'tbl').map(tabla => tags(tabla, 'tr').map(fila => tags(fila, 'tc')));
   expect(tablas.map(filas => filas.length)).toEqual([6, 6, 6, 6, 6, 39, 21]);
   for (const filas of tablas) {
     expect(filas[0].map(text)).toEqual(['Inventario mensual']);
     expect(filas[1].map(text)).toEqual(['Referencia', 'Descripción', 'Unidades', 'Importe']);
     for (const fila of filas.slice(1)) {
       expect(tags(fila.at(-1)!, 'jc')[0].getAttributeNS(ns, 'val')).toBe('right');
     }
   }
   const descripcion = tablas[5][3][1];
   expect(tags(descripcion, 't').map(n => n.textContent)).toEqual(['Conector industrial', 'resistente al agua']);
   expect(tags(descripcion, 'br')).toHaveLength(1);
   const referencias = tablas.slice(5).flatMap(filas => filas.map(fila => text(fila[0]))).filter(valor => valor.startsWith('L-'));
   expect(referencias).toEqual(Array.from({ length: 52 }, (_, i) => 'L-' + String(i + 7).padStart(3, '0')));
 });
});
