import type * as MuPDF from 'mupdf';
import { corregirUnicode } from './pdf';
import { TAMANO_MAXIMO, TAMANO_MINIMO } from '../../pages/visor/tipografia';
import { ErrorMotor, type OpcionesMotor } from './tipos';

/** La sintaxis PDF admite decimales, sin exponentes en los flujos de contenido. */
export function numerosPdf(valores: readonly number[]): string {
  return valores.map(valor => valor.toFixed(7)).join(' ');
}

export function proyectarPunto([x, y]: MuPDF.Point, [a, b, c, d, e, f]: MuPDF.Matrix): MuPDF.Point {
  return [x * a + y * c + e, x * b + y * d + f];
}

export function proyectarCuadro(
  [x0, y0, x1, y1, x2, y2, x3, y3]: MuPDF.Quad, matriz: MuPDF.Matrix,
): MuPDF.Quad {
  return [...proyectarPunto([x0, y0], matriz), ...proyectarPunto([x1, y1], matriz),
    ...proyectarPunto([x2, y2], matriz), ...proyectarPunto([x3, y3], matriz)];
}

export function rectDeCuadro([x0, y0, x1, y1, x2, y2, x3, y3]: MuPDF.Quad): MuPDF.Rect {
  return [Math.min(x0, x1, x2, x3), Math.min(y0, y1, y2, y3),
    Math.max(x0, x1, x2, x3), Math.max(y0, y1, y2, y3)];
}

export function estampar(m: typeof MuPDF, doc: MuPDF.PDFDocument, n: number, comandos: string,
                         recursos: Record<string, unknown>, encima = true): void {
  const page = doc.loadPage(n), obj = doc.findPage(n);
  try {
    const form = doc.addStream(comandos, { Type:'XObject', Subtype:'Form', BBox:page.getBounds(), Resources:recursos });
    const heredados = obj.getInheritable('Resources');
    const resources = copiarDiccionario(doc, heredados);
    heredados.destroy();
    const anteriores = resources.get('XObject');
    const xobjects = copiarDiccionario(doc, anteriores);
    anteriores.destroy();
    let name = 'CajaEstampa';
    for (;;) {
      const anterior = xobjects.get(name);
      const libre = anterior.isNull();
      anterior.destroy();
      if (libre) break;
      name += '_';
    }
    xobjects.put(name, form);
    resources.put('XObject', xobjects);
    obj.put('Resources', resources);
    const stream = doc.addStream(`q ${numerosPdf(m.Matrix.invert(page.getTransform()))} cm /${name} Do Q\n`,{});
    const old = obj.get('Contents'), contents = doc.newArray();
    const save = doc.addStream('q\n',{}), restore = doc.addStream('\nQ\n',{});
    if(!encima) contents.push(stream);
    contents.push(save);
    if (old.isArray()) old.forEach(flujo => {
      try { contents.push(flujo); }
      finally { flujo.destroy(); }
    });
    else if(!old.isNull()) contents.push(old);
    contents.push(restore);
    if(encima) contents.push(stream);
    obj.put('Contents',contents);
    for(const v of [form,resources,xobjects,stream,old,contents,save,restore]) v.destroy();
  } finally { page.destroy();obj.destroy(); }
}

function copiarDiccionario(doc: MuPDF.PDFDocument, origen: MuPDF.PDFObject): MuPDF.PDFObject {
  const copia = doc.newDictionary();
  if (origen.isDictionary()) origen.forEach((valor, clave) => {
    try { copia.put(clave, valor); }
    finally { valor.destroy(); }
  });
  return copia;
}

const FUENTES: Record<string, readonly string[]> = {
  sans: ['Helvetica', 'Helvetica-Bold'],
  serif: ['Times-Roman', 'Times-Bold'],
  mono: ['Courier', 'Courier-Bold'],
};
const COLORES: Record<string, readonly number[]> = {
  negro: [0, 0, 0], azul: [26 / 255, 63 / 255, 208 / 255], rojo: [200 / 255, 30 / 255, 30 / 255],
};
const CUERPO_MODELO = 32;
const ALTURA_MAYUSCULAS = 0.7;
const ALTO_TEXTO_EN_CELDA = 1.2;
const COLUMNAS = 3, FILAS = 4;
const APROVECHAMIENTO = 0.9;

function numero(o: OpcionesMotor, clave: string, defecto: number, min: number, max: number, entero = false): number {
  const valor = o[clave] === undefined ? defecto : o[clave];
  const cadenaValida = typeof valor === 'string' && valor.trim() && (!entero || /^[+-]?\d+$/.test(valor.trim()));
  const v = Number(valor);
  if (!Number.isFinite(v) || (typeof valor !== 'number' && typeof valor !== 'boolean' && !cadenaValida)) {
    throw new ErrorMotor(400, `El valor de ${clave} no es válido.`);
  }
  return Math.max(min, Math.min(max, entero ? Math.trunc(v) : v));
}

function booleano(o: OpcionesMotor, clave: string, defecto: boolean): boolean {
  const valor = o[clave] === undefined ? defecto : o[clave];
  if (typeof valor !== 'boolean') throw new ErrorMotor(400, `El valor de ${clave} debe ser verdadero o falso.`);
  return valor;
}

export function paginaParaMarca(o: OpcionesMotor, total: number): number {
  return numero(o, 'pagina', 1, 1, total, true);
}

function modeloTexto(m: typeof MuPDF, doc: MuPDF.PDFDocument, texto: string, fuente: string, color: readonly number[]) {
  const principal = new m.Font(fuente);
  let alterna: MuPDF.Font | undefined;
  const modelo = new m.PDFDocument();
  const fuentes: Record<string, MuPDF.PDFObject> = {};
  try {
    let avance = 0;
    const grupos: { tipografia: MuPDF.Font; glifos: string[] }[] = [];
    for (const caracter of texto) {
      const unicode = caracter.codePointAt(0)!;
      let tipografia = principal;
      let glifo = principal.encodeCharacter(unicode);
      if (!glifo) {
        alterna ??= new m.Font('zh-Hans');
        tipografia = alterna;
        glifo = alterna.encodeCharacter(unicode);
      }
      if (!glifo) {
        const codigo = unicode.toString(16).toUpperCase().padStart(4, '0');
        throw new ErrorMotor(400, `La marca de agua contiene un carácter sin glifo disponible (U+${codigo}).`);
      }
      if (grupos.at(-1)?.tipografia !== tipografia) grupos.push({ tipografia, glifos: [] });
      grupos.at(-1)!.glifos.push(glifo.toString(16).padStart(4, '0'));
      avance += tipografia.advanceGlyph(glifo);
    }
    if (avance <= 0) throw new ErrorMotor(400, 'Escribe al menos un carácter con ancho visible para la marca de agua.');

    const ancho = (avance + 2) * CUERPO_MODELO;
    const alto = 3 * CUERPO_MODELO;
    const base = alto / 2 - CUERPO_MODELO * ALTURA_MAYUSCULAS / 2;
    const operaciones = grupos.map(({ tipografia, glifos }) => {
      const nombre = tipografia === principal ? 'F0' : 'F1';
      fuentes[nombre] ??= modelo.addFont(tipografia);
      return `/${nombre} ${CUERPO_MODELO} Tf <${glifos.join('')}> Tj\n`;
    });
    const contenido = `BT ${numerosPdf(color)} rg 1 0 0 1 ${numerosPdf([CUERPO_MODELO, base])} Tm\n`
      + operaciones.join('') + 'ET\n';
    const hoja = modelo.addPage([0, 0, ancho, alto], 0, { Font: fuentes }, contenido);
    try {
      modelo.insertPage(0, hoja);
      // Subconjunta sólo la marca. Las fuentes del PDF pueden servir para editar formularios.
      corregirUnicode(modelo);
      modelo.subsetFonts();
      const flujo = hoja.get('Contents'), diccionario = hoja.get('Resources', 'Font');
      const datos = flujo.readStream(), copia = doc.graftObject(diccionario);
      try {
        return { ref: doc.addObject(copia), comandos: datos.asString(), ancho, alto, unidad: avance };
      } finally { datos.destroy(); copia.destroy(); flujo.destroy(); diccionario.destroy(); }
    } finally { hoja.destroy(); }
  } finally {
    for (const ref of Object.values(fuentes)) ref.destroy();
    modelo.destroy(); principal.destroy(); alterna?.destroy();
  }
}

export function marcaDeAgua(m: typeof MuPDF, doc: MuPDF.PDFDocument, o: OpcionesMotor,
                            imagen?: MuPDF.Image, solo?: number): void {
  const modo = o['modo'] === undefined ? 'texto' : o['modo'];
  if (modo !== 'texto' && modo !== 'imagen') throw new ErrorMotor(400, 'El modo de marca no es válido.');
  const esTexto = modo === 'texto';
  const opacidad = numero(o, 'opacidad', 25, 5, 100, true) / 100;
  const giro = numero(o, 'giro', 45, -180, 180) * Math.PI / 180;
  const angulo = esTexto ? -giro : giro;
  const c = Math.cos(angulo), s = Math.sin(angulo);
  const mosaico = booleano(o, 'mosaico', false), encima = booleano(o, 'encima', true);
  const texto = String(o['texto'] || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
    .replaceAll('\n', ' ').trim().normalize('NFC');
  if (esTexto && (!texto || [...texto].length > 120)) throw new ErrorMotor(400, 'Escribe una marca de entre 1 y 120 caracteres.');
  if (!esTexto && !imagen) throw new ErrorMotor(400, 'Sube la imagen de la marca.');
  const familia = o['fuente'] === undefined ? 'sans' : o['fuente'];
  const color = o['color'] === undefined ? 'negro' : o['color'];
  if (esTexto && (typeof familia !== 'string' || typeof color !== 'string'
      || !Object.hasOwn(FUENTES, familia) || !Object.hasOwn(COLORES, color))) {
    throw new ErrorMotor(400, 'La fuente o el color no son válidos.');
  }
  const tamano = esTexto ? numero(o, 'tamano', 48, TAMANO_MINIMO, TAMANO_MAXIMO, true) : 0;
  const fraccion = esTexto ? 0 : numero(o, 'ancho', 0.4, 0.05, 1);
  const marca = esTexto ? modeloTexto(m, doc, texto, FUENTES[familia as string][booleano(o, 'negrita', true) ? 1 : 0],
      COLORES[color as string])
    : { ref: doc.addImage(imagen!), comandos: '/Marca Do\n', ancho: imagen!.getWidth(), alto: imagen!.getHeight(), unidad: 1 };

  try {
    const proporcion = esTexto ? ALTO_TEXTO_EN_CELDA : marca.alto / marca.ancho;
    const creceX = marca.unidad * Math.abs(c) + proporcion * Math.abs(s);
    const creceY = marca.unidad * Math.abs(s) + proporcion * Math.abs(c);
    const posiciones = mosaico ? Array.from({ length: COLUMNAS * FILAS }, (_, k) =>
      [(k % COLUMNAS + 0.5) / COLUMNAS, (Math.floor(k / COLUMNAS) + 0.5) / FILAS]) : [[0.5, 0.5]];
    const columnas = mosaico ? COLUMNAS : 1, filas = mosaico ? FILAS : 1;
    const recursos = { ExtGState: { GS: { Type: 'ExtGState', ca: opacidad, CA: opacidad } },
      ...(esTexto ? { Font: marca.ref } : { XObject: { Marca: marca.ref } }) };
    const primera = solo === undefined ? 0 : solo - 1;
    const ultima = solo === undefined ? doc.countPages() : solo;
    for (let n = primera; n < ultima; n++) {
      const pagina = doc.loadPage(n);
      const [x0, y0, x1, y1] = pagina.getBounds();
      pagina.destroy();
      const w = x1 - x0, h = y1 - y0;
      let medida = esTexto ? tamano : w * fraccion;
      if (mosaico || esTexto) {
        medida = Math.min(medida, w * APROVECHAMIENTO / (columnas * creceX), h * APROVECHAMIENTO / (filas * creceY));
        if (esTexto && medida < TAMANO_MINIMO) {
          const accion = mosaico ? 'Acorta el texto o desactiva el mosaico.' : 'Acorta el texto.';
          throw new ErrorMotor(400, `La marca de texto no cabe en la página ${n + 1}. ${accion}`);
        }
      }
      const escala = medida / (esTexto ? CUERPO_MODELO : 1);
      const ancho = esTexto ? marca.ancho * escala : medida;
      const alto = esTexto ? marca.alto * escala : medida * proporcion;
      const escalaX = esTexto ? escala : ancho;
      const escalaY = esTexto ? escala : alto;
      const transformacion = numerosPdf([escalaX, 0, 0, -escalaY, -ancho / 2, alto / 2]);
      const contenido = posiciones.map(([px, py]) => {
        const centro = numerosPdf([c, s, -s, c, x0 + px * w, y0 + py * h]);
        return `q /GS gs ${centro} cm ${transformacion} cm\n${marca.comandos}Q\n`;
      }).join('');
      estampar(m, doc, n, contenido, recursos, encima);
    }
  } finally { marca.ref.destroy(); }
}
