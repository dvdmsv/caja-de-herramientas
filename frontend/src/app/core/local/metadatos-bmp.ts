import { guardarBmp } from './formatos-imagen';
import { lienzo } from './imagenes';
import { base } from './pdf';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

const DATOS_BMP = 'bmp:datos';

async function datosAdicionales(blob: Blob): Promise<boolean> {
  const cabecera = new DataView(await blob.slice(0, 138).arrayBuffer());
  if (cabecera.byteLength < 26 || cabecera.getUint16(0) !== 0x424d) {
    throw new ErrorMotor(422, 'El archivo no es un BMP válido.');
  }
  const dib = cabecera.getUint32(14, true);
  if (cabecera.getUint32(6, true) !== 0
      || (dib >= 124 && cabecera.byteLength >= 138 && cabecera.getUint32(130, true) > 0)) return true;
  const offset = cabecera.getUint32(10, true);
  if (dib === 12) {
    const ancho = cabecera.getUint16(18, true), alto = cabecera.getUint16(20, true);
    const bits = cabecera.getUint16(24, true);
    return blob.size > offset + Math.ceil(ancho * bits / 32) * 4 * alto;
  }
  if (dib < 40 || cabecera.byteLength < 54) return false;
  const compresion = cabecera.getUint32(30, true);
  if ([0, 3, 6].includes(compresion)) {
    const ancho = cabecera.getInt32(18, true), alto = Math.abs(cabecera.getInt32(22, true));
    const bits = cabecera.getUint16(28, true);
    return blob.size > offset + Math.ceil(ancho * bits / 32) * 4 * alto;
  }
  const tamano = cabecera.getUint32(34, true);
  return tamano > 0 && blob.size > offset + tamano;
}

export async function metadatosBmp({ slug, archivos: [entrada], opciones }: PeticionMotor): Promise<ResultadoMotor> {
  const canvas = await lienzo(entrada.blob);
  const id = opciones.file_ids?.[0] ?? '0';
  if (slug.endsWith('/inspeccionar')) {
    const campos = await datosAdicionales(entrada.blob) ? [{
      clave: DATOS_BMP, etiqueta: 'Datos adicionales del BMP', valor: 'un bloque incrustado en el archivo',
      texto: '', editable: false,
    }] : [];
    return { archivos: [], datos: { metadatos: [{ id, archivo: entrada.name, campos, ubicacion: false }] } };
  }
  const seleccion = opciones['seleccion'] as Record<string, unknown> | null | undefined;
  const cambios = opciones['cambios'] as Record<string, unknown> | null | undefined;
  const elegidas = seleccion == null ? null : seleccion[id] ?? [];
  if (elegidas !== null && (!Array.isArray(elegidas) || elegidas.some(clave => typeof clave !== 'string'))) {
    throw new ErrorMotor(400, 'La selección de metadatos no es válida.');
  }
  if (Object.keys(cambios?.[id] ?? {}).length) throw new ErrorMotor(400, 'Los datos adicionales del BMP sólo se pueden quitar.');
  const borrar = elegidas === null || elegidas.length > 0;
  const blob = borrar ? guardarBmp(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)) : entrada.blob;
  return { archivos: [{ name: `${base(entrada.name)}-${borrar ? 'sin-metadatos' : 'metadatos'}.bmp`, blob }] };
}
