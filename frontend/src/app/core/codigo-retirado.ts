import { DOCUMENT, inject } from '@angular/core';
import { NavigationError } from '@angular/router';

import { avisoError } from '../shared/notify';

const CLAVE = 'caja-recarga-por-codigo';
/** Si vuelve a faltar antes de esto, recargar no lo arregla. Después puede ser otro despliegue. */
const MARGEN = 30_000;

/** Lo que dice cada navegador (Chromium, Firefox y Safari) cuando no llega el trozo de una ruta. */
export const faltaElCodigo = (error: unknown): boolean =>
  /dynamically imported module|importing a module script failed/i.test(String((error as Error)?.message ?? error));

/**
 * Una pestaña abierta desde antes de un despliegue pide trozos de la versión
 * vieja, que ya no están: pulsar una herramienta no hacía nada ni avisaba. Se
 * carga la dirección entera, que llega con la versión nueva.
 *
 * Antes se comprueba que el servidor responde: sin conexión el fallo es el
 * mismo, y recargar cambiaría la página abierta por la de error del navegador.
 * Y sólo una vez seguida, para no recargar sin fin si el trozo no aparece.
 */
export async function alFallarLaNavegacion(fallo: NavigationError): Promise<void> {
  if (!faltaElCodigo(fallo.error)) return;
  const documento = inject(DOCUMENT);
  const destino = new URL(fallo.url.replace(/^\//, ''), documento.baseURI).href;
  const responde = await fetch(new URL('index.html', documento.baseURI), { cache: 'no-store' })
    .then(respuesta => respuesta.ok, () => false);
  if (responde && Date.now() - Number(sessionStorage.getItem(CLAVE)) > MARGEN) {
    sessionStorage.setItem(CLAVE, String(Date.now()));
    documento.defaultView?.location.assign(destino);
    return;
  }
  avisoError(responde
    ? 'No se ha podido abrir esta página. Recarga la aplicación y vuelve a intentarlo.'
    : 'No se ha podido abrir esta página: el servidor no responde. Comprueba la conexión y vuelve a intentarlo.');
}
