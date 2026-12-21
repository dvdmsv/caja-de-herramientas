import {it,expect,vi} from 'vitest';
import * as m from 'mupdf';
import { readFile } from 'node:fs/promises';
import {comprimirPdf} from '../../src/app/core/local/comprimir-pdf';
import {guardarPdf} from '../../src/app/core/local/pdf';

function fixture(w=2400,h=300,alpha=false,noisyAlpha=false) {
 const doc=new m.PDFDocument(),pix=new m.Pixmap(m.ColorSpace.DeviceRGB,[0,0,w,h],alpha),data=pix.getPixels(),n=alpha?4:3;
 let seed=123456;
 const colors=[[230,20,20],[20,230,20],[20,20,230],[230,230,20]];
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   seed=(Math.imul(seed,1664525)+1013904223)>>>0;
   const c=colors[(y>=h/2?2:0)+(x>=w/2?1:0)],i=(y*w+x)*n;
   for(let k=0;k<3;k++)data[i+k]=c[k]-(seed>>>24)%20;
   if(alpha){data[i+3]=noisyAlpha?(seed>>>24):128;for(let k=0;k<3;k++)data[i+k]=Math.floor(data[i+k]*data[i+3]/255);}
 }
 const image=new m.Image(pix),im=doc.addImage(image),font=new m.Font('Helvetica'),f=doc.addSimpleFont(font);
 const pg=doc.addPage([0,0,400,400],0,{Font:{F:f},XObject:{Im:im}},'q 360 0 0 200 20 20 cm /Im Do Q BT /F 15 Tf 20 350 Td (Texto preservado) Tj ET');doc.insertPage(-1,pg);
 const page=doc.loadPage(0);page.createLink([20,30,120,50],'https://example.com').destroy();page.destroy();
 const blob=guardarPdf(doc);pg.destroy();f.destroy();font.destroy();im.destroy();image.destroy();pix.destroy();doc.destroy();return {name:'prueba.pdf',blob};
}
const run=(e:ReturnType<typeof fixture>,opciones:Record<string,unknown>={},slug='comprimir-pdf')=>comprimirPdf(m,{slug,archivos:[e],opciones},()=>{});
function imageInfo(doc:m.PDFDocument) {
 for(let i=1;i<doc.countObjects();i++) {const o=doc.newIndirect(i),s=o.get('Subtype');try{if(s.asName()==='Image'){const im=doc.loadImage(o);return im;}}finally{s.destroy();o.destroy();}}
 throw new Error('no image');
}
it('reduce imágenes grandes y conserva texto, enlaces y dimensiones de página',async()=>{
 const e=fixture(),r=await run(e,{nivel:'fuerte'});expect(r.archivos[0].blob.size).toBeLessThan(e.blob.size);
 const d=new m.PDFDocument(await r.archivos[0].blob.arrayBuffer()),p=d.loadPage(0),t=p.toStructuredText();
 expect(t.asText()).toContain('Texto preservado');expect(p.getBounds()).toEqual([0,0,400,400]);
 const links=p.getLinks();expect(links.map(l=>l.getURI())).toContain('https://example.com');links.forEach(l=>l.destroy());
 const img=imageInfo(d);expect(img.getWidth()).toBe(1100);img.destroy();t.destroy();p.destroy();d.destroy();
});
it('conserva posición y color de los cuatro cuadrantes al reducir',async()=>{
 const e=fixture(),r=await run(e,{nivel:'fuerte'}),d=new m.PDFDocument(await r.archivos[0].blob.arrayBuffer()),img=imageInfo(d),pix=img.toPixmap(),data=pix.getPixels(),w=pix.getWidth(),h=pix.getHeight(),n=pix.getNumberOfComponents();
 const colors=[[230,20,20],[20,230,20],[20,20,230],[230,230,20]];
 for(let q=0;q<4;q++){
  const x=Math.floor(w*(q%2?0.75:0.25)),y=Math.floor(h*(q>=2?0.75:0.25)),i=(y*w+x)*n;
  for(let k=0;k<3;k++)expect(Math.abs(data[i+k]-colors[q][k]),`quadrant ${q} channel ${k}: ${data[i+k]}`).toBeLessThan(45);
 }
 pix.destroy();img.destroy();d.destroy();
});
it('no altera la apariencia de imágenes con transparencia',async()=>{
 const e=fixture(300,200,true),r=await run(e,{nivel:'fuerte'});
 const render=async(blob:Blob)=>{const d=new m.PDFDocument(await blob.arrayBuffer()),p=d.loadPage(0),pix=p.toPixmap(m.Matrix.identity,m.ColorSpace.DeviceRGB,false);const bytes=pix.getPixels().slice();pix.destroy();p.destroy();d.destroy();return bytes;};
 expect(await render(r.archivos[0].blob)).toEqual(await render(e.blob));
});
it('el mínimo es repetible y un objetivo con ese tamaño se cumple',async()=>{
 const e=fixture();const a=await run(e,{},'comprimir-pdf/minimo'),b=await run(e,{},'comprimir-pdf/minimo');
 expect(a.datos).toEqual(b.datos);const minimo=Number(a.datos?.['minimo']);
 const r=await run(e,{objetivo_mb:minimo/1024/1024});expect(r.objetivo?.logrado).toBe(true);expect(r.archivos[0].blob.size).toBeLessThanOrEqual(minimo);
});
it('mide una pasada intermedia cuando la más fuerte vuelve a subir de tamaño', async () => {
  const entrada = fixture(500, 300);
  const codificar = m.Pixmap.prototype.asJPEG;
  const jpeg = vi.spyOn(m.Pixmap.prototype, 'asJPEG').mockImplementation(function (this: m.Pixmap, calidad) {
    return codificar.call(this, calidad === 65 ? 15 : 95);
  });
  try {
    const intermedia = await run(entrada, { paso: 3 }, 'comprimir-pdf/paso');
    const ultima = await run(entrada, { paso: 7 }, 'comprimir-pdf/paso');
    const bytes = intermedia.archivos[0].blob.size;
    expect(bytes).toBeLessThan(ultima.archivos[0].blob.size);
    const minimo = await run(entrada, {}, 'comprimir-pdf/minimo');
    expect(minimo.datos?.['minimo']).toBe(bytes);
    const ajustado = await run(entrada, { objetivo_mb: bytes / 1024**2 });
    expect(ajustado.objetivo).toEqual({ bytes, logrado: true });
    expect(ajustado.archivos[0].blob.size).toBe(bytes);
  } finally { jpeg.mockRestore(); }
});
it('informa de objetivos imposibles sin devolver algo más grande',async()=>{
 const e=fixture(120,120),r=await run(e,{objetivo_mb:0.0000001});
 expect(r.objetivo).toEqual({bytes:0,logrado:false});expect(r.archivos[0].blob.size).toBeLessThanOrEqual(e.blob.size);
});
it('si el original ya cabe conserva exactamente sus bytes',async()=>{
 const e=fixture(120,120),r=await run(e,{objetivo_mb:50});expect(await r.archivos[0].blob.arrayBuffer()).toEqual(await e.blob.arrayBuffer());
});
it('rechaza contraseña, documentos dañados, niveles inválidos y linearización directa en el worker',async()=>{
 const e=fixture(120,120);await expect(run(e,{nivel:'no'})).rejects.toThrow();await expect(run(e,{objetivo_mb:-1})).rejects.toThrow();await expect(run(e,{web:true})).rejects.toThrow('qpdf');
 const d=new m.PDFDocument(await e.blob.arrayBuffer());const blob=guardarPdf(d,{encrypt:'aes-256','user-password':'clave','owner-password':'clave'});d.destroy();
 await expect(run({...e,blob},{objetivo_mb:50})).rejects.toThrow('contraseña');
 await expect(run({...e,blob:new Blob(['bad'])})).rejects.toThrow();
});
it('no recomprime ni cambia a RGB la máscara alfa de una imagen transparente',async()=>{
 const e=fixture(300,200,true,true),r=await run(e,{nivel:'fuerte'}),d=new m.PDFDocument(await r.archivos[0].blob.arrayBuffer());
 try {
  let masks=0;
  for(let i=1;i<d.countObjects();i++) {
   const obj=d.newIndirect(i),smask=obj.get('SMask');
   try {if(!smask.isNull()){const cs=smask.get('ColorSpace'),filter=smask.get('Filter');try{masks++;expect(cs.asName()).toBe('DeviceGray');expect(filter.asName()).not.toBe('DCTDecode');}finally{cs.destroy();filter.destroy();}}}
   finally{obj.destroy();smask.destroy();}
  }
  expect(masks).toBe(1);
 }finally{d.destroy();}
});

it('reduce escaneos DCT y Flate grandes sin alterar las máscaras ni invertir el gris', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/compresion-escaneo-referencia.pdf', import.meta.url));
  const entrada = { name: 'escaneo.pdf', blob: new Blob([new Uint8Array(datos)]) };
  const salida = (await run(entrada, { nivel: 'media' })).archivos[0].blob;
  expect(salida.size).toBeLessThan(entrada.blob.size * 0.6);
  const original = new m.PDFDocument(new Uint8Array(datos));
  const doc = new m.PDFDocument(await salida.arrayBuffer());
  const paginas = [doc.findPage(0), doc.findPage(1), doc.findPage(2), original.findPage(1)];
  const recursos = paginas.map(pagina => pagina.getInheritable('Resources'));
  const imagen = (n: number, nombre: string) => recursos[n].get('XObject', nombre);
  try {
    for (const [i, nombre, alto] of [[0, 'Escaner', 1537], [2, 'Flate', 1481]] as const) {
      const recurso = imagen(i, nombre), w = recurso.get('Width'), h = recurso.get('Height'), filtro = recurso.get('Filter');
      try { expect([w.asNumber(), h.asNumber(), filtro.asName()]).toEqual([1600, alto, 'DCTDecode']); }
      finally { recurso.destroy(); w.destroy(); h.destroy(); filtro.destroy(); }
    }
    for (const nombre of ['Alfa', 'Color', 'Clave']) {
      const actual = imagen(1, nombre), anterior = imagen(3, nombre);
      const a = actual.readRawStream(), b = anterior.readRawStream();
      try { expect(a.asUint8Array()).toEqual(b.asUint8Array()); }
      finally { a.destroy(); b.destroy(); actual.destroy(); anterior.destroy(); }
    }
    const color = imagen(1, 'Color'), alfa = imagen(1, 'Alfa'), mascara = color.get('SMask');
    try { expect(mascara.asIndirect()).toBe(alfa.asIndirect()); }
    finally { color.destroy(); alfa.destroy(); mascara.destroy(); }
    const antes = imagen(3, 'Invertida'), despues = imagen(1, 'Invertida');
    const a = original.loadImage(antes), b = doc.loadImage(despues);
    const p = a.toPixmap(), q = b.toPixmap();
    try {
      expect(Math.abs(p.getPixels()[10 * p.getStride() + 10] - q.getPixels()[10 * q.getStride() + 10])).toBeLessThan(20);
      const intensidad = (pix: m.Pixmap) => {
        const muestras = pix.getPixels();
        return muestras.reduce((total, valor) => total + valor, 0) / muestras.length;
      };
      expect(Math.abs(intensidad(p) - intensidad(q))).toBeLessThan(3);
    } finally { p.destroy(); q.destroy(); a.destroy(); b.destroy(); antes.destroy(); despues.destroy(); }
  } finally {
    for (const recurso of [...recursos, ...paginas]) recurso.destroy();
    original.destroy(); doc.destroy();
  }
});

it('conserva la contraseña de propietario al medir y guardar una pasada para qpdf', async () => {
  const inicial = fixture();
  const doc = new m.PDFDocument(await inicial.blob.arrayBuffer());
  const blob = guardarPdf(doc, { encrypt: 'aes-256', 'owner-password': 'propietario', 'user-password': '', permissions: 4 });
  doc.destroy();
  const entrada = { name: 'con-permisos.pdf', blob };
  const minimo = Number((await run(entrada, {}, 'comprimir-pdf/minimo')).datos?.minimo);
  const normal = await run(entrada, { objetivo_mb: minimo / 1024**2 });
  const previaQpdf = await run(entrada, { nivel: 'media' }, 'comprimir-pdf/paso');
  expect(normal.objetivo?.logrado).toBe(true);
  expect(normal.archivos[0].blob.size).toBe(minimo);
  for (const resultado of [normal, previaQpdf]) {
    const salida = new m.PDFDocument(await resultado.archivos[0].blob.arrayBuffer());
    try {
      expect(salida.authenticatePassword('')).toBe(2);
      expect(salida.authenticatePassword('propietario') & 4).toBe(4);
    } finally { salida.destroy(); }
  }
});
