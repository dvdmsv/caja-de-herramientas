import type * as MuPDF from 'mupdf';

/** Visita imágenes y formularios indirectos una sola vez, en orden de página y recurso. */
export function recorrerImagenes(doc: MuPDF.PDFDocument,
                                 visitar: (imagen: MuPDF.PDFObject, recursos: MuPDF.PDFObject) => void | false,
                                 avance: (hechas: number, total: number) => void): void {
  for (const { imagen, recursos } of imagenesDelPdf(doc, avance)) {
    if (visitar(imagen, recursos) === false) break;
  }
}

/** Mantiene vivos la imagen y sus recursos durante la conversión de cada elemento. */
export function* imagenesDelPdf(doc: MuPDF.PDFDocument, avance: (hechas: number, total: number) => void) {
  const vistas = new Set<number>(), formularios = new Set<number>();

  function* recoger(recursos: MuPDF.PDFObject, pendientes: number[]) {
    if (!recursos.isDictionary()) return;
    const objetos = recursos.get('XObject');
    const hijos: number[] = [], imagenes: number[] = [];
    try {
      objetos.forEach(obj => {
        try {
          if (!obj.isIndirect()) return;
          const subtipo = obj.get('Subtype');
          try {
            const id = obj.asIndirect();
            const tipo = subtipo.asName();
            if (tipo === 'Form') hijos.push(id);
            if (tipo === 'Image' && !vistas.has(id)) {
              vistas.add(id);
              imagenes.push(id);
            }
          } finally { subtipo.destroy(); }
        } finally { obj.destroy(); }
      });
    } finally { objetos.destroy(); }
    // Los formularios se visitan después de las imágenes directas de estos recursos.
    for (let i = hijos.length - 1; i >= 0; i--) pendientes.push(hijos[i]);
    for (const id of imagenes) {
      const imagen = doc.newIndirect(id);
      try { yield { imagen, recursos }; }
      finally { imagen.destroy(); }
    }
  }

  const paginas = doc.countPages();
  for (let n = 0; n < paginas; n++) {
    const pendientes: number[] = [];
    try {
      const pagina = doc.findPage(n), recursos = pagina.getInheritable('Resources');
      try { yield* recoger(recursos, pendientes); }
      finally { recursos.destroy(); pagina.destroy(); }
      while (pendientes.length) {
        const id = pendientes.pop()!;
        if (formularios.has(id)) continue;
        formularios.add(id);
        const formulario = doc.newIndirect(id), anidados = formulario.get('Resources');
        try { yield* recoger(anidados, pendientes); }
        finally { anidados.destroy(); formulario.destroy(); }
      }
    } finally { avance(n + 1, paginas); }
  }
}

interface ImagenComprimida { ext: 'jpeg' | 'j2k' | 'jp2' | 'jpx'; datos: Uint8Array<ArrayBuffer>; tipo: string }

const TRANSPORTES = new Set(['ASCII85Decode', 'ASCIIHexDecode', 'FlateDecode', 'LZWDecode', 'RunLengthDecode',
  'A85', 'AHx', 'Fl', 'LZW', 'RL']);

export function tieneMascara(obj: MuPDF.PDFObject): boolean {
  const mascara = obj.get('SMask'), recorte = obj.get('Mask');
  try { return !mascara.isNull() && mascara.asName() !== 'None' || !recorte.isNull() && recorte.asName() !== 'None'; }
  finally { mascara.destroy(); recorte.destroy(); }
}

export function filtrosImagen(obj: MuPDF.PDFObject): string[] {
  const filtro = obj.get('Filter');
  const nombres: string[] = [];
  try {
    if (filtro.isArray()) filtro.forEach(valor => { try { nombres.push(valor.asName()); } finally { valor.destroy(); } });
    else nombres.push(filtro.asName());
  } finally { filtro.destroy(); }
  return nombres;
}

/** Retira los filtros de transporte sin descodificar el JPEG o JPEG 2000. */
export function originalComprimido(m: typeof MuPDF, obj: MuPDF.PDFObject,
                                    nombres = filtrosImagen(obj)): ImagenComprimida | undefined {
  const codec = nombres.at(-1), transportes = nombres.slice(0, -1);
  const esJpeg = codec === 'DCTDecode' || codec === 'DCT';
  if ((!esJpeg && codec !== 'JPXDecode') || transportes.some(t => !TRANSPORTES.has(t))) return;

  const bruto = obj.readRawStream();
  let datos: Uint8Array<ArrayBuffer>;
  try {
    if (!transportes.length) datos = new Uint8Array(bruto.asUint8Array());
    else {
      const auxiliar = new m.PDFDocument(), parametros = obj.get('DecodeParms');
      try {
        const flujo = auxiliar.addRawStream(bruto, { Filter: transportes });
        try {
          if (parametros.isArray()) {
            const seleccion = auxiliar.newArray();
            try {
              for (let i = 0; i < transportes.length; i++) {
                const valor = parametros.get(i);
                try {
                  const copia = auxiliar.graftObject(valor);
                  try { seleccion.push(copia); }
                  finally { copia.destroy(); }
                } finally { valor.destroy(); }
              }
              flujo.put('DecodeParms', seleccion);
            } finally { seleccion.destroy(); }
          } else if (parametros.isDictionary()) {
            const copia = auxiliar.graftObject(parametros);
            try { flujo.put('DecodeParms', copia); }
            finally { copia.destroy(); }
          }
          const bytes = flujo.readStream();
          try { datos = new Uint8Array(bytes.asUint8Array()); }
          finally { bytes.destroy(); }
        } finally { flujo.destroy(); }
      } finally { parametros.destroy(); auxiliar.destroy(); }
    }
  } finally { bruto.destroy(); }

  if (esJpeg && datos[0] === 255 && datos[1] === 216) {
    return { ext: 'jpeg', datos, tipo: 'image/jpeg' };
  }
  if (codec === 'JPXDecode') {
    const caja = [0, 0, 0, 12, 106, 80, 32, 32, 13, 10, 135, 10];
    if (caja.every((byte, i) => byte === datos[i])) {
      const jpx = String.fromCharCode(...datos.slice(20, 24)).startsWith('jpx');
      return { ext: jpx ? 'jpx' : 'jp2', datos, tipo: jpx ? 'image/jpx' : 'image/jp2' };
    }
    if (datos[0] === 255 && datos[1] === 79) return { ext: 'j2k', datos, tipo: 'image/j2c' };
  }
  return undefined;
}
