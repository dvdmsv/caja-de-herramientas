import Swal from 'sweetalert2';
import { esInformable } from '../core/informe-fallos';
import { ErrorDeGuardado } from './preferencia-guardado';

/**
 * Avisos de la aplicación, con un aspecto único para todas las herramientas.
 * Los aciertos son discretos (un aviso que se va solo); los errores piden
 * atención y muestran el mensaje que devuelve el servidor.
 */

export function avisoExito(texto: string): void {
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: 'success',
    titleText: texto,
    showConfirmButton: false,
    timer: 2200,
    timerProgressBar: true,
    customClass: { popup: 'aviso-de-paso' },
  });
}

/**
 * Un aviso que informa sin interrumpir: como el de éxito, pero dura más, porque
 * suele traer algo que leer ("ese archivo no vale aquí"). Se detiene mientras el
 * ratón está encima.
 */
export function avisoInfo(texto: string): void {
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: 'info',
    title: texto,
    showConfirmButton: false,
    timer: 6000,
    timerProgressBar: true,
    didOpen: aviso => {
      aviso.addEventListener('mouseenter', Swal.stopTimer);
      aviso.addEventListener('mouseleave', Swal.resumeTimer);
    },
  });
}

export function avisoError(texto: string): void {
  Swal.fire({ icon: 'error', title: 'Algo ha fallado', text: texto, confirmButtonText: 'Entendido' });
}

/** Quien enseña el informe (`InformeService`); lo registra al arrancar. */
let verInforme: (() => void) | undefined;

export function ofrecerInforme(abrir: () => void): void {
  verInforme = abrir;
}

/**
 * Como `avisoError`, y con «Ver informe» si el fallo no es de los que arregla
 * quien lo usa (`esInformable`): ahí la persona puede contarlo si quiere.
 */
export function avisoFallo(err: unknown, respaldo: string): void {
  avisoErrorConInforme(mensajeDeError(err, respaldo), esInformable(err));
}

export function avisoErrorConInforme(texto: string, conInforme: boolean): void {
  if (!conInforme || !verInforme) {
    avisoError(texto);
    return;
  }
  void Swal.fire({
    icon: 'error', title: 'Algo ha fallado', text: texto, confirmButtonText: 'Entendido',
    showDenyButton: true, denyButtonText: 'Ver informe',
  }).then(({ isDenied }) => { if (isDenied) verInforme?.(); });
}

export function aviso(texto: string): void {
  Swal.fire({ icon: 'info', text: texto, confirmButtonText: 'Vale' });
}

export async function elegirArchivoDeCarpeta(nombres: string[]): Promise<number | null> {
  if (nombres.length < 2) return nombres.length ? 0 : null;
  const selector = document.createElement('select');
  selector.className = 'form-select';
  selector.setAttribute('aria-label', 'Archivo de la carpeta');
  nombres.forEach((nombre, indice) => selector.add(new Option(nombre, String(indice))));
  const respuesta = await Swal.fire({
    titleText: 'Elige un archivo de la carpeta',
    html: selector,
    confirmButtonText: 'Abrir archivo',
    showCancelButton: true,
    cancelButtonText: 'Cancelar',
    preConfirm: () => Number(selector.value),
  });
  return respuesta.isConfirmed ? respuesta.value ?? null : null;
}

/**
 * Pregunta antes de algo que no se puede deshacer del todo.
 *
 * Con `titleText` y no con `title`, que SweetAlert pinta como HTML: el título
 * puede llevar un nombre que venga de fuera, como el titular de un certificado,
 * y la página no tiene CSP que lo frene.
 */
export function confirmar(titulo: string, texto: string, aceptar: string): Promise<boolean> {
  return Swal.fire({
    icon: 'question',
    titleText: titulo,
    text: texto,
    showCancelButton: true,
    confirmButtonText: aceptar,
    cancelButtonText: 'Cancelar',
  }).then(respuesta => respuesta.isConfirmed);
}

/**
 * Pide la contraseña de un PDF protegido. `null` si se cancela. Va en un campo
 * de contraseña, y no se guarda en ningún sitio: sólo vive en la memoria del
 * documento abierto.
 */
export function pedirContrasena(nombre: string, incorrecta: boolean): Promise<string | null> {
  return Swal.fire({
    icon: incorrecta ? 'error' : 'question',
    title: incorrecta ? 'La contraseña no es correcta' : 'PDF protegido',
    text: incorrecta ? 'Vuelve a escribirla.' : `«${nombre}» pide una contraseña para abrirse.`,
    input: 'password',
    inputLabel: 'Contraseña',
    inputAttributes: { autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' },
    showCancelButton: true,
    confirmButtonText: 'Abrir',
    cancelButtonText: 'Cancelar',
    inputValidator: valor => (valor ? null : 'Escribe la contraseña.'),
  }).then(respuesta => (respuesta.isConfirmed ? String(respuesta.value) : null));
}

/** Extrae el mensaje que puede mostrarse al usuario, con un texto de respaldo. */
export function mensajeDeError(err: unknown, respaldo: string): string {
  if (err instanceof ErrorDeGuardado) return err.message;
  const detalle = (err as { error?: { error?: string } })?.error?.error;
  return typeof detalle === 'string' && detalle ? detalle : respaldo;
}
