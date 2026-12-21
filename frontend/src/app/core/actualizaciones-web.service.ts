import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import Swal from 'sweetalert2';

import { confirmar } from '../shared/notify';
import { identificarCompilacionWeb } from './compilacion-web';

const CLAVE = 'caja-actualizaciones-web';

function buscarAlAbrir(): boolean {
  try { return localStorage.getItem(CLAVE) === '1'; }
  catch { return false; }
}

@Injectable({ providedIn: 'root' })
export class ActualizacionesWebService {
  private readonly documento = inject(DOCUMENT);
  private readonly base = new URL(this.documento.baseURI);
  private readonly actual = identificarCompilacionWeb(this.documento, this.base);

  readonly admiteConsulta = this.actual !== null;
  readonly alAbrir = signal(buscarAlAbrir());
  readonly buscando = signal(false);
  readonly resultado = signal<'disponible' | 'al-dia' | 'error' | null>(null);

  cambiarAlAbrir(activada: boolean): void {
    if (activada) localStorage.setItem(CLAVE, '1');
    else localStorage.removeItem(CLAVE);
    this.alAbrir.set(activada);
  }

  async buscar(automatica = false): Promise<boolean> {
    if (!this.actual || this.buscando()) return false;
    this.buscando.set(true);
    this.resultado.set(null);
    try {
      const respuesta = await fetch(new URL('index.html', this.base), {
        cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(6000),
      });
      if (!respuesta.ok || !respuesta.headers.get('Content-Type')?.toLowerCase().startsWith('text/html')) {
        throw new Error('El servidor no ha devuelto la página de la aplicación.');
      }
      const plantilla = this.documento.createElement('template');
      plantilla.innerHTML = await respuesta.text();
      const remota = identificarCompilacionWeb(plantilla.content, this.base);
      if (!remota || !plantilla.content.querySelector('app-root')) {
        throw new Error('El servidor no ha devuelto una compilación de la aplicación.');
      }
      const disponible = this.actual.recursos !== remota.recursos;
      this.resultado.set(disponible ? 'disponible' : 'al-dia');
      return disponible;
    } catch {
      if (!automatica) this.resultado.set('error');
      return false;
    } finally {
      this.buscando.set(false);
    }
  }

  async iniciar(): Promise<void> {
    if (!this.alAbrir() || !await this.buscar(true) || !this.alAbrir() || Swal.isVisible()) return;
    const aviso = await Swal.fire({
      toast: true, position: 'top-end', icon: 'info', titleText: 'Nueva versión web disponible',
      confirmButtonText: 'Recargar', showCloseButton: true, timer: 9000,
    });
    if (aviso.isConfirmed) await this.recargar();
  }

  async recargar(): Promise<void> {
    if (await confirmar('¿Recargar con la nueva versión?', 'Guarda el trabajo que tengas abierto antes de recargar.', 'Recargar')) {
      this.documento.defaultView?.location.reload();
    }
  }
}
