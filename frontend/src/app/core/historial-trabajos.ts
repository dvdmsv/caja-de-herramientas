import type { ArchivoServidor } from './api.service';

export const CABECERA_SEGUIMIENTO = 'X-Seguimiento-Id';
export const CABECERA_ENTRADA_LOTE = 'X-Entrada-Lote';
const FINALES = ['completado', 'parcial', 'fallido', 'cancelado'] as const;
export type FinDeTrabajo = typeof FINALES[number];
export type EstadoEnHistorial = 'en-curso' | FinDeTrabajo;

export interface TrabajoRecuperado {
  id: string;
  herramienta: string;
  inicio: number;
  estado: EstadoEnHistorial;
  archivos: ArchivoServidor[];
  tuvoArchivos: boolean;
  reanudacion?: LoteReanudable;
  origenes?: { archivos: string[]; documentos: string[] }[];
}

export interface LoteReanudable {
  slug: string;
  opciones: Record<string, string | number | boolean>;
  pendientes: string[];
}

// Estas herramientas procesan independientemente cada entrada. Los lotes que piden secretos
// necesitan volver a solicitarlos y no pueden guardar el cuerpo de la operación.
const OPCIONES_REANUDABLES: ReadonlyMap<string, readonly string[]> = new Map([
  ['comprimir-pdf', ['nivel', 'web', 'objetivo_mb']],
  ['epub-a-pdf', ['pagina', 'letra']],
  ['extraer-imagenes', ['formato', 'lado_minimo']],
  ['marca-de-agua', ['modo', 'opacidad', 'giro', 'mosaico', 'encima', 'texto', 'fuente', 'color', 'negrita', 'tamano', 'imagen_id', 'ancho']],
  ['numerar-paginas', ['borde', 'alineacion', 'formato', 'fuente', 'color', 'tamano', 'margen', 'desde', 'empezar_en']],
  ['ocr-pdf', ['idioma', 'rehacer']],
  ['pdf-a-imagen', ['resolucion', 'formato', 'calidad']],
]);

export function loteReanudable(slug: unknown, opciones: unknown, pendientes: unknown): LoteReanudable | undefined {
  if (typeof slug !== 'string' || !opciones || typeof opciones !== 'object' || Array.isArray(opciones)
      || !Array.isArray(pendientes) || pendientes.length < 2 || pendientes.length > 500
      || new Set(pendientes).size !== pendientes.length
      || !pendientes.every(id => typeof id === 'string' && idDeSeguimiento(id))) return;
  const permitidas = OPCIONES_REANUDABLES.get(slug);
  if (!permitidas) return;
  const copia: LoteReanudable['opciones'] = {};
  for (const [clave, valor] of Object.entries(opciones)) {
    if (!permitidas.includes(clave) || !(typeof valor === 'boolean'
        || typeof valor === 'number' && Number.isFinite(valor)
        || typeof valor === 'string' && valor.length <= 2048)) return;
    copia[clave] = valor;
  }
  return { slug, opciones: copia, pendientes: [...pendientes] };
}

export function idDeSeguimiento(valor?: string | null): string | undefined {
  return valor && /^[0-9a-f]{32}$/.test(valor) ? valor : undefined;
}

export function esFinDeTrabajo(valor: unknown): valor is FinDeTrabajo {
  return FINALES.includes(valor as FinDeTrabajo);
}
