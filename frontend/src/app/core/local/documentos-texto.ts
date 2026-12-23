import type * as MuPDF from 'mupdf';
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { cuerpoMarkdown, leerMarkdown } from './markdown';
import { estilosMarkdown } from './markdown-estilos';
import { estilosImpresion } from './markdown-impresion';
import { guardarPdf, corregirUnicode, escribirIndice, base } from './pdf';
import { CUOTA_LOCAL } from './catalogo';
import { decodificarHtml } from './codificacion-html';
import { ErrorMotor, type ConsultarEstilosHtml, type ImprimirHtml, type PeticionMotor, type RasterizarSvg, type ResultadoMotor, type VectorizarSvg } from './tipos';
import { base64 } from './transferencia-nativa';
import { cssParaImpresion, estiloParaImpresion, fondosParaMuPdf, leerCssDatos, medioDeImpresion } from './html-impresion';
import { adaptarSvgHtml } from './html-svg';
import { VectoresSvgHtml } from './html-svg-pdf';
import { adaptarPresentacionHtml } from './html-presentacion';
import { prepararEstilosHtml } from './html-estilos';
import { FondosHtmlPdf } from './html-fondos';
import { paginarTablasHtml } from './html-tablas';
import { registrarTablasEspaciadas, serializarConEspaciado, type TablaConEspaciado } from './html-espaciado-tablas';
import { prepararPaginacionDeBloques } from './html-bloques';
import { prepararPaginacionDeParrafos } from './html-parrafos';
import { prepararMargenesHtml } from './html-margenes';
import { anclarCadenasHtml, asignacionesPorPagina, vincularCadenasConFlotantes } from './html-cadenas';
import { prepararCadenasDeTablas } from './html-cadenas-tabla';
import { prepararPaginacionDeFlotantes } from './html-flotantes';
import { extraerElementosMargen, prepararElementosMargen } from './html-elementos-margen';
import { paginasNombradasHtml } from './html-paginas';
import { PROHIBIDAS_AL_IMPRIMIR, prepararImpresion, rematarImpreso } from './html-impreso';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];
type EnlaceHtml = { caja: MuPDF.Rect; uri: string; externo: boolean };
const prohibidas=new Set(['script','iframe','object','embed','base','link','form','input','button','textarea']);

function hojaIncrustada(nodo: DefaultTreeAdapterMap['element']): DefaultTreeAdapterMap['element'] | undefined {
  const attr = (nombre: string) => nodo.attrs.find(a => a.name === nombre)?.value;
  const relacion = attr('rel')?.toLowerCase().split(/\s+/) ?? [];
  if (!relacion.includes('stylesheet') || relacion.some(r => r === 'attachment' || r === 'alternate') || attr('disabled') !== undefined) return;
  if (!medioDeImpresion(attr('media') ?? '')) return;
  const css = leerCssDatos(attr('href') ?? '');
  if (css === undefined) return;
  const hoja = defaultTreeAdapter.createElement('style', nodo.namespaceURI, []);
  // El CSS vuelve a serializarse como texto de una etiqueta style.
  defaultTreeAdapter.insertText(hoja, css.replace(/<\/style/gi, c => '\\3c ' + c.slice(1)));
  return hoja;
}

function arbolSaneado(html: string, titulos?: Set<string>, imprimir = false, quitar = prohibidas) {
  const paraWebView = quitar !== prohibidas;
  // Sin JavaScript, el contenido de <noscript> se ve: tiene que sanearse como lo demás.
  const tree = parse(html, { scriptingEnabled: !paraWebView });
  const prefijo = titulos ? `titulo-${crypto.randomUUID()}-` : '';
  const visitar=(n:Nodo):void=>{
    if('childNodes' in n) {
      n.childNodes = n.childNodes.flatMap<DefaultTreeAdapterMap['childNode']>(hijo => {
        if (!('tagName' in hijo)) return [hijo];
        const elemento = hijo.tagName === 'link' ? hojaIncrustada(hijo) : hijo;
        if (!elemento || quitar.has(elemento.tagName)) return [];
        if (imprimir && elemento.tagName === 'img' && !elemento.attrs.some(a => a.name === 'src' && /^\s*data:image\//i.test(a.value))) {
          // Una imagen que no está dentro del documento no se pide: queda su texto alternativo.
          const alternativo = elemento.attrs.find(a => a.name === 'alt')?.value;
          return alternativo ? [{ nodeName: '#text', value: alternativo, parentNode: hijo.parentNode }] : [];
        }
        // El WebView resuelve él mismo `@media`, y con el CSS tal y como venía.
        if (imprimir && !paraWebView && elemento.tagName === 'style') {
          const media = elemento.attrs.find(a => a.name === 'media')?.value ?? '';
          const tipo = elemento.attrs.find(a => a.name === 'type')?.value ?? 'text/css';
          if (!medioDeImpresion(media) || tipo.split(';')[0].trim() !== 'text/css') return [];
          for (const nodo of elemento.childNodes) {
            if (defaultTreeAdapter.isTextNode(nodo)) {
              // El resultado se serializa como texto crudo de <style>.
              nodo.value = cssParaImpresion(nodo.value).replace(/<\/style/gi, c => '\\3c ' + c.slice(1));
            }
          }
        }
        return [elemento];
      });
      for(const child of n.childNodes)visitar(child);
    }
    if('tagName' in n) {
      if (imprimir && !paraWebView) {
        const estilo = n.attrs.find(a => a.name === 'style');
        if (estilo) estilo.value = estiloParaImpresion(estilo.value);
      }
      if (titulos && n.tagName === 'h1') {
        const id = n.attrs.find(a => a.name === 'id')?.value || `${prefijo}${titulos.size}`;
        n.attrs = n.attrs.filter(a => a.name !== 'id');
        n.attrs.push({ name: 'id', value: id });
        titulos.add(`#${id}`);
      }
      n.attrs=n.attrs.filter(a=>{
        const name=a.name.toLowerCase(),value=a.value.replace(/[\x00-\x20\x7f]/g,'');
        if(name.startsWith('on')||name==='srcdoc'||name==='srcset'||name==='http-equiv')return false;
        if(['href','src','poster','data'].includes(name)) {
          if(value.startsWith('#')||/^data:image\//i.test(value))return true;
          return n.tagName==='a'&&name==='href'&&/^(https?:|mailto:|tel:)/i.test(value);
        }
        return true;
      });
    }
  };
  visitar(tree);
  return tree;
}

export function sanearHtml(html: string, titulos?: Set<string>): string {
  return serialize(arbolSaneado(html, titulos));
}

/** MuPDF acepta PNG en un documento HTML. El WebView decodifica los WebP incrustados. */
async function adaptarWebp(arbol: Nodo, longitud: number): Promise<void> {
  const cabecera = /^data:image\/webp;base64,/i;
  const imagenes = new Map<string, DefaultTreeAdapterMap['element']['attrs']>();
  const pendientes = [arbol];
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if ('childNodes' in nodo) for (const hijo of nodo.childNodes) pendientes.push(hijo);
    if (!('tagName' in nodo) || nodo.tagName !== 'img') continue;
    const src = nodo.attrs.find(a => a.name === 'src' && cabecera.test(a.value.trim()));
    if (!src) continue;
    const url = src.value.trim();
    const atributos = imagenes.get(url) ?? [];
    atributos.push(src);
    imagenes.set(url, atributos);
  }
  if (!imagenes.size) return;
  const { lienzo, liberarLienzo } = await import('./imagenes');
  for (const [url, atributos] of imagenes) {
    try {
      const datos = Uint8Array.from(atob(url.replace(cabecera, '')), c => c.charCodeAt(0));
      if (String.fromCharCode(...datos.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...datos.subarray(8, 12)) !== 'WEBP') continue;
      const canvas = await lienzo(new Blob([datos], { type: 'image/webp' }));
      let png: string;
      try { png = 'data:image/png;base64,' + await base64(await canvas.convertToBlob({ type: 'image/png' })); }
      finally { liberarLienzo(canvas); }
      longitud += (png.length - url.length) * atributos.length;
      if (longitud > CUOTA_LOCAL) throw new ErrorMotor(413, 'Las imágenes del documento superan el límite de almacenamiento.');
      for (const atributo of atributos) atributo.value = png;
    } catch (error) {
      if (error instanceof ErrorMotor && error.estado === 413) throw error;
    }
  }
}

const PALABRA_LARGA = 30;

/** Una dirección web larga se sale de su celda si no se puede partir. */
function partirPalabrasLargas(nodo: DefaultTreeAdapterMap['node']): void {
  if ('tagName' in nodo && ['td', 'th'].includes(nodo.tagName)) {
    const textos: string[] = [];
    const leer = (hijo: DefaultTreeAdapterMap['node']): void => {
      if ('value' in hijo) textos.push(hijo.value);
      if ('childNodes' in hijo) hijo.childNodes.forEach(leer);
    };
    leer(nodo);
    if (textos.join('').split(/\s+/).some(palabra => palabra.length > PALABRA_LARGA)) {
      const estilo = nodo.attrs.find(atributo => atributo.name === 'style');
      if (estilo) estilo.value += ';overflow-wrap:break-word';
      else nodo.attrs.push({ name: 'style', value: 'overflow-wrap:break-word' });
    }
    return;
  }
  if ('childNodes' in nodo) nodo.childNodes.forEach(partirPalabrasLargas);
}

/** Contenido de `string(titulo)` con la política de primera asignación de la página. */
function titulosDelPie(indice: NonNullable<ReturnType<MuPDF.Document['loadOutline']>>, marcas: Set<string>): Map<number, string[]> {
  const titulos = new Map<number, string[]>();
  const visitar = (puntos: typeof indice) => {
    for (const { page, uri, title, down } of puntos) {
      if (page !== undefined && uri && title && marcas.has(uri)) {
        const enPagina = titulos.get(page) ?? [];
        enPagina.push(title);
        titulos.set(page, enPagina);
      }
      if (down) visitar(down);
    }
  };
  visitar(indice);
  return titulos;
}

function dibujarPie(m: typeof MuPDF, dispositivo: MuPDF.Device, caja: MuPDF.Rect, titulo: string, numero: string,
                   familia: string, margen: number, tamano: number): void {
  const texto = titulo.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const letra = familia === 'serif' ? 'serif' : 'sans-serif';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { margin: 0; }
    html, body { margin: 0; padding: 0; font: ${tamano}pt ${letra}; line-height: 1.1; color: #7b8590; }
    table { width: 100%; table-layout: fixed; border-spacing: 0; }
    td { padding: 0; white-space: nowrap; vertical-align: top; }
    </style></head><body><table><tr><td style="width:75%">${texto}</td>
    <td style="width:25%;text-align:right">${numero}</td></tr></table></body></html>`;
  const pie = m.Document.openDocument(new TextEncoder().encode(html), 'text/html');
  try {
    const [x0, , x1, y1] = caja;
    const puntosPorMm = 72 / 25.4, sangria = margen * puntosPorMm;
    pie.layout(x1 - x0 - 2 * sangria, tamano * 2.5, tamano);
    const pagina = pie.loadPage(0);
    try { pagina.run(dispositivo, m.Matrix.translate(x0 + sangria, y1 - (margen + 4) * puntosPorMm / 2 - tamano / 2)); }
    finally { pagina.destroy(); }
  } finally { pie.destroy(); }
}

export async function convertirTexto(m: typeof MuPDF, p: PeticionMotor, avance: (hechos: number, total: number) => void,
                                    puentes: { rasterizar?: RasterizarSvg; vectorizar?: VectorizarSvg;
                                      estilos?: ConsultarEstilosHtml; imprimir?: ImprimirHtml } = {}): Promise<ResultadoMotor> {
  const markdown=p.slug==='markdown-a-pdf',o=p.opciones;
  const entero=(k:string,d:number,min:number,max:number)=>{
    const n=Number(o[k]??d);if(!Number.isInteger(n)||n<min||n>max)throw new Error(`El valor de ${k} no es válido.`);return n;
  };
  const pagina=String(o['pagina']??'a4'),orientacion=String(o['orientacion']??'vertical');
  if(!['a4','carta'].includes(pagina)||!['vertical','horizontal'].includes(orientacion))throw new Error('El tamaño u orientación de página no son válidos.');
  let [ancho,alto]=pagina==='a4'?[210,297]:[215.9,279.4];if(orientacion==='horizontal')[ancho,alto]=[alto,ancho];
  const margen=entero('margen',markdown?20:15,markdown?10:0,40),cuerpo=entero('cuerpo',11,8,16);
  const anchoPt = ancho * 72 / 25.4, altoPt = alto * 72 / 25.4, margenPt = margen * 72 / 25.4;
  const margenInferior = markdown ? margen + 4 : margen;
  const tamanoPie = Math.max(7, Math.round(cuerpo * 7.2) / 10);
  const familia=String(o['familia']??'sans'),acento=String(o['acento']??'azul');
  if(markdown&&(!['sans','serif'].includes(familia)||!Object.hasOwn(estilosMarkdown.COLORES_ACENTO,acento)))throw new Error('La fuente o el acento no son válidos.');
  if(!p.archivos.length)throw new Error('Selecciona un archivo de texto.');
  const archivos=[];let bytes=0;
  for(const [i,entrada] of p.archivos.entries()) {
    if(!(markdown?/\.md$/i:/\.html?$/i).test(entrada.name))throw new Error(markdown?'Selecciona un archivo Markdown (.md).':'Selecciona un archivo HTML.');
    const texto=markdown ? await leerMarkdown(entrada) : decodificarHtml(new Uint8Array(await entrada.blob.arrayBuffer()));
    if (!texto.trim()) throw new ErrorMotor(422, `"${entrada.name}" está vacío: no hay nada que convertir.`);
    let css=`@page {margin:${margen}mm} body {margin:0;}`;
    if(markdown) {
      const color=estilosMarkdown.COLORES_ACENTO[acento as keyof typeof estilosMarkdown.COLORES_ACENTO];
      const valores:Record<string,string|number>={ancho,alto,margen,margen_inferior:margenInferior,familia:familia==='serif'?'serif':'sans-serif',mono:'monospace',cuerpo,pie:tamanoPie,acento:color.base,acento_oscuro:color.oscuro,acento_tenue:color.tenue};
      css=estilosImpresion.replace(/\{([a-z_]+)\}/g,(_,k)=>String(valores[k])).replaceAll('{{','{').replaceAll('}}','}');
      // MuPDF no compone cajas de margen CSS. El pie se añade al PDF al terminar.
      css = css.replace(/@bottom-(?:left|right)\s*\{[^}]*\}/g, '').replace(/string-set:\s*titulo content\(\);/g, '')
        .replace(/break-after:\s*page/g, 'page-break-after:always')
        // Tampoco sitúa cajas en línea: la casilla de una tarea va como carácter.
        .replace(/\.casilla(?:\.marcada)?\s*\{[^}]*\}/g, '')
        + `.casilla{color:#8a949e;font-size:1.15em}.casilla.marcada{color:${color.base}}ul ul ul{list-style-type:disc}`
        // MuPDF no entiende el margen automático de una tabla, y para encajar las
        // columnas partiría cualquier palabra: sólo se lo permiten las celdas que lo necesitan.
        + 'td,th{overflow-wrap:normal}table.cuadro{width:100%;margin-left:55%}';
      css = fondosParaMuPdf(css);
    }
    const marcas = new Set<string>();
    let contenido = texto;
    if (markdown) {
      const { html: maquetado, estilosCodigo } = await cuerpoMarkdown(texto, o['saltos'] !== false, true);
      const html = maquetado.replace(/<span class="casilla( marcada)?"><\/span>/g, (_todo, marcada = '') =>
        `<span class="casilla${marcada}">${marcada ? '☑' : '☐'} </span>`);
      css += estilosCodigo;
      contenido = `<html><head><meta charset="utf-8"></head><body>${html}</body></html>`;
    }
    if (contenido.length > CUOTA_LOCAL) {
      throw new ErrorMotor(413, 'El documento maquetado supera el límite de almacenamiento.');
    }
    if (!markdown && puentes.imprimir) {
      const preparado = prepararImpresion(arbolSaneado(contenido, undefined, true, PROHIBIDAS_AL_IMPRIMIR), ancho, alto, margen);
      const pdf = preparado.mejorMuPdf ? null : await puentes.imprimir(preparado.html, ancho, alto);
      if (pdf) {
        const doc = new m.PDFDocument(pdf);
        try {
          if (doc.countPages() > 1000) throw new ErrorMotor(413, `"${entrada.name}" pasa de 1000 páginas convertido. Pártelo en varios archivos.`);
          rematarImpreso(doc, preparado);
          const blob = guardarPdf(doc);
          bytes += blob.size;
          if (bytes > CUOTA_LOCAL) throw new Error('Los resultados superan 250 MB.');
          archivos.push({ name: base(entrada.name) + '.pdf', blob });
        } finally { doc.destroy(); }
        avance(i + 1, p.archivos.length);
        continue;
      }
    }
    const arbol = arbolSaneado(contenido, markdown ? marcas : undefined, true);
    if (markdown) partirPalabrasLargas(arbol);
    const pintarMargenes = markdown ? undefined : prepararMargenesHtml(arbol);
    const fondos = new FondosHtmlPdf(m);
    const graficos = new VectoresSvgHtml(m);
    const buffer = new m.Buffer();
    let tablasEspaciadas: WeakMap<Elemento, TablaConEspaciado> | undefined;
    const abrir = (altura: number) => {
      const fuente = tablasEspaciadas ? serializarConEspaciado(arbol, tablasEspaciadas) : serialize(arbol);
      const datos = new TextEncoder().encode(fuente);
      if (datos.byteLength > CUOTA_LOCAL) {
        throw new ErrorMotor(413, 'El documento maquetado supera el límite de almacenamiento.');
      }
      const documento = m.Document.openDocument(datos, 'text/html');
      try {
        documento.style(true, css);
        documento.layout(anchoPt, altura, cuerpo);
        return documento;
      } catch (error) {
        documento.destroy();
        throw error;
      }
    };
    let source: MuPDF.Document | undefined;
    try {
      const pistas = adaptarPresentacionHtml(arbol);
      const estilos = puentes.estilos
        ? await prepararEstilosHtml(arbol, puentes.estilos, (anchoPt - 2 * margenPt) / 0.75, pistas, markdown ? css : undefined) : undefined;
      const elementosMargen = estilos?.elementosMargen.length
        ? prepararElementosMargen(estilos.elementos, estilos.elementosMargen) : [];
      if (estilos) await fondos.preparar(estilos.elementos, estilos.fondos, puentes.rasterizar);
      const svg = new Map(estilos?.svg.map(muestra => [estilos.elementos[muestra.indice], muestra]));
      const indicesSvg = estilos?.flotantes.length
        ? new Map(estilos.elementos.flatMap((elemento, i) => ['img', 'svg'].includes(elemento.tagName) ? [[elemento, i] as const] : []))
        : undefined;
      const longitud = puentes.rasterizar || puentes.vectorizar
        ? await adaptarSvgHtml(arbol, contenido.length, graficos, svg, puentes, (anterior, reemplazo) => {
          const indice = indicesSvg?.get(anterior);
          if (estilos && indice !== undefined) estilos.elementos[indice] = reemplazo;
        }) : contenido.length;
      await adaptarWebp(arbol, longitud);
      const anclas = pintarMargenes && estilos?.cadenas.length ? anclarCadenasHtml(estilos.elementos, estilos.cadenas) : undefined;
      const cadenasDeTablas = anclas && estilos?.tablas.length
        ? prepararCadenasDeTablas(anclas, estilos.tablas, estilos.elementos) : undefined;
      const anclasMargen = extraerElementosMargen(elementosMargen);
      if (estilos) {
        tablasEspaciadas = registrarTablasEspaciadas(estilos.tablas, estilos.elementos);
        const flotantes = estilos.flotantes.length
          ? prepararPaginacionDeFlotantes(arbol, estilos.elementos, estilos.flotantes, !!anclas,
            { abrir, alto: altoPt, margen: margenPt }) : undefined;
        const raicesFlotantes = flotantes && new Set(estilos.flotantes.map(flujo => estilos.elementos[flujo.indice]));
        const bloques = estilos.bloques.length
          ? prepararPaginacionDeBloques(arbol, estilos.elementos, estilos.bloques, abrir, altoPt, margenPt, raicesFlotantes) : undefined;
        const parrafos = estilos.parrafos.length
          ? prepararPaginacionDeParrafos(arbol, estilos.elementos, estilos.parrafos, abrir, altoPt, margenPt) : undefined;
        const antesDe = (limite?: Elemento) => {
          const movidos = bloques?.hasta(limite, parrafos?.hasta) ?? false;
          return (parrafos?.hasta(limite) ?? false) || movidos;
        };
        const hasta = (tabla?: Elemento) => {
          const bandas = flotantes?.hasta(tabla, antesDe) ?? false;
          return antesDe(tabla) || bandas;
        };
        try {
          if (estilos.tablas.length) {
            paginarTablasHtml(m, estilos.tablas, estilos.elementos, abrir, altoPt, margenPt, hasta, tablasEspaciadas, margenInferior * 72 / 25.4);
          }
          hasta();
          if (anclas && flotantes?.orden.size) vincularCadenasConFlotantes(anclas, flotantes.orden);
        } finally {
          parrafos?.destruir();
          bloques?.destruir();
        }
      }
      const destinosCadenas = cadenasDeTablas?.(arbol) ?? anclas;
      fondos.ajustarFragmentos(arbol);
      source = abrir(altoPt);
      const total=source.countPages();
      if (!total) throw new ErrorMotor(422, 'El documento no contiene páginas para exportar.');
      if (total > 1000) {
        throw new ErrorMotor(413, `"${entrada.name}" pasa de 1000 páginas. Pártelo en varios archivos o reduce el cuerpo de letra.`);
      }
      const cadenas = destinosCadenas ? asignacionesPorPagina(source, destinosCadenas) : undefined;
      const fragmentos = anclasMargen.length ? asignacionesPorPagina(source, anclasMargen) : undefined;
      const paginasNombradas = estilos?.paginas.length
        ? paginasNombradasHtml(source, estilos.paginas, total, altoPt - 2 * margenPt) : undefined;
      const indice = source.loadOutline() ?? [];
      const titulos = titulosDelPie(indice, marcas);
      const enlacesMargen = new Map<number, EnlaceHtml[]>();
      let ultimoTitulo = '';
      const writer=new m.DocumentWriter(buffer,'pdf','compress');
      try {
        for(let n=0;n<total;n++) {
          const page=source.loadPage(n);
          try {
            const caja = page.getBounds(), dispositivo = writer.beginPage(caja);
            try {
              fondos.pintar(page, dispositivo, margenPt, total > 1, graficos, m.Matrix.identity, altoPt - margenInferior * 72 / 25.4);
              pintarMargenes?.(m, dispositivo, page, caja, margenPt, n + 1, total,
                (fragmento, matriz) => {
                  fondos.pintar(fragmento, dispositivo, 0, false, graficos, matriz);
                  for (const enlace of fragmento.getLinks()) {
                    try {
                      const enlaces = enlacesMargen.get(n) ?? [];
                      enlaces.push({ caja: m.Rect.transform(enlace.getBounds(), matriz), uri: enlace.getURI(), externo: enlace.isExternal() });
                      enlacesMargen.set(n, enlaces);
                    } finally { enlace.destroy(); }
                  }
                },
                cadenas?.(page, margenPt, n), fragmentos?.(page, margenPt, n), paginasNombradas?.[n]);
              if (markdown) {
                const enPagina = titulos.get(n);
                dibujarPie(m, dispositivo, caja, enPagina?.[0] ?? ultimoTitulo,
                  `Página ${n + 1} de ${total}`, familia, margen, tamanoPie);
                ultimoTitulo = enPagina?.at(-1) ?? ultimoTitulo;
              }
            } finally { dispositivo.destroy(); }
            writer.endPage();
          }
          finally{page.destroy();}
          if(buffer.length>CUOTA_LOCAL)throw new Error('El PDF supera 250 MB.');
          avance(n+1,total);
        }
        writer.close();
      } finally{writer.destroy();}
      const doc=new m.PDFDocument(buffer);
      try {
        corregirUnicode(doc);
        escribirIndice(doc,indice);
        const maquetado = source;
        const agregarEnlace = (destino: MuPDF.PDFPage, enlace: EnlaceHtml) => {
          // Los destinos vacíos en línea pueden producir anotaciones sin superficie.
          if (m.Rect.isEmpty(enlace.caja)) return;
          let target = enlace.uri;
          if (!enlace.externo) {
            const ancla = maquetado.resolveLinkDestination(enlace.uri);
            if (ancla.page < 0 || ancla.page >= total) return;
            target = `#page=${ancla.page + 1}`;
            if (Number.isFinite(ancla.y)) {
              // El destino HTML se mide desde la zona de contenido. En el PDF incluye el margen.
              const x = Number.isFinite(ancla.x) ? Math.max(0, Math.min(anchoPt, ancla.x + margenPt)) : ancla.x;
              const y = Math.max(0, Math.min(altoPt, ancla.y + margenPt));
              target = doc.formatLinkURI({ ...ancla, x, y });
            }
          } else if (!/^(https?:|mailto:|tel:)/i.test(target)) return;
          destino.createLink(enlace.caja, target).destroy();
        };
        for(let n=0;n<total;n++) {
          const original=source.loadPage(n),destino=doc.loadPage(n);
          try {
            for(const link of original.getLinks()) {
              try {
                agregarEnlace(destino, { caja: link.getBounds(), uri: link.getURI(), externo: link.isExternal() });
              } finally{link.destroy();}
            }
            for (const enlace of enlacesMargen.get(n) ?? []) agregarEnlace(destino, enlace);
          } finally{original.destroy();destino.destroy();}
        }
        doc.subsetFonts();
        const blob=guardarPdf(doc);bytes+=blob.size;if(bytes>CUOTA_LOCAL)throw new Error('Los resultados superan 250 MB.');
        archivos.push({name:base(entrada.name)+'.pdf',blob});
      } finally{doc.destroy();}
    } finally { source?.destroy(); buffer.destroy(); fondos.destruir(); graficos.destruir(); }
    avance(i+1,p.archivos.length);
  }
  return {archivos};
}
