import { readFile } from 'node:fs/promises';
import { beforeAll, expect, it } from 'vitest';
import * as m from 'mupdf';
import { anonimizar } from '../../src/app/core/local/anonimizar';
import { abrirPdf, guardarPdf } from '../../src/app/core/local/pdf';
import { quitarTextoInvisibleDelFlujo } from '../../src/app/core/local/texto-invisible';
import type { EntradaMotor, OpcionesMotor } from '../../src/app/core/local/tipos';
import { guardarVisorPdf } from '../../src/app/core/local/visor-pdf';

let muestra: EntradaMotor;
beforeAll(async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/dividir-referencia.pdf', import.meta.url));
  muestra = { name: 'documento.pdf', blob: new Blob([new Uint8Array(bytes)]) };
});

function guardar(opciones: OpcionesMotor, original = muestra) {
  return guardarVisorPdf(m, { slug: 'visor/guardar', archivos: [original], opciones });
}

it('guarda marcas, texto y formulario sobre páginas seleccionadas y conserva el cifrado', async () => {
  const original = await abrirPdf(m, muestra);
  const contrasena = 'clave-visora';
  const cifrado = guardarPdf(original, { encrypt: 'aes-256', 'owner-password': 'propietario', 'user-password': contrasena });
  original.destroy();
  const { archivos: [archivo] } = await guardar({
    contrasena,
    paginas: [{ numero: 3, rotacion: 90 }, { numero: 1 }],
    subrayados: [{ pagina: 3, color: 'amarillo', rects: [[.09, .09, .58, .14]] }],
    tachados: [{ pagina: 1, color: 'negro', rects: [[.09, .08, .68, .14]] }],
    textos: [{ pagina: 3, x: .1, y: .55, texto: 'Nuevo texto Áé', fuente: 'sans', color: 'azul', tamano: 12, rotacion: 90 }],
    campos: [{ nombre: 'referencia', valor: 'Nuevo valor del campo' }],
  }, { ...muestra, blob: cifrado });

  await expect(abrirPdf(m, archivo)).rejects.toThrow('contraseña');
  const editado = await abrirPdf(m, archivo, contrasena);
  try {
    expect(archivo.name).toBe('documento-editado.pdf');
    expect(editado.countPages()).toBe(2);
    expect(editado.getMetaData('encryption')).toContain('256');
    const otraClave = await abrirPdf(m, archivo, 'propietario');
    otraClave.destroy();
    expect(editado.getTrailer().get('Root', 'AcroForm', 'Fields', 0, 'V').asString()).toBe('Nuevo valor del campo');
    const tercera = editado.loadPage(0);
    const primera = editado.loadPage(1);
    try {
      expect(tercera.getBounds()).toEqual([0, 0, 420, 320]);
      expect(tercera.toStructuredText().asText()).toContain('Nuevo texto Áé');
      expect(tercera.getAnnotations().map(anotacion => anotacion.getType())).toEqual(['Highlight']);
      expect(primera.toStructuredText().asText()).not.toContain('Pagina original 1');
      expect(primera.toStructuredText().asText()).toContain('Enlace a la pagina 3');
      expect(editado.resolveLink(primera.getLinks()[0])).toBe(0);
    } finally { primera.destroy(); tercera.destroy(); }
  } finally { editado.destroy(); }
});

it('quita una anotación por su id de PDF.js y conserva los widgets', async () => {
  const doc = await abrirPdf(m, muestra);
  const pagina = doc.loadPage(2);
  const nota = pagina.createAnnotation('Text');
  nota.setRect([32, 150, 48, 166]);
  nota.setContents('Nota de prueba');
  nota.update();
  const anotado = { ...muestra, blob: guardarPdf(doc) };
  nota.destroy();
  pagina.destroy();
  doc.destroy();

  const original = await abrirPdf(m, anotado);
  const paginaOriginal = original.loadPage(2);
  const [guardada] = paginaOriginal.getAnnotations();
  const objeto = guardada.getObject();
  const id = `${objeto.asIndirect()}R`;
  objeto.destroy(); guardada.destroy(); paginaOriginal.destroy(); original.destroy();
  const { archivos: [archivo] } = await guardar({ anotaciones_borradas: [{ pagina: 3, id }] }, anotado);
  const editado = await abrirPdf(m, archivo);
  try {
    const tercera = editado.loadPage(2);
    try {
      expect(tercera.getAnnotations()).toHaveLength(0);
      expect(tercera.getWidgets()[0].getValue()).toBe('Valor de prueba');
    } finally { tercera.destroy(); }
  } finally { editado.destroy(); }
});

it('no confunde los tachados pendientes del PDF con los nuevos', async () => {
  const doc = await abrirPdf(m, muestra);
  const pagina = doc.loadPage(0);
  const anotacion = pagina.createAnnotation('Redact');
  anotacion.setRect([28, 196, 160, 238]);
  anotacion.update();
  const entrada = { ...muestra, blob: guardarPdf(doc) };
  anotacion.destroy(); pagina.destroy(); doc.destroy();
  const { archivos: [archivo] } = await guardar({
    tachados: [{ pagina: 1, color: 'negro', rects: [[.09, .08, .68, .14]] }],
  }, entrada);
  const editado = await abrirPdf(m, archivo);
  const paginaEditada = editado.loadPage(0);
  const existentes = paginaEditada.getAnnotations();
  try {
    expect(existentes.map(a => a.getType())).toEqual(['Redact']);
    expect(existentes[0].getRect()).toEqual([28, 196, 160, 238]);
    expect(paginaEditada.toStructuredText().asText()).not.toContain('Pagina original 1');
  } finally { existentes.forEach(a => a.destroy()); paginaEditada.destroy(); editado.destroy(); }
});

it.each([false, true])('tacha el dato de una página sin cambiar la otra con herencia=%s', async heredado => {
  const doc = new m.PDFDocument();
  const fuente = new m.Font('Helvetica');
  const ref = doc.addSimpleFont(fuente);
  const etiqueta = doc.newString('Antes REF-8600 Después');
  const propiedad = doc.addObject({ ActualText: etiqueta });
  const recursos = doc.addObject({ Font: { F: ref }, Properties: { P: propiedad } });
  let blob: Blob;
  try {
    for (let i = 0; i < 2; i++) {
      const pagina = doc.addPage([0, 0, 480, 350], 0, recursos,
        '/Span /P BDC BT /F 12 Tf 25 245 Td (izqREF-8600der) Tj ET EMC');
      try {
        doc.insertPage(-1, pagina);
        if (heredado) pagina.delete('Resources');
      } finally { pagina.destroy(); }
    }
    if (heredado) {
      const trailer = doc.getTrailer();
      const arbol = trailer.get('Root', 'Pages');
      try { arbol.put('Resources', recursos); } finally { arbol.destroy(); trailer.destroy(); }
    }
    blob = guardarPdf(doc);
  } finally { recursos.destroy(); propiedad.destroy(); etiqueta.destroy(); ref.destroy(); fuente.destroy(); doc.destroy(); }

  const entrada = { ...muestra, blob };
  const previa = await anonimizar(m, {
    slug: 'anonimizar-pdf/inspeccionar', archivos: [entrada], opciones: { tipos: [], patron: 'REF-8600' },
  }, () => {});
  expect(previa.datos?.['total']).toBe(2);
  const paginas = previa.datos?.['paginas'] as { marcas: { rect: number[] }[] }[];
  const [archivo] = (await guardar({
    tachados: [{ pagina: 1, color: 'negro', rects: [paginas[0].marcas[0].rect] }],
  }, entrada)).archivos;

  const salida = await abrirPdf(m, archivo);
  try {
    for (const [i, esperada] of ['Antes  Después', 'Antes REF-8600 Después'].entries()) {
      const pagina = salida.loadPage(i);
      const objeto = pagina.getObject();
      const recursos = objeto.getInheritable('Resources');
      const actual = recursos.get('Properties', 'P', 'ActualText');
      const literal = pagina.toStructuredText('ignore-actualtext');
      try {
        expect(actual.asString()).toBe(esperada);
        expect(literal.asText().includes('REF-8600')).toBe(i === 1);
      } finally { literal.destroy(); actual.destroy(); recursos.destroy(); objeto.destroy(); pagina.destroy(); }
    }
  } finally { salida.destroy(); }

  if (heredado) {
    const [ambas] = (await guardar({
      tachados: paginas.map((pagina, i) => ({ pagina: i + 1, color: 'negro', rects: [pagina.marcas[0].rect] })),
    }, entrada)).archivos;
    const doc = await abrirPdf(m, ambas);
    const trailer = doc.getTrailer();
    const recursos = trailer.get('Root', 'Pages', 'Resources');
    try {
      expect(recursos.isNull()).toBe(true);
      for (let i = 1; i < doc.countObjects(); i++) {
        const objeto = doc.newIndirect(i);
        try {
          if (objeto.isDictionary()) {
            const actual = objeto.get('ActualText');
            try { if (actual.isString()) expect(actual.asString()).not.toContain('REF-8600'); }
            finally { actual.destroy(); }
          }
        } finally { objeto.destroy(); }
      }
    } finally { recursos.destroy(); trailer.destroy(); doc.destroy(); }
  }
});

it.each([
  ['25 190', 'REF-8600', 'Antes REF-8600 Después', 'izqREF-8600der'],
  ['112 245', 'REF-8600', 'Antes REF-8600 Después', 'izqREF-8600der'],
  ['25 190', '12345678 Z', 'Norte 12345678 Z Sur', 'izq 12345678 Z der'],
])('tacha sólo una aparición de la etiqueta reutilizada en %s con %s', async (posicion, dato, etiqueta, dibujo) => {
  const doc = new m.PDFDocument();
  const fuente = new m.Font('Helvetica');
  const referencia = doc.addSimpleFont(fuente);
  const texto = doc.newString(etiqueta);
  const idioma = doc.newString('es');
  const pagina = doc.addPage([0, 0, 480, 350], 0, {
    Font: { F: referencia }, Properties: { P: { ActualText: texto, Lang: idioma } },
  }, `/Span /P BDC BT /F 12 Tf 25 245 Td (${dibujo}) Tj ET EMC\n`
    + `/Span /P BDC BT /F 12 Tf ${posicion} Td (${dibujo}) Tj ET EMC`);
  let blob: Blob;
  try { doc.insertPage(-1, pagina); blob = guardarPdf(doc); }
  finally { pagina.destroy(); idioma.destroy(); texto.destroy(); referencia.destroy(); fuente.destroy(); doc.destroy(); }
  const entrada = { ...muestra, blob };
  const previa = await anonimizar(m, {
    slug: 'anonimizar-pdf/inspeccionar', archivos: [entrada], opciones: { tipos: [], patron: dato },
  }, () => {});
  expect(previa.datos?.['total']).toBe(2);
  const paginas = previa.datos?.['paginas'] as { marcas: { rect: number[] }[] }[];
  const [primera] = paginas[0].marcas.sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
  const [archivo] = (await guardar({ tachados: [{ pagina: 1, color: 'negro', rects: [primera.rect] }] }, entrada)).archivos;
  const salida = await abrirPdf(m, archivo);
  const objeto = salida.findPage(0), recursos = objeto.getInheritable('Resources'), propiedades = recursos.get('Properties');
  const editada = salida.loadPage(0), semantico = editada.toStructuredText(), literal = editada.toStructuredText('ignore-actualtext');
  try {
    const etiquetas: [string, string][] = [];
    propiedades.forEach(propiedad => {
      const actual = propiedad.get('ActualText'), lang = propiedad.get('Lang');
      try { etiquetas.push([actual.asString(), lang.asString()]); }
      finally { lang.destroy(); actual.destroy(); propiedad.destroy(); }
    });
    expect(etiquetas).toHaveLength(2);
    expect(etiquetas).toEqual(expect.arrayContaining([[etiqueta.replace(dato, ''), 'es'], [etiqueta, 'es']]));
    expect(semantico.asText().split(dato)).toHaveLength(2);
    expect(literal.asText().split(dato)).toHaveLength(2);
  } finally {
    literal.destroy(); semantico.destroy(); editada.destroy(); propiedades.destroy(); recursos.destroy();
    objeto.destroy(); salida.destroy();
  }
});

const variantesEstructurales: { seleccion: [number, string][]; esperadas: string[] }[] = [
  { seleccion: [[0, '12345678Z']], esperadas: ['Antes  Después', 'Antes 12345678Z Después'] },
  { seleccion: [[0, '1234'], [1, '5678Z']], esperadas: ['Antes 5678Z Después', 'Antes 1234 Después'] },
];

async function abrirTachadoDeEtiquetas(muestraPdf: string, seleccion: [number, string][]) {
  const buffer = await readFile(new URL(`../../../docs/paridad/${muestraPdf}.pdf`, import.meta.url));
  const entrada = { ...muestra, blob: new Blob([new Uint8Array(buffer)]) };
  const rects = [];
  for (const [renglon, patron] of seleccion) {
    const previa = await anonimizar(m, {
      slug: 'anonimizar-pdf/inspeccionar', archivos: [entrada], opciones: { tipos: [], patron },
    }, () => {});
    expect(previa.datos?.['total']).toBe(2);
    const paginas = previa.datos?.['paginas'] as { marcas: { rect: number[] }[] }[];
    rects.push(paginas[0].marcas.sort((a, b) => a.rect[1] - b.rect[1])[renglon].rect);
  }
  const [archivo] = (await guardar({ tachados: [{ pagina: 1, color: 'negro', rects }] }, entrada)).archivos;
  return abrirPdf(m, archivo);
}

it.each(variantesEstructurales)('recorta por posición las etiquetas del árbol estructural ($esperadas)', async ({ seleccion, esperadas }) => {
  const salida = await abrirTachadoDeEtiquetas('tachado-estructural-referencia', seleccion);
  const pagina = salida.loadPage(0);
  const semantico = pagina.toStructuredText();
  const literal = pagina.toStructuredText('ignore-actualtext');
  try {
    const raiz = salida.getTrailer().get('Root', 'StructTreeRoot');
    expect([0, 1].map(i => raiz.get('K', i, 'ActualText').asString())).toEqual([...esperadas].reverse());
    expect([0, 1].map(i => raiz.get('K', i, 'Lang').asString())).toEqual(['es', 'es']);
    expect([0, 1].map(i => raiz.get('ParentTree', 'Nums', 1, i, 'ActualText').asString())).toEqual(esperadas);
    const coincidencias = esperadas.filter(texto => texto.includes('12345678Z')).length;
    expect(semantico.asText().split('12345678Z')).toHaveLength(coincidencias + 1);
    expect(literal.asText().split('12345678Z')).toHaveLength(coincidencias + 1);
  } finally { literal.destroy(); semantico.destroy(); pagina.destroy(); salida.destroy(); }
});

it.each(variantesEstructurales)('recorta por posición las etiquetas en línea ($esperadas)', async ({ seleccion, esperadas }) => {
  const salida = await abrirTachadoDeEtiquetas('tachado-en-linea-referencia', seleccion);
  const objeto = salida.findPage(0), contenido = objeto.get('Contents'), pagina = salida.loadPage(0);
  const literal = pagina.toStructuredText('ignore-actualtext');
  try {
    const flujo = contenido.readStream();
    try {
      const datos = flujo.asUint8Array();
      const etiquetas: string[] = [];
      quitarTextoInvisibleDelFlujo(datos, () => ({}), {
        editarAlternativa: bytes => {
          const cadena = salida.newByteString(bytes);
          try { etiquetas.push(cadena.asString()); } finally { cadena.destroy(); }
          return undefined;
        },
      });
      expect(etiquetas).toEqual([...esperadas, 'Leyenda accesible']);
      expect(new TextDecoder().decode(datos).match(/\/Lang\s*\([^)]+\)/g)?.map(valor => valor.slice(-3, -1)))
        .toEqual(['es', 'fr', 'es']);
      const coincidencias = esperadas.filter(texto => texto.includes('12345678Z')).length;
      expect(literal.asText().split('12345678Z')).toHaveLength(coincidencias + 1);
    } finally { flujo.destroy(); }
  } finally { literal.destroy(); pagina.destroy(); contenido.destroy(); objeto.destroy(); salida.destroy(); }
});

it('tacha sólo una aparición de un Form con etiquetas en línea y con nombre', async () => {
  const buffer = await readFile(new URL('../../../docs/paridad/tachado-form-referencia.pdf', import.meta.url));
  const entrada = { ...muestra, blob: new Blob([new Uint8Array(buffer)]) };
  const previa = await anonimizar(m, {
    slug: 'anonimizar-pdf/inspeccionar', archivos: [entrada], opciones: { tipos: ['dni'], patron: 'REF-8600' },
  }, () => {});
  expect(previa.datos?.['total']).toBe(10);
  const paginas = previa.datos?.['paginas'] as { marcas: { rect: number[] }[] }[];
  const tachados = [[0, 2], [2, 1]].map(([indice, cantidad]) => {
    const rects = paginas[indice].marcas.map(marca => marca.rect).sort((a, b) => a[1] - b[1]).slice(0, cantidad);
    return { pagina: indice + 1, color: 'negro', rects };
  });
  const [archivo] = (await guardar({ tachados }, entrada)).archivos;
  const salida = await abrirPdf(m, archivo);
  const original = ['Antes 12345678Z Después', 'Ficha REF-8600 cerrada'];
  try {
    for (const [indice, etiquetas] of [
      ['Antes  Después', 'Ficha  cerrada', ...original],
      original,
      ['Antes  Después', original[1], ...original],
    ].entries()) {
      const pagina = salida.loadPage(indice), texto = pagina.toStructuredText();
      const literal = pagina.toStructuredText('ignore-actualtext');
      try {
        const compacto = texto.asText().replace(/\s/g, '');
        expect(compacto).toBe(etiquetas.join('').replace(/\s/g, ''));
        for (const dato of ['12345678Z', 'REF-8600']) {
          expect(literal.asText().split(dato)).toHaveLength(etiquetas.filter(t => t.includes(dato)).length + 1);
        }
      } finally { literal.destroy(); texto.destroy(); pagina.destroy(); }
    }
  } finally { salida.destroy(); }
});

it('tachar en otro sitio conserva la letra de una forma dentro de otra', async () => {
  const buffer = await readFile(new URL('../../../docs/paridad/tachado-form-referencia.pdf', import.meta.url));
  const entrada = { ...muestra, blob: new Blob([new Uint8Array(buffer)]) };
  const leer = async (archivo: typeof entrada) => {
    const doc = await abrirPdf(m, archivo), pagina = doc.loadPage(2), texto = pagina.toStructuredText();
    const letras = new Set<string>();
    try {
      texto.walk({ onChar: (_c, _origen, fuente) => { letras.add(fuente.getName()); } });
      return { texto: texto.asText(), letras: [...letras] };
    } finally { texto.destroy(); pagina.destroy(); doc.destroy(); }
  };
  const tachados = [{ pagina: 3, color: 'negro', rects: [[0.8, 0.02, 0.85, 0.04]] }];
  const [salida] = (await guardar({ tachados }, entrada)).archivos;
  expect(await leer(salida as typeof entrada)).toEqual(await leer(entrada));
});

it('conserva el formulario al desmarcar una casilla o cambiar una opción', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/aplanar-referencia.pdf', import.meta.url));
  const original = await abrirPdf(m, { name: 'formulario.pdf', blob: new Blob([new Uint8Array(datos)]) });
  const pagina = original.findPage(0);
  const campos = original.getTrailer().get('Root', 'AcroForm', 'Fields');
  const aspecto = original.addStream('0 0 0 rg 0 0 10 10 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] });
  const grupo = original.addObject({ FT: 'Btn', Ff: 1 << 15, T: original.newString('opcion'), V: 'Primera' });
  const opciones = ['Primera', 'Segunda'].map((valor, indice) => original.addObject({
    Type: 'Annot', Subtype: 'Widget', Rect: [30, 30 + 15 * indice, 40, 40 + 15 * indice], P: pagina, Parent: grupo,
    AP: { N: { Off: aspecto, [valor]: aspecto } }, AS: indice === 0 ? valor : 'Off',
  }));
  grupo.put('Kids', opciones);
  campos.push(grupo);
  opciones.forEach(opcion => pagina.get('Annots').push(opcion));
  const lista = original.addObject({ Type: 'Annot', Subtype: 'Widget', Rect: [50, 30, 120, 45], P: pagina,
    FT: 'Ch', T: original.newString('lista'), Opt: [original.newString('Uno'), original.newString('Dos')],
    V: original.newString('Uno'), DA: original.newString('/Helv 10 Tf 0 g') });
  campos.push(lista);
  pagina.get('Annots').push(lista);
  const formulario = { ...muestra, blob: guardarPdf(original) };
  original.destroy();

  const { archivos: [archivo] } = await guardar({ campos: [
    { nombre: 'acepto', valor: '' }, { nombre: 'opcion', valor: 'Segunda' }, { nombre: 'lista', valor: 'Dos' },
  ] }, formulario);
  const editado = await abrirPdf(m, archivo);
  try {
    const camposEditados = editado.getTrailer().get('Root', 'AcroForm', 'Fields');
    expect(camposEditados.get(1, 'V').asName()).toBe('Off');
    expect(camposEditados.get(2, 'V').asName()).toBe('Segunda');
    expect(camposEditados.get(2, 'Kids', 0, 'AS').asName()).toBe('Off');
    expect(camposEditados.get(2, 'Kids', 1, 'AS').asName()).toBe('Segunda');
    expect(camposEditados.get(3, 'V').asString()).toBe('Dos');
  } finally { editado.destroy(); }
});

it('exporta anotaciones editables y coloca una imagen orientada con el visor', async () => {
  const pixmap = new m.Pixmap(m.ColorSpace.DeviceRGB, [0, 0, 2, 1], false);
  pixmap.getPixels().set([255, 0, 0, 0, 0, 255]);
  const datos = `data:image/png;base64,${Buffer.from(pixmap.asPNG()).toString('base64')}`;
  pixmap.destroy();
  const { archivos: [archivo] } = await guardar({
    notas: [{ pagina: 1, x: .1, y: .2, texto: 'Revisión móvil', color: 'azul' }],
    trazos: [{ pagina: 1, trazos: [[[.15, .3], [.25, .35]], [[.16, .4], [.19, .45]]], grosor: 3 }],
    formas: [
      { pagina: 1, figura: 'flecha', desde: [.3, .3], hasta: [.8, .4], grosor: 4 },
      { pagina: 1, figura: 'rectangulo', desde: [.4, .45], hasta: [.3, .42] },
      { pagina: 1, figura: 'elipse', desde: [.5, .45], hasta: [.7, .55] },
    ],
    sellos: [{ pagina: 1, rect: [.1, .6, .35, .9], texto: 'Aprobado', color: 'rojo', rotacion: 90 }],
    imagenes: [{ pagina: 1, rect: [.7, .6, .95, .9], rotacion: 90, datos }],
  });
  const doc = await abrirPdf(m, archivo);
  const pagina = doc.loadPage(0);
  const anotaciones = pagina.getAnnotations();
  try {
    expect(anotaciones.map(a => a.getType())).toEqual(['Line', 'Square', 'Circle', 'Ink', 'Text', 'FreeText']);
    const [flecha, , , trazo, nota, sello] = anotaciones;
    expect(flecha.getLineEndingStyles().end).toBe('OpenArrow');
    expect(flecha.getBorderWidth()).toBe(4);
    expect(trazo.getInkList().map(linea => linea.length)).toEqual([2, 2]);
    expect(trazo.getBorderWidth()).toBe(3);
    expect(nota.getIcon()).toBe('Comment');
    expect(nota.getContents()).toBe('Revisión móvil');
    expect(sello.getContents()).toBe('Aprobado');
    expect(sello.getQuadding()).toBe(1);
    expect(sello.getObject().get('Rotate').asNumber()).toBe(90);
    const apariencia = sello.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, true);
    try { expect(apariencia.getPixels().some((valor, indice) => indice % 4 === 3 && valor > 0)).toBe(true); }
    finally { apariencia.destroy(); }
    const render = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false, false);
    try {
      const pixels = render.getPixels();
      const color = (x: number, y: number) => [...pixels.slice((y * render.getWidth() + x) * 3, (y * render.getWidth() + x) * 3 + 3)];
      const rojo = color(256, 357);
      const azul = color(256, 270);
      expect(rojo[0]).toBeGreaterThan(rojo[2]);
      expect(azul[2]).toBeGreaterThan(azul[0]);
    } finally { render.destroy(); }
  } finally { anotaciones.forEach(a => a.destroy()); pagina.destroy(); doc.destroy(); }
});

it('rechaza una anotación fuera de la página y una imagen que no coincide con su formato', async () => {
  await expect(guardar({ notas: [{ pagina: 1, x: 1.2, y: .2, texto: 'Nota' }] }))
    .rejects.toMatchObject({ estado: 400 });
  await expect(guardar({ imagenes: [{ pagina: 1, rect: [.1, .2, .4, .5], datos: 'data:image/png;base64,AAAA' }] }))
    .rejects.toMatchObject({ estado: 400 });
});
