import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import { PdfService } from '../../../core/pdf.service';
import { DividirPdfComponent } from './dividir-pdf.component';

function herramienta() {
  const abrir = vi.fn();
  TestBed.configureTestingModule({ providers: [
    provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
    { provide: PdfService, useValue: { abrir } },
  ] });
  return { abrir, dividir: TestBed.createComponent(DividirPdfComponent).componentInstance };
}

it('una miniatura atrasada no modifica la selección del PDF que lo sustituye', async () => {
  const { abrir, dividir } = herramienta();
  let completar!: (imagen: string) => void;
  const anterior = { paginas: 2, cerrar: vi.fn(), imagen: vi.fn(() => new Promise<string>(resolve => { completar = resolve; })) };
  const actual = { paginas: 1, cerrar: vi.fn(), imagen: async () => 'página del PDF actual' };
  abrir.mockResolvedValueOnce(anterior).mockResolvedValueOnce(actual);

  const primeraApertura = dividir['abrir'](new File([], 'anterior.pdf'));
  await Promise.resolve();
  expect(anterior.imagen).toHaveBeenCalledOnce();
  await dividir['abrir'](new File([], 'actual.pdf'));
  completar('página del PDF anterior');
  await primeraApertura;

  expect(anterior.cerrar).toHaveBeenCalledOnce();
  expect(anterior.imagen).toHaveBeenCalledOnce();
  expect(dividir.miniaturas).toEqual(['página del PDF actual']);
  expect(dividir.rangos).toBe('1');
});

it('libera el PDF si la carga termina después de quitarlo de la cola', async () => {
  const { abrir, dividir } = herramienta();
  const documento = { paginas: 1, cerrar: vi.fn(), imagen: vi.fn() };
  let completar!: (archivo: typeof documento) => void;
  abrir.mockReturnValueOnce(new Promise(resolve => { completar = resolve; }));

  const apertura = dividir['abrir'](new File([], 'quitado.pdf'));
  dividir.alQuitarDocumento();
  completar(documento);
  await apertura;

  expect(documento.cerrar).toHaveBeenCalledOnce();
  expect(documento.imagen).not.toHaveBeenCalled();
  expect(dividir.paginas).toBe(0);
  expect(dividir.cargando).toBe(false);
});
