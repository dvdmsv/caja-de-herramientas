import { it,expect } from 'vitest';
import * as m from 'mupdf';
import { readFile } from 'node:fs/promises';
import { convertirTexto,sanearHtml } from '../../src/app/core/local/documentos-texto';

it('convierte Markdown con tablas a PDF seleccionable y página horizontal',async()=>{
  const r=await convertirTexto(m,{slug:'markdown-a-pdf',archivos:[{name:'informe.md',blob:new Blob(['# Informe\n\n| Producto | Precio |\n|---|---|\n| Pan | 2 € |\n\nUn párrafo con **negrita**.'])}],opciones:{orientacion:'horizontal',pagina:'carta',margen:25,cuerpo:12}},()=>{});
  const doc=new m.PDFDocument(await r.archivos[0].blob.arrayBuffer());
  try {
    const p=doc.loadPage(0),text=p.toStructuredText();
    expect(p.getBounds()[2]).toBeCloseTo(792,1);expect(p.getBounds()[3]).toBeCloseTo(612,1);
    expect(text.asText()).toContain('Informe');expect(text.asText()).toContain('Producto');
    expect(text.asText()).toContain('Página 1 de 1');
    expect(p.search('Informe')[0][0][0]).toBeGreaterThan(65);
    text.destroy();p.destroy();
  } finally{doc.destroy();}
});
it('HTML conserva enlaces seguros y elimina contenido activo y fuentes remotas',async()=>{
  const html='<html><head><script>alert(1)</script><link rel="stylesheet" href="https://example.com/x"></head><body><h1>Prueba</h1><a href="https://example.com">Enlace seguro</a><a href="java&#x09;script:alert(1)">No ejecutar</a><img src="file:///privado"></body></html>';
  const clean=sanearHtml(html);
  expect(clean).not.toContain('<script');expect(clean).not.toContain('file:///');expect(clean).not.toContain('script:alert');expect(clean).not.toContain('<link');
  const r=await convertirTexto(m,{slug:'html-a-pdf',archivos:[{name:'pagina.html',blob:new Blob([html])}],opciones:{margen:15}},()=>{});
  const doc=new m.PDFDocument(await r.archivos[0].blob.arrayBuffer());
  try {
    const p=doc.loadPage(0),text=p.toStructuredText(),links=p.getLinks();
    expect(text.asText()).toContain('Enlace seguro');expect(links.map(l=>l.getURI())).toEqual(['https://example.com']);
    links.forEach(l=>l.destroy());text.destroy();p.destroy();
  } finally{doc.destroy();}
});

it('HTML respeta la codificación declarada y las hojas enlazadas mediante data:', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/html-referencia.html', import.meta.url));
  const { archivos: [archivo] } = await convertirTexto(m, { slug: 'html-a-pdf',
    archivos: [{ name: 'informe.html', blob: new Blob([new Uint8Array(datos)]) }], opciones: {} }, () => {});
  const documento = new m.PDFDocument(await archivo.blob.arrayBuffer());
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const colores: number[][] = [];
  const dispositivo = new m.Device({ fillText: (_text, _matrix, _space, canales) => {
    colores.push(canales.map(canal => Math.round(canal * 255)));
  } });
  try {
    expect(texto.asText()).toContain('Отчёт о работе');
    expect(texto.asText()).toContain('Проверка текста.');
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(colores).toContainEqual([192, 0, 0]);
    expect(colores).toContainEqual([0, 0, 204]);
    expect(colores).not.toContainEqual([0, 255, 0]);
  } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
});

it('valida márgenes y archivos vacíos',async()=>{
  const p={slug:'html-a-pdf',archivos:[{name:'p.html',blob:new Blob([' '])}],opciones:{}};
  await expect(convertirTexto(m,p,()=>{})).rejects.toThrow('vacío');
  await expect(convertirTexto(m,{...p,opciones:{margen:41}},()=>{})).rejects.toThrow('margen');
});

it('HTML imprime las reglas de impresión y enlaza a la posición del ancla', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/html-impresion-referencia.html', import.meta.url));
  const { archivos: [archivo] } = await convertirTexto(m, { slug: 'html-a-pdf',
    archivos: [{ name: 'informe.html', blob: new Blob([new Uint8Array(datos)]) }],
    opciones: { pagina: 'carta', margen: 25 } }, () => {});
  const documento = new m.PDFDocument(await archivo.blob.arrayBuffer());
  try {
    expect(documento.countPages()).toBe(2);
    const portada = documento.loadPage(0), siguiente = documento.loadPage(1);
    const texto = portada.toStructuredText();
    const enlaces = portada.getLinks();
    const colores: number[][] = [];
    const dispositivo = new m.Device({ fillText: (_text, _matrix, _space, canales) => {
      colores.push(canales.map(canal => Math.round(canal * 255)));
    } });
    try {
      expect(portada.getBounds()).toEqual([0, 0, 612, 792]);
      expect(texto.asText()).toContain('Texto para imprimir');
      expect(texto.asText()).not.toContain('Texto para pantalla');
      expect(portada.search('Texto para imprimir')[0][0][0]).toBeCloseTo(70.9, 0);
      portada.run(dispositivo, m.Matrix.identity);
      dispositivo.close();
      expect(colores).toContainEqual([150, 0, 64]);
      expect(colores).toContainEqual([0, 128, 128]);
      expect(enlaces).toHaveLength(1);
      const destino = documento.resolveLinkDestination(enlaces[0]);
      expect(destino.page).toBe(1);
      const [, altura] = siguiente.search('Observaciones del informe')[0][0];
      expect(Math.abs(destino.y - altura)).toBeLessThan(18);
    } finally {
      dispositivo.destroy(); enlaces.forEach(enlace => enlace.destroy()); texto.destroy(); portada.destroy(); siguiente.destroy();
    }
  } finally { documento.destroy(); }
});

it('HTML admite el salto de página en un atributo style', async () => {
  const html = '<div style="break-after: page">Primera hoja</div><div>Segunda hoja</div>';
  const { archivos: [archivo] } = await convertirTexto(m, { slug: 'html-a-pdf',
    archivos: [{ name: 'informe.html', blob: new Blob([html]) }], opciones: {} }, () => {});
  const documento = new m.PDFDocument(await archivo.blob.arrayBuffer());
  try { expect(documento.countPages()).toBe(2); }
  finally { documento.destroy(); }
});

it('HTML imprime hojas importadas mediante data: y respeta su posición en la cascada', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/html-css-importado-referencia.html', import.meta.url));
  const { archivos: [archivo] } = await convertirTexto(m, { slug: 'html-a-pdf',
    archivos: [{ name: 'informe.html', blob: new Blob([new Uint8Array(datos)]) }], opciones: {} }, () => {});
  const documento = new m.PDFDocument(await archivo.blob.arrayBuffer());
  const pagina = documento.loadPage(0);
  const colores: number[][] = [];
  const dispositivo = new m.Device({ fillText: (_texto, _matriz, _espacio, canales) => {
    colores.push(canales.map(canal => Math.round(canal * 255)));
  } });
  try {
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(colores).toEqual([[22, 96, 136], [129, 54, 22], [23, 32, 42], [62, 72, 80]]);
  } finally { dispositivo.destroy(); pagina.destroy(); documento.destroy(); }
});

it('HTML antiguo conserva el formato y deja que las reglas explícitas tengan prioridad', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/html-presentacion-referencia.html', import.meta.url));
  const { archivos: [archivo] } = await convertirTexto(m, { slug: 'html-a-pdf',
    archivos: [{ name: 'informe.html', blob: new Blob([new Uint8Array(datos)]) }], opciones: {} }, () => {});
  const documento = new m.PDFDocument(await archivo.blob.arrayBuffer());
  const pagina = documento.loadPage(0), texto = pagina.toStructuredText();
  const colores: string[] = [], fondos: number[] = [];
  let bordes = 0;
  const dispositivo = new m.Device({
    fillText: (_texto, _matriz, _espacio, canales) => { colores.push(canales.map(c => Math.round(c * 255)).join(',')); },
    fillPath: (ruta, _regla, matriz, _espacio, canales) => {
      if (canales.map(c => Math.round(c * 255)).join(',') === '212,234,217') {
        const xs: number[] = [];
        const [a, , c, , e] = matriz;
        const punto = (x: number, y: number) => { xs.push(a * x + c * y + e); };
        ruta.walk({ moveTo: punto, lineTo: punto });
        fondos.push(Math.max(...xs) - Math.min(...xs));
      } else bordes++;
    },
  });
  try {
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(colores.slice(0, 5)).toEqual(['106,56,24', '170,0,170', '25,96,80', '38,79,188', '0,80,189']);
    const destacado = JSON.parse(texto.asJSON()).blocks.flatMap((bloque: { lines?: { text: string; font: { size: number } }[] }) =>
      bloque.lines ?? []).find((linea: { text: string }) => linea.text === 'Medida destacada');
    expect(destacado.font.size).toBe(18);
    expect(pagina.search('Factura del taller')[0][0][0]).toBeCloseTo(60.5, 0);
    const conRelleno = pagina.search('Detalle con relleno')[0][0][0];
    const sinRelleno = pagina.search('Detalle alineado')[0][0][0];
    expect(conRelleno - sinRelleno).toBeCloseTo(6, 1);
    expect(fondos.some(ancho => Math.abs(ancho - 141) < 3)).toBe(true);
    expect(bordes).toBeGreaterThan(4);
  } finally { dispositivo.destroy(); texto.destroy(); pagina.destroy(); documento.destroy(); }
});

it('HTML aplica CSS por encima de bgcolor y align y conserva los selectores por atributo', async () => {
  const datos = await readFile(new URL('../../../docs/paridad/html-atributos-cascada-referencia.html', import.meta.url));
  const { archivos: [archivo] } = await convertirTexto(m, { slug: 'html-a-pdf',
    archivos: [{ name: 'informe.html', blob: new Blob([new Uint8Array(datos)]) }], opciones: {} }, () => {});
  const documento = new m.PDFDocument(await archivo.blob.arrayBuffer());
  const pagina = documento.loadPage(0);
  const fondos = new Set<string>();
  const dispositivo = new m.Device({ fillPath: (_ruta, _regla, _matriz, _espacio, canales) => {
    fondos.add(canales.map(c => Math.round(c * 255)).join(','));
  } });
  try {
    expect(pagina.search('Izquierda por CSS')[0][0][0]).toBeLessThan(60);
    expect(pagina.search('Derecha por atributo')[0][0][2]).toBeGreaterThan(540);
    expect(pagina.search('Derecha en línea')[0][0][2]).toBeGreaterThan(540);
    pagina.run(dispositivo, m.Matrix.identity);
    dispositivo.close();
    expect(fondos).toEqual(new Set(['129,148,204', '244,218,175', '240,179,222']));
  } finally { dispositivo.destroy(); pagina.destroy(); documento.destroy(); }
});
it('compone una portada Markdown y comienza el contenido en otra página',async()=>{
  const texto='# Memoria anual\n\nDepartamento de pruebas\n\n<div style="page-break-after: always"></div>\n\n## Resultados\n\nContenido del informe.';
  const r=await convertirTexto(m,{slug:'markdown-a-pdf',archivos:[{name:'memoria.md',blob:new Blob([texto])}],opciones:{}},()=>{});
  const doc=new m.PDFDocument(await r.archivos[0].blob.arrayBuffer());
  try {
    expect(doc.countPages()).toBeGreaterThanOrEqual(2);
    const first=doc.loadPage(0),last=doc.loadPage(1),a=first.toStructuredText(),b=last.toStructuredText();
    expect(a.asText()).toContain('Memoria anual');expect(a.asText()).not.toContain('Contenido del informe');
    expect(b.asText()).toContain('Contenido del informe');
    a.destroy();b.destroy();first.destroy();last.destroy();
  }finally{doc.destroy();}
});

it('repite en el pie la primera cabecera de la página o la última anterior', async () => {
  const muestra = await readFile(new URL('../../../docs/paridad/pie-referencia.md', import.meta.url));
  const { archivos: [archivo] } = await convertirTexto(m, { slug: 'markdown-a-pdf',
    archivos: [{ name: 'pie.md', blob: new Blob([new Uint8Array(muestra)]) }], opciones: {} }, () => {});
  const documento = new m.PDFDocument(await archivo.blob.arrayBuffer());
  try {
    expect(documento.countPages()).toBe(3);
    for (const [i, titulo] of ['Primer título', 'Último en la primera página', 'Capítulo de prueba — Καλημέρα'].entries()) {
      const pagina = documento.loadPage(i);
      try {
        const [pie] = pagina.search(titulo).filter(hallazgo => hallazgo[0][1] > 790);
        expect(pie?.[0][0]).toBeCloseTo(56.7, 0);
        expect(pagina.search(`Página ${i + 1} de 3`)[0]?.[0][1]).toBeGreaterThan(790);
      } finally { pagina.destroy(); }
    }
  } finally { documento.destroy(); }
});
