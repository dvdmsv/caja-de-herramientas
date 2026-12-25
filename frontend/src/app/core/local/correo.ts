import PostalMime, { type Address } from 'postal-mime';
import MsgReader, { type FieldsData } from '@kenjiuno/msgreader';
import type * as MuPDF from 'mupdf';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor, type EntradaMotor } from './tipos';
import { convertirTexto } from './documentos-texto';
import { decodificarHtml } from './codificacion-html';
import { htmlAMarkdown } from './epub-a-markdown';
import { bytesBase64 } from './transferencia-nativa';
import { escaparMarkdown } from './estructura-pdf';
import { nombreSeguro } from './almacen';
import { base } from './pdf';
import { CUOTA_LOCAL } from './catalogo';

const MESES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ZONAS: Record<string, string> = { ut: '+0000', utc: '+0000', gmt: '+0000', z: '+0000',
  est: '-0500', edt: '-0400', cst: '-0600', cdt: '-0500', mst: '-0700', mdt: '-0600', pst: '-0800', pdt: '-0700' };
const EXTENSIONES: Record<string, string> = {
  'application/pdf': '.pdf', 'application/json': '.json', 'application/zip': '.zip',
  'application/xml': '.xml', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif',
  'image/webp': '.webp', 'image/svg+xml': '.svg', 'image/tiff': '.tiff',
  'text/plain': '.txt', 'text/html': '.html', 'text/csv': '.csv', 'text/calendar': '.ics',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'message/delivery-status': '.txt',
};

interface Mensaje {
  asunto: string;
  de: string;
  para: string;
  cc: string;
  fecha: string;
  cuerpo: string;
  adjuntos: EntradaMotor[];
}

const normalizar = (valor = '') => valor.trim().replace(/\s+/g, ' ');
const dos = (valor: number) => String(valor).padStart(2, '0');

function fechaEml(valor: string): string {
  const limpia = normalizar(valor.replace(/\([^()]*\)/g, ' '));
  const partes = /^(?:[a-z]{3},? )?(\d{1,2}) ([a-z]{3}) (\d{2,4}) (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ([+-]\d{4}|[a-z]{1,3}))?$/i.exec(limpia);
  if (!partes) return valor;
  const dia = Number(partes[1]), mes = MESES.indexOf(partes[2].toLowerCase());
  let anio = Number(partes[3]);
  if (partes[3].length === 2) anio += anio > 68 ? 1900 : 2000;
  const hora = Number(partes[4]), minuto = Number(partes[5]), segundo = Number(partes[6] ?? 0);
  const zona = partes[7]?.toLowerCase() ?? '';
  const desplazamiento = /^[+-]\d{4}$/.test(zona) && zona !== '-0000' ? zona : ZONAS[zona];
  const fecha = new Date(Date.UTC(anio, mes, dia));
  if (mes < 0 || fecha.getUTCDate() !== dia || hora > 23 || minuto > 59 || segundo > 59
      || (desplazamiento && Number(desplazamiento.slice(1, 3)) * 60 + Number(desplazamiento.slice(3)) >= 1440)) return valor;
  return `${dos(dia)}/${dos(mes + 1)}/${anio} ${dos(hora)}:${dos(minuto)}${desplazamiento ? ` (${desplazamiento})` : ''}`;
}

function fechaMsg(valor = ''): string {
  if (!valor) return '';
  const fecha = new Date(valor);
  if (!Number.isFinite(fecha.getTime())) return valor;
  return `${dos(fecha.getUTCDate())}/${dos(fecha.getUTCMonth() + 1)}/${fecha.getUTCFullYear()} ${dos(fecha.getUTCHours())}:${dos(fecha.getUTCMinutes())} (+0000)`;
}

function buzon(nombre = '', correo = ''): string {
  if (correo.startsWith('/')) correo = '';
  return normalizar(nombre && correo && nombre !== correo ? `${nombre} <${correo}>` : nombre || correo);
}

/** «Pérez, Ana» necesita comillas, o la coma se confunde con la que separa a dos personas. */
const entreComillas = (nombre: string) => /[()<>@,:;".[\]\\]/.test(nombre) ? `"${nombre.replace(/["\\]/g, '\\$&')}"` : nombre;

function direccion(a: Address): string {
  if (!a.group) return buzon(a.address ? entreComillas(a.name) : a.name, a.address);
  const integrantes = a.group.map(direccion).join(', ');
  return `${entreComillas(a.name)}:${integrantes ? ' ' + integrantes : ''};`;
}

function anadirAdjunto(adjuntos: EntradaMotor[], usados: Set<string>, nombre: string | null, tipo: string, datos: BlobPart): void {
  const seguro = nombreSeguro((nombre ?? '').split(/[\\/]/).at(-1)?.replace(/^\.+|\.+$/g, '') ?? '');
  const inicial = seguro === 'archivo' ? `adjunto-${adjuntos.length + 1}${EXTENSIONES[tipo] ?? '.bin'}` : seguro;
  const punto = inicial.lastIndexOf('.');
  const extension = punto > 0 ? inicial.slice(punto) : '';
  const nombreRaiz = punto > 0 ? inicial.slice(0, punto) : inicial;
  const raiz = [...nombreRaiz].slice(0, Math.max(1, 120 - [...extension].length)).join('');
  let candidato = raiz + extension, siguiente = 2;
  while (usados.has(candidato.toLowerCase())) candidato = `${raiz}-${siguiente++}${extension}`;
  usados.add(candidato.toLowerCase());
  adjuntos.push({ name: candidato, blob: new Blob([datos], { type: tipo }) });
}

const PALABRAS_SEGUIDAS = /=\?([^?\s]+)\?([bq])\?[^?\s]*\?=(?:[ \t\r\n]+=\?\1\?\2\?[^?\s]*\?=)+/gi;

/**
 * Funde las palabras codificadas seguidas de la cabecera. Hay programas que
 * reparten una letra entre dos, y por separado ninguna se puede descifrar.
 */
function unirPalabras(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  const fin = bytes.findIndex((byte, i) => byte === 10 && (bytes[i + 1] === 10 || (bytes[i + 1] === 13 && bytes[i + 2] === 10)));
  const cabecera = Array.from(bytes.subarray(0, fin < 0 ? bytes.length : fin), byte => String.fromCharCode(byte)).join('');
  const unida = cabecera.replace(PALABRAS_SEGUIDAS, (todo, juego: string, tipo: string) => {
    const cargas = [...todo.matchAll(/=\?[^?\s]+\?[bq]\?([^?\s]*)\?=/gi)].map(([, carga]) => carga);
    try { return `=?${juego}?${tipo}?${/b/i.test(tipo) ? btoa(cargas.map(carga => atob(carga)).join('')) : cargas.join('')}?=`; }
    catch { return todo; }
  });
  if (unida === cabecera || fin < 0) return bytes;
  const nueva = new Uint8Array(unida.length + bytes.length - fin);
  nueva.set(Uint8Array.from(unida, c => c.charCodeAt(0)));
  nueva.set(bytes.subarray(fin), unida.length);
  return nueva;
}

/** Un texto declarado como ASCII que trae tildes en UTF-8 se leería como Windows-1252. */
function declararUtf8(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (!bytes.some(byte => byte > 127)) return bytes;
  let texto: string;
  try { texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return bytes; }
  const declarado = texto.replace(/(\n(?:content-type:[^\n]*|[ \t][^\n]*)charset\s*=\s*"?)us-ascii/gi, '$1utf-8');
  return declarado === texto ? bytes : new TextEncoder().encode(declarado);
}

async function leerEml(original: ArrayBuffer): Promise<Mensaje> {
  const bytes = declararUtf8(unirPalabras(new Uint8Array(original)));
  const mail = await PostalMime.parse(bytes, { forceRfc822Attachments: true });
  const adjuntos: EntradaMotor[] = [], usados = new Set<string>();
  const leido: Mensaje = { asunto: normalizar(mail.subject), de: mail.from ? direccion(mail.from) : '',
    para: (mail.to ?? []).map(direccion).join(', '), cc: (mail.cc ?? []).map(direccion).join(', '),
    fecha: fechaEml(normalizar(mail.headers.find(h => h.key === 'date')?.value)),
    cuerpo: (mail.html ? await htmlAMarkdown(mail.html) : mail.text ?? '').trim(), adjuntos };
  for (const adjunto of mail.attachments) {
    // PostalMime cierra los textos con un salto que el adjunto no traía.
    const datos = typeof adjunto.content === 'string' ? new TextEncoder().encode(adjunto.content.replace(/\r?\n$/, '')) : new Uint8Array(adjunto.content);
    let nombre = adjunto.filename;
    if (!nombre && adjunto.mimeType === 'message/rfc822') {
      let asunto = '';
      try { asunto = normalizar((await PostalMime.parse(datos, { forceRfc822Attachments: true })).subject); }
      catch { /* El mensaje adjunto puede conservarse aunque su asunto no sea legible. */ }
      nombre = `${asunto || 'correo'}.eml`;
    }
    anadirAdjunto(adjuntos, usados, nombre, adjunto.mimeType, new Uint8Array(datos));
  }
  return leido;
}

/** La etiqueta de `TextDecoder` de una página de códigos de Windows; `iconv-lite` entiende las mismas. */
function etiquetaDePagina(pagina?: number): string {
  if (!pagina) return 'windows-1252';
  const conocidas: Record<number, string> = { 65001: 'utf-8', 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5',
    20866: 'koi8-r', 21866: 'koi8-u', 20932: 'euc-jp', 51932: 'euc-jp', 51949: 'euc-kr', 54936: 'gb18030' };
  if (conocidas[pagina]) return conocidas[pagina];
  if (pagina >= 1250 && pagina <= 1258) return `windows-${pagina}`;
  return pagina > 28591 && pagina <= 28606 ? `iso-8859-${pagina - 28590}` : 'windows-1252';
}

const propiedad = (campos: FieldsData, numero: string): string => {
  const valor = (campos.rawProps?.find(prop => prop.propertyTag === `${numero}001f`)
    ?? campos.rawProps?.find(prop => prop.propertyTag === `${numero}001e`))?.value;
  return typeof valor === 'string' ? valor : '';
};

const EXTENSION_A_TIPO = new Map(Object.entries(EXTENSIONES).reverse().map(([tipo, extension]) => [extension, tipo]));

/** El tipo que declare el adjunto o, si no dice nada, el de su extensión. */
function tipoDeAdjunto(nombre: string, declarado = ''): string {
  return declarado || (EXTENSION_A_TIPO.get(/\.[^.]+$/.exec(nombre)?.[0].toLowerCase() ?? '') ?? 'application/octet-stream');
}

/** Un `.eml` a partir de lo leído. `api/correo.py` escribe lo mismo, byte a byte. */
async function aEml(correo: Mensaje, cuerpo: CuerpoOriginal): Promise<Uint8Array<ArrayBuffer>> {
  const utf8 = new TextEncoder();
  const codificada = (texto: string) => /^[\x00-\x7f]*$/.test(texto) ? texto : `=?utf-8?B?${bytesBase64(utf8.encode(texto))}?=`;
  const direcciones = (texto: string) => texto.split(', ').map(parte => {
    const partes = /^(.*) <([^<>]+)>$/.exec(parte);
    return partes ? `${codificada(partes[1])} <${partes[2]}>` : codificada(parte);
  }).join(', ');
  const enLineas = (datos: Uint8Array) => bytesBase64(datos).replace(/.{76}(?=.)/g, '$&\r\n');
  const datos = await Promise.all(correo.adjuntos.map(async adjunto => new Uint8Array(await adjunto.blob.arrayBuffer())));
  let frontera = '=_mensaje_incrustado';
  while (datos.some(bytes => new TextDecoder('latin1').decode(bytes).includes(frontera))) frontera += '_';
  const cabeceras = [['From', direcciones(correo.de)], ['To', direcciones(correo.para)], ['Cc', direcciones(correo.cc)],
    ['Subject', codificada(correo.asunto)], ['Date', cuerpo.cuando ? new Date(cuerpo.cuando).toUTCString().replace('GMT', '+0000') : '']];
  const lineas = [...cabeceras.filter(([, valor]) => valor).map(([nombre, valor]) => `${nombre}: ${valor}`),
    'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${frontera}"`, '', `--${frontera}`,
    `Content-Type: text/${cuerpo.html ? 'html' : 'plain'}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '',
    enLineas(utf8.encode(cuerpo.html || cuerpo.texto))];
  for (const [i, adjunto] of correo.adjuntos.entries()) {
    const nombre = encodeURIComponent(adjunto.name).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    lineas.push(`--${frontera}`, `Content-Type: ${adjunto.blob.type}`, `Content-Disposition: attachment; filename*=utf-8''${nombre}`,
      'Content-Transfer-Encoding: base64', '', enLineas(datos[i]));
  }
  return utf8.encode([...lineas, `--${frontera}--`, ''].join('\r\n'));
}

interface CuerpoOriginal { html: string; texto: string; cuando?: string }

async function mensajeDeMsg({ lector, mail }: CamposMsg): Promise<{ correo: Mensaje; cuerpo: CuerpoOriginal }> {
  const destinatarios = (tipo: 'to' | 'cc', numero: string): string => normalizar(propiedad(mail, numero))
    || (mail.recipients ?? []).filter(r => r.recipType === tipo).map(r => buzon(r.name, r.smtpAddress || r.email)).join(', ');
  const html = mail.html ? decodificarHtml(mail.html, etiquetaDePagina(mail.internetCodepage ?? mail.messageCodepage))
    : mail.bodyHtml || propiedad(mail, '1013');
  const texto = mail.body ?? '';
  const adjuntos: EntradaMotor[] = [], usados = new Set<string>();
  for (const adjunto of mail.attachments ?? []) {
    if (adjunto.innerMsgContent) {
      // Un correo de Outlook dentro del MSG sale como EML, igual que un reenvío dentro de otro EML.
      // Se relee como un MSG suelto: el lector no recoge la fecha ni la página de códigos de los incrustados.
      const dentro = await mensajeDeMsg(camposDeMsg(lector.getAttachment(adjunto).content));
      anadirAdjunto(adjuntos, usados, `${dentro.correo.asunto || 'correo'}.eml`, 'message/rfc822', await aEml(dentro.correo, dentro.cuerpo));
    } else if (adjunto.dataId !== undefined) {
      const datos = lector.getAttachment(adjunto);
      const nombre = adjunto.fileName || adjunto.fileNameShort || adjunto.name || '';
      anadirAdjunto(adjuntos, usados, nombre || null, tipoDeAdjunto(nombre, adjunto.attachMimeTag), new Uint8Array(datos.content));
    }
  }
  const cuando = mail.clientSubmitTime || mail.messageDeliveryTime;
  return {
    correo: { asunto: normalizar(mail.subject), de: buzon(mail.senderName, mail.senderSmtpAddress || mail.senderEmail),
      para: destinatarios('to', '0e04'), cc: destinatarios('cc', '0e03'), fecha: fechaMsg(cuando),
      cuerpo: (html ? await htmlAMarkdown(html) : texto).trim(), adjuntos },
    cuerpo: { html, texto, cuando },
  };
}

interface CamposMsg { lector: MsgReader; mail: FieldsData }

function leerCampos(bytes: Uint8Array, ansiEncoding: string): CamposMsg {
  const lector = new MsgReader(bytes.slice().buffer);
  lector.parserConfig = { includeRawProps: true, ansiEncoding };
  const mail = lector.getFileData();
  if (mail.dataType !== 'msg') throw new ErrorMotor(422, 'No se ha podido leer el correo MSG.');
  return { lector, mail };
}

function camposDeMsg(bytes: Uint8Array): CamposMsg {
  const leido = leerCampos(bytes, 'latin1');
  // Los textos «ANSI» van en la página de códigos que diga el propio mensaje, salvo que sean UTF-8.
  const ansi = (leido.mail.rawProps ?? []).filter(prop => prop.propertyTag?.endsWith('001e')).map(prop => String(prop.value)).join('\n');
  if (/[\x80-\xff]/.test(ansi)) {
    let etiqueta = etiquetaDePagina(leido.mail.messageCodepage ?? leido.mail.internetCodepage);
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(ansi, c => c.charCodeAt(0)));
      etiqueta = 'utf-8';
    } catch { /* No es UTF-8: vale la página de códigos. */ }
    return leerCampos(bytes, etiqueta);
  }
  return leido;
}

function tamano(octetos: number): string {
  if (octetos < 1024) return `${octetos} B`;
  if (octetos < 1024 * 1024) return `${(octetos / 1024).toFixed(0)} KB`;
  return `${(octetos / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

export async function leerCorreo(entrada: EntradaMotor): Promise<{ texto: string; adjuntos: EntradaMotor[] }> {
  if (!/\.(eml|msg)$/i.test(entrada.name)) throw new ErrorMotor(400, 'Selecciona un correo EML o MSG.');
  const bytes = await entrada.blob.arrayBuffer();
  let correo: Mensaje;
  try { correo = /\.msg$/i.test(entrada.name) ? (await mensajeDeMsg(camposDeMsg(new Uint8Array(bytes)))).correo : await leerEml(bytes); }
  catch (error) {
    if (error instanceof ErrorMotor) throw error;
    throw new ErrorMotor(422, `No se ha podido leer el correo «${entrada.name}».`, error);
  }
  if (!(correo.de || correo.para || correo.asunto || correo.fecha)) {
    throw new ErrorMotor(422, `«${entrada.name}» no parece un correo: no tiene remitente, destinatario, asunto ni fecha.`);
  }
  const partes = [`# ${escaparMarkdown(correo.asunto) || '(Sin asunto)'}`, ''];
  for (const [etiqueta, valor] of [['De', correo.de], ['Para', correo.para], ['CC', correo.cc], ['Fecha', correo.fecha]]) {
    if (valor) partes.push(`- **${etiqueta}:** ${escaparMarkdown(valor)}`);
  }
  partes.push('', '---', '', correo.cuerpo || '*(El correo no tiene texto.)*');
  if (correo.adjuntos.length) {
    partes.push('', '## Adjuntos', '', ...correo.adjuntos.map(a => `- ${escaparMarkdown(a.name)} (${tamano(a.blob.size)})`));
  }
  return { texto: partes.join('\n'), adjuntos: correo.adjuntos };
}

export async function correoPdf(m: typeof MuPDF, p: PeticionMotor, avance: (n: number, total: number) => void): Promise<ResultadoMotor> {
  if (!p.archivos.length) throw new ErrorMotor(400, 'Selecciona un correo EML o MSG.');
  const archivos: EntradaMotor[] = [];
  let peso = 0;
  for (const [i, entrada] of p.archivos.entries()) {
    const { texto, adjuntos } = await leerCorreo(entrada);
    const documento = { name: `${base(entrada.name)}.md`, blob: new Blob([texto], { type: 'text/markdown' }) };
    const resultado = await convertirTexto(m, { slug: 'markdown-a-pdf', archivos: [documento], opciones: {} }, () => {});
    for (const archivo of [...resultado.archivos, ...adjuntos]) {
      peso += archivo.blob.size;
      if (peso > CUOTA_LOCAL) throw new ErrorMotor(413, 'Los correos y adjuntos superan 250 MB.');
      archivos.push(archivo);
    }
    avance(i + 1, p.archivos.length);
  }
  return { archivos };
}
