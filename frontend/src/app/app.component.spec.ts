import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { AppComponent } from './app.component';
import { HERRAMIENTAS, agruparPorCategoria } from './core/tools';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  it('se crea', () => {
    expect(TestBed.createComponent(AppComponent).componentInstance).toBeTruthy();
  });

  it('lista en el menú todas las herramientas disponibles, agrupadas por categoría', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    const enlaces = fixture.nativeElement.querySelectorAll('#menuPrincipal .nav-link');
    // El menú las ordena por sección, no por el orden del catálogo.
    const esperadas = agruparPorCategoria().flatMap(grupo => grupo.herramientas);

    expect(esperadas.length).toBe(HERRAMIENTAS.filter(h => h.disponible).length);
    expect(enlaces.length).toBe(esperadas.length);
    esperadas.forEach((herramienta, i) => {
      expect(enlaces[i].textContent).toContain(herramienta.nombre);
    });
  });

  it('enseña lo que ocupa la sesión nada más entrar, sin haber usado ninguna herramienta', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    TestBed.inject(HttpTestingController).expectOne('/api/session/uso')
      .flush({ usado: 9 * 1024 * 1024, tope: 1024 ** 3, caduca: null, plazo: 7200, al_cerrar: false });
    fixture.detectChanges();

    const boton: HTMLElement = fixture.nativeElement.querySelector('app-uso-sesion .uso__boton');
    expect(boton.textContent).toContain('9,0 MB / 1,0 GB');
    expect(boton.getAttribute('aria-expanded')).toBe('false');
  });

  it('el pie dice el plazo que da el servidor, no uno escrito a mano', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const pie = () => (fixture.nativeElement.querySelector('footer').textContent as string).replace(/\s+/g, ' ');
    expect(pie()).toContain('tras un tiempo sin actividad');

    TestBed.inject(HttpTestingController).expectOne('/api/session/uso')
      .flush({ usado: 1024, tope: 1024 ** 3, caduca: null, plazo: 86400, al_cerrar: false });
    fixture.detectChanges();
    expect(pie()).toContain('se borran del servidor 1 día después de tu última actividad');

    const app = fixture.componentInstance;
    const uso = { plazo: 7200, al_cerrar: false } as Parameters<typeof app.plazoEnElEquipo>[0] & object;
    expect(app.plazoEnElEquipo(uso)).toBe(' y se borran tras 2 horas sin usarlos');
    expect(app.plazoEnElEquipo({ ...uso, al_cerrar: true })).toBe(' y se borran al volver a abrir la aplicación');
  });

  it('hay un botón por sección y ninguna empieza desplegada', () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();

    const secciones = fixture.nativeElement.querySelectorAll('.seccion__boton');
    expect(secciones.length).toBe(agruparPorCategoria().length);
    secciones.forEach((boton: HTMLElement) => {
      expect(boton.getAttribute('aria-expanded')).toBe('false');
      // Sin `aria-controls` el lector de pantalla no sabe qué panel abre.
      expect(boton.getAttribute('aria-controls')).toBeTruthy();
    });
  });
});
