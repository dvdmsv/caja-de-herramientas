import { it, expect } from 'vitest';
import * as m from 'mupdf';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { zlibSync } from 'fflate';
import { ejecutarPdf, guardarPdf } from '../../src/app/core/local/pdf';

function documento(jpeg:boolean) {
  const d=new m.PDFDocument(),pix=new m.Pixmap(m.ColorSpace.DeviceRGB,[0,0,120,100],false);
  pix.clear(100);
  const bytes=(jpeg?pix.asJPEG(90):pix.asPNG()).slice(),img=new m.Image(bytes),ref=d.addImage(img);
  const form=d.addStream('q 120 0 0 100 0 0 cm /Im Do Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,120,100],Resources:{XObject:{Im:ref}}});
  for(let i=0;i<2;i++) {const p=d.addPage([0,0,200,300],0,{XObject:{Form:form}},'/Form Do');d.insertPage(-1,p);p.destroy();}
  const blob=guardarPdf(d);form.destroy();ref.destroy();img.destroy();pix.destroy();d.destroy();
  return {bytes,entrada:{name:'fotos.pdf',blob}};
}
it('extrae un JPEG sin recomprimir y no repite recursos compartidos entre páginas',async()=>{
  const {bytes,entrada}=documento(true);
  const r=await ejecutarPdf(m,{slug:'extraer-imagenes',archivos:[entrada],opciones:{formato:'original'}},()=>{});
  expect(r.archivos).toHaveLength(1);expect(r.archivos[0].name).toBe('fotos-imagen-1.jpeg');
  expect(new Uint8Array(await r.archivos[0].blob.arrayBuffer())).toEqual(bytes);
});
it('convierte a PNG o JPG conservando dimensiones',async()=>{
  const {entrada}=documento(false);
  for(const formato of ['original','PNG','JPEG']) {
    const r=await ejecutarPdf(m,{slug:'extraer-imagenes',archivos:[entrada],opciones:{formato}},()=>{});
    const img=new m.Image(await r.archivos[0].blob.arrayBuffer());
    expect(img.getWidth()).toBe(120);expect(img.getHeight()).toBe(100);img.destroy();
  }
});
it('aplica el tamaño mínimo y valida opciones',async()=>{
  const {entrada}=documento(true);
  const run=(opciones:Record<string,unknown>)=>ejecutarPdf(m,{slug:'extraer-imagenes',archivos:[entrada],opciones},()=>{});
  await expect(run({lado_minimo:121})).rejects.toThrow('ninguna imagen');
  expect((await run({lado_minimo:-1})).archivos).toHaveLength(1);
  await expect(run({lado_minimo:'no'})).rejects.toThrow('mínimo');
  await expect(run({formato:'TIFF'})).rejects.toThrow('formato');
});

it('extrae el corpus PDF con JPEG transportado, JPEG 2000, transparencia y fax', async () => {
  const muestra = await readFile(new URL('../../../docs/paridad/imagenes-pdf-referencia.pdf', import.meta.url));
  const entrada = { name: 'imagenes.pdf', blob: new Blob([new Uint8Array(muestra)]) };
  const ejecutar = (formato: string) => ejecutarPdf(m, { slug: 'extraer-imagenes', archivos: [entrada], opciones: { formato } }, () => {});
  const original = await ejecutar('original');
  expect(original.archivos.map(a => a.name)).toEqual([
    'imagenes-imagen-1.jpeg', 'imagenes-imagen-2.png', 'imagenes-imagen-3.png', 'imagenes-imagen-4.jp2',
  ]);
  const bytes = await original.archivos[0].blob.arrayBuffer();
  expect(createHash('sha256').update(new Uint8Array(bytes)).digest('hex')).toBe('13a31a8795b5e633bbf8560815c934c0718c89b4ed727cd54c65f0540a931109');
  const jp2 = await original.archivos[3].blob.arrayBuffer();
  expect(createHash('sha256').update(new Uint8Array(jp2)).digest('hex')).toBe('c13df13227fbd2ce492e04f385f07cd3e122ea703a660eb33c9377119c488846');

  for (const [formato, resultados] of [['original', original], ['PNG', await ejecutar('PNG')], ['JPEG', await ejecutar('JPEG')]] as const) {
    for (const [i, archivo] of resultados.archivos.entries()) {
      const imagen = new m.Image(await archivo.blob.arrayBuffer());
      const pix = imagen.toPixmap();
      try {
        expect([pix.getWidth(), pix.getHeight()]).toEqual([[125, 110], [120, 100], [112, 108], [108, 106]][i]);
        if (i === 2) {
          const datos = pix.getPixels(), fila = 35 * pix.getStride(), canales = pix.getNumberOfComponents();
          expect(datos[fila + 25 * canales]).toBeGreaterThanOrEqual(250);
          expect(datos[fila + 80 * canales]).toBeLessThanOrEqual(5);
        }
        if (i !== 1) continue;
        const pixel = (x: number) => {
          const n = pix.getNumberOfComponents(), posicion = pix.getStride() * 25 + n * x;
          return [...pix.getPixels().slice(posicion, posicion + n)];
        };
        if (formato === 'JPEG') expect(pixel(10).slice(0, 3).every(v => v >= 250)).toBe(true);
        else expect([10, 55, 100].map(x => pixel(x).at(-1))).toEqual([0, 128, 255]);
      } finally { pix.destroy(); imagen.destroy(); }
    }
  }
});

it.each(['original', 'PNG', 'JPEG'])('mantiene el orden, las máscaras, las paletas y el JBIG2 en %s', async formato => {
  const muestra = await readFile(new URL('../../../docs/paridad/imagenes-mascaras-referencia.pdf', import.meta.url));
  const entrada = { name: 'mascaras.pdf', blob: new Blob([new Uint8Array(muestra)]) };
  const { archivos } = await ejecutarPdf(m, { slug: 'extraer-imagenes', archivos: [entrada], opciones: { formato } }, () => {});
  const jpg = formato === 'JPEG';
  expect(archivos.map(archivo => archivo.name)).toEqual(
    Array.from({ length: 7 }, (_, i) => `mascaras-imagen-${i + 1}.${jpg ? 'jpg' : 'png'}`));

  const medidas = [[128, 104], [128, 104], [140, 117], [132, 105], [122, 102], [136, 109], [135, 113]];
  const colores = [[0, 0, 0, 254], [200, 30, 50, 255], [28, 132, 233, 255], [255, 255, 255, 255],
    [0, 0, 0, 0], [225, 107, 30, 255], [91, 91, 91, 255]];
  for (const [i, archivo] of archivos.entries()) {
    const imagen = new m.Image(await archivo.blob.arrayBuffer());
    const pix = imagen.toPixmap();
    try {
      expect([pix.getWidth(), pix.getHeight()]).toEqual(medidas[i]);
      const pixel = (x: number) => {
        const n = pix.getNumberOfComponents(), posicion = pix.getStride() * 20 + n * x;
        return [...pix.getPixels().slice(posicion, posicion + n)];
      };
      const color = colores[i];
      if (jpg) {
        const esperado = color[3] ? color.slice(0, 3) : [255, 255, 255];
        const obtenido = pixel(10);
        expect(obtenido).toHaveLength(3);
        expect(esperado.every((v, canal) => Math.abs(v - obtenido[canal]) <= 2)).toBe(true);
      } else expect(pixel(10)).toEqual(color);
      if (i < 2) expect(pixel(118)).toEqual(jpg ? [255, 255, 255] : [0, 0, 0, 0]);
      if (i === 3) expect(pixel(70).slice(0, 3)).toEqual([0, 0, 0]);
      if (i === 4) expect(pixel(110)).toEqual(jpg ? [10, 178, 39] : [10, 178, 40, 255]);
    } finally { pix.destroy(); imagen.destroy(); }
  }
});

it('devuelve 422 para un PDF con contraseña de apertura', async () => {
  const doc = new m.PDFDocument();
  const pagina = doc.addPage([0, 0, 200, 200], 0, {}, '');
  doc.insertPage(-1, pagina);
  const blob = guardarPdf(doc, { encrypt: 'aes-256', 'user-password': 'clave', 'owner-password': 'dueno' });
  pagina.destroy(); doc.destroy();
  await expect(ejecutarPdf(m, { slug: 'extraer-imagenes', archivos: [{ name: 'protegido.pdf', blob }],
    opciones: { password_actual: 'clave' } }, () => {})).rejects.toMatchObject({ estado: 422 });
});

it('extrae un PNG de más de 20 megapíxeles conservando su máscara alfa entre franjas', async () => {
  const ancho = 5100, alto = 4900;
  const doc = new m.PDFDocument();
  const definicion = { Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    Width: ancho, Height: alto, Filter: 'FlateDecode' };
  const alfa = new Uint8Array(ancho * alto);
  for (let fila = 0; fila < alto; fila++) {
    alfa.fill(128, fila * ancho + ancho / 3, fila * ancho + 2 * ancho / 3);
    alfa.fill(255, fila * ancho + 2 * ancho / 3, (fila + 1) * ancho);
  }
  const mascara = doc.addRawStream(zlibSync(alfa), definicion);
  const recurso = doc.addRawStream(zlibSync(new Uint8Array(ancho * alto).fill(200)), { ...definicion, SMask: mascara });
  const pagina = doc.addPage([0, 0, 255, 245], 0, { XObject: { Im: recurso } }, 'q 255 0 0 245 0 0 cm /Im Do Q');
  let blob: Blob;
  try { doc.insertPage(-1, pagina); blob = guardarPdf(doc); }
  finally { pagina.destroy(); recurso.destroy(); mascara.destroy(); doc.destroy(); }

  const { archivos: [archivo] } = await ejecutarPdf(m, { slug: 'extraer-imagenes', opciones: { formato: 'PNG' },
    archivos: [{ name: 'grande.pdf', blob }] }, () => {});
  const imagen = new m.Image(await archivo.blob.arrayBuffer());
  const pix = imagen.toPixmap();
  try {
    expect([pix.getWidth(), pix.getHeight(), pix.getNumberOfComponents()]).toEqual([ancho, alto, 4]);
    const datos = pix.getPixels(), paso = pix.getStride();
    const pixel = (x: number, y: number) => [...datos.subarray(y * paso + x * 4, y * paso + x * 4 + 4)];
    for (const y of [20, 193, 194, 195, 2200, 4850]) {
      expect(pixel(20, y)).toEqual([0, 0, 0, 0]);
      expect(pixel(2500, y)).toEqual([100, 100, 100, 128]);
      expect(pixel(4800, y)).toEqual([200, 200, 200, 255]);
    }
  } finally { pix.destroy(); imagen.destroy(); }
});
