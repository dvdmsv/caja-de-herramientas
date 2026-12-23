import { describe, it, expect } from 'vitest';
import { limpiarEscaneo } from '../../src/app/core/local/escaneo';

describe('escaneo local: iluminación, tinta y color', () => {
  const w = 200, h = 240;
  function foto() {
    const a = new Uint8ClampedArray(w*h*4);
    for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
      const i=(y*w+x)*4, sombra=1-0.45*(x/w*0.7+y/h*0.3);
      const tinta = x>30 && x<170 && y>30 && y<210 && y%20<2;
      for(let c=0;c<3;c++) a[i+c]=(tinta?35:[238,232,214][c])*sombra;
      a[i+3]=255;
    }
    return a;
  }
  for(const modo of ['blanco-y-negro','gris','color']) it(`blanquea sombras y conserva tinta en ${modo}`,()=>{
    const r=limpiarEscaneo(foto(),w,h,modo,50);
    for(const x of [10,100,190]) for(const c of [0,1,2]) expect(r[(15*w+x)*4+c]).toBeGreaterThanOrEqual(250);
    expect(r[(40*w+80)*4]).toBeLessThan(90);
    expect(r[(15*w+100)*4+3]).toBe(255);
    if(modo==='blanco-y-negro') expect(new Set(r)).toEqual(new Set([0,255]));
  });
  it('no convierte una imagen negra en papel blanco',()=>{
    const a=new Uint8ClampedArray(40*40*4); for(let i=3;i<a.length;i+=4)a[i]=255;
    const r=limpiarEscaneo(a,40,40,'color',100);
    expect(r[0]).toBe(0); expect(r[1]).toBe(0); expect(r[2]).toBe(0);
  });
  it('conserva el resultado en color al reutilizar una entrada translúcida', () => {
    const entrada = foto();
    for (let i = 3; i < entrada.length; i += 4) entrada[i] = i % 255;
    const esperada = limpiarEscaneo(entrada, w, h, 'color', 50);
    expect(limpiarEscaneo(entrada, w, h, 'color', 50, entrada)).toBe(entrada);
    expect(entrada).toEqual(esperada);
  });
  /** Los valores salen de `backend/api/escaneo.py` con la misma imagen, generada allí con la misma fórmula. */
  it('coincide con Flask en una foto con ruido, sombra y una zona oscura', () => {
    const ancho = 900, alto = 700, rgba = new Uint8ClampedArray(ancho * alto * 4).fill(255);
    let semilla = 1;
    for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) {
      semilla = Number((BigInt(semilla) * 1103515245n + 12345n) % 2147483648n);
      const ruido = (semilla >> 16) % 41 - 20, luz = 100 - Math.floor(x * 40 / ancho) - Math.floor(y * 15 / alto);
      const base = x < 150 ? [60, 45, 30] : x > 300 && x < 800 && y % 40 < 5 ? [40, 38, 36] : [226, 214, 186];
      base.forEach((b, c) => { rgba[(y * ancho + x) * 4 + c] = Math.floor(b * luz / 100) + ruido; });
    }
    const esperado: Record<string, (number | number[])[]> = {
      'blanco-y-negro': [255, 255, 255, 0, 255, 255, 0, 255, 0, 255, 0, 255, 255, 255, 255, 255, 255, 255, 0, 255, 255, 255, 255, 255, 255],
      'gris': [157, 172, 255, 79, 255, 156, 96, 255, 17, 255, 118, 133, 255, 255, 255, 129, 171, 255, 23, 255, 192, 150, 255, 255, 255],
      'color': [[193, 153, 117], [188, 167, 152], [255, 255, 255], [76, 76, 85], [255, 255, 255], [190, 153, 117], [123, 94, 61], [255, 255, 255], [19, 16, 16], [255, 255, 255], [155, 115, 78], [155, 130, 107], [255, 255, 255], [255, 255, 255], [255, 255, 255], [161, 125, 93], [189, 165, 144], [255, 255, 255], [24, 23, 21], [255, 255, 255], [219, 187, 164], [172, 146, 121], [255, 255, 255], [255, 255, 255], [255, 255, 255]],
    };
    for (const [modo, valores] of Object.entries(esperado)) {
      const salida = limpiarEscaneo(rgba, ancho, alto, modo, 50);
      const puntos = [3, 122, 350, 601, 696].flatMap(y => [4, 140, 160, 500, 895].map(x => (y * ancho + x) * 4));
      puntos.forEach((i, n) => [valores[n]].flat().forEach((v, c) =>
        expect(Math.abs(salida[i + c] - v), `${modo}, punto ${n}`).toBeLessThanOrEqual(1)));
    }
  });
  it('valida parámetros y tamaño',()=>{
    expect(()=>limpiarEscaneo(foto(),w,h,'otro',50)).toThrow('modo');
    expect(()=>limpiarEscaneo(foto(),w,h,'gris',101)).toThrow('intensidad');
    expect(()=>limpiarEscaneo(new Uint8ClampedArray(4),w,h,'gris',50)).toThrow('dimensiones');
  });
});
