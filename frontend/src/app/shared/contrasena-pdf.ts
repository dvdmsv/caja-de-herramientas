// PyMuPDF admite hasta 40 caracteres al guardar. AES-256 en PDF usa hasta 127 bytes.
export const LONGITUD_MINIMA_PDF = 4;
export const LONGITUD_MAXIMA_PDF = 40;
export const MAXIMO_BYTES_CONTRASENA_PDF = 127;

export function errorContrasenaNueva(password: string): string | null {
  const longitud = [...password].length;
  if (longitud < LONGITUD_MINIMA_PDF || longitud > LONGITUD_MAXIMA_PDF) {
    return `La contraseña debe tener entre ${LONGITUD_MINIMA_PDF} y ${LONGITUD_MAXIMA_PDF} caracteres.`;
  }
  if (/[\u0000\uD800-\uDFFF]/u.test(password) || new TextEncoder().encode(password).length > MAXIMO_BYTES_CONTRASENA_PDF) {
    return `La contraseña debe ser texto válido, sin caracteres nulos, y ocupar como máximo ${MAXIMO_BYTES_CONTRASENA_PDF} bytes en UTF-8.`;
  }
  return null;
}
