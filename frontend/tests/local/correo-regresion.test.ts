import {describe,it,expect,vi} from 'vitest';
import * as m from 'mupdf';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {correoPdf, leerCorreo} from '../../src/app/core/local/correo';
const eml=(body='Cuerpo visible',more='')=>`From: Ana <ana@example.com>\r\nTo: Luis <luis@example.com>\r\nCc: copia@example.com\r\nSubject: =?UTF-8?B?UHJlc3VwdWVzdG8gZGVsIGHDsW8=?=\r\nDate: Fri, 30 Oct 2026 10:00:00 +0100\r\nMIME-Version: 1.0\r\n${more || 'Content-Type: text/plain; charset=utf-8'}\r\n\r\n${body}`;
const run=(source:string|Uint8Array,name='correo.eml')=>correoPdf(m,{slug:'correo-a-pdf',archivos:[{name,blob:new Blob([source as BlobPart])}],opciones:{}},()=>{});
async function text(blob:Blob){const d=new m.PDFDocument(await blob.arrayBuffer());let s='';try{for(let i=0;i<d.countPages();i++){const p=d.loadPage(i),st=p.toStructuredText();s+=st.asText();st.destroy();p.destroy();}}finally{d.destroy();}return s;}
const multipart=(parts:string[])=>eml(parts.map(p=>'--X\r\n'+p).join('\r\n')+'\r\n--X--','Content-Type: multipart/mixed; boundary=X');
const attachment=(name:string,data='AAECA//+')=>`Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${data}`;
describe('correo auditoria',()=>{
it('EML UTF8 cabeceras cuerpo y PDF',async()=>{const r=await run(eml('España, pingüino y acción'));expect(r.archivos[0].name).toBe('correo.pdf');const t=await text(r.archivos[0].blob);for(const s of ['Presupuesto del año','ana@example.com','luis@example.com','copia@example.com','España, pingüino y acción','2026'])expect(t).toContain(s);});
it('quoted printable ISO8859-1',async()=>{const r=await run(eml('Espa=F1a y caf=E9','Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable'));expect(await text(r.archivos[0].blob)).toContain('España y café');});
it('adjuntos bytes exactos y basename',async()=>{const r=await run(multipart(['Content-Type: text/plain\r\n\r\nCuerpo',attachment('../../prueba.bin')]));expect(r.archivos[1].name).toBe('prueba.bin');expect([...new Uint8Array(await r.archivos[1].blob.arrayBuffer())]).toEqual([0,1,2,3,255,254]);expect(await text(r.archivos[0].blob)).toContain('prueba.bin');});
it('nombres de adjuntos repetidos son unicos como Windows',async()=>{const r=await run(multipart(['Content-Type: text/plain\r\n\r\nCuerpo',attachment('datos.csv','dW5v'),attachment('datos.csv','ZG9z')]));expect(r.archivos.map(a=>a.name)).toEqual(['correo.pdf','datos.csv','datos-2.csv']);});
it('HTML activo remoto no se ejecuta ni solicita',async()=>{const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('network prohibited'));try{const r=await run(eml('<p>Contenido seguro</p><script>globalThis.CORREO_PWN=1</script><img src="https://example.com/pixel"><iframe src="https://example.com"></iframe>','Content-Type: text/html; charset=utf-8'));expect(await text(r.archivos[0].blob)).toContain('Contenido seguro');expect((globalThis as any).CORREO_PWN).toBeUndefined();expect(fetch).not.toHaveBeenCalled();}finally{fetch.mockRestore();}});
it.each(['','Esto es una nota cualquiera.\n'])('rechaza EML invalido %j',async(source)=>{await expect(run(source)).rejects.toThrow();});
it('rechaza extension incorrecta',async()=>{await expect(run(eml(),'nota.txt')).rejects.toThrow(/EML o MSG/);});
it('rechaza entrada ausente',async()=>{await expect(correoPdf(m,{slug:'correo-a-pdf',archivos:[],opciones:{}},()=>{})).rejects.toThrow();});
it('rechaza MSG invalido con error comprensible',async()=>{await expect(run(new Uint8Array(100),'malo.msg')).rejects.toThrow(/MSG|correo/i);});
it('MSG real cabeceras cuerpo fecha',async()=>{const bytes=readFileSync(new URL('../../../backend/tests/archivos/outlook.msg',import.meta.url));const r=await run(bytes,'outlook.msg');const t=await text(r.archivos[0].blob);for(const s of ['Test Email Message','test.sender@example.com','test.recipient@example.com','This is the body of the test email message'])expect(t).toContain(s);expect(t).toMatch(/Fecha:[^\n]*2024/);});
it('progreso completo por correo',async()=>{const fn=vi.fn();const r=await correoPdf(m,{slug:'correo-a-pdf',archivos:[{name:'a.eml',blob:new Blob([eml()])},{name:'b.eml',blob:new Blob([eml()])}],opciones:{}},fn);expect(r.archivos).toHaveLength(2);expect(fn.mock.calls).toEqual([[1,2],[2,2]]);});
});
it('la fecha usa el formato común y mantiene la hora y el huso del remitente',async()=>{const t=await text((await run(eml())).archivos[0].blob);expect(t).toContain('30/10/2026 10:00 (+0100)');});

it('conserva los datos de la muestra de correo que usa el backend', async () => {
  const bytes = readFileSync(new URL('../../../docs/paridad/correo-referencia.eml', import.meta.url));
  const { archivos } = await run(bytes, 'correo-referencia.eml');
  expect(archivos.map(a => a.name)).toEqual([
    'correo-referencia.pdf', 'adjunto-1.png', 'Acta.TXT', 'ACTA-2.txt', 'Mensaje inicial.eml',
  ]);
  const pdf = (await text(archivos[0].blob)).replace(/\s+/g, ' ');
  for (const contenido of ['Acta de reunión', '23/09/2026 10:25 (+0200)', 'Texto principal.',
    '100 €', 'Acta.TXT (8 B)', 'ACTA-2.txt (5 B)']) expect(pdf).toContain(contenido);
  expect(pdf).not.toContain('Contenido del correo reenviado.');
  expect(await archivos[2].blob.text()).toBe('original');
  expect(await archivos[3].blob.text()).toBe('copia');
  const reenviado = await leerCorreo(archivos[4]);
  expect(reenviado.texto).toContain('Contenido del correo reenviado.');
  expect(await reenviado.adjuntos[0].blob.text()).toBe('privado');
});

const corpus = new URL('../../../docs/paridad/correo/', import.meta.url);
const esperado: Record<string, { texto: string[]; adjuntos: string[][] }> = JSON.parse(readFileSync(new URL('esperado.json', corpus), 'utf8'));

// `backend/tests/test_correo.py` compara los mismos archivos con el mismo resultado.
it.each(Object.keys(esperado))('corpus de correos: %s', async nombre => {
  const { texto, adjuntos } = await leerCorreo({ name: nombre, blob: new Blob([new Uint8Array(readFileSync(new URL(nombre, corpus)))]) });
  expect(texto.split('\n')).toEqual(esperado[nombre].texto);
  expect(await Promise.all(adjuntos.map(async a => [a.name, a.blob.type,
    createHash('sha256').update(new Uint8Array(await a.blob.arrayBuffer())).digest('hex')]))).toEqual(esperado[nombre].adjuntos);
});
