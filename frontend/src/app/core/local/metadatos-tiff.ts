import { geometriaJpegCorriente, type GeometriaImagen } from './geometria-jpeg';
import { base } from './pdf';
import { cargarPython, leerFuentePython } from './python-local';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

type Lector = (offset: number, longitud: number) => Uint8Array<ArrayBuffer>;
type Parche = [inicio: number, fin: number, datos: Uint8Array<ArrayBuffer> | undefined];
type ParchesPython = { toJs(opciones: { create_pyproxies: false }): Parche[]; destroy(): void };
type BloquesPython = {
  toJs(opciones: { create_pyproxies: false; dict_converter: typeof Object.fromEntries }): BloquesTiff;
  destroy(): void;
};
type MotorTiff = ((leer: Lector, longitud: number, inspeccionar: boolean, opciones: string) => string | ParchesPython) & {
  geometria(lector: Lector, longitud: number, jpeg: boolean): string;
  vista_clasica(lector: Lector, longitud: number): string | ParchesPython;
  bloques_para_mupdf(lector: Lector, longitud: number): string | BloquesPython | undefined;
};
type CargarFuente = ((codigo: string) => MotorTiff) & { destroy(): void };

interface CabeceraDeBloque {
  datos: Uint8Array<ArrayBuffer>;
  posAlto: number;
  posFilas: number;
  posOffset: number;
  posTamano: number;
}

export interface BloquesTiff {
  ancho: number;
  alto: number;
  anchoBloque: number;
  altoBloque: number;
  columnas: number;
  filas: number;
  teselas: boolean;
  entradas: CabeceraDeBloque[];
  salida: CabeceraDeBloque | undefined;
  rangos: [inicio: number, fin: number][];
  littleEndian: boolean;
}

export interface BloqueTiff {
  ancho: number;
  alto: number;
  x: number;
  y: number;
  fuentes: Blob[];
}
const TAMANO_BLOQUE = 64 * 1024;
const geometrias = new WeakMap<Blob, Promise<GeometriaImagen>>();
let motorTiff: Promise<MotorTiff> | undefined;

async function cargarTiff(): Promise<MotorTiff> {
  try {
    const [python, codigo] = await Promise.all([cargarPython(), leerFuentePython(
      'metadatos_tiff.py', new URL('../../../../../backend/api/metadatos_tiff.py', import.meta.url),
    )]);
    const cargar = python.runPython(`
import sys, types

def _cargar_tiff(codigo):
    modulo = types.ModuleType("metadatos_tiff_local")
    sys.modules[modulo.__name__] = modulo
    exec(codigo, modulo.__dict__)
    return modulo.operar

_cargar_tiff
    `) as CargarFuente;
    try {
      return cargar(`${codigo}
import json

def operar(lector, longitud, inspeccionar, opciones):
    try:
        tiff = Tiff(longitud, lambda pos, n: lector(pos, n).to_py())
        if inspeccionar:
            campos, ubicacion = tiff.inspeccionar()
            return json.dumps({'campos': campos, 'ubicacion': ubicacion})
        seleccion, cambios = json.loads(opciones)
        return tiff.editar(None if seleccion is None else set(seleccion), cambios)
    except TiffError as error:
        return json.dumps({'error': str(error)})
    except CambioTiffError as error:
        return json.dumps({'error': str(error), 'estado': 400})

def geometria(lector, longitud, jpeg):
    def leer(posicion, tamano):
        return lector(posicion, tamano).to_py()

    try:
        if jpeg:
            ppp, orientacion = geometria_jpeg(longitud, leer)
        else:
            ppp, orientacion = Tiff(longitud, leer).geometria()
    except TiffError:
        ppp, orientacion = None, 1
    return json.dumps({'ppp': ppp, 'orientacion': orientacion})

def vista_clasica(lector, longitud):
    try:
        return Tiff(longitud, lambda pos, n: lector(pos, n).to_py()).vista_clasica()
    except TiffError as error:
        return str(error)

def bloques_para_mupdf(lector, longitud):
    try:
        return Tiff(longitud, lambda pos, n: lector(pos, n).to_py()).bloques_para_mupdf()
    except TiffError as error:
        return str(error)

operar.geometria = geometria
operar.vista_clasica = vista_clasica
operar.bloques_para_mupdf = bloques_para_mupdf
      `);
    } finally {
      cargar.destroy();
    }
  } catch {
    throw new ErrorMotor(503, 'No se ha podido cargar el motor local de metadatos TIFF.');
  }
}

async function leerBlob(blob: Blob): Promise<Lector> {
  if (typeof FileReaderSync === 'undefined') {
    const datos = new Uint8Array(await blob.arrayBuffer());
    return (inicio, longitud) => datos.subarray(inicio, inicio + longitud);
  }
  const lector = new FileReaderSync();
  let inicioBloque = 0;
  let bloque = new Uint8Array(0);
  return (inicio, longitud) => {
    if (longitud > TAMANO_BLOQUE) return new Uint8Array(lector.readAsArrayBuffer(blob.slice(inicio, inicio + longitud)));
    if (inicio < inicioBloque || inicio + longitud > inicioBloque + bloque.length) {
      inicioBloque = inicio;
      bloque = new Uint8Array(lector.readAsArrayBuffer(blob.slice(inicio, inicio + TAMANO_BLOQUE)));
    }
    return bloque.subarray(inicio - inicioBloque, inicio - inicioBloque + longitud);
  };
}

/** Con el lector completo, en Python. */
export async function leerGeometria(blob: Blob, jpeg: boolean): Promise<GeometriaImagen> {
  const operar = await (motorTiff ??= cargarTiff());
  return JSON.parse(operar.geometria(await leerBlob(blob), blob.size, jpeg));
}

export function geometriaJpegOTiff(blob: Blob, jpeg: boolean): Promise<GeometriaImagen> {
  const anterior = geometrias.get(blob);
  if (anterior) return anterior;
  const nueva = (jpeg ? geometriaJpegCorriente(blob) : Promise.resolve(undefined))
    .then(corriente => corriente ?? leerGeometria(blob, jpeg));
  geometrias.set(blob, nueva);
  return nueva;
}

function aplicarParches(archivo: Blob, parches: Parche[]): Blob {
  const partes: BlobPart[] = [];
  const ceros = new Blob([new Uint8Array(TAMANO_BLOQUE)]);
  let cursor = 0;
  for (const [inicio, fin, datos] of parches) {
    if (inicio > cursor) partes.push(archivo.slice(cursor, inicio));
    if (datos) partes.push(datos);
    else for (let pos = inicio; pos < fin; pos += TAMANO_BLOQUE) {
      partes.push(ceros.slice(0, Math.min(fin - pos, TAMANO_BLOQUE)));
    }
    cursor = fin;
  }
  partes.push(archivo.slice(cursor));
  return new Blob(partes, { type: 'image/tiff' });
}

export async function vistaTiffClasica(blob: Blob): Promise<Blob> {
  const cabecera = new DataView(await blob.slice(0, 4).arrayBuffer());
  if (cabecera.byteLength < 4 || ![0x49492b00, 0x4d4d002b].includes(cabecera.getUint32(0))) return blob;
  const operar = await (motorTiff ??= cargarTiff());
  const resultado = operar.vista_clasica(await leerBlob(blob), blob.size);
  if (typeof resultado === 'string') throw new ErrorMotor(422, resultado);
  try {
    return aplicarParches(blob, resultado.toJs({ create_pyproxies: false }));
  } finally {
    resultado.destroy();
  }
}

export async function leerBloquesTiff(blob: Blob): Promise<BloquesTiff | undefined> {
  const operar = await (motorTiff ??= cargarTiff());
  const resultado = operar.bloques_para_mupdf(await leerBlob(blob), blob.size);
  if (typeof resultado === 'string') throw new ErrorMotor(422, resultado);
  if (!resultado) return undefined;
  try {
    return resultado.toJs({ create_pyproxies: false, dict_converter: Object.fromEntries });
  } finally {
    resultado.destroy();
  }
}

export function archivoDeBloque(cabecera: CabeceraDeBloque, alto: number,
                                datos: Blob | Uint8Array<ArrayBuffer>, littleEndian: boolean): Blob {
  const bytes = cabecera.datos.slice();
  const campos = new DataView(bytes.buffer);
  campos.setUint32(cabecera.posAlto, alto, littleEndian);
  campos.setUint32(cabecera.posFilas, alto, littleEndian);
  campos.setUint32(cabecera.posOffset, bytes.length, littleEndian);
  campos.setUint32(cabecera.posTamano, datos instanceof Blob ? datos.size : datos.length, littleEndian);
  return new Blob([bytes, datos], { type: 'image/tiff' });
}

export function* vistasDeBloques(archivo: Blob, tiff: BloquesTiff): Iterable<BloqueTiff> {
  const cantidad = tiff.columnas * tiff.filas;
  for (let indice = 0; indice < cantidad; indice++) {
    const x = indice % tiff.columnas * tiff.anchoBloque;
    const y = Math.floor(indice / tiff.columnas) * tiff.altoBloque;
    const alto = tiff.teselas ? tiff.altoBloque : Math.min(tiff.altoBloque, tiff.alto - y);
    const fuentes = tiff.entradas.map((cabecera, plano) => {
      const [inicio, fin] = tiff.rangos[indice + plano * cantidad];
      return archivoDeBloque(cabecera, alto, archivo.slice(inicio, fin), tiff.littleEndian);
    });
    yield { ancho: tiff.anchoBloque, alto, x, y, fuentes };
  }
}

export async function metadatosTiff({ slug, archivos: [entrada], opciones }: PeticionMotor): Promise<ResultadoMotor> {
  const inspeccionar = slug.endsWith('/inspeccionar');
  const id = opciones.file_ids?.[0] ?? '0';
  const seleccion = opciones['seleccion'] as Record<string, unknown> | null | undefined;
  const cambios = opciones['cambios'] as Record<string, unknown> | null | undefined;
  const elegidas = seleccion == null ? null : id in seleccion ? seleccion[id] : [];
  const editadas = cambios?.[id] ?? {};
  const nuevas: Record<string, string> = {};
  if (!inspeccionar) {
    if (seleccion != null && (!Array.isArray(elegidas) || elegidas.some(clave => typeof clave !== 'string'))) {
      throw new ErrorMotor(400, 'La selección de metadatos no es válida.');
    }
    if (typeof editadas !== 'object' || Array.isArray(editadas)) {
      throw new ErrorMotor(400, 'Los cambios de metadatos no son válidos.');
    }
    for (const [clave, valor] of Object.entries(editadas)) {
      if (typeof valor !== 'string') throw new ErrorMotor(400, 'Los cambios de metadatos no son válidos.');
      if ([...valor].length > 500) {
        throw new ErrorMotor(400, `El valor que has escrito en "${entrada.name}" es demasiado largo (máximo 500 caracteres).`);
      }
      if (Array.isArray(elegidas) && elegidas.includes(clave)) {
        throw new ErrorMotor(400, `No se puede borrar y cambiar el mismo dato de "${entrada.name}".`);
      }
      nuevas[clave] = valor.trim();
    }
  }
  const borrar = elegidas === null || (Array.isArray(elegidas) && elegidas.length > 0);
  const sufijo = borrar || opciones['a_fondo'] === true ? 'sin-metadatos' : 'metadatos';
  const name = `${base(entrada.name)}-${sufijo}.tiff`;
  if (!inspeccionar && !borrar && !Object.keys(nuevas).length) {
    return { archivos: [{ name, blob: entrada.blob }] };
  }
  const operar = await (motorTiff ??= cargarTiff());
  const resultado = operar(await leerBlob(entrada.blob), entrada.blob.size, inspeccionar, JSON.stringify([elegidas, nuevas]));
  if (typeof resultado === 'string') {
    const { error, estado, ...informe } = JSON.parse(resultado);
    if (error) {
      const accion = inspeccionar ? 'abrir' : 'editar los metadatos de';
      throw new ErrorMotor(estado ?? 422, estado === 400 ? error : `No se ha podido ${accion} "${entrada.name}": ${error}`);
    }
    return { archivos: [], datos: { metadatos: [{ id, archivo: entrada.name, ...informe }] } };
  }
  try {
    return { archivos: [{ name, blob: aplicarParches(entrada.blob, resultado.toJs({ create_pyproxies: false })) }] };
  } finally {
    resultado.destroy();
  }
}
