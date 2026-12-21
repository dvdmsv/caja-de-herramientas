import type * as MuPDF from 'mupdf';
import { pngDePosicion } from './paleta-png';
import { base64 } from './transferencia-nativa';
import type { GraficoSvg } from './tipos';

interface Ilustracion {
  documento: MuPDF.PDFDocument;
  pagina: MuPDF.PDFPage;
  ancho: number;
  alto: number;
}

/** MuPDF coloca un PNG de reserva y, al escribir el PDF, dibuja el SVG en esa misma caja. */
export class VectoresSvgHtml {
  private readonly ilustraciones = new Map<number, Ilustracion>();

  constructor(private readonly m: typeof MuPDF) {}

  async reservar({ pdf, ancho, alto }: GraficoSvg): Promise<string | undefined> {
    let documento: MuPDF.PDFDocument | undefined;
    let pagina: MuPDF.PDFPage | undefined;
    try {
      documento = new this.m.PDFDocument(await pdf.arrayBuffer());
      if (documento.countPages() !== 1) return;
      pagina = documento.loadPage(0);
      let ppp: number;
      do { ppp = 30000 + crypto.getRandomValues(new Uint32Array(1))[0] % 160000; }
      while (this.ilustraciones.has(ppp));
      const fuente = 'data:image/png;base64,' + await base64(pngDePosicion(ancho, alto, ppp));
      this.ilustraciones.set(ppp, { documento, pagina, ancho, alto });
      pagina = undefined;
      documento = undefined;
      return fuente;
    } catch { return; }
    finally { pagina?.destroy(); documento?.destroy(); }
  }

  get disponible(): boolean { return this.ilustraciones.size > 0; }

  reemplazar(imagen: MuPDF.Image, matriz: MuPDF.Matrix, alfa: number, destino: MuPDF.Device): boolean {
    const ppp = imagen.getXResolution();
    const grafico = this.ilustraciones.get(ppp);
    if (!grafico || ppp !== imagen.getYResolution() || grafico.ancho !== imagen.getWidth()
      || grafico.alto !== imagen.getHeight() || imagen.getNumberOfComponents() !== 1) return false;
    const m = this.m;
    const [x0, y0, x1, y1] = grafico.pagina.getBounds();
    const escala: MuPDF.Matrix = [1 / (x1 - x0), 0, 0, 1 / (y1 - y0), -x0 / (x1 - x0), -y0 / (y1 - y0)];
    const unidad: MuPDF.Rect = [0, 0, 1, 1];
    const recorte = new m.Path();
    recorte.rect(...unidad);
    try { destino.clipPath(recorte, false, matriz); }
    finally { recorte.destroy(); }
    if (alfa < 1) destino.beginGroup(m.Rect.transform(unidad, matriz), m.ColorSpace.DeviceRGB, true, false, 'Normal', alfa);
    try { grafico.pagina.run(destino, m.Matrix.concat(escala, matriz)); }
    finally {
      if (alfa < 1) destino.endGroup();
      destino.popClip();
    }
    return true;
  }

  destruir(): void {
    for (const { pagina, documento } of this.ilustraciones.values()) {
      pagina.destroy();
      documento.destroy();
    }
    this.ilustraciones.clear();
  }
}
