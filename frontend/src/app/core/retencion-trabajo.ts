import type { Plazo } from './ajustes-escritorio';

export type RetencionTrabajo = Plazo | 'al_reiniciar' | null;

export function plazoEnSegundos(retencion: RetencionTrabajo): number {
  if (retencion === 'horas_2') return 2 * 60 * 60;
  return retencion === 'dia_1' ? 24 * 60 * 60 : 0;
}

export function esRetencionTrabajo(valor: unknown): valor is RetencionTrabajo {
  return valor === null || valor === 'al_reiniciar' || valor === 'horas_2' || valor === 'dia_1';
}
