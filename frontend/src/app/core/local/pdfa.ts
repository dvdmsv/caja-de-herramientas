import type * as MuPDF from 'mupdf';
import { abrirPdf, guardarPdf } from './pdf';
import { incorporar } from './ocr-pdf';
import { restaurarEnlaces } from './pdfa-enlaces';
import type { PeticionMotor, ResultadoMotor } from './tipos';

/** Verifica la declaración; la certificación completa corresponde a veraPDF. */
export async function comprobarPdfa(m: typeof MuPDF, p: PeticionMotor): Promise<ResultadoMotor> {
  if (p.slug.endsWith('/restaurar-texto')) return restaurarTexto(m, p);
  const archivos: ResultadoMotor['archivos'] = [];
  for (const [indice, entrada] of p.archivos.entries()) {
    if (!/\.pdf$/i.test(entrada.name)) throw new Error('Selecciona archivos PDF.');
    const doc = await abrirPdf(m, entrada);
    try {
      if (p.slug.endsWith('/validar')) continue;
      const trailer = doc.getTrailer(), meta = trailer.get('Root', 'Metadata');
      try {
        if (meta.isNull() || !meta.isStream()) throw new Error('El resultado no declara un perfil PDF/A.');
        const buffer = meta.readStream();
        try {
          const xml = buffer.asString(), parte = String(p.opciones['perfil']).slice(0, 1);
          const part = /<pdfaid:part[^>]*>\s*([12])\s*<\/pdfaid:part>/i.exec(xml)?.[1] ?? /pdfaid:part\s*=\s*["']([12])["']/i.exec(xml)?.[1];
          const conformidad = /<pdfaid:conformance[^>]*>\s*([ABU])\s*<\/pdfaid:conformance>/i.exec(xml)?.[1] ?? /pdfaid:conformance\s*=\s*["']([ABU])["']/i.exec(xml)?.[1];
          if (part !== parte || conformidad?.toUpperCase() !== 'B') throw new Error('El resultado no declara el perfil PDF/A solicitado.');
        } finally { buffer.destroy(); }
      } finally { meta.destroy(); trailer.destroy(); }
      const fuente = p.recursos?.[String(indice)];
      if (!fuente) throw new Error('Falta el PDF original para conservar sus enlaces.');
      const original = await abrirPdf(m, fuente);
      try {
        const blob = restaurarEnlaces(m, original, doc) ? guardarPdf(doc, { garbage: 2 }) : entrada.blob;
        archivos.push({ name: entrada.name, blob });
      } finally { original.destroy(); }
    } finally { doc.destroy(); }
  }
  return { archivos };
}

/** PDF/A-1 aplana transparencias; recupera el texto de páginas rasterizadas.
 * La salida se convierte otra vez con Ghostscript para incrustar fuentes y validar
 * las restricciones del perfil, sin volver a introducir transparencias. */
async function restaurarTexto(m: typeof MuPDF, p: PeticionMotor): Promise<ResultadoMotor> {
  const archivos: ResultadoMotor['archivos'] = [];
  const modificados: number[] = [];
  for (const [i, entrada] of p.archivos.entries()) {
    const fuente = p.recursos?.[String(i)];
    if (!fuente) throw new Error('Falta el PDF original para conservar su texto.');
    const original = await abrirPdf(m, fuente), destino = await abrirPdf(m, entrada);
    let modificado = false;
    try {
      if (original.countPages() !== destino.countPages()) throw new Error('La conversión ha cambiado el número de páginas.');
      for (let n = 0; n < original.countPages(); n++) {
        const origen = original.loadPage(n), convertido = destino.loadPage(n);
        try {
          const textoOriginal = origen.toStructuredText(''), textoConvertido = convertido.toStructuredText('');
          try {
            if (textoOriginal.asText().trim() && !textoConvertido.asText().trim()) modificado = restaurarPagina(m, origen, destino, n) || modificado;
          } finally { textoOriginal.destroy(); textoConvertido.destroy(); }
        } finally { origen.destroy(); convertido.destroy(); }
      }
      archivos.push({ name: entrada.name, blob: modificado ? guardarPdf(destino, { garbage: 2 }) : entrada.blob });
      if (modificado) modificados.push(i);
    } finally { original.destroy(); destino.destroy(); }
  }
  return { archivos, datos: { cambiado: modificados.length > 0, modificados } };
}

const normalizarFuente = (nombre: string) => nombre.replace(/^[A-Z]{6}\+/, '');

function restaurarPagina(m: typeof MuPDF, origen: MuPDF.PDFPage, destino: MuPDF.PDFDocument, n: number): boolean {
  const mapas = new Map<string, Map<number, number>>();
  let capa = new m.Text(), ultimo = '', restaurado = false;
  const escribir = () => {
    if (!mapas.size) return;
    incorporarCapa(m, capa, mapas, origen.getBounds(), destino, n);
    restaurado = true;
  };
  const emitir = (texto: MuPDF.Text, matriz: MuPDF.Matrix) => {
    const glifos: { font: MuPDF.Font; trm: MuPDF.Matrix; gid: number; unicode: number; wmode: number }[] = [];
    texto.walk({ showGlyph: (font, trm, gid, unicode, wmode) => {
      if (gid >= 0 && unicode >= 0) glifos.push({ font, trm, gid, unicode, wmode });
    } });
    // Relleno y trazo pueden recorrer los mismos glifos.
    const clave = JSON.stringify([matriz, glifos.map(g => [g.font.pointer, g.trm, g.gid, g.unicode, g.wmode])]);
    if (clave === ultimo) return;
    ultimo = clave;
    for (const { font, trm, gid, unicode, wmode } of glifos) {
      const nombre = normalizarFuente(font.getName());
      let mapa = mapas.get(nombre);
      if (mapa?.has(gid) && mapa.get(gid) !== unicode) {
        // Dos subconjuntos de la misma fuente pueden asignar un mismo glifo a
        // caracteres diferentes. Cada tramo necesita su propio ToUnicode.
        escribir();
        capa.destroy();
        capa = new m.Text();
        mapas.clear();
        mapa = undefined;
      }
      if (!mapa) { mapa = new Map(); mapas.set(nombre, mapa); }
      mapa.set(gid, unicode);
      capa.showGlyph(font, m.Matrix.concat(trm, matriz), gid, unicode, wmode);
    }
  };
  const device = new m.Device({ fillText: emitir, strokeText: (texto, _, matriz) => emitir(texto, matriz), ignoreText: emitir });
  try {
    origen.runPageContents(device, m.Matrix.identity);
    device.close();
    escribir();
    return restaurado;
  } finally { device.destroy(); capa.destroy(); }
}

function incorporarCapa(m: typeof MuPDF, texto: MuPDF.Text, mapas: Map<string, Map<number, number>>,
                        area: MuPDF.Rect, destino: MuPDF.PDFDocument, n: number): void {
  const buffer = new m.Buffer(), writer = new m.DocumentWriter(buffer, 'pdf', 'compress');
  try {
    const dispositivo = writer.beginPage(area);
    try { dispositivo.ignoreText(texto, m.Matrix.identity); }
    finally { dispositivo.destroy(); }
    writer.endPage(); writer.close();
    const capa = new m.PDFDocument(buffer);
    try {
      const pagina = capa.findPage(0), recursos = pagina.getInheritable('Resources'), fuentes = recursos.get('Font');
      try {
        fuentes.forEach(ref => {
          const base = ref.get('BaseFont');
          const mapa = mapas.get(normalizarFuente(base.asName()));
          base.destroy();
          if (!mapa) throw new Error('No se puede conservar la codificación de una fuente. Usa PDF/A-2b para conservar su texto.');
          const mapping = capa.addStream(codigosUnicode(mapa), {});
          try { ref.put('ToUnicode', mapping); }
          finally { mapping.destroy(); }
        });
        incorporar(m, destino, n, capa);
      } finally { fuentes.destroy(); recursos.destroy(); pagina.destroy(); }
    } finally { capa.destroy(); }
  } finally { writer.destroy(); buffer.destroy(); }
}

function codigosUnicode(mapa: Map<number, number>): string {
  const hex = (n: number) => n.toString(16).padStart(4, '0');
  const pares = [...mapa].map(([gid, unicode]) => {
    const texto = String.fromCodePoint(unicode);
    const codigos = texto.length === 2 ? hex(texto.charCodeAt(0)) + hex(texto.charCodeAt(1)) : hex(unicode);
    return `<${hex(gid)}> <${codigos}>`;
  });
  const grupos: string[] = [];
  for (let k = 0; k < pares.length; k += 100) {
    const grupo = pares.slice(k, k + 100);
    grupos.push(`${grupo.length} beginbfchar\n${grupo.join('\n')}\nendbfchar`);
  }
  return '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /CajaUnicode def /CMapType 2 def 1 begincodespacerange <0000> <ffff> endcodespacerange\n'
    + grupos.join('\n') + '\nendcmap CMapName currentdict /CMap defineresource pop end end';
}
