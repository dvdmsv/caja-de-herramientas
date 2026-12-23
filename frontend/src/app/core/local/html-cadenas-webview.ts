import { isTokenFunction, isTokenIdent, isTokenString, type CSSToken } from '@csstools/css-tokenizer';
import { list } from 'postcss';
import { contenidoConContadores, contenidoVisible, textoConContadores } from './html-contadores';
import { formatoDeContador } from './html-estilos-contador';
import { tokensCss } from './html-impresion';
import { reflejarPropiedadImpresion } from './html-propiedad-webview';
import type { CadenasHtml, ContenidoGeneradoHtml } from './tipos';

function visibles(nodo: Element, ventana: Window): boolean {
  return !['STYLE', 'SCRIPT', 'TEMPLATE', 'HEAD'].includes(nodo.tagName)
    && ventana.getComputedStyle(nodo).display !== 'none';
}

function textoVisible(elemento: Element, ventana: Window): string {
  let texto = '';
  for (const hijo of elemento.childNodes) {
    if (hijo.nodeType === Node.TEXT_NODE) texto += hijo.nodeValue;
    else if (hijo.nodeType === Node.ELEMENT_NODE && visibles(hijo as Element, ventana)) {
      texto += textoVisible(hijo as Element, ventana);
    }
  }
  return texto;
}

function extraer(elemento: Element, ventana: Window, nombre: string, argumentos: CSSToken[],
                 generado: (elemento: Element, lado: 'antes' | 'despues') => string): string | undefined {
  const [argumento] = argumentos;
  if (nombre === 'attr' && argumentos.length === 1 && isTokenIdent(argumento)) {
    return elemento.getAttribute(argumento[4].value) ?? '';
  }
  if (nombre !== 'content' || argumentos.length > 1 || (argumento && !isTokenIdent(argumento))) return;
  const parte = argumento?.[4].value.toLowerCase() ?? 'text';
  if (parte === 'before' || parte === 'after') {
    const lado = parte === 'before' ? 'antes' : 'despues';
    const contenido = (nodo: Element): string => {
      const hijos = [...nodo.children].filter(hijo => visibles(hijo, ventana)).map(contenido).join('');
      return lado === 'antes' ? generado(nodo, lado) + hijos : hijos + generado(nodo, lado);
    };
    return contenido(elemento);
  }
  if (parte !== 'text' && parte !== 'first-letter') return;
  const texto = textoVisible(elemento, ventana).replace(/[\t\n\f\r ]+/g, ' ').trim();
  if (parte === 'text') return texto;
  return texto.match(/^[\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Po}]*.[\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Po}]*/u)?.[0] ?? '';
}

function asignaciones(valor: string): [string, string][] {
  return list.comma(valor).flatMap(parte => {
    const [nombre, inicio] = tokensCss(parte);
    return isTokenIdent(nombre) && inicio ? [[nombre[4].value, parte.slice(inicio[2])]] : [];
  });
}

/** Las cajas anteriores dentro de la misma línea cuentan aunque su tinta se dibuje a la derecha. */
function limiteAnteriorEnLinea(elemento: Element, ventana: Window, marca: string,
                              fueraDelFlujo?: ReadonlySet<Element>): number | undefined {
  for (let nodo: Element | null = elemento; nodo?.parentElement; nodo = nodo.parentElement) {
    const estilo = ventana.getComputedStyle(nodo);
    if (!estilo.display.startsWith('inline') && estilo.display !== 'contents') return;
    const padre = nodo.parentElement;
    const conservaEspacios = /^(?:preserve|break-spaces)$/.test(ventana.getComputedStyle(padre).whiteSpaceCollapse);
    let previa = false;
    for (let hermano = nodo.previousSibling; hermano && !previa; hermano = hermano.previousSibling) {
      if (hermano.nodeType === Node.TEXT_NODE) {
        const texto = hermano.nodeValue ?? '';
        previa = conservaEspacios ? texto.length > 0 : /[^\t\n\f\r ]/.test(texto);
      } else if (hermano.nodeType === Node.ELEMENT_NODE) {
        const caja = hermano as Element;
        if (!visibles(caja, ventana) || fueraDelFlujo?.has(caja)) continue;
        const css = ventana.getComputedStyle(caja);
        if (css.position === 'absolute' || css.position === 'fixed') continue;
        if (!css.display.startsWith('inline') && css.display !== 'contents' && css.cssFloat === 'none') return;
        previa = true;
      }
    }
    if (previa || contenidoVisible(ventana.getComputedStyle(padre, '::before'))) {
      const indice = nodo.getAttribute(marca);
      return indice === null ? undefined : Number(indice);
    }
  }
  return undefined;
}

function finalDeBloque(elemento: Element, ventana: Window, marca: string,
                       fueraDelFlujo?: ReadonlySet<Element>): CadenasHtml['finalDeBloque'] {
  const estilo = ventana.getComputedStyle(elemento);
  if (!['block', 'flow-root', 'list-item'].includes(estilo.display)
      || ['absolute', 'fixed'].includes(estilo.position) || estilo.writingMode !== 'horizontal-tb'
      || estilo.columnCount !== 'auto' || estilo.columnWidth !== 'auto') return;
  const pendientes = [...elemento.childNodes];
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if (nodo.nodeType === Node.ELEMENT_NODE) {
      const hijo = nodo as Element;
      if (fueraDelFlujo?.has(hijo) || !visibles(hijo, ventana) || hijo.namespaceURI !== elemento.namespaceURI) continue;
      const css = ventana.getComputedStyle(hijo);
      if (['absolute', 'fixed'].includes(css.position) || css.cssFloat !== 'none') continue;
      for (const descendiente of hijo.childNodes) pendientes.push(descendiente);
    } else if (nodo.nodeType === Node.TEXT_NODE && /[^\t\n\f\r ]/.test(nodo.nodeValue ?? '')) {
      const padre = nodo.parentElement, indice = padre?.getAttribute(marca);
      if (padre && indice != null) {
        const textos = [...padre.childNodes].filter(hijo => hijo.nodeType === Node.TEXT_NODE);
        return { indice: Number(indice), texto: textos.indexOf(nodo) };
      }
    }
  }
  return undefined;
}

/** Usa una propiedad no heredada para que CSSOM resuelva los selectores y la prioridad de string-set. */
export function cadenasDeImpresion(doc: Document, ventana: Window, marca: string, contadores: boolean, fueraDelFlujo?: ReadonlySet<Element>):
  { cadenas: CadenasHtml[]; contenido?: ContenidoGeneradoHtml[] } {
  const propiedad = `--${marca}-cadena`;
  reflejarPropiedadImpresion(doc, 'string-set', propiedad);

  const candidatos = new Map<Element, { indice: number; asignaciones: [string, string][] }>();
  const pendientes: Element[] = [doc.documentElement];
  while (pendientes.length) {
    const elemento = pendientes.pop()!;
    if (fueraDelFlujo?.has(elemento) || !visibles(elemento, ventana)) continue;
    const indice = elemento.getAttribute(marca);
    const valor = ventana.getComputedStyle(elemento).getPropertyValue(propiedad).trim();
    if (indice !== null && valor !== 'none') {
      const valores = asignaciones(valor);
      if (valores.length) candidatos.set(elemento, { indice: Number(indice), asignaciones: valores });
    }
    for (let i = elemento.children.length - 1; i >= 0; i--) pendientes.push(elemento.children[i]);
  }

  const cuentas = new Map<Element, Map<string, number[]>>();
  let formato = formatoDeContador(new Map());
  const contenido = contadores ? contenidoConContadores(doc, ventana, marca, (elemento, valores, formatear) => {
    formato = formatear;
    const candidato = candidatos.get(elemento);
    if (!candidato) return;
    const referencias = candidato.asignaciones.flatMap(([, css]) => {
      const tokens = tokensCss(css);
      return tokens.flatMap((token, i) => {
        const funcion = tokens[i - 1];
        return isTokenIdent(token) && isTokenFunction(funcion) && /^counters?$/i.test(funcion[4].value)
          ? [token[4].value] : [];
      });
    });
    cuentas.set(elemento, new Map(referencias.flatMap(nombre => {
      const numeros = valores.get(nombre);
      return numeros ? [[nombre, [...numeros]]] : [];
    })));
  }, fueraDelFlujo) : undefined;
  const pseudoelementos = new Map(contenido?.map(valor => [valor.indice, valor]));
  const generado = (elemento: Element, lado: 'antes' | 'despues') => {
    const indice = Number(elemento.getAttribute(marca));
    const css = pseudoelementos.get(indice)?.[lado]
      ?? contenidoVisible(ventana.getComputedStyle(elemento, lado === 'antes' ? '::before' : '::after'));
    return css ? tokensCss(css).flatMap(token => isTokenString(token) ? [token[4].value] : []).join('') : '';
  };
  const vacio = new Map<string, number[]>();
  const cadenas: CadenasHtml[] = [];
  for (const [elemento, { indice, asignaciones: pares }] of candidatos) {
    const valores: CadenasHtml['valores'] = [];
    for (const [nombre, css] of pares) {
      const texto = textoConContadores(css, cuentas.get(elemento) ?? vacio, formato,
        (funcion, argumentos) => extraer(elemento, ventana, funcion, argumentos, generado));
      if (texto !== undefined) valores.push([nombre, texto]);
    }
    if (valores.length) cadenas.push({ indice, valores,
      limiteAnteriorEnLinea: limiteAnteriorEnLinea(elemento, ventana, marca, fueraDelFlujo),
      finalDeBloque: finalDeBloque(elemento, ventana, marca, fueraDelFlujo) });
  }
  return { cadenas, contenido };
}
