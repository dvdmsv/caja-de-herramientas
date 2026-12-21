import { Injectable } from '@angular/core';

import { puente } from './escritorio';
import { nuevoId } from './ids';

const CLAVE = 'toolbox.session';

/**
 * Identidad anónima del navegador.
 *
 * El servidor guarda los archivos en una carpeta por sesión, así que este id es
 * lo único que separa tus archivos de los de otra persona. Se genera en el
 * cliente y se conserva entre visitas; no identifica a nadie.
 *
 * En la aplicación de Windows, en cambio, **cada ventana lleva la suya**
 * (`sessionStorage`, que no se comparte entre ventanas): con una sesión común,
 * dos ventanas trabajarían sobre los mismos archivos y «Empezar de cero» en una
 * se llevaría los de la otra. Una ventana vacía puede adoptar una sesión
 * anterior que el backend de escritorio haya conservado tras el reinicio.
 */
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly almacen = (): Storage => (puente() ? sessionStorage : localStorage);

  readonly id: string = this.cargarOCrear();

  /** Descarta el id actual y empieza de cero (los archivos del servidor quedan huérfanos y caducan solos). */
  renovar(): string {
    const nuevo = nuevoId();
    this.guardar(nuevo);
    return nuevo;
  }

  permiteRecuperar(): boolean {
    // La recarga debe poder encontrar el nuevo identificador en esta ventana.
    return !!puente() && this.leer() === this.id;
  }

  abrirEnVentana(id: string): void {
    if (!this.permiteRecuperar() || !/^[0-9a-f]{32}$/.test(id)) {
      throw new Error('No se puede recuperar la sesión en esta ventana.');
    }
    sessionStorage.setItem(CLAVE, id);
  }

  private cargarOCrear(): string {
    const guardado = this.leer();
    if (guardado && /^[0-9a-f]{32}$/.test(guardado)) {
      return guardado;
    }
    const nuevo = nuevoId();
    this.guardar(nuevo);
    return nuevo;
  }

  private leer(): string | null {
    try {
      return this.almacen().getItem(CLAVE);
    } catch {
      return null; // modo privado o almacenamiento bloqueado
    }
  }

  private guardar(id: string): void {
    try {
      this.almacen().setItem(CLAVE, id);
    } catch {
      /* sin persistencia: la sesión durará lo que dure la pestaña */
    }
  }
}
