import { AsyncPipe } from '@angular/common';
import { Component, HostListener, NgZone, inject, ChangeDetectionStrategy } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, firstValueFrom, map, startWith } from 'rxjs';
import { Capacitor } from '@capacitor/core';

import { EscritorioService } from './core/escritorio.service';
import { ActualizacionesAndroidService } from './core/actualizaciones-android.service';
import { ActualizacionesWebService } from './core/actualizaciones-web.service';
import { ApiService } from './core/api.service';
import { AvisosTrabajosService } from './core/avisos-trabajos.service';
import { BovedaService } from './core/boveda.service';
import { FavoritosService } from './core/favoritos.service';
import { TemaService } from './core/tema.service';
import { TrabajosService } from './core/trabajos.service';
import { UsoService } from './core/uso.service';
import { UsoSesion } from './core/api.service';
import { duracionDelPlazo } from './shared/uso';
import { MenuPrincipalComponent } from './shared/menu-principal/menu-principal.component';
import { AvisoCierreComponent } from './shared/aviso-cierre/aviso-cierre.component';
import { InformeService } from './shared/informe/informe.service';
import { UsoSesionComponent } from './shared/uso-sesion/uso-sesion.component';
import { SIN_SERVIDOR } from './core/plataforma';

@Component({
  selector: 'app-root',
  imports: [AsyncPipe, RouterOutlet, RouterLink, RouterLinkActive, MenuPrincipalComponent, UsoSesionComponent,
    AvisoCierreComponent],
  templateUrl: './app.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './app.component.css',
})
export class AppComponent {
  readonly local = SIN_SERVIDOR;
  readonly anio = new Date().getFullYear();
  readonly perfilAutor = 'https://github.com/dvdmsv';

  private readonly router = inject(Router);
  readonly tema = inject(TemaService);

  /** Dentro de la aplicación de Windows; en la web, inactivo. */
  readonly escritorio = inject(EscritorioService);
  readonly boveda = inject(BovedaService);
  readonly trabajos = inject(TrabajosService);
  readonly puedeAbrirAjustes = !SIN_SERVIDOR || Capacitor.getPlatform() === 'android';

  /** El plazo se le pregunta al servidor: en Windows lo elige *Ajustes → Espacio*. */
  readonly uso = inject(UsoService).uso;

  plazoEnElEquipo(uso: UsoSesion | null): string {
    if (!uso) return '';
    return uso.al_cerrar ? ' y se borran al volver a abrir la aplicación'
      : ` y se borran tras ${duracionDelPlazo(uso.plazo)} sin usarlos`;
  }

  plazoEnElServidor(uso: UsoSesion | null): string {
    return uso ? `${duracionDelPlazo(uso.plazo)} después de tu última actividad` : 'tras un tiempo sin actividad';
  }

  constructor() {
    // Dentro de la aplicación de Windows, recoge lo abierto con «Abrir con…».
    // En la web no hace nada.
    this.escritorio.iniciar();
    void inject(InformeService).iniciar();
    const zona = inject(NgZone);
    inject(AvisosTrabajosService).escucharApertura(() => {
      void zona.run(() => this.router.navigate(['/trabajos']));
    });
    void this.trabajos.recuperar();
    if (this.escritorio.activo) void this.trabajos.consultarSesionesAnteriores();
    if (SIN_SERVIDOR) {
      const favoritos = inject(FavoritosService);
      const api = inject(ApiService);
      void import('./core/local/android').then(m => m.iniciarAndroid({
        router: this.router, zona,
        entregar: archivos => this.escritorio.entregar(
          { herramienta: null, archivos }, m.abrirPdfRecibidoEnPortada(),
        ),
        limitesDeEntrada: async () => {
          const uso = await firstValueFrom(api.usoDeLaSesion());
          return { maximo: uso.archivo_maximo, libres: Math.max(0, uso.tope - uso.usado) };
        },
        favoritas: () => favoritos.herramientas.map(h => ({ slug: h.slug, nombre: h.nombre })),
        cambianFavoritas: favoritos.cambian,
      }));
      if (Capacitor.getPlatform() === 'android') {
        void inject(ActualizacionesAndroidService).iniciar(() => {
          void this.router.navigate(['/ajustes'], { fragment: 'actualizaciones-android' });
        });
      }
    } else if (!this.escritorio.activo) {
      void inject(ActualizacionesWebService).iniciar();
    }
  }

  get iconoTema(): string {
    return { sistema: 'bi-circle-half', claro: 'bi-sun', oscuro: 'bi-moon-stars' }[this.tema.preferencia];
  }

  get etiquetaTema(): string {
    return { sistema: 'automático', claro: 'claro', oscuro: 'oscuro' }[this.tema.preferencia];
  }

  /**
   * Hay pantallas, como el visor, que necesitan todo el alto: ahí no se pintan
   * ni la barra de navegación ni el pie.
   */
  readonly pantallaCompleta = this.router.events.pipe(
    filter(evento => evento instanceof NavigationEnd),
    startWith(null),
    map(() => this.rutaActual()?.snapshot.data?.['pantallaCompleta'] === true),
  );

  private rutaActual() {
    let ruta = this.router.routerState.root;
    while (ruta.firstChild) {
      ruta = ruta.firstChild;
    }
    return ruta;
  }

  /**
   * Estado del menú en pantallas estrechas. Lo lleva Angular y no el JavaScript
   * de Bootstrap, que no se carga: sólo se usaba para esto.
   */
  menuAbierto = false;

  /**
   * Como el resto de capas (menú de secciones, «Usar en…», vista previa). En
   * Android, además, el botón Atrás cierra lo abierto mandando este Escape
   * (`core/local/android.ts`): sin él, Atrás cambiaba de página con el menú
   * todavía desplegado.
   */
  @HostListener('document:keydown.escape')
  cerrarMenu(): void {
    this.menuAbierto = false;
  }
}
