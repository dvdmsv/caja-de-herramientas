import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { HomeComponent } from './home.component';

const ventana = globalThis as { __TAURI_INTERNALS__?: unknown };

function texto(selector: string): string {
  const fixture = TestBed.createComponent(HomeComponent);
  fixture.detectChanges();
  return (fixture.nativeElement as HTMLElement).querySelector(selector)!.textContent!.replace(/\s+/g, ' ').trim();
}

describe('HomeComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  }));
  afterEach(() => { delete ventana.__TAURI_INTERNALS__; });

  it('se presenta con todo lo que trata, no sólo PDF e imágenes', () => {
    expect(texto('h1')).toBe('Herramientas para tus archivos');
    expect(texto('.portada__subtitulo')).toContain('PDF, imágenes y documentos, sin registro y sin instalar nada.');
  });

  it('en la aplicación de Windows, que sí se instala, no dice lo contrario', () => {
    ventana.__TAURI_INTERNALS__ = { invoke: () => Promise.resolve(null) };
    const subtitulo = texto('.portada__subtitulo');
    expect(subtitulo).toContain('en tu ordenador.');
    expect(subtitulo).not.toContain('sin instalar');
  });
});
