import { readFile } from 'node:fs/promises';
import * as m from 'mupdf';
import { expect, it } from 'vitest';
import { abrirPdf, ejecutarPdf, previsualizarPdf } from '../../src/app/core/local/pdf';

async function entrada(name: string) {
  const bytes = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url));
  return { name, blob: new Blob([new Uint8Array(bytes)]) };
}

it('ajusta el mosaico de logo al CropBox visible de cada página y conserva el giro', async () => {
  const [original, logo] = await Promise.all(['marca-paginas-referencia.pdf', 'marca-referencia.png'].map(entrada));
  const resultado = await ejecutarPdf(m, { slug: 'marca-de-agua', archivos: [original],
    recursos: { imagen_id: logo }, opciones: { modo: 'imagen', mosaico: true, giro: 30, ancho: 0.4, opacidad: 70 },
  }, () => {});
  const pdf = await abrirPdf(m, resultado.archivos[0]);
  try {
    const proporciones = [];
    for (let numero = 0; numero < pdf.countPages(); numero++) {
      const pagina = pdf.loadPage(numero), texto = pagina.toStructuredText('preserve-images');
      try {
        expect(texto.asText()).toContain(`Página de referencia ${numero + 1}`);
        const [, , ancho, alto] = pagina.getBounds();
        const cajas: m.Rect[] = [];
        texto.walk({ onImageBlock(caja) { cajas.push(caja); } });
        expect(cajas).toHaveLength(12);
        const [x0, y0, x1, y1] = cajas[0];
        expect((x0 + x1) / 2).toBeCloseTo(ancho / 6, 2);
        expect((y0 + y1) / 2).toBeCloseTo(alto / 8, 2);
        const creceX = Math.cos(Math.PI / 6) + Math.sin(Math.PI / 6) / 2;
        const creceY = Math.sin(Math.PI / 6) + Math.cos(Math.PI / 6) / 2;
        const anchura = Math.min(ancho * 0.4, ancho * 0.9 / (3 * creceX), alto * 0.9 / (4 * creceY));
        expect(x1 - x0).toBeCloseTo(anchura * creceX, 2);
        expect(y1 - y0).toBeCloseTo(anchura * creceY, 2);
        proporciones.push(anchura / ancho);
        const pix = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
        try {
          const bytes = pix.getPixels();
          let rojos = 0, azules = 0, alturaRoja = 0, alturaAzul = 0;
          for (let y = 0; y < Math.floor(alto / 4); y++) for (let x = 0; x < Math.floor(ancho / 3); x++) {
            const i = y * pix.getStride() + 3 * x;
            if (bytes[i] - bytes[i + 1] > 60) { rojos++; alturaRoja += y; }
            if (bytes[i + 2] - bytes[i] > 80) { azules++; alturaAzul += y; }
          }
          expect(rojos).toBeGreaterThan(30);
          expect(azules).toBeGreaterThan(30);
          expect(alturaAzul / azules).toBeGreaterThan(alturaRoja / rojos + 5);
        } finally { pix.destroy(); }
      } finally { texto.destroy(); pagina.destroy(); }
    }
    expect(proporciones[1]).toBeGreaterThan(proporciones[0] + 0.1);
  } finally { pdf.destroy(); }
});

it('mantiene el sentido de giro de la marca de texto incluso con una página girada', async () => {
  const original = await entrada('marca-paginas-referencia.pdf');
  const resultado = await ejecutarPdf(m, { slug: 'marca-de-agua', archivos: [original],
    opciones: { texto: 'Marca de prueba', tamano: 26, giro: 30, opacidad: 70 },
  }, () => {});
  const pdf = await abrirPdf(m, resultado.archivos[0]);
  try {
    for (let numero = 0; numero < pdf.countPages(); numero++) {
      const pagina = pdf.loadPage(numero), texto = pagina.toStructuredText();
      try {
        expect(texto.asText()).toContain('Marca de prueba');
        const direcciones: m.Point[] = [];
        texto.walk({ beginLine(_caja, _modo, direccion) { direcciones.push(direccion); } });
        expect(direcciones.some(([x, y]) => Math.abs(x - Math.sqrt(3) / 2) < 0.01 && Math.abs(y + 0.5) < 0.01)).toBe(true);
      } finally { texto.destroy(); pagina.destroy(); }
    }
  } finally { pdf.destroy(); }
});

it('conserva los glifos seleccionables y la vista previa en los cuatro giros', async () => {
  const original = await entrada('marca-capas-referencia.pdf');
  for (const [texto, esperado, mosaico] of [['Año 2026 — revisión Ø € “sí” ™', 'Año 2026 — revisión Ø € “sí” ™', false],
    ['Cafe\u0301 Ω Я 汉 한 ✓', 'Café Ω Я 汉 한 ✓', true]] as const) {
    const archivos = [original], opciones = { texto, tamano: 24, giro: 0, mosaico, pagina: 4 };
    const resultado = await ejecutarPdf(m, { slug: 'marca-de-agua', archivos, opciones }, () => {});
    const previa = await ejecutarPdf(m, { slug: 'marca-de-agua/previsualizar', archivos, opciones }, () => {});
    const pdf = await abrirPdf(m, resultado.archivos[0]);
    try {
      expect(resultado.archivos[0].blob.size).toBeLessThan(200_000);
      for (let i = 0; i < pdf.countPages(); i++) {
        const pagina = pdf.loadPage(i), textoPagina = pagina.toStructuredText();
        try {
          expect(textoPagina.asText()).toContain(`Origen ${i + 1}`);
          expect(textoPagina.asText().split(esperado)).toHaveLength(mosaico ? 13 : 2);
        } finally { textoPagina.destroy(); pagina.destroy(); }
      }
      const render = previsualizarPdf(m, pdf, 4);
      expect(new Uint8Array(await previa.archivos[0].blob.arrayBuffer())).toEqual(new Uint8Array(await render.arrayBuffer()));
    } finally { pdf.destroy(); }
  }
});

it('estampa delante o detrás y conserva el rechazo de permisos cifrados en la vista previa', async () => {
  const [original, logo, cifrado] = await Promise.all([
    'marca-capas-referencia.pdf', 'marca-referencia.png', 'proteger-permisos-referencia.pdf',
  ].map(entrada));
  for (const encima of [true, false]) {
    const resultado = await ejecutarPdf(m, { slug: 'marca-de-agua', archivos: [original],
      recursos: { imagen_id: logo }, opciones: { modo: 'imagen', giro: 0, opacidad: 100, encima } }, () => {});
    const pdf = await abrirPdf(m, resultado.archivos[0]);
    try {
      for (let i = 0; i < pdf.countPages(); i++) {
        const pagina = pdf.loadPage(i), pix = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
        try {
          const pos = Math.floor(pix.getHeight() / 2) * pix.getStride() + 3 * (Math.floor(pix.getWidth() / 2) - 20);
          const punto = [...pix.getPixels().slice(pos, pos + 3)];
          if (encima) expect(punto).not.toEqual([25, 165, 51]);
          else expect(punto).toEqual([25, 165, 51]);
        } finally { pix.destroy(); pagina.destroy(); }
      }
    } finally { pdf.destroy(); }
  }
  for (const slug of ['marca-de-agua', 'marca-de-agua/previsualizar']) {
    for (const [archivo, texto, estado, mensaje] of [[original, '🚀', 400, 'U+1F680'],
      [original, '\u0301', 400, 'ancho visible'],
      [original, 'W'.repeat(120), 400, 'no cabe'], [cifrado, 'Marca', 422, 'permisos cifrados']] as const) {
      await expect(ejecutarPdf(m, { slug, archivos: [archivo], opciones: { texto, mosaico: true } }, () => {}))
        .rejects.toMatchObject({ estado, message: expect.stringContaining(mensaje) });
    }
  }
});
