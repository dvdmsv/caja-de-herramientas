import MarkdownIt from 'markdown-it';
import { strToU8, zipSync, type Zippable } from 'fflate';

const MAXIMO_CAPITULO = 150_000;
const TITULO = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const VALLA = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ANCLA_PDF = /^<a id="pdf-dest-\d+-\d+"><\/a>$/;
const DECLARACION = '<?xml version="1.0" encoding="UTF-8"?>';
const lector = new MarkdownIt('commonmark', { html: false, xhtmlOut: true }).enable('table');
lector.block.ruler.before('html_block', 'ancla_pdf', (estado, inicio, _fin, comprobar) => {
  const linea = estado.src.slice(estado.bMarks[inicio] + estado.tShift[inicio], estado.eMarks[inicio]);
  if (!ANCLA_PDF.test(linea)) return false;
  if (!comprobar) {
    estado.line = inicio + 1;
    const token = estado.push('html_block', '', 0);
    token.content = linea + '\n';
    token.map = [inicio, inicio + 1];
  }
  return true;
}, { alt: ['paragraph'] });

const ESTILO = `body { font-family: serif; line-height: 1.5; margin: 0 5%; }
h1, h2, h3, h4 { font-family: sans-serif; line-height: 1.25; page-break-after: avoid; }
h1 { font-size: 1.6em; margin: 1.5em 0 1em; }
p { margin: 0 0 0.8em; text-align: justify; }
img { max-width: 100%; height: auto; display: block; margin: 1em auto; }
table { border-collapse: collapse; margin: 1em 0; font-size: 0.9em; }
th, td { border: 1px solid #999; padding: 0.2em 0.4em; }
pre, code { font-family: monospace; font-size: 0.9em; }
pre { white-space: pre-wrap; }
blockquote { margin: 1em 5%; font-style: italic; }
.portada { text-align: center; margin: 0; padding: 0; }
.portada img { max-height: 95vh; margin: 0 auto; }`;

interface Capitulo { titulo: string; cuerpo: string }

function sinControles(s: string): string {
  return s.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '');
}

function xml(s: string): string {
  return sinControles(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function textoPlano(s: string): string {
  return lector.renderInline(s).replace(/<[^>]+>/g, '').replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ').trim();
}

function actualizarValla(linea: string, abierta: string): string {
  const coincidencia = VALLA.exec(linea);
  if (!coincidencia) return abierta;
  const [, marca, resto] = coincidencia;
  if (abierta) return marca.startsWith(abierta) && !resto.trim() ? '' : abierta;
  return marca.startsWith('`') && resto.includes('`') ? '' : marca;
}

function partir(lineas: string[], niveles: (number | undefined)[], corte: number, inicio: string): Capitulo[] {
  const partes: { titulo: string; lineas: string[] }[] = [{ titulo: inicio, lineas: [] }];
  for (const [i, linea] of lineas.entries()) {
    if (niveles[i] === corte) {
      const previas = partes.at(-1)!.lineas;
      let primeraAncla = previas.length;
      for (let j = previas.length - 1; j >= 0; j--) {
        if (!previas[j].trim()) continue;
        if (!ANCLA_PDF.test(previas[j])) break;
        primeraAncla = j;
      }
      partes.push({ titulo: textoPlano(TITULO.exec(linea)![2]) || inicio, lineas: previas.splice(primeraAncla) });
    }
    partes.at(-1)!.lineas.push(linea);
  }
  return partes.map(({ titulo, lineas }) => ({ titulo, cuerpo: lineas.join('\n').trim() })).filter(p => p.cuerpo);
}

function repartir({ titulo, cuerpo }: Capitulo): Capitulo[] {
  if (cuerpo.length <= MAXIMO_CAPITULO) return [{ titulo, cuerpo }];
  const trozos: Capitulo[] = [];
  let actual: string[] = [], tamano = 0, valla = '';
  for (const parrafo of cuerpo.split('\n\n')) {
    if (tamano > MAXIMO_CAPITULO && !valla && !ANCLA_PDF.test(actual.at(-1) ?? '')) {
      trozos.push({ titulo: trozos.length ? '' : titulo, cuerpo: actual.join('\n\n') });
      actual = [];
      tamano = 0;
    }
    actual.push(parrafo);
    tamano += parrafo.length + 2;
    for (const linea of parrafo.split('\n')) valla = actualizarValla(linea, valla);
  }
  trozos.push({ titulo: trozos.length ? '' : titulo, cuerpo: actual.join('\n\n') });
  return trozos.filter(trozo => trozo.cuerpo.trim());
}

export function capitulosEpub(texto: string, inicio: string): Capitulo[] {
  if (!texto.trim()) return [];
  const lineas = texto.split(/\r?\n/);
  const recuento = new Map<number, number>();
  let valla = '';
  const niveles = lineas.map(linea => {
    valla = actualizarValla(linea, valla);
    const nivel = valla ? undefined : TITULO.exec(linea)?.[1].length;
    if (nivel !== undefined) recuento.set(nivel, (recuento.get(nivel) ?? 0) + 1);
    return nivel;
  });
  if (!recuento.size) return repartir({ titulo: inicio, cuerpo: texto.trim() });

  const orden = [...recuento.keys()].sort((a, b) => a - b);
  const repetidos = orden.filter(nivel => recuento.get(nivel)! > 1);
  const cortes = repetidos.length ? repetidos : orden.slice(0, 1);
  const primera = partir(lineas, niveles, cortes[0], inicio);
  for (const corte of cortes) {
    const partes = corte === cortes[0] ? primera : partir(lineas, niveles, corte, inicio);
    if (partes.every(capitulo => capitulo.cuerpo.length <= MAXIMO_CAPITULO)) return partes;
  }
  return primera.flatMap(repartir);
}

function xhtml(titulo: string, cuerpo: string): string {
  return `${DECLARACION}
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="es" xml:lang="es">
<head><meta charset="UTF-8" /><title>${xml(titulo)}</title><link rel="stylesheet" type="text/css" href="estilo.css" /></head>
<body>${cuerpo}</body></html>`;
}

export function construirEpub(titulo: string, autor: string, capitulos: Capitulo[],
                              imagenes: Record<string, Uint8Array>, portada?: Uint8Array): Uint8Array<ArrayBuffer> {
  const archivos: Zippable = { mimetype: [strToU8('application/epub+zip'), { level: 0 }] };
  archivos['META-INF/container.xml'] = strToU8(`${DECLARACION}
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
</rootfiles></container>`);
  archivos['OEBPS/estilo.css'] = strToU8(ESTILO);
  const manifiesto = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
    '<item id="estilo" href="estilo.css" media-type="text/css" />',
  ];
  const lectura: string[] = [];
  if (portada) {
    archivos['OEBPS/imagenes/portada.jpg'] = portada;
    archivos['OEBPS/portada.xhtml'] = strToU8(xhtml(titulo, `<div class="portada"><img src="imagenes/portada.jpg" alt="${xml(titulo)}" /></div>`));
    manifiesto.push('<item id="portada-imagen" href="imagenes/portada.jpg" media-type="image/jpeg" properties="cover-image" />',
      '<item id="portada" href="portada.xhtml" media-type="application/xhtml+xml" />');
    lectura.push('<itemref idref="portada" linear="yes" />');
  }
  const indice: { titulo: string; href: string }[] = [];
  const capitulosXhtml = capitulos.map((capitulo, i) => ({
    titulo: capitulo.titulo,
    id: `capitulo-${i + 1}`,
    href: `capitulo-${String(i + 1).padStart(3, '0')}.xhtml`,
    cuerpo: lector.render(sinControles(capitulo.cuerpo)),
  }));
  const destinos = new Map<string, string>();
  for (const { href, cuerpo } of capitulosXhtml) {
    for (const [, ancla] of cuerpo.matchAll(/<a id="(pdf-dest-\d+-\d+)"><\/a>/g)) destinos.set(ancla, href);
  }
  for (const { titulo: nombre, id, href, cuerpo } of capitulosXhtml) {
    const enlazado = cuerpo.replace(/href="#(pdf-dest-\d+-\d+)"/g, (original, ancla: string) => {
      const destino = destinos.get(ancla);
      return destino && destino !== href ? `href="${destino}#${ancla}"` : original;
    });
    archivos[`OEBPS/${href}`] = strToU8(xhtml(nombre || titulo, enlazado));
    manifiesto.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml" />`);
    lectura.push(`<itemref idref="${id}" />`);
    if (nombre) indice.push({ titulo: xml(nombre), href });
  }
  Object.entries(imagenes).forEach(([ruta, datos], i) => {
    archivos[`OEBPS/${ruta}`] = datos;
    const tipo = /\.jpe?g$/i.test(ruta) ? 'image/jpeg' : 'image/png';
    manifiesto.push(`<item id="imagen-${i + 1}" href="${xml(ruta)}" media-type="${tipo}" />`);
  });
  const enlaces = indice.map(punto => `<li><a href="${punto.href}">${punto.titulo}</a></li>`);
  archivos['OEBPS/nav.xhtml'] = strToU8(xhtml(titulo, `<nav epub:type="toc" id="toc"><h1>Índice</h1><ol>${enlaces.join('')}</ol></nav>`));
  const identificador = `urn:uuid:${crypto.randomUUID()}`;
  const puntos = indice.map((punto, i) => `<navPoint id="punto-${i + 1}" playOrder="${i + 1}">
<navLabel><text>${punto.titulo}</text></navLabel><content src="${punto.href}" /></navPoint>`);
  archivos['OEBPS/toc.ncx'] = strToU8(`${DECLARACION}
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head>
<meta name="dtb:uid" content="${identificador}" /><meta name="dtb:depth" content="1" />
</head><docTitle><text>${xml(titulo)}</text></docTitle><navMap>${puntos.join('')}</navMap></ncx>`);
  const ahora = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  archivos['OEBPS/content.opf'] = strToU8(`${DECLARACION}
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id-libro" xml:lang="es">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id-libro">${identificador}</dc:identifier>
<dc:title>${xml(titulo)}</dc:title>${autor ? `<dc:creator>${xml(autor)}</dc:creator>` : ''}<dc:language>es</dc:language>
<meta property="dcterms:modified">${ahora}</meta>${portada ? '<meta name="cover" content="portada-imagen" />' : ''}</metadata>
<manifest>${manifiesto.join('')}</manifest><spine toc="ncx">${lectura.join('')}</spine></package>`);
  return zipSync(archivos, { level: 6 });
}
