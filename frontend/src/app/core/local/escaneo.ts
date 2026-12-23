import { MAXIMO_PIXELES_IMAGEN } from './catalogo';

/** Qué píxeles de la entrada, y con qué peso, forman cada uno de la salida reducida. */
function tramosDeReduccion(entrada: number, salida: number): { desde: number; pesos: number[] }[] {
  const escala = entrada / salida, radio = Math.max(1, escala);
  return Array.from({ length: salida }, (_, n) => {
    const centro = (n + 0.5) * escala;
    const desde = Math.max(0, Math.floor(centro - radio + 0.5)), hasta = Math.min(entrada, Math.floor(centro + radio + 0.5));
    const pesos = Array.from({ length: hasta - desde }, (_, k) => Math.max(0, 1 - Math.abs(desde + k + 0.5 - centro) / radio));
    const suma = pesos.reduce((a, b) => a + b, 0);
    return { desde, pesos: pesos.map(peso => peso / suma) };
  });
}

/**
 * El `GaussianBlur` de Pillow, que no es una gaussiana exacta: son tres pasadas de
 * caja con los extremos ponderados, primero en horizontal y luego en vertical, y
 * redondeando a 8 bits en cada una. Con la exacta, los bordes diferían 28 niveles.
 */
function desenfocar(origen: Uint8Array, w: number, h: number, sigma: number): Uint8Array {
  const varianza = sigma * sigma / 3, l = Math.floor((Math.sqrt(12 * varianza + 1) - 1) / 2);
  const resto = (2 * l + 1) * (l * (l + 1) - 3 * varianza) / (6 * (varianza - (l + 1) ** 2));
  const peso = 1 / (2 * (l + resto) + 1);
  let actual = origen;
  for (const [largo, otros, paso, salto] of [[w, h, 1, w], [h, w, w, 1]]) for (let pasada = 0; pasada < 3; pasada++) {
    const siguiente = new Uint8Array(w * h);
    for (let n = 0; n < otros; n++) {
      const en = (k: number) => actual[n * salto + Math.max(0, Math.min(largo - 1, k)) * paso];
      let caja = 0;
      for (let k = -l; k <= l; k++) caja += en(k);
      for (let k = 0; k < largo; k++) {
        siguiente[n * salto + k * paso] = Math.floor((caja + (en(k - l - 1) + en(k + l + 1)) * resto) * peso + 0.5);
        caja += en(k + l + 1) - en(k - l);
      }
    }
    actual = siguiente;
  }
  return actual;
}

/** Port del tratamiento de iluminación de backend/api/escaneo.py. */
export function limpiarEscaneo(rgba: Uint8ClampedArray, ancho: number, alto: number,
                              modo: string, intensidad: number,
                              salida = new Uint8ClampedArray(rgba.length)): Uint8ClampedArray {
  if (!['blanco-y-negro', 'gris', 'color'].includes(modo)) throw new Error('El modo de escáner no es válido.');
  if (!Number.isInteger(intensidad) || intensidad < 0 || intensidad > 100) throw new Error('La intensidad debe estar entre 0 y 100.');
  if (!Number.isInteger(ancho) || !Number.isInteger(alto) || ancho < 1 || alto < 1
      || ancho * alto > MAXIMO_PIXELES_IMAGEN || rgba.length !== ancho * alto * 4 || salida.length !== rgba.length) {
    throw new Error('Las dimensiones de la imagen no son válidas.');
  }
  const escala = Math.max(1, Math.max(ancho, alto) / 400);
  const w = Math.max(1, Math.floor(ancho / escala)), h = Math.max(1, Math.floor(alto / escala));
  const puntoBlanco = 0.88 - 0.28 * intensidad / 100;
  const columnas = tramosDeReduccion(ancho, w), renglones = tramosDeReduccion(alto, h);
  const canales = modo === 'color' ? [0, 1, 2] : [-1];
  for (const canal of canales) {
    const valor = (x: number, y: number) => {
      const i = (y * ancho + x) * 4, a = rgba[i + 3] / 255;
      const v = canal < 0 ? (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3 : rgba[i + canal];
      return v * a + 255 * (1 - a);
    };
    // En tercios de nivel: el gris es la media de tres canales, y truncarlo movía
    // el suelo del fondo, y con él todas las zonas oscuras.
    const hist = new Uint32Array(766), rango = Math.floor(0.92 * (ancho * alto - 1));
    for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) hist[Math.round(valor(x, y) * 3)]++;
    let acumulado = 0, papel = 255;
    for (let n = 0; n < hist.length; n++) { acumulado += hist[n]; if (acumulado > rango) { papel = n / 3; break; } }
    const suelo = Math.max(1, papel * 0.55);
    // Como `Image.resize(BILINEAR)` de Pillow, que al reducir promedia toda la zona.
    // Con cuatro puntos sueltos, el ruido de una foto real llegaba al filtro de
    // máximo y el fondo salía más claro: hasta 20 niveles en el resultado.
    const filas = new Uint8Array(w * alto);
    for (let y = 0; y < alto; y++) columnas.forEach(({ desde, pesos }, x) => {
      let v = 0;
      for (let k = 0; k < pesos.length; k++) v += pesos[k] * Math.floor(valor(desde + k, y));
      filas[y * w + x] = Math.round(v);
    });
    const pequena = new Uint8Array(w * h);
    renglones.forEach(({ desde, pesos }, y) => {
      for (let x = 0; x < w; x++) {
        let v = 0;
        for (let k = 0; k < pesos.length; k++) v += pesos[k] * filas[(desde + k) * w + x];
        pequena[y * w + x] = Math.round(v);
      }
    });
    const maximo = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let max = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) max = Math.max(max, pequena[Math.max(0,Math.min(h-1,y+dy))*w+Math.max(0,Math.min(w-1,x+dx))]);
      maximo[y*w+x] = max;
    }
    const fondo = desenfocar(maximo, w, h, 12);
    for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) {
      const fx = Math.max(0,(x+0.5)*w/ancho-0.5), fy = Math.max(0,(y+0.5)*h/alto-0.5);
      const ix = Math.floor(fx), iy = Math.floor(fy), dx = fx-ix, dy = fy-iy;
      const a = Math.round(fondo[iy*w+ix]*(1-dx)+fondo[iy*w+Math.min(w-1,ix+1)]*dx);
      const b = Math.round(fondo[Math.min(h-1,iy+1)*w+ix]*(1-dx)+fondo[Math.min(h-1,iy+1)*w+Math.min(w-1,ix+1)]*dx);
      const plano = Math.min(1,valor(x,y)/Math.max(suelo,Math.round(a*(1-dy)+b*dy))/puntoBlanco);
      const byte = modo === 'blanco-y-negro' ? (plano >= 0.5 ? 255 : 0) : Math.floor(plano*255);
      const i = (y*ancho+x)*4;
      if (canal < 0) salida[i] = salida[i+1] = salida[i+2] = byte;
      else salida[i+canal] = byte;
      // Si la salida reutiliza la entrada, los canales restantes aún necesitan su alfa.
      if (canal < 0 || canal === 2) salida[i+3] = 255;
    }
  }
  return salida;
}
