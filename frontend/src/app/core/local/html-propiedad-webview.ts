import { parse } from 'postcss';

/** Expone en CSSOM una propiedad de impresión que el WebView no reconoce. */
export function reflejarPropiedadImpresion(doc: Document, nombre: string, propiedad: string): void {
  const patron = new RegExp(`\\b${nombre}\\s*:`, 'i');
  const reflejar = (css: string) => {
    if (!patron.test(css)) return css;
    try {
      const hoja = parse(css);
      hoja.walkDecls(new RegExp(`^${nombre}$`, 'i'), declaracion => {
        declaracion.cloneAfter({ prop: propiedad });
      });
      return hoja.toString();
    } catch { return css; }
  };
  const registro = doc.createElement('style');
  registro.textContent = `@property ${propiedad} { syntax: "*"; inherits: false; initial-value: none; }`;
  doc.head.appendChild(registro);
  for (const estilo of doc.querySelectorAll('style')) {
    if (estilo.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !estilo.textContent) continue;
    const css = reflejar(estilo.textContent);
    if (css !== estilo.textContent) estilo.textContent = css;
  }
  for (const elemento of doc.querySelectorAll('[style]')) {
    const estilo = elemento.getAttribute('style')!;
    const css = reflejar(`x{${estilo}}`).slice(2, -1);
    if (css !== estilo) elemento.setAttribute('style', css);
  }
}
