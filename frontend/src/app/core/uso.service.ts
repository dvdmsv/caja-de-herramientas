import { DOCUMENT } from '@angular/common';
import { Injectable, NgZone, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { BehaviorSubject, Observable, Subject, defer, finalize, shareReplay, tap } from 'rxjs';

import { ApiService, UsoSesion } from './api.service';
import { SIN_SERVIDOR } from './plataforma';
import { vencimientoLocal } from './local/sesion-trabajo';

/**
 * Cuánto ocupa la sesión en el servidor, para poder enseñarlo en todo momento.
 *
 * Lo pinta el indicador de la barra superior, que pregunta al arrancar, y lo
 * refrescan las páginas de herramienta cuando algo ha cambiado: al subir y al
 * terminar un trabajo. También se pregunta al volver a la pestaña, porque la
 * sesión puede haber caducado mientras tanto. No se consulta sola cada poco:
 * preguntar por preguntar gastaría más de lo que informa.
 */
@Injectable({ providedIn: 'root' })
export class UsoService {
  private readonly api = inject(ApiService);
  private readonly documento = inject(DOCUMENT);
  private readonly estado = new BehaviorSubject<UsoSesion | null>(null);
  private readonly vaciadaAhora = new Subject<'manual' | 'caducidad'>();
  private readonly vuelve = new Subject<void>();
  private readonly borrando = signal(false);
  private borrado?: Observable<void>;
  private activaEnAndroid = true;
  private estabaEnPrimerPlano = this.enPrimerPlano;

  readonly uso: Observable<UsoSesion | null> = this.estado.asObservable();
  readonly vaciando = this.borrando.asReadonly();
  readonly vuelveAlPrimerPlano = this.vuelve.asObservable();

  /**
   * Avisa de que la sesión se ha vaciado, venga de donde venga la orden. Las
   * páginas de herramienta lo escuchan para soltar sus colas: si se vacía
   * desde la barra, sus archivos ya no existen en el servidor.
   */
  readonly vaciada = this.vaciadaAhora.asObservable();

  constructor() {
    if (SIN_SERVIDOR) vencimientoLocal.subscribe(() => {
      this.api.olvidarOrigenes();
      this.alVaciar('caducidad');
    });
    this.documento.addEventListener('visibilitychange', () => this.cambiarVisibilidad());
    if (SIN_SERVIDOR && Capacitor.getPlatform() === 'android') {
      const zona = inject(NgZone);
      void import('@capacitor/app').then(async ({ App }) => {
        let notificado = false;
        const actualizar = ({ isActive }: { isActive: boolean }) => zona.run(() => {
          notificado = true;
          this.activaEnAndroid = isActive;
          this.cambiarVisibilidad();
        });
        await App.addListener('appStateChange', actualizar);
        const estado = await App.getState();
        if (!notificado && typeof estado?.isActive === 'boolean') actualizar(estado);
      }).catch(() => undefined);
    }
  }

  get enPrimerPlano(): boolean {
    return this.activaEnAndroid && this.documento.visibilityState === 'visible';
  }

  private cambiarVisibilidad(): void {
    const antes = this.estabaEnPrimerPlano;
    this.estabaEnPrimerPlano = this.enPrimerPlano;
    if (this.estabaEnPrimerPlano && !antes) {
      this.refrescar();
      this.vuelve.next();
    }
  }

  refrescar(): void {
    this.api.usoDeLaSesion().subscribe({
      next: uso => this.estado.next(uso),
      // Si falla, simplemente no se enseña: es un dato de cortesía, no algo
      // sin lo que la herramienta no pueda funcionar.
      error: () => this.estado.next(null),
    });
  }

  /** Borra todos los archivos de la sesión en el servidor. */
  vaciar(): Observable<void> {
    return defer(() => {
      this.borrando.set(true);
      return this.borrado ??= this.api.limpiarSesion().pipe(
        tap(() => this.alVaciar('manual')),
        finalize(() => {
          this.borrado = undefined;
          this.borrando.set(false);
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    });
  }

  /** La sesión se ha quedado vacía: se sabe sin preguntar. El tope no cambia. */
  private alVaciar(motivo: 'manual' | 'caducidad'): void {
    const actual = this.estado.value;
    this.estado.next(actual ? { ...actual, usado: 0, caduca: null } : null);
    this.vaciadaAhora.next(motivo);
  }
}
