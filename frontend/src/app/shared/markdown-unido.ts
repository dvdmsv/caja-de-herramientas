import MarkdownIt from 'markdown-it';

const lector = new MarkdownIt('commonmark', { html: true });
const destinos = /(<a id=")((?:pdf|epub|docx)-dest-\d+-\d+)(?="><\/a>)|(\]\(#)((?:pdf|epub|docx)-dest-\d+-\d+)(?=\))/g;
const ilustracion = /^\[((?:md|epub)-img-[0-9a-f]{64})\]: data:image\/(?:png|jpeg|gif|webp);base64,/;

export function unirDocumentosMarkdown(documentos: { nombre: string; texto: string }[]): string {
  const ilustraciones = new Set<string>();
  return documentos.map(({ nombre, texto }, i) => {
    const ilustrado = /\.(epub|docx|pptx|html?|eml|msg)$/i.test(nombre);
    if (documentos.length > 1 && (ilustrado || /\.pdf$/i.test(nombre)) && /(?:pdf|epub|docx)-dest-|^\[(?:md|epub)-img-/m.test(texto)) {
      const bloques = lector.parse(texto, {}).filter(t => t.type === 'fence' || t.type === 'code_block').map(t => t.map!);
      let bloque = 0;
      texto = texto.split('\n').map((linea, numero) => {
        while (bloque < bloques.length && numero >= bloques[bloque][1]) bloque++;
        if (bloque < bloques.length && numero >= bloques[bloque][0]) return linea;
        const etiqueta = ilustrado ? ilustracion.exec(linea)?.[1] : undefined;
        if (etiqueta) {
          if (ilustraciones.has(etiqueta)) return '';
          ilustraciones.add(etiqueta);
        }
        return linea.replace(destinos,
          (_marca, inicioAncla, ancla, inicioEnlace, destino) => {
            const id = ancla ?? destino;
            const prefijo = id.slice(0, id.indexOf('-'));
            return `${inicioAncla ?? inicioEnlace}${prefijo}-doc-${i + 1}-${id}`;
          });
      }).join('\n').trimEnd();
    }
    return `# ${nombre}\n\n${texto}`;
  }).join('\n\n');
}
