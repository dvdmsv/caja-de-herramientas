import {
  isTokenCloseParen, isTokenComma, isTokenEOF, isTokenFunction, isTokenIdent, isTokenString, isTokenURL,
  isTokenDelim, isTokenDimension, isTokenWhiteSpaceOrComment, tokenize, type CSSToken,
} from '@csstools/css-tokenizer';
import { atRule, list, parse, type AtRule, type Container, type Root } from 'postcss';

export function medioDeImpresion(media: string): boolean {
  return !media.trim() || media.toLowerCase().split(',').some(tipo => ['print', 'all'].includes(tipo.trim()));
}

export function leerCssDatos(enlace: string): string | undefined {
  try {
    const url = new URL(enlace);
    if (url.protocol !== 'data:' || !/^text\/css[;,]/i.test(url.pathname)) return;
    const coma = url.pathname.indexOf(',');
    if (coma < 0) return;
    const parametros = url.pathname.slice(0, coma).split(';').slice(1);
    const charset = parametros.find(p => /^charset=/i.test(p))?.slice(8) ?? 'utf-8';
    const carga = url.pathname.slice(coma + 1);
    const decodificada = parametros.some(p => /^base64$/i.test(p)) ? atob(decodeURIComponent(carga))
      : encodeURI(carga).replace(/%25(?=[0-9a-f]{2})/gi, '%')
        .replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return new TextDecoder(charset).decode(Uint8Array.from(decodificada, c => c.charCodeAt(0)));
  } catch { return; }
}

export function tokensCss(css: string): CSSToken[] {
  return tokenize({ css }).filter(token => !isTokenWhiteSpaceOrComment(token) && !isTokenEOF(token));
}

export function pixelsCssAPuntos(valor: string): string {
  if (!/px\b/i.test(valor)) return valor;
  return tokenize({ css: valor }).map(token => isTokenDimension(token) && token[4].unit.toLowerCase() === 'px'
    ? `${token[4].value * 0.75}pt` : token[1]).join('');
}

function esMedioImpreso(tokens: CSSToken[]): boolean {
  if (!tokens.length) return true;
  const primero = tokens[0];
  const medios = isTokenIdent(primero) && primero[4].value.toLowerCase() === 'only' ? tokens.slice(1) : tokens;
  return medios.length % 2 === 1 && medios.every((token, i) => i % 2 ? isTokenComma(token) : isTokenIdent(token))
    && medios.some(token => isTokenIdent(token) && ['all', 'print'].includes(token[4].value.toLowerCase()));
}

function leerImportacion(parametros: string): { css: string; capa?: string } | undefined {
  const tokens = tokensCss(parametros);
  const [primero, cadena, cierre] = tokens;
  let url: string, inicio: number;
  if (isTokenString(primero) || isTokenURL(primero)) {
    url = primero[4].value;
    inicio = 1;
  } else if (isTokenFunction(primero) && primero[4].value.toLowerCase() === 'url' && isTokenString(cadena)
    && isTokenCloseParen(cierre)) {
    url = cadena[4].value;
    inicio = 3;
  } else return;
  const nivel = tokens[inicio];
  let capa: string | undefined;
  if (isTokenIdent(nivel) && nivel[4].value.toLowerCase() === 'layer') {
    capa = '';
    inicio++;
  } else if (isTokenFunction(nivel) && nivel[4].value.toLowerCase() === 'layer') {
    const fin = tokens.findIndex((token, i) => i > inicio && isTokenCloseParen(token));
    const nombre = tokens.slice(inicio + 1, fin);
    if (fin < 0 || !nombre.length || nombre.length % 2 !== 1 || !nombre.every((token, i) =>
      i % 2 ? isTokenDelim(token) && token[4].value === '.' : isTokenIdent(token))) return;
    capa = nombre.map(token => token[1]).join('');
    inicio = fin + 1;
  }
  if (!esMedioImpreso(tokens.slice(inicio))) return;
  const css = leerCssDatos(url);
  return css === undefined ? undefined : { css, capa };
}

function expandirImportaciones(hoja: Root): void {
  let alComienzo = true;
  for (const nodo of [...hoja.nodes]) {
    if (nodo.type === 'comment') continue;
    if (nodo.type === 'atrule') {
      const nombre = nodo.name.toLowerCase();
      if (nombre === 'charset') { nodo.remove(); continue; }
      if (nombre === 'layer' && !nodo.nodes) continue;
      if (nombre === 'import') {
        const importacion = alComienzo && !nodo.nodes ? leerImportacion(nodo.params) : undefined;
        if (importacion) {
          try {
            const importada = parse(importacion.css);
            expandirImportaciones(importada);
            if (importacion.capa === undefined) hoja.insertBefore(nodo, importada.nodes);
            else hoja.insertBefore(nodo, atRule({ name: 'layer', params: importacion.capa }).append(importada.nodes));
          } catch { /* Una hoja ilegible se omite y el documento sigue. */ }
        }
        nodo.remove();
        continue;
      }
    }
    alComienzo = false;
  }
  // @import solo es válido al comienzo de una hoja, nunca dentro de otra regla.
  hoja.walkAtRules(/^import$/i, regla => { regla.remove(); });
}

const SALTOS = /^break-after$/i;
const VALORES_DE_SALTO = new Map([
  ['auto', 'auto'], ['avoid', 'avoid'], ['avoid-page', 'avoid'], ['page', 'always'], ['left', 'left'], ['right', 'right'],
]);

function adaptarSaltos(bloque: Container): void {
  bloque.walkDecls(SALTOS, declaracion => {
    const valor = VALORES_DE_SALTO.get(declaracion.value.toLowerCase());
    if (valor) declaracion.cloneAfter({ prop: `page-${declaracion.prop.toLowerCase()}`, value: valor });
  });
}

export function cssParaImpresion(css: string): string {
  try {
    const hoja = parse(css);
    expandirImportaciones(hoja);
    const medios: AtRule[] = [];
    hoja.walkAtRules(/^media$/i, regla => { medios.push(regla); });
    // Los motores imprimen por tipo de medio. MuPDF necesita las reglas ya seleccionadas.
    for (const regla of medios.reverse()) {
      if (esMedioImpreso(tokensCss(regla.params))) {
        regla.parent?.insertBefore(regla, regla.nodes);
      }
      regla.remove();
    }
    hoja.walkAtRules(/^page$/i, regla => {
      // El tamaño y los márgenes seleccionados en el formulario se aplican al maquetar.
      regla.each(nodo => {
        if (nodo.type === 'decl' && /^(?:size|margin(?:-.+)?)$/i.test(nodo.prop)) nodo.remove();
      });
    });
    adaptarSaltos(hoja);
    adaptarFondos(hoja);
    return hoja.toString();
  } catch { return css; }
}

/**
 * MuPDF pinta de negro un fondo `none`: no lo reconoce como «sin fondo» y toma
 * el primer color de su tabla. Le pasa igual con `initial`.
 */
function adaptarFondos(bloque: Container): void {
  bloque.walkDecls(/^background(?:-color)?$/i, declaracion => {
    if (/,(?![^(]*\))/.test(declaracion.value)) return;
    const valores = list.space(declaracion.value);
    if (!valores.some(valor => /^(?:none|initial|unset|revert)$/i.test(valor))) return;
    declaracion.value = valores.filter(valor => !/^(?:none|initial|unset|revert)$/i.test(valor)).join(' ') || 'transparent';
  });
}

export function fondosParaMuPdf(css: string): string {
  try {
    const hoja = parse(css);
    adaptarFondos(hoja);
    return hoja.toString();
  } catch { return css; }
}

export function estiloParaImpresion(estilo: string): string {
  if (!/\bbreak-after\b|\bbackground\b/i.test(estilo)) return estilo;
  try {
    const hoja = parse(`a{${estilo}}`);
    if (hoja.nodes.length !== 1 || hoja.first?.type !== 'rule') return estilo;
    adaptarSaltos(hoja);
    adaptarFondos(hoja);
    return hoja.toString().slice(2, -1);
  } catch { return estilo; }
}
