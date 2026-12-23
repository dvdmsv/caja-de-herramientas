import type * as MuPDF from 'mupdf';
import type { DefaultTreeAdapterMap } from 'parse5';
import { list } from 'postcss';
import { MAXIMO_PIXELES_IMAGEN } from './catalogo';
import { abrirDegradado, leerDegradado, type DegradadoHtml } from './html-degradados';
import { longitudCss, posicionCss } from './html-medidas-fondo';
import type { VectoresSvgHtml } from './html-svg-pdf';
import type { CapaFondoHtml, FondoHtml, LadosHtml, RasterizarSvg } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Nodo = DefaultTreeAdapterMap['node'];
type Color = [number, number, number, number];
type Capa = Omit<CapaFondoHtml, 'url' | 'degradado'> & ({ imagen: MuPDF.Image } | { degradado: DegradadoHtml });
type Fondo = Omit<FondoHtml, 'base' | 'baseTabla' | 'capas' | 'bordePintado'> & { base: Color; baseTabla: Color[]; capas: Capa[];
  bordePintado?: { estilo: 'solid' | 'dashed' | 'dotted'; color: Color } };
type EspacioPagina = { hoja: MuPDF.Rect; contenido: MuPDF.Rect; fragmentado: boolean };

async function imagenData(m: typeof MuPDF, origen: string, rasterizar?: RasterizarSvg): Promise<MuPDF.Image | null> {
  try {
    const url = new URL(origen);
    const cabecera = /^(image\/[a-z\d.+-]+)((?:;[^,]*)?),/i.exec(url.pathname);
    if (url.protocol !== 'data:' || !cabecera) return null;
    const tipo = cabecera[1].toLowerCase();
    const carga = url.pathname.slice(cabecera[0].length);
    const bytes = /;base64(?:;|$)/i.test(cabecera[2]) ? atob(decodeURIComponent(carga))
      : encodeURI(carga).replace(/%25(?=[0-9a-f]{2})/gi, '%')
        .replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    let archivo = new Blob([Uint8Array.from(bytes, c => c.charCodeAt(0))], { type: tipo });
    if (tipo === 'image/svg+xml') {
      const png = await rasterizar?.(archivo);
      if (!png) return null;
      archivo = png;
    }
    if (archivo.type !== 'image/png' && archivo.type !== 'image/jpeg') {
      const { lienzo, liberarLienzo } = await import('./imagenes');
      const canvas = await lienzo(archivo, m);
      try { archivo = await canvas.convertToBlob({ type: 'image/png' }); }
      finally { liberarLienzo(canvas); }
    }
    const imagen = new m.Image(await archivo.arrayBuffer());
    if (imagen.getWidth() * imagen.getHeight() <= MAXIMO_PIXELES_IMAGEN) return imagen;
    imagen.destroy();
  } catch { /* Una imagen ilegible no impide imprimir el resto del documento. */ }
  return null;
}

function colorCss(base: string): Color | undefined {
  const rgb = /^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/.exec(base);
  if (!rgb) return;
  return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255, Number(rgb[4] ?? 1)];
}

export function limiteTrazado(ruta: MuPDF.Path, matriz: MuPDF.Matrix): MuPDF.Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const [a, b, c, d, e, f] = matriz;
  const punto = (x: number, y: number) => {
    const xx = a * x + c * y + e, yy = b * x + d * y + f;
    x0 = Math.min(x0, xx); y0 = Math.min(y0, yy); x1 = Math.max(x1, xx); y1 = Math.max(y1, yy);
  };
  ruta.walk({ moveTo: punto, lineTo: punto, curveTo: (xa, ya, xb, yb, x, y) => {
    punto(xa, ya); punto(xb, yb); punto(x, y);
  } });
  return [x0, y0, x1, y1];
}

function cajaFondo(caja: MuPDF.Rect, tipo: string, fondo: Fondo): MuPDF.Rect {
  const lados: LadosHtml = tipo === 'border-box' ? fondo.bordes.map(n => -n) as LadosHtml
    : tipo === 'content-box' ? fondo.relleno : [0, 0, 0, 0];
  return [caja[0] + lados[3], caja[1] + lados[0], caja[2] - lados[1], caja[3] - lados[2]];
}

function interseccion(a: MuPDF.Rect, b: MuPDF.Rect): MuPDF.Rect {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

function fragmentoFondo(caja: MuPDF.Rect, tipo: string, fondo: Fondo, pagina: EspacioPagina): MuPDF.Rect {
  if (fondo.lienzo) return pagina.contenido;
  const area = cajaFondo(caja, tipo, fondo);
  if (!pagina.fragmentado) return area;
  // El HTML de MuPDF repite la caja completa desplazada. WeasyPrint calcula el fondo en el fragmento visible.
  return [area[0], Math.max(area[1], pagina.contenido[1]), area[2], Math.min(area[3], pagina.contenido[3])];
}

function trazarCaja(ruta: MuPDF.Path, area: MuPDF.Rect, exterior: MuPDF.Rect, radios: FondoHtml['radios']): void {
  if (!radios) { ruta.rect(...area); return; }
  const [x0, y0, x1, y1] = area;
  const ancho = exterior[2] - exterior[0], alto = exterior[3] - exterior[1];
  const entrantes = [
    [x0 - exterior[0], y0 - exterior[1]],
    [exterior[2] - x1, y0 - exterior[1]],
    [exterior[2] - x1, exterior[3] - y1],
    [x0 - exterior[0], exterior[3] - y1],
  ];
  const esquinas = radios.map((radio, i) => {
    const [horizontal, vertical = horizontal] = list.space(radio);
    const [dx, dy] = entrantes[i];
    return [Math.max(0, (longitudCss(horizontal, ancho) ?? 0) - dx),
      Math.max(0, (longitudCss(vertical, alto) ?? 0) - dy)];
  });
  if (esquinas.every(([x, y]) => !x || !y)) { ruta.rect(...area); return; }
  const [[sx, sy], [dx, dy], [ix, iy], [lx, ly]] = esquinas;
  const limite = (longitud: number, suma: number) => suma > 0 ? longitud / suma : 1;
  const escala = Math.min(1, limite(x1 - x0, sx + dx), limite(x1 - x0, lx + ix),
    limite(y1 - y0, sy + ly), limite(y1 - y0, dy + iy));
  const [[siX, siY], [sdX, sdY], [idX, idY], [iiX, iiY]] = esquinas.map(([x, y]) => [x * escala, y * escala]);
  // El mismo control de Bézier que usa WeasyPrint para los fondos y bordes.
  const control = 0.45;
  ruta.moveTo(x0 + siX, y0);
  ruta.lineTo(x1 - sdX, y0);
  ruta.curveTo(x1 - sdX * control, y0, x1, y0 + sdY * control, x1, y0 + sdY);
  ruta.lineTo(x1, y1 - idY);
  ruta.curveTo(x1, y1 - idY * control, x1 - idX * control, y1, x1 - idX, y1);
  ruta.lineTo(x0 + iiX, y1);
  ruta.curveTo(x0 + iiX * control, y1, x0, y1 - iiY * control, x0, y1 - iiY);
  ruta.lineTo(x0, y0 + siY);
  ruta.curveTo(x0, y0 + siY * control, x0 + siX * control, y0, x0 + siX, y0);
  ruta.closePath();
}

function recortarCaja(m: typeof MuPDF, destino: MuPDF.Device, area: MuPDF.Rect, exterior = area, radios?: FondoHtml['radios']): void {
  const ruta = new m.Path();
  try {
    trazarCaja(ruta, area, exterior, radios);
    destino.clipPath(ruta, false, m.Matrix.identity);
  } finally { ruta.destroy(); }
}

function rellenarBase(m: typeof MuPDF, destino: MuPDF.Device, fondo: Fondo, caja: MuPDF.Rect,
                      pagina: EspacioPagina, recorte: string, colores: Color[], opacidad: number): void {
  const rectangulo = fragmentoFondo(caja, recorte, fondo, pagina);
  if (m.Rect.isEmpty(rectangulo)) return;
  const exterior = cajaFondo(caja, 'border-box', fondo);
  const area = fondo.radios ? cajaFondo(caja, recorte, fondo) : rectangulo;
  const recortado = fondo.radios && (rectangulo[1] !== area[1] || rectangulo[3] !== area[3]);
  const ruta = new m.Path();
  try {
    trazarCaja(ruta, area, exterior, fondo.radios);
    if (recortado) recortarCaja(m, destino, rectangulo);
    try {
      for (const [r, g, b, alfa] of colores) destino.fillPath(ruta, false, m.Matrix.identity, m.ColorSpace.DeviceRGB, [r, g, b], alfa * opacidad);
    } finally { if (recortado) destino.popClip(); }
  } finally { ruta.destroy(); }
}

function dibujarPunto(ruta: MuPDF.Path, x: number, y: number, radio: number): void {
  const control = radio * 0.5522847498;
  ruta.moveTo(x + radio, y);
  ruta.curveTo(x + radio, y + control, x + control, y + radio, x, y + radio);
  ruta.curveTo(x - control, y + radio, x - radio, y + control, x - radio, y);
  ruta.curveTo(x - radio, y - control, x - control, y - radio, x, y - radio);
  ruta.curveTo(x + control, y - radio, x + radio, y - control, x + radio, y);
  ruta.closePath();
}

function pintarBorde(m: typeof MuPDF, destino: MuPDF.Device, fondo: Fondo, caja: MuPDF.Rect, opacidad: number): void {
  const borde = fondo.bordePintado;
  if (!borde) return;
  const [r, g, b, alfa] = borde.color;
  const color: MuPDF.Color = [r, g, b];
  const exterior = cajaFondo(caja, 'border-box', fondo);
  if (borde.estilo === 'solid') {
    const anillo = new m.Path();
    try {
      trazarCaja(anillo, exterior, exterior, fondo.radios);
      if (!m.Rect.isEmpty(caja)) trazarCaja(anillo, caja, exterior, fondo.radios);
      destino.fillPath(anillo, true, m.Matrix.identity, m.ColorSpace.DeviceRGB, color, alfa * opacidad);
    } finally { anillo.destroy(); }
    return;
  }
  const [x0, y0, x1, y1] = exterior;
  const [arriba, derecha, abajo, izquierda] = fondo.bordes;
  const lados = [
    [x0, y0 + arriba / 2, x1, y0 + arriba / 2, arriba],
    [x1 - derecha / 2, y0, x1 - derecha / 2, y1, derecha],
    [x0, y1 - abajo / 2, x1, y1 - abajo / 2, abajo],
    [x0 + izquierda / 2, y0, x0 + izquierda / 2, y1, izquierda],
  ];
  const puntos = borde.estilo === 'dotted';
  for (const [xa, ya, xb, yb, ancho] of lados) {
    if (!ancho) continue;
    const longitud = xb - xa + yb - ya;
    if (longitud <= 0) continue;
    // El escritor de MuPDF pierde el patrón de guiones al escribir el PDF.
    // Una sola trayectoria por lado conserva sus huecos y los dos extremos.
    const tramos = Math.floor(longitud / (puntos ? 2 * ancho : 6 * ancho));
    const horizontal = ya === yb;
    const segmento = new m.Path();
    try {
      if (puntos) {
        const radio = Math.min(ancho, longitud) / 2;
        const pasos = Math.max(1, tramos);
        for (let i = 0; i <= pasos; i++) {
          const centro = radio + i * (longitud - 2 * radio) / pasos;
          dibujarPunto(segmento, xa + (horizontal ? centro : 0), ya + (horizontal ? 0 : centro), radio);
        }
      } else {
        const paso = longitud / (2 * tramos + 1);
        for (let i = 0; i <= tramos; i++) {
          const inicio = 2 * i * paso;
          if (horizontal) segmento.rect(xa + inicio, ya - ancho / 2, xa + inicio + paso, ya + ancho / 2);
          else segmento.rect(xa - ancho / 2, ya + inicio, xa + ancho / 2, ya + inicio + paso);
        }
      }
      destino.fillPath(segmento, false, m.Matrix.identity, m.ColorSpace.DeviceRGB, color, alfa * opacidad);
    } finally { segmento.destroy(); }
  }
}

function medidaCapa(capa: Capa, ancho: number, alto: number): [number, number] {
  const [x = 'auto', y = 'auto'] = list.space(capa.tamano);
  const a = longitudCss(x, ancho), b = longitudCss(y, alto);
  if ('degradado' in capa) return [a ?? ancho, b ?? alto];
  const w = capa.imagen.getWidth() * 0.75, h = capa.imagen.getHeight() * 0.75;
  if (capa.tamano === 'cover' || capa.tamano === 'contain') {
    const escala = (capa.tamano === 'cover' ? Math.max : Math.min)(ancho / w, alto / h);
    return [w * escala, h * escala];
  }
  return [a ?? (b === undefined ? w : b * w / h), b ?? (a === undefined ? h : a * h / w)];
}

function disposicion(inicio: number, limite: number, clip0: number, clip1: number,
                     tamano: number, posicion: string, repeticion: string) {
  const longitud = limite - inicio, cantidad = Math.floor(longitud / tamano);
  if (repeticion === 'space' && cantidad >= 2) {
    return { inicio, paso: (longitud - tamano) / (cantidad - 1), corte0: Math.max(inicio, clip0), corte1: Math.min(limite, clip1) };
  }
  const primero = inicio + posicionCss(posicion, longitud - tamano);
  if (repeticion === 'no-repeat' || repeticion === 'space') {
    return { inicio: primero, paso: tamano, corte0: Math.max(primero, clip0), corte1: Math.min(primero + tamano, clip1) };
  }
  return { inicio: primero + Math.floor((clip0 - primero) / tamano) * tamano, paso: tamano, corte0: clip0, corte1: clip1 };
}

function rellenarCapa(m: typeof MuPDF, destino: MuPDF.Device, fondo: Fondo, capa: Capa,
                      caja: MuPDF.Rect, pagina: EspacioPagina, opacidad: number): void {
  if (capa.recorte === 'text' || capa.recorte === 'border-area') return;
  const clip = interseccion(fragmentoFondo(caja, capa.recorte, fondo, pagina), pagina.hoja);
  const area = capa.anclaje === 'fixed' ? fondo.lienzo ? pagina.hoja : pagina.contenido
    : fragmentoFondo(caja, capa.origen, fondo, pagina);
  if (m.Rect.isEmpty(clip) || m.Rect.isEmpty(area)) return;
  const ancho = area[2] - area[0], alto = area[3] - area[1];
  let [w, h] = medidaCapa(capa, ancho, alto);
  if (w <= 0 || h <= 0 || !Number.isFinite(w) || !Number.isFinite(h)) return;
  const repeticion = capa.repeticion === 'repeat-x' ? 'repeat no-repeat' : capa.repeticion === 'repeat-y' ? 'no-repeat repeat' : capa.repeticion;
  const [rx, ry = rx] = repeticion.split(/\s+/);
  // Una tesela subpíxel no puede distinguirse al rasterizar a 96 ppp.
  if (rx !== 'no-repeat') w = Math.max(0.75, w);
  if (ry !== 'no-repeat') h = Math.max(0.75, h);
  const [sx = 'auto', sy = 'auto'] = list.space(capa.tamano);
  if (rx === 'round') {
    const nuevo = ancho / Math.max(1, Math.round(ancho / w));
    if (ry !== 'round' && sy === 'auto' && sx !== 'cover' && sx !== 'contain') h *= nuevo / w;
    w = nuevo;
  }
  if (ry === 'round') {
    const nuevo = alto / Math.max(1, Math.round(alto / h));
    if (rx !== 'round' && sx === 'auto') w *= nuevo / h;
    h = nuevo;
  }
  const x = disposicion(area[0], area[2], clip[0], clip[2], w, rx === 'round' ? '0%' : capa.x, rx);
  const y = disposicion(area[1], area[3], clip[1], clip[3], h, ry === 'round' ? '0%' : capa.y, ry);
  const visible: MuPDF.Rect = [x.corte0, y.corte0, x.corte1, y.corte1];
  if (m.Rect.isEmpty(visible)) return;
  const matriz: MuPDF.Matrix = [w, 0, 0, h, x.inicio, y.inicio];
  recortarCaja(m, destino, visible);
  let recorteRedondeado = false;
  let documentoDegradado: MuPDF.PDFDocument | undefined, degradado: MuPDF.PDFPage | undefined;
  const pintar = (dispositivo: MuPDF.Device, alfa: number) => {
    if ('imagen' in capa) { dispositivo.fillImage(capa.imagen, matriz, alfa); return; }
    if (!degradado) return;
    if (alfa !== 1) dispositivo.beginGroup(visible, m.ColorSpace.DeviceRGB, true, false, 'Normal', alfa);
    try { degradado.run(dispositivo, m.Matrix.translate(x.inicio, y.inicio)); }
    finally { if (alfa !== 1) dispositivo.endGroup(); }
  };
  try {
    if (fondo.radios) {
      recortarCaja(m, destino, cajaFondo(caja, capa.recorte, fondo), cajaFondo(caja, 'border-box', fondo), fondo.radios);
      recorteRedondeado = true;
    }
    if ('degradado' in capa) {
      documentoDegradado = abrirDegradado(m, capa.degradado, w, h);
      degradado = documentoDegradado.loadPage(0);
    }
    if (visible[2] <= x.inicio + w && visible[3] <= y.inicio + h) pintar(destino, opacidad);
    else {
      // El escritor PDF de MuPDF no admite patrones. El dispositivo de píxeles sí tesela en una sola superficie.
      const escala = 4 / 3;
      const pixeles: MuPDF.Rect = [Math.floor(visible[0] * escala), Math.floor(visible[1] * escala),
        Math.ceil(visible[2] * escala), Math.ceil(visible[3] * escala)];
      const mapa = new m.Pixmap(m.ColorSpace.DeviceRGB, pixeles, true);
      try {
        mapa.clear(0);
        const dibujo = new m.DrawDevice(m.Matrix.scale(escala, escala), mapa);
        try {
          const tesela: MuPDF.Rect = [x.inicio, y.inicio, x.inicio + w, y.inicio + h];
          dibujo.beginTile(visible, tesela, x.paso, y.paso, m.Matrix.identity, 0, 0);
          pintar(dibujo, 1);
          dibujo.endTile();
          dibujo.close();
        } finally { dibujo.destroy(); }
        const imagen = new m.Image(mapa);
        try { destino.fillImage(imagen, [mapa.getWidth() / escala, 0, 0, mapa.getHeight() / escala, pixeles[0] / escala, pixeles[1] / escala], opacidad); }
        finally { imagen.destroy(); }
      } finally { mapa.destroy(); }
    }
  } finally {
    degradado?.destroy();
    documentoDegradado?.destroy();
    if (recorteRedondeado) destino.popClip();
    destino.popClip();
  }
}

export class FondosHtmlPdf {
  private readonly imagenes = new Map<string, MuPDF.Image | null>();
  private readonly fondos = new Map<number, Fondo>();

  constructor(private readonly m: typeof MuPDF) {}

  private registrar(fondo: Fondo): string {
    let marca: number;
    do { marca = crypto.getRandomValues(new Uint32Array(1))[0] & 0xffffff; }
    while (marca === 0 || marca === 0xffffff || this.fondos.has(marca));
    this.fondos.set(marca, fondo);
    return marca.toString(16).padStart(6, '0');
  }

  async preparar(elementos: Elemento[], fondos: FondoHtml[], rasterizar?: RasterizarSvg): Promise<void> {
    for (const fondo of fondos) {
      const base = colorCss(fondo.base);
      if (!base) continue;
      const capas: Capa[] = [];
      for (const capa of fondo.capas) {
        if ('url' in capa) {
          if (!this.imagenes.has(capa.url)) this.imagenes.set(capa.url, await imagenData(this.m, capa.url, rasterizar));
          const imagen = this.imagenes.get(capa.url);
          if (imagen) capas.push({ ...capa, imagen });
        } else {
          const degradado = leerDegradado(capa.degradado);
          if (degradado) capas.push({ ...capa, degradado });
        }
      }
      const colorBorde = fondo.bordePintado && colorCss(fondo.bordePintado.color);
      const bordePintado = colorBorde && fondo.bordePintado && { estilo: fondo.bordePintado.estilo, color: colorBorde };
      const baseTabla = (fondo.baseTabla ?? []).map(colorCss).filter((color): color is Color => !!color);
      if (!capas.length && !fondo.reponerBase && !bordePintado && !baseTabla.length) continue;
      const color = this.registrar({ ...fondo, base, baseTabla, capas, bordePintado });
      const elemento = elementos[fondo.indice], estilo = elemento.attrs.find(a => a.name === 'style');
      const propiedad = `background-color:#${color} !important` + (bordePintado ? ';border-color:transparent!important' : '');
      if (estilo) {
        const anterior = estilo.value.trimEnd();
        estilo.value = anterior + (anterior && !anterior.endsWith(';') ? ';' : '') + propiedad;
      }
      else elemento.attrs.push({ name: 'style', value: propiedad });
    }
  }

  ajustarFragmentos(raiz: Nodo): void {
    if (!this.fondos.size) return;
    const pendientes = [raiz], variantes = new Map<string, string>();
    while (pendientes.length) {
      const nodo = pendientes.pop()!;
      if ('childNodes' in nodo) for (const hijo of nodo.childNodes) pendientes.push(hijo);
      if (!('tagName' in nodo)) continue;
      const estilo = nodo.attrs.find(a => a.name === 'style');
      if (!estilo) continue;
      const arriba = estilo.value.includes('padding-top:0!important;border-top-width:0!important');
      const abajo = estilo.value.includes('padding-bottom:0!important;border-bottom-width:0!important');
      if (!arriba && !abajo) continue;
      const marca = /background-color:#([0-9a-f]{6}) !important/.exec(estilo.value);
      const fondo = marca && this.fondos.get(parseInt(marca[1], 16));
      if (!marca || !fondo) continue;
      const clave = marca[1] + Number(arriba) + Number(abajo);
      let color = variantes.get(clave);
      if (!color) {
        const recortar = ([t, r, b, l]: LadosHtml): LadosHtml => [arriba ? 0 : t, r, abajo ? 0 : b, l];
        const radios = fondo.radios?.map((radio, i) => (i < 2 ? arriba : abajo) ? '0px' : radio) as FondoHtml['radios'];
        color = this.registrar({ ...fondo, bordes: recortar(fondo.bordes), relleno: recortar(fondo.relleno),
          radios });
        variantes.set(clave, color);
      }
      estilo.value = estilo.value.replace(marca[0], `background-color:#${color} !important`);
    }
  }

  pintar(pagina: MuPDF.Page, destino: MuPDF.Device, margen: number, fragmentado: boolean,
         graficos: VectoresSvgHtml, transformacion = this.m.Matrix.identity, final = Infinity): void {
    if (!this.fondos.size && !graficos.disponible && final === Infinity) { pagina.run(destino, transformacion); return; }
    const m = this.m, marco = m.Rect.transform(pagina.getBounds(), transformacion);
    const espacioPagina: EspacioPagina = { hoja: marco, fragmentado,
      contenido: [marco[0] + margen, marco[1] + margen, marco[2] - margen, marco[3] - margen] };
    const pintados = new Map<number, MuPDF.Rect[]>();
    const dispositivo = new m.Device(new Proxy(destino, {
      get: (salida, nombre) => {
        if (nombre === 'close') return undefined;
        if (nombre === 'fillImage') return (imagen: MuPDF.Image, matriz: MuPDF.Matrix, alfa: number) => {
          try {
            if (!graficos.reemplazar(imagen, matriz, alfa, salida)) salida.fillImage(imagen, matriz, alfa);
          } finally { imagen.destroy(); }
        };
        if (nombre !== 'fillPath') {
          const metodo = Reflect.get(salida, nombre);
          return typeof metodo === 'function' ? metodo.bind(salida) : metodo;
        }
        return (ruta: MuPDF.Path, parImpar: boolean, matriz: MuPDF.Matrix, espacio: MuPDF.ColorSpace, color: MuPDF.Color, opacidad: number) => {
          const marca = color.reduce((rgb, canal) => (rgb << 8) | Math.round(canal * 255), 0);
          const fondo = espacio.isRGB() && this.fondos.get(marca);
          // Tras un salto, MuPDF repite la caja del bloque siguiente bajo el contenido de la página anterior.
          if (final < Infinity && !(fondo && fondo.lienzo) && limiteTrazado(ruta, matriz)[1] >= final - 0.75) return;
          if (!fondo) { salida.fillPath(ruta, parImpar, matriz, espacio, color, opacidad); return; }
          const caja = limiteTrazado(ruta, matriz);
          const areas = pintados.get(marca) ?? [];
          // MuPDF repite el fondo del bloque bajo algunos fragmentos de texto.
          if (areas.some(a => caja[0] >= a[0] && caja[1] >= a[1] && caja[2] <= a[2] && caja[3] <= a[3])) return;
          areas.push(caja);
          pintados.set(marca, areas);
          const [r, g, b, alfa] = fondo.base;
          if (fondo.baseTabla.length) rellenarBase(m, salida, fondo, caja, espacioPagina, 'border-box', fondo.baseTabla, opacidad);
          if (alfa) {
            const recorte = fondo.recorteBase;
            if (recorte === 'text' || recorte === 'border-area') {
              salida.fillPath(ruta, parImpar, matriz, m.ColorSpace.DeviceRGB, [r, g, b], alfa * opacidad);
            } else rellenarBase(m, salida, fondo, caja, espacioPagina, recorte, [fondo.base], opacidad);
          }
          for (let i = fondo.capas.length - 1; i >= 0; i--) rellenarCapa(m, salida, fondo, fondo.capas[i], caja, espacioPagina, opacidad);
          pintarBorde(m, salida, fondo, caja, opacidad);
        };
      },
    }));
    try { pagina.run(dispositivo, transformacion); dispositivo.close(); }
    finally { dispositivo.destroy(); }
  }

  destruir(): void {
    for (const imagen of this.imagenes.values()) imagen?.destroy();
  }
}
