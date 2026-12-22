/**
 * Negrita, cursiva, subrayado y tachado de un texto que Office guarda a trozos.
 *
 * Word y PowerPoint parten una palabra en varios trozos con el mismo formato, y
 * cerrar y abrir en cada uno daba «**ne****gri**». Cada trozo se marca con
 * caracteres que un XML no admite y se resuelve el párrafo de una vez. El
 * servidor hace lo mismo en `api/enfasis_markdown.py`.
 */
export interface Formato { negrita?: boolean; cursiva?: boolean; subrayado?: boolean; tachado?: boolean }

const MARCAS: [number, string, string][] = [[1, '**', '**'], [2, '*', '*'], [4, '<u>', '</u>'], [8, '~~', '~~']];
const TROZO = /\x01([0-9a-f])([^\x01\x02]*)\x02/g;

export function marcarFormato(texto: string, f: Formato): string {
  const formato = +!!f.negrita | +!!f.cursiva << 1 | +!!f.subrayado << 2 | +!!f.tachado << 3;
  return formato && texto && !/[\x01\x02]/.test(texto) ? `\x01${formato.toString(16)}${texto}\x02` : texto;
}

export function resolverFormato(texto: string): string {
  if (!texto.includes('\x01')) return texto;
  const trozos: [number, string][] = [];
  const agregar = (formato: number, contenido: string) => {
    // Los espacios de los extremos van aparte: «**negrita **» no se lee como énfasis.
    const [, antes, centro, despues] = /^(\s*)([^]*?)(\s*)$/.exec(contenido)!;
    if (antes) trozos.push([-1, antes]);
    if (centro) trozos.push([formato, centro]);
    if (despues) trozos.push([-1, despues]);
  };
  let fin = 0;
  for (const trozo of texto.matchAll(TROZO)) {
    agregar(0, texto.slice(fin, trozo.index));
    agregar(parseInt(trozo[1], 16), trozo[2]);
    fin = trozo.index + trozo[0].length;
  }
  agregar(0, texto.slice(fin));

  let salida = '', activo = 0;
  const cambiar = (nuevo: number) => {
    const primera = MARCAS.findIndex(([bit]) => (activo & bit) !== (nuevo & bit));
    if (primera < 0) return;
    for (const [bit, , cierre] of MARCAS.slice(primera).reverse()) if (activo & bit) salida += cierre;
    for (const [bit, apertura] of MARCAS.slice(primera)) if (nuevo & bit) salida += apertura;
    activo = nuevo;
  };
  trozos.forEach(([formato, contenido], i) => {
    if (formato < 0) {
      const siguiente = trozos.slice(i + 1).find(([f]) => f >= 0)?.[0] ?? 0;
      // Lo que sigue abierto a los dos lados del espacio no se cierra.
      let comun = 0;
      for (const [bit] of MARCAS) {
        if ((activo & bit) !== (siguiente & bit)) break;
        comun |= activo & bit;
      }
      cambiar(comun);
    } else cambiar(formato);
    salida += contenido;
  });
  cambiar(0);
  return salida;
}
