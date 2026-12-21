import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

import { AVISO_DESDE_MS, puente } from './escritorio';
import { ESPERAS_DE_AVISO } from './ajustes-escritorio';
import { SIN_SERVIDOR } from './plataforma';

const CLAVE = 'caja-avisos-trabajos';
const AvisosAndroid = registerPlugin<{
  permiso(): Promise<{ permitido: boolean }>;
  pedirPermiso(): Promise<{ permitido: boolean }>;
  abrirAjustes(): Promise<void>;
  avisar(opciones: { id: string; titulo: string; cuerpo: string }): Promise<void>;
  addListener(evento: 'abrirTrabajos', listener: () => void): Promise<PluginListenerHandle>;
}>('AvisosTrabajos');

function cargarPreferencia(): { activa: boolean; desde: number } {
  try {
    const previo = JSON.parse(localStorage.getItem(CLAVE) ?? '{}');
    return {
      activa: previo?.activa === true,
      desde: ESPERAS_DE_AVISO.includes(previo?.desde) ? previo.desde : AVISO_DESDE_MS / 1000,
    };
  } catch {
    return { activa: false, desde: AVISO_DESDE_MS / 1000 };
  }
}

@Injectable({ providedIn: 'root' })
export class AvisosTrabajosService {
  private readonly documento = inject(DOCUMENT);
  private readonly navegador = this.documento.defaultView?.navigator;
  readonly android = SIN_SERVIDOR && Capacitor.getPlatform() === 'android';
  readonly disponible = this.android ||
    (!SIN_SERVIDOR && !puente() && typeof Notification !== 'undefined' && !!this.navegador?.serviceWorker);
  readonly preferencia = signal(cargarPreferencia());
  private registro?: Promise<ServiceWorkerRegistration>;

  private get rutaWorker(): URL {
    return new URL('assets/avisos-trabajos.js', this.documento.baseURI);
  }

  escucharApertura(abrir: () => void): void {
    if (this.android) {
      void AvisosAndroid.addListener('abrirTrabajos', abrir).catch(() => undefined);
    } else if (this.disponible) {
      this.navegador?.serviceWorker.addEventListener('message', evento => {
        const origen = evento.source as ServiceWorker | null;
        if (origen?.scriptURL === this.rutaWorker.href && evento.data === 'abrir-trabajos') abrir();
      });
    }
  }

  async permitido(): Promise<boolean> {
    if (!this.disponible) return false;
    return this.android ? (await AvisosAndroid.permiso()).permitido : Notification.permission === 'granted';
  }

  async activar(activa: boolean): Promise<boolean> {
    if (activa) {
      if (!this.disponible) return false;
      const concedido = this.android
        ? (await AvisosAndroid.pedirPermiso()).permitido
        : await Notification.requestPermission() === 'granted';
      if (!concedido) return false;
      if (!this.android) await this.registrarWorker();
    }
    this.guardar({ ...this.preferencia(), activa });
    return true;
  }

  cambiarEspera(desde: number): void {
    if (ESPERAS_DE_AVISO.includes(desde)) this.guardar({ ...this.preferencia(), desde });
  }

  abrirAjustesAndroid(): Promise<void> {
    return AvisosAndroid.abrirAjustes();
  }

  async avisar(id: string, herramienta: string, estado: 'completado' | 'parcial' | 'fallido', duracionMs: number): Promise<void> {
    const { activa, desde } = this.preferencia();
    if (!activa || !this.disponible || duracionMs < desde * 1000) return;

    const titulo = 'Caja de herramientas';
    const cuerpo = estado === 'completado' ? `${herramienta} ha terminado.`
      : estado === 'parcial' ? `${herramienta} ha terminado con incidencias.` : `${herramienta} no ha podido terminar.`;
    if (this.android) {
      await AvisosAndroid.avisar({ id, titulo, cuerpo });
    } else if (this.ventanaEnSegundoPlano() && await this.permitido()) {
      const worker = await this.workerActivo(await this.registrarWorker());
      if (worker && this.ventanaEnSegundoPlano() && this.preferencia().activa) {
        worker.postMessage({ tipo: 'trabajo-finalizado', id, titulo, cuerpo });
      }
    }
  }

  private ventanaEnSegundoPlano(): boolean {
    return this.documento.hidden || !this.documento.hasFocus();
  }

  private guardar(preferencia: { activa: boolean; desde: number }): void {
    localStorage.setItem(CLAVE, JSON.stringify(preferencia));
    this.preferencia.set(preferencia);
  }

  private registrarWorker(): Promise<ServiceWorkerRegistration> {
    return this.registro ??= this.navegador!.serviceWorker.register(this.rutaWorker).catch(error => {
      this.registro = undefined;
      throw error;
    });
  }

  private async workerActivo(registro: ServiceWorkerRegistration): Promise<ServiceWorker | null> {
    if (registro.active) return registro.active;
    const candidato = registro.installing ?? registro.waiting;
    if (!candidato) return null;
    return new Promise(resolve => {
      const revisar = () => {
        if (candidato.state === 'activated') terminar(candidato);
        else if (candidato.state === 'redundant') terminar(null);
      };
      const terminar = (worker: ServiceWorker | null) => {
        clearTimeout(reloj);
        candidato.removeEventListener('statechange', revisar);
        resolve(worker);
      };
      const reloj = setTimeout(() => terminar(null), 3000);
      candidato.addEventListener('statechange', revisar);
      revisar();
    });
  }
}
