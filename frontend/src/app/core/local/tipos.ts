export interface EntradaMotor { name: string; blob: Blob; origen?: { name: string; size: number } }
export interface OpcionesMotor {
  [clave: string]: unknown;
  file_ids?: string[];
}
export type ClaveFirma = 'firma_id' | 'firma_id_2';
export type IndiceHeic = number | ClaveFirma;

export interface PeticionMotor {
  slug: string;
  archivos: EntradaMotor[];
  opciones: OpcionesMotor;
  recursos?: Record<string, EntradaMotor>;
  reconstruccion?: { huella: string | null };
  indicesHeic?: IndiceHeic[];
}
export interface HeicDecodificado {
  tipo: 'heic-decodificado';
  indice: IndiceHeic;
  entrada: EntradaMotor | null;
}
export type RasterizarSvg = (svg: Blob) => Promise<Blob | null>;
export interface SvgRasterizado {
  tipo: 'svg-rasterizado';
  png: Blob | null;
}
export interface GraficoSvg {
  pdf: Blob;
  ancho: number;
  alto: number;
}
export type VectorizarSvg = (svg: Blob) => Promise<GraficoSvg | null>;
export interface SvgVectorizado {
  tipo: 'svg-vectorizado';
  grafico: GraficoSvg | null;
}
export interface PresentacionSvgHtml {
  indice: number;
  svg?: string;
  estilo: string;
}
export interface EstiloEnCapaHtml {
  indice: number;
  estilo?: string;
  antes?: string;
  despues?: string;
}
export interface CapasHtml {
  elementos: EstiloEnCapaHtml[];
  sustituirPseudos: boolean;
}
export type SaltoDePagina = 'always' | 'left' | 'right';
export interface SaltoHtml {
  indice: number;
  lugar: 'antes' | 'despues';
  valor: SaltoDePagina;
}
export interface PaginacionHtml {
  saltos: SaltoHtml[];
  anular: number[];
  nombres?: MarcaDePaginaHtml[];
}
export interface MarcaDePaginaHtml {
  indice: number;
  lugar: 'antes' | 'despues' | 'dentro';
  nombre: string;
  grupo: number;
  padre: string;
  grupoPadre: number;
  salto?: SaltoDePagina;
}
export interface FilaHtml {
  indice: number;
  primeraCelda?: number;
  antes?: SaltoDePagina;
  despues?: SaltoDePagina;
  celdas?: { indice: number; columna: number }[];
  continuacion?: { celdas: CeldaPaginableHtml[]; recortadas: number[]; altoHermanas: number };
}
export interface CeldaExtendidaHtml {
  indice: number;
  desde: number;
  hasta: number;
  columna: number;
  columnas: number;
  alturaContenido?: number;
}
export interface ParrafoDeTablaHtml {
  indice: number;
  inicio: number;
  fin: number;
  interlineado: number;
  huerfanas: number;
  viudas: number;
  justificar: boolean;
  saltosDeLinea?: boolean;
}
export interface CeldaPaginableHtml {
  indice: number;
  inicio: number;
  fin: number;
  total: number;
  tablas: number[];
  bloques: number[];
  cajas: { indice: number; recortar: boolean }[];
  parrafos: ParrafoDeTablaHtml[];
}
export interface TablaHtml {
  indice: number;
  bordesColapsados?: boolean;
  espaciadoSuperior?: number;
  espaciadoEjes?: import('./html-espaciado-tablas').EspaciadoDeTabla;
  espaciadoDeContinuacion?: import('./html-espaciado-tablas').EspaciadoDeTabla;
  cajasOcultas?: number[];
  anidada?: boolean;
  contieneAnidadas?: boolean;
  cabecera?: number;
  pie?: number;
  primeraFilaPie?: number;
  primeraCeldaPie?: number;
  rellenoSuperiorCabecera?: number[];
  rellenoSuperiorPie?: number[];
  rellenoInferiorPie?: number[];
  filas: FilaHtml[];
  extensiones?: CeldaExtendidaHtml[];
  cuadricula?: {
    ancho: number;
    celdas: { indice: number; ancho: number; rellenoSuperior: number; baseTabla?: string[] }[];
    columnas?: number[];
    anchosFijos?: number[];
    fija?: boolean;
    fondosTrasladados?: number[];
  };
  /** Una fila con una celda por columna, y el sitio y el relleno de todas: para fijar las columnas al partir la tabla. */
  medidas?: { ancho: number; regular: number[]; celdas: { indice: number; columna: number; extension: number; relleno: number }[] };
  titulos?: { arriba: number[]; abajo: number[]; ancho: number; izquierda: number; derecha: number; margenInferior: number };
}
export type CapaFondoHtml = {
  tamano: string;
  x: string;
  y: string;
  repeticion: string;
  origen: string;
  recorte: string;
  anclaje: string;
} & ({ url: string } | { degradado: string });
export type LadosHtml = [number, number, number, number];
export interface FondoHtml {
  indice: number;
  lienzo: boolean;
  base: string;
  recorteBase: string;
  reponerBase?: boolean;
  baseTabla?: string[];
  bordePintado?: { estilo: 'solid' | 'dashed' | 'dotted'; color: string };
  radios?: [string, string, string, string];
  bordes: LadosHtml;
  relleno: LadosHtml;
  capas: CapaFondoHtml[];
}
export interface ContenidoGeneradoHtml {
  indice: number;
  antes?: string;
  despues?: string;
}
export interface CadenasHtml {
  indice: number;
  limiteAnteriorEnLinea?: number;
  finalDeBloque?: { indice: number; texto: number };
  valores: [nombre: string, valor: string][];
}
export interface EstiloDeElementoMargenHtml {
  indice: number;
  estilo: string;
  antes?: { contenido: string; estilo: string };
  despues?: { contenido: string; estilo: string };
}
export interface ElementoMargenHtml {
  indice: number;
  nombre: string;
  enLinea: boolean;
  estilos: EstiloDeElementoMargenHtml[];
}
export interface BloqueDeAlturaFijaHtml {
  indice: number;
  alto: number;
  inicio: number;
  bordes?: [superior: number, inferior: number];
  margenSuperior: number;
  antes: boolean;
  despues: boolean;
}
export interface NotaFlotanteHtml {
  indice: number;
  reserva: number;
  altura: number;
  arranque?: { fase: number; altura: number };
}
export interface LateralFlotanteHtml extends NotaFlotanteHtml {
  lado: 'left' | 'right';
  /** Anchura de la última nota cuando difiere de la anchura de la columna. */
  reservaDeNota?: number;
  anteriores?: NotaFlotanteHtml[];
}
export interface TramoFlotanteHtml {
  indice: number;
  corte?: { padre: number; texto: number; posicion: number };
}
export interface BandaFlotanteHtml {
  texto: TramoFlotanteHtml[];
  inicioTexto: number;
  reserva?: { izquierda: number; derecha: number };
}
export interface BandaInicialFlotanteHtml extends BandaFlotanteHtml {
  izquierda: number;
  derecha: number;
  hueco: number;
  ocupantes: number[];
}
export interface ColumnaFlotanteHtml {
  indice: number;
  bloques: number[];
  fin: number;
  divisible: boolean;
}
export interface FragmentacionFlotanteHtml {
  laterales: ColumnaFlotanteHtml[];
  parrafos: ParrafoDeTablaHtml[];
}
export interface BloqueAnonimoFlotanteHtml {
  indice: number;
  padre: number;
  desde: number;
  cantidad: number;
}
export interface FlujoFlotanteHtml {
  indice: number;
  ancho: number;
  /** Orden de composición, de la tabla exterior a la interior. */
  laterales: LateralFlotanteHtml[];
  antes?: BandaInicialFlotanteHtml[];
  bandas: BandaFlotanteHtml[];
  estilos: { indice: number; estilo: string }[];
  reubicaciones?: { alturaPrevia: number; alturaSiguiente: number; previo: FlujoFlotanteHtml; resto: FlujoFlotanteHtml }[];
  fragmentacion?: FragmentacionFlotanteHtml;
}
export interface ConsultaEstilosHtml {
  saltos: boolean;
  paginasNombradas?: boolean;
  fondos: boolean;
  contenido: boolean;
  contadores: boolean;
  cadenas?: boolean;
  elementosMargen?: boolean;
  anchoTablas?: number;
  anchoSvg?: number;
  anchoBloques?: number;
  anchoFlotantes?: number;
  anchoParrafos?: number;
  capas?: boolean;
  pistas?: string;
}
export interface EstilosHtml {
  paginacion?: PaginacionHtml;
  fondos?: FondoHtml[];
  contenido?: ContenidoGeneradoHtml[];
  tablas?: TablaHtml[];
  bloques?: BloqueDeAlturaFijaHtml[];
  flotantes?: FlujoFlotanteHtml[];
  bloquesAnonimos?: BloqueAnonimoFlotanteHtml[];
  parrafos?: ParrafoDeTablaHtml[];
  svg?: PresentacionSvgHtml[];
  capas?: CapasHtml;
  cadenas?: CadenasHtml[];
  elementosMargen?: ElementoMargenHtml[];
}
export type ConsultarEstilosHtml = (html: string, marca: string, consulta: ConsultaEstilosHtml) => Promise<EstilosHtml | null>;
export interface EstilosHtmlConsultados {
  tipo: 'estilos-html-consultados';
  estilos: EstilosHtml | null;
}
/** Maqueta el documento con el WebView. Las medidas son del papel, en milímetros. */
export type ImprimirHtml = (html: string, ancho: number, alto: number) => Promise<ArrayBuffer | null>;
export interface HtmlImpreso {
  tipo: 'html-impreso';
  pdf: ArrayBuffer | null;
}
export interface ResultadoMotor {
  datos?: Record<string, unknown>;
  archivos: EntradaMotor[];
  resumen?: { antes: number; despues: number };
  objetivo?: { bytes: number; logrado: boolean; no_alcanzadas?: string[] };
  reconstruir?: { huella: string | null };
}

/** Un error del contrato que debe conservar su código al cruzar el worker. */
export class ErrorMotor extends Error {
  /** `origen`, el error de una biblioteca que lo ha provocado: va en el informe de fallos. */
  constructor(readonly estado: 400 | 403 | 404 | 409 | 413 | 422 | 503 | 507, mensaje: string, origen?: unknown) {
    super(mensaje, { cause: origen });
  }
}

export class DecodificacionHeicNoDisponible extends Error {}
