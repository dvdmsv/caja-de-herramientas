import {it,expect,vi} from 'vitest';
import * as m from 'mupdf';
import {unzipSync,strFromU8} from 'fflate';
import {readFile} from 'node:fs/promises';
import {capitulosEpub} from '../../src/app/core/local/epub-paquete';
import {pdfEpub} from '../../src/app/core/local/pdf-a-epub';
import {aMarkdown} from '../../src/app/core/local/a-markdown';
import {guardarPdf} from '../../src/app/core/local/pdf';
import {imagenesDelPdf} from '../../src/app/core/local/imagenes-pdf';
function fixture(content?:string,rect:m.Rect=[0,0,600,800]) {
 const d=new m.PDFDocument();const fonts=['Helvetica','Helvetica-Bold','Helvetica-Oblique','Helvetica-BoldOblique','Courier'].map(s=>new m.Font(s));
 const pix=new m.Pixmap(m.ColorSpace.DeviceRGB,[0,0,10,10],false);pix.clear(170);const img=new m.Image(pix),ref=d.addImage(img);
 const resources={Font:Object.fromEntries(fonts.map((f,i)=>['F'+i,d.addSimpleFont(f)])),XObject:{Im:ref}};
 const line=(t:string,y:number,font=0,size=12,x=30)=>`BT /F${font} ${size} Tf ${x} ${y} Td (${t}) Tj ET`;
 const raw=content??[line('Capitulo uno',750,1,24),line('Texto normal largo para fijar el cuerpo y preservar el contenido.',710),line('Texto negrita:',680,1),line('Texto cursiva',655,2),line('Texto combinado:',630,3),line('codigo',605,4),line('- Lista primera',580),line('- Lista segunda',560),'30 400 m 330 400 l 30 440 m 330 440 l 30 480 m 330 480 l 30 400 m 30 480 l 180 400 m 180 480 l 330 400 m 330 480 l S',line('Columna A',455,0,12,40),line('Columna B',455,0,12,190),line('Dato A',415,0,12,40),line('Dato B',415,0,12,190),'q 60 0 0 60 30 300 cm /Im Do Q'].join('\n');
 const p=d.addPage(rect,0,resources,raw);d.insertPage(-1,p);p.destroy();d.setMetaData('info:Title','Título & especial');d.setMetaData('info:Author','Autor <Uno>');const blob=guardarPdf(d);d.destroy();fonts.forEach(f=>f.destroy());img.destroy();pix.destroy();ref.destroy();return {name:'libro.pdf',blob};
}
const run=(opciones:Record<string,unknown>={},entry=fixture(),slug='pdf-a-epub')=>pdfEpub(m,{slug,archivos:[entry],opciones},()=>{});
async function zip(options={}){const r=await run(options);return unzipSync(new Uint8Array(await r.archivos[0].blob.arrayBuffer()));}
const chapters=(z:Record<string,Uint8Array>)=>Object.entries(z).filter(([n])=>/capitulo.*xhtml/.test(n)).map(([,b])=>strFromU8(b)).join('');
it('inspeccion metadatos paginas texto',async()=>{expect((await run({},fixture(),'pdf-a-epub/inspeccionar')).datos).toEqual({titulo:'Título & especial',autor:'Autor <Uno>',paginas:1,con_texto:true});});
it('EPUB mimetype primero sin comprimir y metadatos escapados',async()=>{const r=await run({titulo:'Libro & <Prueba>',autor:'José & Ana'});const b=new Uint8Array(await r.archivos[0].blob.arrayBuffer());const z=unzipSync(b);expect(strFromU8(b.slice(30,38))).toBe('mimetype');expect(new DataView(b.buffer).getUint16(8,true)).toBe(0);expect(strFromU8(z.mimetype)).toBe('application/epub+zip');const opf=strFromU8(z['OEBPS/content.opf']);expect(opf).toContain('version="3.0"');expect(opf).toContain('Libro &amp; &lt;Prueba&gt;');expect(opf).toContain('José &amp; Ana');expect(opf).toContain('properties="nav"');expect(opf).toContain('properties="cover-image"');expect(strFromU8(z['OEBPS/nav.xhtml'])).toContain('capitulo-001.xhtml');});
it('lector MuPDF abre libro y conserva contenido',async()=>{const r=await run();const d=m.Document.openDocument(await r.archivos[0].blob.arrayBuffer(),'application/epub+zip');try{d.layout(600,800,12);expect(d.countPages()).toBeGreaterThan(0);let t='';for(let i=0;i<d.countPages();i++){const p=d.loadPage(i),s=p.toStructuredText();t+=s.asText();s.destroy();p.destroy();}expect(t).toContain('Texto normal');expect(t).toContain('Dato A');}finally{d.destroy();}});
it('estructura titulos listas negrita cursiva codigo tablas e imagen',async()=>{const z=await zip({portada:false}),s=chapters(z);expect(s).toContain('<h1>');expect(s).toContain('<ul>');expect(s).toContain('<strong>Texto negrita:</strong>');expect(s).toContain('<em>Texto cursiva</em>');expect(s).toContain('<pre><code>codigo\n</code></pre>');expect(s).toContain('<table>');expect(s).toContain('src="imagen-1.png"');expect(z['OEBPS/imagen-1.png']).toBeDefined();expect(z['OEBPS/imagenes/portada.jpg']).toBeUndefined();});
it('preserva negrita y cursiva simultaneas',async()=>{const s=chapters(await zip({portada:false}));expect(s).toMatch(/<(?:strong|em)><(?:strong|em)>Texto combinado:<\/(?:strong|em)><\/(?:strong|em)>/);});
it('portada JPEG valida',async()=>{const z=await zip();expect([...z['OEBPS/imagenes/portada.jpg'].slice(0,3)]).toEqual([255,216,255]);const im=new m.Image(z['OEBPS/imagenes/portada.jpg']);expect(im.getWidth()).toBe(1200);im.destroy();});
it('escaneado rechaza con instruccion OCR e inspeccion no texto',async()=>{const e=fixture('q 500 0 0 700 30 30 cm /Im Do Q');expect((await run({},e,'pdf-a-epub/inspeccionar')).datos?.con_texto).toBe(false);await expect(run({},e)).rejects.toThrow('OCR');});
it.each([{titulo:1},{autor:[]},{portada:'si'}])('opciones invalidas %j',async(o)=>{await expect(run(o)).rejects.toThrow();});
it('entrada ausente y PDF corrupto',async()=>{await expect(pdfEpub(m,{slug:'pdf-a-epub',archivos:[],opciones:{}},()=>{})).rejects.toThrow('Selecciona');await expect(run({},{name:'bad.pdf',blob:new Blob(['bad'])})).rejects.toThrow();});
it('portada excesiva rechaza antes de renderizar',async()=>{await expect(run({},fixture('BT /F0 12 Tf 1 200 Td (Texto) Tj ET',[0,0,10,1000]))).rejects.toThrow('20 megapíxeles');});
it('progreso y titulo vacio usa metadatos',async()=>{const fn=vi.fn();const r=await pdfEpub(m,{slug:'pdf-a-epub',archivos:[fixture()],opciones:{titulo:' ',portada:false}},fn);expect(fn).toHaveBeenCalledWith(1,1);const z=unzipSync(new Uint8Array(await r.archivos[0].blob.arrayBuffer()));expect(strFromU8(z['OEBPS/content.opf'])).toContain('Título &amp; especial');});

it('reconoce texto después de veinte páginas y conserva el índice al reabrir el EPUB', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/libro-referencia.pdf', import.meta.url));
  const entrada = { name: 'libro_referencia.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  const inspeccion = await run({}, entrada, 'pdf-a-epub/inspeccionar');
  expect(inspeccion.datos).toEqual({ titulo: 'Mi libro', autor: 'Ana Autora', paginas: 24, con_texto: true });
  const { archivos: [libro] } = await run({ autor: 'Ana Autora' }, entrada);
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const opf = strFromU8(paquete['OEBPS/content.opf']);
  const ncx = strFromU8(paquete['OEBPS/toc.ncx']);
  expect(opf).toContain('<spine toc="ncx">');
  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(600, 800, 12);
    expect(epub.loadOutline()?.map(punto => punto.title).slice(-3)).toEqual(['Capítulo 1', 'Capítulo 2', 'Capítulo 3']);
    const nombres = [...ncx.matchAll(/<text>(.*?)<\/text>/g)].map(punto => punto[1]);
    expect(nombres.slice(-3)).toEqual(['Capítulo 1', 'Capítulo 2', 'Capítulo 3']);
  } finally { epub.destroy(); }
});

it('separa capítulos por el nivel repetido y oculta las continuaciones en el índice', () => {
  const texto = '# Libro\n\n## **Uno**\n\nA\n\n## Dos\n\nB\n\n```\n## comentario\n```';
  expect(capitulosEpub(texto, 'Inicio').map(c => c.titulo)).toEqual(['Inicio', 'Uno', 'Dos']);
  const cuerpo = 'Párrafo del capítulo. '.repeat(30);
  const partes = capitulosEpub('## Único\n\n' + Array(400).fill(cuerpo).join('\n\n'), 'Inicio');
  expect(partes.length).toBeGreaterThan(1);
  expect(partes.map(c => c.titulo).filter(Boolean)).toEqual(['Único']);
  expect(partes.map(c => c.cuerpo).join('\n\n').match(/Párrafo/g)).toHaveLength(12_000);
});

it('espacia los párrafos de columnas en el orden de lectura y conserva tablas sin bordes', async () => {
  const convertir = async (nombre: string) => {
    const bytes = await readFile(new URL(`../../../docs/paridad/${nombre}.pdf`, import.meta.url));
    const { archivos: [libro] } = await run({ portada: false }, { name: nombre + '.pdf', blob: new Blob([new Uint8Array(bytes)]) });
    return chapters(unzipSync(new Uint8Array(await libro.blob.arrayBuffer())));
  };
  const columnas = await convertir('word-bloques-columnas');
  expect(columnas.match(/Calendario previsto/g)).toHaveLength(2);
  expect(columnas).toMatch(/El responsable deja constancia[^<]*<\/p>\s*<p>Calendario previsto/);
  expect(columnas).toMatch(/Al terminar se incorpora[^<]*<\/p>\s*<p>Registro de las comprobaciones/);
  const tabla = await convertir('word-tabla-sin-bordes');
  expect(tabla.match(/<table>/g)).toHaveLength(2);
  expect(tabla).toMatch(/<td[^>]*>08002<\/td>\s*<td[^>]*>Conector industrial<\/td>\s*<td[^>]*>3<\/td>\s*<td[^>]*>\(35,50\)<\/td>/);
});

it('escribe la continuación de una tabla de Calc como un solo elemento EPUB', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/tablas-calc-referencia.pdf', import.meta.url));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'calc.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const xhtml = chapters(unzipSync(new Uint8Array(await libro.blob.arrayBuffer())));
  const tablas = xhtml.match(/<table>[\s\S]*?<\/table>/g) ?? [];
  expect(tablas.map(tabla => tabla.match(/<tr>/g)?.length)).toEqual([6, 6, 6, 6, 6, 58]);
  expect(tablas[5].match(/>Referencia</g)).toHaveLength(1);
  expect(tablas[5].match(/L-\d{3}/g)).toEqual(Array.from({ length: 52 }, (_, i) => 'L-' + String(i + 7).padStart(3, '0')));
});

it('mantiene el formato de la celda de una tabla y alinea importes en el XHTML', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/tablas-formato-referencia.pdf', import.meta.url));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'formato.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const xhtml = chapters(unzipSync(new Uint8Array(await libro.blob.arrayBuffer())));
  expect(xhtml).toContain('<h1>Liquidación de material</h1>');
  expect(xhtml).toContain('<td>A | B</td>');
  expect(xhtml).toContain('<td><strong>Revision</strong> <em>urgente</em></td>');
  expect(xhtml).toContain('<td><code>R`|7</code></td>');
  expect(xhtml).toMatch(/<td style="text-align:\s*right;?">\(35,50\)<\/td>/);
  expect(xhtml).toMatch(/<td style="text-align:\s*right;?"><strong>1 196,56<\/strong><\/td>/);
});

it('usa los capítulos del PDF para el índice del EPUB y conserva los niveles en el contenido', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/encabezados-referencia.pdf', import.meta.url));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'encabezados.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const xhtml = chapters(paquete);
  expect(xhtml).toContain('<h3>1.1. Criterios de revisión</h3>');
  expect(xhtml).toContain('<h3>2.1. Criterios de revisión</h3>');
  expect(xhtml.match(/<p># marca literal del manual<\/p>/g)).toHaveLength(2);
  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(600, 800, 12);
    expect(epub.loadOutline()?.map(punto => punto.title)).toEqual([
      'Manual de gestión documental', '1. Entrada de expedientes', '2. Custodia de documentos',
    ]);
  } finally { epub.destroy(); }
});

it('publica listas anidadas y estados de casillas sin salto de página fijo en el EPUB', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/listas-referencia.pdf', import.meta.url));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'listas.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const xhtml = chapters(unzipSync(new Uint8Array(await libro.blob.arrayBuffer())));
  expect(xhtml).toMatch(/<ol>\s*<li>Preparar el expediente con todos los justificantes\.\s*<ul>/);
  expect(xhtml).toMatch(/<\/ul>\s*<\/li>\s*<li>Cerrar la revisión<\/li>\s*<\/ol>/);
  expect(xhtml.match(/<li>\[[ x]\][^<]+<\/li>/g)).toEqual([
    '<li>[x] Anexos recibidos</li>', '<li>[ ] Firma pendiente</li>',
    '<li>[x] Registrar el número de referencia</li>', '<li>[ ] Archivar el documento definitivo</li>',
  ]);
  expect(xhtml).not.toContain('page-break-after');
});

it('preserva código y citas del PDF y excluye los comentarios del índice del EPUB', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/codigo-citas-referencia.pdf', import.meta.url));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'codigo.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const contenido = await libro.blob.arrayBuffer();
  const xhtml = chapters(unzipSync(new Uint8Array(contenido)));
  expect(xhtml).toContain('<pre><code>def ejemplo():\n    return &quot;valor &lt; 2&quot;\n````\n## comentario de código\n~~~\n## otro comentario\n</code></pre>');
  expect(xhtml.match(/<blockquote>[\s\S]*?<\/blockquote>/)?.[0].replace(/<[^>]+>/g, '').trim())
    .toBe('Conserva una copia del documento hasta que termine la revisión.');
  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(600, 800, 12);
    expect(epub.loadOutline()?.map(punto => punto.title)).toEqual(['Guía de ejemplos', 'Primer ejemplo', 'Segundo ejemplo']);
  } finally { epub.destroy(); }
});

it('reutiliza el JPEG original y conserva las figuras, pies de foto y tabla en orden', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../docs/paridad/ilustraciones-referencia.pdf', import.meta.url)));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'ilustraciones.pdf', blob: new Blob([bytes]) });
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const nombres = Object.keys(paquete).filter(nombre => /\.(?:jpg|png)$/.test(nombre));
  expect(nombres).toEqual(['OEBPS/imagen-1.jpg', 'OEBPS/imagen-2.png']);
  expect(strFromU8(paquete['OEBPS/content.opf'])).toContain('href="imagen-1.jpg" media-type="image/jpeg"');
  const original = new m.PDFDocument(bytes);
  let fotos = 0;
  try {
    for (const { imagen } of imagenesDelPdf(original, () => {})) {
      const filtro = imagen.get('Filter');
      try {
        if (filtro.asName() !== 'DCTDecode') continue;
        const bruto = imagen.readRawStream();
        try { expect(paquete[nombres[0]]).toEqual(bruto.asUint8Array()); fotos++; }
        finally { bruto.destroy(); }
      } finally { filtro.destroy(); }
    }
  } finally { original.destroy(); }
  expect(fotos).toBe(1);
  const xhtml = chapters(paquete);
  expect(xhtml.match(/<img src="[^"]+/g)).toEqual([
    '<img src="imagen-1.jpg', '<img src="imagen-1.jpg', '<img src="imagen-2.png',
  ]);
  expect(xhtml).toMatch(/src="imagen-1\.jpg"[^>]*\/>\s*<\/p>\s*<p>Figura 1[^<]*<\/p>\s*<table>/);
  expect(xhtml).toMatch(/src="imagen-2\.png"[^>]*\/>\s*<\/p>\s*<p>Figura 3/);
  const esquema = new m.Image(paquete[nombres[1]]);
  const pix = esquema.toPixmap();
  try {
    expect([pix.getWidth(), pix.getHeight(), pix.getNumberOfComponents()]).toEqual([84, 64, 4]);
    const pixeles = pix.getPixels();
    let diferenciasAlfa = 0;
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 84; x++) {
        const alfa = x >= 17 && x <= 66 && y >= 15 && y <= 48 ? 128 : 0;
        if (pixeles[y * pix.getStride() + x * 4 + 3] !== alfa) diferenciasAlfa++;
      }
    }
    expect(diferenciasAlfa).toBe(0);
  } finally { pix.destroy(); esquema.destroy(); }
  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(600, 800, 12);
    expect(epub.loadOutline()?.map(punto => punto.title)).toEqual([
      'Recepción del material', 'Control de calidad', 'Entrega del resultado',
    ]);
  } finally { epub.destroy(); }
});

it('conserva los píxeles de la figura girada y recortada y reutiliza la variante repetida', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../docs/paridad/ilustraciones-giro-recorte.pdf', import.meta.url)));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'colocaciones.pdf', blob: new Blob([bytes]) });
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const xhtml = chapters(paquete);
  expect([...xhtml.matchAll(/<img src="([^"]+)/g)].map(([, ruta]) => ruta)).toEqual([
    'imagen-1.png', 'imagen-2.png', 'imagen-3.png', 'imagen-1.png',
  ]);
  const casos = [
    { ancho: 80, alto: 120, origen: (x: number, y: number) => [119 - y, x] },
    { ancho: 88, alto: 80, origen: (x: number, y: number) => [x + 32, y] },
    { ancho: 120, alto: 80, origen: (x: number, y: number) => [x, y] },
  ];
  expect(Object.keys(paquete).filter(nombre => /imagen-\d+\.png$/.test(nombre))).toHaveLength(casos.length);
  const colores = [[224, 36, 45], [24, 160, 61], [30, 65, 202], [236, 196, 23]];
  for (const [i, { ancho, alto, origen }] of casos.entries()) {
    const imagen = new m.Image(paquete[`OEBPS/imagen-${i + 1}.png`]);
    const pix = imagen.toPixmap();
    try {
      expect([pix.getWidth(), pix.getHeight()]).toEqual([ancho, alto]);
      const datos = pix.getPixels(), componentes = pix.getNumberOfComponents(), paso = pix.getStride();
      let diferencias = 0;
      for (let y = 0; y < alto; y++) {
        for (let x = 0; x < ancho; x++) {
          const [sx, sy] = origen(x, y);
          const color = colores[Number(sx >= 60) + 2 * Number(sy >= 40)];
          const inicio = y * paso + x * componentes;
          if (color.some((v, canal) => datos[inicio + canal] !== v)
            || (componentes === 4 && datos[inicio + 3] !== 255)) diferencias++;
        }
      }
      expect(diferencias).toBe(0);
    } finally { pix.destroy(); imagen.destroy(); }
  }
});

it('conserva los recortes vectoriales, los huecos y las apariciones sin recorte', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../docs/paridad/ilustraciones-recortes-internos.pdf', import.meta.url)));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'recortes.pdf', blob: new Blob([bytes]) });
  const paquete = unzipSync(new Uint8Array(await libro.blob.arrayBuffer()));
  const rutas = [...chapters(paquete).matchAll(/<img src="([^"]+)/g)].map(([, ruta]) => ruta);
  expect(rutas).toEqual(['imagen-1.png', 'imagen-2.png', 'imagen-1.png', 'imagen-3.png']);
  for (const [i, ancho, alto, puntos] of [
    [1, 90, 60, [[2, 2, 224, 36, 45, 255], [30, 30, 0, 0, 0, 0], [88, 58, 236, 196, 23, 255]]],
    [2, 120, 80, [[10, 10, 224, 36, 45, 255], [110, 75, 0, 0, 0, 0]]],
    [3, 120, 80, [[110, 75, 236, 196, 23, 255]]],
  ] as const) {
    const imagen = new m.Image(paquete[`OEBPS/imagen-${i}.png`]);
    const pix = imagen.toPixmap();
    try {
      expect([pix.getWidth(), pix.getHeight()]).toEqual([ancho, alto]);
      const datos = pix.getPixels(), componentes = pix.getNumberOfComponents(), paso = pix.getStride();
      for (const [x, y, r, g, b, alfa] of puntos) {
        const inicio = y * paso + x * componentes;
        expect([...datos.slice(inicio, inicio + 3), componentes === 4 ? datos[inicio + 3] : 255]).toEqual([r, g, b, alfa]);
      }
      if (i === 1) {
        const zonaTransparente = datos.filter((valor, indice) => indice % 4 === 3 && valor === 0);
        expect(zonaTransparente).toHaveLength(40 * 30);
      }
    } finally { pix.destroy(); imagen.destroy(); }
  }
});

it('conserva el recorte de una letra y las opacidades del grupo y de la imagen', async () => {
  const bytes = new Uint8Array(await readFile(new URL('../../../docs/paridad/ilustraciones-texto-opacidad.pdf', import.meta.url)));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'opacidad.pdf', blob: new Blob([bytes]) });
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const xhtml = chapters(paquete);
  expect([...xhtml.matchAll(/<img src="([^"]+)/g)].map(([, ruta]) => ruta)).toEqual([
    'imagen-1.png', 'imagen-2.png', 'imagen-3.png',
  ]);
  expect(xhtml).not.toMatch(/<h[1-6]>O<\/h[1-6]>/);
  const casos = [
    { ancho: 64, alto: 70, puntos: [[9, 35, 255], [30, 35, 0], [2, 2, 0]] },
    { ancho: 120, alto: 80, puntos: [[2, 2, 127], [90, 70, 127]] },
    { ancho: 120, alto: 80, puntos: [[2, 2, 63], [90, 70, 63]] },
  ];
  for (const [i, { ancho, alto, puntos }] of casos.entries()) {
    const imagen = new m.Image(paquete[`OEBPS/imagen-${i + 1}.png`]);
    const pix = imagen.toPixmap();
    try {
      expect([pix.getWidth(), pix.getHeight(), pix.getNumberOfComponents()]).toEqual([ancho, alto, 4]);
      const datos = pix.getPixels();
      for (const [x, y, alfa] of puntos) expect(datos[y * pix.getStride() + 4 * x + 3]).toBe(alfa);
    } finally { pix.destroy(); imagen.destroy(); }
  }
  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(600, 800, 12);
    expect(epub.loadOutline()?.map(punto => punto.title)).toEqual([
      'Ilustración recortada con texto', 'Grupo con opacidad media', 'Opacidad directa',
    ]);
  } finally { epub.destroy(); }
});

it('conserva los destinos externos de párrafos, celdas, títulos y pies en el XHTML', async () => {
  const convertir = async (nombre: string) => {
    const bytes = await readFile(new URL(`../../../docs/paridad/${nombre}.pdf`, import.meta.url));
    const { archivos: [libro] } = await run({ portada: false }, { name: nombre + '.pdf', blob: new Blob([new Uint8Array(bytes)]) });
    return unzipSync(new Uint8Array(await libro.blob.arrayBuffer()));
  };
  const documento = chapters(await convertir('word-enlaces-referencia'));
  expect(documento).toContain('<a href="https://example.com/anexo?exp=AR-004&amp;vista=detalle"><strong>anexo</strong> <em>técnico</em></a>');
  expect(documento).toContain('<td><a href="https://example.com/expedientes/AR-004">Ficha del expediente</a></td>');
  expect(documento.match(/<a href="(?:https?:|ftp:|mailto:|tel:)/g)).toHaveLength(5);
  const paquete = await convertir('enlaces-margenes-referencia');
  const margenes = chapters(paquete);
  expect(margenes).toContain('<h1><a href="https://example.com/doc%281%29%7Cx?label=&amp;copy;">Documentación externa</a></h1>');
  expect(margenes.match(/<a href="mailto:soporte@example.com">Soporte técnico<\/a>/g)).toHaveLength(1);
  expect(margenes).toContain('<p>Etiqueta visible</p>');
  expect(strFromU8(paquete['OEBPS/nav.xhtml'])).toContain('>Documentación externa</a>');
});

it('resuelve en el lector del EPUB los saltos locales y entre capítulos en ambos sentidos', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/enlaces-internos-referencia.pdf', import.meta.url));
  const { archivos: [libro] } = await run({ portada: false }, { name: 'saltos.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const primero = strFromU8(paquete['OEBPS/capitulo-001.xhtml']);
  const segundo = strFromU8(paquete['OEBPS/capitulo-002.xhtml']);
  expect(primero).toMatch(/id="pdf-dest-1-1"><\/a>\s*<h2>Sección especial<\/h2>/);
  expect(primero).toContain('href="#pdf-dest-1-1">Ver sección especial');
  expect(primero.match(/href="capitulo-002\.xhtml#pdf-dest-2-1"/g)).toHaveLength(2);
  expect(segundo).toMatch(/id="pdf-dest-2-1"><\/a>\s*<h1>Apéndice de consulta<\/h1>/);
  expect(segundo).toContain('href="capitulo-001.xhtml#pdf-dest-1-1">Volver a la sección especial');
  expect(segundo).toContain('href="capitulo-001.xhtml#pdf-dest-1-2">Volver al inicio');
  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(420, 600, 12);
    expect(epub.loadOutline()?.map(punto => punto.title)).toEqual(['Guía de saltos', 'Apéndice de consulta']);
    for (const [i, destinos] of [[0, [0, 1, 1]], [1, [0, 0]]] as const) {
      const pagina = epub.loadPage(i);
      const enlaces = pagina.getLinks();
      try { expect(enlaces.map(enlace => epub.resolveLink(enlace)).sort()).toEqual(destinos); }
      finally { enlaces.forEach(enlace => enlace.destroy()); pagina.destroy(); }
    }
  } finally { epub.destroy(); }
});

it('enlaza las notas impresas y permite volver a la llamada en el EPUB y en Markdown', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/pdf-notas-al-pie-referencia.pdf', import.meta.url));
  const entrada = { name: 'notas.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  const { archivos: [libro] } = await run({ portada: false }, entrada);
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const capitulos = [1, 2].map(i => strFromU8(paquete[`OEBPS/capitulo-00${i}.xhtml`]));
  for (const [indice, capitulo] of capitulos.entries()) {
    const pagina = indice + 1;
    expect(capitulo).toContain(`href="#pdf-dest-${pagina}-${pagina === 1 ? 3 : 1}">1</a>`);
    expect(capitulo).toContain(`href="#pdf-dest-${pagina}-${pagina === 1 ? 4 : 2}">1</a>. Revisado en el turno ${pagina === 1 ? 17 : 26}.`);
    expect(capitulo.match(/href="#pdf-dest-/g)).toHaveLength(pagina === 1 ? 4 : 2);
    expect(capitulo).toContain(`<p>3. La nota tiene dos llamadas indistinguibles del turno ${10 * pagina}.</p>`);
  }
  expect(capitulos[1]).toContain('Esta nota no tiene una llamada elevada.');
  expect(capitulos[1]).not.toContain('Página 2');
  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(420, 600, 12);
    for (const [numero, cantidad] of [[0, 4], [1, 2]] as const) {
      const pagina = epub.loadPage(numero);
      const enlaces = pagina.getLinks();
      try {
        const destinos = enlaces.map(enlace => epub.resolveLinkDestination(enlace));
        expect(enlaces.map(enlace => epub.resolveLink(enlace))).toEqual(Array(cantidad).fill(numero));
        expect(new Set(destinos.map(destino => destino.y)).size).toBe(cantidad);
      } finally { enlaces.forEach(enlace => enlace.destroy()); pagina.destroy(); }
    }
  } finally { epub.destroy(); }

  const { archivos: [markdown] } = await aMarkdown(m, { slug: 'a-markdown', archivos: [entrada], opciones: {} }, () => {});
  const texto = await markdown.blob.text();
  expect(texto).toContain('acta[1](#pdf-dest-1-3) antes de cerrar.');
  expect(texto).toContain('[1](#pdf-dest-1-4). Revisado en el turno 17.');
  expect(texto).toContain('inventario[1](#pdf-dest-2-1) al abrir la jornada.');
  expect(texto).toContain('[1](#pdf-dest-2-2). Revisado en el turno 26.');
  expect(texto).toContain('3\\. La nota tiene dos llamadas indistinguibles del turno 10.');
  expect(texto.match(/\]\(#pdf-dest-/g)).toHaveLength(6);
});

it('conserva las notas cuyo texto empieza en el folio siguiente y sus saltos de vuelta', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/pdf-notas-entre-folios-referencia.pdf', import.meta.url));
  const entrada = { name: 'notas.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  const { archivos: [libro] } = await run({ portada: false }, entrada);
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const [primero, segundo, tercero] = [1, 2, 3].map(i => strFromU8(paquete[`OEBPS/capitulo-00${i}.xhtml`]));
  expect(primero).toContain('acta<a href="capitulo-002.xhtml#pdf-dest-2-1">7</a>');
  expect(segundo).toContain('<a href="capitulo-001.xhtml#pdf-dest-1-1">7</a>. Control visual del expediente 26.');
  expect(segundo).toContain('inventario<a href="capitulo-003.xhtml#pdf-dest-3-3">8</a>');
  expect(tercero).toContain('<a href="capitulo-002.xhtml#pdf-dest-2-2">8</a>. Control visual del expediente 39.');
  expect(segundo).toContain('<p>6. Dos llamadas en el folio anterior.</p>');
  expect(segundo).toContain('Anote el cierre9 en la hoja de la tarde.');
  expect(tercero).toContain('cuadro<a href="#pdf-dest-3-1">9</a>');
  expect(primero).toContain('Control visual del expediente 17.');

  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(420, 600, 12);
    for (const [numero, destinos] of [[1], [0, 2], [1, 2, 2]].entries()) {
      const pagina = epub.loadPage(numero);
      const enlaces = pagina.getLinks();
      try { expect(enlaces.map(enlace => epub.resolveLink(enlace)).sort((a, b) => a - b)).toEqual(destinos); }
      finally { enlaces.forEach(enlace => enlace.destroy()); pagina.destroy(); }
    }
  } finally { epub.destroy(); }

  const { archivos: [markdown] } = await aMarkdown(m, { slug: 'a-markdown', archivos: [entrada], opciones: {} }, () => {});
  const texto = await markdown.blob.text();
  expect(texto).toContain('acta[7](#pdf-dest-2-1)');
  expect(texto).toContain('[7](#pdf-dest-1-1). Control visual del expediente 26.');
  expect(texto).toContain('inventario[8](#pdf-dest-3-3)');
  expect(texto).toContain('[8](#pdf-dest-2-2). Control visual del expediente 39.');
  expect(texto).toContain('6\\. Dos llamadas en el folio anterior.');
  expect(texto.match(/\]\(#pdf-dest-/g)).toHaveLength(6);
});

it('mantiene unida una nota de varios renglones aunque siga en el folio siguiente', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/pdf-notas-continuadas-referencia.pdf', import.meta.url));
  const entrada = { name: 'notas.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  const { archivos: [libro] } = await run({ portada: false }, entrada);
  const contenido = await libro.blob.arrayBuffer();
  const paquete = unzipSync(new Uint8Array(contenido));
  const [uno, dos, tres, cuatro] = [1, 2, 3, 4].map(i => strFromU8(paquete[`OEBPS/capitulo-00${i}.xhtml`]));
  // En el mismo folio, y con la palabra partida por el salto de página.
  expect(uno).toContain('transportista que haya realizado la descarga del pedido 17.</p>');
  expect(uno).toContain('recibe en el muelle hasta que el responsable confirma su destino. El número 26 ');
  expect(uno).toContain('de la campaña anterior.</p>');
  expect(dos).not.toContain('último bulto');
  expect(tres).toContain('la carga del camión, con la hora de salida y el nombre de quien firma.</p>');
  expect(cuatro).not.toContain('hora de salida');
  // Lo que sólo está cerca de una nota se queda como párrafo.
  expect(dos).toContain('Véase el anexo de embalaje</p>');
  expect(tres).toContain('<p>elaboración propia a partir del inventario 39.</p>');
  expect(cuatro).toContain('<p>Consulte las dudas en la extensión 204.</p>');

  const epub = m.Document.openDocument(contenido, 'application/epub+zip');
  try {
    epub.layout(420, 600, 12);
    for (const [numero, cantidad] of [4, 4, 2, 0].entries()) {
      const pagina = epub.loadPage(numero);
      const enlaces = pagina.getLinks();
      try { expect(enlaces).toHaveLength(cantidad); }
      finally { enlaces.forEach(enlace => enlace.destroy()); pagina.destroy(); }
    }
  } finally { epub.destroy(); }

  const { archivos: [markdown] } = await aMarkdown(m, { slug: 'a-markdown', archivos: [entrada], opciones: {} }, () => {});
  const texto = await markdown.blob.text();
  expect(texto).toContain('en el muelle hasta que el responsable');
  expect(texto.match(/\]\(#pdf-dest-/g)).toHaveLength(10);
});

it('separa y enlaza las notas con la marca pegada al texto sin tomar por llamada un exponente', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/pdf-notas-marca-pegada-referencia.pdf', import.meta.url));
  const entrada = { name: 'notas.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  const { archivos: [markdown] } = await aMarkdown(m, { slug: 'a-markdown', archivos: [entrada], opciones: {} }, () => {});
  const texto = await markdown.blob.text();
  for (const esperado of [
    '[1](#pdf-dest-1-2) Véase el anexo 17, donde',
    'borrado o que no coincide con la del día anterior.',
    '[2](#pdf-dest-1-4) 2019 fue el primer año',
    'quince días[3](#pdf-dest-2-1) de antelación. El caudal máximo es de 25 m3 por hora',
    '[3](#pdf-dest-2-2) El aviso 26 ',
    '[\\*](#pdf-dest-3-2) La carpeta 39 ',
    '\n10euros de fianza',
    'principal[¹](#pdf-dest-4-1) antes',
    '[¹](#pdf-dest-4-2) Véase el plano 52 ',
    '48 m² y tiene dos salidas[²](#pdf-dest-4-3) ',
  ]) expect(texto).toContain(esperado);
  expect(texto.match(/\]\(#pdf-dest-/g)).toHaveLength(12);

  const { archivos: [libro] } = await run({ portada: false }, entrada);
  const epub = m.Document.openDocument(await libro.blob.arrayBuffer(), 'application/epub+zip');
  try {
    epub.layout(420, 600, 12);
    for (const [numero, cantidad] of [4, 2, 2, 4].entries()) {
      const pagina = epub.loadPage(numero);
      const enlaces = pagina.getLinks();
      try { expect(enlaces.map(enlace => epub.resolveLink(enlace))).toEqual(Array(cantidad).fill(numero)); }
      finally { enlaces.forEach(enlace => enlace.destroy()); pagina.destroy(); }
    }
  } finally { epub.destroy(); }
});

it('enlaza las llamadas entre paréntesis o corchetes sólo cuando son inequívocas', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/pdf-notas-entre-signos-referencia.pdf', import.meta.url));
  const entrada = { name: 'notas.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  const { archivos: [markdown] } = await aMarkdown(m, { slug: 'a-markdown', archivos: [entrada], opciones: {} }, () => {});
  const texto = await markdown.blob.text();
  for (const esperado of [
    'registro [(1)](#pdf-dest-1-1) antes del día 17.',
    '[(1)](#pdf-dest-1-2) Calle del Puerto 26, ',
    'provisional [(2)](#pdf-dest-1-3), que',
    'siguen a la publicación, incluidos los sábados.',
    'identidad [\\[1\\]](#pdf-dest-2-1) y',
    '[\\[1\\]](#pdf-dest-2-2) También sirve el pasaporte 39.',
    'son (1) residir en el municipio, (2) no tener deudas y (3) firmar.',
    '\n(3) Consulte las condiciones.\n',
    '\n(4) Nota que nadie cita.\n',
    'de mes (5) y no se amplía.',
    '\n(5) El mismo cuerpo',
  ]) expect(texto).toContain(esperado);
  expect(texto.match(/\]\(#pdf-dest-/g)).toHaveLength(6);
  const { archivos: [libro] } = await run({ portada: false }, entrada);
  const paquete = unzipSync(new Uint8Array(await libro.blob.arrayBuffer()));
  expect([1, 2, 3].map(i => strFromU8(paquete[`OEBPS/capitulo-00${i}.xhtml`]).match(/href="#pdf-dest-/g)?.length ?? 0)).toEqual([4, 2, 0]);
});

it('conserva las máscaras de la página y separa las imágenes superpuestas', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/ilustraciones-mascaras-superpuestas.pdf', import.meta.url));
  // Varias pasadas: un sombreado mal liberado tarda unas cuantas en corromper el motor.
  for (let pasada = 0; pasada < 4; pasada++) {
    const { archivos: [libro] } = await run({ portada: false }, { name: 'mascaras.pdf', blob: new Blob([new Uint8Array(bytes)]) });
    const paquete = unzipSync(new Uint8Array(await libro.blob.arrayBuffer()));
    const alfa = (numero: number, x: number, y: number) => {
      const imagen = new m.Image(paquete[`OEBPS/imagen-${numero}.png`]), pix = imagen.toPixmap();
      const canales = pix.getNumberOfComponents();
      try { return pix.getAlpha() ? pix.getPixels()[y * pix.getStride() + (x + 1) * canales - 1] : undefined; }
      finally { pix.destroy(); imagen.destroy(); }
    };
    expect([8, 80, 120].map(x => alfa(1, x, 50))).toEqual([243, 126, 62]);
    expect([8, 80, 120].map(x => alfa(2, x, 50))).toEqual([0, 0, 255]);
    expect(alfa(4, 8, 50)).toBe(127);
    expect([1, 2, 3].map(i => strFromU8(paquete[`OEBPS/capitulo-00${i}.xhtml`]).match(/<img/g)?.length)).toEqual([1, 1, 2]);
  }
});
