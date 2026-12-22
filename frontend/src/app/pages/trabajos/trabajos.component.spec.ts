import { TestBed } from '@angular/core/testing';
import { TrabajosService } from '../../core/trabajos.service';
import { TrabajosComponent } from './trabajos.component';

describe('Trabajos', () => {
  it('escribe las fechas como en español, no en formato estadounidense', () => {
    TestBed.configureTestingModule({ providers: [{ provide: TrabajosService, useValue: {} }] });
    const pagina = TestBed.runInInjectionContext(() => new TrabajosComponent());

    expect(pagina.fecha(new Date(2026, 11, 22, 20, 42))).toBe('22/12/26, 20:42');
  });
});
