/**
 * El informe de fallos que la persona puede enviar, si quiere. Puro y con tests.
 *
 * La regla: **se construye con campos de una lista cerrada, cada uno validado, y
 * nunca se copia texto libre para «limpiarlo» después**. Por eso no lleva el
 * mensaje de los errores, que a veces trae el nombre del archivo o su ruta: lleva
 * la clase del error y los puntos del código por los que pasó. La misma forma en
 * las tres aplicaciones: la da `api/rastro.py` en el servidor, `causaInterna` en
 * los motores de WebAssembly y `Rastro.java` en Android.
 */

/** Qué ha fallado por dentro: la clase del error y dónde, sin su mensaje. */
export interface Causa {
  tipo: string;
  puntos: string[];
}

export type Cierre = 'aplicacion' | 'motor' | 'pestana';
export type MotivoDeCierre = 'error' | 'bloqueo' | 'memoria';

/** Lo que se sabe de los archivos sin decir cuáles eran. */
export interface ArchivosAproximados {
  cantidad: number;
  extensiones: string[];
  tramo?: string;
}

export interface Fallo {
  fecha: number;
  /** El slug de la herramienta, `visor` o `archivos`. */
  operacion?: string;
  estado?: number;
  causa?: Causa;
  archivos?: ArchivosAproximados;
  cierre?: Cierre;
  motivo?: MotivoDeCierre;
}

export const CLAVE_FALLOS = 'caja-fallos';
export const MAXIMO_FALLOS = 15;
const CADUCAN = 7 * 24 * 3600 * 1000;
const MAXIMO_PUNTOS = 6;

const TIPO = /^[A-Za-z_$][\w$.-]{0,59}$/;
const OPERACION = /^[a-z0-9-]{1,40}$/;
const EXTENSIONES = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif', 'svg', 'ico',
  'doc', 'docx', 'odt', 'rtf', 'txt', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp', 'csv', 'md', 'markdown', 'html', 'htm', 'epub', 'eml', 'msg', 'zip',
  'json', 'xml']);
/** Los archivos de la aplicación, y sólo ésos: `chunk-3BkrHkKM.js`, `worker-…`, `mupdf.js`. */
const NUESTROS = String.raw`(?:chunk|main|worker|polyfills)-[\w-]+\.js|(?:mupdf|mupdf-wasm|pyodide|pdf\.worker|pdf\.worker\.min)(?:\.asm)?\.m?js`;
/** `chunk-X.js:1:2 f`, `api/tools/unir_pdf:12 _unir` (Python) o `MotorOffice:41 convertir` (Java). */
const PUNTO = new RegExp(String.raw`^(?:(?:${NUESTROS}):\d{1,7}:\d{1,7}|([\w$]+(?:[/.][\w$]+){0,6}):\d{1,7})(?: [\w$.<>]{1,60})?$`);

/** Con la forma de un punto del código y sin parecer el nombre de un documento. */
function puntoValido(punto: unknown): punto is string {
  const partes = typeof punto === 'string' && punto.length <= 160 && PUNTO.exec(punto);
  return !!partes && !EXTENSIONES.has((partes[1] ?? '').split('.').at(-1)!.toLowerCase());
}

const TRAMOS_MB = [1, 10, 50, 100, 500, 1000];
export const TRAMOS = [`menos de ${TRAMOS_MB[0]} MB`,
  ...TRAMOS_MB.slice(1).map((hasta, i) => `${TRAMOS_MB[i]}-${hasta} MB`), `más de ${TRAMOS_MB.at(-1)} MB`];

export function causaValida(valor: unknown): Causa | undefined {
  const causa = valor as Partial<Causa> | null | undefined;
  if (typeof causa?.tipo !== 'string' || !TIPO.test(causa.tipo) || !Array.isArray(causa.puntos)) return;
  return { tipo: causa.tipo, puntos: causa.puntos.filter(puntoValido).slice(0, MAXIMO_PUNTOS) };
}

const ARCHIVO = String.raw`(?:https?|capacitor|blob|file):\S*?\/(${NUESTROS}):(\d+):(\d+)`;
const FUNCION = String.raw`(?:new )?(?:Object\.|Module\.)?([\w$.<>]+)(?: \[as [\w$.]+\])?`;
const MARCO_CHROME = new RegExp(String.raw`^\s*at (?:async )?(?:${FUNCION} \()?${ARCHIVO}\)?$`);
const MARCO_FIREFOX = new RegExp(String.raw`^(?:async\*)?([\w$.<>/]*)@${ARCHIVO}$`);

/**
 * Por dónde pasó un error, con los archivos y líneas de esta compilación
 * (`scripts/descifrar-informe.mjs` los traduce al código). La traza de Chrome
 * empieza por el mensaje: se corta por él, y si no se encuentra no se lee nada,
 * porque no se sabría dónde acaba.
 */
export function puntosDe(error: Error): string[] {
  let traza = typeof error.stack === 'string' ? error.stack : '';
  const mensaje = String(error.message ?? '');
  if (mensaje) {
    const donde = traza.indexOf(mensaje);
    // Firefox y Safari no ponen el mensaje: ahí la traza empieza ya en un marco.
    if (donde >= 0) traza = traza.slice(donde + mensaje.length);
    else if (!MARCO_FIREFOX.test(traza.split('\n', 1)[0])) return [];
  }
  const puntos: string[] = [];
  for (const linea of traza.split('\n')) {
    const marco = MARCO_CHROME.exec(linea) ?? MARCO_FIREFOX.exec(linea);
    if (!marco) continue;
    const [, funcion, archivo, fila, columna] = marco;
    puntos.push(`${archivo}:${fila}:${columna}${funcion ? ` ${funcion.slice(0, 60)}` : ''}`);
    if (puntos.length === MAXIMO_PUNTOS) break;
  }
  return puntos;
}

/** Lo que no es un fallo aunque llegue como error: cancelar, quedarse sin sitio o la contraseña. */
const AJENO = /^(AbortError|QuotaExceededError)$|Password/;

/**
 * La causa de un error de los motores de Android, con las mismas reglas que
 * `_causa` en `backend/errors.py`: sólo si viene de una biblioteca o es un error
 * de programa. Un `Error` a secas lanzado por nuestro código es un aviso escrito
 * para la persona («Selecciona un PDF»), y no hay nada que contar.
 */
export function causaInterna(error: unknown): Causa | undefined {
  let ultimo = error;
  let envuelto = false;
  for (let vueltas = 0; vueltas < 8; vueltas++) {
    const { causa, data, cause } = (ultimo ?? {}) as { causa?: unknown; data?: { causa?: unknown }; cause?: unknown };
    const conocida = causaValida(causa) ?? causaValida(data?.causa);
    if (conocida) return conocida;
    if (!(cause instanceof Error)) break;
    ultimo = cause;
    envuelto = true;
  }
  if (!(ultimo instanceof Error) || AJENO.test(ultimo.name)) return;
  const puntos = puntosDe(ultimo);
  if (ultimo.name === 'Error' && !envuelto && !/^mupdf/.test(puntos[0] ?? '')) return;
  return { tipo: TIPO.test(ultimo.name) ? ultimo.name : 'Error', puntos };
}

/**
 * Si un error merece ofrecer el informe: no hubo respuesta, el servidor falló o
 * trae una causa interna. Lo que arregla quien lo usa (contraseña, formato,
 * tamaño, cola llena) no la trae.
 */
export function esInformable(error: unknown): boolean {
  const respuesta = error as { status?: unknown; error?: { causa?: unknown } | null } | null | undefined;
  if (typeof respuesta?.status !== 'number' || respuesta.status === 409) return false;
  return [0, 500, 502].includes(respuesta.status) || !!causaValida(respuesta.error?.causa);
}

export function aproximar(archivos: { name: string; size: number }[]): ArchivosAproximados | undefined {
  if (!archivos.length) return;
  const extensiones = archivos.map(({ name }) => {
    const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
    return EXTENSIONES.has(extension) ? extension : 'otro';
  });
  const megas = archivos.reduce((suma, { size }) => suma + (Number(size) || 0), 0) / 1024 ** 2;
  const tramo = TRAMOS_MB.findIndex(hasta => megas < hasta);
  return { cantidad: archivos.length, extensiones: [...new Set(extensiones)].slice(0, 5), tramo: TRAMOS.at(tramo) };
}

function archivosValidos(valor: unknown): ArchivosAproximados | undefined {
  const a = valor as Partial<ArchivosAproximados> | null | undefined;
  if (!Number.isInteger(a?.cantidad) || !Array.isArray(a?.extensiones)) return;
  return { cantidad: a!.cantidad!, extensiones: a!.extensiones.filter(e => e === 'otro' || EXTENSIONES.has(e)).slice(0, 5),
    ...(TRAMOS.includes(a!.tramo!) ? { tramo: a!.tramo } : {}) };
}

/** Un fallo con sólo lo que se admite; `undefined` si no dice nada. */
export function falloValido(valor: unknown): Fallo | undefined {
  const f = valor as Partial<Fallo> | null | undefined;
  if (typeof f?.fecha !== 'number' || !Number.isFinite(f.fecha) || f.fecha <= 0 || f.fecha > 8e15) return;
  const fallo: Fallo = { fecha: f.fecha };
  if (typeof f.operacion === 'string' && OPERACION.test(f.operacion)) fallo.operacion = f.operacion;
  if (Number.isInteger(f.estado) && f.estado! >= 0 && f.estado! < 600) fallo.estado = f.estado;
  const causa = causaValida(f.causa);
  if (causa) fallo.causa = causa;
  const archivos = archivosValidos(f.archivos);
  if (archivos) fallo.archivos = archivos;
  if (['aplicacion', 'motor', 'pestana'].includes(f.cierre!)) fallo.cierre = f.cierre;
  if (fallo.cierre && ['error', 'bloqueo', 'memoria'].includes(f.motivo!)) fallo.motivo = f.motivo;
  return fallo.cierre || fallo.estado !== undefined ? fallo : undefined;
}

export function leerFallos(guardado: string | null, ahora = Date.now()): Fallo[] {
  let datos: unknown;
  try { datos = JSON.parse(guardado ?? '[]'); } catch { return []; }
  if (!Array.isArray(datos)) return [];
  return datos.flatMap(dato => falloValido(dato) ?? [])
    .filter(({ fecha }) => ahora - fecha < CADUCAN && fecha - ahora < CADUCAN).slice(-MAXIMO_FALLOS);
}

export function anotarFallo(fallos: Fallo[], nuevo: unknown): Fallo[] {
  const fallo = falloValido(nuevo);
  return fallo ? [...fallos, fallo].slice(-MAXIMO_FALLOS) : fallos;
}

const CIERRES: Record<Cierre, string> = { aplicacion: 'Cierre inesperado de la aplicación',
  motor: 'Cierre inesperado del motor', pestana: 'Cierre inesperado de la pestaña' };
const MOTIVOS: Record<MotivoDeCierre, string> = { error: 'por un error', bloqueo: 'sin responder', memoria: 'sin memoria' };

export function textoDelInforme(entorno: string[], fallos: Fallo[], nombreDe: (slug: string) => string | undefined): string {
  const lineas = fallos.flatMap(({ fecha, operacion, estado, causa, archivos, cierre, motivo }) => {
    const nombre = operacion && nombreDe(operacion);
    const partes = [new Date(fecha).toISOString().slice(0, 16) + 'Z'];
    if (cierre) partes.push(CIERRES[cierre], ...(motivo ? [MOTIVOS[motivo]] : []), ...(nombre ? [`durante ${nombre}`] : []));
    else partes.push(nombre || 'Otra operación', estado === 0 ? 'Sin respuesta' : `HTTP ${estado}`);
    if (archivos) {
      partes.push(`${archivos.cantidad} ${archivos.cantidad === 1 ? 'archivo' : 'archivos'}`
        + (archivos.extensiones.length ? ` (${archivos.extensiones.join(', ')})` : '') + (archivos.tramo ? `, ${archivos.tramo}` : ''));
    }
    return [partes.join(' · '), ...(causa ? [`  ${[causa.tipo, causa.puntos.join(' < ')].filter(Boolean).join(' · ')}`] : [])];
  });
  return [...entorno, '', 'Fallos recientes (UTC)', ...(lineas.length ? lineas : ['Sin fallos registrados'])].join('\n');
}
