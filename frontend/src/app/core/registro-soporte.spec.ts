import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { lastValueFrom } from 'rxjs';
import { RegistroSoporte, registroSoporteInterceptor } from './registro-soporte';

describe('diagnóstico de soporte', () => {
  it('registra la operación y el estado de los fallos sin incluir los datos de las peticiones', async () => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(withInterceptors([registroSoporteInterceptor])), provideHttpClientTesting(),
    ] });
    const http = TestBed.inject(HttpClient);
    const pruebas = TestBed.inject(HttpTestingController);
    const registro = TestBed.inject(RegistroSoporte);
    const ruta = '/api/tools/unir-pdf?id=privado';
    const peticion = lastValueFrom(http.post(ruta, { nombre: 'archivo-del-usuario.pdf' })).catch(error => error);
    pruebas.expectOne(ruta).flush({ error: 'contenido-del-error' }, { status: 422, statusText: 'Unprocessable Entity' });
    expect((await peticion).status).toBe(422);
    registro.anotar('/api/files/identificador-usuario/download', 404);
    registro.anotar('/api/tools/unir-pdf', 409);
    registro.anotar('/api/tools/nombre-no-reconocido', 400);
    const informe = registro.recientes().join('\n');
    expect(informe).toContain('Unir PDF · HTTP 422');
    expect(informe).toContain('Archivos · HTTP 404');
    expect(informe).not.toMatch(/privado|archivo-del-usuario|contenido-del-error|identificador|nombre-no-reconocido|HTTP 409/);
    pruebas.verify();
  });

  it('conserva los quince últimos fallos', () => {
    const registro = new RegistroSoporte();
    for (let estado = 500; estado < 520; estado++) registro.anotar('/api/tools/visor/guardar', estado);
    expect(registro.recientes()).toHaveLength(15);
    expect(registro.recientes()[0]).toContain('Visor de PDF · HTTP 505');
    expect(registro.recientes().at(-1)).toContain('Visor de PDF · HTTP 519');
  });
});
