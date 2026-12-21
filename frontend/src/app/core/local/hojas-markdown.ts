import * as XLSX from 'xlsx';
import { bloqueCodigoMarkdown, escaparMarkdown } from './estructura-pdf';

/**
 * Texto llano, datos y hojas de cálculo a Markdown.
 *
 * Es el mismo conversor que `api/hojas_markdown.py`. Los dos enseñan cada celda
 * como se ve en la hoja: el porcentaje con su signo, la fecha como fecha y un
 * entero sin decimales inventados.
 */
const SEPARADORES = [';', '\t', ',', '|'];
const LITERAL = /"([^"]*)"|\\(.)|_(.)|\*.|\[\$([^\]-]*)[^\]]*\]|\[[^\]]*\]/g;
const CIFRAS = /[#0?][#0?,]*(?:\.[#0?]*)?|\.[#0?]+/g;
const NO_ES_FECHA = /"[^"]*"|\[(?!hh?\]|mm?\]|ss?\])[^\]]*\]|\\.|_./gi;

/** UTF-8 o UTF-16 con su marca, lo que declare un XML y, si no, Windows-1252. */
export function leerTexto(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch {
    const comienzo = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    const declarada = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/.exec(comienzo)?.[1];
    try { return new TextDecoder(declarada ?? 'windows-1252').decode(bytes); }
    catch { return new TextDecoder('windows-1252').decode(bytes); }
  }
}

export function textoAMarkdown(bytes: Uint8Array, extension: string): string {
  const texto = leerTexto(bytes).replace(/\r\n/g, '\n');
  if (extension === 'csv') return tabla(leerCsv(texto));
  // Suelto, el XML desaparecería al leer el Markdown: serían etiquetas.
  if (['json', 'xml'].includes(extension) && texto.trim()) return bloqueCodigoMarkdown(texto.trim() + '\n', extension);
  return texto;
}

export function leerCsv(texto: string): string[][] {
  const primera = registros(texto, '', 1)[0]?.[0] ?? '';
  const cuenta = (separador: string) => primera.split(separador).length;
  const separador = SEPARADORES.reduce((mejor, otro) => cuenta(otro) > cuenta(mejor) ? otro : mejor);
  return registros(texto, separador);
}

/** Las filas de un CSV. Sin separador, cada una entera y sin lo que va entre comillas. */
function registros(texto: string, separador: string, maximo = Infinity): string[][] {
  const filas: string[][] = [];
  let fila: string[] = [], campo = '', entreComillas = false;
  for (let i = 0; i < texto.length && filas.length < maximo; i++) {
    const c = texto[i];
    if (entreComillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') entreComillas = false;
      else if (separador) campo += c;
    } else if (c === '"' && (!separador || !campo.trim())) {
      if (separador) campo = '';
      entreComillas = true;
    } else if (separador && c === separador) { fila.push(campo); campo = ''; }
    else if (c === '\n') { filas.push([...fila, campo]); fila = []; campo = ''; }
    else campo += c;
  }
  if ((fila.length || campo) && filas.length < maximo) filas.push([...fila, campo]);
  return filas;
}

/** La tabla sin filas ni columnas vacías en los bordes, con la primera fila de cabecera. */
export function tabla(filas: string[][]): string {
  const limpias = filas.map(fila => fila.map(celda => celda.trim().replace(/\s*\n\s*/g, ' '))).filter(fila => fila.some(Boolean));
  if (!limpias.length) return '';
  const ancho = limpias.reduce((maximo, fila) => Math.max(maximo, fila.length - [...fila].reverse().findIndex(Boolean)), 0);
  const inicio = limpias.reduce((minimo, fila) => Math.min(minimo, fila.findIndex(Boolean)), Infinity);
  const escritas = limpias.map(fila => '| ' + Array.from({ length: ancho - inicio }, (_, i) =>
    escaparMarkdown(fila[inicio + i] ?? '')).join(' | ') + ' |');
  return [escritas[0], '| ' + Array(ancho - inicio).fill('---').join(' | ') + ' |', ...escritas.slice(1)].join('\n');
}

export function libroAMarkdown(bytes: Uint8Array): string {
  const libro = XLSX.read(bytes, { type: 'array', cellFormula: false, cellHTML: false, cellNF: true, cellText: false });
  const date1904 = !!libro.Workbook?.WBProps?.date1904;
  return libro.SheetNames.flatMap(nombre => {
    const hoja = libro.Sheets[nombre];
    if (!hoja['!ref']) return [];
    const { s, e } = XLSX.utils.decode_range(hoja['!ref']);
    const filas: string[][] = [];
    for (let r = s.r; r <= e.r; r++) {
      const fila: string[] = [];
      for (let c = s.c; c <= e.c; c++) fila.push(mostrar(hoja[XLSX.utils.encode_cell({ r, c })], date1904));
      filas.push(fila);
    }
    const contenido = tabla(filas);
    return contenido ? [`## ${escaparMarkdown(nombre)}\n\n${contenido}`] : [];
  }).join('\n\n');
}

function mostrar(celda: XLSX.CellObject | undefined, date1904: boolean): string {
  if (!celda || celda.v === undefined || celda.v === null) return '';
  if (celda.t === 'b') return celda.v ? 'TRUE' : 'FALSE';
  if (celda.t === 'e') return celda.w ?? ERRORES.get(Number(celda.v)) ?? '';
  if (celda.t !== 'n') return String(celda.v);
  const valor = Number(celda.v), formato = String(celda.z ?? 'General');
  const limpio = formato.split(';')[0].replace(NO_ES_FECHA, '');
  if (!/^general$/i.test(formato) && /[dmhys]/i.test(limpio)) return fecha(valor, limpio, date1904);
  return numero(valor, formato);
}

const ERRORES = new Map([[0, '#NULL!'], [7, '#DIV/0!'], [15, '#VALUE!'], [23, '#REF!'], [29, '#NAME?'], [36, '#NUM!'], [42, '#N/A'], [43, '#GETTING_DATA']]);
const dos = (valor: number) => String(valor).padStart(2, '0');

function hora(segundos: number): string {
  const resto = segundos % 60;
  return `${dos(Math.floor(segundos / 3600))}:${dos(Math.floor(segundos / 60) % 60)}${resto ? ':' + dos(resto) : ''}`;
}

function fecha(valor: number, formato: string, date1904: boolean): string {
  const segundos = Math.round(valor * 86400);
  if (/\[(?:hh?|mm?|ss?)\]/i.test(formato) || (valor < 1 && valor >= 0)) return hora(segundos);
  let dias = Math.floor(segundos / 86400);
  // Excel cree que 1900 fue bisiesto: antes del 1 de marzo va un día por detrás.
  if (!date1904 && dias < 60) dias++;
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const resto = segundos - Math.floor(segundos / 86400) * 86400;
  return new Date(base + dias * 86400000).toISOString().slice(0, 10) + (resto ? ' ' + hora(resto) : '');
}

/** El número en decimal, con los quince dígitos que guarda una hoja y sin exponente. */
function general(valor: number): string {
  const [mantisa, exponente] = String(Number(valor.toPrecision(15))).split('e');
  if (!exponente) return mantisa;
  const [entera, decimal = ''] = mantisa.split('.');
  const cifras = entera + decimal, punto = entera.length + Number(exponente);
  return punto <= 0 ? '0.' + '0'.repeat(-punto) + cifras : cifras.padEnd(punto, '0');
}

/** Redondea a partir de la escritura decimal, como hace una hoja: 1,005 a dos decimales es 1,01. */
function redondear(decimal: string, decimales: number): string {
  const [entera, fraccion = ''] = decimal.split('.');
  const cifras = entera + fraccion.slice(0, decimales).padEnd(decimales, '0');
  const redondeada = (BigInt(cifras) + (Number(fraccion[decimales] ?? 0) >= 5 ? 1n : 0n)).toString().padStart(decimales + 1, '0');
  return decimales ? `${redondeada.slice(0, -decimales)}.${redondeada.slice(-decimales)}` : redondeada;
}

/** Mueve la coma decimal: es como se aplican los porcentajes y los miles del formato. */
function mover(decimal: string, lugares: number): string {
  const [entera, fraccion = ''] = decimal.split('.');
  const cifras = (lugares < 0 ? '0'.repeat(-lugares) : '') + entera + fraccion + '0'.repeat(Math.max(0, lugares));
  const punto = (lugares < 0 ? -lugares : 0) + entera.length + lugares;
  return `${cifras.slice(0, punto) || '0'}.${cifras.slice(punto)}`;
}

function numero(valor: number, formato: string): string {
  // Las secciones de un formato son positivos, negativos y cero.
  const secciones = formato.match(/(?:"[^"]*"|\\.|[^;])+/g) ?? ['General'];
  let signo = valor < 0 ? '-' : '';
  let seccion = valor === 0 && secciones.length > 2 ? secciones[2] : secciones[0];
  if (valor < 0 && secciones.length > 1) { seccion = secciones[1]; signo = ''; }
  const absoluto = general(Math.abs(valor));

  const literales: string[] = [];
  const plantilla = seccion.replace(LITERAL, (_todo, entrecomillado, escapado, hueco, moneda) => {
    literales.push(entrecomillado || escapado || (hueco ? ' ' : '') || moneda || '');
    return '\0';
  });
  const cifras = plantilla.match(CIFRAS) ?? [];
  if (cifras.length !== 1 || /[A-Za-z/@]/.test(plantilla)) return signo + absoluto;
  const [entera, decimal = ''] = cifras[0].split('.');
  const miles = entera.replace(/,+$/, '');
  const lugares = 2 * (plantilla.split('%').length - 1) - 3 * (entera.length - miles.length);
  let [parteEntera, parteDecimal = ''] = redondear(mover(absoluto, lugares), decimal.length).split('.');
  parteEntera = parteEntera.replace(/^0+(?=\d)/, '');
  const fijos = decimal.lastIndexOf('0') + 1;
  parteDecimal = parteDecimal.slice(0, fijos) + parteDecimal.slice(fijos).replace(/0+$/, '');
  parteEntera = miles.includes(',') ? parteEntera.replace(/\B(?=(\d{3})+$)/g, ',')
    : parteEntera.padStart(miles.split('0').length - 1, '0');
  if (!miles.includes('0') && parteEntera === '0') parteEntera = '';  // «#» y «?» no pintan un cero solo
  const texto = parteEntera + (parteDecimal ? '.' + parteDecimal : '');
  if (!/[1-9]/.test(texto)) signo = '';
  let siguiente = 0;
  return (signo + plantilla.replace(cifras[0], () => texto).replace(/\0/g, () => literales[siguiente++])).trim();
}
