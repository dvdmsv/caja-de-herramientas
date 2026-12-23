import type * as MuPDF from 'mupdf';

export type RecorteIlustracion = {
  matriz: MuPDF.Matrix;
  caja: MuPDF.Rect;
  rectangulo: boolean;
  trazo?: MuPDF.StrokeState;
} & ({ tipo: 'trazado'; trazado: MuPDF.Path; parImpar: boolean } | { tipo: 'texto'; texto: MuPDF.Text });

export interface AparicionIlustracion {
  imagen: MuPDF.Image;
  transformacion: MuPDF.Matrix;
  caja: MuPDF.Rect;
  recortes: RecorteIlustracion[];
  opacidad: number;
  /** Bajo una máscara de la página: su puesto entre las imágenes dibujadas. */
  enmascarada?: number;
}

const claveGlifo = (caracter: string, x: number, y: number) => `${caracter}:${Math.round(x * 100)},${Math.round(y * 100)}`;

function recorrerGlifos(texto: MuPDF.Text, [a, b, c, d, tx, ty]: MuPDF.Matrix, visitar: (clave: string) => void): void {
  texto.walk({ showGlyph(_fuente, [, , , , x, y], _glifo, unicode) {
    if (unicode >= 0 && unicode <= 0x10ffff) {
      visitar(claveGlifo(String.fromCodePoint(unicode), a * x + c * y + tx, b * x + d * y + ty));
    }
  } });
}

function formaRectangulo(trazado: MuPDF.Path, [a, b, c, d, tx, ty]: MuPDF.Matrix): boolean {
  const puntos: MuPDF.Point[] = [];
  let subtrazados = 0, curvas = false;
  trazado.walk({
    moveTo(x, y) { subtrazados++; puntos.push([a * x + c * y + tx, b * x + d * y + ty]); },
    lineTo(x, y) { puntos.push([a * x + c * y + tx, b * x + d * y + ty]); },
    curveTo() { curvas = true; },
  });
  if (curvas || subtrazados !== 1) return false;
  if (puntos.length === 5 && puntos[0].every((valor, i) => valor === puntos[4][i])) puntos.pop();
  if (puntos.length !== 4 || new Set(puntos.map(p => p.join(','))).size !== 4) return false;
  return puntos.every(([x, y], i) => {
    const [x2, y2] = puntos[(i + 1) % puntos.length];
    return (Math.abs(x - x2) < .001) !== (Math.abs(y - y2) < .001);
  });
}

/** Localiza los recortes y la opacidad según la secuencia de dibujo de la página. */
export function recortesDeIlustracion(m: typeof MuPDF, pagina: MuPDF.PDFPage, retenidos: { destroy(): void }[],
                                      imagenes: Map<number, MuPDF.Image>) {
  const pila: (RecorteIlustracion | 'mascara' | undefined)[] = [];
  const apariciones: AparicionIlustracion[] = [];
  const glifosDeRecorte = new Set<string>();
  const textosPintados: { texto: MuPDF.Text; matriz: MuPDF.Matrix }[] = [];
  let mascaras = 0, dibujadas = 0;
  const opacidades = [1];
  const recortarTexto = (texto: MuPDF.Text, matriz: MuPDF.Matrix, trazo?: MuPDF.StrokeState) => {
    retenidos.push(texto);
    if (trazo) retenidos.push(trazo);
    const caja = texto.getBounds(trazo ?? null!, matriz);
    pila.push({ tipo: 'texto', texto, trazo, matriz, caja, rectangulo: false });
    recorrerGlifos(texto, matriz, clave => glifosDeRecorte.add(clave));
  };
  const recogerTextoPintado = (texto: MuPDF.Text, matriz: MuPDF.Matrix, alfa: number) => {
    if (alfa > 0 && !mascaras) textosPintados.push({ texto, matriz });
    else texto.destroy();
  };
  const dispositivo = new m.Device({
    clipPath(trazado, parImpar, matriz) {
      retenidos.push(trazado);
      // MuPDF acepta null para calcular el área del relleno sin añadir el ancho del borde.
      const caja = trazado.getBounds(null!, matriz);
      pila.push({ tipo: 'trazado', trazado, matriz, caja, parImpar, rectangulo: formaRectangulo(trazado, matriz) });
    },
    clipStrokePath(trazado, trazo, matriz) {
      retenidos.push(trazado, trazo);
      const caja = trazado.getBounds(trazo, matriz);
      pila.push({ tipo: 'trazado', trazado, trazo, matriz, caja, parImpar: false, rectangulo: false });
    },
    clipText: recortarTexto,
    clipStrokeText(texto, trazo, matriz) { recortarTexto(texto, matriz, trazo); },
    fillText(texto, matriz, espacio, _color, alfa) {
      espacio.destroy();
      recogerTextoPintado(texto, matriz, alfa);
    },
    strokeText(texto, trazo, matriz, espacio, _color, alfa) {
      trazo.destroy();
      espacio.destroy();
      recogerTextoPintado(texto, matriz, alfa);
    },
    clipImageMask(imagen) { imagen.destroy(); pila.push(undefined); },
    popClip() { pila.pop(); },
    beginMask(_caja, _luminosidad, espacio) { espacio.destroy(); mascaras++; },
    endMask() { mascaras--; pila.push('mascara'); },
    beginGroup(_caja, espacio, _aislado, _knockout, _mezcla, alfa) {
      espacio.destroy();
      opacidades.push(opacidades.at(-1)! * alfa);
    },
    endGroup() { opacidades.pop(); },
    fillImage(imagen, matriz, alfa) {
      const opacidad = opacidades.at(-1)! * alfa;
      const puesto = mascaras ? undefined : dibujadas++;
      if (puesto === undefined || opacidad <= 0) { imagen.destroy(); return; }
      let original = imagenes.get(imagen.pointer);
      if (original) imagen.destroy();
      else {
        original = imagen;
        imagenes.set(imagen.pointer, imagen);
        retenidos.push(imagen);
      }
      apariciones.push({ imagen: original, transformacion: matriz, caja: m.Rect.transform([0, 0, 1, 1], matriz),
        recortes: pila.filter(recorte => typeof recorte === 'object'), opacidad,
        enmascarada: pila.includes('mascara') ? puesto : undefined });
    },
  });
  try {
    pagina.runPageContents(dispositivo, m.Matrix.identity);
    dispositivo.close();
    for (const { texto, matriz } of textosPintados) {
      if (!glifosDeRecorte.size) break;
      recorrerGlifos(texto, matriz, clave => glifosDeRecorte.delete(clave));
    }
  } finally {
    for (const { texto } of textosPintados) texto.destroy();
    dispositivo.destroy();
  }
  return { apariciones, omitirGlifo: (caracter: string, [x, y]: MuPDF.Point) => glifosDeRecorte.has(claveGlifo(caracter, x, y)) };
}

const SOLO_EN_MASCARA = new Set<string | symbol>(['fillPath', 'strokePath', 'fillText', 'strokeText', 'fillShade', 'fillImageMask', 'ignoreText']);

/**
 * MuPDF.js 1.28.1 entrega los sombreados sin contarlos como suyos, al contrario
 * que los trazados o las imágenes: liberarlos, a mano o por el recolector,
 * corrompe la memoria del motor.
 */
export function olvidarSombreado(m: typeof MuPDF, sombreado: MuPDF.Shade): void {
  (m.Shade as unknown as { _finalizer: FinalizationRegistry<number> })._finalizer.unregister(sombreado);
  sombreado.pointer = 0 as typeof sombreado.pointer;
}

/**
 * Dibuja una sola imagen de la página, con los recortes, grupos y máscaras que
 * la rodean. Dentro de la definición de una máscara pasa todo: es lo que le da
 * forma.
 */
export function dibujarImagenAislada(m: typeof MuPDF, pagina: MuPDF.PDFPage, elegida: number, matriz: MuPDF.Matrix,
                                     destino: MuPDF.Device): void {
  let mascaras = 0, dibujadas = 0;
  const filtro = new m.Device(new Proxy(destino, {
    get(salida, nombre) {
      const metodo = Reflect.get(salida, nombre);
      if (nombre === 'close' || typeof metodo !== 'function') return undefined;
      return (...argumentos: unknown[]) => {
        try {
          if (nombre === 'beginMask') mascaras++;
          if (nombre === 'endMask') mascaras--;
          if (!mascaras && (SOLO_EN_MASCARA.has(nombre) || (nombre === 'fillImage' && dibujadas++ !== elegida))) return undefined;
          return metodo.apply(salida, argumentos);
        } finally {
          for (const argumento of argumentos) {
            if (argumento instanceof m.Shade) olvidarSombreado(m, argumento);
            else if (argumento instanceof m.Path || argumento instanceof m.Text || argumento instanceof m.Image
              || argumento instanceof m.StrokeState || argumento instanceof m.ColorSpace) argumento.destroy();
          }
        }
      };
    },
  }));
  try {
    pagina.runPageContents(filtro, matriz);
    filtro.close();
  } finally { filtro.destroy(); }
}
