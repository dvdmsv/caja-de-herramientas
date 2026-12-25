import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { lastValueFrom } from 'rxjs';

import { CierresService } from './cierres';
import { CLAVE_FALLOS } from './informe-fallos';
import { RegistroSoporte, registroSoporteInterceptor } from './registro-soporte';

describe('diagnóstico de soporte', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it('registra la operación, el estado y la causa sin incluir los datos de las peticiones', async () => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(withInterceptors([registroSoporteInterceptor])), provideHttpClientTesting(),
    ] });
    const http = TestBed.inject(HttpClient);
    const pruebas = TestBed.inject(HttpTestingController);
    const registro = TestBed.inject(RegistroSoporte);
    const cierres = TestBed.inject(CierresService);

    const subida = lastValueFrom(http.post('/api/files', null));
    pruebas.expectOne('/api/files').flush({ files: [{ id: 'identificador', name: 'NOMINA-JUAN-12345678Z.pdf', size: 60e6 }] });
    await subida;

    const ruta = '/api/tools/unir-pdf?id=privado';
    const peticion = lastValueFrom(http.post(ruta, { file_ids: ['identificador'], contrasena: 'clave-secreta' })).catch(error => error);
    expect(cierres.enMarcha()?.operacion).toBe('unir-pdf');
    pruebas.expectOne(ruta).flush({ error: 'contenido-del-error', causa: { tipo: 'KeyError', puntos: ['api/tools/unir_pdf:9 unir', 'clave-secreta'] } },
      { status: 422, statusText: 'Unprocessable Entity' });
    expect((await peticion).status).toBe(422);
    expect(cierres.enMarcha()).toBeUndefined();
    expect(sessionStorage).toHaveLength(0);

    registro.anotarRespuesta('/api/files/identificador-usuario/download', 404);
    registro.anotarRespuesta('/api/tools/unir-pdf', 409);
    registro.anotarRespuesta('/api/tools/nombre-no-reconocido', 400);
    const informe = registro.texto([]);
    expect(informe).toContain('Unir PDF · HTTP 422 · 1 archivo (pdf), 50-100 MB\n  KeyError · api/tools/unir_pdf:9 unir');
    expect(informe).toContain('Archivos · HTTP 404');
    const privado = /privado|NOMINA|JUAN|12345678|contenido-del-error|identificador|nombre-no-reconocido|HTTP 409|secreta/;
    expect(informe).not.toMatch(privado);
    expect(localStorage.getItem(CLAVE_FALLOS)).not.toMatch(privado);
    pruebas.verify();
  });

  it('conserva los quince últimos fallos entre visitas y se pueden borrar', () => {
    const registro = new RegistroSoporte();
    for (let estado = 500; estado < 520; estado++) registro.anotarRespuesta('/api/tools/visor/guardar', estado);
    const guardados = new RegistroSoporte().fallos();
    expect(guardados.map(({ estado }) => estado)).toEqual(Array.from({ length: 15 }, (_, i) => 505 + i));
    registro.borrar();
    expect(new RegistroSoporte().fallos()).toEqual([]);
    expect(registro.texto([])).toContain('Sin fallos registrados');
  });
});
