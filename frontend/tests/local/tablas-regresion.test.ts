import {describe,it,expect,vi} from 'vitest';
import * as m from 'mupdf';
import * as XLSX from 'xlsx';
import { readFile } from 'node:fs/promises';
import {guardarPdf} from '../../src/app/core/local/pdf';
import {extraerTablas,importe} from '../../src/app/core/local/extraer-tablas';


const line=(x:number,y:number,X:number,Y:number)=>`${x} ${y} m ${X} ${Y} l S\n`;
const txt=(x:number,y:number,s:string)=>`BT /F1 10 Tf ${x} ${y} Td (${s.replace(/([()\\])/g,'\\$1')}) Tj ET\n`;
function grid(x=40,y=400,w=100,h=30,values=[['Codigo','Importe'],['08001','1.234,56']]) {
 let s='0 G 1 w\n';
 for(let c=0;c<=2;c++)s+=line(x+c*w,y,x+c*w,y-2*h);
 for(let r=0;r<=2;r++)s+=line(x,y-r*h,x+2*w,y-r*h);
 for(let r=0;r<2;r++)for(let c=0;c<2;c++)s+=txt(x+c*w+5,y-r*h-18,values[r][c]);
 return s;
}
function pdf(contents:string,rotation=0) {
 const d=new m.PDFDocument(),font=new m.Font('Helvetica');
 const page=d.addPage([0,0,600,600],rotation as any,{Font:{F1:d.addSimpleFont(font)}},contents);
 d.insertPage(-1,page);const blob=guardarPdf(d);page.destroy();font.destroy();d.destroy();return {name:'tablas.pdf',blob};
}
async function run(contents:string,formato='json',rotation=0,inspect=false) {
 const e=pdf(contents,rotation);const result=await extraerTablas(m,{slug:'extraer-tablas'+(inspect?'/inspeccionar':''),archivos:[e],opciones:{formato}},()=>{});
 return result;
}
async function json(contents:string,rotation=0) {const r=await run(contents,'json',rotation);return JSON.parse(await r.archivos[0].blob.text());}

describe('Auditoria independiente tablas Android',()=>{
 it('conserva los importes que superan la precisión de Excel', async () => {
   const corpus = new URL('../../../docs/paridad/', import.meta.url);
   const name = 'tablas-precision-referencia.pdf';
   const bytes = await readFile(new URL(name, corpus));
   const esperado = JSON.parse(await readFile(new URL('tablas-precision-esperado.json', corpus), 'utf8'));
   const archivos = [{ name, blob: new Blob([new Uint8Array(bytes)]) }];
   const ejecutar = (formato: string) => extraerTablas(m, { slug: 'extraer-tablas', archivos, opciones: { formato } }, () => {});
   const json = await ejecutar('json');
   expect(JSON.parse(await json.archivos[0].blob.text())).toEqual(esperado);
   const xlsx = await ejecutar('xlsx');
   const libro = XLSX.read(await xlsx.archivos[0].blob.arrayBuffer());
   expect(libro.SheetNames).toEqual(['Página 1']);
   esperado.tablas[0].filas.forEach(([, valor]: [string, string | number], i: number) => {
     expect(libro.Sheets['Página 1'][`B${i + 1}`]).toMatchObject({ v: valor, t: typeof valor === 'string' ? 's' : 'n' });
   });
 });

 it('reparte un renglón por columnas y conserva la celda combinada de cada página', async () => {
   const bytes = await readFile(new URL('../../../docs/paridad/tablas-celdas-referencia.pdf', import.meta.url));
   const archivos = [{ name: 'tablas-celdas-referencia.pdf', blob: new Blob([new Uint8Array(bytes)]) }];
   const ejecutar = (slug: string, formato = 'json') => extraerTablas(m, { slug, archivos, opciones: { formato } }, () => {});
   const inspeccion = await ejecutar('extraer-tablas/inspeccionar');
   expect(inspeccion.datos).toEqual({ total: 2, tablas: [1, 2].map(pagina => ({ pagina, filas: 3, columnas: 3 })) });
   const json = await ejecutar('extraer-tablas');
   const tablas = JSON.parse(await json.archivos[0].blob.text()).tablas;
   expect(tablas).toEqual([
     { pagina: 1, indice: 1, filas: [['Pedido y total', '', 'Centro'], ['A001', 1234.56, 'Grupo Norte'], ['A002', -35.5, '']] },
     { pagina: 2, indice: 2, filas: [['Pedido y total', '', 'Centro'], ['A003', 1234.56, 'Grupo Sur'], ['A004', -35.5, '']] },
   ]);
   const xlsx = await ejecutar('extraer-tablas', 'xlsx');
   const libro = XLSX.read(await xlsx.archivos[0].blob.arrayBuffer());
   expect(libro.SheetNames).toEqual(['Página 1', 'Página 2']);
   expect(libro.Sheets['Página 1'].B2).toMatchObject({ t: 'n', v: 1234.56 });
   expect(libro.Sheets['Página 2'].C2).toMatchObject({ t: 's', v: 'Grupo Sur' });
 });

 it('iguala los datos y nombres de hoja de las tres tablas de la muestra común', async () => {
   const bytes = await readFile(new URL('../../../docs/paridad/tablas-referencia.pdf', import.meta.url));
   const archivos = [{ name: 'tablas-referencia.pdf', blob: new Blob([new Uint8Array(bytes)]) }];
   const extraer = (formato: string) => extraerTablas(m, { slug: 'extraer-tablas', archivos, opciones: { formato } }, () => {});
   const json = await extraer('json');
   expect(JSON.parse(await json.archivos[0].blob.text()).tablas).toEqual([
     { pagina: 1, indice: 1, filas: [['Código', 'Importe'], ['08001', 1234.56]] },
     { pagina: 1, indice: 2, filas: [['Producto', 'Descuento'], ['=1+2', -35.5]] },
     { pagina: 2, indice: 3, filas: [['Artículo', 'Porcentaje'], ['Partida Z', '45 %']] },
   ]);
   const xlsx = await extraer('xlsx');
   const libro = XLSX.read(await xlsx.archivos[0].blob.arrayBuffer());
   expect(libro.SheetNames).toEqual(['Página 1 · 1', 'Página 1 · 2', 'Página 2']);
   expect(libro.Sheets['Página 1 · 2'].A2).toMatchObject({ t: 's', v: '=1+2' });
   expect(libro.Sheets['Página 1 · 2'].A2.f).toBeUndefined();
 });

 it('extrae rejilla simple y tipa importes conservando codigos',async()=>{
   const r=await json(grid());expect(r.tablas).toHaveLength(1);expect(r.tablas[0].filas).toEqual([['Codigo','Importe'],['08001',1234.56]]);
 });
 it('inspeccion coincide con exportacion',async()=>{
   const r=await run(grid(),'xlsx',0,true);expect(r.datos).toEqual({total:1,tablas:[{pagina:1,filas:2,columnas:2}]});expect(r.archivos).toEqual([]);
 });
 it('separa dos rejillas desconectadas',async()=>{
   const r=await json(grid()+grid(320,400));expect(r.tablas).toHaveLength(2);expect(r.tablas.map((t:any)=>t.filas)).toEqual([[['Codigo','Importe'],['08001',1234.56]],[['Codigo','Importe'],['08001',1234.56]]]);
 });
 it('no inventa tablas en texto alineado sin bordes',async()=>{
   const r=await run(txt(45,382,'Codigo')+txt(145,382,'Importe')+txt(45,352,'08001')+txt(145,352,'1.234,56'),'json',0,true);expect(r.datos?.['total']).toBe(0);
 });
 it('no convierte marco sencillo en tabla',async()=>{
   const r=await run('40 340 200 60 re S\n'+txt(45,382,'Aviso importante')+txt(45,352,'Texto dentro del recuadro'),'json',0,true);expect(r.datos?.['total']).toBe(0);
 });
 it.each([90,180,270])('lee derecha una tabla en una página con Rotate %s',async rotation=>{
   const r=await json(grid(),rotation);expect(r.tablas).toHaveLength(1);expect(r.tablas[0].filas).toEqual([['Codigo','Importe'],['08001',1234.56]]);
 });
 it('xlsx almacena codigos como texto e importes como numeros',async()=>{
   const r=await run(grid(),'xlsx');const book=XLSX.read(await r.archivos[0].blob.arrayBuffer());const sheet=book.Sheets[book.SheetNames[0]];
   expect(sheet.A2.t).toBe('s');expect(sheet.A2.v).toBe('08001');expect(sheet.B2.t).toBe('n');expect(sheet.B2.v).toBe(1234.56);
 });
 it('csv BOM punto y coma y escape de comillas',async()=>{
   const r=await run(grid(40,400,100,30,[['A;B','C"D'],['08001','12,50']]),'csv');
   expect([...new Uint8Array(await r.archivos[0].blob.slice(0,3).arrayBuffer())]).toEqual([239,187,191]);expect(await r.archivos[0].blob.text()).toBe('"A;B";"C""D"\r\n08001;12,50\r\n');
 });
 it('markdown escapa datos como texto',async()=>{
   const r=await run(grid(40,400,140,30,[['<script>x</script>','A|B'],['08001','12,50']]),'markdown');
   const s=await r.archivos[0].blob.text();expect(s).toContain('## Tabla 1 · Página 1');expect(s).toContain('A\\|B');expect(s).not.toContain('<script>');
 });
 it('numero español sin corromper codigos y porcentajes',()=>{
   expect(['08001','2026','45 %','(12,00','1.23','12345678'].map(importe)).toEqual(['08001','2026','45 %','(12,00','1.23','12345678']);
   expect(['(1.234,56)','€ 12','12,50','1.234'].map(importe)).toEqual([-1234.56,12,12.5,1234]);
 });
 it('conserva los importes fuera del rango o de la precisión de Excel', () => {
   const importes = ['0,1234567890123456', '0,' + '0'.repeat(308) + '1', '€ 1' + '0'.repeat(308)];
   expect(importes.map(importe)).toEqual(importes);
   expect(importe('1.000.000.000.000.000,00')).toBe(1e15);
 });
 it('respeta texto largo en celda combinada sin desplazarlo a otra columna',async()=>{
   let s=line(40,400,240,400)+line(40,370,240,370)+line(40,340,240,340)+line(40,400,40,340)+line(240,400,240,340)+line(140,370,140,340);
   s+=txt(75,382,'Cabecera combinada muy larga')+txt(45,352,'Dato A')+txt(145,352,'Dato B');
   const r=await json(s);expect(r.tablas[0].filas[0][0]).toBe('Cabecera combinada muy larga');expect(r.tablas[0].filas[0][1]).toBe('');
 });
 it('no inventa celdas a partir de ejes y marcas de grafico',async()=>{
   const s=line(40,400,40,340)+line(40,340,240,340)+line(140,335,140,345)+line(240,335,240,345)+line(35,370,45,370)+line(35,400,45,400)+txt(50,382,'Serie A')+txt(150,382,'Serie B')+txt(50,352,'10')+txt(150,352,'20');
   const r=await run(s,'json',0,true);expect(r.datos?.['total']).toBe(0);
 });
 it('extrae factura con cuatro columnas y cinco filas como Windows',async()=>{
   const rows=[['Concepto','Uds','Precio','Importe'],['Horas de desarrollo','12','45,00','540,00'],['Licencia anual','1','1.200,00','1.200,00'],['Descuento','1','(120,00)','(120,00)'],['Total','','','1.620,00']];
   let contents='0 G 0.7 w\n';
   for(let i=0;i<rows.length;i++){let x=60;for(let j=0;j<4;j++){const w=[150,50,90,90][j];contents+=`${x} ${500-(i+1)*24} ${w} 24 re S\n`+txt(x+4,500-i*24-16,rows[i][j]);x+=w;}}
   contents+='60 280 340 60 re S\n'+txt(66,320,'Aviso: esto es un recuadro, no una tabla.');
   const blob=pdf(contents).blob;
   const r=await extraerTablas(m,{slug:'extraer-tablas',archivos:[{name:'factura.pdf',blob}],opciones:{formato:'json'}},()=>{});
   const j=JSON.parse(await r.archivos[0].blob.text());expect(j.tablas).toHaveLength(1);expect(j.tablas[0].filas).toEqual([
     ['Concepto','Uds','Precio','Importe'],['Horas de desarrollo','12',45,540],['Licencia anual','1',1200,1200],['Descuento','1',-120,-120],['Total','','',1620]
   ]);
 });
 it.each(['docx', null, ['xlsx'], { formato: 'xlsx' }].map(formato => ({ formato })))('rechaza $formato al exportar y lo ignora al inspeccionar', async ({ formato }) => {
   const peticion = { slug: 'extraer-tablas', archivos: [pdf(grid())], opciones: { formato } };
   await expect(extraerTablas(m, peticion, () => {})).rejects.toMatchObject({ estado: 400,
     message: 'Opción no válida para "formato". Admitidas: csv, json, markdown, xlsx.' });
   await expect(extraerTablas(m, { ...peticion, slug: 'extraer-tablas/inspeccionar' }, () => {})).resolves.toMatchObject({ datos: { total: 1 } });
 });
 it('distingue PDF dañado o vacío de un PDF sin tablas', async () => {
   const vacio = new m.PDFDocument();
   const sinPaginas = { name: 'vacio.pdf', blob: guardarPdf(vacio) };
   vacio.destroy();
   const roto = { name: 'roto.pdf', blob: new Blob(['%PDF-1.7\ntruncado\n%%EOF\n']) };
   const ejecutar = (entrada: ReturnType<typeof pdf>, slug = 'extraer-tablas') =>
     extraerTablas(m, { slug, archivos: [entrada], opciones: {} }, () => {});
   await expect(ejecutar(roto)).rejects.toMatchObject({ estado: 422, message: 'No se ha podido abrir el PDF. Puede estar dañado.' });
   await expect(ejecutar(sinPaginas)).rejects.toMatchObject({ estado: 422, message: 'El PDF no tiene páginas.' });
   const sinTablas = pdf(txt(45, 382, 'Un texto'));
   const contarPaginas = vi.spyOn(m.PDFDocument.prototype, 'countPages').mockImplementationOnce(() => {
     throw new Error('Invalid number of pages');
   });
   try {
     await expect(ejecutar(sinTablas)).rejects.toMatchObject({ estado: 422, message: 'No se ha podido abrir el PDF. Puede estar dañado.' });
   } finally { contarPaginas.mockRestore(); }
   await expect(ejecutar(sinTablas, 'extraer-tablas/inspeccionar')).resolves.toMatchObject({ datos: { total: 0 } });
   await expect(ejecutar(sinTablas)).rejects.toMatchObject({ estado: 422, message: expect.stringContaining('tabla dibujada') });
 });
 it('devuelve 422 para un PDF protegido y 413 al detectar la tabla número 301', async () => {
   const documento = new m.PDFDocument();
   const fuente = new m.Font('Helvetica'), referencia = documento.addSimpleFont(fuente);
   try {
     const ejecutar = (blob: Blob) => extraerTablas(m, { slug: 'extraer-tablas/inspeccionar',
       archivos: [{ name: 'tablas.pdf', blob }], opciones: {} }, () => {});
     for (let i = 0; i < 301; i++) {
       const pagina = documento.addPage([0, 0, 600, 600], 0, { Font: { F1: referencia } }, grid());
       try { documento.insertPage(-1, pagina); }
       finally { pagina.destroy(); }
     }
     await expect(ejecutar(guardarPdf(documento))).rejects.toMatchObject({ estado: 413, message: expect.stringContaining('más de 300 tablas') });
     const protegido = guardarPdf(documento, { encrypt: 'aes-256', 'owner-password': 'propietaria', 'user-password': 'lectora' });
     await expect(ejecutar(protegido)).rejects.toMatchObject({ estado: 422, message: expect.stringContaining('contraseña') });
   } finally { referencia.destroy(); fuente.destroy(); documento.destroy(); }
 });
 it('rechaza archivo no PDF por extension',async()=>{
   const e=pdf(grid());await expect(extraerTablas(m,{slug:'extraer-tablas',archivos:[{...e,name:'documento.txt'}],opciones:{}},()=>{})).rejects.toMatchObject({ estado: 400 });
 });
 it('extrae el inventario exportado por Calc con la cabecera de la página siguiente', async () => {
   const bytes = await readFile(new URL('../../../docs/paridad/tablas-calc-referencia.pdf', import.meta.url));
   const archivos = [{ name: 'tablas-calc-referencia.pdf', blob: new Blob([new Uint8Array(bytes)]) }];
   const ejecutar = (slug: string) => extraerTablas(m, { slug, archivos, opciones: { formato: 'json' } }, () => {});
   const recuentos = [6, 6, 6, 6, 6, 39, 21];
   const inspeccion = await ejecutar('extraer-tablas/inspeccionar');
   expect(inspeccion.datos).toEqual({ total: 7, tablas: recuentos.map((filas, i) => ({ pagina: i + 1, filas, columnas: 4 })) });
   const resultado = await ejecutar('extraer-tablas');
   const { tablas } = JSON.parse(await resultado.archivos[0].blob.text()) as {
     tablas: { pagina: number; indice: number; filas: (string | number)[][] }[];
   };
   expect(tablas.map(t => [t.pagina, t.indice, t.filas.length])).toEqual(recuentos.map((filas, i) => [i + 1, i + 1, filas]));
   const inventario = [
     ['Inventario mensual', '', '', ''], ['Referencia', 'Descripción', 'Unidades', 'Importe'],
     ['08001', 'Material de reposición', '12', 1234.56],
     ['08002', 'Conector industrial resistente al agua', '3', -35.5],
     ['08003', 'Tornillería', '20', 45.75], ['Total', '', '', 1244.81],
   ];
   for (const tabla of tablas.slice(0, 5)) expect(tabla.filas).toEqual(inventario);
   expect(tablas[5].filas.slice(0, 6)).toEqual(inventario);
   expect(tablas[6].filas.slice(0, 2)).toEqual(inventario.slice(0, 2));
   const continuacion = Array.from({ length: 52 }, (_, i) => String(i + 7).padStart(3, '0'));
   expect([...tablas[5].filas.slice(6), ...tablas[6].filas.slice(2)])
     .toEqual(continuacion.map(n => [`L-${n}`, `Artículo de la serie ${n}`, '3', 19.95]));
 });
});

const muestrasDeTablas = new URL('../../../docs/paridad/tablas/', import.meta.url);
const tablasEsperadas: Record<string, object> = JSON.parse(await readFile(new URL('esperado.json', muestrasDeTablas), 'utf8'));

// `backend/tests/test_tablas.py` compara los mismos PDF con el mismo resultado.
it.each(Object.keys(tablasEsperadas))('tablas de cada estilo: %s', async nombre => {
  const entrada = { name: nombre, blob: new Blob([new Uint8Array(await readFile(new URL(nombre, muestrasDeTablas)))]) };
  const extraer = () => extraerTablas(m, { slug: 'extraer-tablas', archivos: [entrada], opciones: { formato: 'json' } }, () => {});
  if ('error' in tablasEsperadas[nombre]) return expect(extraer()).rejects.toMatchObject({ estado: 422 });
  const { archivos: [salida] } = await extraer();
  expect(JSON.parse(await salida.blob.text())).toEqual(tablasEsperadas[nombre]);
});
