import '@angular/compiler';
import 'fake-indexeddb/auto';
import { HttpHeaders, HttpRequest } from '@angular/common/http';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as m from 'mupdf';
import { AlmacenLocal } from '../../src/app/core/local/almacen';
import { LocalService } from '../../src/app/core/local/local.service';
import { abrirPdf, ejecutarPdf, guardarPdf } from '../../src/app/core/local/pdf';
import { ErrorMotor, type EntradaMotor, type PeticionMotor } from '../../src/app/core/local/tipos';

const reconstruir = vi.hoisted(() => vi.fn());
vi.mock('../../src/app/core/local/ghostscript', () => ({ convertirGrises: reconstruir }));

let servicio: LocalService;
let muestra: EntradaMotor;
const ruta = '/api/tools/aplanar-pdf';
const cancelar = '/api/progreso/aplanado/cancelar';

function peticion(url: string, datos?: unknown) {
  const headers = new HttpHeaders({ 'X-Trabajo-Id': 'aplanado' });
  return servicio.atender(new HttpRequest('POST', url, datos, { headers }), new AbortController().signal);
}

async function subir(...archivos: EntradaMotor[]): Promise<string[]> {
  const form = new FormData();
  archivos.forEach(({ name, blob }) => form.append('files', blob, name));
  const { files } = await peticion('/api/files', form) as { files: { id: string }[] };
  return files.map(({ id }) => id);
}

beforeEach(async () => {
  reconstruir.mockReset();
  const bytes = await readFile(new URL('../../../docs/paridad/dividir-referencia.pdf', import.meta.url));
  muestra = { name: 'formulario.pdf', blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }) };
  servicio = new LocalService();
  await new AlmacenLocal().eliminar();
  vi.stubGlobal('Worker', class {
    onmessage?: (evento: MessageEvent) => void;
    postMessage(peticion: PeticionMotor) {
      void ejecutarPdf(m, peticion, () => {}).then(
        resultado => this.onmessage?.(new MessageEvent('message', { data: { tipo: 'resultado', resultado } })),
        error => this.onmessage?.(new MessageEvent('message', {
          data: { tipo: 'error', mensaje: error.message, estado: error instanceof ErrorMotor ? error.estado : 422 },
        })),
      );
    }
    terminate() {}
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('retiene la apariencia del texto y de una casilla al guardar un PDF con huecos en la xref', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/aplanar-referencia.pdf', import.meta.url));
  const [id] = await subir({ name: 'solicitud.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const { files: [archivo] } = await peticion(ruta, { file_ids: [id] }) as { files: { id: string }[] };
  const documento = await abrirPdf(m, await new AlmacenLocal().leer(archivo.id));
  try {
    const pagina = documento.loadPage(0);
    const texto = pagina.toStructuredText();
    const pixeles = pagina.toPixmap(m.Matrix.identity, m.ColorSpace.DeviceRGB, false);
    try {
      expect(pagina.getWidgets()).toHaveLength(0);
      expect(pagina.getAnnotations()).toHaveLength(0);
      expect(texto.asText()).toContain('Ada Lovelace');
      const punto = 140 * pixeles.getStride() + 20 * pixeles.getNumberOfComponents();
      expect(Array.from(pixeles.getPixels().subarray(punto, punto + 3))).toEqual([0, 0, 0]);
    } finally { pixeles.destroy(); texto.destroy(); pagina.destroy(); }
  } finally { documento.destroy(); }
});

it('reconstruye el árbol con recuentos incorrectos y conserva las tres hojas del formulario', async () => {
  const bytes = await readFile(new URL('../../../docs/paridad/aplanar-recuento-referencia.pdf', import.meta.url));
  const entrada = { name: 'recuento.pdf', blob: new Blob([new Uint8Array(bytes)]) };
  // qpdf reescribe los objetos y conserva los Count declarados, que MuPDF debe volver a corregir.
  reconstruir.mockResolvedValueOnce([entrada]);
  const [id] = await subir(entrada);
  const resultado = await peticion(ruta, { file_ids: [id], anotaciones: false }) as {
    files: { id: string }[]; reparados: string[];
  };
  expect(reconstruir).toHaveBeenCalledOnce();
  expect(resultado.reparados).toEqual(['recuento.pdf']);
  const doc = await abrirPdf(m, await new AlmacenLocal().leer(resultado.files[0].id));
  try {
    expect(doc.countPages()).toBe(3);
    for (const [i, texto] of ['Solicitud de prueba', 'Hoja 2', 'Hoja 3'].entries()) {
      const pagina = doc.loadPage(i), contenido = pagina.toStructuredText();
      try {
        expect(contenido.asText()).toContain(texto);
        expect(pagina.getWidgets()).toHaveLength(0);
        if (i === 0) {
          expect(contenido.asText()).toContain('Ada Lovelace');
          expect(pagina.getAnnotations().map(a => a.getType())).toEqual(['Square']);
        }
      } finally { contenido.destroy(); pagina.destroy(); }
    }
  } finally { doc.destroy(); }
});

it('vuelve a intentar el aplanado si falla al leer los campos', async () => {
  const [id] = await subir(muestra);
  const leer = vi.spyOn(m.PDFDocument.prototype, 'loadPage').mockImplementationOnce(() => {
    throw new Error('No se puede leer esta página del formulario');
  });
  reconstruir.mockResolvedValueOnce([muestra]);
  const resultado = await peticion(ruta, { file_ids: [id] }) as { reparados: string[] };
  expect(leer).toHaveBeenCalled();
  expect(reconstruir).toHaveBeenCalledOnce();
  expect(resultado.reparados).toEqual(['formulario.pdf']);
});

it('reconstruye sólo el PDF que no se pudo guardar y devuelve el lote por orden', async () => {
  const original = await abrirPdf(m, muestra);
  const copia = { ...muestra, blob: guardarPdf(original) };
  original.destroy();
  const ids = await subir(muestra, { ...muestra, name: 'siguiente.pdf' });
  vi.spyOn(m.PDFDocument.prototype, 'saveToBuffer').mockImplementationOnce(() => {
    throw new Error('cannot find object in xref');
  });
  reconstruir.mockResolvedValueOnce([copia]);
  const resultado = await peticion(ruta, { file_ids: ids }) as { files: { id: string; name: string }[]; reparados: string[] };
  expect(reconstruir).toHaveBeenCalledOnce();
  expect(reconstruir.mock.calls[0][4]).toBe('reconstruir');
  expect(resultado.reparados).toEqual(['formulario.pdf']);
  expect(resultado.files.map(archivo => archivo.name)).toEqual(['formulario-aplanado.pdf', 'siguiente-aplanado.pdf']);
  const aplanado = await abrirPdf(m, await new AlmacenLocal().leer(resultado.files[0].id));
  try {
    const pagina = aplanado.loadPage(2);
    expect(pagina.getWidgets()).toHaveLength(0);
    expect(pagina.toStructuredText().asText()).toContain('Valor de prueba');
    pagina.destroy();
  } finally { aplanado.destroy(); }
});

it.each([
  [true, false, 0, 1],
  [false, true, 2, 0],
])('aplana campos=%s y anotaciones=%s sin tocar el otro grupo', async (campos, anotaciones, widgets, marcas) => {
  const bytes = await readFile(new URL('../../../docs/paridad/aplanar-referencia.pdf', import.meta.url));
  const [id] = await subir({ name: 'solicitud.pdf', blob: new Blob([new Uint8Array(bytes)]) });
  const { files: [archivo] } = await peticion(ruta, { file_ids: [id], campos, anotaciones }) as { files: { id: string }[] };
  const resultado = await abrirPdf(m, await new AlmacenLocal().leer(archivo.id));
  try {
    const pagina = resultado.loadPage(0);
    try {
      expect(pagina.getWidgets()).toHaveLength(widgets);
      expect(pagina.getAnnotations()).toHaveLength(marcas);
    } finally { pagina.destroy(); }
  } finally { resultado.destroy(); }
});

it('un cambio de valor en la reparación impide publicar cualquier resultado del lote', async () => {
  const otro = await abrirPdf(m, muestra);
  const pagina = otro.loadPage(2);
  pagina.getWidgets()[0].setTextValue('Cambiado');
  const alterada = { ...muestra, name: 'segundo.pdf', blob: guardarPdf(otro) };
  pagina.destroy();
  otro.destroy();
  const ids = await subir(muestra, { ...muestra, name: 'segundo.pdf' });
  const guardar = m.PDFDocument.prototype.saveToBuffer;
  const llamadas = vi.spyOn(m.PDFDocument.prototype, 'saveToBuffer');
  llamadas.mockImplementationOnce(guardar).mockImplementationOnce(() => { throw new Error('xref dañado'); });
  reconstruir.mockResolvedValueOnce([alterada]);
  await expect(peticion(ruta, { file_ids: ids })).rejects.toMatchObject({
    status: 422, error: { error: expect.stringContaining('sin perder contenido') },
  });
  expect((await new AlmacenLocal().todos()).map(archivo => archivo.name).sort()).toEqual(['formulario.pdf', 'segundo.pdf']);
  expect(reconstruir).toHaveBeenCalledOnce();
});

it('cancelar durante qpdf no inicia un segundo aplanado ni publica la reparación', async () => {
  const ids = await subir(muestra);
  const guardar = vi.spyOn(m.PDFDocument.prototype, 'saveToBuffer').mockImplementationOnce(() => {
    throw new Error('xref dañado');
  });
  reconstruir.mockImplementationOnce((_archivos, signal: AbortSignal) =>
    new Promise(resolve => signal.addEventListener('abort', () => resolve([muestra]), { once: true })));
  const trabajo = peticion(ruta, { file_ids: ids });
  const cancelado = expect(trabajo).rejects.toMatchObject({ status: 409 });
  await vi.waitFor(() => expect(reconstruir).toHaveBeenCalledOnce());
  await peticion(cancelar);
  await cancelado;
  expect(guardar).toHaveBeenCalledOnce();
  expect((await new AlmacenLocal().todos()).map(archivo => archivo.name)).toEqual(['formulario.pdf']);
});

it('pide permiso para un valor de firma heredado y admite un campo de firma vacío', async () => {
  const doc = await abrirPdf(m, muestra);
  const pagina = doc.findPage(0);
  const padre = doc.addObject({ FT: 'Sig', T: doc.newString('firma'), V: { Type: 'Sig' } });
  const widget = doc.addObject({ Type: 'Annot', Subtype: 'Widget', Rect: [10, 20, 50, 30], P: pagina, Parent: padre });
  padre.put('Kids', [widget]);
  pagina.get('Annots').push(widget);
  doc.getTrailer().get('Root', 'AcroForm', 'Fields').push(padre);
  const firmada = { ...muestra, blob: guardarPdf(doc) };
  padre.delete('V');
  const vacia = { ...muestra, blob: guardarPdf(doc) };
  doc.destroy();

  await expect(ejecutarPdf(m, { slug: 'aplanar-pdf', archivos: [firmada], opciones: {} }, () => {}))
    .rejects.toMatchObject({ estado: 422, message: expect.stringContaining('firmado digitalmente') });
  await expect(ejecutarPdf(m, { slug: 'aplanar-pdf', archivos: [vacia], opciones: {} }, () => {}))
    .resolves.toMatchObject({ archivos: [{ name: 'formulario-aplanado.pdf' }] });
});
