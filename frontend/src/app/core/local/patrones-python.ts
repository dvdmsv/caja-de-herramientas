import { ErrorMotor } from './tipos';
import { cargarPython, leerFuentePython } from './python-local';

export type Coincidencia = { inicio: number; fin: number; tipo: string };
type RecortePython = ((texto: string) => string | undefined) & { destroy(): void };
type BusquedaPython = ((texto: string, soloPropio: boolean) => string) & {
  preparar_recorte(datos: string): RecortePython;
  destroy(): void;
};
type CompilarPython = (tipos: string, patron: string) => BusquedaPython | string;

export interface BusquedaDatos {
  buscar(texto: string, soloPropio?: boolean): Coincidencia[];
  prepararRecorte(datos: ReadonlySet<string>): RecortePython;
  tienePatron: boolean;
  destroy(): void;
}

const MAXIMAS_COINCIDENCIAS = 50_000;
let compilador: Promise<CompilarPython> | undefined;

async function cargarCompilador(): Promise<CompilarPython> {
  try {
    const [motor, codigo] = await Promise.all([cargarPython(),
      leerFuentePython('patrones.py', new URL('../../../../../backend/api/patrones.py', import.meta.url))]);
    return motor.runPython(`${codigo}
import json

def preparar_busqueda(tipos_json, patron):
    tipos = json.loads(tipos_json)
    for tipo in tipos:
        if tipo not in PATRONES:
            admitidos = ', '.join(PATRONES)
            return f'Tipo de dato no válido: "{tipo}". Admitidos: {admitidos}.'
    tipos = set(tipos)
    try:
        propio = compilar(patron) if patron else None
    except ValueError as error:
        return str(error)

    def buscar(texto, solo_propio):
        return json.dumps(coincidencias(texto, set() if solo_propio else tipos, propio))

    def preparar_recorte(datos_json):
        seleccion = set(json.loads(datos_json))

        def recortar(original):
            return recortar_alternativa(original, tipos, propio, seleccion)

        return recortar

    buscar.preparar_recorte = preparar_recorte
    return buscar

preparar_busqueda
    `) as CompilarPython;
  } catch {
    throw new ErrorMotor(503, 'No se ha podido cargar el motor local de expresiones.');
  }
}

/** CPython devuelve índices de caracteres y el visor usa posiciones UTF-16. */
function posicionesUtf16(texto: string): number[] | undefined {
  if (!/[\u{10000}-\u{10ffff}]/u.test(texto)) return undefined;
  const posiciones = [0];
  let offset = 0;
  for (const caracter of texto) {
    offset += caracter.length;
    posiciones.push(offset);
  }
  return posiciones;
}

export async function prepararBusqueda(
  tipos: readonly string[], patron = '', avisarPreparado?: () => void,
): Promise<BusquedaDatos> {
  const compilar = await (compilador ??= cargarCompilador());
  avisarPreparado?.();
  const busqueda = compilar(JSON.stringify(tipos), patron);
  if (typeof busqueda === 'string') throw new ErrorMotor(400, busqueda);
  return {
    tienePatron: !!patron,
    buscar(linea, soloPropio = false) {
      const intervalos: [number, number, string][] = JSON.parse(busqueda(linea, soloPropio));
      if (intervalos.length > MAXIMAS_COINCIDENCIAS) {
        throw new ErrorMotor(413, 'La expresión encuentra más de 50000 datos. Afínala o divide el PDF.');
      }
      const posiciones = posicionesUtf16(linea);
      return intervalos.map(([inicio, fin, tipo]) =>
        ({ inicio: posiciones?.[inicio] ?? inicio, fin: posiciones?.[fin] ?? fin, tipo }));
    },
    prepararRecorte: datos => busqueda.preparar_recorte(JSON.stringify([...datos])),
    destroy: () => busqueda.destroy(),
  };
}
