import { prepararBusqueda } from './patrones-python';
import { ErrorMotor } from './tipos';

export function ajustes(opciones: Record<string, unknown>, avisarPreparado?: () => void) {
  const tipos = opciones['tipos'] ?? [];
  const texto = opciones['patron'] ?? '';
  if (!Array.isArray(tipos) || tipos.some(tipo => typeof tipo !== 'string')) {
    throw new ErrorMotor(400, 'La lista de tipos de dato no es válida.');
  }
  if (typeof texto !== 'string') throw new ErrorMotor(400, 'La expresión no es válida.');
  const patron = texto.trim();
  if (!tipos.length && !patron) throw new ErrorMotor(400, 'Marca al menos un tipo de dato, o escribe una expresión propia.');
  return prepararBusqueda(tipos, patron, avisarPreparado);
}

export async function probarPatron(opciones: Record<string, unknown>, avisarPreparado?: () => void) {
  const texto = opciones['texto'] ?? '';
  const patron = opciones['patron'] ?? '';
  if (typeof texto !== 'string' || typeof patron !== 'string') throw new ErrorMotor(400, 'La prueba no es válida.');
  if ([...texto].length > 5000) throw new ErrorMotor(400, 'El texto de prueba no puede pasar de 5000 caracteres.');
  if (!patron.trim()) throw new ErrorMotor(400, 'Escribe una expresión para probarla.');
  const busqueda = await prepararBusqueda([], patron.trim(), avisarPreparado);
  let total = 0;
  try {
    const lineas = texto.split('\n').map(linea => {
      const trozos: { texto: string; coincide: boolean }[] = [];
      let desde = 0;
      for (const { inicio, fin } of busqueda.buscar(linea)) {
        if (inicio > desde) trozos.push({ texto: linea.slice(desde, inicio), coincide: false });
        trozos.push({ texto: linea.slice(inicio, fin), coincide: true });
        desde = fin;
        total++;
      }
      if (desde < linea.length || !trozos.length) trozos.push({ texto: linea.slice(desde), coincide: false });
      return trozos;
    });
    return { total, lineas };
  } finally { busqueda.destroy(); }
}
