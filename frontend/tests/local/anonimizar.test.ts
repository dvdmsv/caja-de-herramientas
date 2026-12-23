import {afterAll,beforeAll,it,expect} from 'vitest';
import { readFile } from 'node:fs/promises';
import * as m from 'mupdf';
import type { ZonasAnonimizado } from '../../src/app/core/api.service';
import {anonimizar} from '../../src/app/core/local/anonimizar';
import {probarPatron} from '../../src/app/core/local/patrones';
import {prepararBusqueda,type BusquedaDatos} from '../../src/app/core/local/patrones-python';
import {TIPOS_DE_DATO} from '../../src/app/shared/datos-personales';
import {abrirPdf,guardarPdf} from '../../src/app/core/local/pdf';
import { guardarVisorPdf } from '../../src/app/core/local/visor-pdf';
const todos = TIPOS_DE_DATO.map(dato => dato.id);
let datos: BusquedaDatos;
beforeAll(async () => { datos = await prepararBusqueda(todos); });
afterAll(() => datos?.destroy());

it.each([
 ['12345678Z','dni'],['12345678 Z','dni'],['X1234567L','nie'],['ES91 2100 0418 4502 0005 1332','iban'],
 ['4539 1488 0343 6467','tarjeta'],['+34 600 123 456','telefono'],['ana.ruiz@ejemplo.es','correo'],
 ['A58818501','cif'],['Q2826004J','cif'],['G28029643','cif'],['1234 BCD','matricula'],['M-1234-AB','matricula'],['28001','codigo_postal'],
])('reconoce y valida %s como %s',(texto,tipo)=>{
  expect(datos.buscar(texto)).toEqual([{inicio:0,fin:texto.length,tipo}]);
});
it.each(['12345678A','X1234567A','ES90 2100 0418 4502 0005 1332','4539 1488 0343 6468','A58818502','Q2826004K','1234 AEI','1234 QQQ','99999'])('rechaza el dato inválido %s',async texto=>{
  // Buscar cada validador por separado: un IBAN inválido aún puede contener teléfonos reales.
  const validadores = await prepararBusqueda(['dni','nie','iban','tarjeta','cif','matricula','codigo_postal']);
  try { expect(validadores.buscar(texto)).toEqual([]); }
  finally { validadores.destroy(); }
});
it('resuelve solapes a favor del dato más largo y conserva posiciones con emoji',async()=>{
  const s='🙂 ES91 2100 0418 4502 0005 1332';
  const propio = await prepararBusqueda(todos, '2100');
  try { expect(propio.buscar(s)).toEqual([{inicio:3,fin:s.length,tipo:'iban'}]); }
  finally { propio.destroy(); }
  expect(await probarPatron({texto:'🙂 EXP-2026\nNada',patron:'(?i)exp-\\d{4}'})).toEqual({total:1,lineas:[[{texto:'🙂 ',coincide:false},{texto:'EXP-2026',coincide:true}],[{texto:'Nada',coincide:false}]]});
  expect((await probarPatron({texto:'a\n',patron:'^$'})).total).toBe(0);
});
function entrada(giro=0) {
  const doc=new m.PDFDocument(),font=new m.Font('Helvetica'),ref=doc.addSimpleFont(font);
  const page=doc.addPage([0,0,400,300],giro,{Font:{F:ref}},'BT /F 12 Tf 30 240 Td (DNI 12345678 Z) Tj 0 -30 Td (Correo ana@ejemplo.es) Tj 0 -30 Td (Conservar este texto) Tj ET');
  doc.insertPage(-1,page);const blob=guardarPdf(doc);page.destroy();ref.destroy();font.destroy();doc.destroy();return {name:'datos.pdf',blob};
}
it.each([0,90,180,270])('inspecciona y elimina el contenido real de una página girada %i',async(giro)=>{
  const p={slug:'anonimizar-pdf/inspeccionar',archivos:[entrada(giro)],opciones:{tipos:['dni','correo']}};
  const previa=await anonimizar(m,p,()=>{});
  expect(previa.datos?.['total']).toBe(2);
  const paginas=previa.datos?.['paginas'] as {marcas:{rect:number[]}[]}[];
  for(const marca of paginas[0].marcas)expect(marca.rect.every(n=>n>=0&&n<=1)).toBe(true);
  const r=await anonimizar(m,{...p,slug:'anonimizar-pdf'},()=>{});expect(r.datos?.['tachadas']).toBe(2);
  const doc=await abrirPdf(m,r.archivos[0]);
  try {
    const page=doc.loadPage(0),text=page.toStructuredText();
    expect(text.asText()).not.toContain('12345678');expect(text.asText()).not.toContain('ana@');expect(text.asText()).toContain('Conservar este texto');
    expect(page.getAnnotations()).toHaveLength(0);
    const pix=page.toPixmap(m.Matrix.identity,m.ColorSpace.DeviceRGB,false),pixels=pix.getPixels();
    for(const marca of paginas[0].marcas) {
      const x=Math.floor((marca.rect[0]+marca.rect[2])/2*pix.getWidth());
      const y=Math.floor((marca.rect[1]+marca.rect[3])/2*pix.getHeight());
      expect([...pixels.slice((y*pix.getWidth()+x)*3,(y*pix.getWidth()+x)*3+3)]).toEqual([0,0,0]);
    }
    pix.destroy();
    // Además del texto visible, comprobar que los objetos de contenido antiguos se eliminaron.
    for(let i=1;i<doc.countObjects();i++) {
      const obj=doc.newIndirect(i);
      try{if(obj.isStream()){const b=obj.readStream();try{expect(b.asString()).not.toContain('12345678');expect(b.asString()).not.toContain('ana@ejemplo.es');}finally{b.destroy();}}}
      finally{obj.destroy();}
    }
    text.destroy();page.destroy();
  }finally{doc.destroy();}
});
it('el blanco elimina el texto sin dejar una barra negra',async()=>{
  const r=await anonimizar(m,{slug:'anonimizar-pdf',archivos:[entrada()],opciones:{tipos:['dni','correo'],color:'blanco'}},()=>{});
  const doc=await abrirPdf(m,r.archivos[0]);
  try{
    const p=doc.loadPage(0),text=p.toStructuredText(),pix=p.toPixmap(m.Matrix.identity,m.ColorSpace.DeviceRGB,false);
    expect(text.asText()).not.toContain('12345678');
    const data=pix.getPixels();expect([...data.slice((60*400+90)*3,(60*400+90)*3+3)]).toEqual([255,255,255]);
    pix.destroy();text.destroy();p.destroy();
  }finally{doc.destroy();}
});

it('tacha solo los caracteres elegidos y coloca la marca con UserUnit', async () => {
  const doc = new m.PDFDocument();
  const font = new m.Font('Helvetica');
  const ref = doc.addSimpleFont(font);
  const objeto = doc.addPage([0, 0, 480, 350], 90, { Font: { F: ref } },
    'BT /F 11 Tf 38 308 Td (izqEXP-4801der) Tj 0 -58 Td (CRUCE) Tj 262 0 Td (COL) Tj ET');
  objeto.put('CropBox', [20, 31, 458, 340]);
  objeto.put('UserUnit', 2.5);
  doc.insertPage(-1, objeto);
  const blob = guardarPdf(doc);
  objeto.destroy(); ref.destroy(); font.destroy(); doc.destroy();

  const peticion = {
    slug: 'anonimizar-pdf/inspeccionar',
    archivos: [{ name: 'recortado.pdf', blob }],
    opciones: { tipos: [], patron: String.raw`EXP-4801|CRUCE\s+COL` },
  };
  const previa = await anonimizar(m, peticion, () => {});
  expect(previa.datos?.['total']).toBe(1);
  const paginas = previa.datos?.['paginas'] as { marcas: { rect: number[] }[] }[];
  const [izquierda, , derecha] = paginas[0].marcas[0].rect;
  expect(izquierda).toBeGreaterThan(0.88);
  expect(derecha).toBeLessThan(0.95);

  const resultado = await anonimizar(m, { ...peticion, slug: 'anonimizar-pdf' }, () => {});
  expect(resultado.datos?.['tachadas']).toBe(1);
  const salida = await abrirPdf(m, resultado.archivos[0]);
  const pagina = salida.loadPage(0);
  const texto = pagina.toStructuredText();
  try {
    expect(texto.asText()).not.toContain('EXP-4801');
    for (const resto of ['izq', 'der', 'CRUCE', 'COL']) expect(texto.asText()).toContain(resto);
  } finally { texto.destroy(); pagina.destroy(); salida.destroy(); }
});

function entradaOblicua(angulo: number, giro: number, unidad: number, cruzada = false) {
  const doc = new m.PDFDocument();
  const fuente = new m.Font('Helvetica');
  const ref = doc.addSimpleFont(fuente);
  const radianes = angulo * Math.PI / 180;
  const coseno = Math.cos(radianes).toFixed(9), seno = Math.sin(radianes).toFixed(9);
  const pagina = doc.addPage([0, 0, 595, 842], giro, { Font: { F: ref } },
    `BT /F 14 Tf ${coseno} ${seno} ${(-Number(seno)).toFixed(9)} ${coseno} 250 542 Tm (izqSUB-4804der) Tj ET\n`
    + `BT /F 13 Tf 130 ${cruzada ? 592 : 742} Td (Texto separado) Tj ET`);
  try {
    pagina.put('CropBox', [20, 232, 490, 812]);
    pagina.put('UserUnit', unidad);
    doc.insertPage(-1, pagina);
    return { name: 'oblicuo.pdf', blob: guardarPdf(doc) };
  } finally { pagina.destroy(); ref.destroy(); fuente.destroy(); doc.destroy(); }
}

const casosOblicuos = [
  [5, 0, 1], [45, 0, 1], [-45, 0, 1], [135, 0, 1],
  [25, 90, 2.5], [35, 180, 1.5], [70, 270, 4],
] as const;

it.each(casosOblicuos.flatMap(caso => [[...caso, false] as const, [...caso, true] as const]))(
  'tacha sólo los glifos de una coincidencia oblicua (%i°, giro %i, escala %s, desde visor %s)',
  async (angulo, giro, unidad, desdeVisor) => {
    const entrada = entradaOblicua(angulo, giro, unidad);
    const peticion = { archivos: [entrada], opciones: { tipos: [], patron: 'SUB-4804' } };
    const anonimizado = await anonimizar(m, {
      ...peticion, slug: desdeVisor ? 'anonimizar-pdf/inspeccionar' : 'anonimizar-pdf',
    }, () => {});
    let resultado = anonimizado;
    if (desdeVisor) {
      const previa = anonimizado.datos as unknown as ZonasAnonimizado;
      expect(previa.total).toBe(1);
      const { rect, cuadro } = previa.paginas[0].marcas[0];
      expect(cuadro).toHaveLength(8);
      expect(cuadro![0]).not.toBe(cuadro![2]);
      expect(cuadro![1]).not.toBe(cuadro![3]);
      resultado = await guardarVisorPdf(m, { ...peticion, slug: 'visor/guardar', opciones: {
        tachados: [{ pagina: 1, color: 'negro', rects: [rect], cuadro }],
      } });
    } else {
      expect(resultado.datos?.['tachadas']).toBe(1);
    }
    const original = await abrirPdf(m, entrada);
    const salida = await abrirPdf(m, resultado.archivos[0]);
    const antes = original.loadPage(0), despues = salida.loadPage(0);
    const originario = antes.toStructuredText(), limpio = despues.toStructuredText();
    try {
      expect(despues.getBounds()).toEqual(antes.getBounds());
      expect(limpio.asText()).not.toContain('SUB-4804');
      expect(limpio.asText()).toContain('Texto separado');
      expect(limpio.asText().split(/\s+/)).toEqual(expect.arrayContaining(['izq', 'der']));
      let punto: m.Point | undefined;
      originario.walk({ onChar(c, origen) { if (c === '-') punto = origen; } });
      expect(punto).toBeDefined();
      const pix = despues.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
      try {
        const [x, y] = punto!.map(Math.round);
        const offset = (y * pix.getWidth() + x) * 3;
        expect([...pix.getPixels().slice(offset, offset + 3)]).toEqual([0, 0, 0]);
      } finally { pix.destroy(); }
    } finally { originario.destroy(); limpio.destroy(); antes.destroy(); despues.destroy(); original.destroy(); salida.destroy(); }
  },
);

it('rechaza el PDF si la coincidencia oblicua se superpone con otros glifos', async () => {
  const entrada = entradaOblicua(135, 0, 1, true);
  await expect(anonimizar(m, {
    slug: 'anonimizar-pdf', archivos: [entrada], opciones: { tipos: [], patron: 'SUB-4804' },
  }, () => {})).rejects.toThrow('texto ajeno');
});

it('elimina los píxeles subyacentes a la marca oblicua y conserva los de alrededor', async () => {
  const doc = new m.PDFDocument();
  const fuente = new m.Font('Helvetica');
  const ref = doc.addSimpleFont(fuente);
  const mapa = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, 500, 700], false);
  mapa.clear(180);
  const imagen = new m.Image(mapa), imagenRef = doc.addImage(imagen);
  const pagina = doc.addPage([0, 0, 595, 842], 0, { Font: { F: ref }, XObject: { Fondo: imagenRef } },
    'q 595 0 0 842 0 0 cm /Fondo Do Q\n'
    + 'BT /F 14 Tf 0.7071068 0.7071068 -0.7071068 0.7071068 250 542 Tm (izqSUB-4804der) Tj ET');
  let blob: Blob;
  try { doc.insertPage(-1, pagina); blob = guardarPdf(doc); }
  finally { pagina.destroy(); imagenRef.destroy(); imagen.destroy(); mapa.destroy(); ref.destroy(); fuente.destroy(); doc.destroy(); }
  const resultado = await anonimizar(m, {
    slug: 'anonimizar-pdf', archivos: [{ name: 'oblicuo-imagen.pdf', blob }],
    opciones: { tipos: [], patron: 'SUB-4804' },
  }, () => {});

  const salida = await abrirPdf(m, resultado.archivos[0]);
  const hoja = salida.findPage(0);
  const objetos = hoja.get('Resources', 'XObject');
  let imagenes = 0;
  try {
    objetos.forEach(objeto => {
      const subtipo = objeto.get('Subtype');
      try {
        if (subtipo.asName() !== 'Image') return;
        imagenes++;
        const imagen = salida.loadImage(objeto), fondo = imagen.toPixmap();
        try {
          expect(fondo.getWidth()).toBe(500);
          const pixels = fondo.getPixels(), stride = fondo.getStride();
          const pixel = (x: number, y: number) => [...pixels.slice(y * stride + x * 3, y * stride + x * 3 + 3)];
          expect(pixel(236, 216)).toEqual([255, 255, 255]);
          expect(pixel(215, 194)).toEqual([180, 180, 180]);
        } finally { fondo.destroy(); imagen.destroy(); }
      } finally { subtipo.destroy(); objeto.destroy(); }
    });
    expect(imagenes).toBe(1);
  } finally { objetos.destroy(); hoja.destroy(); salida.destroy(); }
});

function entradaConAlternativas(contenido: string, propiedad = 'ADA-4805', contenidoForma?: string) {
  const doc = new m.PDFDocument();
  const font = new m.Font('Helvetica');
  const ref = doc.addSimpleFont(font);
  const alternativa = doc.newString(propiedad);
  const recursos = { Font: { F: ref }, Properties: { Propiedad: { ActualText: alternativa } } };
  const forma = contenidoForma ? doc.addStream(contenidoForma, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 180, 40], Resources: { Font: { F: ref } },
  }) : undefined;
  const pagina = doc.addPage([0, 0, 480, 350], 0, forma ? { ...recursos, XObject: { Fm: forma } } : recursos, contenido);
  try {
    doc.insertPage(-1, pagina);
    return { name: 'texto-alternativo.pdf', blob: guardarPdf(doc) };
  } finally { pagina.destroy(); forma?.destroy(); alternativa.destroy(); ref.destroy(); font.destroy(); doc.destroy(); }
}

it('tacha el texto dibujado y las alternativas inline y nombradas', async () => {
  const entrada = entradaConAlternativas([
    '/Span << /ActualText (Alias) >> BDC BT /F 12 Tf 28 298 Td (REAL-5021) Tj ET EMC',
    '/Span << /ActualText <FEFF004F00430055004C0054004F002D0034003800300036> >> BDC ' +
      'BT /F 12 Tf 28 260 Td (Simbolo) Tj ET EMC',
    'BT /F 12 Tf 28 225 Td (Izquierda ) Tj /Span /Propiedad BDC (SimboloNombrado) Tj EMC ( Derecha) Tj ET',
    '/Span << /ActualText (Etiqueta accesible intacta) >> BDC BT /F 12 Tf 28 190 Td (Accesible) Tj ET EMC',
    'q 1 0 0 1 28 120 cm /Fm Do Q q 1 0 0 1 250 120 cm /Fm Do Q',
  ].join('\n'), 'ADA-4805',
  '/Span <</ActualText (ENFORM-9500)>> BDC BT /F 12 Tf 12 15 Td (CodigoDibujado) Tj ET EMC');
  const peticion = {
    slug: 'anonimizar-pdf/inspeccionar', archivos: [entrada],
    opciones: { tipos: [], patron: 'REAL-5021|OCULTO-4806|ADA-4805|ENFORM-9500' },
  };
  const previa = await anonimizar(m, peticion, () => {});
  expect(previa.datos?.['total']).toBe(5);
  const datos = ['REAL-5021', 'OCULTO-4806', 'ADA-4805', 'ENFORM-9500'];
  expect(new Set(previa.datos?.['ejemplos'] as string[])).toEqual(new Set(datos));
  const resultado = await anonimizar(m, { ...peticion, slug: 'anonimizar-pdf' }, () => {});
  expect(resultado.datos?.['tachadas']).toBe(5);

  const salida = await abrirPdf(m, resultado.archivos[0]);
  const pagina = salida.loadPage(0);
  const semantico = pagina.toStructuredText();
  const literal = pagina.toStructuredText('ignore-actualtext');
  const objeto = pagina.getObject();
  const propiedad = objeto.get('Resources', 'Properties', 'Propiedad');
  try {
    for (const dato of [...datos, 'Simbolo', 'CodigoDibujado']) {
      expect(semantico.asText()).not.toContain(dato);
      expect(literal.asText()).not.toContain(dato);
    }
    for (const texto of ['Izquierda', 'Derecha', 'Etiqueta accesible intacta']) expect(semantico.asText()).toContain(texto);
    expect(literal.asText()).toContain('Accesible');
    expect(propiedad.isNull()).toBe(true);
    for (let i = 1; i < salida.countObjects(); i++) {
      const referencia = salida.newIndirect(i);
      try {
        if (!referencia.isStream()) continue;
        const flujo = referencia.readStream();
        try {
          expect(flujo.asString()).not.toMatch(/REAL-5021|OCULTO-4806|ADA-4805|ENFORM-9500|004F00430055004C0054004F002D0034003800300036/i);
        } finally { flujo.destroy(); }
      } finally { referencia.destroy(); }
    }
  } finally { propiedad.destroy(); objeto.destroy(); literal.destroy(); semantico.destroy(); pagina.destroy(); salida.destroy(); }
});

it.each([
  ['/Propiedad', false, 'izqder'],
  ['<< /ActualText (izqEXP-4801der) >>', false, 'izqder'],
  ['<< /ActualText (izqEXP-4801der) >>', true, 'izqder'],
  ['<< /ActualText (Etiqueta AAAA EXP-4801 doc) >>', false, 'Etiqueta AAAA  doc'],
] as const)('conserva el contexto de la alternativa %s en Form=%s', async (etiqueta, forma, esperada) => {
  const contenido = `/Span ${etiqueta} BDC BT /F 12 Tf 28 ${forma ? 15 : 298} Td (izqEXP-4801der) Tj ET EMC`;
  const entrada = entradaConAlternativas(
    forma ? 'q 1 0 0 1 12 0 cm /Fm Do Q' : contenido,
    'izqEXP-4801der',
    forma ? contenido : undefined,
  );
  const resultado = await anonimizar(m, {
    slug: 'anonimizar-pdf', archivos: [entrada], opciones: { tipos: [], patron: 'EXP-4801' },
  }, () => {});

  expect(resultado.datos?.['tachadas']).toBe(1);
  const salida = await abrirPdf(m, resultado.archivos[0]);
  const pagina = salida.loadPage(0);
  const literal = pagina.toStructuredText('ignore-actualtext');
  const objeto = pagina.getObject();
  const nombrada = objeto.get('Resources', 'Properties', 'Propiedad', 'ActualText');
  try {
    expect(literal.asText().trim().split(/\s+/)).toEqual(['izq', 'der']);
    const alternativas: string[] = [];
    for (let i = 1; i < salida.countObjects(); i++) {
      const referencia = salida.newIndirect(i);
      try {
        if (referencia.isStream()) {
          const flujo = referencia.readStream();
          try {
            const contenido = flujo.asString();
            expect(contenido).not.toMatch(/EXP-4801|004500580050002D0034003800300031/);
            for (const marca of contenido.matchAll(/\/ActualText\s*\(([^()]*)\)/g)) alternativas.push(marca[1]);
          } finally { flujo.destroy(); }
        }
      } finally { referencia.destroy(); }
    }
    if (nombrada.isString()) alternativas.push(nombrada.asString());
    expect(alternativas).toEqual([esperada]);
  } finally { nombrada.destroy(); objeto.destroy(); literal.destroy(); pagina.destroy(); salida.destroy(); }
});

it('recorta la alternativa del árbol estructural', async () => {
  const entrada = entradaConAlternativas([
    '/Span <</MCID 0>> BDC BT /F 12 Tf 28 298 Td (izqEXP-4801der) Tj ET EMC',
    '/Span <</MCID 1>> BDC BT /F 12 Tf 28 260 Td (Accesible) Tj ET EMC',
  ].join('\n'));
  const original = await abrirPdf(m, entrada);
  const trailer = original.getTrailer();
  const catalogo = trailer.get('Root');
  const pagina = original.findPage(0);
  const raiz = original.addObject({ Type: 'StructTreeRoot' });
  const nodos = ['Etiqueta AAAA EXP-4801 doc', 'Etiqueta accesible intacta'].map((alternativa, i) => {
    const cadena = original.newString(alternativa);
    try { return original.addObject({ Type: 'StructElem', S: 'Span', P: raiz, Pg: pagina, K: i, ActualText: cadena }); }
    finally { cadena.destroy(); }
  });
  const arbolPadres = original.addObject({ Nums: [0, nodos] });
  let blob: Blob;
  try {
    pagina.put('StructParents', 0);
    raiz.put('K', nodos);
    raiz.put('ParentTree', arbolPadres);
    catalogo.put('StructTreeRoot', raiz);
    catalogo.put('MarkInfo', { Marked: true });
    blob = guardarPdf(original);
  } finally {
    arbolPadres.destroy(); nodos.forEach(n => n.destroy()); raiz.destroy();
    pagina.destroy(); catalogo.destroy(); trailer.destroy(); original.destroy();
  }
  const resultado = await anonimizar(m, {
    slug: 'anonimizar-pdf', archivos: [{ ...entrada, blob }], opciones: { tipos: [], patron: 'EXP-4801' },
  }, () => {});

  expect(resultado.datos?.['tachadas']).toBe(1);
  const salida = await abrirPdf(m, resultado.archivos[0]);
  const cabecera = salida.getTrailer();
  const hijos = cabecera.get('Root', 'StructTreeRoot', 'K');
  const padres = cabecera.get('Root', 'StructTreeRoot', 'ParentTree', 'Nums', 1);
  try {
    for (const rama of [hijos, padres]) {
      const etiquetas: string[] = [];
      rama.forEach(elemento => {
        const alternativa = elemento.get('ActualText');
        try { etiquetas.push(alternativa.asString()); }
        finally { alternativa.destroy(); elemento.destroy(); }
      });
      expect(etiquetas).toEqual(['Etiqueta AAAA  doc', 'Etiqueta accesible intacta']);
    }
  } finally { hijos.destroy(); padres.destroy(); cabecera.destroy(); salida.destroy(); }
});

it('valida patrones, tipos y PDF sin coincidencias sin producir un resultado',async()=>{
  await expect(prepararBusqueda([], '(')).rejects.toThrow('no es válida');
  await expect(prepararBusqueda([], 'a'.repeat(201))).rejects.toThrow('200');
  const p={slug:'anonimizar-pdf',archivos:[entrada()],opciones:{tipos:['desconocido']}};
  await expect(anonimizar(m,p,()=>{})).rejects.toThrow('Tipo de dato no válido');
  await expect(anonimizar(m,{...p,opciones:{tipos:['nie']}},()=>{})).rejects.toThrow('No se ha encontrado');
});

it('admite todos los ejemplos generados por el ayudante compartido',async()=>{
  const {EJEMPLOS,construir}=await import('../../src/app/shared/regex-guiada');
  for(const e of EJEMPLOS)expect((await probarPatron({texto:e.muestra,patron:construir(e.piezas)})).total,e.nombre).toBe(1);
  expect((await probarPatron({texto:'\\-',patron:'\\\\-'})).total).toBe(1);
});

it('admite grupos y referencias de Python y conserva la posición de caracteres suplementarios', async () => {
  const resultado = await probarPatron({ texto: '🙂 área-área\narea-otro', patron: String.raw`(?P<parte>\w+)-(?P=parte)` });
  expect(resultado).toEqual({ total: 1, lineas: [
    [{ texto: '🙂 ', coincide: false }, { texto: 'área-área', coincide: true }],
    [{ texto: 'area-otro', coincide: false }],
  ] });
  await expect(prepararBusqueda([], '(?<=a+)b')).rejects.toThrow('look-behind requires fixed-width');
  await expect(prepararBusqueda([], 'a{99999999999999999999999}')).rejects.toThrow('La expresión no es válida');
});

it('coincide con el motor Python en el corpus generado de validaciones y solapes',async()=>{
  const {default:casos}=await import('./fixtures/patrones-python.json');
  for(const c of casos)expect(datos.buscar(c.texto),c.texto).toEqual(c.coincidencias);
});

it('no confunde un PDF sin capa de texto con un documento sin datos personales',async()=>{
  const doc=new m.PDFDocument(),page=doc.addPage([0,0,100,100],0,{},'0 0 0 rg 10 10 20 20 re f');doc.insertPage(-1,page);
  const blob=guardarPdf(doc);page.destroy();doc.destroy();
  await expect(anonimizar(m,{slug:'anonimizar-pdf/inspeccionar',archivos:[{name:'escaneado.pdf',blob}],opciones:{tipos:['dni']}},()=>{})).rejects.toThrow('necesita OCR');
});

it('no aplica marcas de tachado previas que el usuario no haya seleccionado',async()=>{
  const original=entrada(),doc=await abrirPdf(m,original),page=doc.loadPage(0),annot=page.createAnnotation('Redact');
  annot.setRect([30,110,200,130]);annot.setContents('Pendiente de revisión');annot.update();
  const blob=guardarPdf(doc);annot.destroy();page.destroy();doc.destroy();
  const peticion = {slug:'anonimizar-pdf/inspeccionar',archivos:[{name:'con-marcas.pdf',blob}],opciones:{tipos:['dni']}};
  expect((await anonimizar(m,peticion,()=>{})).datos?.['total']).toBe(1);
  const resultado = await anonimizar(m,{...peticion,slug:'anonimizar-pdf'},()=>{});
  expect(resultado.datos?.['tachadas']).toBe(1);
  const salida = await abrirPdf(m,resultado.archivos[0]);
  const pagina = salida.loadPage(0), texto = pagina.toStructuredText(), marcas = pagina.getAnnotations();
  try {
    expect(texto.asText()).not.toContain('12345678');
    expect(texto.asText()).toContain('Conservar este texto');
    expect(marcas.map(marca => [marca.getType(), marca.getRect(), marca.getContents()]))
      .toEqual([['Redact', [30,110,200,130], 'Pendiente de revisión']]);
  } finally { marcas.forEach(marca => marca.destroy()); texto.destroy(); pagina.destroy(); salida.destroy(); }
});

it('conserva un trazo que atraviesa la zona de tachado y sigue fuera de ella', async () => {
  const doc = new m.PDFDocument(), fuente = new m.Font('Helvetica'), ref = doc.addSimpleFont(fuente);
  const pagina = doc.addPage([0,0,300,200], 0, { Font: { F: ref } },
    '0 G 2 w 10 155 m 220 155 l S BT /F 12 Tf 40 150 Td (12345678 Z) Tj ET');
  doc.insertPage(-1, pagina);
  const entrada = { name: 'trazo.pdf', blob: guardarPdf(doc) };
  pagina.destroy(); ref.destroy(); fuente.destroy(); doc.destroy();
  const resultado = await anonimizar(m, { slug: 'anonimizar-pdf', archivos: [entrada],
    opciones: { tipos: ['dni'], color: 'blanco' } }, () => {});
  const salida = await abrirPdf(m, resultado.archivos[0]), hoja = salida.loadPage(0);
  const mapa = hoja.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
  try {
    const pixeles = mapa.getPixels();
    const blanco = (x: number) => pixeles[(45 * mapa.getWidth() + x) * 3];
    expect(blanco(20)).toBe(0);
    expect(blanco(60)).toBe(255);
    expect(blanco(200)).toBe(0);
  } finally { mapa.destroy(); hoja.destroy(); salida.destroy(); }
});

it('avisa de las páginas con imágenes sin texto en la inspección y el resultado', async () => {
  const doc = await abrirPdf(m, entrada());
  const pagina = doc.addPage([0, 0, 80, 80], 0, {},
    'q 60 0 0 60 10 10 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /ASCIIHexDecode ID FFFFFF> EI Q');
  doc.insertPage(-1, pagina);
  const archivo = { name: 'mixto.pdf', blob: guardarPdf(doc) };
  pagina.destroy();
  doc.destroy();
  for (const slug of ['anonimizar-pdf/inspeccionar', 'anonimizar-pdf']) {
    const r = await anonimizar(m, {slug, archivos: [archivo], opciones: {tipos: ['dni']}}, () => {});
    expect(r.datos?.['paginas_sin_capa']).toEqual([2]);
  }
});

it('la inspección dice qué adjuntos y firmas no mira, igual que Flask', async () => {
  const muestra = await readFile(new URL('../../../docs/paridad/anonimizar-sin-revisar-referencia.pdf', import.meta.url));
  for (const [archivo, esperado] of [
    [{ name: 'a.pdf', blob: new Blob([Uint8Array.from(muestra)]) }, { adjuntos: ['nómina.txt', 'nota.txt'], firmas: 1 }],
    [entrada(), { adjuntos: [], firmas: 0 }],
  ] as const) {
    const { datos: vistos } = await anonimizar(m, {
      slug: 'anonimizar-pdf/inspeccionar', archivos: [archivo], opciones: { tipos: ['dni'] },
    }, () => undefined);
    expect(vistos).toMatchObject({ total: 1, sin_revisar: esperado });
  }
});
