export interface Pareja {a:number|null;b:number|null;estado:'igual'|'cambiada'|'añadida'|'quitada'}

const MAXIMO_PARES_REEMPLAZO = 10_000;
const LADO_CONTENIDO = 12;
const BLANCO = '7'.charCodeAt(0);

function parecido(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let comunes = 0;
  for (const palabra of a) if (b.has(palabra)) comunes++;
  return Math.floor(2000 * comunes / (a.size + b.size));
}

const esVisual = (huella: string) => huella.startsWith('\0');

// Una página con texto repetido lleva su miniatura seguida del texto normalizado.
const partesVisuales = (huella: string) => huella.slice(1).split('\0', 2);

function parecidoRgb(a: string, b: string, maximo: number, penalizacion: number): number {
  let distancia = 0, tinta = 0;
  for (let i = 0; i < a.length; i++) {
    const izquierda = a.charCodeAt(i), derecha = b.charCodeAt(i);
    distancia += Math.abs(izquierda - derecha);
    tinta += BLANCO - Math.min(izquierda, derecha);
  }
  // El fondo blanco no cuenta como contenido compartido.
  return tinta ? Math.max(0, maximo - Math.floor(penalizacion * distancia / tinta)) : 0;
}

function contenidoVisual(miniatura: string): string {
  if (!/^[0-9]{4}$/.test(miniatura.slice(0, 4))) return '';
  const ancho = Number(miniatura.slice(0, 2)), alto = Number(miniatura.slice(2, 4)), datos = miniatura.slice(4);
  if (!ancho || !alto || datos.length !== ancho * alto * 3) return '';
  let x0 = ancho, y0 = alto, x1 = 0, y1 = 0;
  for (let y = 0; y < alto; y++) {
    for (let x = 0; x < ancho; x++) {
      const i = (y * ancho + x) * 3;
      if (Math.min(datos.charCodeAt(i), datos.charCodeAt(i + 1), datos.charCodeAt(i + 2)) <= BLANCO - 3) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
      }
    }
  }
  if (Math.min(x1 - x0, y1 - y0) < 3) return '';

  // Centra el contenido conservando su proporción y promedia cuatro muestras por celda.
  const lado = Math.max(x1 - x0, y1 - y0), muestras = LADO_CONTENIDO * 2;
  const eje = (inicio: number, fin: number) => {
    const centro = (inicio + fin - lado) * muestras;
    return Array.from({ length: muestras }, (_, j) => Math.floor((centro + (2 * j + 1) * lado) / (2 * muestras)));
  };
  const columnas = eje(x0, x1), filas = eje(y0, y1);
  const contenido: number[] = [];
  for (let f = 0; f < muestras; f += 2) {
    for (let c = 0; c < muestras; c += 2) {
      const rgb = [0, 0, 0];
      for (const y of filas.slice(f, f + 2)) {
        for (const x of columnas.slice(c, c + 2)) {
          const i = (y * ancho + x) * 3;
          const dentro = x0 <= x && x < x1 && y0 <= y && y < y1;
          for (let canal = 0; canal < 3; canal++) rgb[canal] += dentro ? datos.charCodeAt(i + canal) : BLANCO;
        }
      }
      contenido.push(...rgb.map(canal => Math.round(canal / 4)));
    }
  }
  return String.fromCharCode(...contenido);
}

function parecidoVisual(a: string, b: string, contenidoA: string, contenidoB: string): number {
  if (!a || !b) return 0;
  const directo = a.length === b.length && a.slice(0, 4) === b.slice(0, 4)
    ? parecidoRgb(a.slice(4), b.slice(4), 2000, 8000) : 0;
  if (directo >= 1500 || !contenidoA || !contenidoB) return directo;
  // Un parecido directo fuerte tiene preferencia sobre el contenido recentrado.
  return Math.max(directo, parecidoRgb(contenidoA, contenidoB, 1500, 2700));
}

/** En un tramo desigual, conserva las parejas con más texto o dibujo en común. */
function reemplazos(a: string[], b: string[], i: number, x: number, j: number, y: number): Pareja[] {
  const salida: Pareja[] = [];
  const aCorto = x - i <= y - j;
  const cortos = Math.min(x - i, y - j), largos = Math.max(x - i, y - j);
  const coincide = (c: number, l: number): Pareja => {
    const ia = i + (aCorto ? c : l), ib = j + (aCorto ? l : c);
    const mismoTexto = esVisual(a[ia]) && esVisual(b[ib]) && partesVisuales(a[ia])[1] === partesVisuales(b[ib])[1];
    return { a: ia, b: ib, estado: mismoTexto ? 'igual' : 'cambiada' };
  };
  const sobra = (l: number): Pareja => aCorto ? { a: null, b: j + l, estado: 'añadida' } : { a: i + l, b: null, estado: 'quitada' };
  if (!cortos || cortos === largos || cortos * largos > MAXIMO_PARES_REEMPLAZO) {
    for (let l = 0; l < largos; l++) salida.push(l < cortos ? coincide(l, l) : sobra(l));
    return salida;
  }

  const palabras = (linea: string) => new Set(esVisual(linea) ? [] : linea.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const izquierda = a.slice(i, x), derecha = b.slice(j, y);
  const [corto, largo] = aCorto ? [izquierda, derecha] : [derecha, izquierda];
  const palabrasCortas = corto.map(palabras), palabrasLargas = largo.map(palabras);
  const miniatura = (huella: string) => esVisual(huella) ? partesVisuales(huella)[0] : '';
  const minisCortas = corto.map(miniatura), minisLargas = largo.map(miniatura);
  const contenidoCorto = minisCortas.map(contenidoVisual), contenidoLargo = minisLargas.map(contenidoVisual);
  const puntajes = Array.from({ length: cortos + 1 }, () => new Int32Array(largos + 1));
  const unir = Array.from({ length: cortos }, () => new Uint8Array(largos));
  for (let c = cortos - 1; c >= 0; c--) {
    // Las posiciones finales sin hueco suficiente para lo pendiente son inviables.
    const ultimo = largos - (cortos - c);
    for (let l = ultimo; l >= 0; l--) {
      const puntaje = minisCortas[c] || minisLargas[l]
        ? parecidoVisual(minisCortas[c], minisLargas[l], contenidoCorto[c], contenidoLargo[l])
        : parecido(palabrasCortas[c], palabrasLargas[l]);
      const pareja = puntaje + puntajes[c + 1][l + 1];
      if (l === ultimo || pareja >= puntajes[c][l + 1]) {
        puntajes[c][l] = pareja;
        unir[c][l] = 1;
      } else puntajes[c][l] = puntajes[c][l + 1];
    }
  }
  for (let c = 0, l = 0; l < largos; l++) {
    salida.push(c < cortos && unir[c][l] ? coincide(c++, l) : sobra(l));
  }
  return salida;
}

/** Coincidencias contiguas más largas, sin descartar líneas repetidas como ruido. */
export function alinear(a:string[],b:string[]):Pareja[] {
  const posiciones=new Map<string,number[]>();
  b.forEach((s,j)=>{const list=posiciones.get(s)??[];list.push(j);posiciones.set(s,list);});
  const pendientes:number[][]=[[0,a.length,0,b.length]],bloques:number[][]=[];
  let trabajo=0;
  while(pendientes.length) {
    const [a0,a1,b0,b1]=pendientes.pop()!;
    let mejor=0,ai=a0,bj=b0,prev=new Map<number,number>();
    for(let i=a0;i<a1;i++) {
      const next=new Map<number,number>();
      for(const j of posiciones.get(a[i])??[]) {
        if(j<b0)continue;if(j>=b1)break;
        if(++trabajo>25_000_000)throw new Error('Hay demasiadas líneas repetidas para comparar este documento. Divide el PDF en tramos.');
        const len=(prev.get(j-1)??0)+1;next.set(j,len);
        if(len>mejor){mejor=len;ai=i-len+1;bj=j-len+1;}
      }
      prev=next;
    }
    if(mejor) {
      bloques.push([ai,bj,mejor]);
      if(a0<ai&&b0<bj)pendientes.push([a0,ai,b0,bj]);
      if(ai+mejor<a1&&bj+mejor<b1)pendientes.push([ai+mejor,a1,bj+mejor,b1]);
    }
  }
  bloques.sort((x,y)=>x[0]-y[0]||x[1]-y[1]);bloques.push([a.length,b.length,0]);
  const parejas:Pareja[]=[];let i=0,j=0;
  for(const [x,y,len] of bloques) {
    for (const pareja of reemplazos(a, b, i, x, j, y)) parejas.push(pareja);
    i = x;
    j = y;
    for(let k=0;k<len;k++)parejas.push({a:i++,b:j++,estado:'igual'});
  }
  return parejas;
}
export function huella(texto:string):string{return texto.trim().replace(/\s+/g,' ').toLowerCase();}
export type Zona=[number,number,number,number];
type Pixeles = Uint8Array | Uint8ClampedArray;
export interface FranjaComparada {
  a: Pixeles;
  b: Pixeles;
  filas: number;
}
/** Diferencia RGB: también detecta cambios de color con luminancia idéntica. */
export function zonasCambiadas(franjas: Iterable<FranjaComparada>, ancho: number): Zona[] {
  const bandas: Zona[] = [];
  let y = 0;
  for (const { a, b, filas } of franjas) {
    if (a.length !== ancho * filas * 3 || b.length !== a.length) {
      throw new Error('Las franjas comparadas no tienen el mismo tamaño RGB.');
    }
    for (let fila = 0; fila < filas; fila++, y++) {
      let x0 = ancho, x1 = -1;
      for (let x = 0, p = fila * ancho * 3; x < ancho; x++, p += 3) {
        if (Math.abs(a[p] - b[p]) >= 40 || Math.abs(a[p + 1] - b[p + 1]) >= 40 || Math.abs(a[p + 2] - b[p + 2]) >= 40) {
          x0 = Math.min(x0, x);
          x1 = x;
        }
      }
      if (x1 < 0) continue;
      const ultima = bandas.at(-1);
      if (ultima && y - ultima[3] <= 10) {
        ultima[0] = Math.min(ultima[0], x0);
        ultima[2] = Math.max(ultima[2], x1 + 1);
        ultima[3] = y + 1;
      } else bandas.push([x0, y, x1 + 1, y + 1]);
    }
  }
  return bandas.filter(([ , inicio, , fin]) => fin - inicio >= 3);
}
export function recuadrar(data:Uint8Array|Uint8ClampedArray,w:number,h:number,zonas:Zona[]):void {
  for(const [a,b,c,d] of zonas) {
    const x0=Math.max(0,a-4),y0=Math.max(0,b-4),x1=Math.min(w-1,c+4),y1=Math.min(h-1,d+4);
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++) {
      const alpha=x<x0+2||x>x1-2||y<y0+2||y>y1-2?1:30/255,i=(y*w+x)*3;
      for(let k=0;k<3;k++)data[i+k]=Math.round(data[i+k]*(1-alpha)+[214,45,45][k]*alpha);
    }
  }
}
