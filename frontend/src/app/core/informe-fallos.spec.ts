import {
  MAXIMO_FALLOS, TRAMOS, anotarFallo, aproximar, causaInterna, causaValida, esInformable, falloValido, leerFallos, puntosDe, textoDelInforme,
} from './informe-fallos';

const PRIVADO = /NOMINA|JUAN|12345678|secreta|home|Users/i;
const NOMBRE = 'NOMINA-JUAN-12345678Z.pdf';
const MARCO = '    at abrir (https://caja.lan:8081/chunk-3BkrHkKM.js:1:2345)';

function errorCon(mensaje: string, traza: string, name = 'TypeError'): Error {
  return Object.assign(new Error(mensaje), { name, stack: traza });
}

describe('informe de fallos', () => {
  it('saca los puntos del código en Chrome y en Firefox, sin rutas ni anfitrión', () => {
    expect(puntosDe(errorCon('x', `TypeError: x\n${MARCO}\n    at async https://caja.lan/worker-AB_1.js:3:4\n    at new Zona (http://localhost/main-A.js:1:9)`)))
      .toEqual(['chunk-3BkrHkKM.js:1:2345 abrir', 'worker-AB_1.js:3:4', 'main-A.js:1:9 Zona']);
    expect(puntosDe(errorCon('x', 'abrir@https://caja.lan/chunk-A1.js:1:2\n@https://caja.lan/main-B.js:5:6')))
      .toEqual(['chunk-A1.js:1:2 abrir', 'main-B.js:5:6']);
  });

  it.each([
    `No se puede leer /home/juan/${NOMBRE}`,
    `${NOMBRE}\n    at secreta (https://x/chunk-JUAN.js:1:2)`,
    `\n    at ${NOMBRE} (https://x/main-JUAN.js:1:2)\n    at JUAN (https://x/main-JUAN.js:1:2)`,
  ])('un mensaje que imita un marco no llega al informe', mensaje => {
    expect(puntosDe(errorCon(mensaje, `TypeError: ${mensaje}\n${MARCO}`))).toEqual(['chunk-3BkrHkKM.js:1:2345 abrir']);
    // Si la traza no contiene el mensaje, no se sabe dónde acaba: nada.
    expect(puntosDe(errorCon('otro', `TypeError: ${mensaje}\n${MARCO}`))).toEqual([]);
  });

  it('valida cada campo y tira lo que no conoce', () => {
    const sucio = {
      fecha: Date.now(), operacion: NOMBRE, estado: 500, mensaje: NOMBRE, ruta: '/home/juan', contrasena: 'secreta',
      causa: { tipo: `Error ${NOMBRE}`, puntos: [NOMBRE] },
      archivos: { cantidad: 1, extensiones: ['pdf', 'JUAN'], tramo: NOMBRE, nombre: NOMBRE },
    };
    const limpio = falloValido(sucio)!;
    expect(JSON.stringify(limpio)).not.toMatch(PRIVADO);
    expect(limpio).toEqual({ fecha: sucio.fecha, estado: 500, archivos: { cantidad: 1, extensiones: ['pdf'] } });
    expect(causaValida({ tipo: 'KeyError', puntos: [`C:/Users/Juan/${NOMBRE}:1 x`, `${NOMBRE}:1 x`, 'JUAN.pdf:1 x', 'home/juan/nomina.docx:1 x', '../x:a', 'JUAN-1:2', 'api/tools/unir_pdf:12 _unir', 3] }))
      .toEqual({ tipo: 'KeyError', puntos: ['api/tools/unir_pdf:12 _unir'] });
    expect(leerFallos(JSON.stringify([sucio, 'x', null, {}]))).toEqual([limpio]);
    expect(leerFallos('{no es json')).toEqual([]);
  });

  it('de los archivos sólo cuenta cuántos, la extensión conocida y un tramo', () => {
    expect(aproximar([{ name: NOMBRE, size: 60 * 1024 ** 2 }])).toEqual({ cantidad: 1, extensiones: ['pdf'], tramo: '50-100 MB' });
    expect(aproximar([{ name: 'a.JUAN', size: 1 }, { name: 'sin-extension', size: 1 }]))
      .toEqual({ cantidad: 2, extensiones: ['otro'], tramo: 'menos de 1 MB' });
    expect(aproximar([{ name: 'a.zip', size: 5 * 1024 ** 3 }])!.tramo).toBe(TRAMOS.at(-1));
    expect(aproximar([])).toBeUndefined();
  });

  it('guarda como mucho quince y siete días', () => {
    let fallos = anotarFallo([], { fecha: Date.now() - 8 * 24 * 3600e3, estado: 500 });
    expect(leerFallos(JSON.stringify(fallos))).toEqual([]);
    for (let i = 0; i < 20; i++) fallos = anotarFallo(fallos, { fecha: Date.now() + i, estado: 500 });
    expect(fallos).toHaveLength(MAXIMO_FALLOS);
  });

  // Las mismas reglas en la Web, Windows y Android.
  it.each([
    [0, undefined, true], [500, undefined, true], [502, undefined, true],
    [503, { tipo: 'TrabajoCaido', puntos: [] }, true], [422, { tipo: 'FzErrorFormat', puntos: [] }, true],
    [413, { tipo: 'gs.codigo-11', puntos: [] }, true],
    [400, undefined, false], [409, undefined, false], [413, undefined, false], [422, undefined, false],
    [429, undefined, false], [503, undefined, false], [504, undefined, false], [507, undefined, false],
  ])('un %i con causa %o ofrece informe: %s', (status, causa, ofrece) => {
    expect(esInformable({ status, error: { error: 'x', causa } })).toBe(ofrece);
  });

  it('distingue un aviso para la persona de un fallo de dentro', () => {
    expect(causaInterna(new Error('Selecciona un PDF.'))).toBeUndefined();
    expect(causaInterna(new DOMException('x', 'AbortError'))).toBeUndefined();
    expect(causaInterna(errorCon('x', '', 'InvalidPasswordException'))).toBeUndefined();
    expect(causaInterna(errorCon('x', `TypeError: x\n${MARCO}`))).toEqual({ tipo: 'TypeError', puntos: ['chunk-3BkrHkKM.js:1:2345 abrir'] });
    expect(causaInterna(errorCon('roto', 'Error: roto\n    at f (https://localhost/assets/mupdf/mupdf-wasm.js:9:8)', 'Error')))
      .toEqual({ tipo: 'Error', puntos: ['mupdf-wasm.js:9:8 f'] });
    expect(causaInterna(new Error('Puede estar dañado', { cause: new Error(NOMBRE) }))!.tipo).toBe('Error');
    // Lo que rechaza un complemento de Capacitor.
    expect(causaInterna(Object.assign(new Error(NOMBRE), { data: { causa: { tipo: 'gs.codigo1', puntos: [] } } })))
      .toEqual({ tipo: 'gs.codigo1', puntos: [] });
  });

  it('escribe el texto con la forma acordada', () => {
    const fecha = Date.UTC(2026, 11, 26, 10, 14);
    expect(textoDelInforme(['Caja de herramientas · Windows · versión 0.7.0'], [
      { fecha, operacion: 'comprimir-pdf', estado: 500, causa: { tipo: 'FzErrorFormat', puntos: ['api/tools/comprimir_pdf:212 _recomprimir', 'api/abrir_pdf:40 abrir'] },
        archivos: { cantidad: 1, extensiones: ['pdf'], tramo: '50-100 MB' } },
      { fecha, operacion: 'unir-pdf', cierre: 'motor' }, { fecha, cierre: 'aplicacion', motivo: 'bloqueo' }, { fecha, operacion: 'visor', estado: 0 },
    ], slug => ({ 'comprimir-pdf': 'Comprimir PDF', 'unir-pdf': 'Unir PDF', visor: 'Visor de PDF' })[slug])).toBe([
      'Caja de herramientas · Windows · versión 0.7.0', '', 'Fallos recientes (UTC)',
      '2026-12-26T10:14Z · Comprimir PDF · HTTP 500 · 1 archivo (pdf), 50-100 MB',
      '  FzErrorFormat · api/tools/comprimir_pdf:212 _recomprimir < api/abrir_pdf:40 abrir',
      '2026-12-26T10:14Z · Cierre inesperado del motor · durante Unir PDF',
      '2026-12-26T10:14Z · Cierre inesperado de la aplicación · sin responder',
      '2026-12-26T10:14Z · Visor de PDF · Sin respuesta',
    ].join('\n'));
  });
});
