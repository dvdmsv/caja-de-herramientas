import type * as MuPDF from 'mupdf';

/**
 * Lo que va encima de la página: campos de formulario, notas, sellos y enlaces.
 *
 * Un tachado sólo borra el contenido de la página. El valor de un campo o el
 * texto de una nota viven aparte y se dibujan por encima, así que la barra negra
 * quedaba debajo y el dato seguía dentro. Es `anotaciones_tachadas.py` en Flask.
 */
// Van siempre con otra anotación, o son marcas pendientes que se conservan.
const AJENAS = new Set(['Popup', 'Redact', 'Widget', 'Link']);
// Enseñan algo aunque no lleven texto: una firma a mano, una foto, un archivo.
const CON_IMAGEN = new Set(['Stamp', 'Ink', 'FreeText', 'FileAttachment']);
const NIVELES = 32;

function usar<T>(objeto: MuPDF.PDFObject, hacer: (objeto: MuPDF.PDFObject) => T): T {
  try { return hacer(objeto); }
  finally { objeto.destroy(); }
}

const sinEtiquetas = (rico: string) => rico.replace(/<[^>]*>/g, ' ');

function cadena(objeto: MuPDF.PDFObject, clave: string): string {
  return usar(objeto.get(clave), valor => valor.isString() ? valor.asString() : '');
}

function dibujado(anotacion: MuPDF.PDFAnnotation): string {
  let lista: MuPDF.DisplayList | undefined, texto: MuPDF.StructuredText | undefined;
  try {
    lista = anotacion.toDisplayList();
    texto = lista.toStructuredText('');
    return texto.asText();
  } catch {
    return ''; // Sin apariencia propia no hay nada dibujado que leer.
  } finally { texto?.destroy(); lista?.destroy(); }
}

function textosDeNota(anotacion: MuPDF.PDFAnnotation): string[] {
  return usar(anotacion.getObject(), objeto => [
    cadena(objeto, 'Contents'), cadena(objeto, 'Subj'), dibujado(anotacion), sinEtiquetas(cadena(objeto, 'RC')),
  ]);
}

/** Recorre el objeto de un campo y los que lo forman con él, desde el de arriba. */
function recorrerCampo(campo: MuPDF.PDFObject, visitar: (objeto: MuPDF.PDFObject) => void): void {
  let raiz = campo.resolve();
  for (let nivel = 0; nivel < NIVELES; nivel++) {
    // Un nodo con hijos que tienen nombre propio agrupa campos distintos.
    if (usar(raiz.get('T'), nombre => !nombre.isNull())) break;
    const padre = raiz.get('Parent');
    if (!padre.isDictionary()) { padre.destroy(); break; }
    raiz.destroy();
    raiz = padre;
  }
  const vistos = new Set<number>();
  const bajar = (objeto: MuPDF.PDFObject, nivel: number) => {
    const numero = objeto.isIndirect() ? objeto.asIndirect() : 0;
    if (nivel > NIVELES || (numero && vistos.has(numero))) return;
    vistos.add(numero);
    visitar(objeto);
    usar(objeto.get('Kids'), hijos => {
      if (!hijos.isArray()) return;
      for (let i = 0; i < hijos.length; i++) usar(hijos.get(i), hijo => bajar(hijo, nivel + 1));
    });
  };
  usar(raiz, objeto => bajar(objeto, 0));
}

function cadenas(valor: MuPDF.PDFObject): string[] {
  if (valor.isString()) return [valor.asString()];
  if (!valor.isArray()) return [];
  const salida: string[] = [];
  for (let i = 0; i < Math.min(valor.length, 500); i++) salida.push(...usar(valor.get(i), cadenas));
  return salida;
}

function textosDeCampo(campo: MuPDF.PDFWidget): string[] {
  const textos = [dibujado(campo)];
  usar(campo.getObject(), objeto => recorrerCampo(objeto, nodo => {
    for (const clave of ['V', 'DV', 'RV', 'TU', 'Opt']) {
      const valores = usar(nodo.get(clave), cadenas);
      textos.push(...clave === 'RV' ? valores.map(sinEtiquetas) : valores);
    }
  }));
  return textos;
}

function descodificar(uri: string): string {
  try { return decodeURIComponent(uri); }
  catch { return uri; }
}

/** Presta las anotaciones, los campos y los enlaces de una página. */
function conLoDeEncima<T>(
  pagina: MuPDF.PDFPage,
  hacer: (notas: MuPDF.PDFAnnotation[], campos: MuPDF.PDFWidget[], enlaces: MuPDF.Link[]) => T,
): T {
  const notas = pagina.getAnnotations(), campos = pagina.getWidgets(), enlaces = pagina.getLinks();
  try {
    return hacer(notas.filter(nota => !AJENAS.has(nota.getType())), campos,
      enlaces.filter(enlace => enlace.isExternal()));
  } finally { for (const objeto of [...notas, ...campos, ...enlaces]) objeto.destroy(); }
}

/** Cada campo, nota o enlace con dónde está y los renglones que guarda. */
export function textosEncima(pagina: MuPDF.PDFPage): { rect: MuPDF.Rect; renglones: string[] }[] {
  return conLoDeEncima(pagina, (notas, campos, enlaces) => {
    const hallados: [MuPDF.Rect, string[]][] = [
      ...notas.map((nota): [MuPDF.Rect, string[]] => [nota.getBounds(), textosDeNota(nota)]),
      ...campos.map((campo): [MuPDF.Rect, string[]] => [campo.getBounds(), textosDeCampo(campo)]),
      ...enlaces.map((enlace): [MuPDF.Rect, string[]] => [enlace.getBounds(), [descodificar(enlace.getURI())]]),
    ];
    return hallados.map(([rect, textos]) => ({
      rect,
      // El valor y lo que se dibuja suelen decir lo mismo: cuenta una vez.
      renglones: [...new Set(textos.flatMap(texto => texto.split(/[\r\n]+/))
        .map(renglon => renglon.replace(/\s+/g, ' ').trim()))].filter(Boolean),
    })).filter(({ rect, renglones }) => renglones.length && rect[0] < rect[2] && rect[1] < rect[3]);
  });
}

/** Deja el campo en su sitio y sin nada escrito, en todas las páginas. */
function vaciarCampo(campo: MuPDF.PDFWidget): void {
  usar(campo.getObject(), propio => {
    const numero = propio.isIndirect() ? propio.asIndirect() : 0;
    recorrerCampo(propio, nodo => {
      const boton = usar(nodo.get('FT'), tipo => tipo.isName() && tipo.asName() === 'Btn');
      for (const clave of ['V', 'DV', 'RV', 'TU', 'Opt', 'I']) nodo.delete(clave);
      if (!boton || (numero && nodo.isIndirect() && nodo.asIndirect() === numero)) {
        nodo.delete('AP');
        nodo.delete('MK');
      }
      if (usar(nodo.get('AS'), estado => !estado.isNull())) nodo.put('AS', 'Off');
    });
    propio.delete('AP');
    propio.delete('MK');
  });
}

/** Vacía los campos y quita las notas y enlaces que toque alguna zona. */
export function tacharEncima(doc: MuPDF.PDFDocument, numero: number, zonas: readonly MuPDF.Rect[]): void {
  if (!zonas.length) return;
  const tocan = ([a, b, c, d]: MuPDF.Rect) => zonas.some(([x0, y0, x1, y1]) =>
    Math.min(c, x1) - Math.max(a, x0) > 0.5 && Math.min(d, y1) - Math.max(b, y0) > 0.5);
  const pagina = doc.loadPage(numero);
  let conCampos = false;
  try {
    conLoDeEncima(pagina, (notas, campos, enlaces) => {
      for (const campo of campos) {
        if (!tocan(campo.getBounds())) continue;
        conCampos = true;
        vaciarCampo(campo);
      }
      for (const enlace of enlaces) if (tocan(enlace.getBounds())) pagina.deleteLink(enlace);
      for (const nota of notas) {
        if (!tocan(nota.getBounds())) continue;
        if (CON_IMAGEN.has(nota.getType()) || textosDeNota(nota).some(texto => texto.trim())) pagina.deleteAnnotation(nota);
      }
    });
  } finally { pagina.destroy(); }
  if (!conCampos) return;
  usar(doc.getTrailer(), raiz => usar(raiz.get('Root', 'AcroForm'), formulario => {
    // La copia XFA repite los valores y Acrobat la prefiere al formulario.
    if (formulario.isDictionary()) formulario.delete('XFA');
  }));
}
