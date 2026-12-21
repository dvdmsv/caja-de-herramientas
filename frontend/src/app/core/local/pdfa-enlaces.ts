import type * as MuPDF from 'mupdf';
import { paginasPorReferencia, resolverDestino } from './pdf-destinos';

const MODOS = new Map([['Fit', 0], ['FitB', 0], ['FitH', 1], ['FitBH', 1],
  ['FitV', 1], ['FitBV', 1], ['FitR', 4], ['XYZ', 3]]);

function desdePagina(m: typeof MuPDF, original: MuPDF.PDFDocument, destino: MuPDF.PDFDocument, numero: number): MuPDF.Matrix {
  const a = original.loadPage(numero), b = destino.loadPage(numero);
  try { return m.Matrix.concat(a.getTransform(), m.Matrix.invert(b.getTransform())); }
  finally { a.destroy(); b.destroy(); }
}

function numeros(objeto: MuPDF.PDFObject): (number | null)[] {
  const valores: (number | null)[] = [];
  for (let i = 0; i < objeto.length; i++) {
    const valor = objeto.get(i);
    try { valores.push(valor.isNumber() ? valor.asNumber() : null); }
    finally { valor.destroy(); }
  }
  return valores;
}

function transformarDestino(m: typeof MuPDF, modo: string, valores: (number | null)[], matriz: MuPDF.Matrix): (string | number | null)[] {
  const [a, b, c, d, e, f] = matriz;
  const cambiaEjes = a === 0;
  const aplicar = (n: number | null, factor: number, desplazamiento: number) => n === null ? null : n * factor + desplazamiento;
  const [x, y, zoom] = valores;
  if (modo === 'XYZ') return [modo, cambiaEjes ? aplicar(y, c, e) : aplicar(x, a, e),
    cambiaEjes ? aplicar(x, b, f) : aplicar(y, d, f), zoom];
  if (modo === 'FitR') return [modo, ...m.Rect.transform(valores as MuPDF.Rect, matriz)];
  if (modo.endsWith('H')) return [cambiaEjes ? modo.replace(/H$/, 'V') : modo, cambiaEjes ? aplicar(x, c, e) : aplicar(x, d, f)];
  if (modo.endsWith('V')) return [cambiaEjes ? modo.replace(/V$/, 'H') : modo, cambiaEjes ? aplicar(x, b, f) : aplicar(x, a, e)];
  return [modo];
}

/** pdfwrite descarta enlaces al archivar. Reconstruir los destinos PDF permitidos sobre las páginas finales. */
export function restaurarEnlaces(m: typeof MuPDF, original: MuPDF.PDFDocument, convertido: MuPDF.PDFDocument): boolean {
  if (original.countPages() !== convertido.countPages()) throw new Error('La conversión ha cambiado el número de páginas.');
  const paginas = paginasPorReferencia(original), matrices = new Map<number, MuPDF.Matrix>();
  const transformar = (n: number): MuPDF.Matrix => {
    const conocida = matrices.get(n);
    if (conocida) return conocida;
    const matriz = desdePagina(m, original, convertido, n);
    matrices.set(n, matriz);
    return matriz;
  };
  let cambiado = false;
  for (let n = 0; n < original.countPages(); n++) {
    const pagina = original.findPage(n), anotaciones = pagina.get('Annots');
    try {
      if (!anotaciones.isArray()) continue;
      const enlaces: MuPDF.PDFObject[] = [];
      for (let i = 0; i < anotaciones.length; i++) {
        const enlace = anotaciones.get(i);
        try {
          if (!enlace.isDictionary() || enlace.get('Subtype').asName() !== 'Link' || (enlace.get('F').asNumber() & 35)) continue;
          const caja = enlace.get('Rect');
          const rect = numeros(caja);
          caja.destroy();
          if (rect.length !== 4 || rect.some(v => v === null || !Number.isFinite(v))) continue;
          const accion = enlace.get('A');
          const tipo = accion.isDictionary() ? accion.get('S').asName() : '';
          const descripcion = {
            Type: convertido.newName('Annot'), Subtype: convertido.newName('Link'), F: 4, Border: [0, 0, 0],
            Rect: m.Rect.transform(rect as MuPDF.Rect, transformar(n)),
          };
          if (tipo === 'URI') {
            const uri = accion.get('URI');
            if (uri.isString() && uri.asString()) enlaces.push(convertido.addObject({ ...descripcion,
              A: { S: convertido.newName('URI'), URI: convertido.newString(uri.asString()) } }));
            uri.destroy();
          } else if (!tipo || tipo === 'GoTo') {
            const destino = resolverDestino(original, tipo === 'GoTo' ? accion.get('D') : enlace.get('Dest'));
            if (destino && destino.length >= 2) {
              const paginaDestino = paginas.get(destino.get(0).asIndirect()), modo = destino.get(1).asName();
              const valores = numeros(destino).slice(2);
              if (paginaDestino !== undefined && valores.length === MODOS.get(modo) && (modo !== 'FitR' || valores.every(v => v !== null))) {
                const [vista, ...coordenadas] = transformarDestino(m, modo, valores, transformar(paginaDestino));
                enlaces.push(convertido.addObject({ ...descripcion,
                  Dest: [convertido.findPage(paginaDestino), convertido.newName(String(vista)), ...coordenadas] }));
              }
            }
          }
          accion.destroy();
        } finally { enlace.destroy(); }
      }
      if (!enlaces.length) continue;
      const paginaFinal = convertido.findPage(n), actuales = paginaFinal.get('Annots');
      const lista = convertido.newArray();
      try {
        for (let i = 0; actuales.isArray() && i < actuales.length; i++) {
          const anotacion = actuales.get(i);
          try { if (!anotacion.isDictionary() || anotacion.get('Subtype').asName() !== 'Link') lista.push(anotacion); }
          finally { anotacion.destroy(); }
        }
        for (const enlace of enlaces) lista.push(enlace);
        paginaFinal.put('Annots', lista);
        cambiado = true;
      } finally {
        enlaces.forEach(enlace => enlace.destroy());
        lista.destroy(); actuales.destroy(); paginaFinal.destroy();
      }
    } finally { anotaciones.destroy(); pagina.destroy(); }
  }
  return cambiado;
}
