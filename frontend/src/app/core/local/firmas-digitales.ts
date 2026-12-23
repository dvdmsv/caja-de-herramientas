import { Capacitor, registerPlugin } from '@capacitor/core';
import { CUOTA_LOCAL, MAXIMO_ARCHIVO } from './catalogo';
import type { EntradaMotor, OpcionesMotor } from './tipos';
import type { PuenteGhostscript } from './ghostscript';
import { conTransferenciaNativa, leerSalidaNativa, type InformarFaseNativa } from './transferencia-nativa';

export interface PreferenciaAutoridadTiempo {
  predeterminada: string;
  personalizada: string | null;
}

export interface PuenteFirmas extends PuenteGhostscript {
  autoridadTiempo(): Promise<PreferenciaAutoridadTiempo>;
  guardarAutoridadTiempo(opciones: { url: string }): Promise<PreferenciaAutoridadTiempo>;
  certificado(o:OpcionesMotor):Promise<Record<string,unknown>>;
  elegirCertificado():Promise<{certificado:string}>;
  firmas(o:{id:string}):Promise<{firmas:unknown[]}>;
  firmar(o:OpcionesMotor&{id:string}):Promise<{size:number}>;
  tiempo(o:{id:string}):Promise<{size:number}>;
  metadatos(o:{id:string;ajustes:OpcionesMotor}):Promise<{size?:number;campos:unknown[];ubicacion:boolean;mime:string}>;
  office(o:{id:string;extension:string}):Promise<{size:number}>;
}
export const FirmasAndroid=registerPlugin<PuenteFirmas>('Ghostscript');
export async function operarFirma(
  entrada: EntradaMotor, modo: 'inspeccionar' | 'firmar' | 'tiempo' | 'metadatos' | 'office',
  opciones: OpcionesMotor, signal: AbortSignal, puente?: PuenteFirmas, informar?: InformarFaseNativa,
): Promise<{ firmas?: unknown[]; archivo?: EntradaMotor; metadatos?: { campos: unknown[]; ubicacion: boolean } }> {
  if (!puente && Capacitor.getPlatform() !== 'android') throw new Error('Esta operación requiere la aplicación Android.');
  if ((!['metadatos', 'office'].includes(modo) && !/\.pdf$/i.test(entrada.name)) ||
      !entrada.blob.size || entrada.blob.size > MAXIMO_ARCHIVO) {
    throw new Error('Selecciona un archivo de hasta 50 MB.');
  }
  const extension = entrada.name.split('.').at(-1)?.toLowerCase() ?? '';
  if (modo === 'office' && !['docx', 'doc', 'odt', 'rtf', 'txt', 'xlsx', 'xls', 'ods', 'pptx', 'ppt', 'odp'].includes(extension)) {
    throw new Error('El formato Office no está admitido.');
  }
  const motor = puente ?? FirmasAndroid;
  return conTransferenciaNativa(motor, entrada.blob, signal, async id => {
    if (modo === 'inspeccionar') return motor.firmas({ id });
    const metadatos = modo === 'metadatos' ? await motor.metadatos({ id, ajustes: opciones }) : undefined;
    if (metadatos && opciones['inspeccionar']) return { metadatos };
    const { size } = metadatos ?? (modo === 'office' ? await motor.office({ id, extension })
      : modo === 'tiempo' ? await motor.tiempo({ id }) : await motor.firmar({ ...opciones, id }));
    signal.throwIfAborted();
    if (size === undefined || !Number.isSafeInteger(size) || size <= 0 || size > CUOTA_LOCAL) {
      throw new Error('El resultado supera el tamaño permitido.');
    }
    const blob = await leerSalidaNativa(motor, id, size, metadatos?.mime ?? 'application/pdf', signal, informar);
    const name = modo === 'office' ? entrada.name.replace(/\.[^.]+$/, '.pdf')
      : modo === 'metadatos' ? entrada.name.replace(/(\.[^.]+)$/, '-metadatos$1')
        : entrada.name.replace(/\.pdf$/i, modo === 'tiempo' ? '-marca-de-tiempo.pdf' : '-firmado.pdf');
    return { archivo: { name, blob } };
  }, informar);
}
