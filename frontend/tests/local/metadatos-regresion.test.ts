import {it,expect} from 'vitest';import * as m from 'mupdf';import {metadatosPdf} from '../../src/app/core/local/metadatos-pdf';import {guardarPdf} from '../../src/app/core/local/pdf';
import { readFile } from 'node:fs/promises';
import { metadatosTiff } from '../../src/app/core/local/metadatos-tiff';
function fixture(){const d=new m.PDFDocument(),f=new m.Font('Helvetica'),p=d.addPage([0,0,300,400],0,{Font:{F:d.addSimpleFont(f)}},'BT /F 12 Tf 20 200 Td (Texto visible) Tj ET');d.insertPage(-1,p);p.destroy();f.destroy();d.setMetaData('info:Title','Título secreto');d.setMetaData('info:Author','Autor');d.setMetaData('info:CreationDate','D:20261030093000Z');const root=d.getTrailer().get('Root'),xmp=d.addStream('<x:xmpmeta xmlns:x="adobe:ns:meta/">secreto</x:xmpmeta>',{Type:'Metadata',Subtype:'XML'});root.put('Metadata',xmp);xmp.destroy();root.destroy();const e={name:'doc.pdf',blob:guardarPdf(d)};d.destroy();return e;}
const run=(o={},e=fixture(),slug='limpiar-metadatos')=>metadatosPdf(m,{slug,archivos:[e],opciones:{file_ids:['id'],...o}},()=>{});
async function open(o={}){const r=await run(o);return new m.PDFDocument(await r.archivos[0].blob.arrayBuffer());}
it('inspeccion fecha XMP unicode editable',async()=>{const r=await run({},fixture(),'limpiar-metadatos/inspeccionar');const rows=(r.datos?.metadatos as any[])[0];expect(rows.id).toBe('id');expect(rows.campos.find((x:any)=>x.clave==='title').texto).toBe('Título secreto');expect(rows.campos.find((x:any)=>x.clave==='creationDate').texto).toBe('30/10/2026 09:30');expect(rows.campos.find((x:any)=>x.clave==='xmp').editable).toBe(false);});
it('no-op bytes identicos',async()=>{const e=fixture(),r=await run({seleccion:{id:[]}},e);expect(await r.archivos[0].blob.arrayBuffer()).toEqual(await e.blob.arrayBuffer());});
it('borrado selectivo preserva autor y XMP',async()=>{const d=await open({seleccion:{id:['title']}});try{expect(d.getMetaData('info:Title')).toBeUndefined();expect(d.getMetaData('info:Author')).toBe('Autor');expect(d.getTrailer().get('Root','Metadata').isNull()).toBe(false);}finally{d.destroy();}});
it('borrar todo sin fondo preserva texto visible',async()=>{const d=await open();try{expect(d.getMetaData('info:Author')).toBeUndefined();expect(d.getTrailer().get('Root','Metadata').isNull()).toBe(true);const p=d.loadPage(0),s=p.toStructuredText();expect(s.asText()).toContain('Texto visible');s.destroy();p.destroy();}finally{d.destroy();}});
it('edita Unicode y fecha calendario valida',async()=>{const d=await open({seleccion:{id:[]},cambios:{id:{title:'Nuevo año 😀',creationDate:'29/02/2024 14:30'}}});try{expect(d.getMetaData('info:Title')).toBe('Nuevo año 😀');expect(d.getMetaData('info:CreationDate')).toBe('D:20240229143000');}finally{d.destroy();}});
it.each([{seleccion:{id:['title']},cambios:{id:{title:'Conflicto'}}},{cambios:{id:{creationDate:'31/02/2026'}}},{cambios:{id:{title:'x'.repeat(501)}}},{a_fondo:'si'}])('rechaza ajustes %j',async(o)=>{await expect(run(o)).rejects.toThrow();});
it('limpieza fondo conserva texto visible (impacto O01 conocido)',async()=>{const d=await open({a_fondo:true});try{const p=d.loadPage(0),s=p.toStructuredText();expect(s.asText()).toContain('Texto visible');s.destroy();p.destroy();}finally{d.destroy();}});
// La pantalla manda «a fondo» con título y autor ya marcados para borrar (lo
// de serie). La limpieza a fondo quita el diccionario Info entero, y borrar
// después cada campo de un Info que ya no existe fallaba con «not a dict (null)».
it('a fondo con campos marcados y un cambio, como lo manda la pantalla',async()=>{const d=await open({a_fondo:true,seleccion:{id:['title','author']},cambios:{id:{subject:'Nuevo asunto'}}});try{expect(d.getMetaData('info:Title')).toBeUndefined();expect(d.getMetaData('info:Author')).toBeUndefined();expect(d.getMetaData('info:Subject')).toBe('Nuevo asunto');}finally{d.destroy();}});

it('limpia respuestas, acciones directas, adjuntos y texto oculto de la muestra de paridad', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/metadatos-referencia.pdf', import.meta.url));
  const resultado = await run({ a_fondo: true }, { name: 'referencia.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const doc = new m.PDFDocument(await resultado.archivos[0].blob.arrayBuffer());
  const pagina = doc.loadPage(0);
  const root = doc.getTrailer().get('Root');
  const texto = pagina.toStructuredText();
  const anotaciones = pagina.getAnnotations();
  try {
    expect(texto.asText().trim()).toBe('Contenido visible');
    expect(doc.resolveLink(pagina.getLinks()[0])).toBe(1);
    expect(root.get('AcroForm', 'Fields', 0, 'V').asString()).toBe('Valor privado del formulario');
    expect(doc.getEmbeddedFiles()).toEqual({});
    expect(root.get('AF').isNull()).toBe(true);
    expect(root.get('Metadata').isNull()).toBe(true);
    expect(doc.findPage(0).getInheritable('Resources').get('Metadata').isNull()).toBe(true);
    expect(root.get('OpenAction', 'JS').isNull()).toBe(true);
    expect(root.get('AA', 'WC', 'JS').isNull()).toBe(true);
    expect(anotaciones.map(a => a.getType())).toEqual(['FileAttachment', 'Text']);
    expect(anotaciones[1].getContents()).toBe('Comentario que se conserva');
    const adjunto = anotaciones[0].getObject().get('FS', 'EF', 'F').readStream();
    try { expect(adjunto.asString()).toBe(' '); } finally { adjunto.destroy(); }
  } finally {
    anotaciones.forEach(anotacion => anotacion.destroy());
    texto.destroy(); root.destroy(); pagina.destroy(); doc.destroy();
  }
});

it('inspecciona y edita el TIFF multipágina con el mismo motor que Flask', async () => {
  const original = await readFile(new URL('../../../docs/paridad/metadatos-multipagina.tiff', import.meta.url));
  const entrada = { name: 'paginas.tif', blob: new Blob([new Uint8Array(original)]) };
  const inspeccionar = (archivo = entrada) =>
    metadatosTiff({ slug: 'metadatos-tiff/inspeccionar', archivos: [archivo], opciones: { file_ids: ['id'] } });
  const informe = (await inspeccionar()).datos?.['metadatos'] as { campos: { clave: string; texto: string }[] }[];
  expect(informe[0].campos.map(campo => campo.clave)).toContain('iptc');
  const { archivos: [salida] } = await metadatosTiff({
    slug: 'metadatos-tiff', archivos: [entrada],
    opciones: { file_ids: ['id'], seleccion: { id: ['iptc'] }, cambios: { id: { 'exif:315': 'José Fernández' } } },
  });
  expect(salida.name).toBe('paginas-sin-metadatos.tiff');
  const editada = Buffer.from(await salida.blob.arrayBuffer());
  expect(editada.includes('IPTC privado')).toBe(false);
  expect(editada.includes('Autor pagina 2')).toBe(false);
  expect(editada.subarray(1074, 5106)).toEqual(original.subarray(1074, 5106));
  expect(editada.subarray(6194, 10354)).toEqual(original.subarray(6194, 10354));
  const metadatos = (await inspeccionar(salida)).datos?.['metadatos'] as typeof informe;
  expect(metadatos[0].campos.map(campo => campo.clave)).toEqual(['exif:306', 'exif:315', 'xmp']);
  expect(metadatos[0].campos[1].texto).toBe('José Fernández');
});

// La forma no trae recursos y usa el estado gráfico de la página. Al aplicar el
// tachado pendiente, MuPDF lo tiraba y el rectángulo dejaba de ser transparente.
it('la limpieza a fondo conserva lo que una forma hereda de la página', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/forma-recursos-heredados-referencia.pdf', import.meta.url));
  const resultado = await run({ a_fondo: true }, { name: 'forma.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const doc = new m.PDFDocument(await resultado.archivos[0].blob.arrayBuffer());
  try {
    const pagina = doc.loadPage(0), mapa = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false, true);
    const i = 500 * mapa.getStride() + 240 * 3;
    expect([...mapa.getPixels().slice(i, i + 3)]).toEqual([255, 128, 128]);
    expect(pagina.toStructuredText().asText()).toContain('Dentro de la forma');
    expect(pagina.getAnnotations()).toHaveLength(0);
  } finally { doc.destroy(); }
});

it('la limpieza a fondo escribe el texto de los tachados pendientes, girado con su página', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/tachado-con-texto-referencia.pdf', import.meta.url));
  const resultado = await run({ a_fondo: true }, { name: 'tachado.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const doc = new m.PDFDocument(await resultado.archivos[0].blob.arrayBuffer());
  try {
    const direcciones = new Set<string>();
    const estructura = doc.loadPage(0).toStructuredText();
    estructura.walk({ beginLine: (_caja, _modo, [x, y]) => { direcciones.add(`${Math.round(x)},${Math.round(y)}`); } });
    const texto = estructura.asText().replace(/\s+/g, ' ');
    expect(texto).not.toContain('Dato que se borra');
    for (const escrito of ['SUSTITUTO SECRETO', 'Centrado ñ €', 'Derecha', 'una sola línea del recuadro']) expect(texto).toContain(escrito);
    expect([...direcciones]).toEqual(['0,1']);
  } finally { doc.destroy(); }
});

it.each(['firmas/objstm.pdf', 'revisiones-firma/revision-xref-flujo.pdf'])('quita y corrige los datos con la xref en un flujo: %s', async ruta => {
  const bytes = await readFile(new URL('../../../docs/paridad/' + ruta, import.meta.url));
  const entrada = { name: 'flujo.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  const limpiar = async (opciones: Record<string, unknown>, origen = entrada) => {
    const salida = (await run(opciones, origen)).archivos[0];
    const doc = new m.PDFDocument(await salida.blob.arrayBuffer());
    try {
      expect(Object.keys(doc.getTrailer().get('Root').asJS() as object)).not.toContain('CajaTemporal');
      return { productor: doc.getMetaData('info:Producer'), titulo: doc.getMetaData('info:Title'), salida };
    } finally { doc.destroy(); }
  };
  expect((await limpiar({})).productor).toBeUndefined();
  expect((await limpiar({ a_fondo: true })).productor).toBeUndefined();
  expect((await limpiar({ seleccion: { id: ['producer'] } })).productor).toBeUndefined();
  expect(await limpiar({ cambios: { id: { title: 'Título nuevo' } } })).toMatchObject({ productor: undefined, titulo: 'Título nuevo' });
  expect(await limpiar({ seleccion: { id: [] }, cambios: { id: { title: 'Título nuevo' } } }))
    .toMatchObject({ productor: 'pyHanko 0.36.2', titulo: 'Título nuevo' });
});

it('limpia un PDF con el recuento de páginas equivocado', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/aplanar-recuento-referencia.pdf', import.meta.url));
  const [salida] = (await run({}, { name: 'recuento.pdf', blob: new Blob([new Uint8Array(bytes)]) })).archivos;
  const antes = new m.PDFDocument(new Uint8Array(bytes)), despues = new m.PDFDocument(await salida.blob.arrayBuffer());
  try {
    expect(despues.countPages()).toBe(antes.countPages());
    expect(despues.getMetaData('info:Producer')).toBeUndefined();
  } finally { antes.destroy(); despues.destroy(); }
});
