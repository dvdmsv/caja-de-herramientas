import type * as MuPDF from 'mupdf';
import { decodificarHtml } from './codificacion-html';
import type { Element } from 'xml-js';
import {unzipSync,type Unzipped} from 'fflate';
import { libroAMarkdown, textoAMarkdown } from './hojas-markdown';
import {abrirPdf,base} from './pdf';
import { protegerInicio } from './html-a-markdown';
import { marcarFormato, resolverFormato } from './enfasis';
import {enlaceMarkdown,estructuraPdf,markdownEstructurado,tablaMarkdownFormateada,escaparMarkdown} from './estructura-pdf';
import { unirDocumentosMarkdown } from '../../shared/markdown-unido';
import {leerCorreo} from './correo';
import {comprobarEpub} from './epub';
import { capitulosMarkdownEpub, htmlAMarkdown, rutaEnZip } from './epub-a-markdown';
import { definicionesImagenesMarkdown, formatoIlustracion, referenciaImagen, type ImagenMarkdown } from './imagenes-markdown';
import { ESPACIO_CHARTEX, graficoPowerPoint } from './graficos-powerpoint';
import { geometriaImagenOffice, geometriaImagenVml, transformarIlustracionOffice, type GeometriaImagenOffice } from './geometria-imagen-office';
import { configuracionListasWord, prefijoVisibleWord, renderizarListaWord, type MarcaWord } from './listas-word';
import { rangosChartEx } from './rangos-chartex';
import type {PeticionMotor,ResultadoMotor,EntradaMotor,RasterizarSvg} from './tipos';
import { hijo, hijos, leerXml, nombre, textoXml, todos } from './xml-office';

function zip(bytes:Uint8Array, miembros?: Set<string>, abrirXml = true):Unzipped {
  let size=0,count=0;
  return unzipSync(bytes,{filter(e){size+=e.originalSize;if(++count>10000||size>250*1024*1024)throw new Error('El documento descomprimido supera los límites.');miembros?.add(e.name);return abrirXml && /\.(xml|rels|xhtml|html?|opf|css)$/i.test(e.name);}});
}
interface ContextoOffice {
  estilos: Map<string, Element>;
  numerar: (parrafo: Element) => MarcaWord | undefined;
  relaciones: Map<string, string>;
  atributoRelacion: string;
  marcadores: Map<string, string>;
  usados: Set<string>;
  emitidos: Set<string>;
  dibujos: Map<Element, { descripcion: unknown; referencia?: string }>;
  imagenesUsadas: Set<string>;
}
const atributo=(e:Element|undefined,name:string)=>e?.attributes?.['w:'+name]??e?.attributes?.[name];

function prefijoRelaciones(raiz: Element | undefined, heredado = 'r:'): string {
  const espacios = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'http://purl.oclc.org/ooxml/officeDocument/relationships'];
  const declaracion = Object.entries(raiz?.attributes ?? {}).find(([clave, valor]) =>
    clave.startsWith('xmlns:') && espacios.includes(String(valor)));
  return declaracion ? declaracion[0].slice(6) + ':' : heredado;
}

async function epubMarkdown(bytes: Uint8Array, rasterizarSvg?: RasterizarSvg): Promise<string> {
  comprobarEpub(bytes);
  const miembros = new Set<string>();
  const files = zip(bytes, miembros);
  const container = files['META-INF/container.xml'];
  if (!container) throw new Error('El EPUB no contiene su índice de archivos.');
  const existe = (ruta: string) => Object.hasOwn(files, ruta);
  const opf = rutaEnZip(String(todos(leerXml(container), 'rootfile')[0]?.attributes?.['full-path'] ?? ''), '', existe);
  if (!opf) throw new Error('El EPUB no contiene su paquete.');
  const root = leerXml(files[opf]);
  const items = todos(root, 'item');
  const manifest = new Map(items.map(e => [String(e.attributes?.['id']), String(e.attributes?.['href'])]));
  const svg = new Set(items.flatMap(e => {
    if (e.attributes?.['media-type'] !== 'image/svg+xml') return [];
    const ruta = rutaEnZip(String(e.attributes['href'] ?? ''), opf, nombre => miembros.has(nombre));
    return ruta ? [ruta] : [];
  }));
  const spine = todos(root, 'itemref').map(ref => {
    const href = manifest.get(String(ref.attributes?.['idref']));
    const ruta = href ? rutaEnZip(href, opf, existe) : undefined;
    if (!ruta) throw new Error('Falta un capítulo del EPUB.');
    return ruta;
  });
  if (!spine.length) throw new Error('No se han encontrado capítulos en el índice del EPUB.');
  const metadatos = [['Title', 'title'], ['Authors', 'creator'], ['Language', 'language'], ['Publisher', 'publisher'],
    ['Date', 'date'], ['Description', 'description'], ['Identifier', 'identifier']].flatMap(([etiqueta, propiedad]) => {
    const valores = todos(root, propiedad).map(e => textoXml(e).trim()).filter(Boolean);
    const valor = propiedad === 'creator' ? valores.join(', ') : valores[0];
    return valor ? [`**${etiqueta}:** ${escaparMarkdown(valor)}`] : [];
  });
  return [metadatos.join('\n'), await capitulosMarkdownEpub(files, spine, bytes, miembros, svg, rasterizarSvg)].filter(Boolean).join('\n\n');
}
function cadenaEstilos(ctx:ContextoOffice|undefined,id:string|undefined):Element[] {
  const result:Element[]=[],vistos=new Set<string>();
  while(ctx&&id&&!vistos.has(id)&&result.length<32) {
    vistos.add(id);const style=ctx.estilos.get(id);if(!style)break;result.push(style);id=String(atributo(hijo(style,'basedOn'),'val')??'');
  }
  return result;
}
function booleanoXml(e:Element|undefined,clave:string):boolean|undefined {
  const prop=hijo(e,clave),v=prop?atributo(prop,'val'):atributo(e,clave);
  if(!prop&&v===undefined)return undefined;
  return !['0','false','off'].includes(String(v??'1').toLowerCase());
}

function destinoWord(destino: string, ctx: ContextoOffice): string | undefined {
  const uri = destino.trim();
  if (!uri || /[\x00-\x1f\x7f]/.test(uri)) return;
  if (uri.startsWith('#')) {
    const nombre = uri.slice(1);
    let ancla = ctx.marcadores.get(nombre);
    if (!ancla) {
      try { ancla = ctx.marcadores.get(decodeURIComponent(nombre)); }
      catch { return; }
    }
    if (ancla) {
      ctx.usados.add(ancla);
      return '#' + ancla;
    }
    return;
  }
  return destinoExternoOffice(uri);
}

function destinoExternoOffice(destino: string): string | undefined {
  const uri = destino.trim();
  if (!uri || /[\x00-\x1f\x7f]/.test(uri)) return;
  const esquema = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1]?.toLowerCase();
  return !esquema || ['http', 'https', 'mailto', 'tel', 'ftp', 'file'].includes(esquema) ? uri : undefined;
}

function destinoCampoWord(instruccion: string, ctx: ContextoOffice): string | undefined {
  const campo = /^\s*HYPERLINK\s+(?:(\\l)\s+)?(?:"((?:\\"|[^"])*)"|([^\s\\]+))/i.exec(instruccion);
  if (!campo) return;
  const destino = (campo[2] ?? campo[3]).replace(/\\"/g, '"');
  return destinoWord(campo[1] ? `#${destino}` : destino, ctx);
}

function contenidoWord(elementos: Element[], ctx: ContextoOffice): string {
  const campos: { instruccion: string; separado: boolean; texto: string }[] = [];
  let salida = '';
  const agregar = (texto: string) => {
    const actual = campos.at(-1);
    if (actual) actual.texto += texto;
    else salida += texto;
  };
  for (const elemento of elementos) {
    const partes = hijos(elemento);
    if (nombre(elemento) !== 'r' || !partes.some(p => ['fldChar', 'instrText'].includes(nombre(p)))) {
      agregar(officeXml(elemento, ctx));
      continue;
    }
    const propiedades = hijo(elemento, 'rPr');
    for (const parte of partes) {
      const actual = campos.at(-1);
      if (nombre(parte) === 'fldChar') {
        const tipo = atributo(parte, 'fldCharType');
        if (tipo === 'begin') campos.push({ instruccion: '', separado: false, texto: '' });
        else if (tipo === 'separate' && actual) actual.separado = true;
        else if (tipo === 'end' && actual) {
          campos.pop();
          const destino = actual.separado && destinoCampoWord(actual.instruccion, ctx);
          agregar(destino ? enlaceMarkdown(actual.texto, destino) : actual.texto);
        }
      } else if (nombre(parte) === 'instrText') {
        if (actual && !actual.separado) actual.instruccion += textoXml(parte);
      } else if (parte !== propiedades) {
        agregar(officeXml({ ...elemento, elements: propiedades ? [propiedades, parte] : [parte] }, ctx));
      }
    }
  }
  return salida + campos.map(campo => campo.texto).join('');
}

function parrafoOffice(elemento: Element, ctx?: ContextoOffice): { titulo: string; texto: string } {
  const props = hijo(elemento, 'pPr');
  const estilo = String(atributo(hijo(props, 'pStyle'), 'val') ?? '');
  // El identificador cambia con el idioma de Word («Ttulo1», «berschrift1»); el nombre, no.
  const nombreEstilo = String(atributo(hijo(ctx?.estilos.get(estilo), 'name'), 'val') ?? '');
  const nivel = (/^heading ([1-6])$/i.exec(nombreEstilo) ?? /^(?:Heading|T.?tulo)([1-6])$/i.exec(estilo))?.[1];
  const contenido = hijos(elemento).filter(c => c !== props);
  const texto = resolverFormato(ctx ? contenidoWord(contenido, ctx) : contenido.map(c => officeXml(c)).join('')).trim();
  return nivel ? { titulo: '#'.repeat(Number(nivel)) + ' ', texto: texto.replace(/\s+/g, ' ') }
    : { titulo: '', texto: protegerInicio(texto) };
}

function bloquesWord(elemento: Element, ctx: ContextoOffice): string {
  const salida: string[] = [];
  let lista: { marca: MarcaWord; texto: string }[] = [];
  const cerrarLista = () => {
    if (!lista.length) return;
    salida.push('\n\n' + renderizarListaWord(lista) + '\n\n');
    lista = [];
  };
  for (const hijo of hijos(elemento)) {
    const marca = nombre(hijo) === 'p' ? ctx.numerar(hijo) : undefined;
    if (!marca) {
      cerrarLista();
      salida.push(officeXml(hijo, ctx));
      continue;
    }
    const { titulo, texto } = parrafoOffice(hijo, ctx);
    if (titulo) {
      cerrarLista();
      salida.push('\n\n' + titulo + (marca.etiqueta ? escaparMarkdown(marca.etiqueta) + ' ' : '') + texto + '\n\n');
    } else lista.push({ marca, texto });
  }
  cerrarLista();
  return salida.join('');
}

function imagenWord(nodo: Element, ctx: ContextoOffice): string {
  const dibujo = ctx.dibujos.get(nodo);
  return dibujo ? ilustracionOffice(dibujo.descripcion, dibujo.referencia, ctx.imagenesUsadas) : '';
}

function ilustracionOffice(descripcion: unknown, referencia: string | undefined, usadas: Set<string>): string {
  const alt = escaparMarkdown(String(descripcion ?? '').replace(/\s+/gu, ' ').trim().replaceAll('&', '&amp;'));
  if (!referencia) return alt;
  usadas.add(referencia);
  return `![${alt || 'Imagen'}][${referencia}]`;
}

function dibujoWord(elemento: Element, ctx: ContextoOffice): string {
  return hijos(elemento).map(dibujo => imagenWord(dibujo, ctx)).join('');
}

function fotoDibujoWord(dibujo: Element): Element | undefined {
  return hijo(hijo(hijo(dibujo, 'graphic'), 'graphicData'), 'pic');
}

function idImagenVml(imagen: Element, atributoRelacion: string): string {
  return String(imagen.attributes?.[atributoRelacion] ?? imagen.attributes?.['o:relid'] ?? '');
}

function elegirDibujosWord(elemento: Element, atributoEmbed: string, imagenes: Map<string, string>): void {
  if (!elemento.elements) return;
  const seleccionar = (nodo: Element): Element[] => {
    if (nombre(nodo) !== 'AlternateContent') return [nodo];
    const compatible = hijos(nodo).find(opcion => {
      if (nombre(opcion) !== 'Choice') return false;
      const figuras = todos(opcion, 'pic');
      return figuras.length > 0 && figuras.every(foto => {
        const blip = hijo(hijo(foto, 'blipFill'), 'blip');
        return imagenes.has(String(blip?.attributes?.[atributoEmbed] ?? ''));
      });
    });
    const alternativa = compatible ?? hijo(nodo, 'Fallback') ?? hijo(nodo, 'Choice');
    return alternativa ? hijos(alternativa).flatMap(seleccionar) : [];
  };
  elemento.elements = hijos(elemento).flatMap(seleccionar);
  for (const nodo of elemento.elements) elegirDibujosWord(nodo, atributoEmbed, imagenes);
}

interface AparicionWord {
  nodo: Element;
  id: string;
  descripcion: unknown;
  geometria?: GeometriaImagenOffice;
}

function* imagenesVmlWord(elemento: Element, atributoRelacion: string): Generator<AparicionWord> {
  for (const nodo of hijos(elemento)) {
    if (nombre(nodo) === 'imagedata') {
      yield { nodo, id: idImagenVml(nodo, atributoRelacion),
        descripcion: String(elemento.attributes?.['alt'] ?? '').trim() || nodo.attributes?.['o:title'],
        geometria: geometriaImagenVml(nodo, elemento) };
    } else yield* imagenesVmlWord(nodo, atributoRelacion);
  }
}

async function dibujosWord(documento: Element, atributoRelacion: string, imagenes: Map<string, string>, definiciones: Map<string, ImagenMarkdown>) {
  const atributoEmbed = atributoRelacion.replace(/id$/, 'embed');
  const dibujos = new Map<Element, { descripcion: unknown; referencia?: string }>();
  const variantes = new Map<string, string | undefined>();
  const modernos = todos(documento, 'drawing').flatMap(hijos).filter(n => ['inline', 'anchor'].includes(nombre(n)))
    .map(nodo => {
      const propiedades = hijo(nodo, 'docPr')?.attributes;
      const foto = fotoDibujoWord(nodo);
      return { nodo, id: String(hijo(hijo(foto, 'blipFill'), 'blip')?.attributes?.[atributoEmbed] ?? ''),
        descripcion: String(propiedades?.['descr'] ?? '').trim() || propiedades?.['title'], geometria: geometriaImagenOffice(foto) };
    });
  for (const { nodo, id, descripcion, geometria } of [...modernos, ...imagenesVmlWord(documento, atributoRelacion)]) {
    let referencia = imagenes.get(id);
    const imagen = referencia ? definiciones.get(referencia) : undefined;
    if (geometria && imagen) {
      const clave = JSON.stringify([referencia, geometria]);
      if (!variantes.has(clave)) {
        const datos = await transformarIlustracionOffice(new Blob([imagen.datos as BlobPart], { type: `image/${imagen.formato}` }), geometria);
        const variante = datos ? await referenciaImagen(datos) : undefined;
        if (variante && datos && !definiciones.has(variante)) definiciones.set(variante, { formato: 'png', datos });
        variantes.set(clave, variante);
      }
      referencia = variantes.get(clave) ?? referencia;
    }
    dibujos.set(nodo, { descripcion, referencia });
  }
  return dibujos;
}

function officeXml(e:Element,ctx?:ContextoOffice):string {
  const tag=nombre(e);
  if (ctx && tag === 'bookmarkStart') {
    const id = ctx.marcadores.get(String(atributo(e, 'name') ?? ''));
    if (!id || ctx.emitidos.has(id)) return '';
    ctx.emitidos.add(id);
    return `<a id="${id}"></a>`;
  }
  if (ctx && tag === 'hyperlink') {
    const texto = hijos(e).map(c => officeXml(c, ctx)).join('');
    const ancla = atributo(e, 'anchor');
    const relacion = ctx.relaciones.get(String(e.attributes?.[ctx.atributoRelacion] ?? ''));
    const url = relacion && ancla ? `${relacion.split('#', 1)[0]}#${ancla}` : relacion ?? (ancla ? `#${ancla}` : '');
    const destino = destinoWord(url, ctx);
    return destino ? enlaceMarkdown(texto, destino) : texto;
  }
  if (ctx && (tag === 'del' || tag === 'moveFrom')) return '';
  if (ctx && tag === 'drawing') return dibujoWord(e, ctx);
  if (ctx && tag === 'imagedata') return imagenWord(e, ctx);
  if(tag==='t')return escaparMarkdown(textoXml(e));
  if (tag === 'tab') return ctx ? ' ' : '\t';
  // Dos espacios delante, o Markdown junta las dos líneas. Un salto de página no es una línea.
  if (tag === 'br') return ['page', 'column'].includes(String(atributo(e, 'type'))) ? '' : '  \n';
  if(tag==='r') {
    const text=hijos(e).filter(c=>nombre(c)!=='rPr').map(c=>officeXml(c,ctx)).join('');
    const props=hijos(e).find(c=>nombre(c)==='rPr');
    // Sólo el formato del propio texto: el del estilo del párrafo (una cita, un título) no es énfasis.
    const estilos=[props,...cadenaEstilos(ctx,String(atributo(hijo(props,'rStyle'),'val')??'')).map(s=>hijo(s,'rPr'))];
    const bold=estilos.map(s=>booleanoXml(s,'b')).find(v=>v!==undefined)??false;
    const italic=estilos.map(s=>booleanoXml(s,'i')).find(v=>v!==undefined)??false;
    const subrayado = hijo(props, 'u');
    return marcarFormato(text, { negrita: bold, cursiva: italic, tachado: !!ctx && booleanoXml(props, 'strike'),
      subrayado: !!ctx && !!subrayado && !['none', '0', 'false'].includes(String(atributo(subrayado, 'val') ?? 'single')) });
  }
  if(tag==='tbl') {
    const filasXml = hijos(e).filter(fila => nombre(fila) === 'tr');
    const filas = filasXml.map(fila => hijos(fila).filter(celda => nombre(celda) === 'tc')
      .flatMap(celda => {
        // Una celda combinada ocupa varias columnas: sin las vacías, las siguientes se corren.
        const columnas = Number(atributo(hijo(hijo(celda, 'tcPr'), 'gridSpan'), 'val') ?? 1);
        const texto = officeXml(celda, ctx).trim().replace(/\s+/g, ' ');
        return [texto, ...Array<string>(Math.min(Math.max(columnas || 1, 1), 64) - 1).fill('')];
      }));
    if (ctx && filas[0]?.length && !hijo(hijo(filasXml[0], 'trPr'), 'tblHeader')) {
      // Markdown exige una cabecera incluso cuando todas las filas de Word son de datos.
      filas.unshift(filas[0].map(() => ''));
    }
    return '\n\n' + tablaMarkdownFormateada(filas) + '\n\n';
  }
  if(tag==='p') {
    const { titulo, texto } = parrafoOffice(e, ctx);
    return '\n\n' + titulo + texto + '\n\n';
  }
  return ctx ? bloquesWord(e, ctx) : hijos(e).map(c=>officeXml(c)).join('');
}

async function docxMarkdown(bytes: Uint8Array, rasterizarSvg?: RasterizarSvg): Promise<string> {
  const miembros = new Set<string>();
  const files = zip(bytes, miembros);
  if (!files['word/document.xml']) throw new Error('El documento Word está dañado.');
  const documento = leerXml(files['word/document.xml']);
  const estilos = new Map((files['word/styles.xml'] ? todos(leerXml(files['word/styles.xml']), 'style') : [])
    .map(s => [String(atributo(s,'styleId')), s]));
  const numeracion = files['word/numbering.xml'] ? hijo(leerXml(files['word/numbering.xml']), 'numbering') : undefined;
  const relaciones = new Map<string, string>();
  const rutasImagen = new Map<string, string>();
  if (files['word/_rels/document.xml.rels']) {
    for (const relacion of todos(leerXml(files['word/_rels/document.xml.rels']), 'Relationship')) {
      const { Id, Type, Target, TargetMode } = relacion.attributes ?? {};
      if (Id && Target && /\/hyperlink$/i.test(String(Type))) relaciones.set(String(Id), String(Target));
      if (Id && Target && TargetMode !== 'External' && /\/image$/i.test(String(Type))) {
        const ruta = rutaEnZip(String(Target), 'word/document.xml', nombre => miembros.has(nombre));
        if (ruta) rutasImagen.set(String(Id), ruta);
      }
    }
  }
  const atributoRelacion = prefijoRelaciones(hijo(documento, 'document')) + 'id';
  const atributoEmbed = atributoRelacion.replace(/id$/, 'embed');
  const referencias = new Set([...todos(documento, 'blip').map(e => e.attributes?.[atributoEmbed]),
    ...todos(documento, 'imagedata').map(e => idImagenVml(e, atributoRelacion))].map(id => String(id ?? '')).filter(Boolean));
  const rutas = new Set([...referencias].flatMap(id => {
    const ruta = rutasImagen.get(id);
    return ruta ? [ruta] : [];
  }));
  const { etiquetas, definiciones } = await imagenesOffice(bytes, files, rutas, rasterizarSvg);
  const imagenes = new Map<string, string>();
  for (const id of referencias) {
    const etiqueta = etiquetas.get(rutasImagen.get(id) ?? '');
    if (etiqueta) imagenes.set(id, etiqueta);
  }
  elegirDibujosWord(documento, atributoEmbed, imagenes);
  const marcadores = new Map<string, string>();
  for (const marcador of todos(documento, 'bookmarkStart')) {
    const nombre = String(atributo(marcador, 'name') ?? '');
    if (nombre && nombre !== '_GoBack' && !marcadores.has(nombre)) marcadores.set(nombre, `docx-dest-1-${marcadores.size + 1}`);
  }
  const ctx: ContextoOffice = {
    estilos, numerar: configuracionListasWord(numeracion, estilos),
    relaciones, atributoRelacion, marcadores, usados: new Set(), emitidos: new Set(),
    dibujos: await dibujosWord(documento, atributoRelacion, imagenes, definiciones), imagenesUsadas: new Set(),
  };
  const contenido = officeXml(documento, ctx).replace(/<a id="(docx-dest-1-\d+)"><\/a>/g, (marca, id) => ctx.usados.has(id) ? marca : '').trim();
  return [contenido, definicionesImagenesMarkdown(definiciones, ctx.imagenesUsadas)].filter(Boolean).join('\n\n');
}

async function imagenesOffice(bytes: Uint8Array, files: Unzipped, rutas: ReadonlySet<string>, rasterizarSvg?: RasterizarSvg) {
  const recursos: Unzipped = rutas.size ? unzipSync(bytes, { filter: e => rutas.has(e.name) && !Object.hasOwn(files, e.name) }) : {};
  const etiquetas = new Map<string, string>();
  const definiciones = new Map<string, ImagenMarkdown>();
  const tipos = rutas.size && files['[Content_Types].xml'] ? leerXml(files['[Content_Types].xml']) : undefined;
  const svgPartes = new Set(tipos ? todos(tipos, 'Override').filter(e => e.attributes?.['ContentType'] === 'image/svg+xml')
    .map(e => String(e.attributes?.['PartName'] ?? '').replace(/^\//, '')) : []);
  const svgExtensiones = new Set(tipos ? todos(tipos, 'Default').filter(e => e.attributes?.['ContentType'] === 'image/svg+xml')
    .map(e => String(e.attributes?.['Extension'] ?? '').toLowerCase()) : ['svg']);
  for (const ruta of rutas) {
    const datos = Object.hasOwn(files, ruta) ? files[ruta] : recursos[ruta];
    delete recursos[ruta];
    if (!datos) continue;
    const formato = formatoIlustracion(datos);
    const extension = ruta.split('.').at(-1)?.toLowerCase() ?? '';
    if (!formato && !(rasterizarSvg && (svgPartes.has(ruta) || svgExtensiones.has(extension)))) continue;
    const etiqueta = await referenciaImagen(datos);
    if (!definiciones.has(etiqueta)) {
      if (formato) definiciones.set(etiqueta, { formato, datos });
      else if (rasterizarSvg) {
        const png = await rasterizarSvg(new Blob([datos], { type: 'image/svg+xml' }));
        if (!png) continue;
        definiciones.set(etiqueta, { formato: 'png', datos: new Uint8Array(await png.arrayBuffer()) });
      }
    }
    etiquetas.set(ruta, etiqueta);
  }
  return { etiquetas, definiciones };
}

function relacionesDiapositiva(files: Unzipped, diapositiva: string): Element[] {
  const separador = diapositiva.lastIndexOf('/') + 1;
  const relaciones = files[`${diapositiva.slice(0, separador)}_rels/${diapositiva.slice(separador)}.rels`];
  return relaciones ? todos(leerXml(relaciones), 'Relationship') : [];
}

function notasPresentacion(files: Unzipped, diapositiva: string, relaciones: Element[]): string {
  const relacion = relaciones.find(r =>
    String(r.attributes?.['Type'] ?? '').endsWith('/notesSlide') && r.attributes?.['TargetMode'] !== 'External');
  const destino = String(relacion?.attributes?.['Target'] ?? '');
  const ruta = destino && rutaEnZip(destino, diapositiva, nombre => Object.hasOwn(files, nombre));
  if (!ruta) return '';

  const arbol = todos(leerXml(files[ruta]), 'spTree')[0];
  const cuerpo = arbol?.elements?.find(forma => nombre(forma) === 'sp' &&
    hijo(hijo(hijo(forma, 'nvSpPr'), 'nvPr'), 'ph')?.attributes?.['type'] === 'body');
  const texto = hijo(cuerpo, 'txBody');
  return texto ? hijos(texto).filter(p => nombre(p) === 'p')
    .map(p => parrafoOffice(p).texto).filter(Boolean).join('\n\n') : '';
}

function posicionForma(forma: Element): [number, number] {
  const transformacion = hijo(hijo(forma, 'spPr') ?? hijo(forma, 'grpSpPr') ?? forma, 'xfrm');
  const coordenadas = hijo(transformacion, 'off')?.attributes;
  return [Number(coordenadas?.['y'] ?? -Infinity), Number(coordenadas?.['x'] ?? -Infinity)];
}

function formasPresentacion(arbol?: Element): Element[] {
  return (arbol?.elements ?? []).flatMap(forma => {
    if (nombre(forma) !== 'AlternateContent') return [forma];
    const compatible = hijos(forma).find(opcion => nombre(opcion) === 'Choice' &&
      todos(opcion, 'graphicData').some(n => n.attributes?.['uri'] === ESPACIO_CHARTEX));
    return compatible?.elements ?? [];
  }).filter(forma => ['sp', 'grpSp', 'pic', 'graphicFrame', 'cxnSp'].includes(nombre(forma)))
    .map(forma => ({ forma, posicion: posicionForma(forma) }))
    .sort((a, b) => a.posicion[0] - b.posicion[0] || a.posicion[1] - b.posicion[1])
    .flatMap(({ forma }) => nombre(forma) === 'grpSp' ? formasPresentacion(forma) : [forma]);
}

/** El hueco 0 de la plantilla es el título, se llame como se llame. */
function esTituloDiapositiva(forma: Element): boolean {
  const hueco = hijo(hijo(hijo(forma, 'nvSpPr'), 'nvPr'), 'ph');
  return !!hueco && Number(hueco.attributes?.['idx'] ?? 0) === 0;
}

function imagenPresentacion(forma: Element, prefijo: string): { alt: string; referencias: string[]; enlace: string } {
  const propiedades = hijo(hijo(forma, 'nvPicPr'), 'cNvPr');
  const atributos = propiedades?.attributes;
  const alt = ['descr', 'title', 'name'].map(clave => String(atributos?.[clave] ?? '').trim()).find(Boolean) ?? '';
  const blip = hijo(hijo(forma, 'blipFill'), 'blip');
  const referencias = blip ? [blip, ...todos(blip, 'svgBlip')]
    .map(n => String(n.attributes?.[prefijo + 'embed'] ?? '')).filter(Boolean) : [];
  const enlace = String(hijo(propiedades, 'hlinkClick')?.attributes?.[prefijo + 'id'] ?? '');
  return { alt, referencias, enlace };
}

async function pptxMarkdown(bytes: Uint8Array, rasterizarSvg?: RasterizarSvg): Promise<string> {
  const miembros = new Set<string>();
  const files = zip(bytes, miembros);
  const presentacion = 'ppt/presentation.xml';
  const indice = files[presentacion];
  const relaciones = files['ppt/_rels/presentation.xml.rels'];
  if (!indice || !relaciones) throw new Error('La presentación está dañada.');
  const destinos = new Map(todos(leerXml(relaciones), 'Relationship')
    .filter(r => r.attributes?.['TargetMode'] !== 'External')
    .map(r => [String(r.attributes?.['Id']), String(r.attributes?.['Target'])]));
  const raiz = hijo(leerXml(indice), 'presentation');
  if (!raiz) throw new Error('La presentación está dañada.');
  const prefijo = prefijoRelaciones(raiz);
  const rutas = new Set<string>();
  const graficos = new Map<string, string>();
  const diapositivas = todos(raiz, 'sldId').map(entrada => {
    const destino = destinos.get(String(entrada.attributes?.[prefijo + 'id']));
    const ruta = destino && rutaEnZip(destino, presentacion, nombre => Object.hasOwn(files, nombre));
    if (!ruta) throw new Error('Falta una diapositiva de la presentación.');
    const documento = hijo(leerXml(files[ruta]), 'sld');
    const prefijoDiapositiva = prefijoRelaciones(documento);
    const relaciones = relacionesDiapositiva(files, ruta);
    const imagenes = new Map<string, string>();
    const enlaces = new Map<string, string>();
    const rutasGraficos = new Map<string, string>();
    for (const relacion of relaciones) {
      const { Id, Type, Target, TargetMode } = relacion.attributes ?? {};
      if (!Id || !Target) continue;
      if (TargetMode === 'External' && /\/hyperlink$/i.test(String(Type))) {
        const enlace = destinoExternoOffice(String(Target));
        if (enlace) enlaces.set(String(Id), enlace);
      } else if (TargetMode !== 'External' && /\/image$/i.test(String(Type))) {
        const imagen = rutaEnZip(String(Target), ruta, nombre => miembros.has(nombre));
        if (imagen) imagenes.set(String(Id), imagen);
      } else if (TargetMode !== 'External' && /\/chart(?:Ex)?$/i.test(String(Type))) {
        const grafico = rutaEnZip(String(Target), ruta, nombre => Object.hasOwn(files, nombre));
        if (grafico) rutasGraficos.set(String(Id), grafico);
      }
    }
    const formas = formasPresentacion(hijo(hijo(documento, 'cSld'), 'spTree')).map(forma => {
      const datosGrafico = hijo(hijo(forma, 'graphic'), 'graphicData');
      const grafico = hijo(datosGrafico, 'chart');
      if (grafico) {
        const prefijoGrafico = prefijoRelaciones(grafico, prefijoDiapositiva);
        const destino = rutasGraficos.get(String(grafico.attributes?.[prefijoGrafico + 'id'] ?? ''));
        if (!destino) return { texto: '[unsupported chart]' };
        let texto = graficos.get(destino);
        if (texto === undefined) {
          texto = graficoPowerPoint(files[destino], datosGrafico?.attributes?.['uri'] === ESPACIO_CHARTEX, id => {
            const relacion = relacionesDiapositiva(files, destino).find(r => r.attributes?.['Id'] === id &&
              r.attributes?.['TargetMode'] !== 'External' && /\/package$/i.test(String(r.attributes?.['Type'] ?? '')));
            const objetivo = String(relacion?.attributes?.['Target'] ?? '');
            if (!objetivo) return;
            const local = rutaEnZip(objetivo, destino, n => miembros.has(n) && /\.xls[xm]$/i.test(n));
            if (!local) return;
            const libro = unzipSync(bytes, { filter: e => e.name === local })[local];
            zip(libro, undefined, false);
            try { return rangosChartEx(libro); }
            catch { return undefined; }
          });
          graficos.set(destino, texto);
        }
        return { texto };
      }
      if (nombre(forma) !== 'pic') {
        const texto = officeXml(forma).trim();
        return { texto: texto && esTituloDiapositiva(forma) ? '# ' + texto.replace(/\s+/g, ' ') : texto };
      }
      const imagen = imagenPresentacion(forma, prefijoDiapositiva);
      const archivo = imagen.referencias.map(id => imagenes.get(id)).find(Boolean);
      if (archivo) rutas.add(archivo);
      return { foto: { alt: imagen.alt, archivo, enlace: enlaces.get(imagen.enlace) } };
    });
    return { formas, notas: notasPresentacion(files, ruta, relaciones) };
  });
  const { etiquetas, definiciones } = await imagenesOffice(bytes, files, rutas, rasterizarSvg);
  const usadas = new Set<string>();
  const contenido = diapositivas.map(({ formas, notas }, i) => {
    const contenido = formas.map(({ texto, foto }) => {
      if (!foto) return texto;
      const etiqueta = foto.archivo ? etiquetas.get(foto.archivo) : undefined;
      const ilustracion = ilustracionOffice(foto.alt, etiqueta, usadas);
      return foto.enlace ? enlaceMarkdown(ilustracion, foto.enlace) : ilustracion;
    }).filter(Boolean).join('\n\n');
    return [`<!-- Slide number: ${i + 1} -->\n${contenido}`.trimEnd(), notas && `### Notes:\n${notas}`].filter(Boolean).join('\n\n');
  }).join('\n\n');
  return [contenido, definicionesImagenesMarkdown(definiciones, usadas)].filter(Boolean).join('\n\n');
}

export async function aMarkdown(m:typeof MuPDF,p:PeticionMotor,avance:(n:number,total:number)=>void,
                                rasterizarSvg?: RasterizarSvg):Promise<ResultadoMotor> {
  if(!p.archivos.length)throw new Error('Selecciona al menos un documento.');
  const unir=p.opciones['unir']??false;
  if(typeof unir!=='boolean')throw new Error('La opción de unir no es válida.');
  const convertidos:Array<{nombre:string;texto:string;original:number}>=[],adjuntos:EntradaMotor[]=[];
  for(const [i,entrada] of p.archivos.entries()) {
    const ext=entrada.name.split('.').at(-1)?.toLowerCase();let texto='';
    if(ext==='pdf') {
      const doc=await abrirPdf(m,entrada);
      try {
        const paginas = estructuraPdf(m, doc, false, undefined, {
          formatoTablas: true, conservarCasillas: true, conservarEnlaces: true, conservarSaltos: true, conservarBaseNotas: true,
        });
        texto = markdownEstructurado(paginas, { saltoPortada: true }).texto;
      } finally {doc.destroy();}
    } else if(ext==='eml'||ext==='msg') {
      const mail=await leerCorreo(entrada);texto=mail.texto;adjuntos.push(...mail.adjuntos);
    } else if (ext === 'html' || ext === 'htm') {
      texto = await htmlAMarkdown(decodificarHtml(new Uint8Array(await entrada.blob.arrayBuffer())), rasterizarSvg);
    } else if (['txt', 'md', 'json', 'xml', 'csv'].includes(ext ?? '')) {
      texto = textoAMarkdown(new Uint8Array(await entrada.blob.arrayBuffer()), ext!);
    } else if (ext === 'xls' || ext === 'xlsx') {
      const bytes = new Uint8Array(await entrada.blob.arrayBuffer());
      if (ext === 'xlsx') zip(bytes);
      texto = libroAMarkdown(bytes);
    } else if(ext==='epub') {
      texto = await epubMarkdown(new Uint8Array(await entrada.blob.arrayBuffer()), rasterizarSvg);
    } else if(ext==='docx') {
      texto = await docxMarkdown(new Uint8Array(await entrada.blob.arrayBuffer()), rasterizarSvg);
    } else if(ext==='pptx') {
      texto = await pptxMarkdown(new Uint8Array(await entrada.blob.arrayBuffer()), rasterizarSvg);
    } else throw new Error('Este formato no está admitido para convertir a Markdown.');
    texto=(['pdf','docx','pptx'].includes(ext??'')?texto.replace(/\n{3,}/g,'\n\n'):texto).trim();
    if(!texto)throw new Error(`"${entrada.name}" no tiene texto que extraer. Si es un escaneado, usa PDF con OCR.`);
    convertidos.push({nombre:entrada.name,texto,original:entrada.blob.size});avance(i+1,p.archivos.length);
  }
  const salidas=unir&&convertidos.length>1?[{nombre:'documentos.md',texto:unirDocumentosMarkdown(convertidos),original:convertidos.reduce((n,c)=>n+c.original,0)}]:convertidos;
  const archivos=salidas.map(c=>({name:base(c.nombre)+'.md',blob:new Blob([c.texto+'\n'],{type:'text/markdown;charset=utf-8'})}));
  let quedan=1024*1024;
  const vistas_previas=salidas.map((c,i)=>{
    let caracteres = c.texto.length;
    for (const _ of c.texto.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) caracteres--;
    const cabe=caracteres<=quedan;if(cabe)quedan-=caracteres;
    return {nombre:c.nombre,texto:cabe?c.texto:null,caracteres,palabras:c.texto.split(/\s+/).length,original:c.original,markdown:archivos[i].blob.size};
  });
  archivos.push(...adjuntos);
  if(archivos.reduce((n,a)=>n+a.blob.size,0)>250*1024*1024)throw new Error('Los resultados superan 250 MB.');
  return {archivos,datos:{vistas_previas}};
}
