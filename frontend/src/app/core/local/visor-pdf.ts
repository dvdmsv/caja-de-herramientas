import type * as MuPDF from 'mupdf';
import { INTERLINEADO, TAMANO_MAXIMO, TAMANO_MINIMO, type ColorTexto, type Fuente } from '../../pages/visor/tipografia';
import { seleccionarPaginas } from './formularios-pdf';
import { estampar, proyectarCuadro, rectDeCuadro } from './marca';
import { editarAlternativas, prepararEstructura, retirarRecursosSustituidos, separarEtiquetasDePagina } from './ocr-contenido';
import { base, guardarPdf } from './pdf';
import { aplicarTachados, aplicarTachadosOblicuos, type CuadroOblicuo } from './tachados-pdf';
import { planificarTachado } from './texto-tachado-pdf';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';
import { escribirAnotaciones, leerAnotaciones } from './visor-anotaciones';
import { canales, giro, lista, numeroPagina, proporcion, tinta } from './visor-validacion';

type Motor = typeof MuPDF;
type Pagina = { numero: number; rotacion: number };
type Marca = { pagina: number; color: string; rects: MuPDF.Rect[]; cuadro?: MuPDF.Quad };
type Texto = { pagina: number; texto: string; x: number; y: number; fuente: Fuente; color: ColorTexto;
  tamano: number; rotacion: number; negrita: boolean; cursiva: boolean };
type Borrada = { pagina: number; objeto: number };
const COLORES_SUBRAYADO: Record<string, [number, number, number]> = {
  amarillo: [1, .87, .29], verde: [.55, .89, .55], azul: [.53, .77, .98], rosa: [.98, .65, .80],
};
const FUENTES: Record<Fuente, string[]> = {
  sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
  mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
};
const MAXIMO_MARCAS = 50_000;

function leerPaginas(valor: unknown, total: number): Pagina[] | null {
  if (valor == null) return null;
  const paginas = lista(valor, 'páginas', Number.MAX_SAFE_INTEGER)
    .map(item => ({ numero: numeroPagina(item['numero'], total), rotacion: giro(item['rotacion']) }));
  if (!paginas.length) throw new ErrorMotor(400, 'No queda ninguna página en el documento.');
  return paginas.length === total && paginas.every((p, i) => p.numero === i + 1 && !p.rotacion) ? null : paginas;
}

function leerMarcas(valor: unknown, total: number, tachados: boolean): Marca[] {
  let cantidad = 0;
  return lista(valor, tachados ? 'tachados' : 'subrayados', MAXIMO_MARCAS).map(item => {
    const pagina = numeroPagina(item['pagina'], total);
    const color = item['color'];
    if (typeof color !== 'string' || (tachados ? !['negro', 'blanco'].includes(color) : !Object.hasOwn(COLORES_SUBRAYADO, color))) {
      throw new ErrorMotor(400, 'El color de la marca no es válido.');
    }
    const rects = item['rects'];
    if (!Array.isArray(rects) || !rects.length) throw new ErrorMotor(400, 'Hay una marca sin zona marcada.');
    cantidad += rects.length;
    if (cantidad > MAXIMO_MARCAS) throw new ErrorMotor(413, `Hay demasiadas marcas: el máximo son ${MAXIMO_MARCAS}.`);
    if (rects.some(rect => !Array.isArray(rect) || rect.length !== 4 || !rect.every(proporcion))) {
      throw new ErrorMotor(400, 'Hay una marca con coordenadas fuera de la página.');
    }
    if (Object.hasOwn(item, 'cuadro')) {
      const cuadro = item['cuadro'];
      if (!tachados || rects.length !== 1 || !Array.isArray(cuadro) || cuadro.length !== 8
          || !cuadro.every(v => typeof v === 'number' && -1 <= v && v <= 2)) {
        throw new ErrorMotor(400, 'El cuadrilátero del tachado no es válido.');
      }
      const limites = rectDeCuadro(cuadro as MuPDF.Quad).map(v => Math.max(0, Math.min(1, v)));
      if (limites[0] >= limites[2] || limites[1] >= limites[3]
          || limites.some((v, i) => Math.abs(v - rects[0][i]) > 0.00001)) {
        throw new ErrorMotor(400, 'El cuadrilátero del tachado no coincide con la zona marcada.');
      }
      return { pagina, color, rects: rects as MuPDF.Rect[], cuadro: cuadro as MuPDF.Quad };
    }
    return { pagina, color, rects: rects as MuPDF.Rect[] };
  });
}

function textoLimpio(valor: unknown): string {
  if (typeof valor !== 'string') throw new ErrorMotor(400, 'El valor debe ser un texto.');
  const texto = valor.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '');
  if ([...texto].length > 2000) throw new ErrorMotor(413, 'El texto supera los 2000 caracteres.');
  return texto;
}

function leerTextos(valor: unknown, total: number): Texto[] {
  const textos: Texto[] = [];
  for (const item of lista(valor, 'textos', 500)) {
    const pagina = numeroPagina(item['pagina'], total);
    const texto = textoLimpio(item['texto']);
    if (!texto.trim()) continue;
    const { x, y, fuente, color, tamano, rotacion, negrita, cursiva } = item;
    if (!proporcion(x) || !proporcion(y)) throw new ErrorMotor(400, 'Hay un texto colocado fuera de la página.');
    if (typeof fuente !== 'string' || !Object.hasOwn(FUENTES, fuente)) throw new ErrorMotor(400, 'Tipo de letra no válido.');
    if (!tinta(color)) throw new ErrorMotor(400, 'Color de texto no válido.');
    if (typeof tamano !== 'number' || !Number.isFinite(tamano) || tamano < TAMANO_MINIMO || tamano > TAMANO_MAXIMO) {
      throw new ErrorMotor(400, `El tamaño de letra debe estar entre ${TAMANO_MINIMO} y ${TAMANO_MAXIMO}.`);
    }
    textos.push({ pagina, texto, x, y, fuente: fuente as Fuente, color, tamano,
      rotacion: giro(rotacion), negrita: Boolean(negrita), cursiva: Boolean(cursiva) });
  }
  return textos;
}

function leerCampos(valor: unknown): Map<string, string> {
  const campos = new Map<string, string>();
  for (const item of lista(valor, 'campos', 500)) {
    const nombre = item['nombre'];
    if (typeof nombre !== 'string' || !nombre || [...nombre].length > 300) {
      throw new ErrorMotor(400, 'Hay un campo sin nombre o con un nombre imposible.');
    }
    campos.set(nombre, textoLimpio(item['valor']));
  }
  return campos;
}

function leerBorradas(valor: unknown, total: number): Borrada[] {
  return lista(valor, 'anotaciones que quitar', 2000).map(item => {
    const id = typeof item['id'] === 'string' ? /^(\d{1,9})R\d{0,5}$/.exec(item['id']) : null;
    if (!id) throw new ErrorMotor(400, 'La lista de anotaciones que quitar no es válida.');
    return { pagina: numeroPagina(item['pagina'], total), objeto: Number(id[1]) };
  });
}

function quitarAnotaciones(doc: MuPDF.PDFDocument, borradas: Borrada[]): void {
  const porPagina = new Map<number, Set<number>>();
  for (const borrada of borradas) {
    const objetos = porPagina.get(borrada.pagina) ?? new Set<number>();
    objetos.add(borrada.objeto);
    porPagina.set(borrada.pagina, objetos);
  }
  for (const [numero, objetos] of porPagina) {
    const pagina = doc.loadPage(numero - 1);
    try {
      for (const anotacion of [...pagina.getAnnotations()]) {
        const objeto = anotacion.getObject();
        try {
          if (objeto.isIndirect() && objetos.has(objeto.asIndirect())) pagina.deleteAnnotation(anotacion);
        } finally { objeto.destroy(); anotacion.destroy(); }
      }
    } finally { pagina.destroy(); }
  }
}

function rectangulos(bounds: MuPDF.Rect, rects: MuPDF.Rect[]): MuPDF.Rect[] {
  const [x0, y0, x1, y1] = bounds;
  const ancho = x1 - x0, alto = y1 - y0;
  return rects.filter(([a, b, c, d]) => a !== c && b !== d).map(([a, b, c, d]) =>
    [x0 + Math.min(a, c) * ancho, y0 + Math.min(b, d) * alto,
      x0 + Math.max(a, c) * ancho, y0 + Math.max(b, d) * alto]);
}

function cuadroTachado([x0, y0, x1, y1]: MuPDF.Rect, proporcion: MuPDF.Quad): CuadroOblicuo {
  const cuadro = proyectarCuadro(proporcion, [x1 - x0, 0, 0, y1 - y0, x0, y0]);
  const [ax, ay, bx, by, cx, cy, dx, dy] = cuadro;
  const ux = bx - ax, uy = by - ay, vx = cx - ax, vy = cy - ay;
  const ancho = Math.hypot(ux, uy), alto = Math.hypot(vx, vy);
  if (Math.min(ancho, alto) < 0.0001 || ux * vy - uy * vx <= 0
      || Math.abs(ux * vx + uy * vy) > 0.0002 * ancho * alto
      || Math.hypot(dx - bx - vx, dy - by - vy) > 0.0002 * Math.max(ancho, alto)) {
    throw new ErrorMotor(400, 'El cuadrilátero del tachado no es válido.');
  }
  return { cuadro, angulo: Math.atan2(uy, ux) * 180 / Math.PI };
}

function subrayar(doc: MuPDF.PDFDocument, marcas: Marca[]): void {
  for (const marca of marcas) {
    const pagina = doc.loadPage(marca.pagina - 1);
    try {
      const rects = rectangulos(pagina.getBounds(), marca.rects);
      if (!rects.length) continue;
      const anotacion = pagina.createAnnotation('Highlight');
      try {
        anotacion.setQuadPoints(rects.map(([x0, y0, x1, y1]) => [x0, y0, x1, y0, x0, y1, x1, y1]));
        anotacion.setColor(COLORES_SUBRAYADO[marca.color]);
        anotacion.update();
      } finally { anotacion.destroy(); }
    } finally { pagina.destroy(); }
  }
}

function tachar(m: Motor, doc: MuPDF.PDFDocument, marcas: Marca[]): void {
  const porPagina = new Map<number, Marca[]>();
  for (const marca of marcas) {
    const zonas = porPagina.get(marca.pagina) ?? [];
    zonas.push(marca);
    porPagina.set(marca.pagina, zonas);
  }
  const planes = [];
  const porReferencia = new Map<number, { indice: number; plan: ReturnType<typeof planificarTachado> }>();
  for (const [numero, marcas] of porPagina) {
    const indice = numero - 1;
    const pagina = doc.loadPage(indice);
    try {
      const bounds = pagina.getBounds();
      const zonas: { rect: MuPDF.Rect; color: 'negro' | 'blanco' }[] = [];
      const oblicuas: (CuadroOblicuo & { color: 'negro' | 'blanco' })[] = [];
      for (const marca of marcas) {
        const color = marca.color === 'blanco' ? 'blanco' : 'negro';
        if (marca.cuadro) oblicuas.push({ ...cuadroTachado(bounds, marca.cuadro), color });
        else for (const rect of rectangulos(bounds, marca.rects)) zonas.push({ rect, color });
      }
      if (!zonas.length && !oblicuas.length) continue;
      const plan = planificarTachado(pagina, zonas.map(zona => zona.rect), oblicuas);
      const referencia = doc.findPage(indice);
      try { porReferencia.set(referencia.asIndirect(), { indice, plan }); }
      finally { referencia.destroy(); }
      planes.push({ indice, plan, zonas, oblicuas });
    } finally { pagina.destroy(); }
  }
  if (!planes.length) return;
  const estructura = prepararEstructura(doc, undefined, porReferencia);
  try {
    for (const { indice, plan, zonas, oblicuas } of planes) {
      const etiquetas = separarEtiquetasDePagina(doc, indice, plan);
      aplicarTachados(m, doc, indice, zonas);
      aplicarTachadosOblicuos(m, doc, indice, oblicuas);
      editarAlternativas(doc, indice, etiquetas.recortar, etiquetas.separadas);
      etiquetas.comprobar();
    }
    estructura.aplicar();
    for (const { indice, plan } of planes) {
      const pagina = doc.loadPage(indice);
      try { plan.comprobar(pagina); }
      finally { pagina.destroy(); }
    }
  } finally { estructura.destroy(); }
}

function escribir(m: Motor, doc: MuPDF.PDFDocument, textos: Texto[]): void {
  for (const texto of textos) {
    const pagina = doc.loadPage(texto.pagina - 1);
    const [x0, y0, x1, y1] = pagina.getBounds();
    pagina.destroy();
    const x = x0 + texto.x * (x1 - x0), y = y0 + texto.y * (y1 - y0);
    const color = canales(texto.color);
    // Los giros son cardinales y PDF no admite la notación exponencial de un coseno casi cero.
    const [a, b, c, d] = m.Matrix.rotate(-texto.rotacion).map(Math.round);
    const fuente = new m.Font(FUENTES[texto.fuente][Number(texto.negrita) + 2 * Number(texto.cursiva)]);
    const ref = doc.addFont(fuente);
    try {
      const lineas = texto.texto.split('\n').map((linea, i) => {
        const glifos = [...linea].map(caracter => (fuente.encodeCharacter(caracter) || fuente.encodeCharacter('?'))
          .toString(16).padStart(4, '0')).join('');
        return `1 0 0 -1 0 ${(i * texto.tamano * INTERLINEADO).toFixed(6)} Tm <${glifos}> Tj`;
      });
      estampar(m, doc, texto.pagina - 1,
        `q ${a} ${b} ${c} ${d} ${x.toFixed(6)} ${y.toFixed(6)} cm BT /F ${texto.tamano} Tf ${color.join(' ')} rg ${lineas.join('\n')} ET Q`,
        { Font: { F: ref } });
    } finally { ref.destroy(); fuente.destroy(); }
  }
}

function escribirCampo(widget: MuPDF.PDFWidget, valor: string): boolean {
  if (widget.isText()) return widget.setTextValue(valor) !== 0;
  if (widget.isChoice()) return widget.setChoiceValue(valor) !== 0;
  if (widget.isCheckbox() || widget.isRadioButton()) {
    const objeto = widget.getObject();
    try {
      const activo = objeto.get('AS').asName();
      const encendido = activo && activo !== 'Off';
      if (widget.isCheckbox()) {
        const marcar = valor !== '' && valor !== 'Off';
        return marcar === Boolean(encendido) || widget.toggle() !== 0;
      }
      const normal = objeto.get('AP', 'N');
      if (valor && normal.isDictionary() && !normal.get(valor).isNull()) {
        return activo === valor || widget.toggle() !== 0;
      }
      return false;
    } finally { objeto.destroy(); }
  }
  return false;
}

function rellenar(doc: MuPDF.PDFDocument, campos: Map<string, string>): void {
  if (!campos.size) return;
  const escritos = new Set<string>();
  for (let n = 0; n < doc.countPages(); n++) {
    const pagina = doc.loadPage(n);
    try {
      for (const widget of pagina.getWidgets()) {
        try {
          const nombre = widget.getName();
          const valor = campos.get(nombre);
          if (valor === undefined || !escribirCampo(widget, valor)) continue;
          // Sin esto se guarda el valor nuevo y se sigue dibujando el de antes.
          widget.update();
          escritos.add(nombre);
        } finally { widget.destroy(); }
      }
    } finally { pagina.destroy(); }
  }
  if (escritos.size !== campos.size) throw new ErrorMotor(409, 'El documento no tiene todos los campos que se han rellenado o algún valor no es válido.');
}

export async function guardarVisorPdf(m: Motor, { archivos, opciones }: PeticionMotor): Promise<ResultadoMotor> {
  const entrada = archivos[0];
  if (!entrada) throw new ErrorMotor(400, 'No hay ningún documento abierto.');
  if (!/\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, `"${entrada.name}" no es un PDF.`);
  const doc = new m.PDFDocument(await entrada.blob.arrayBuffer());
  try {
    const contrasena = opciones['contrasena'];
    if (doc.needsPassword()) {
      if (typeof contrasena !== 'string' || !contrasena) throw new ErrorMotor(422, 'El PDF está protegido con contraseña y no ha llegado.');
      if ([...contrasena].length > 256 || !doc.authenticatePassword(contrasena)) {
        throw new ErrorMotor(422, 'La contraseña del PDF no es correcta.');
      }
    }
    const total = doc.countPages();
    const paginas = leerPaginas(opciones['paginas'], total);
    const subrayados = leerMarcas(opciones['subrayados'], total, false);
    const tachados = leerMarcas(opciones['tachados'], total, true);
    const textos = leerTextos(opciones['textos'], total);
    const borradas = leerBorradas(opciones['anotaciones_borradas'], total);
    const campos = leerCampos(opciones['campos']);
    const anotaciones = leerAnotaciones(opciones, total);
    if (!(paginas || subrayados.length || tachados.length || textos.length || borradas.length || campos.size || anotaciones.length)) {
      throw new ErrorMotor(400, 'No hay ningún cambio que guardar.');
    }
    quitarAnotaciones(doc, borradas);
    subrayar(doc, subrayados);
    const conservadas = paginas && new Set(paginas.map(pagina => pagina.numero));
    const tachadosVigentes = conservadas ? tachados.filter(marca => conservadas.has(marca.pagina)) : tachados;
    tachar(m, doc, tachadosVigentes);
    escribir(m, doc, textos);
    escribirAnotaciones(m, doc, anotaciones);
    rellenar(doc, campos);
    if (paginas) {
      seleccionarPaginas(doc, paginas.map(pagina => pagina.numero - 1));
      paginas.forEach(({ rotacion }, indice) => {
        if (!rotacion) return;
        const objeto = doc.findPage(indice);
        try { objeto.put('Rotate', (objeto.getInheritable('Rotate').asNumber() + rotacion) % 360); }
        finally { objeto.destroy(); }
      });
    }
    if (tachadosVigentes.length) retirarRecursosSustituidos(doc);
    return { archivos: [{ name: `${base(entrada.name)}-editado.pdf`, blob: guardarPdf(doc, { encrypt: 'keep' }) }] };
  } finally { doc.destroy(); }
}
