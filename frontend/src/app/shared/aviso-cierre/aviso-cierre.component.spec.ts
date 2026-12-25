import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import type { Cierre } from '../../core/informe-fallos';
import { InformeService } from '../informe/informe.service';
import { AvisoCierreComponent } from './aviso-cierre.component';

describe('franja de cierre inesperado', () => {
  it('en el visor espera, salvo si se ha caído el motor', () => {
    const cierre = signal<Cierre | null>(null);
    TestBed.configureTestingModule({ providers: [{ provide: InformeService, useValue: { cierre } }] });
    const pantalla = TestBed.createComponent(AvisoCierreComponent);
    const pintar = (valor: Cierre | null, completa: boolean) => {
      cierre.set(valor);
      pantalla.componentRef.setInput('completa', completa);
      pantalla.detectChanges();
      return [...pantalla.nativeElement.querySelectorAll('button')].map((b: HTMLElement) => b.textContent);
    };
    expect(pintar(null, false)).toEqual([]);
    expect(pintar('aplicacion', true)).toEqual([]);
    expect(pintar('aplicacion', false)).toEqual(['Ver informe', 'Ahora no']);
    expect(pintar('motor', true)).toEqual(['Reiniciar', 'Ver informe', 'Ahora no']);
  });
});
