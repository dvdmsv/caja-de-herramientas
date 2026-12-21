import type * as MuPDF from 'mupdf';
import { MAXIMO_PIXELES } from './catalogo';
import { estructuraPdf, type ImagenPdf, type PaginaPdf } from './estructura-pdf';
import { filtrosImagen, imagenesDelPdf, originalComprimido, tieneMascara } from './imagenes-pdf';
import { dibujarImagenAislada, recortesDeIlustracion, type AparicionIlustracion, type RecorteIlustracion } from './recortes-ilustracion';
import { ErrorMotor } from './tipos';

const LADO_MINIMO = 48;
const PAGINAS_DECORACION = 3;
const LIMITE_BYTES = 100 * 1024 * 1024;

interface Colocacion {
  pagina: PaginaPdf;
  caja: MuPDF.Rect;
  transformacion: MuPDF.Matrix;
  sinRecorteNiGiro: boolean;
  posicionDecorativa?: string;
  recortes: RecorteIlustracion[];
  opacidad: number;
  enmascarada?: number;
}

interface Recurso {
  imagen: MuPDF.Image;
  decoraciones: Map<string, Set<number>>;
  colocaciones: Colocacion[];
  jpeg?: Uint8Array<ArrayBuffer>;
}

function posicionDecorativa(caja: MuPDF.Rect, pagina: MuPDF.Rect): string | undefined {
  const [izquierda, arriba, , abajo] = pagina;
  const alto = abajo - arriba;
  let origen: number, lado: string;
  if (caja[1] <= arriba + alto * .08 && caja[3] <= arriba + alto * .2) {
    origen = arriba;
    lado = 'cabecera';
  } else if (caja[3] >= abajo - alto * .08 && caja[1] >= abajo - alto * .2) {
    origen = abajo;
    lado = 'pie';
  } else return;
  return [lado, ...[caja[0] - izquierda, caja[1] - origen, caja[2] - caja[0], caja[3] - caja[1]]
    .map(valor => Math.floor(valor / 2 + .5))].join(',');
}

function colocacionRelativa(colocacion: Colocacion): MuPDF.Matrix {
  const [a, b, c, d, x, y] = colocacion.transformacion;
  return [a, b, c, d, x - colocacion.caja[0], y - colocacion.caja[1]];
}

function buscarJpeg(m: typeof MuPDF, doc: MuPDF.PDFDocument, recursos: Map<number, Recurso>): void {
  if (![...recursos.values()].some(recurso => recurso.colocaciones.some(c => c.sinRecorteNiGiro))) return;
  let bytes = 0;
  for (const { imagen: objeto } of imagenesDelPdf(doc, () => {})) {
    let imagen: MuPDF.Image | undefined;
    try {
      const filtros = filtrosImagen(objeto), ultimo = filtros.at(-1);
      if ((ultimo !== 'DCTDecode' && ultimo !== 'DCT') || tieneMascara(objeto)) continue;
      imagen = doc.loadImage(objeto);
      const recurso = recursos.get(imagen.pointer);
      if (!recurso?.colocaciones.some(c => c.sinRecorteNiGiro) || recurso.jpeg) continue;
      const original = originalComprimido(m, objeto, filtros);
      if (original?.ext === 'jpeg') {
        bytes += original.datos.byteLength;
        if (bytes > LIMITE_BYTES) throw new ErrorMotor(413, 'Las imágenes del documento superan 100 MB.');
        recurso.jpeg = original.datos;
      }
    } catch (error) {
      if (error instanceof ErrorMotor) throw error;
      // Si falla la lectura del original se intenta rasterizar la ilustración.
    } finally { imagen?.destroy(); }
  }
}

function rasterizar(m: typeof MuPDF, doc: MuPDF.PDFDocument, imagen: MuPDF.Image, colocacion: Colocacion): Uint8Array<ArrayBuffer> {
  const ancho = imagen.getWidth(), alto = imagen.getHeight();
  if (ancho * alto > MAXIMO_PIXELES) throw new ErrorMotor(413, 'Una imagen supera 20 megapíxeles.');
  const { caja, transformacion, sinRecorteNiGiro } = colocacion;
  let matriz = transformacion, escala = 1;
  let limites: MuPDF.Rect = [0, 0, ancho, alto];
  if (sinRecorteNiGiro) matriz = [ancho, 0, 0, alto, 0, 0];
  else {
    const [x0, y0, x1, y1] = caja;
    const anchoColumna = Math.hypot(matriz[0], matriz[1]), altoColumna = Math.hypot(matriz[2], matriz[3]);
    if (!anchoColumna || !altoColumna) throw new Error('Imagen con una transformación degenerada.');
    escala = Math.min(
      Math.max(ancho / anchoColumna, alto / altoColumna),
      Math.sqrt(MAXIMO_PIXELES / ((x1 - x0) * (y1 - y0))),
    );
    matriz = colocacionRelativa(colocacion);
    limites = [0, 0, Math.max(1, Math.ceil((x1 - x0) * escala - .00001)),
      Math.max(1, Math.ceil((y1 - y0) * escala - .00001))];
    if (limites[2] * limites[3] > MAXIMO_PIXELES) throw new ErrorMotor(413, 'Una imagen supera 20 megapíxeles.');
  }
  const pix = new m.Pixmap(m.ColorSpace.DeviceRGB, limites, true);
  try {
    pix.clear();
    if (colocacion.enmascarada !== undefined) {
      const dispositivo = new m.DrawDevice(m.Matrix.identity, pix);
      const pagina = doc.loadPage(colocacion.pagina.numero - 1);
      try {
        dibujarImagenAislada(m, pagina, colocacion.enmascarada, [escala, 0, 0, escala, -caja[0] * escala, -caja[1] * escala], dispositivo);
        dispositivo.close();
      } finally { pagina.destroy(); dispositivo.destroy(); }
      return pix.asPNG().slice();
    }
    const dispositivo = new m.DrawDevice(m.Matrix.scale(escala, escala), pix);
    const mascara = imagen.getMask();
    try {
      for (const recorte of colocacion.recortes) {
        const [a, b, c, d, x, y] = recorte.matriz;
        const local: MuPDF.Matrix = [a, b, c, d, x - caja[0], y - caja[1]];
        if (recorte.tipo === 'texto') {
          if (recorte.trazo) dispositivo.clipStrokeText(recorte.texto, recorte.trazo, local);
          else dispositivo.clipText(recorte.texto, local);
        } else if (recorte.trazo) dispositivo.clipStrokePath(recorte.trazado, recorte.trazo, local);
        else dispositivo.clipPath(recorte.trazado, recorte.parImpar, local);
      }
      if (mascara) dispositivo.clipImageMask(mascara, matriz);
      dispositivo.fillImage(imagen, matriz, colocacion.opacidad);
      if (mascara) dispositivo.popClip();
      for (const _ of colocacion.recortes) dispositivo.popClip();
      dispositivo.close();
    } finally { mascara?.destroy(); dispositivo.destroy(); }
    return pix.asPNG().slice();
  } finally { pix.destroy(); }
}

function incorporarIlustraciones(m: typeof MuPDF, doc: MuPDF.PDFDocument, paginas: PaginaPdf[],
                                  porPagina: Map<number, AparicionIlustracion[]>): void {
  const recursos = new Map<number, Recurso>();
  for (const pagina of paginas) {
    for (const aparicion of porPagina.get(pagina.numero) ?? []) {
      const { caja: limites, transformacion, imagen, opacidad, enmascarada } = aparicion;
      let caja: MuPDF.Rect = [Math.max(limites[0], pagina.caja[0]), Math.max(limites[1], pagina.caja[1]),
        Math.min(limites[2], pagina.caja[2]), Math.min(limites[3], pagina.caja[3])];
      const recortes = aparicion.recortes.filter(({ caja: [x0, y0, x1, y1], rectangulo }) =>
        !rectangulo || caja[0] < x0 || caja[1] < y0 || caja[2] > x1 || caja[3] > y1);
      for (const { caja: [x0, y0, x1, y1] } of recortes) {
        caja = [Math.max(caja[0], x0), Math.max(caja[1], y0), Math.min(caja[2], x1), Math.min(caja[3], y1)];
      }
      if (caja[2] - caja[0] < LADO_MINIMO || caja[3] - caja[1] < LADO_MINIMO) continue;
      let recurso = recursos.get(imagen.pointer);
      if (!recurso) {
        recurso = { imagen, decoraciones: new Map(), colocaciones: [] };
        recursos.set(imagen.pointer, recurso);
      }
      const posicion = posicionDecorativa(caja, pagina.caja);
      if (posicion) {
        const apariciones = recurso.decoraciones.get(posicion) ?? new Set<number>();
        apariciones.add(pagina.numero);
        recurso.decoraciones.set(posicion, apariciones);
      }
      const [a, b, c, d, x, y] = transformacion;
      const sinRecorteNiGiro = !recortes.length && enmascarada === undefined && opacidad === 1 && a > 0 && d > 0 && Math.abs(b) + Math.abs(c) < .001
        && [x, y, x + a, y + d].every((valor, i) => Math.abs(valor - caja[i]) < .001);
      recurso.colocaciones.push({ pagina, caja, transformacion, sinRecorteNiGiro,
        posicionDecorativa: posicion, recortes, opacidad, enmascarada });
    }
  }

  for (const recurso of recursos.values()) {
    recurso.colocaciones = recurso.colocaciones.filter(({ posicionDecorativa: posicion }) =>
      !posicion || (recurso.decoraciones.get(posicion)?.size ?? 0) < PAGINAS_DECORACION);
  }
  buscarJpeg(m, doc, recursos);
  let bytes = 0;
  for (const recurso of recursos.values()) {
    const variantes = new Map<string, Omit<ImagenPdf, 'caja'>>();
    const recortadas = new Map<number, Uint8Array<ArrayBuffer>[]>();
    for (const colocacion of recurso.colocaciones) {
      const [x0, y0, x1, y1] = colocacion.caja;
      const clave = colocacion.sinRecorteNiGiro ? 'original'
        : [...colocacionRelativa(colocacion), x1 - x0, y1 - y0, colocacion.opacidad].join(',');
      const propia = !!colocacion.recortes.length || colocacion.enmascarada !== undefined;
      let archivo = propia ? undefined : variantes.get(clave);
      if (!archivo) {
        try {
          archivo = recurso.jpeg && colocacion.sinRecorteNiGiro ? { datos: recurso.jpeg, extension: 'jpg' }
            : { datos: rasterizar(m, doc, recurso.imagen, colocacion) };
        } catch (error) {
          if (error instanceof ErrorMotor) throw error;
          continue;
        }
        let repetida: Uint8Array<ArrayBuffer> | undefined;
        if (propia) {
          const datos = archivo.datos;
          const anteriores = recortadas.get(datos.length) ?? [];
          repetida = anteriores.find(anterior => anterior.every((valor, i) => valor === datos[i]));
          if (!repetida) {
            anteriores.push(datos);
            recortadas.set(datos.length, anteriores);
          }
        } else variantes.set(clave, archivo);
        if (repetida) archivo = { datos: repetida };
        else bytes += archivo.datos.byteLength;
        if (bytes > LIMITE_BYTES) throw new ErrorMotor(413, 'Las imágenes del documento superan 100 MB.');
      }
      colocacion.pagina.imagenes.push({ caja: colocacion.caja, ...archivo });
    }
  }
}

export function estructuraParaEpub(m: typeof MuPDF, doc: MuPDF.PDFDocument,
                                  avance: (n: number, total: number) => void): PaginaPdf[] {
  const retenidos: { destroy(): void }[] = [];
  const originales = new Map<number, MuPDF.Image>();
  const porPagina = new Map<number, AparicionIlustracion[]>();
  try {
    const paginas = estructuraPdf(m, doc, false, avance, {
      formatoTablas: true,
      conservarCasillas: true,
      conservarEnlaces: true,
      conservarSaltos: true,
      conservarBaseNotas: true,
      prepararTexto(pagina, numero) {
        const { apariciones, omitirGlifo } = recortesDeIlustracion(m, pagina, retenidos, originales);
        porPagina.set(numero, apariciones);
        return omitirGlifo;
      },
    });
    if (paginas.some(pagina => pagina.lineas.length)) incorporarIlustraciones(m, doc, paginas, porPagina);
    return paginas;
  } finally {
    for (const objeto of retenidos) objeto.destroy();
  }
}
