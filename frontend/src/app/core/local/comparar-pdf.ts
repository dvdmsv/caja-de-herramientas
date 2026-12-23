import type * as MuPDF from 'mupdf';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';
import { abrirPdf, base } from './pdf';
import { convertirTexto } from './documentos-texto';
import { estructuraPdf, escaparMarkdown, markdownEstructurado } from './estructura-pdf';
import { alinear, huella, zonasCambiadas, recuadrar, type FranjaComparada, type Pareja, type Zona } from './comparacion';
import { CUOTA_LOCAL, MAXIMO_PIXELES_IMAGEN } from './catalogo';
import { comprobarPixeles } from './limites';
import { cajaRasterDePagina, franjasDePagina } from './raster-pdf';

const PPP = 110;
const LADO_HUELLA = 32;
const MAXIMO_PAGINAS = 100;
const MAXIMO_IMAGENES = 25;
const MAXIMO_DIFERENCIAS = 120;

type Estado = Pareja['estado'];
interface Ilustracion {
  pareja: Pareja;
  jpeg: Uint8Array<ArrayBuffer>;
  ancho: number;
  alto: number;
}

function huellaVisual(m: typeof MuPDF, doc: MuPDF.PDFDocument, numero: number): string {
  const pagina = doc.loadPage(numero);
  try {
    const [x0, y0, x1, y1] = pagina.getBounds();
    const escala = LADO_HUELLA / Math.max(x1 - x0, y1 - y0);
    const miniatura = pagina.toPixmap(m.Matrix.scale(escala, escala), m.ColorSpace.DeviceRGB, false, true);
    try {
      const ancho = String(miniatura.getWidth()).padStart(2, '0');
      const alto = String(miniatura.getHeight()).padStart(2, '0');
      const rgb = miniatura.getPixels().map(v => 48 + (v >> 5));
      return `\0${ancho}${alto}${String.fromCharCode(...rgb)}`;
    } finally { miniatura.destroy(); }
  } finally { pagina.destroy(); }
}

function contarTextos(huellas: string[]): Map<string, number> {
  const cuenta = new Map<string, number>();
  for (const texto of huellas) cuenta.set(texto, (cuenta.get(texto) ?? 0) + 1);
  return cuenta;
}

function medidas(m: typeof MuPDF, pagina: MuPDF.PDFPage, matriz: MuPDF.Matrix) {
  const [x0, y0, x1, y1] = pagina.getBounds();
  const caja = cajaRasterDePagina(m, pagina, matriz);
  const ancho = caja[2] - caja[0], alto = caja[3] - caja[1];
  if (ancho <= 0 || alto <= 0) throw new ErrorMotor(422, 'No se puede rasterizar una página vacía.');
  comprobarPixeles(ancho, alto, MAXIMO_PIXELES_IMAGEN, 'La página');
  return { caja, ancho, alto, anchoPt: x1 - x0, altoPt: y1 - y0 };
}

function rasterizar(m: typeof MuPDF, doc: MuPDF.PDFDocument, numero: number): MuPDF.Pixmap {
  const pagina = doc.loadPage(numero);
  try {
    const matriz = m.Matrix.scale(PPP / 72, PPP / 72);
    medidas(m, pagina, matriz);
    return pagina.toPixmap(matriz, m.ColorSpace.DeviceRGB, false, true);
  } finally { pagina.destroy(); }
}

function* compararFranjas(antes: ReturnType<typeof franjasDePagina>,
                          despues: ReturnType<typeof franjasDePagina>): IterableIterator<FranjaComparada> {
  let anterior: Uint8Array | undefined;
  try {
    for (const { filas, paso, datos } of antes) {
      const longitud = filas * paso;
      anterior ??= new Uint8Array(longitud);
      // Reservar el segundo raster puede invalidar la vista sobre la memoria WASM.
      anterior.set(datos.subarray(0, longitud));
      const siguiente = despues.next();
      if (siguiente.done || siguiente.value.filas !== filas || siguiente.value.paso !== paso) {
        throw new Error('Las franjas comparadas no coinciden.');
      }
      yield { a: anterior.subarray(0, longitud), b: siguiente.value.datos.subarray(0, longitud), filas };
    }
  } finally { despues.return(undefined); }
}

function diferenciasVisuales(m: typeof MuPDF, docs: MuPDF.PDFDocument[], a: number, b: number): Zona[] {
  const antes = docs[0].loadPage(a);
  try {
    const despues = docs[1].loadPage(b);
    try {
      const matriz = m.Matrix.scale(PPP / 72, PPP / 72);
      const primera = medidas(m, antes, matriz), segunda = medidas(m, despues, matriz);
      const { ancho, alto } = segunda;
      if (Math.abs(primera.anchoPt - segunda.anchoPt) > 0.01 || Math.abs(primera.altoPt - segunda.altoPt) > 0.01
          || primera.ancho !== ancho || primera.alto !== alto) return [[0, 0, ancho, alto]];
      return zonasCambiadas(compararFranjas(franjasDePagina(m, antes, matriz, primera.caja),
        franjasDePagina(m, despues, matriz, segunda.caja)), ancho);
    } finally { despues.destroy(); }
  } finally { antes.destroy(); }
}

function tituloPagina({ a, b, estado }: Pareja): string {
  return `Página ${(b ?? a!) + 1} · ${estado}`;
}

function piePagina({ a, estado }: Pareja): string {
  if (estado === 'añadida') return 'Esta página no estaba en el documento de antes.';
  if (estado === 'quitada') return 'Esta página estaba en el documento de antes y ya no está.';
  return `Lo recuadrado es lo que cambia respecto a la página ${a! + 1} del documento de antes.`;
}

function textoInforme(peticion: PeticionMotor, docs: MuPDF.PDFDocument[], parejas: Pareja[], lineas: string[][],
                      diferencias: Pareja[], porEstado: Record<Estado, number>, identicos: boolean, imagenes: number): string {
  const plano = (texto: string) => escaparMarkdown(texto.trim().replace(/\s+/g, ' ')).replace(/[#~]/g, '\\$&');
  const fragmento = (texto: string) => plano(texto.replace(/\\([\\`*_\[\]<>|])/g, '$1'));
  const texto = ['# Comparación de dos documentos', '', '| | Documento | Páginas |', '|---|---|---|',
    `| Antes | ${plano(peticion.archivos[0].name)} | ${docs[0].countPages()} |`,
    `| Después | ${plano(peticion.archivos[1].name)} | ${docs[1].countPages()} |`, ''];
  if (identicos) {
    texto.push('**Los dos documentos dicen lo mismo y se ven igual.** No hay ninguna diferencia que enseñar.');
    return texto.join('\n');
  }
  const etiquetas: [Estado, string, string][] = [['igual', 'página igual', 'páginas iguales'],
    ['cambiada', 'cambiada', 'cambiadas'], ['añadida', 'añadida', 'añadidas'], ['quitada', 'quitada', 'quitadas']];
  const resumen = etiquetas.filter(([estado]) => porEstado[estado]).map(([estado, singular, plural]) =>
    `${porEstado[estado]} ${porEstado[estado] === 1 ? singular : plural}`);
  const frase = resumen.length > 1 ? `${resumen.slice(0, -1).join(', ')} y ${resumen.at(-1)}` : resumen[0];
  texto.push(`**${frase ?? 'No hay páginas que comparar'}.**`, '', '## Lo que cambia en el texto', '');
  if (diferencias.length) {
    for (const diff of diferencias.slice(0, MAXIMO_DIFERENCIAS)) {
      if (diff.a === null) texto.push(`- **Añadido:** ${fragmento(lineas[1][diff.b!])}`);
      else if (diff.b === null) texto.push(`- **Quitado:** ~~${fragmento(lineas[0][diff.a])}~~`);
      else texto.push(`- **Cambiado:** ~~${fragmento(lineas[0][diff.a])}~~ → ${fragmento(lineas[1][diff.b])}`);
    }
    if (diferencias.length > MAXIMO_DIFERENCIAS) texto.push(`- …y ${diferencias.length - MAXIMO_DIFERENCIAS} cambios más.`);
  } else texto.push('Nada: el texto es el mismo en los dos documentos. Lo que cambia se ve, pero no se lee.');
  const paginas = parejas.filter(pareja => pareja.estado !== 'igual');
  if (paginas.length) {
    texto.push('', '## Página a página', '', ...paginas.map(pareja => `- ${tituloPagina(pareja)}`), '',
      peticion.opciones['imagenes'] === false ? 'Informe sin imágenes.' : `Se incluyen imágenes de ${imagenes} páginas.`);
  }
  return texto.join('\n');
}

/** Las páginas con lo que cambia recuadrado, con el tamaño que cabe entre el título y el pie. */
function paginasConImagen(imagenes: Ilustracion[]): string {
  return imagenes.map(({ pareja, jpeg, ancho, alto }) => {
    const escala = Math.min(482 / ancho, 638 / alto);
    let binario = '';
    for (let i = 0; i < jpeg.length; i += 32768) binario += String.fromCharCode(...jpeg.subarray(i, i + 32768));
    return ['', '<div style="page-break-after: always"></div>', '', `### ${tituloPagina(pareja)}`, '',
      `<p><img src="data:image/jpeg;base64,${btoa(binario)}" alt="Página" `
        + `style="width:${(ancho * escala).toFixed(1)}pt;height:${(alto * escala).toFixed(1)}pt"></p>`, '',
      `*${piePagina(pareja)}*`, ''].join('\n');
  }).join('\n');
}

/** Lee el texto y deja cada página con el giro que tenía, que también se compara. */
function estructuraSinGirar(m: typeof MuPDF, doc: MuPDF.PDFDocument) {
  const giros = Array.from({ length: doc.countPages() }, (_, n) => {
    const pagina = doc.findPage(n), giro = pagina.getInheritable('Rotate');
    try { return giro.isNumber() ? giro.asNumber() : 0; }
    finally { giro.destroy(); pagina.destroy(); }
  });
  try { return estructuraPdf(m, doc); }
  finally {
    for (const [n, giro] of giros.entries()) {
      const pagina = doc.findPage(n);
      try { pagina.put('Rotate', giro); }
      finally { pagina.destroy(); }
    }
  }
}

export async function compararPdf(m: typeof MuPDF, p: PeticionMotor,
                                  avance: (hechos: number, total: number) => void): Promise<ResultadoMotor> {
  if (p.archivos.length !== 2 || p.archivos.some(a => !/\.pdf$/i.test(a.name))) {
    throw new ErrorMotor(400, 'Elige exactamente dos PDF para comparar.');
  }
  const conImagenes = p.opciones['imagenes'] === undefined ? true : p.opciones['imagenes'];
  if (typeof conImagenes !== 'boolean') throw new ErrorMotor(400, 'La opción de imágenes no es válida.');
  const docs: MuPDF.PDFDocument[] = [];
  try {
    for (const entrada of p.archivos) docs.push(await abrirPdf(m, entrada));
    if (docs.some(d => d.countPages() > MAXIMO_PAGINAS)) {
      throw new ErrorMotor(413, 'Se comparan documentos de hasta 100 páginas. Divide el PDF en tramos.');
    }
    const paginas = docs.map(doc => estructuraSinGirar(m, doc));
    let caracteres = 0;
    const textos = paginas.map(doc => doc.map(pagina => {
      const texto = pagina.lineas.map(linea => linea.tramos.map(tramo => tramo.texto).join('')).join(' ');
      caracteres += texto.length;
      if (caracteres > 2_000_000) throw new ErrorMotor(413, 'El texto supera dos millones de caracteres. Divide los PDF en tramos.');
      return huella(texto);
    }));
    const [cuentaA, cuentaB] = textos.map(contarTextos);
    const repetidos = new Set([...cuentaA.keys()].filter(texto =>
      cuentaB.has(texto) && (cuentaA.get(texto)! > 1 || cuentaB.get(texto)! > 1)));
    const huellas = textos.map((doc, indice) => doc.map((texto, numero) =>
      !texto || repetidos.has(texto)
        ? huellaVisual(m, docs[indice], numero) + (texto ? `\0${texto}` : '')
        : texto));
    const parejas = alinear(huellas[0], huellas[1]);
    const ilustraciones: Ilustracion[] = [];
    let bytes = 0;
    for (const [i, pareja] of parejas.entries()) {
      let zonas: Zona[] = [];
      if (pareja.a !== null && pareja.b !== null) {
        zonas = diferenciasVisuales(m, docs, pareja.a, pareja.b);
        if (zonas.length) pareja.estado = 'cambiada';
      }
      if (conImagenes && ilustraciones.length < MAXIMO_IMAGENES && (zonas.length || pareja.a === null || pareja.b === null)) {
        const pix = pareja.b === null ? rasterizar(m, docs[0], pareja.a!) : rasterizar(m, docs[1], pareja.b);
        try {
          const ancho = pix.getWidth(), alto = pix.getHeight();
          recuadrar(pix.getPixels(), ancho, alto, zonas);
          const jpeg = new Uint8Array(pix.asJPEG(72));
          bytes += jpeg.byteLength;
          if (bytes > CUOTA_LOCAL) throw new ErrorMotor(413, 'Las imágenes del informe superan 250 MB. Desactiva las imágenes.');
          ilustraciones.push({ pareja, jpeg, ancho, alto });
        } finally { pix.destroy(); }
      }
      avance(i + 1, parejas.length);
    }
    const lineas = paginas.map(doc => markdownEstructurado(doc).texto.split(/\r?\n/).map(s => s.trim()).filter(Boolean));
    const diferencias = alinear(lineas[0], lineas[1]).filter(pareja => pareja.estado !== 'igual');
    const porEstado: Record<Estado, number> = { igual: 0, cambiada: 0, añadida: 0, quitada: 0 };
    for (const pareja of parejas) porEstado[pareja.estado]++;
    const identicos = !porEstado.cambiada && !porEstado.añadida && !porEstado.quitada && !diferencias.length;
    const texto = textoInforme(p, docs, parejas, lineas, diferencias, porEstado, identicos, ilustraciones.length)
      + (identicos ? '' : paginasConImagen(ilustraciones));
    const informe = await convertirTexto(m, { slug: 'markdown-a-pdf', archivos: [{ name: 'informe.md', blob: new Blob([texto]) }],
      opciones: { saltos: false } }, () => {});
    const { blob } = informe.archivos[0];
    if (blob.size > CUOTA_LOCAL) throw new ErrorMotor(413, 'El informe supera 250 MB.');
    const [a, b] = p.archivos.map(archivo => base(archivo.name).slice(0, 40));
    return { archivos: [{ name: `${a}-vs-${b}.pdf`, blob }], datos: { comparacion: {
      identicos, iguales: porEstado.igual, cambiadas: porEstado.cambiada, anadidas: porEstado.añadida,
      quitadas: porEstado.quitada, diferencias: diferencias.length,
    } } };
  } finally { docs.forEach(doc => doc.destroy()); }
}
