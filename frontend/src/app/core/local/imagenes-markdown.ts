import { CUOTA_LOCAL } from './catalogo';
import { bytesBase64 } from './transferencia-nativa';

export interface ImagenMarkdown {
  formato: string;
  datos: Uint8Array;
}

export function formatoIlustracion(bytes: Uint8Array): string | undefined {
  const cabecera = String.fromCharCode(...bytes.subarray(0, 12));
  if (cabecera.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (cabecera.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (cabecera.startsWith('GIF87a') || cabecera.startsWith('GIF89a')) return 'gif';
  if (cabecera.startsWith('RIFF') && cabecera.slice(8) === 'WEBP') return 'webp';
  return undefined;
}

export async function referenciaImagen(datos: Uint8Array<ArrayBuffer>): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const resumen = new Uint8Array(await crypto.subtle.digest('SHA-256', datos));
    return 'md-img-' + Array.from(resumen, valor => valor.toString(16).padStart(2, '0')).join('');
  }
  const { default: hash } = await import('hash.js');
  const resumen = hash.sha256();
  for (let i = 0; i < datos.length; i += 1024 * 1024) resumen.update(datos.subarray(i, i + 1024 * 1024));
  return 'md-img-' + resumen.digest('hex');
}

export function definicionesImagenesMarkdown(imagenes: ReadonlyMap<string, ImagenMarkdown>, usadas: Iterable<string>): string {
  const visibles = [...usadas].map(etiqueta => ({ etiqueta, ...imagenes.get(etiqueta)! }));
  const totalBase64 = visibles.reduce((total, { datos }) => total + Math.ceil(datos.length / 3) * 4, 0);
  if (totalBase64 > CUOTA_LOCAL) throw new Error('El resultado supera el límite de almacenamiento.');
  return visibles.map(({ etiqueta, formato, datos }) =>
    `[${etiqueta}]: data:image/${formato};base64,${bytesBase64(datos)}`).join('\n');
}
