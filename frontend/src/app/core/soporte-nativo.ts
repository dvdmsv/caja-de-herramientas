import { registerPlugin } from '@capacitor/core';

import type { CierreNativo } from './cierres';

export interface EntornoAndroid {
  version: string;
  compilacion: number;
  revision?: string;
  modelo?: string;
  android: string;
  sdk: number;
  webView?: string;
  arquitectura: string;
  memoriaMiB?: number;
  nucleos: number;
}

/** `SoportePlugin.java`. Sólo existe en la aplicación de Android. */
export const Soporte = registerPlugin<{
  entorno(): Promise<EntornoAndroid>;
  /** Cómo acabó la vez anterior, una sola vez; vacío si acabó bien. */
  cierre(): Promise<Exclude<CierreNativo, null>>;
  /** La hoja de compartir del sistema, con el texto tal cual. */
  compartir(opciones: { texto: string }): Promise<void>;
}>('Soporte');
