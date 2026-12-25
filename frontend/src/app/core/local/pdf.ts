import { extraerImagenes } from './extraer-imagenes';
import { bmpRgbPorFranjas, codificarImagen, formatoImagen, guardarBmp, guardarTiff, tiffRgbPorFranjas,
  type FormatoImagenLocal } from './formatos-imagen';
import { seleccionarPaginas, unirFormulario } from './formularios-pdf';
import { bajar, destinosNombrados, escribirDestinosNombrados, paginasPorReferencia, resolverDestino } from './pdf-destinos';
import { corregirRecuento } from './pdf-reparacion';
import { marcaDeAgua, paginaParaMarca } from './marca';
import { numerar, paginaParaNumerar } from './numeracion';
import { organizarPaginas } from './organizar-pdf';
import { pngPorFranjas } from './paleta-png';
import { cajaRasterDePagina, codificarAvifPorFranjas, codificarLienzoPorFranjas, franjasDePagina, lienzoDePix,
  MAXIMO_PIXELES_POR_FRANJAS } from './raster-pdf';
import type * as MuPDF from 'mupdf';
import type { EntradaMotor, PeticionMotor, ResultadoMotor } from './tipos';
import { ErrorMotor } from './tipos';
import { validarRangos } from '../../shared/rangos';
import { errorContrasenaNueva } from '../../shared/contrasena-pdf';
import { CUOTA_LOCAL, MAXIMO_PIXELES } from './catalogo';

type Motor = typeof MuPDF;
type Avance = (hechos: number, total: number) => void;

const MAXIMO_ARCHIVOS_DIVISION = 200;
const CODIFICADORES_POR_FRANJAS: Partial<Record<FormatoImagenLocal['id'], typeof pngPorFranjas>> = {
  PNG: pngPorFranjas, BMP: bmpRgbPorFranjas, TIFF: tiffRgbPorFranjas,
};
// Máscara PDF /P para imprimir, copiar, anotar y acceder al contenido.
const PERMISOS_PROTECCION = (1 << 2) | (1 << 4) | (1 << 5) | (1 << 9);
const AUTENTICADO_COMO_PROPIETARIO = 4;

export function base(nombre: string): string { return nombre.replace(/\.[^.]+$/, ''); }

async function rasterizarPagina(m: Motor, pagina: MuPDF.PDFPage, ppp: number,
                                 formato: FormatoImagenLocal, calidad: number): Promise<Blob> {
  const escala = Math.fround(ppp / 72);
  const matriz = m.Matrix.scale(escala, escala);
  const caja = cajaRasterDePagina(m, pagina, matriz);
  const [izquierda, arriba, derecha, abajo] = caja;
  const ancho = derecha - izquierda, alto = abajo - arriba;
  if (!Number.isFinite(ancho * alto) || ancho <= 0 || alto <= 0) {
    throw new ErrorMotor(422, 'No se puede rasterizar una página vacía.');
  }
  if (ancho * alto > MAXIMO_PIXELES_POR_FRANJAS) {
    throw new ErrorMotor(413, `La página mide ${ancho}×${alto} píxeles y el máximo son 40 megapíxeles. Elige una resolución menor.`);
  }
  if (ancho * alto > MAXIMO_PIXELES) {
    const franjas = franjasDePagina(m, pagina, matriz, caja);
    const codificarPorFranjas = CODIFICADORES_POR_FRANJAS[formato.id];
    if (codificarPorFranjas) return codificarPorFranjas(ancho, alto, ppp, franjas);
    if (formato.id === 'AVIF') return codificarAvifPorFranjas(ancho, alto, calidad, franjas);
    return codificarLienzoPorFranjas(ancho, alto, ppp, formato, calidad, franjas);
  }

  const pix = pagina.toPixmap(matriz, m.ColorSpace.DeviceRGB, false, true);
  let canvas: OffscreenCanvas;
  try {
    if (formato.id === 'PNG' || formato.id === 'JPEG') {
      pix.setResolution(ppp, ppp);
      const datos = formato.id === 'PNG' ? pix.asPNG() : pix.asJPEG(calidad);
      return new Blob([datos.slice()], { type: formato.tipo });
    }
    if (formato.id === 'BMP' || formato.id === 'TIFF') {
      const raster = { width: pix.getWidth(), height: pix.getHeight(), data: pix.getPixels(), canales: 3 as const };
      return formato.id === 'BMP' ? guardarBmp(raster, ppp) : guardarTiff(raster, ppp);
    }
    canvas = lienzoDePix(pix);
  } finally { pix.destroy(); }

  try { return await codificarImagen(canvas, formato, calidad); }
  finally { canvas.width = canvas.height = 0; }
}

/**
 * MuPDF escribe en `ToUnicode` el punto de código tal cual, y un PDF lo quiere en
 * UTF-16: con «<1f600>» el emoji se veía bien, pero se copiaba y se buscaba como «ὠ».
 */
export function unicodeEnUtf16(mapa: string): string {
  const par = (codigo: number) => [...String.fromCodePoint(codigo)].flatMap(c => c.split(''))
    .map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  return mapa
    .replace(/<([0-9a-f]{4})>\s*<([0-9a-f]{4})>\s*<([0-9a-f]{5})>/gi, (_todo, desde: string, hasta: string, primero: string) => {
      // Un tramo sólo puede variar en el último byte: se parte donde cambiaría otro.
      const [a, b, codigo] = [desde, hasta, primero].map(n => parseInt(n, 16));
      const tramos: string[] = [];
      for (let glifo = a; glifo <= b;) {
        const unicode = codigo + glifo - a;
        const fin = Math.min(b, glifo + 255 - (unicode & 255), glifo + 255 - (glifo & 255));
        tramos.push(`<${glifo.toString(16).padStart(4, '0')}> <${fin.toString(16).padStart(4, '0')}> <${par(unicode)}>`);
        glifo = fin + 1;
      }
      return tramos.join('\n');
    })
    .replace(/(<[0-9a-f]{4}>\s*)<([0-9a-f]{5})>/gi, (_todo, glifo: string, codigo: string) => `${glifo}<${par(parseInt(codigo, 16))}>`)
    // Un tramo partido cambia el recuento de su bloque, y hay lectores que se fían de él.
    .replace(/\d+(\s+beginbfrange\s+)([^]*?)(\s*endbfrange)/g, (_todo, inicio: string, cuerpo: string, fin: string) =>
      `${cuerpo.trim().split(/\n/).length}${inicio}${cuerpo}${fin}`);
}

/** Corrige las fuentes que acaba de escribir MuPDF. No es para un PDF ajeno. */
export function corregirUnicode(doc: MuPDF.PDFDocument): void {
  const hechos = new Set<number>();
  for (let n = 1, total = doc.countObjects(); n < total; n++) {
    const fuente = doc.newIndirect(n);
    try {
      const mapa = fuente.isDictionary() && fuente.get('Type').toString() === '/Font' ? fuente.get('ToUnicode') : undefined;
      if (!mapa?.isStream() || hechos.has(mapa.asIndirect())) continue;
      hechos.add(mapa.asIndirect());
      const original = mapa.readStream().asString(), corregido = unicodeEnUtf16(original);
      if (corregido !== original) mapa.writeStream(corregido);
    } finally { fuente.destroy(); }
  }
}

export function guardarPdf(doc: MuPDF.PDFDocument, opciones: Record<string, unknown> = {}): Blob {
  const buffer = doc.saveToBuffer({ garbage: 4, compress: true, ...opciones });
  try { return new Blob([buffer.asUint8Array().slice()], { type: 'application/pdf' }); }
  finally { buffer.destroy(); }
}

export async function abrirPdf(m: Motor, entrada: EntradaMotor, password = ''): Promise<MuPDF.PDFDocument> {
  const bytes = await entrada.blob.arrayBuffer();
  let doc: MuPDF.PDFDocument | undefined;
  try {
    doc = new m.PDFDocument(bytes);
    if (doc.needsPassword() && (!password || !doc.authenticatePassword(password))) {
      throw new ErrorMotor(422, `«${entrada.name}» necesita su contraseña. Utiliza «Proteger PDF» para quitarla primero.`);
    }
    if (!doc.countPages()) throw new ErrorMotor(422, 'El PDF no tiene páginas.');
    return doc;
  } catch (error) {
    doc?.destroy();
    if (error instanceof ErrorMotor) throw error;
    if (error instanceof RangeError || /out of memory|cannot allocate|allocation failed/i.test(String(error))) {
      throw new ErrorMotor(413, 'No hay memoria suficiente para abrir el PDF.');
    }
    throw new ErrorMotor(422, 'No se ha podido abrir el PDF. Puede estar dañado.', error);
  }
}

/**
 * `graftPage` de MuPDF copia de la página el contenido, los recursos y las
 * cajas, pero **no `Annots`**: los enlaces, las notas y los widgets de los
 * formularios se perdían al unir (por eso antes se rechazaban esos PDF). Se
 * injertan aquí con el mismo mapa. Lo que apunta a una página del original —el
 * destino de un enlace, el `/P` de cada anotación— no se puede injertar tal
 * cual, porque copiaría esa página como un objeto suelto: se cambia antes por
 * su número y después por la página nueva que le corresponde.
 */
function injertarPaginas(salida: MuPDF.PDFDocument, doc: MuPDF.PDFDocument, mapa: MuPDF.PDFGraftMap,
  desplazamiento: number, numeroDe: Map<number, number>, destinosSalida: Map<string, MuPDF.PDFObject>): void {
  const pendientes: { destino: MuPDF.PDFObject; pagina: number }[] = [];
  const visitadas = new Set<number>();
  const modernos = new Map<string, string>(), antiguos = new Map<string, string>();
  const destinosPropios = new Map<string, { origen: MuPDF.PDFObject; pagina: number }>();
  for (const { nombre, referencia, moderno } of destinosNombrados(doc)) {
    const alias = moderno ? modernos : antiguos;
    if (alias.has(nombre)) continue;
    const destino = resolverDestino(doc, referencia);
    const ref = destino?.get(0);
    const pagina = ref?.isIndirect() ? numeroDe.get(ref.asIndirect()) : ref?.isNumber() ? ref.asNumber() : undefined;
    if (!destino || pagina === undefined || !Number.isInteger(pagina) || pagina < 0 || pagina >= doc.countPages()) continue;
    let nuevo = nombre;
    for (let sufijo = 1; destinosSalida.has(nuevo) || destinosPropios.has(nuevo); sufijo++) nuevo = `${nombre}.${sufijo}`;
    alias.set(nombre, nuevo);
    destinosPropios.set(nuevo, { origen: destino, pagina });
  }
  const prepararDestino = (objeto: MuPDF.PDFObject, clave: 'Dest' | 'D') => {
    const valor = objeto.get(clave);
    const alias = valor.isString() ? modernos.get(valor.asString()) ?? antiguos.get(valor.asString())
      : valor.isName() ? antiguos.get(valor.asName()) ?? modernos.get(valor.asName()) : undefined;
    if (alias !== undefined) {
      objeto.put(clave, doc.newString(alias));
      return;
    }
    const destino = resolverDestino(doc, valor);
    if (!destino) return;
    const ref = destino.get(0);
    const pagina = ref.isIndirect() ? numeroDe.get(ref.asIndirect()) : undefined;
    if (pagina === undefined) return;
    // Una referencia propia permite completar el destino tras el injerto aunque la acción esté compartida.
    const copia = doc.newArray();
    copia.push(pagina);
    for (let j = 1; j < destino.length; j++) copia.push(destino.get(j));
    const puente = doc.addObject(copia);
    objeto.put(clave, puente);
    pendientes.push({ destino: puente, pagina });
  };
  const prepararAccion = (accion: MuPDF.PDFObject, profundidad: number) => {
    if (profundidad > 50 || !accion.isDictionary()) return;
    const numero = accion.asIndirect();
    if (numero && visitadas.has(numero)) return;
    if (numero) visitadas.add(numero);
    if (accion.get('S').asName() === 'GoTo') prepararDestino(accion, 'D');
    const siguiente = accion.get('Next');
    if (siguiente.isArray()) siguiente.forEach(a => prepararAccion(a, profundidad + 1));
    else prepararAccion(siguiente, profundidad + 1);
  };
  const paginas: { anotaciones: MuPDF.PDFObject; numero: number }[] = [];
  const anotacionesVisitadas = new Set<number>();
  for (let n = 0; n < doc.countPages(); n++) {
    const original = doc.findPage(n).get('Annots');
    if (!original.isArray() || !original.length) continue;
    original.forEach(anotacion => {
      if (!anotacion.isDictionary()) return;
      const referencia = anotacion.asIndirect();
      if (referencia && anotacionesVisitadas.has(referencia)) return;
      if (referencia) anotacionesVisitadas.add(referencia);
      anotacion.delete('P');
      prepararDestino(anotacion, 'Dest');
      prepararAccion(anotacion.get('A'), 0);
      const adicionales = anotacion.get('AA');
      if (adicionales.isDictionary()) adicionales.forEach(a => prepararAccion(a, 0));
    });
    paginas.push({ anotaciones: original, numero: n });
  }
  // El mapa fija el tamaño de la tabla de objetos en el primer injerto.
  for (let n = 0; n < doc.countPages(); n++) mapa.graftPage(-1, doc, n);
  for (const { anotaciones, numero } of paginas) {
    const injertadas = mapa.graftObject(anotaciones);
    const nueva = salida.findPage(desplazamiento + numero);
    nueva.put('Annots', injertadas);
    injertadas.forEach(anotacion => {
      if (anotacion.isDictionary()) anotacion.put('P', nueva);
    });
  }
  for (const { destino, pagina } of pendientes) {
    mapa.graftObject(destino).put(0, salida.findPage(desplazamiento + pagina));
  }
  for (const [nombre, { origen, pagina }] of destinosPropios) {
    const destino = salida.newArray();
    destino.push(salida.findPage(desplazamiento + pagina));
    for (let j = 1; j < origen.length; j++) destino.push(mapa.graftObject(origen.get(j)));
    destinosSalida.set(nombre, destino);
  }
}

type EntradaIndice = {
  title?: string;
  page?: number;
  open: boolean;
  down?: EntradaIndice[];
  destino?: MuPDF.PDFObject;
  accion?: MuPDF.PDFObject;
  color?: MuPDF.PDFObject;
  estilo?: number;
};

function copiarIndice(doc: MuPDF.PDFDocument, salida: MuPDF.PDFDocument, mapa: MuPDF.PDFGraftMap,
  desplazamiento: number, numeroDe: Map<number, number>): EntradaIndice[] {
  const visitados = new Set<number>();
  const copiarNivel = (primero: MuPDF.PDFObject, profundidad: number): EntradaIndice[] => {
    const entradas: EntradaIndice[] = [];
    if (profundidad > 256) return entradas;
    for (let nodo = primero; nodo.isDictionary(); nodo = nodo.get('Next')) {
      if (nodo.isIndirect()) {
        const objeto = nodo.asIndirect();
        if (visitados.has(objeto)) break;
        visitados.add(objeto);
      }
      const entrada: EntradaIndice = {
        title: nodo.get('Title').asString(), open: nodo.get('Count').asNumber() >= 0,
      };
      const color = nodo.get('C');
      if (color.isArray()) entrada.color = mapa.graftObject(color);
      const estilo = nodo.get('F');
      if (estilo.isNumber()) entrada.estilo = estilo.asNumber();

      const accion = nodo.get('A');
      const tipo = accion.isDictionary() ? accion.get('S').asName() : '';
      const destino = resolverDestino(doc, tipo === 'GoTo' ? accion.get('D') : nodo.get('Dest'));
      const pagina = destino?.get(0);
      const numero = pagina?.isIndirect() ? numeroDe.get(pagina.asIndirect()) : pagina?.isNumber() ? pagina.asNumber() : undefined;
      if (destino && numero !== undefined && Number.isInteger(numero) && numero >= 0 && numero < doc.countPages()) {
        const copia = salida.newArray();
        copia.push(salida.findPage(desplazamiento + numero));
        for (let j = 1; j < destino.length; j++) copia.push(mapa.graftObject(destino.get(j)));
        entrada.destino = copia;
      } else if (['URI', 'GoToR', 'Named'].includes(tipo)) {
        const copia = salida.newDictionary();
        accion.forEach((valor, clave) => {
          if (clave !== 'Next') copia.put(clave, mapa.graftObject(valor));
        });
        entrada.accion = copia;
      }
      entrada.down = copiarNivel(nodo.get('First'), profundidad + 1);
      entradas.push(entrada);
    }
    return entradas;
  };
  return copiarNivel(bajar(doc.getTrailer(), 'Root', 'Outlines', 'First'), 1);
}

/** Reconstruye los marcadores con destinos a las páginas del documento combinado. */
export function escribirIndice(doc: MuPDF.PDFDocument, entradas: EntradaIndice[]): void {
  if (!entradas.length) return;
  const raiz = doc.addObject({ Type: 'Outlines' });
  const hijos = (padre: MuPDF.PDFObject, lista: EntradaIndice[]): number => {
    let anterior: MuPDF.PDFObject | null = null, total = 0;
    for (const entrada of lista) {
      const nodo = doc.addObject({ Title: doc.newString(entrada.title ?? ''), Parent: padre });
      if (entrada.destino) nodo.put('Dest', entrada.destino);
      else if (entrada.accion) nodo.put('A', entrada.accion);
      else if (entrada.page !== undefined && entrada.page >= 0 && entrada.page < doc.countPages()) {
        nodo.put('Dest', [doc.findPage(entrada.page), 'Fit']);
      }
      if (entrada.color) nodo.put('C', entrada.color);
      if (entrada.estilo !== undefined) nodo.put('F', entrada.estilo);
      if (anterior) { anterior.put('Next', nodo); nodo.put('Prev', anterior); }
      else padre.put('First', nodo);
      if (entrada.down?.length) {
        const cuantos = hijos(nodo, entrada.down);
        nodo.put('Count', entrada.open ? cuantos : -cuantos);
        if (entrada.open) total += cuantos;
      }
      anterior = nodo; total++;
    }
    if (anterior) padre.put('Last', anterior);
    return total;
  };
  raiz.put('Count', hijos(raiz, entradas));
  doc.getTrailer().get('Root').put('Outlines', raiz);
}

function contrasenaIndicada(valor: unknown, falta: string): string {
  if (typeof valor !== 'string' || !valor) throw new ErrorMotor(400, falta);
  return valor;
}

function tieneCifrado(doc: MuPDF.PDFDocument): boolean {
  const trailer = doc.getTrailer(), cifrado = trailer.get('Encrypt');
  try { return cifrado.isDictionary(); }
  finally { cifrado.destroy(); trailer.destroy(); }
}

async function abrirParaModificarSinClave(m: Motor, entrada: EntradaMotor): Promise<MuPDF.PDFDocument> {
  if (!/\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, `"${entrada.name}" no es un PDF.`);
  const bytes = await entrada.blob.arrayBuffer();
  let doc: MuPDF.PDFDocument;
  try { doc = new m.PDFDocument(bytes); }
  catch (error) { throw new ErrorMotor(422, `No se ha podido abrir "${entrada.name}": puede estar dañado.`, error); }
  try {
    if (doc.needsPassword()) {
      throw new ErrorMotor(422, `"${entrada.name}" está protegido con contraseña. Quítasela primero.`);
    }
    if (tieneCifrado(doc) && !(doc.authenticatePassword('') & AUTENTICADO_COMO_PROPIETARIO)) {
      throw new ErrorMotor(422, `"${entrada.name}" tiene permisos cifrados. Retíralos primero en Proteger PDF.`);
    }
    if (!doc.countPages()) throw new ErrorMotor(422, `"${entrada.name}" no tiene páginas.`);
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

async function protegerPdf(m: Motor, entrada: EntradaMotor, opciones: PeticionMotor['opciones']): Promise<EntradaMotor> {
  const accion = opciones['accion'] === undefined ? 'proteger' : opciones['accion'];
  if (accion !== 'proteger' && accion !== 'quitar') {
    throw new ErrorMotor(400, 'Opción no válida para "accion". Admitidas: proteger, quitar.');
  }
  if (!/\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, `"${entrada.name}" no es un PDF.`);
  const doc = new m.PDFDocument(await entrada.blob.arrayBuffer());
  try {
    const apertura = doc.needsPassword();
    const protegido = apertura || tieneCifrado(doc);
    if (protegido && (apertura || !(doc.authenticatePassword('') & AUTENTICADO_COMO_PROPIETARIO))) {
      const falta = apertura ? 'Escribe la contraseña que tiene ahora el PDF.' : 'Escribe la contraseña de propietario del PDF.';
      const actual = contrasenaIndicada(opciones['password_actual'], falta);
      const acceso = doc.authenticatePassword(actual);
      if (!(apertura ? acceso : acceso & AUTENTICADO_COMO_PROPIETARIO)) {
        throw new ErrorMotor(403, 'La contraseña no es correcta.');
      }
    } else if (!protegido && accion === 'quitar') {
      throw new ErrorMotor(400, `"${entrada.name}" no está protegido con contraseña.`);
    }

    if (accion === 'quitar') {
      return { name: `${base(entrada.name)}-sin-contrasena.pdf`, blob: guardarPdf(doc, { encrypt: 'none' }) };
    }
    const nueva = contrasenaIndicada(opciones['password'], 'Escribe la contraseña que quieres ponerle.');
    const error = errorContrasenaNueva(nueva);
    if (error) throw new ErrorMotor(400, error);
    return {
      name: `${base(entrada.name)}-protegido.pdf`,
      blob: guardarPdf(doc, { encrypt: 'aes-256', 'user-password': nueva, 'owner-password': nueva, permissions: PERMISOS_PROTECCION }),
    };
  } finally { doc.destroy(); }
}

function opcionAplanado(opciones: PeticionMotor['opciones'], clave: string, defecto: boolean): boolean {
  const valor = opciones[clave];
  if (valor === undefined) return defecto;
  if (typeof valor !== 'boolean') throw new ErrorMotor(400, `El valor de "${clave}" debe ser verdadero o falso.`);
  return valor;
}

function huellaAplanado(doc: MuPDF.PDFDocument, nombre: string, permitirFirmados: boolean): string {
  const inventario = [];
  for (let numero = 0; numero < doc.countPages(); numero++) {
    const pagina = doc.loadPage(numero);
    let widgets: MuPDF.PDFWidget[] = [];
    let anotaciones: MuPDF.PDFAnnotation[] = [];
    try {
      widgets = pagina.getWidgets();
      anotaciones = pagina.getAnnotations();
      const campos = widgets.map(widget => {
        const tipo = widget.getFieldType();
        if (!permitirFirmados && tipo === 'signature' && !widget.getObject().getInheritable('V').isNull()) {
          throw new ErrorMotor(422, `"${nombre}" está firmado digitalmente y aplanarlo invalidaría la firma. Si es lo que quieres, marca "Aplanar también los PDF firmados".`);
        }
        return JSON.stringify([widget.getName(), tipo, widget.getValue()]);
      }).sort();
      inventario.push([campos, anotaciones.map(anotacion => anotacion.getType()).sort()]);
    } finally {
      widgets.forEach(widget => widget.destroy());
      anotaciones.forEach(anotacion => anotacion.destroy());
      pagina.destroy();
    }
  }
  return JSON.stringify(inventario);
}

async function aplanarPdf(m: Motor, entrada: EntradaMotor, peticion: PeticionMotor): Promise<ResultadoMotor> {
  const campos = opcionAplanado(peticion.opciones, 'campos', true);
  const anotaciones = opcionAplanado(peticion.opciones, 'anotaciones', true);
  const firmados = opcionAplanado(peticion.opciones, 'firmados', false);
  if (!campos && !anotaciones) throw new ErrorMotor(400, 'Elige qué quieres aplanar: los campos, las anotaciones o las dos cosas.');
  if (!/\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, `"${entrada.name}" no es un PDF.`);

  const { reconstruccion } = peticion;
  const bytes = await entrada.blob.arrayBuffer();
  const reintentar = (error: unknown, huella: string | null): ResultadoMotor => {
    if (error instanceof RangeError || /out of memory|cannot allocate|allocation failed/i.test(String(error))) {
      throw new ErrorMotor(413, 'No hay memoria suficiente para aplanar el PDF.');
    }
    if (!reconstruccion) return { archivos: [], reconstruir: { huella } };
    const mensaje = huella === null
      ? `"${entrada.name}" no se ha podido abrir: el archivo está dañado o no es un PDF.`
      : `No se ha podido aplanar "${entrada.name}": su estructura interna está dañada y ni reparándolo se ha podido guardar.`;
    throw new ErrorMotor(422, mensaje);
  };
  let doc: MuPDF.PDFDocument;
  try { doc = new m.PDFDocument(bytes); }
  catch (error) { return reintentar(error, null); }
  let huella: string | null = null;
  try {
    if (doc.needsPassword()) throw new ErrorMotor(422, `"${entrada.name}" está protegido con contraseña.`);
    const corregido = corregirRecuento(doc);
    if (!doc.countPages()) throw new ErrorMotor(422, `"${entrada.name}" no tiene páginas.`);
    huella = huellaAplanado(doc, entrada.name, firmados);
    if (reconstruccion?.huella != null && reconstruccion.huella !== huella) {
      throw new ErrorMotor(422, `No se ha podido aplanar "${entrada.name}" sin perder contenido: al reparar el PDF cambian sus campos o sus anotaciones.`);
    }
    if (corregido && !reconstruccion) return { archivos: [], reconstruir: { huella } };
    doc.bake(anotaciones, campos);
    // En MuPDF WASM, clean puede quitar los XObjects que bake acaba de incorporar.
    return { archivos: [{ name: `${base(entrada.name)}-aplanado.pdf`,
      blob: guardarPdf(doc, { garbage: 3, encrypt: 'none' }) }] };
  } catch (error) {
    if (error instanceof ErrorMotor) throw error;
    return reintentar(error, huella);
  } finally { doc.destroy(); }
}

export async function ejecutarPdf(m: Motor, peticion: PeticionMotor, avance: Avance): Promise<ResultadoMotor> {
  const { slug, opciones: o } = peticion;
  if (slug === 'extraer-imagenes') return { archivos: await extraerImagenes(m, peticion.archivos[0], o, avance) };
  if (slug === 'marca-de-agua' || slug === 'marca-de-agua/previsualizar') {
    const entrada = peticion.archivos[0];
    if (!entrada) throw new ErrorMotor(400, 'Selecciona un PDF.');
    const doc = await abrirParaModificarSinClave(m, entrada);
    try {
      const previa = slug.endsWith('/previsualizar');
      const numero = previa ? paginaParaMarca(o, doc.countPages()) : undefined;
      const recurso = o['modo'] === 'imagen' ? peticion.recursos?.['imagen_id'] : undefined;
      const imagen = recurso ? new m.Image(await recurso.blob.arrayBuffer()) : undefined;
      try { marcaDeAgua(m, doc, o, imagen, numero); }
      finally { imagen?.destroy(); }
      const archivo = numero === undefined
        ? { name: `${base(entrada.name)}-con-marca.pdf`, blob: guardarPdf(doc, { encrypt: 'none' }) }
        : { name: 'vista.jpg', blob: previsualizarPdf(m, doc, numero) };
      if (archivo.blob.size > CUOTA_LOCAL) throw new ErrorMotor(413, 'El resultado supera 250 MB.');
      avance(1, 1);
      return { archivos: [archivo] };
    } finally { doc.destroy(); }
  }
  const archivos = slug === 'pdf-a-imagen' ? peticion.archivos.slice(0, 1) : peticion.archivos;
  if (slug === 'organizar-pdf' && archivos.length !== 1) {
    throw new ErrorMotor(400, archivos.length ? 'Selecciona un solo PDF por operación.' : 'Selecciona un PDF.');
  }
  if (!archivos.length) throw new Error('Elige al menos un archivo.');
  const resultados: EntradaMotor[] = [];
  let bytes = 0;
  const agregar = (name: string, blob: Blob) => {
    bytes += blob.size;
    if (bytes > CUOTA_LOCAL) throw new Error('El resultado supera 250 MB. Prueba con menos páginas o una resolución menor.');
    resultados.push({ name, blob });
  };
  if (slug === 'unir-pdf') {
    if (archivos.length < 2) throw new ErrorMotor(400, 'Selecciona al menos dos PDF para combinar.');
    const salida = new m.PDFDocument();
    const indice: EntradaIndice[] = [];
    const nombres = new Set<string>();
    const destinos = new Map<string, MuPDF.PDFObject>();
    try {
      for (let i = 0; i < archivos.length; i++) {
        const doc = await abrirParaModificarSinClave(m, archivos[i]);
        try {
          const desplazamiento = salida.countPages();
          const numeroDe = paginasPorReferencia(doc);
          const mapa = salida.newGraftMap();
          try {
            injertarPaginas(salida, doc, mapa, desplazamiento, numeroDe, destinos);
            indice.push(...copiarIndice(doc, salida, mapa, desplazamiento, numeroDe));
            unirFormulario(salida, doc, objeto => mapa.graftObject(objeto), nombres);
          } finally { mapa.destroy(); }
        } finally { doc.destroy(); }
        avance(i + 1, archivos.length);
      }
      escribirIndice(salida, indice);
      escribirDestinosNombrados(salida, destinos);
      agregar('documento-combinado.pdf', guardarPdf(salida));
    } finally { salida.destroy(); }
    return { archivos: resultados };
  }
  for (let i = 0; i < archivos.length; i++) {
    const entrada = archivos[i];
    if (slug === 'proteger-pdf') {
      const resultado = await protegerPdf(m, entrada, o);
      agregar(resultado.name, resultado.blob);
      avance(i + 1, archivos.length);
      continue;
    }
    if (slug === 'aplanar-pdf') {
      const resultado = await aplanarPdf(m, entrada, peticion);
      if (resultado.reconstruir) return resultado;
      const [archivo] = resultado.archivos;
      agregar(archivo.name, archivo.blob);
      avance(i + 1, archivos.length);
      continue;
    }
    const doc = await abrirPdf(m, entrada, String(o['password_actual'] ?? ''));
    try {
      if (slug === 'numerar-paginas/previsualizar') {
        const numero = paginaParaNumerar(o, doc.countPages());
        numerar(m, doc, o, numero);
        agregar('vista.jpg', previsualizarPdf(m, doc, numero));
      } else if (slug === 'numerar-paginas') {
        numerar(m, doc, o);
        agregar(`${base(entrada.name)}-numerado.pdf`, guardarPdf(doc));
      } else if (slug === 'paginas') {
        // La consulta de páginas usa el mismo worker y devuelve un pequeño JSON.
        agregar('paginas.json', new Blob([JSON.stringify({ paginas: doc.countPages() })]));
      } else if (slug === 'dividir-pdf') {
        const modo = o['modo'] === undefined ? 'unico' : o['modo'];
        if (modo !== 'unico' && modo !== 'por-pagina') {
          throw new ErrorMotor(400, 'Opción no válida para "modo". Admitidas: por-pagina, unico.');
        }
        const total = doc.countPages();
        if (!total) throw new ErrorMotor(422, 'El PDF no tiene páginas.');
        let seleccion: number[];
        try { seleccion = validarRangos(o['paginas'], total); }
        catch (error) {
          if (error instanceof Error) throw new ErrorMotor(400, error.message);
          throw error;
        }
        const paginas = seleccion.map(n => n - 1);
        if (modo === 'por-pagina') {
          if (paginas.length > MAXIMO_ARCHIVOS_DIVISION) {
            throw new ErrorMotor(413, `Serían ${paginas.length} archivos y el máximo son ${MAXIMO_ARCHIVOS_DIVISION}. Prueba con menos páginas o en un solo documento.`);
          }
          const ancho = String(total).length;
          for (const n of paginas) {
            // El constructor que recibe otro PDF comparte el documento nativo;
            // reabrir los bytes evita modificar el original al sacar cada página.
            const copia = await abrirPdf(m, entrada);
            try {
              seleccionarPaginas(copia, [n]);
              agregar(`${base(entrada.name)}-pagina-${String(n + 1).padStart(ancho, '0')}.pdf`, guardarPdf(copia, { encrypt: 'keep' }));
            } finally { copia.destroy(); }
          }
        } else {
          seleccionarPaginas(doc, paginas);
          agregar(`${base(entrada.name)}-paginas.pdf`, guardarPdf(doc, { encrypt: 'keep' }));
        }
      } else if (slug === 'organizar-pdf') {
        const repetidas = organizarPaginas(doc, o['paginas']);
        agregar(`${base(entrada.name)}-organizado.pdf`, guardarPdf(doc, repetidas ? { garbage: 2 } : {}));
      } else if (slug === 'pdf-a-imagen') {
        const resoluciones = new Map([['pantalla', 96], ['normal', 150], ['alta', 300]]);
        const ppp = resoluciones.get(String(o['resolucion'] ?? 'normal'));
        if (ppp === undefined) throw new ErrorMotor(400, 'La resolución no es válida.');
        const formato = formatoImagen(o['formato'] ?? 'JPEG');
        if (!formato || formato.id === 'PDF') throw new ErrorMotor(400, 'El formato de imagen no es válido.');
        const valor = Number(o['calidad'] ?? 90);
        if (!Number.isFinite(valor)) throw new ErrorMotor(400, 'La calidad debe ser un número.');
        const calidad = Math.min(100, Math.max(20, Math.trunc(valor)));
        const paginas = doc.countPages(), ancho = String(paginas).length;
        if (!paginas) throw new ErrorMotor(422, 'El PDF no tiene páginas.');
        for (let n = 0; n < paginas; n++) {
          const pagina = doc.loadPage(n);
          try {
            const nombre = `${base(entrada.name)}-pagina-${String(n + 1).padStart(ancho, '0')}${formato.extension}`;
            agregar(nombre, await rasterizarPagina(m, pagina, ppp, formato, calidad));
          } finally { pagina.destroy(); }
          avance(n + 1, paginas);
        }
      } else throw new Error('Esta herramienta aún no está adaptada a Android.');
    } finally { doc.destroy(); }
    avance(i + 1, archivos.length);
  }
  return { archivos: resultados };
}

export function previsualizarPdf(m: Motor, doc: MuPDF.PDFDocument, numero: number): Blob {
  const pagina = doc.loadPage(numero - 1);
  try {
    const [x0, y0, x1, y1] = pagina.getBounds(), escala = 700 / (x1 - x0);
    if (!Number.isFinite(escala) || (x1-x0)*(y1-y0)*escala**2 > MAXIMO_PIXELES) throw new Error('La página supera el tamaño permitido para la vista previa.');
    const pix = pagina.toPixmap(m.Matrix.scale(escala, escala), m.ColorSpace.DeviceRGB, false);
    try { return new Blob([pix.asJPEG(85).slice()], { type: 'image/jpeg' }); }
    finally { pix.destroy(); }
  } finally { pagina.destroy(); }
}
