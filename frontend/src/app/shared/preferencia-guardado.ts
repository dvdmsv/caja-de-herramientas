export type CarpetaDeGuardado =
  { modo: 'carpeta'; disponible: false } |
  { modo: 'carpeta'; disponible: true; nombre: string };

export type JuntoAlOriginal = { modo: 'junto' };
export type PreferenciaDeGuardado = CarpetaDeGuardado | JuntoAlOriginal | { modo: 'preguntar' } | { modo: 'descargas' };

export class ErrorDeGuardado extends Error {}
export class ErrorDeCarpetaDeGuardado extends ErrorDeGuardado {}
