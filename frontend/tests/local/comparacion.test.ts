import {it,expect} from 'vitest';
import * as m from 'mupdf';
import { readFile } from 'node:fs/promises';
import {alinear,huella,zonasCambiadas} from '../../src/app/core/local/comparacion';
import {compararPdf} from '../../src/app/core/local/comparar-pdf';
import {guardarPdf,abrirPdf} from '../../src/app/core/local/pdf';

function entrada(textos:string[],dibujo='',name='a.pdf') {
  const doc=new m.PDFDocument(),font=new m.Font('Helvetica'),ref=doc.addSimpleFont(font);
  try {
    for(const t of textos) {
      const p=doc.addPage([0,0,240,160],0,{Font:{F:ref}},`BT /F 14 Tf 20 120 Td (${t}) Tj ET ${dibujo}`);
      try{doc.insertPage(-1,p);}finally{p.destroy();}
    }
    return {name,blob:guardarPdf(doc)};
  }finally{ref.destroy();font.destroy();doc.destroy();}
}
const ejecutar=(a=entrada(['Texto original']),b=a,imagenes=true)=>compararPdf(m,{slug:'comparar-pdf',archivos:[a,b],opciones:{imagenes}},()=>{});
it('alinea páginas insertadas sin desplazar todas las comparaciones',()=>{
  expect(alinear(['uno','dos','tres'],['uno','nueva','dos','tres'])).toEqual([
    {a:0,b:0,estado:'igual'},{a:null,b:1,estado:'añadida'},
    {a:1,b:2,estado:'igual'},{a:2,b:3,estado:'igual'},
  ]);
  expect(huella('  HOLA\n mundo ')).toBe('hola mundo');
  expect(alinear(['a','b'],['c'])).toEqual([{a:0,b:0,estado:'cambiada'},{a:1,b:null,estado:'quitada'}]);
});
it('detecta colores distintos con igual luminancia y agrupa bandas',()=>{
  const a=new Uint8Array(30*30*3).fill(255),b=a.slice();
  for(let y=4;y<8;y++)for(let x=5;x<9;x++){
    a.set([255,0,0],(y*30+x)*3);b.set([0,130,0],(y*30+x)*3);
  }
  const corte = 6 * 30 * 3;
  expect(zonasCambiadas([
    { a: a.subarray(0, corte), b: b.subarray(0, corte), filas: 6 },
    { a: a.subarray(corte), b: b.subarray(corte), filas: 24 },
  ], 30)).toEqual([[5,4,9,8]]);
});
it('genera un informe seleccionable cuando no hay cambios',async()=>{
  const r=await ejecutar();expect(r.datos?.['comparacion']).toMatchObject({identicos:true,iguales:1,diferencias:0});
  const doc=await abrirPdf(m,r.archivos[0]);
  try{const p=doc.loadPage(0),text=p.toStructuredText();expect(text.asText()).toContain('No hay ninguna diferencia');text.destroy();p.destroy();}
  finally{doc.destroy();}
});
it('detecta un logotipo cambiado con el mismo texto y dibuja recuadros rojos',async()=>{
  const r=await ejecutar(entrada(['Contrato'],'0 0 0 rg 30 25 20 20 re f'),entrada(['Contrato'],'0 0 0 rg 80 25 20 20 re f'));
  expect(r.datos?.['comparacion']).toMatchObject({identicos:false,cambiadas:1,diferencias:0});
  const doc=await abrirPdf(m,r.archivos[0]);
  try {
    expect(doc.countPages()).toBeGreaterThan(1);
    const p=doc.loadPage(doc.countPages()-1),pix=p.toPixmap(m.Matrix.identity,m.ColorSpace.DeviceRGB,false),data=pix.getPixels();
    let rojos=0;for(let i=0;i<data.length;i+=3)if(data[i]>150&&data[i+1]<100&&data[i+2]<100)rojos++;
    expect(rojos).toBeGreaterThan(20);pix.destroy();p.destroy();
  }finally{doc.destroy();}
});
it('cuenta una página añadida y permite omitir las imágenes del informe',async()=>{
  const r=await ejecutar(entrada(['Inicio','Final']),entrada(['Inicio','Intermedio','Final']),false);
  expect(r.datos?.['comparacion']).toMatchObject({identicos:false,iguales:2,anadidas:1,cambiadas:0,diferencias:1});
  const doc=await abrirPdf(m,r.archivos[0]);
  try{expect(doc.countPages()).toBe(1);}finally{doc.destroy();}
});
it.each([[null, 2, 0], [.7, 1, 0], [.5, 1, 1]] as const)(
  'detecta la inserción entre páginas sin texto con tono %s', async (tono, insertada, cambiadas) => {
    function dibujadas(name: string, colores: string[]) {
      const doc = new m.PDFDocument();
      try {
        for (const color of colores) {
          const pagina = doc.addPage([0, 0, 240, 160], 0, {}, color ? `${color} rg 25 35 155 95 re f` : '');
          try { doc.insertPage(-1, pagina); }
          finally { pagina.destroy(); }
        }
        return { name, blob: guardarPdf(doc) };
      } finally { doc.destroy(); }
    }
    const azul = '0 0 .8', rojo = '1 0 0', verde = '0 1 0';
    const primeras = tono === null ? [azul, rojo] : [rojo, `0 0 ${tono}`];
    const r = await ejecutar(dibujadas('antes.pdf', [azul, verde, azul, '']),
      dibujadas('despues.pdf', [...primeras, verde, azul, '']), false);
    expect(r.datos?.['comparacion']).toEqual({ identicos: false, iguales: 4 - cambiadas, cambiadas, anadidas: 1,
      quitadas: 0, diferencias: 0 });
    const salida = await abrirPdf(m, r.archivos[0]);
    const pagina = salida.loadPage(0), texto = pagina.toStructuredText();
    try { expect(texto.asText()).toContain(`Página ${insertada} · añadida`); }
    finally { texto.destroy(); pagina.destroy(); salida.destroy(); }
  },
);
it('incluye los textos anterior y nuevo escapando HTML del documento',async()=>{
  const r=await ejecutar(entrada(['Precio <100>']),entrada(['Precio <200>']),false);
  expect(r.datos?.['comparacion']).toMatchObject({cambiadas:1,diferencias:1});
  const doc=await abrirPdf(m,r.archivos[0]);
  try{const p=doc.loadPage(0),t=p.toStructuredText();expect(t.asText()).toContain('Precio <100>');expect(t.asText()).toContain('Precio <200>');t.destroy();p.destroy();}
  finally{doc.destroy();}
});

it('distingue la inserción junto a una edición, el color, la medida física y el salto de línea', async () => {
  const [antes, despues] = await Promise.all(['comparar-antes.pdf', 'comparar-despues.pdf'].map(async name => ({
    name, blob: new Blob([new Uint8Array(await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url)))])
  })));
  const resultado = await ejecutar(antes, despues, false);
  expect(resultado.datos?.['comparacion']).toEqual({ identicos: false, iguales: 1, cambiadas: 4, anadidas: 1, quitadas: 0, diferencias: 2 });
  const documento = await abrirPdf(m, resultado.archivos[0]);
  let contenido = '';
  try {
    for (let n = 0; n < documento.countPages(); n++) {
      const pagina = documento.loadPage(n), texto = pagina.toStructuredText();
      try { contenido += texto.asText(); }
      finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { documento.destroy(); }
  const texto = contenido.replace(/\s+/g, ' ');
  expect(texto).toContain('Añadido: Apéndice añadido al informe.');
  expect(texto).toContain('Cambiado: Se revisa el borrador final. → Se aprueba el borrador final.');
  expect(texto).toContain('Página 4 · añadida');
  expect(texto).toContain('Página 5 · cambiada');
  expect(texto).not.toContain('El plazo de entrega');
});

it('rechaza selecciones inválidas, documentos largos y contraseñas',async()=>{
  await expect(compararPdf(m,{slug:'comparar-pdf',archivos:[entrada(['uno'])],opciones:{}},()=>{})).rejects.toThrow('exactamente dos');
  await expect(ejecutar(entrada(Array(101).fill('Texto')))).rejects.toThrow('100 páginas');
  const original=entrada(['Secreto']),doc=await abrirPdf(m,original);
  const blob=guardarPdf(doc,{encrypt:'aes-256','user-password':'clave','owner-password':'owner'});doc.destroy();
  await expect(ejecutar({...original,blob})).rejects.toThrow('contraseña');
});

it('empareja un escaneo reencuadrado junto a una inserción y suprime la página correcta al invertirlo', async () => {
  const [antes, despues] = await Promise.all(['comparar-encuadre-antes.pdf', 'comparar-encuadre-despues.pdf'].map(async name => ({
    name, blob: new Blob([new Uint8Array(await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url)))])
  })));
  for (const [primero, segundo, agregadas, retiradas] of [[antes, despues, 1, 0], [despues, antes, 0, 1]] as const) {
    const resultado = await ejecutar(primero, segundo, false);
    expect(resultado.datos?.['comparacion']).toEqual({ identicos: false, iguales: 1, cambiadas: 1,
      anadidas: agregadas, quitadas: retiradas, diferencias: 0 });
    const informe = await abrirPdf(m, resultado.archivos[0]), pagina = informe.loadPage(0), texto = pagina.toStructuredText();
    try {
      expect(texto.asText()).toContain(`Página 1 · ${agregadas ? 'añadida' : 'quitada'}`);
      expect(texto.asText()).toContain(`Página ${agregadas ? 2 : 1} · cambiada`);
    } finally { texto.destroy(); pagina.destroy(); informe.destroy(); }
  }
});

it('distingue los escaneos aunque todos tengan la misma cabecera de texto', async () => {
  const [antes, despues] = await Promise.all(['antes', 'despues'].map(async variante => {
    const name = `comparar-cabecera-${variante}.pdf`;
    const datos = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url));
    return { name, blob: new Blob([new Uint8Array(datos)]) };
  }));
  for (const [primero, segundo, anadidas, quitadas, detalle] of [
    [antes, despues, 1, 0, 'Página 1 · añadida'],
    [despues, antes, 0, 1, 'Página 1 · quitada'],
  ] as const) {
    const resultado = await ejecutar(primero, segundo, false);
    expect(resultado.datos?.['comparacion']).toMatchObject({ iguales: 2, cambiadas: 1, anadidas, quitadas });
    const doc = await abrirPdf(m, resultado.archivos[0]);
    try {
      const pagina = doc.loadPage(0);
      const texto = pagina.toStructuredText();
      try { expect(texto.asText()).toContain(detalle); }
      finally { texto.destroy(); pagina.destroy(); }
    } finally { doc.destroy(); }
  }
});

it('compara 40 MP a 110 ppp y conserva un cambio fino en el corte de una franja', async () => {
  function cartel(alto: number, trazo = '') {
    const doc = new m.PDFDocument();
    const puntos = 72 / 110;
    const pagina = doc.addPage([0, 0, 8000 * puntos, alto * puntos], 0, {}, trazo);
    try {
      doc.insertPage(-1, pagina);
      return { name: 'cartel.pdf', blob: guardarPdf(doc) };
    } finally { pagina.destroy(); doc.destroy(); }
  }

  const puntos = 72 / 110, antes = cartel(5000);
  const despues = cartel(5000, `0 g ${1000 * puntos} ${(5000 - 127) * puntos} ${50 * puntos} ${3 * puntos} re f`);
  const resultado = await ejecutar(antes, despues);
  expect(resultado.datos?.['comparacion']).toEqual({ identicos: false, iguales: 0, cambiadas: 1, anadidas: 0,
    quitadas: 0, diferencias: 0 });
  const informe = await abrirPdf(m, resultado.archivos[0]);
  try { expect(informe.countPages()).toBe(2); }
  finally { informe.destroy(); }
  await expect(ejecutar(antes, cartel(5001), false)).rejects.toMatchObject({ estado: 413 });
});

// Leer el texto endereza las páginas giradas. Si no se deshace, los dos documentos parecen iguales.
it('una página girada cuenta como cambiada, y el informe numera todas sus páginas', async () => {
  const documento = (giro: number) => {
    const doc = new m.PDFDocument(), fuente = new m.Font('Helvetica'), ref = doc.addSimpleFont(fuente);
    const pagina = doc.addPage([0, 0, 595, 842], giro, { Font: { F: ref } }, 'BT /F 12 Tf 60 700 Td (Contrato de arrendamiento) Tj ET');
    try { doc.insertPage(-1, pagina); return new Blob([new Uint8Array(doc.saveToBuffer('').asUint8Array())]); }
    finally { pagina.destroy(); ref.destroy(); fuente.destroy(); doc.destroy(); }
  };
  const { archivos, datos } = await compararPdf(m, { slug: 'comparar-pdf', opciones: {},
    archivos: [{ name: 'a.pdf', blob: documento(0) }, { name: 'b.pdf', blob: documento(90) }] }, () => {});
  expect(datos?.['comparacion']).toMatchObject({ identicos: false, cambiadas: 1, diferencias: 0 });
  const informe = new m.PDFDocument(await archivos[0].blob.arrayBuffer());
  try {
    expect(informe.countPages()).toBe(2);
    for (const n of [0, 1]) expect(informe.loadPage(n).toStructuredText().asText()).toContain(`Página ${n + 1} de 2`);
  } finally { informe.destroy(); }
});
