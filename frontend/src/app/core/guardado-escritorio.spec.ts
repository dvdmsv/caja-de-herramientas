import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, lastValueFrom } from 'rxjs';
import { ApiService, ArchivoServidor } from './api.service';
import { recogerAbiertos } from './escritorio';
import { EscritorioService } from './escritorio.service';
import { anotarOrigen, type OrigenArchivo } from './origen-archivo';
import { SessionService } from './session.service';

describe('guardar junto al archivo original', () => {
  it('recupera el origen de un resultado en la misma ventana tras volver a cargar la interfaz', async () => {
    const guardar = vi.fn(async () => true);
    const preparar = (id: string) => {
      TestBed.configureTestingModule({ providers: [
        provideHttpClient(), provideHttpClientTesting(),
        { provide: SessionService, useValue: { id } },
        { provide: EscritorioService, useValue: { guardar, activo: true } },
      ] });
      return { api: TestBed.inject(ApiService), http: TestBed.inject(HttpTestingController) };
    };
    const id = 'a'.repeat(32);
    const ruta = 'C:/Informes/original.pdf';
    const archivo = new File(['datos'], 'original.pdf');
    anotarOrigen(archivo, { plataforma: 'windows', ruta });
    const entrada = { id: 'entrada', name: archivo.name, size: 5, generated: false };
    const salida = { ...entrada, id: 'salida', name: 'reducido.pdf', generated: true };
    const recuperada = { ...salida, id: 'salida-interrumpida' };
    const blob = new Blob(['PDF']);
    try {
      const primera = preparar(id);
      const subida = lastValueFrom(primera.api.subir([archivo]));
      primera.http.expectOne('/api/files').flush({ files: [entrada] });
      await subida;
      const trabajo = firstValueFrom(primera.api.ejecutar('comprimir-pdf', { file_ids: [entrada.id] }));
      primera.http.expectOne('/api/tools/comprimir-pdf').flush({ files: [salida] });
      await trabajo;
      primera.http.verify();

      TestBed.resetTestingModule();
      const recarga = preparar(id);
      const descarga = firstValueFrom(recarga.api.descargar(salida));
      recarga.http.expectOne('/api/files/salida/download').flush(blob);
      await descarga;
      expect(guardar).toHaveBeenLastCalledWith(blob, salida.name, ruta);
      const historial = firstValueFrom(recarga.api.historialDeTrabajos());
      recarga.http.expectOne('/api/session/trabajos').flush({ trabajos: [{
        id: 'trabajo', herramienta: 'Comprimir PDF', inicio: 1, estado: 'en-curso',
        archivos: [recuperada], tuvoArchivos: true,
        origenes: [{ archivos: [recuperada.id], documentos: [entrada.id] }],
      }] });
      await historial;
      const descargaRecuperada = firstValueFrom(recarga.api.descargar(recuperada));
      recarga.http.expectOne('/api/files/salida-interrumpida/download').flush(blob);
      await descargaRecuperada;
      expect(guardar).toHaveBeenLastCalledWith(blob, recuperada.name, ruta);
      recarga.http.verify();

      TestBed.resetTestingModule();
      const otra = preparar('b'.repeat(32));
      const sinOrigen = firstValueFrom(otra.api.descargar(salida));
      otra.http.expectOne('/api/files/salida/download').flush(blob);
      await sinOrigen;
      expect(guardar).toHaveBeenLastCalledWith(blob, salida.name, undefined);
      otra.http.verify();
    } finally {
      sessionStorage.removeItem(`caja-origen:${id}:${entrada.id}`);
      sessionStorage.removeItem(`caja-origen:${id}:${salida.id}`);
      sessionStorage.removeItem(`caja-origen:${id}:${recuperada.id}`);
    }
  });

  it('mantiene el origen de cada resultado aunque llegue otra carpeta antes de descargar', async () => {
    const guardar = vi.fn(async () => true);
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(), provideHttpClientTesting(), { provide: EscritorioService, useValue: { guardar, activo: true } },
    ] });
    const api = TestBed.inject(ApiService);
    const http = TestBed.inject(HttpTestingController);
    const rutas = ['C:/A/original.pdf', 'C:/B/original.pdf'];
    const llegadas = await recogerAbiertos({ invoke: async comando => comando === 'archivos_pendientes'
      ? rutas.map(ruta => ({ herramienta: null, rutas: [ruta] }))
      : new Uint8Array([1]).buffer });
    const resultados: ArchivoServidor[] = [];
    for (const [i, llegada] of llegadas.entries()) {
      const subida = lastValueFrom(api.subir(llegada.archivos));
      const entrada = { id: 'entrada' + i, name: 'original.pdf', size: 1, generated: false };
      http.expectOne('/api/files').flush({ files: [entrada] });
      await subida;
      const trabajo = firstValueFrom(api.ejecutar('comprimir-pdf', { file_ids: [entrada.id] }));
      const salida = { ...entrada, id: 'salida' + i, generated: true };
      http.expectOne('/api/tools/comprimir-pdf').flush({ files: [salida] });
      resultados.push((await trabajo).files[0]);
    }
    for (const [i, salida] of resultados.entries()) {
      const descarga = firstValueFrom(api.descargar(salida));
      const blob = new Blob(['pdf']);
      http.expectOne('/api/files/' + salida.id + '/download').flush(blob);
      await descarga;
      expect(guardar).toHaveBeenLastCalledWith(blob, salida.name, rutas[i]);
    }
    http.verify();
  });

  it('conserva la carpeta si coinciden los directorios y separa los lotes con orígenes distintos', async () => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(), provideHttpClientTesting(), { provide: EscritorioService, useValue: { activo: false } },
    ] });
    const api = TestBed.inject(ApiService);
    const http = TestBed.inject(HttpTestingController);
    const guardar = vi.spyOn(api, 'guardarArchivo').mockResolvedValue();
    const a = new File(['datos'], 'igual.pdf');
    const rechazado = new File([], 'igual.pdf');
    const b = new File(['datos'], 'otro.pdf');
    const ajeno = new File(['datos'], 'externo.pdf');
    const carpeta = {} as FileSystemDirectoryHandle;
    const mismaEntrada = { isSameEntry: async (otro: FileSystemHandle) => otro === carpeta } as FileSystemDirectoryHandle;
    const origen: OrigenArchivo = { plataforma: 'web', carpeta: mismaEntrada };
    anotarOrigen(a, origen);
    anotarOrigen(b, { plataforma: 'web', carpeta });
    anotarOrigen(ajeno, { plataforma: 'web', carpeta: {} as FileSystemDirectoryHandle });
    const registro = (id: string, name = 'resultado.pdf'): ArchivoServidor => ({ id, name, size: 1, generated: true });

    const subida = lastValueFrom(api.subir([rechazado, a, b, ajeno]));
    http.expectOne('/api/files').flush({ files: [registro('a'), registro('b'), registro('ajeno')],
      rechazados: [{ indice: 0, name: rechazado.name, error: 'Vacío' }] });
    await subida;

    const comun = firstValueFrom(api.ejecutar('unir-pdf', { file_ids: ['a', 'b'] }));
    http.expectOne('/api/tools/unir-pdf').flush({ files: [registro('comun')] });
    await comun;
    const mezclado = firstValueFrom(api.ejecutar('unir-pdf', { file_ids: ['a', 'ajeno'] }));
    http.expectOne('/api/tools/unir-pdf').flush({ files: [registro('mezclado')] });
    await mezclado;
    const zip = firstValueFrom(api.empaquetar(['comun'], 'paginas.zip'));
    http.expectOne('/api/files/zip').flush({ files: [registro('zip', 'paginas.zip')] });
    await zip;

    for (const [id, nombre, esperado] of [
      ['comun', 'resultado.pdf', origen], ['mezclado', 'resultado.pdf', undefined], ['zip', 'paginas.zip', origen],
    ] as const) {
      const descarga = firstValueFrom(api.descargar(registro(id, nombre)));
      const blob = new Blob(['contenido']);
      http.expectOne(`/api/files/${id}/download`).flush(blob);
      await descarga;
      expect(guardar).toHaveBeenLastCalledWith(blob, nombre, esperado);
    }
    http.verify();
  });
});
