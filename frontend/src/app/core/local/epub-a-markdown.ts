import { strFromU8, strToU8, unzipSync, type Unzipped } from 'fflate';
import { tiposDeLista } from './estilos-listas';
import { anclasEpub, atributoHtml, cuerpoEpub, documentoEpub, esSvgEnLinea, fuenteImagenEpub, fuenteSvgEpub, htmlMarkdown, recorrerEpub } from './html-a-markdown';
import { bytesBase64 } from './transferencia-nativa';
import type { RasterizarSvg } from './tipos';
import { prepararSvgEpub } from './svg-epub';
import { definicionesImagenesMarkdown, formatoIlustracion, referenciaImagen, type ImagenMarkdown } from './imagenes-markdown';

const ESQUEMA = /^[a-z][a-z0-9+.-]*:/i;
const IMAGEN_DATOS = /^data:image\/[a-z0-9.+-]+;base64,/i;
const EXTERNO = /^(https?:|mailto:|tel:|ftp:)/i;

function decodificar(valor: string): string {
  try { return decodeURIComponent(valor); }
  catch { return valor; }
}

export function rutaEnZip(href: string, origen: string, existe: (ruta: string) => boolean): string | undefined {
  if (ESQUEMA.test(href) || href.startsWith('//') || /[\x00-\x1f\x7f\\]/.test(href)) return;
  const ruta = href.split(/[?#]/, 1)[0];
  if (!ruta) return existe(origen) ? origen : undefined;
  for (const candidato of [decodificar(ruta), ruta]) {
    if (/[\x00-\x1f\x7f\\]/.test(candidato)) continue;
    const base = candidato.startsWith('/') ? '' : origen.slice(0, origen.lastIndexOf('/') + 1);
    const partes: string[] = [];
    let fuera = false;
    for (const elemento of (base + candidato).split('/')) {
      if (!elemento || elemento === '.') continue;
      if (elemento === '..') {
        if (!partes.length) { fuera = true; break; }
        partes.pop();
      } else partes.push(elemento);
    }
    const normal = partes.join('/');
    if (!fuera && existe(normal)) return normal;
  }
  return undefined;
}

function datosEnLinea(base64: string): Uint8Array<ArrayBuffer> | undefined {
  try { return Uint8Array.from(atob(decodificar(base64).replace(/\s+/g, '')), c => c.charCodeAt(0)); }
  catch { return undefined; }
}

interface CapituloMarkdown {
  anclas: Map<string, number>;
  numero: number;
  solicitadas: Set<number>;
}

/** Une los capítulos del spine en un Markdown con saltos e imágenes autocontenidas. */
export async function capitulosMarkdownEpub(archivos: Unzipped, spine: string[], bytes: Uint8Array,
                                          miembros: ReadonlySet<string>, svg: ReadonlySet<string>,
                                          rasterizarSvg?: RasterizarSvg): Promise<string> {
  const capitulos = new Map<string, CapituloMarkdown>();
  const vinculos = new Map<string, Set<string>>();
  const imagenes = new Set<string>();
  const dibujos = new Map<string, Set<string>>();
  const rutaImagen = (src: string, origen: string) => IMAGEN_DATOS.test(src) ? src : src ? rutaEnZip(src, origen, ruta => miembros.has(ruta)) : undefined;
  const leerCapitulo = (ruta: string) => documentoEpub(strFromU8(archivos[ruta]));
  const leerHoja = (enlace: string, origen: string) => {
    const ruta = rutaEnZip(enlace.trim(), origen, ruta => Object.hasOwn(archivos, ruta));
    return ruta ? { ruta, css: new TextDecoder().decode(archivos[ruta]) } : undefined;
  };
  for (const ruta of spine) {
    if (capitulos.has(ruta)) continue;
    const anclas = new Map<string, number>();
    const destinos = new Set<string>();
    const incrustados = new Set<string>();
    recorrerEpub(cuerpoEpub(leerCapitulo(ruta)), elemento => {
      for (const clave of anclasEpub(elemento)) if (!anclas.has(clave)) anclas.set(clave, anclas.size + 1);
      const href = elemento.tagName === 'a' ? atributoHtml(elemento, 'href') : undefined;
      if (href && !ESQUEMA.test(href)) destinos.add(href.trim());
      const imagen = rutaImagen(fuenteImagenEpub(elemento)?.trim() ?? '', ruta);
      if (imagen) imagenes.add(imagen);
      if (rasterizarSvg && esSvgEnLinea(elemento)) incrustados.add(fuenteSvgEpub(elemento));
    });
    capitulos.set(ruta, { anclas, numero: capitulos.size + 1, solicitadas: new Set() });
    vinculos.set(ruta, destinos);
    if (incrustados.size) dibujos.set(ruta, incrustados);
  }

  const id = (capitulo: CapituloMarkdown, numero: number) => `epub-dest-${capitulo.numero}-${numero}`;
  const marca = (ancla: string) => `<a id="${ancla}"></a>`;
  const internos = new Map<string, Map<string, string>>();
  for (const [origen, destinos] of vinculos) {
    const resueltos = new Map<string, string>();
    for (const href of destinos) {
      const ruta = rutaEnZip(href, origen, ruta => capitulos.has(ruta));
      if (!ruta) continue;
      const capitulo = capitulos.get(ruta)!;
      const fragmento = href.includes('#') ? href.slice(href.indexOf('#') + 1) : '';
      const numero = fragmento ? capitulo.anclas.get(decodificar(fragmento)) ?? capitulo.anclas.get(fragmento) : 0;
      if (numero === undefined) continue;
      capitulo.solicitadas.add(numero);
      resueltos.set(href, '#' + id(capitulo, numero));
    }
    internos.set(origen, resueltos);
  }

  const recursos: Unzipped = bytes.length && imagenes.size ? unzipSync(bytes, { filter: e => imagenes.has(e.name) && !Object.hasOwn(archivos, e.name) }) : {};
  const referencias = new Map<string, string>();
  const referenciasSvg = new Map<string, Map<string, string>>();
  const definiciones = new Map<string, ImagenMarkdown>();
  const vectores: { origen: string; fuente?: string; preparado: NonNullable<ReturnType<typeof prepararSvgEpub>> }[] = [];
  for (const ruta of imagenes) {
    const enLinea = IMAGEN_DATOS.exec(ruta)?.[0];
    const imagen = enLinea ? datosEnLinea(ruta.slice(enLinea.length)) : Object.hasOwn(archivos, ruta) ? archivos[ruta] : recursos[ruta];
    if (!imagen) continue;
    const formato = formatoIlustracion(imagen);
    if (formato) {
      const etiqueta = await referenciaImagen(imagen);
      if (!definiciones.has(etiqueta)) definiciones.set(etiqueta, { formato, datos: imagen });
      referencias.set(ruta, etiqueta);
    } else if (rasterizarSvg && (svg.has(ruta) || (enLinea ? /svg/i.test(enLinea) : /\.svg$/i.test(ruta)))) {
      const preparado = prepararSvgEpub(imagen);
      if (preparado) vectores.push({ origen: ruta, preparado });
    }
  }
  for (const [origen, fuentes] of dibujos) {
    for (const fuente of fuentes) {
      const preparado = prepararSvgEpub(fuente);
      if (preparado) vectores.push({ origen, fuente, preparado });
    }
  }
  if (rasterizarSvg && vectores.length) {
    const dependencias = new Set<string>();
    for (const { preparado, origen } of vectores) {
      for (const imagen of preparado.imagenes) {
        const ruta = rutaImagen(imagen.origen, origen);
        if (ruta && !Object.hasOwn(archivos, ruta) && !Object.hasOwn(recursos, ruta)) dependencias.add(ruta);
      }
    }
    const vinculadas: Unzipped = bytes.length && dependencias.size ? unzipSync(bytes, { filter: e => dependencias.has(e.name) }) : {};
    for (const { preparado, origen, fuente } of vectores) {
      for (const imagen of preparado.imagenes) {
        const ruta = rutaImagen(imagen.origen, origen);
        if (!ruta) continue;
        const datos = [archivos, recursos, vinculadas].find(lista => Object.hasOwn(lista, ruta))?.[ruta];
        if (!datos) continue;
        const formato = formatoIlustracion(datos);
        if (formato) imagen.sustituir(`data:image/${formato};base64,${bytesBase64(datos)}`);
      }
      const resuelto = new TextEncoder().encode(preparado.serializar());
      const etiqueta = await referenciaImagen(resuelto);
      if (!definiciones.has(etiqueta)) {
        const png = await rasterizarSvg(new Blob([resuelto], { type: 'image/svg+xml' }));
        if (!png) continue;
        definiciones.set(etiqueta, { formato: 'png', datos: new Uint8Array(await png.arrayBuffer()) });
      }
      if (fuente === undefined) referencias.set(origen, etiqueta);
      else {
        const enCapitulo = referenciasSvg.get(origen) ?? new Map<string, string>();
        enCapitulo.set(fuente, etiqueta);
        referenciasSvg.set(origen, enCapitulo);
      }
    }
  }

  const usadas = new Set<string>();
  const emitidas = new Set<string>();
  const contenido = spine.map(ruta => {
    const capitulo = capitulos.get(ruta)!;
    const emitir = (numero: number) => {
      const ancla = id(capitulo, numero);
      if (!capitulo.solicitadas.has(numero) || emitidas.has(ancla)) return '';
      emitidas.add(ancla);
      return marca(ancla);
    };
    const comienzo = emitir(0);
    const documento = leerCapitulo(ruta);
    const contenido = htmlMarkdown({
      cuerpo: cuerpoEpub(documento),
      tiposDeLista: tiposDeLista(documento, ruta, leerHoja),
      destino(href) {
        const valor = href.trim();
        if (EXTERNO.test(valor) && !/[\x00-\x1f\x7f]/.test(valor)) return valor;
        return internos.get(ruta)?.get(valor);
      },
      ancla: elemento => anclasEpub(elemento).map(clave => emitir(capitulo.anclas.get(clave)!)).join(''),
      imagen(src) {
        const archivo = rutaImagen(src, ruta);
        const referencia = archivo && referencias.get(archivo);
        if (referencia) usadas.add(referencia);
        return referencia || undefined;
      },
      svg(elemento) {
        const referencias = referenciasSvg.get(ruta);
        const referencia = referencias?.get(fuenteSvgEpub(elemento));
        if (referencia) usadas.add(referencia);
        return referencia;
      },
    });
    return [comienzo, contenido].filter(Boolean).join('\n\n');
  }).filter(Boolean).join('\n\n');
  return [contenido, definicionesImagenesMarkdown(definiciones, usadas)].filter(Boolean).join('\n\n');
}

const PAGINA = 'pagina.html';

/** Una página HTML se convierte como un libro de un solo capítulo, igual que en Flask. */
export function htmlAMarkdown(html: string, rasterizarSvg?: RasterizarSvg): Promise<string> {
  const archivos: Unzipped = { [PAGINA]: strToU8(html) };
  return capitulosMarkdownEpub(archivos, [PAGINA], new Uint8Array(), new Set([PAGINA]), new Set(), rasterizarSvg);
}
