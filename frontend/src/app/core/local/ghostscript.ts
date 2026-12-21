import { Capacitor, registerPlugin } from '@capacitor/core';
import { CUOTA_LOCAL, MAXIMO_ARCHIVO } from './catalogo';
import { ErrorMotor, type EntradaMotor } from './tipos';
import { conTransferenciaNativa, leerSalidaNativa, type FaseNativa, type TransferenciaNativa } from './transferencia-nativa';

export interface PuenteGhostscript extends TransferenciaNativa {
  crear(opciones?: { entradaPreparada: 'grises' | 'linearizar' }): Promise<{ id: string }>;
  grises(opciones: { id: string }): Promise<{ size: number }>;
  pdfa?(opciones: { id: string; perfil: '1b' | '2b' }): Promise<{ size: number }>;
  linearizar?(opciones: { id: string }): Promise<{ size: number }>;
  reconstruir?(opciones: { id: string }): Promise<{ size: number }>;
}
const Ghostscript = registerPlugin<PuenteGhostscript>('Ghostscript');

export type OperacionPdfNativa = 'grises' | 'linearizar' | 'reconstruir' | 'pdfa1' | 'pdfa2';

export async function convertirGrises(
  entradas: EntradaMotor[], signal: AbortSignal,
  informar: (fase: FaseNativa, archivo: number, hechos?: number, total?: number) => void,
  puente?: PuenteGhostscript, operacion: OperacionPdfNativa = 'grises',
): Promise<EntradaMotor[]> {
  if (!puente && Capacitor.getPlatform() !== 'android') throw new Error('El motor de PDF requiere la aplicación instalada en Android.');
  const motor = puente ?? Ghostscript;
  if (!entradas.length) throw new Error('Selecciona al menos un PDF.');
  const entradaPreparada = operacion === 'grises' || operacion === 'linearizar' ? operacion : undefined;
  const maximo = entradaPreparada ? CUOTA_LOCAL : MAXIMO_ARCHIVO;
  for (const entrada of entradas) {
    if (!/\.pdf$/i.test(entrada.name)) throw new Error('Selecciona archivos PDF.');
    if (!entrada.blob.size) throw new ErrorMotor(422, 'El PDF está vacío.');
    if (entrada.blob.size > maximo) throw new ErrorMotor(413, `El PDF supera ${maximo / (1024 * 1024)} MB.`);
  }
  const ejecutar = operacion === 'pdfa1' || operacion === 'pdfa2'
    ? motor.pdfa && ((peticion: { id: string }) => motor.pdfa!({ ...peticion, perfil: operacion === 'pdfa1' ? '1b' : '2b' }))
    : motor[operacion];
  if (!ejecutar) throw new Error('La operación solicitada no está disponible en el motor de PDF.');
  let totalBytes = 0;
  const resultados: EntradaMotor[] = [];
  for (const [indice, entrada] of entradas.entries()) {
    const avance = (fase: FaseNativa, hechos?: number, total?: number) => informar(fase, indice + 1, hechos, total);
    // Las páginas auxiliares o la escritura previa a qpdf pueden ampliar un PDF ya validado.
    const transferencia: TransferenciaNativa = entradaPreparada && entrada.blob.size > MAXIMO_ARCHIVO ? {
      crear: () => motor.crear({ entradaPreparada }),
      escribir: opciones => motor.escribir(opciones),
      leer: opciones => motor.leer(opciones),
      liberar: opciones => motor.liberar(opciones),
    } : motor;
    const blob = await conTransferenciaNativa(transferencia, entrada.blob, signal, async id => {
      const { size } = await ejecutar.call(motor, { id });
      signal.throwIfAborted();
      if (!Number.isSafeInteger(size) || size <= 0 || size + totalBytes > CUOTA_LOCAL) {
        throw new Error('Los resultados superan 250 MB o están vacíos.');
      }
      return leerSalidaNativa(motor, id, size, 'application/pdf', signal, avance);
    }, avance);
    const name = operacion === 'grises' ? entrada.name.replace(/\.pdf$/i, '-grises.pdf')
      : operacion.startsWith('pdfa') ? entrada.name.replace(/\.pdf$/i, '-pdfa.pdf') : entrada.name;
    resultados.push({ name, blob });
    totalBytes += blob.size;
  }
  return resultados;
}
