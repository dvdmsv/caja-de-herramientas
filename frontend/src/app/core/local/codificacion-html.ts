import { parse, type DefaultTreeAdapterTypes } from 'parse5';

type Nodo = DefaultTreeAdapterTypes.Node;

function codificacionHtml(bytes: Uint8Array, porDefecto: string): string {
  // Las declaraciones ASCII de codificación sólo se leen al comienzo del HTML.
  const fragmento = parse(new TextDecoder('windows-1252').decode(bytes.subarray(0, 1024)));
  const pendientes: Nodo[] = [fragmento];
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if ('tagName' in nodo && nodo.tagName === 'meta') {
      const attrs = new Map(nodo.attrs.map(a => [a.name, a.value]));
      const pragma = attrs.get('http-equiv')?.toLowerCase() === 'content-type';
      const valor = attrs.get('charset') ?? (pragma ? /charset\s*=\s*["']?([^\s;"']+)/i.exec(attrs.get('content') ?? '')?.[1] : undefined);
      if (valor) {
        try {
          const etiqueta = valor.trim().toLowerCase();
          if (etiqueta === 'x-user-defined') return 'windows-1252';
          const encoding = new TextDecoder(etiqueta).encoding;
          return encoding.startsWith('utf-16') ? 'utf-8' : encoding;
        } catch { /* Una declaración sin etiqueta reconocida puede ir seguida de otra válida. */ }
      }
    }
    if ('childNodes' in nodo) for (let i = nodo.childNodes.length - 1; i >= 0; i--) pendientes.push(nodo.childNodes[i]);
  }
  return porDefecto;
}

/** UTF-8 si lo es; si no, lo que declare la página en su comienzo, y `porDefecto` a falta de eso. */
export function decodificarHtml(bytes: Uint8Array, porDefecto = 'windows-1252'): string {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return new TextDecoder('utf-8').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder(codificacionHtml(bytes, porDefecto)).decode(bytes); }
}
