import * as mupdf from 'mupdf';
import { describe, expect, it, vi } from 'vitest';
import { convertirTexto } from '../../src/app/core/local/documentos-texto';
import type { PeticionMotor } from '../../src/app/core/local/tipos';

const peticion = (html: string, opciones = {}): PeticionMotor => ({
  slug: 'html-a-pdf', opciones, archivos: [{ name: 'página.html', blob: new Blob([html]) }],
} as unknown as PeticionMotor);

/** Lo que entrega el WebView: dos páginas, los destinos por nombre y un enlace de un píxel por título. */
function impreso(html: string, conDestino: (ancla: string) => number | null): ArrayBuffer {
  const doc = new mupdf.PDFDocument();
  for (let i = 0; i < 2; i++) doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, doc.newDictionary(), ''));
  const destinos = doc.addObject(doc.newDictionary()), anotaciones = doc.newArray();
  const enlace = (caja: number[], ancla: string) => anotaciones.push(doc.addObject({
    Type: doc.newName('Annot'), Subtype: doc.newName('Link'), Rect: caja, Dest: doc.newName(ancla),
  }));
  enlace([50, 700, 120, 720], 'propio');
  for (const [, ancla] of html.matchAll(/<a href="#([^"]+)" style="all:initial/g)) {
    enlace([0, 841, 0.75, 842], ancla);
    const pagina = conDestino(decodeURIComponent(ancla));
    if (pagina !== null) destinos.put(ancla, [doc.findPage(pagina), doc.newName('XYZ'), 0, 700, 0]);
  }
  doc.findPage(0).put('Annots', anotaciones);
  doc.getTrailer().get('Root').put('Dests', destinos);
  return doc.saveToBuffer().asUint8Array().slice().buffer as ArrayBuffer;
}

const HTML = `<!doctype html><head><title> Un
  título </title><meta name="author" content="Ana Ejemplo"><base href="https://example.com/">
  <link rel="stylesheet" href="https://example.com/a.css"><style>@media print{.x{display:flex}}</style></head>
  <body onload="x()"><h1 id="año">Uno &amp; dos</h1><h2 style="display:none">Oculto</h2><h3>Tres</h3>
  <script>malo()</script><noscript><a href="file:///etc/hosts">sin guion</a></noscript>
  <img src="https://example.com/i.png" alt="Alternativo"><form><input value="valor"></form>
  <a href="java&#10;script:alert(1)">Malo</a><h2>Fin</h2></body>`;

describe('HTML impreso por el WebView', () => {
  it('entrega el documento saneado, con la hoja elegida y el CSS sin tocar', async () => {
    let recibido = '';
    const imprimir = vi.fn(async (html: string) => { recibido = html; return impreso(html, () => 0); });
    await convertirTexto(mupdf, peticion(HTML, { pagina: 'carta', orientacion: 'horizontal', margen: 7 }), () => undefined, { imprimir });
    expect(imprimir).toHaveBeenCalledWith(expect.any(String), 279.4, 215.9);
    expect(recibido).toContain('@page{size:279.4mm 215.9mm !important;margin:7mm !important}');
    expect(recibido).toContain('@media print{.x{display:flex}}');
    expect(recibido).toContain('<input value="valor">');
    expect(recibido).toContain('Alternativo');
    expect(recibido).toContain('sin guion');
    expect(recibido).not.toMatch(/example\.com|file:|script:|malo\(|onload|<base/);
  });

  it('pone el índice y las propiedades, y quita sólo sus enlaces', async () => {
    const paginas: Record<string, number | null> = { 'año': 0, 'caja-titulo-1': null, 'caja-titulo-2': 0, 'caja-titulo-3': 1 };
    const { archivos } = await convertirTexto(mupdf, peticion(HTML), () => undefined,
      { imprimir: async html => impreso(html, ancla => paginas[ancla]) });
    expect(archivos[0].name).toBe('página.pdf');
    const doc = new mupdf.PDFDocument(await archivos[0].blob.arrayBuffer());
    const indice = doc.loadOutline()!;
    expect(indice.map(p => [p.title, p.page])).toEqual([['Uno & dos', 0]]);
    expect(indice[0].down!.map(p => [p.title, p.page])).toEqual([['Tres', 0], ['Fin', 1]]);
    expect(doc.getMetaData('info:Title')).toBe('Un título');
    expect(doc.getMetaData('info:Author')).toBe('Ana Ejemplo');
    expect(doc.findPage(0).get('Annots').length).toBe(1);
  });

  it('sin WebView que pueda, lo maqueta MuPDF', async () => {
    const { archivos } = await convertirTexto(mupdf, peticion('<h1>Hola</h1>'), () => undefined, { imprimir: async () => null });
    const doc = new mupdf.PDFDocument(await archivos[0].blob.arrayBuffer());
    expect(doc.loadPage(0).toStructuredText().asText()).toContain('Hola');
  });

  it('deja a MuPDF el CSS de paginado que el WebView no conoce', async () => {
    const usos = async (css: string) => {
      const imprimir = vi.fn(async () => null);
      await convertirTexto(mupdf, peticion(`<style>${css}</style><p>Hola</p>`), () => undefined, { imprimir });
      return imprimir.mock.calls.length;
    };
    expect(await usos('h1{string-set:titulo content()}')).toBe(0);
    expect(await usos('.pie{position:running(pie)}')).toBe(0);
    expect(await usos('@page :blank{@top-left{content:"-"}}')).toBe(0);
    expect(await usos('h1{break-before:right}')).toBe(0);
    expect(await usos('@page{@bottom-center{content:counter(page)}} h1{break-before:page}')).toBe(1);
    // Lo que se perdería al revés es más: la maquetación entera.
    expect(await usos('h1{string-set:titulo content()} .x{display:flex}')).toBe(1);
    expect(await usos('h1{break-before:right} .x{display:inline-block}')).toBe(1);
    expect(await usos('/* string-set: no */ p{color:red}')).toBe(1);
  });

  it('imprime abierto un desplegable cerrado', async () => {
    let recibido = '';
    await convertirTexto(mupdf, peticion('<details><summary>Más</summary>Dentro</details>'), () => undefined,
      { imprimir: async html => { recibido = html; return null; } });
    expect(recibido).toContain('<details open="">');
  });

  it('un documento vacío se rechaza antes de imprimir', async () => {
    const imprimir = vi.fn();
    await expect(convertirTexto(mupdf, peticion('  \n'), () => undefined, { imprimir })).rejects.toThrow('está vacío');
    expect(imprimir).not.toHaveBeenCalled();
  });
});
