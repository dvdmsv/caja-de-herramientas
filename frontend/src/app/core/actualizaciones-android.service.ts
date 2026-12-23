import { Injectable, inject, signal } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import Swal from 'sweetalert2';

import { consultarPublicacionesAndroid, type CanalAndroid, type ConsultaAndroid, type PublicacionAndroid } from './actualizaciones-android';
import { InformacionAplicacionService } from './informacion-aplicacion.service';

interface PreferenciasActualizaciones {
  alAbrir: boolean;
  saltada: string | null;
  ultimaConsulta: number;
}

const CLAVE = 'caja-actualizaciones-android';
const DIA = 24 * 60 * 60 * 1000;
const Puente = registerPlugin<{
  canal(): Promise<CanalAndroid>;
  abrirTienda(): Promise<void>;
  abrirPublicacion(opciones: { version: string; apk: boolean }): Promise<void>;
}>('Actualizaciones');

function cargarPreferencias(): PreferenciasActualizaciones {
  try {
    const guardadas: Partial<PreferenciasActualizaciones> | null = JSON.parse(localStorage.getItem(CLAVE) ?? 'null');
    return {
      alAbrir: guardadas?.alAbrir === true,
      saltada: typeof guardadas?.saltada === 'string' ? guardadas.saltada : null,
      ultimaConsulta: typeof guardadas?.ultimaConsulta === 'number' ? guardadas.ultimaConsulta : 0,
    };
  } catch {
    return { alAbrir: false, saltada: null, ultimaConsulta: 0 };
  }
}

@Injectable({ providedIn: 'root' })
export class ActualizacionesAndroidService {
  private readonly informacion = inject(InformacionAplicacionService);
  private lecturaCanal?: Promise<CanalAndroid | null>;

  readonly canal = signal<CanalAndroid | null>(null);
  readonly version = signal<string | null>(null);
  readonly preferencias = signal(cargarPreferencias());
  readonly buscando = signal(false);
  readonly resultado = signal<ConsultaAndroid | null>(null);
  readonly error = signal('');

  async cargar(): Promise<void> {
    const [canal, identidad] = await Promise.all([this.cargarCanal(), this.informacion.identidad()]);
    this.canal.set(canal);
    this.version.set(identidad.version ?? null);
  }

  private cargarCanal(): Promise<CanalAndroid | null> {
    if (Capacitor.getPlatform() !== 'android') return Promise.resolve(null);
    return this.lecturaCanal ??= Puente.canal().catch(() => {
      this.lecturaCanal = undefined;
      return null;
    });
  }

  cambiar(cambios: Partial<PreferenciasActualizaciones>): void {
    const valor = { ...this.preferencias(), ...cambios };
    localStorage.setItem(CLAVE, JSON.stringify(valor));
    this.preferencias.set(valor);
  }

  async buscar(automatica = false): Promise<ConsultaAndroid | null> {
    if (this.buscando()) return null;
    this.buscando.set(true);
    this.error.set('');
    if (!automatica) this.resultado.set(null);
    try {
      await this.cargar();
      const canal = this.canal(), version = this.version();
      if (canal?.tipo === 'play') return null;
      if (!canal || !version) throw new Error('No se ha podido identificar la versión de Android instalada.');
      if (automatica) this.cambiar({ ultimaConsulta: Date.now() });
      const consulta = await consultarPublicacionesAndroid(version, canal.abi);
      this.resultado.set(consulta);
      return consulta;
    } catch (error) {
      if (!automatica) {
        this.error.set(error instanceof Error && error.name === 'Error' ? error.message
          : 'No se ha podido consultar GitHub. Comprueba la conexión e inténtalo de nuevo.');
      }
      return null;
    } finally {
      this.buscando.set(false);
    }
  }

  async iniciar(verNovedades: () => void): Promise<void> {
    const ajustes = this.preferencias();
    const edad = Date.now() - ajustes.ultimaConsulta;
    if (!ajustes.alAbrir || (edad >= 0 && edad < DIA)) return;
    const consulta = await this.buscar(true);
    const nueva = consulta?.nuevas[0];
    if (!nueva || this.preferencias().saltada === nueva.version || !this.preferencias().alAbrir || Swal.isVisible()) return;
    const aviso = await Swal.fire({
      toast: true, position: 'top-end', icon: 'info',
      titleText: `Android ${nueva.version} disponible`,
      confirmButtonText: 'Ver novedades', showCloseButton: true, timer: 9000,
    });
    if (aviso.isConfirmed) verNovedades();
  }

  abrirTienda(): Promise<void> {
    return Puente.abrirTienda();
  }

  abrirPublicacion(publicacion: PublicacionAndroid, descargar = false): Promise<void> {
    return Puente.abrirPublicacion({ version: publicacion.version, apk: descargar && publicacion.apkCompatible });
  }
}
