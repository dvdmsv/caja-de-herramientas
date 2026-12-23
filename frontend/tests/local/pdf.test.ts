import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import * as m from 'mupdf';
import { ejecutarPdf, guardarPdf, abrirPdf, escribirIndice } from '../../src/app/core/local/pdf';
import { contenidoQr, generarQr } from '../../src/app/core/local/qr';

function documento(paginas = 3) {
  const doc = new m.PDFDocument();
  for (let i = 0; i < paginas; i++) {
    const font = new m.Font('Helvetica');
    const p = doc.addPage([0, 0, 200 + i * 10, 300], 0,
      { Font: { F1: doc.addSimpleFont(font) } }, `BT /F1 12 Tf 20 250 Td (Pagina ${i + 1}) Tj ET`);
    doc.insertPage(-1, p); p.destroy(); font.destroy();
  }
  return doc;
}
function entrada() {
  const doc = documento();
  try { return { name: 'prueba.pdf', blob: guardarPdf(doc) }; }
  finally { doc.destroy(); }
}
const ejecutar = (slug: string, opciones = {}, archivos = [entrada()]) =>
  ejecutarPdf(m, { slug, archivos, opciones }, () => {});

describe('PDF reales con el motor que se incluye en Android', () => {
  it('une documentos y conserva texto y orden', async () => {
    const r = await ejecutar('unir-pdf', {}, [entrada(), entrada()]);
    const doc = await abrirPdf(m, r.archivos[0]);
    try {
      expect(doc.countPages()).toBe(6);
      expect(doc.loadPage(3).toStructuredText().asText()).toContain('Pagina 1');
      expect(doc.loadPage(5).getBounds()[2]).toBe(220);
    } finally { doc.destroy(); }
  });
  it('divide por páginas independientes sin ir acumulando cambios entre ellas', async () => {
    const r = await ejecutar('dividir-pdf', { paginas: '3,1,3', modo: 'por-pagina' });
    expect(r.archivos).toHaveLength(2);
    for (const [i, archivo] of r.archivos.entries()) {
      const doc = await abrirPdf(m, archivo);
      try {
        expect(doc.countPages()).toBe(1);
        expect(doc.loadPage(0).toStructuredText().asText()).toContain(`Pagina ${i ? 1 : 3}`);
      } finally { doc.destroy(); }
    }
  });
  it('conserva el orden, los destinos y AcroForm al dividir la muestra de paridad', async () => {
    const bytes = await readFile(new URL('../../../docs/paridad/dividir-referencia.pdf', import.meta.url));
    const muestra = { name: 'dividir-referencia.pdf', blob: new Blob([new Uint8Array(bytes)]) };
    const { archivos: [archivo] } = await ejecutar('dividir-pdf', { paginas: '3,1' }, [muestra]);
    expect(archivo.name).toBe('dividir-referencia-paginas.pdf');
    const doc = await abrirPdf(m, archivo);
    try {
      expect(doc.loadOutline()?.map(({ title, page }) => [title, page])).toEqual([['Primera', 1], ['Tercera', 0]]);
      const enlace = doc.loadPage(1).getLinks()[0];
      expect(doc.resolveLink(enlace)).toBe(0);
      const pagina = doc.loadPage(0);
      const [widget] = pagina.getWidgets();
      const campo = doc.getTrailer().get('Root', 'AcroForm', 'Fields', 0);
      expect(campo.asIndirect()).toBe(widget.getObject().asIndirect());
      expect(widget.getValue()).toBe('Valor de prueba');
      widget.setTextValue('Nuevo valor');
      const editado = await abrirPdf(m, { name: 'editado.pdf', blob: guardarPdf(doc) });
      try {
        expect(editado.getTrailer().get('Root', 'AcroForm', 'Fields', 0, 'V').asString()).toBe('Nuevo valor');
      } finally { editado.destroy(); }
    } finally { doc.destroy(); }
  });
  it.each(['unico', 'por-pagina'])('conserva el cifrado y los permisos al dividir en modo %s', async modo => {
    const bytes = await readFile(new URL('../../../docs/paridad/proteger-permisos-referencia.pdf', import.meta.url));
    const muestra = { name: 'permisos.pdf', blob: new Blob([new Uint8Array(bytes)]) };
    const { archivos } = await ejecutar('dividir-pdf', { paginas: '٣\u00a0١', modo }, [muestra]);
    expect(archivos).toHaveLength(modo === 'unico' ? 1 : 2);
    for (const archivo of archivos) {
      const doc = await abrirPdf(m, archivo);
      try {
        expect(doc.getTrailer().get('Encrypt', 'P').asNumber()).toBe(-3128);
        expect(doc.authenticatePassword('permiso-de-prueba') & 4).toBe(4);
        expect(doc.countPages()).toBe(modo === 'unico' ? 2 : 1);
      } finally { doc.destroy(); }
    }
  });
  it.each([
    ['dividir-pdf', { paginas: '2', modo: 'por-pagina' }],
    ['organizar-pdf', { paginas: [{ numero: 2, rotacion: 90 }] }],
  ] as const)('conserva el árbol y los recursos de los campos retenidos en %s', async (slug, opciones) => {
    const original = documento(2);
    const campos = [0, 1].map(n => {
      const pagina = original.findPage(n);
      const widget = original.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', P: pagina, Rect: [20, 200, 180, 220],
        T: original.newString(`campo${n + 1}`), V: original.newString('Original') });
      pagina.put('Annots', [widget]);
      return widget;
    });
    const padre = original.addObject({ T: original.newString('grupo'), Kids: campos });
    campos.forEach(campo => campo.put('Parent', padre));
    const raiz = original.getTrailer().get('Root');
    raiz.put('AcroForm', original.addObject({ Fields: [padre], CO: campos, DA: original.newString('/F1 10 Tf 0 g'),
      DR: original.findPage(1).get('Resources') }));
    const entrada = { name: 'formulario.pdf', blob: guardarPdf(original) };
    original.destroy();

    const { archivos: [archivo] } = await ejecutar(slug, opciones, [entrada]);
    const doc = await abrirPdf(m, archivo);
    try {
      const formulario = doc.getTrailer().get('Root', 'AcroForm');
      const grupo = formulario.get('Fields', 0);
      const hijos = grupo.get('Kids');
      expect(hijos.length).toBe(1);
      expect(grupo.get('T').asString()).toBe('grupo');
      expect(hijos.get(0, 'T').asString()).toBe('campo2');
      expect(hijos.get(0, 'Parent').asIndirect()).toBe(grupo.asIndirect());
      expect(hijos.get(0).asIndirect()).toBe(doc.findPage(0).get('Annots', 0).asIndirect());
      expect(formulario.get('DR', 'Font', 'F1').isDictionary()).toBe(true);
      expect(formulario.get('DA').asString()).toBe('/F1 10 Tf 0 g');
      expect(formulario.get('CO').length).toBe(1);
      expect(formulario.get('CO', 0).asIndirect()).toBe(hijos.get(0).asIndirect());
    } finally { doc.destroy(); }
  });
  it('aplica el límite del lote por página y conserva el ancho del nombre', async () => {
    const original = documento(201);
    const largo = { name: 'largo.pdf', blob: guardarPdf(original) };
    original.destroy();
    const { archivos } = await ejecutar('dividir-pdf', { paginas: '201,1', modo: 'por-pagina' }, [largo]);
    expect(archivos.map(({ name }) => name)).toEqual(['largo-pagina-201.pdf', 'largo-pagina-001.pdf']);
    await expect(ejecutar('dividir-pdf', { paginas: '1-', modo: 'por-pagina' }, [largo])).rejects.toThrow('el máximo son 200');
  });
  it('reordena y gira sin rasterizar', async () => {
    const r = await ejecutar('organizar-pdf', { paginas: [{ numero: 3, rotacion: 90 }, { numero: 1, rotacion: 0 }] });
    const doc = await abrirPdf(m, r.archivos[0]);
    try {
      expect(doc.countPages()).toBe(2);
      expect(doc.loadPage(0).getBounds()).toEqual([0, 0, 300, 220]);
      expect(doc.loadPage(1).toStructuredText().asText()).toContain('Pagina 1');
    } finally { doc.destroy(); }
  });
  it('gira las repeticiones por separado y conserva el índice y los widgets compartidos', async () => {
    const bytes = await readFile(new URL('../../../docs/paridad/organizar-referencia.pdf', import.meta.url));
    const archivo = { name: 'organizar-referencia.pdf', blob: new Blob([new Uint8Array(bytes)]) };
    const paginas = [{ numero: 3, rotacion: 180 }, { numero: 1 }, { numero: 1, rotacion: 90 }, { numero: 3 }, { numero: 5 }];
    const { archivos } = await ejecutar('organizar-pdf', { paginas }, [archivo]);
    const doc = await abrirPdf(m, archivos[0]);
    try {
      const paginasPdf = paginas.map((_, n) => doc.findPage(n));
      expect(new Set(paginasPdf.map(p => p.asIndirect())).size).toBe(5);
      expect(paginasPdf.map(p => p.getInheritable('Rotate').asNumber())).toEqual([270, 0, 90, 90, 0]);
      const raiz = doc.getTrailer().get('Root'), grupo = raiz.get('Outlines', 'First');
      expect(grupo.get('Title').asString()).toBe('Grupo plegado');
      expect(grupo.get('Count').asNumber()).toBe(-1);
      expect(grupo.get('A').isNull()).toBe(true);
      expect(grupo.get('First', 'A', 'D').asString()).toBe('activo');
      const formularios = raiz.get('AcroForm', 'Fields'), portada = formularios.get(0);
      const activo = formularios.get(1).get('Kids', 0);
      expect(formularios.get(1).get('Kids').length).toBe(1);
      expect(activo.get('V').asString()).toBe('Valor retenido');
      for (const [campo, indices] of [[activo, [0, 3]], [portada, [1, 2]]] as const) {
        const hijos = campo.get('Kids');
        expect(hijos.length).toBe(2);
        expect(indices.map((_, n) => hijos.get(n).get('P').asIndirect())).toEqual(indices.map(n => paginasPdf[n].asIndirect()));
        expect(hijos.get(0).asIndirect()).not.toBe(hijos.get(1).asIndirect());
      }
      for (const n of [0, 3]) expect(paginasPdf[n].get('Annots', 1, 'Dest', 0).asIndirect()).toBe(paginasPdf[1].asIndirect());
      expect(paginasPdf[2].get('Annots', 2, 'A', 'D').asString()).toBe('activo');
      const primera = doc.loadPage(1), repetida = doc.loadPage(2);
      const [izquierda] = primera.getWidgets(), [derecha] = repetida.getWidgets();
      try {
        izquierda.setTextValue('Edición compartida');
        expect(derecha.getValue()).toBe('Edición compartida');
      } finally { izquierda.destroy(); derecha.destroy(); primera.destroy(); repetida.destroy(); }
    } finally { doc.destroy(); }
    await expect(ejecutar('organizar-pdf', { paginas: [{ numero: 1, rotacion: [] }] }, [archivo])).rejects.toMatchObject({ estado: 400 });
  });
  it('cifra con AES-256 y quita la contraseña sin perder páginas', async () => {
    const password = 'Año,2026=secreto';
    const r = await ejecutar('proteger-pdf', { accion: 'proteger', password });
    const cifrado = new m.PDFDocument(await r.archivos[0].blob.arrayBuffer());
    expect(cifrado.needsPassword()).toBe(true);
    expect(cifrado.authenticatePassword('incorrecta')).toBe(0);
    expect(cifrado.authenticatePassword(password)).toBeGreaterThan(0);
    expect(cifrado.getMetaData('encryption')).toContain('256');
    expect(cifrado.getTrailer().get('Encrypt', 'P').asNumber()).toBe(-3340);
    cifrado.destroy();
    await expect(abrirPdf(m, r.archivos[0], 'incorrecta')).rejects.toThrow('contraseña');
    const abierto = await ejecutar('proteger-pdf', { accion: 'quitar', password_actual: password }, r.archivos);
    const doc = await abrirPdf(m, abierto.archivos[0]);
    expect(doc.needsPassword()).toBe(false); expect(doc.countPages()).toBe(3); doc.destroy();
  });
  it('rechaza quitar una clave inexistente y distingue una clave actual incorrecta', async () => {
    await expect(ejecutar('proteger-pdf', { accion: 'quitar', password_actual: 'clave' })).rejects.toMatchObject({
      estado: 400, message: expect.stringContaining('no está protegido con contraseña'),
    });
    const original = documento(1);
    const legado = guardarPdf(original, { encrypt: 'aes-256', 'user-password': 'a', 'owner-password': 'a' });
    original.destroy();
    const archivos = [{ name: 'legado.pdf', blob: legado }];
    await expect(ejecutar('proteger-pdf', { accion: 'quitar', password_actual: 'errónea' }, archivos))
      .rejects.toMatchObject({ estado: 403, message: 'La contraseña no es correcta.' });
    const salida = await ejecutar('proteger-pdf', { accion: 'quitar', password_actual: 'a' }, archivos);
    const claro = await abrirPdf(m, salida.archivos[0]);
    try { expect(claro.needsPassword()).toBe(false); } finally { claro.destroy(); }
  });
  it('exige la clave de propietario para cambiar o quitar los permisos cifrados', async () => {
    const bytes = await readFile(new URL('../../../docs/paridad/proteger-permisos-referencia.pdf', import.meta.url));
    const archivos = [{ name: 'permisos.pdf', blob: new Blob([new Uint8Array(bytes)]) }];
    const password_actual = 'permiso-de-prueba';
    const password = '🙂'.repeat(31) + 'abc';
    for (const opciones of [{ accion: 'quitar' }, { accion: 'proteger', password }]) {
      await expect(ejecutar('proteger-pdf', opciones, archivos))
        .rejects.toMatchObject({ estado: 400, message: expect.stringContaining('propietario') });
      await expect(ejecutar('proteger-pdf', { ...opciones, password_actual: 'errónea' }, archivos))
        .rejects.toMatchObject({ estado: 403 });
    }
    const cambiado = await ejecutar('proteger-pdf', { accion: 'proteger', password_actual, password }, archivos);
    const protegido = await abrirPdf(m, cambiado.archivos[0], password);
    try { expect(protegido.getTrailer().get('Encrypt', 'P').asNumber()).toBe(-3340); }
    finally { protegido.destroy(); }
    await expect(ejecutar('proteger-pdf', { accion: 'quitar', password_actual }, cambiado.archivos))
      .rejects.toMatchObject({ estado: 403 });
    const directo = await ejecutar('proteger-pdf', { accion: 'quitar', password_actual }, archivos);
    const retirado = await ejecutar('proteger-pdf', { accion: 'quitar', password_actual: password }, cambiado.archivos);
    for (const { archivos: [archivo] } of [directo, retirado]) {
      const doc = await abrirPdf(m, archivo);
      try {
        expect(doc.getTrailer().get('Encrypt').isNull()).toBe(true);
        expect(doc.countPages()).toBe(4);
        expect(doc.getTrailer().get('Root', 'AcroForm').isDictionary()).toBe(true);
      } finally { doc.destroy(); }
    }
  });
  it('quita un cifrado con las dos claves vacías', async () => {
    const original = documento(1);
    const blob = guardarPdf(original, { encrypt: 'aes-256', 'owner-password': '', 'user-password': '' });
    original.destroy();
    const { archivos: [archivo] } = await ejecutar('proteger-pdf', { accion: 'quitar' }, [{ name: 'vacio.pdf', blob }]);
    const doc = await abrirPdf(m, archivo);
    try { expect(doc.getTrailer().get('Encrypt').isNull()).toBe(true); }
    finally { doc.destroy(); }
  });
  it('valida el límite efectivo de contraseña antes de proteger', async () => {
    for (const password of ['a'.repeat(41), '🙂'.repeat(32), 'abc\0d']) {
      await expect(ejecutar('proteger-pdf', { accion: 'proteger', password })).rejects.toMatchObject({ estado: 400 });
    }
    const password = '🙂'.repeat(31) + 'abc';
    const { archivos: [archivo] } = await ejecutar('proteger-pdf', { accion: 'proteger', password });
    const doc = await abrirPdf(m, archivo, password);
    try { expect(doc.countPages()).toBe(3); } finally { doc.destroy(); }
  });
  it('rasteriza a PNG con cabecera válida', async () => {
    const r = await ejecutar('pdf-a-imagen', { formato: 'PNG', resolucion: 'pantalla' });
    expect(r.archivos.map(archivo => archivo.name)).toEqual(['prueba-pagina-1.png', 'prueba-pagina-2.png', 'prueba-pagina-3.png']);
    expect([...new Uint8Array(await r.archivos[0].blob.slice(0, 8).arrayBuffer())]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });
  it.each([
    ['pantalla', 96, 50, 71], ['normal', 150, 78, 111], ['alta', 300, 155, 222],
  ] as const)('conserva el giro, recorte y densidad al exportar en resolución %s', async (resolucion, ppp, ancho, alto) => {
    const bytes = await readFile(new URL('../../../docs/paridad/raster-girado-referencia.pdf', import.meta.url));
    const muestra = { name: 'raster.pdf', blob: new Blob([new Uint8Array(bytes)]) };
    for (const [formato, extension] of [['PNG', 'png'], ['JPEG', 'jpg'], ['TIFF', 'tiff'], ['BMP', 'bmp']]) {
      const { archivos: [archivo] } = await ejecutar('pdf-a-imagen', { formato, resolucion }, [muestra]);
      expect(archivo.name).toBe(`raster-pagina-1.${extension}`);
      const imagen = new m.Image(await archivo.blob.arrayBuffer());
      const pixmap = imagen.toPixmap();
      try {
        expect([imagen.getWidth(), imagen.getHeight()]).toEqual([ancho, alto]);
        // MuPDF trunca algunos metadatos declarados en píxeles por metro.
        for (const eje of [imagen.getXResolution(), imagen.getYResolution()]) {
          expect(Math.abs(eje - ppp)).toBeLessThanOrEqual(1);
        }
        const pixeles = pixmap.getPixels(), stride = pixmap.getStride();
        const x = Math.floor(ancho / 2) * pixmap.getNumberOfComponents();
        const rojo = Math.floor(alto / 5) * stride + x;
        const blanco = Math.floor(alto * 4 / 5) * stride + x;
        expect(pixeles[rojo]).toBeGreaterThan(243);
        expect(pixeles[rojo + 1]).toBeLessThan(12);
        expect(pixeles[rojo + 2]).toBeLessThan(12);
        expect([...pixeles.subarray(blanco, blanco + 3)]).toEqual([255, 255, 255]);
      } finally { pixmap.destroy(); imagen.destroy(); }
    }
  });
  it.each([['JPEG', 1520, '6334×6334'], ['PNG', 1520, '6334×6334']] as const)(
    'rechaza un %s por el tamaño de píxel real antes de rasterizar', async (formato, lado, dimensiones) => {
      const doc = new m.PDFDocument();
      const pagina = doc.addPage([0, 0, lado, lado], 0, {}, '');
      doc.insertPage(-1, pagina);
      const archivo = { name: 'limite.pdf', blob: guardarPdf(doc) };
      pagina.destroy(); doc.destroy();
      await expect(ejecutar('pdf-a-imagen', { resolucion: 'alta', formato }, [archivo])).rejects.toMatchObject({
        estado: 413, message: expect.stringContaining(dimensiones),
      });
    },
  );
  it.each(['PNG', 'BMP', 'TIFF'])('exporta un %s de más de 20 megapíxeles conservando el giro, recorte y filas', async formato => {
    const bytes = await readFile(new URL('../../../docs/paridad/raster-girado-referencia.pdf', import.meta.url));
    const original = new m.PDFDocument(new Uint8Array(bytes));
    const pagina = original.findPage(0);
    let entrada: Blob;
    try { pagina.put('UserUnit', 30); entrada = guardarPdf(original); }
    finally { pagina.destroy(); original.destroy(); }

    const { archivos: [archivo] } = await ejecutar('pdf-a-imagen', { resolucion: 'alta', formato }, [
      { name: 'grande.pdf', blob: entrada },
    ]);
    const imagen = new m.Image(await archivo.blob.arrayBuffer());
    const pix = imagen.toPixmap();
    try {
      const ancho = pix.getWidth(), alto = pix.getHeight();
      expect([ancho, alto]).toEqual([4641, 6657]);
      expect(Math.abs(imagen.getXResolution() - 300)).toBeLessThanOrEqual(1);
      expect(Math.abs(imagen.getYResolution() - 300)).toBeLessThanOrEqual(1);
      const datos = pix.getPixels(), paso = pix.getStride();
      const columna = Math.floor(ancho / 2) * pix.getNumberOfComponents();
      for (let fila = 0; fila < alto; fila++) {
        const indice = fila * paso + columna;
        if (fila < alto / 3) expect([...datos.subarray(indice, indice + 3)]).toEqual([255, 0, 0]);
        if (fila > alto * 2 / 3) expect([...datos.subarray(indice, indice + 3)]).toEqual([255, 255, 255]);
      }
    } finally { pix.destroy(); imagen.destroy(); }
  });
  it('rechaza PDFs protegidos y páginas fuera de rango', async () => {
    await expect(ejecutar('organizar-pdf', { paginas: [{ numero: 4, rotacion: 0 }] })).rejects.toThrow('selección');
    await expect(ejecutar('dividir-pdf', { paginas: '900' })).rejects.toThrow('página');
    await expect(ejecutar('dividir-pdf', { paginas: '1-999' })).rejects.toThrow('El PDF tiene 3 páginas');
    await expect(ejecutar('dividir-pdf', { paginas: '1,hola' })).rejects.toThrow('No entiendo "hola"');
  });
  it('aplana anotaciones conservando su apariencia', async () => {
    const doc = documento(1), pagina = doc.loadPage(0);
    const nota = pagina.createAnnotation('Text'); nota.setRect([10, 10, 35, 35]); nota.setContents('Hola'); nota.update();
    const blob = guardarPdf(doc); pagina.destroy(); doc.destroy();
    const r = await ejecutar('aplanar-pdf', { campos: true, anotaciones: true }, [{ name: 'nota.pdf', blob }]);
    const aplanado = await abrirPdf(m, r.archivos[0]);
    expect(aplanado.loadPage(0).getAnnotations()).toHaveLength(0); aplanado.destroy();
  });
  it('conserva los marcadores y desplaza sus destinos al unir', async () => {
    const doc = documento();
    escribirIndice(doc, [{ title: 'Capítulo', page: 0, open: true,
      down: [{ title: 'Final', page: 2, open: false }] }]);
    const blob = guardarPdf(doc); doc.destroy();
    const r = await ejecutar('unir-pdf', {}, [{ name: 'primero.pdf', blob }, { name: 'segundo.pdf', blob }]);
    const unido = await abrirPdf(m, r.archivos[0]);
    try {
      const indice = unido.loadOutline()!;
      expect(indice.map(e => e.page)).toEqual([0, 3]);
      expect(indice[1].down?.[0].page).toBe(5);
    } finally { unido.destroy(); }
  });
  it('conserva los destinos con nombre, el aspecto y las acciones de navegación de los marcadores', async () => {
    const original = documento();
    const pagina = original.findPage(2);
    const catalogo = original.getTrailer().get('Root');
    catalogo.put('Names', { Dests: { Names: [original.newString('final'), [pagina, 'XYZ', 38, 222, 2]] } });
    catalogo.put('Dests', { final: [original.findPage(0), 'Fit'] });
    const raiz = original.addObject({ Type: 'Outlines', Count: 3 });
    const interno = original.addObject({ Title: original.newString('Detalle'), Parent: raiz,
      A: { S: 'GoTo', D: original.newString('final') }, C: [1, 0, 0], F: 2, Count: -1 });
    const sitio = original.addObject({ Title: original.newString('Sitio'), Parent: interno,
      A: { S: 'URI', URI: original.newString('https://example.org'), Next: { S: 'Named', N: 'NextPage' } } });
    const remoto = original.addObject({ Title: original.newString('Manual'), Parent: raiz,
      A: { S: 'GoToR', F: original.newString('manual.pdf'), D: [8, 'XYZ', 10, 50, 2] } });
    const siguiente = original.addObject({ Title: original.newString('Página siguiente'), Parent: raiz,
      A: { S: 'Named', N: 'NextPage' } });
    interno.put('First', sitio);
    interno.put('Last', sitio);
    interno.put('Next', remoto);
    remoto.put('Prev', interno);
    remoto.put('Next', siguiente);
    siguiente.put('Prev', remoto);
    raiz.put('First', interno);
    raiz.put('Last', siguiente);
    catalogo.put('Outlines', raiz);
    const segundo = { name: 'marcadores.pdf', blob: guardarPdf(original) };
    original.destroy();

    const r = await ejecutar('unir-pdf', {}, [entrada(), segundo]);
    const unido = await abrirPdf(m, r.archivos[0]);
    try {
      const nombres = unido.getTrailer().get('Root', 'Names', 'Dests', 'Names');
      expect([nombres.get(0).asString(), nombres.get(2).asString()]).toEqual(['final', 'final.1']);
      expect(nombres.get(1, 0).asIndirect()).toBe(unido.findPage(5).asIndirect());
      expect(nombres.get(3, 0).asIndirect()).toBe(unido.findPage(3).asIndirect());
      expect(nombres.get(3, 1).asName()).toBe('Fit');
      const detalle = unido.getTrailer().get('Root', 'Outlines', 'First');
      const destino = detalle.get('Dest');
      expect(destino.get(0).asIndirect()).toBe(unido.findPage(5).asIndirect());
      expect(destino.get(1).asName()).toBe('XYZ');
      expect([2, 3, 4].map(posicion => destino.get(posicion).asNumber())).toEqual([38, 222, 2]);
      expect(detalle.get('F').asNumber()).toBe(2);
      expect([0, 1, 2].map(posicion => detalle.get('C', posicion).asNumber())).toEqual([1, 0, 0]);
      expect(detalle.get('Count').asNumber()).toBe(-1);
      const uri = detalle.get('First', 'A');
      expect(uri.get('URI').asString()).toBe('https://example.org');
      expect(uri.get('Next').isNull()).toBe(true);
      const accionRemota = detalle.get('Next', 'A');
      expect(accionRemota.get('S').asName()).toBe('GoToR');
      expect(accionRemota.get('F').asString()).toBe('manual.pdf');
      expect(accionRemota.get('D', 1).asName()).toBe('XYZ');
      expect([0, 2, 3, 4].map(posicion => accionRemota.get('D', posicion).asNumber())).toEqual([8, 10, 50, 2]);
      expect(detalle.get('Next', 'Next', 'A', 'N').asName()).toBe('NextPage');
    } finally { unido.destroy(); }
  });
  it('al unir conserva formularios, enlaces y anotaciones', async () => {
    const blob = conFormularioYEnlaces();
    const r = await ejecutar('unir-pdf', {}, [{ name: 'a.pdf', blob }, { name: 'b.pdf', blob }]);
    // Guardado y reabierto: lo que importa es el archivo, no el documento en memoria.
    const unido = await abrirPdf(m, r.archivos[0]);
    try {
      expect(unido.countPages()).toBe(6);
      const campos = unido.getTrailer().get('Root', 'AcroForm', 'Fields');
      const nombres: string[] = [], valores: string[] = [];
      campos.forEach(c => { nombres.push(c.get('T').asString()); valores.push(c.get('V').asString()); });
      // El mismo impreso dos veces: dos campos, no uno compartido.
      expect(nombres).toEqual(['firmante', 'firmante_2']);
      expect(valores).toEqual(['Ana Ejemplo', 'Ana Ejemplo']);
      expect(unido.getTrailer().get('Root', 'AcroForm', 'DA').asString()).toContain('Helv');
      // Cada widget sigue siendo el campo del formulario, no una copia suelta.
      const widget = unido.findPage(3).get('Annots').get(0);
      expect(widget.get('T').asString()).toBe('firmante_2');
      for (const [pagina, destino] of [[0, 2], [3, 5]]) {
        const enlaces = unido.loadPage(pagina).getLinks();
        expect(enlaces).toHaveLength(4);
        for (const enlace of enlaces) expect(unido.resolveLink(enlace)).toBe(destino);
      }
      expect(unido.loadPage(4).getAnnotations().map(a => a.getContents())).toContain('Conservar');
    } finally { unido.destroy(); }
  });
  it('mantiene grupos, fuentes y orden de cálculo cuando los formularios coinciden', async () => {
    const archivos = await Promise.all([1, 2].map(async n => {
      const name = `unir-formulario-${n}.pdf`;
      const datos = await readFile(new URL(`../../../docs/paridad/${name}`, import.meta.url));
      return { name, blob: new Blob([new Uint8Array(datos)]) };
    }));
    const { archivos: [resultado] } = await ejecutar('unir-pdf', {}, archivos);
    const unido = await abrirPdf(m, resultado);
    try {
      const form = unido.getTrailer().get('Root', 'AcroForm'), campos = form.get('Fields');
      const titulos: string[] = [];
      campos.forEach(c => titulos.push(c.get('T').asString()));
      expect(titulos).toEqual(['portada', 'grupo', 'portada_2', 'grupo_2']);
      expect(form.get('SigFlags').asNumber()).toBe(3);
      expect(form.get('NeedAppearances').asBoolean()).toBe(true);
      expect(form.get('DR', 'Font', 'F Uno', 'BaseFont').asName()).toBe('Helvetica');
      expect(form.get('DR', 'Font', 'F Uno_2', 'BaseFont').asName()).toBe('Courier');
      expect(campos.get(2).get('DA').asString()).toBe('/F#20Uno_2 10 Tf 0 g');
      expect(campos.get(2).get('Q').asNumber()).toBe(2);
      const orden = form.get('CO');
      expect(orden.length).toBe(4);
      for (const [i, pagina] of [2, 3, 7, 8].entries()) {
        const objeto = unido.findPage(pagina);
        const widget = objeto.get('Annots', 0);
        expect(orden.get(i).asIndirect()).toBe(widget.asIndirect());
        expect(widget.get('P').asIndirect()).toBe(objeto.asIndirect());
      }
      const enlace = unido.findPage(5).get('Annots', 2);
      const nombres = unido.getTrailer().get('Root', 'Names', 'Dests', 'Names');
      expect([0, 2, 4, 6].map(i => nombres.get(i).asString())).toEqual(['activo', 'activo.1', 'quitado', 'quitado.1']);
      expect(nombres.get(3, 0).asIndirect()).toBe(unido.findPage(7).asIndirect());
      expect(nombres.get(3, 4).asNumber()).toBe(1.5);
      expect(nombres.get(7, 0).asIndirect()).toBe(unido.findPage(8).asIndirect());
      expect(enlace.get('A', 'Next', 0, 'D').asString()).toBe('quitado.1');
      expect(enlace.get('AA', 'U', 'D').asString()).toBe('activo.1');
      expect(enlace.get('A', 'Next', 1, 'N').asName()).toBe('NextPage');
      const pagina = unido.loadPage(7);
      try { pagina.getWidgets()[0].setTextValue('Editado sólo en el segundo PDF'); }
      finally { pagina.destroy(); }
      const reabierto = await abrirPdf(m, { name: 'editado.pdf', blob: guardarPdf(unido) });
      try {
        expect(reabierto.findPage(2).get('Annots', 0, 'V').asString()).toBe('PDF 1, hoja 3');
        expect(reabierto.findPage(7).get('Annots', 0, 'V').asString()).toBe('Editado sólo en el segundo PDF');
      } finally { reabierto.destroy(); }
    } finally { unido.destroy(); }
  });
  it('pide retirar los permisos cifrados antes de unir un PDF que se abre sin contraseña', async () => {
    const bytes = await readFile(new URL('../../../docs/paridad/proteger-permisos-referencia.pdf', import.meta.url));
    const permisos = { name: 'permisos.pdf', blob: new Blob([new Uint8Array(bytes)]) };
    await expect(ejecutar('unir-pdf', {}, [entrada(), permisos])).rejects.toMatchObject({
      estado: 422, message: expect.stringContaining('"permisos.pdf" tiene permisos cifrados'),
    });
  });
});

/** Tres páginas: campo y enlaces a la última, incluso dos con la misma acción /GoTo. */
function conFormularioYEnlaces(): Blob {
  const doc = documento(3);
  const pagina = (n: number) => doc.findPage(n);
  const widget = doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', Rect: [20, 200, 180, 220],
    F: 4, P: pagina(0) });
  widget.put('DA', doc.newString('/Helv 10 Tf 0 g'));
  widget.put('T', doc.newString('firmante')); widget.put('V', doc.newString('Ana Ejemplo'));
  const explicito = doc.addObject({ Type: 'Annot', Subtype: 'Link', Rect: [20, 150, 180, 170], Border: [0, 0, 0] });
  explicito.put('Dest', [pagina(2), 'Fit']);
  const conNombre = doc.addObject({ Type: 'Annot', Subtype: 'Link', Rect: [20, 120, 180, 140], Border: [0, 0, 0] });
  conNombre.put('Dest', doc.newString('final'));
  const accionCompartida = doc.addObject({ S: 'GoTo', D: doc.newString('final') });
  const conAccion = [50, 85].map(y => doc.addObject({
    Type: 'Annot', Subtype: 'Link', Rect: [20, y, 180, y + 15], Border: [0, 0, 0], A: accionCompartida,
  }));
  pagina(0).put('Annots', [widget, explicito, conNombre, ...conAccion]);
  const nombres = doc.newArray(); nombres.push(doc.newString('final')); nombres.push([pagina(2), 'XYZ', 0, 280, null]);
  const raiz = doc.getTrailer().get('Root');
  raiz.put('Names', { Dests: { Names: nombres } });
  const formulario = doc.newDictionary(); formulario.put('Fields', [widget]); formulario.put('DA', doc.newString('/Helv 0 Tf 0 g'));
  raiz.put('AcroForm', formulario);
  const segunda = doc.loadPage(1);
  const nota = segunda.createAnnotation('Text'); nota.setRect([10, 10, 35, 35]); nota.setContents('Conservar'); nota.update();
  try { return guardarPdf(doc); } finally { segunda.destroy(); doc.destroy(); }
}

describe('QR sin servicios externos', () => {
  it('serializa los casos compartidos con Web y Windows', async () => {
    const casos = JSON.parse(await readFile(new URL('../../../docs/paridad/codigos-qr.json', import.meta.url), 'utf8'));
    for (const { opciones, contenido } of casos) expect(contenidoQr(opciones)).toBe(contenido);
    await expect(generarQr({ texto: '😊'.repeat(1201), formato: 'svg' })).rejects.toMatchObject({ estado: 400 });
    await expect(generarQr({ tipo: 'wifi', red: 'Casa', seguridad: 'WPA' })).rejects.toMatchObject({ estado: 400 });
  });
  it('produce un SVG local sin incrustar el texto del usuario como HTML', async () => {
    const r = await generarQr({ tipo: 'texto', texto: '<script>alert(1)</script>', formato: 'svg' });
    const svg = await r.archivos[0].blob.text();
    expect(svg).toContain('<svg'); expect(svg).not.toContain('<script>');
  });
});

it('numera conservando texto, omitiendo portada y respetando el número inicial', async () => {
  const r = await ejecutar('numerar-paginas', { desde: 2, empezar_en: 7, formato: 'pagina-de-total' });
  const doc = await abrirPdf(m, r.archivos[0]);
  try {
    for (let n = 0; n < 3; n++) {
      const page = doc.loadPage(n), text = page.toStructuredText();
      try {
        expect(text.asText()).toContain(`Pagina ${n + 1}`);
        if (n) expect(text.asText()).toContain(`Página ${n + 6} de 8`);
        else expect(text.asText()).not.toContain('Página');
      } finally { text.destroy(); page.destroy(); }
    }
  } finally { doc.destroy(); }
});
it('rechaza opciones de numeración inválidas', async () => {
  await expect(ejecutar('numerar-paginas', { desde: 4 })).rejects.toThrow('no existe');
  await expect(ejecutar('numerar-paginas', { tamano: 0 })).rejects.toThrow('no es válido');
});

it('numera las páginas giradas conservando anotaciones y devuelve vista previa JPEG', async () => {
  for (const giro of [0,90,180,270]) {
    const original = documento(1), obj = original.findPage(0);
    obj.put('Rotate', giro); obj.destroy();
    const page = original.loadPage(0), anotacion = page.createAnnotation('Text');
    anotacion.setRect([5,5,20,20]); anotacion.setContents('Conservar'); anotacion.update(); anotacion.destroy(); page.destroy();
    const archivo = { name: 'girado.pdf', blob: guardarPdf(original) }; original.destroy();
    const r = await ejecutar('numerar-paginas', { empezar_en: 7 }, [archivo]);
    const doc = await abrirPdf(m, r.archivos[0]);
    const p = doc.loadPage(0), text = p.toStructuredText();
    expect(text.asText()).toContain('7'); expect(p.getAnnotations()).toHaveLength(1);
    const hits = p.search('7'); expect(hits).toHaveLength(1);
    const bounds = p.getBounds(), quad = hits[0][0];
    expect(quad[1]).toBeGreaterThan(bounds[3] - 65);
    expect(quad[5]).toBeLessThan(bounds[3]);
    text.destroy(); p.destroy(); doc.destroy();
    const vista = await ejecutar('numerar-paginas/previsualizar', { pagina: 1 }, [archivo]);
    expect(vista.archivos[0].blob.type).toBe('image/jpeg');
    expect([...new Uint8Array(await vista.archivos[0].blob.slice(0,2).arrayBuffer())]).toEqual([255,216]);
  }
});
it('rechaza numeración que no cabe y página de vista previa inválida', async () => {
  await expect(ejecutar('numerar-paginas', { formato: 'pagina-de-total', tamano: 96 })).rejects.toThrow('no cabe');
  await expect(ejecutar('numerar-paginas/previsualizar', { pagina: 4 })).rejects.toThrow('no existe');
  const documento = new m.PDFDocument(), hoja = documento.addPage([0, 0, 200, 18], 0, {}, '');
  documento.insertPage(-1, hoja);
  const archivo = { name: 'etiqueta.pdf', blob: guardarPdf(documento) };
  hoja.destroy(); documento.destroy();
  const opciones = { borde: 'arriba', tamano: 17, margen: 5 };
  for (const slug of ['numerar-paginas', 'numerar-paginas/previsualizar']) {
    await expect(ejecutar(slug, opciones, [archivo])).rejects.toMatchObject({ estado: 400, message: expect.stringContaining('no cabe') });
  }
});

it('marca de agua conserva el texto, las anotaciones y doce copias en mosaico', async () => {
  const r=await ejecutar('marca-de-agua',{texto:'CONFIDENCIAL',mosaico:true,giro:45});
  const doc=await abrirPdf(m,r.archivos[0]);
  try {
    const p=doc.loadPage(0),text=p.toStructuredText();
    expect(text.asText()).toContain('Pagina 1');
    expect(text.asText().match(/CONFIDENCIAL/g)).toHaveLength(12);
    const pix=p.toPixmap(m.Matrix.identity,m.ColorSpace.DeviceRGB,false);
    expect(pix.asPNG().length).toBeGreaterThan(100);
    pix.destroy();text.destroy();p.destroy();
  } finally {doc.destroy();}
});
it('marca de agua devuelve una previsualización y valida los parámetros',async()=>{
  const r=await ejecutar('marca-de-agua/previsualizar',{texto:'ÁREA PRIVADA',pagina:2,giro:-90,fuente:'serif',color:'azul'});
  expect(r.archivos[0].blob.type).toBe('image/jpeg');
  await expect(ejecutar('marca-de-agua',{texto:''})).rejects.toThrow('120');
  await expect(ejecutar('marca-de-agua',{modo:'imagen'})).rejects.toThrow('imagen');
  await expect(ejecutar('marca-de-agua',{texto:'X',opacidad:'no'})).rejects.toThrow('opacidad');
});
