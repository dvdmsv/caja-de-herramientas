/**
 * Traducción entre "1-3, 7, 10-" y la lista de páginas que representa.
 *
 * El servidor valida por su cuenta —no se fía de lo que llega—, pero el
 * navegador necesita lo mismo para mantener sincronizadas las miniaturas y el
 * campo de texto mientras se escribe.
 */

// Incluye los separadores que reconocen ECMAScript y Python.
const ESPACIOS = /^[\s\u0085\u001c-\u001f]*$/u;
const SEPARADORES = /[,;\s\u0085\u001c-\u001f]+/u;
const RANGO = /^(\d*)-(\d*)$/;
const DECIMAL = /\p{Decimal_Number}/u;

/** Expande el texto a números de página; ignora en silencio lo que no entiende. */
export function expandirRangos(texto: string, total: number): number[] {
  const paginas = new Set<number>();

  for (const trozo of texto.split(SEPARADORES).filter(Boolean)) {
    const intervalo = aIntervalo(trozo, String(total));
    if (!intervalo) continue;
    const inicio = Math.max(1, Number(intervalo[0]));
    const fin = Math.min(total, Number(intervalo[1]));
    for (let n = inicio; n <= fin; n++) {
      paginas.add(n);
    }
  }
  return [...paginas].sort((a, b) => a - b);
}

/** Valida la selección final como Flask y conserva la primera aparición de cada página. */
export function validarRangos(texto: unknown, total: number): number[] {
  if (typeof texto !== 'string' || ESPACIOS.test(texto)) {
    throw new Error('Indica qué páginas quieres, por ejemplo "1-3, 7".');
  }
  const paginas = new Set<number>();
  const limite = String(total);
  for (const trozo of texto.split(SEPARADORES).filter(Boolean)) {
    const intervalo = aIntervalo(trozo, limite);
    if (!intervalo) throw new Error(`No entiendo "${trozo}". Usa números y rangos, como "1-3, 7, 10-".`);
    const [inicio, fin] = intervalo;
    if (mayor(inicio, fin)) throw new Error(`El rango "${trozo}" está del revés.`);
    if (inicio === '0' || mayor(fin, limite)) throw new Error(`El PDF tiene ${total} páginas y has pedido "${trozo}".`);
    const ultima = Number(fin);
    for (let pagina = Number(inicio); pagina <= ultima; pagina++) paginas.add(pagina);
  }
  if (!paginas.size) throw new Error('No has seleccionado ninguna página.');
  return [...paginas];
}

function mayor(izquierda: string, derecha: string): boolean {
  return izquierda.length === derecha.length ? izquierda > derecha : izquierda.length > derecha.length;
}

function aIntervalo(trozo: string, total: string): [string, string] | null {
  const digitos = trozo.replace(/\p{Decimal_Number}/gu, digito => {
    if (digito >= '0' && digito <= '9') return digito;
    const codigo = digito.codePointAt(0)!;
    let inicio = codigo;
    // Los bloques decimales Unicode contienen diez dígitos consecutivos por alfabeto.
    while (DECIMAL.test(String.fromCodePoint(inicio - 1))) inicio--;
    return String((codigo - inicio) % 10);
  });
  const normalizar = (numero: string) => numero.replace(/^0+/, '') || '0';
  if (/^\d+$/.test(digitos)) {
    const pagina = normalizar(digitos);
    return [pagina, pagina];
  }
  const partes = RANGO.exec(digitos);
  if (!partes || (!partes[1] && !partes[2])) return null;
  return [partes[1] ? normalizar(partes[1]) : '1', partes[2] ? normalizar(partes[2]) : total];
}

/** Lo contrario: [1,2,3,7] -> "1-3, 7", para no llenar el campo de números sueltos. */
export function comprimirRangos(paginas: number[]): string {
  const ordenadas = [...new Set(paginas)].sort((a, b) => a - b);
  const trozos: string[] = [];

  let inicio: number | null = null;
  let anterior: number | null = null;

  const cerrar = () => {
    if (inicio === null || anterior === null) {
      return;
    }
    trozos.push(inicio === anterior ? `${inicio}` : `${inicio}-${anterior}`);
  };

  for (const pagina of ordenadas) {
    if (anterior !== null && pagina === anterior + 1) {
      anterior = pagina;
      continue;
    }
    cerrar();
    inicio = anterior = pagina;
  }
  cerrar();
  return trozos.join(', ');
}
