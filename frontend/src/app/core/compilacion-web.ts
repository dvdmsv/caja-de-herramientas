interface CompilacionWeb {
  revision: string;
  recursos: string;
}

/** Identifica los recursos versionados que carga el HTML generado por Angular. */
export function identificarCompilacionWeb(raiz: ParentNode, base: URL): CompilacionWeb | null {
  const recursos = new Set<string>();
  const principales = new Set<string>();
  const entradas = raiz.querySelectorAll('script[type="module"][src], link[rel="stylesheet"][href]');

  for (const entrada of entradas) {
    const referencia = entrada.getAttribute(entrada.localName === 'script' ? 'src' : 'href') ?? '';
    if (!URL.canParse(referencia, base)) continue;
    const url = new URL(referencia, base);
    if (url.origin !== base.origin) continue;
    const patron = entrada.localName === 'script'
      ? /\/(main|polyfills)-([a-z0-9]{8,32})\.js$/i
      : /\/(styles)-([a-z0-9]{8,32})\.css$/i;
    const recurso = patron.exec(url.pathname);
    if (!recurso) continue;
    recursos.add(recurso[0]);
    if (recurso[1] === 'main') principales.add(recurso[2]);
  }

  const [revision] = principales;
  return principales.size === 1 ? { revision, recursos: [...recursos].sort().join(' ') } : null;
}
