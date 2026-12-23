import MarkdownIt, { type Token } from 'markdown-it';
import { estilosMarkdown as estilos } from './markdown-estilos';
import { CUOTA_LOCAL } from './catalogo';
import { resaltarBloques } from './resaltado-markdown';
import { ErrorMotor, type EntradaMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

const MAXIMO_CARACTERES_VISOR = 2_000_000;
const CP1252_SIN_ASIGNAR = new Set([0x81, 0x8d, 0x8f, 0x90, 0x9d]);
const CELDA_NUMERICA = /^[−\-+]?\s*[\p{Nd}.,\s]*\p{Nd}\s*(€|%|\$|£)?$/u;
const CELDA_CORTA = /^.{0,32}$/su;

export async function leerMarkdown(entrada: EntradaMotor): Promise<string> {
  const bytes = new Uint8Array(await entrada.blob.arrayBuffer());
  if (bytes.every(byte => byte === 0x20 || byte >= 0x09 && byte <= 0x0d)) {
    throw new ErrorMotor(422, `"${entrada.name}" está vacío: no hay nada que maquetar.`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // TextDecoder conserva bytes que el codec CP1252 estricto del backend rechaza.
    if (bytes.some(byte => CP1252_SIN_ASIGNAR.has(byte))) {
      throw new ErrorMotor(422, `No se ha podido leer el texto de "${entrada.name}": no parece un archivo de texto.`);
    }
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export async function cuerpoMarkdown(texto: string, saltos = true, portada = false, enVisor = false,
                                     tema: 'claro' | 'oscuro' = 'claro') {
  const md=new MarkdownIt('commonmark',{html:true,breaks:saltos}).enable(['table','strikethrough']);
  const tokens=md.parse(texto,{});
  let imagenesIncrustadas = 0;
  for (const token of tokens) for (const hijo of token.children ?? []) {
    const fuente = hijo.type === 'image' ? hijo.attrGet('src') : null;
    if (typeof fuente === 'string' && /^data:image\//i.test(fuente)) {
      // Una referencia Markdown puede repetir el mismo recurso en muchas etiquetas HTML.
      imagenesIncrustadas += fuente.length;
      if (imagenesIncrustadas > CUOTA_LOCAL) {
        throw new ErrorMotor(413, 'Las imágenes del documento superan el límite de almacenamiento.');
      }
    }
  }
  const cercas = tokens.filter(token => token.type === 'fence' && token.info.trim());
  const [coloreados, estilosCodigo] = await resaltarBloques(cercas.map(token => [
    token.content, md.utils.unescapeAll(token.info).trim().split(/\s+/, 1)[0],
  ]), tema);
  const resaltados = new Map(cercas.map((token, i) => [token, coloreados[i]]));
  const renderizarCerca = md.renderer.rules['fence']!;
  md.renderer.rules['fence'] = (tokens, indice, opciones, entorno, renderer) => renderizarCerca(
    tokens, indice, { ...opciones, highlight: () => resaltados.get(tokens[indice]) ?? '' }, entorno, renderer,
  ).replace(/^<pre>(?=<code class="language-)/, '<pre class="resaltado">');
  for(let i=0;i<tokens.length;i++) {
    const token=tokens[i],first=token.children?.[0];
    if (enVisor) for (const hijo of token.children ?? []) {
      const href = hijo.type === 'link_open' ? hijo.attrGet('href') : null;
      if (typeof href === 'string' && href.startsWith('#')) {
        hijo.attrSet('href', 'about:srcdoc' + href);
        hijo.attrSet('target', '_self');
      }
    }
    if(token.type==='inline'&&i>=2&&tokens[i-2].type==='list_item_open'&&first?.type==='text') {
      const match=/^\[([ xX])\]\s+/.exec(first.content);
      if(match) {
        first.content=first.content.slice(match[0].length);
        const boxes=md.parseInline(`<span class="casilla${match[1]===' '?'':' marcada'}"></span>`,{})[0].children!;
        token.children!.unshift(...boxes);tokens[i-2].attrJoin('class','tarea');
      }
    }
    if(token.type==='table_open') {
      const end=tokens.findIndex((t,j)=>j>i&&t.type==='table_close');
      if(end>i)marcarTabla(tokens.slice(i,end+1));
    }
  }
  const html=md.renderer.render(tokens,md.options,{});
  if(!portada)return { html, estilosCodigo };
  const salto=/<div[^>]*page-break-after:\s*always[^>]*>\s*<\/div>/i;
  const match=salto.exec(html);
  if(!match)return { html, estilosCodigo };
  const antes:string[]=[];
  for(const token of tokens) {
    if(token.type==='html_block'&&salto.test(token.content))break;
    if(token.nesting===1||['fence','code_block','hr','html_block'].includes(token.type))antes.push(token.type);
  }
  if(!antes.includes('heading_open')||antes.some(t=>!['heading_open','paragraph_open'].includes(t))||antes.length>6)return { html, estilosCodigo };
  return { html: `<section class="portada">${html.slice(0,match.index)}</section>${html.slice(match.index+match[0].length)}`, estilosCodigo };
}
function marcarTabla(tokens:Token[]):void {
  const filas:{tr:Token;celdas:{token:Token;texto:string}[]}[]=[];
  tokens.forEach((t,i)=>{
    if(t.type==='tr_open')filas.push({tr:t,celdas:[]});
    else if(['td_open','th_open'].includes(t.type)&&filas.length)filas.at(-1)!.celdas.push({token:t,texto:(tokens[i+1]?.content??'').trim()});
  });
  if(!filas.length)return;
  const cuerpo=filas.slice(1),columnas=Math.max(...filas.map(f=>f.celdas.length));
  cuerpo.forEach((f,i)=>{
    const llenas=f.celdas.filter(c=>c.texto);
    if(llenas.length&&llenas.every(c=>/^(\*\*.+\*\*|__.+__)$/.test(c.texto)))f.tr.attrJoin('class',i===cuerpo.length-1&&i>0?'total':'etiquetas');
  });
  const etiqueta=(f:typeof filas[number])=>String(f.tr.attrGet('class')??'').includes('etiquetas');
  for(let c=0;c<columnas;c++) {
    const valores=cuerpo.filter(f=>!etiqueta(f)).map(f=>f.celdas[c]?.texto)
      .filter((texto): texto is string => !!texto).map(texto=>texto.replace(/^[*_ ]+|[*_ ]+$/g,''));
    if(valores.length&&valores.filter(v=>CELDA_NUMERICA.test(v)).length>=valores.length*0.7)
      filas.filter(f=>!etiqueta(f)&&f.celdas[c]).forEach(f=>f.celdas[c].token.attrJoin('class','numero'));
  }
  const numerica=cuerpo.some(f=>String(f.celdas.at(-1)?.token.attrGet('class')??'').includes('numero'));
  if(columnas===2&&numerica&&filas.every(f=>f.celdas.every(c=>CELDA_CORTA.test(c.texto))))tokens[0].attrJoin('class','cuadro');
  else if(cuerpo.some(etiqueta))tokens[0].attrJoin('class','formulario');
}
function opcionMarkdown<T extends Record<string, unknown>>(
  opciones: Record<string, unknown>, clave: string, admitidas: T, defecto: keyof T & string,
): keyof T & string {
  const valor = Object.hasOwn(opciones, clave) ? opciones[clave] : defecto;
  if (typeof valor !== 'string' || !Object.hasOwn(admitidas, valor)) {
    throw new ErrorMotor(400, `Opción no válida para "${clave}". Admitidas: ${Object.keys(admitidas).sort().join(', ')}.`);
  }
  return valor as keyof T & string;
}

function ajustesMarkdown(opciones: Record<string, unknown>) {
  const familia = opcionMarkdown(opciones, 'familia', estilos.FAMILIAS, 'sans');
  const acento = opcionMarkdown(opciones, 'acento', estilos.COLORES_ACENTO, 'azul');
  const saltos = Object.hasOwn(opciones, 'saltos') ? opciones['saltos'] : true;
  if (typeof saltos !== 'boolean') {
    throw new ErrorMotor(400, 'El valor de "saltos" debe ser verdadero o falso.');
  }
  const tema = opcionMarkdown(opciones, 'tema', estilos.PALETAS, 'claro');
  return { familia, acento, tema, saltos };
}

export async function documentoMarkdown(texto: string, opciones: Record<string, unknown>): Promise<string> {
  return renderizarDocumentoMarkdown(texto, ajustesMarkdown(opciones));
}

async function renderizarDocumentoMarkdown(texto: string, { familia, acento, tema, saltos }: ReturnType<typeof ajustesMarkdown>): Promise<string> {
  const p=estilos.PALETAS[tema],c=estilos.COLORES_ACENTO[acento];
  const mezclar=(a:string,b:string,f:number)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-f)+parseInt(b.slice(i,i+2),16)*f).toString(16).padStart(2,'0')).join('');
  const variables:Record<string,string>={...p,acento:tema==='claro'?c.base:mezclar(c.base,'#ffffff',0.15),acento_texto:tema==='claro'?c.oscuro:mezclar(c.base,'#ffffff',0.55),tenue:tema==='claro'?c.tenue:mezclar(c.base,p.fondo,0.78),letra:estilos.FAMILIAS[familia],mono:estilos.MONO};
  const css=':root{'+Object.entries(variables).map(([k,v])=>`--${k.replaceAll('_','-')}:${v};`).join('')+`color-scheme:${tema==='oscuro'?'dark':'light'};}`;
  const { html, estilosCodigo } = await cuerpoMarkdown(texto, saltos, false, true, tema);
  const body=html.replace(/<\s*(?:meta|base|link)\b[^>]*>/gi,'');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank"><style>${css}${estilos.ESTILOS}${estilosCodigo}</style></head><body><main>${body}</main></body></html>`;
}
export async function visorMarkdown(p: PeticionMotor): Promise<ResultadoMotor> {
  const ajustes = ajustesMarkdown(p.opciones);
  const pegado = p.opciones['texto'];
  let texto: string;
  if (pegado !== undefined && pegado !== null) {
    if (typeof pegado !== 'string') throw new ErrorMotor(400, 'El texto no es válido.');
    if (p.archivos.length) throw new ErrorMotor(400, 'Envía el texto o el archivo, no los dos a la vez.');
    texto = pegado;
  } else {
    const [entrada] = p.archivos;
    if (!entrada) throw new ErrorMotor(400, 'Sube un archivo Markdown o pega el texto.');
    if (p.archivos.length > 1) throw new ErrorMotor(400, 'El visor abre un archivo cada vez.');
    if (!entrada.name.toLowerCase().endsWith('.md')) {
      throw new ErrorMotor(400, `"${entrada.name}" no es un archivo Markdown (.md).`);
    }
    texto = await leerMarkdown(entrada);
  }
  if (/^[\u0009-\u000d\u001c-\u001f\u0085\p{Z}]*$/u.test(texto)) {
    throw new ErrorMotor(422, 'No hay nada que ver: el texto está vacío.');
  }
  if (texto.length > MAXIMO_CARACTERES_VISOR) {
    // Python mide puntos de código, no las unidades UTF-16 de String.length.
    let caracteres = 0;
    for (const _ of texto) {
      if (++caracteres > MAXIMO_CARACTERES_VISOR) {
        throw new ErrorMotor(413, 'El texto pasa de dos millones de caracteres: es demasiado para verlo aquí. Pártelo en varios archivos.');
      }
    }
  }
  return { archivos: [], datos: { html: await renderizarDocumentoMarkdown(texto, ajustes),
    palabras: (texto.match(/[\p{L}\p{N}_]+/gu) ?? []).length } };
}
