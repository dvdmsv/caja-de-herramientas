import { ErrorMotor, type ClaveFirma, type OpcionesMotor } from './tipos';

/** Con qué nombre viaja al motor la imagen de cada firma. */
export const CLAVES_FIRMA: readonly ClaveFirma[] = ['firma_id', 'firma_id_2'];

/** Las firmas de la petición: en `firmas` o, si es una sola, suelta entre las opciones. Como en `firmar.py`. */
export function firmasDe(opciones: OpcionesMotor): OpcionesMotor[] {
  const firmas = opciones['firmas'] === undefined ? [opciones] : opciones['firmas'];
  if (!Array.isArray(firmas) || firmas.some(firma => !firma || typeof firma !== 'object' || Array.isArray(firma))) {
    throw new ErrorMotor(400, 'La lista de firmas no es válida.');
  }
  if (!firmas.length) throw new ErrorMotor(400, 'Falta la firma: súbela o dibújala antes de continuar.');
  if (firmas.length > CLAVES_FIRMA.length) {
    throw new ErrorMotor(400, `Se pueden poner ${CLAVES_FIRMA.length} firmas como máximo.`);
  }
  return firmas;
}
