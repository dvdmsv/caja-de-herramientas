import type * as MuPDF from 'mupdf';
import {MAXIMO_PIXELES} from './catalogo';
import { ErrorMotor } from './tipos';
import { detectarColumnas } from './pdf-columnas';
import { enlazarNotas } from './pdf-notas';
import { agruparCeldasAlineadas, esValorNumerico } from './pdf-tablas-alineadas';

export interface TramoPdf {texto:string;tamano:number;negrita:boolean;cursiva:boolean;mono:boolean;color?:string;enlace?:string;baseY?:number}
export interface LineaPdf {
  caja:MuPDF.Rect;tramos:TramoPdf[];bloque?:number;casilla?:boolean;notaAlPie?:boolean;
  /** Los demás renglones de la nota, aunque estén en el folio siguiente. */
  seguidas?:LineaPdf[];
}
interface CeldaPdf {columna:number;extensionColumnas:number;extensionFilas:number;lineas?:LineaPdf[]}
export interface TablaPdf {
  pagina:number;
  caja:MuPDF.Rect;
  filas:string[][];
  anchos:number[];
  celdas:CeldaPdf[][];
  altos?:number[];
  filasNegrita?: boolean[];
}
export interface ImagenPdf {caja:MuPDF.Rect;datos:Uint8Array<ArrayBuffer>;extension?:'jpg'}
export interface PaginaPdf {numero:number;caja:MuPDF.Rect;lineas:LineaPdf[];tablas:TablaPdf[];imagenes:ImagenPdf[];destinos?:DestinoPdf[]}
type Segmento = {x0:number;y0:number;x1:number;y1:number};
interface FragmentoCelda { texto: string; x: number; y: number; abajo: number; linea?: LineaPdf }
interface CeldaDetectada { fila: number; geometria: CeldaPdf; fragmentos: FragmentoCelda[]; negrita: boolean }
interface RejillaDetectada {
  tabla: TablaPdf;
  xs: number[];
  ys: number[];
  ocupacion: (CeldaDetectada | undefined)[][];
  celdas: CeldaDetectada[];
}
interface EnlacePdf { caja: MuPDF.Rect; uri: string }
export interface DestinoPdf { id: string; x?: number; y?: number }
type DestinosPdf = Map<number, Map<string, DestinoPdf>>;
/** Una red contra un PDF desbocado: en el OnePlus 6, 5,7 millones (1500 páginas) tardan tres minutos. */
const MAXIMO_CARACTERES = 6_000_000;
const TOLERANCIA_TRAMO = 3;
const texto=(l:LineaPdf)=>l.tramos.map(t=>t.texto).join('');
const cerca=(a:number,b:number)=>Math.abs(a-b)<2;
const unicos=(v:number[])=>v.sort((a,b)=>a-b).filter((x,i,a)=>i===0||!cerca(x,a[i-1]));
export const dentro=(l:LineaPdf,r:MuPDF.Rect)=>{
  const x=(l.caja[0]+l.caja[2])/2,y=(l.caja[1]+l.caja[3])/2;
  return x>=r[0]&&x<r[2]&&y>=r[1]&&y<r[3];
};

// Con las celdas separadas, entre los bordes de dos vecinas queda un hueco donde no cabe texto.
const HUECO_ENTRE_CELDAS = 5;
const hayHuecos = (posiciones: number[]) => posiciones.some((valor, i) => i > 0 && valor - posiciones[i - 1] <= HUECO_ENTRE_CELDAS);

function juntarBordes(posiciones: number[]): (valor: number) => number {
  const grupos: number[][] = [];
  for (const valor of posiciones) {
    const ultimo = grupos.at(-1);
    if (ultimo && valor - ultimo[0] <= HUECO_ENTRE_CELDAS) ultimo.push(valor);
    else grupos.push([valor]);
  }
  const centros = grupos.map(grupo => (grupo[0] + grupo.at(-1)!) / 2);
  return valor => centros.reduce((mejor, centro) => Math.abs(centro - valor) < Math.abs(mejor - valor) ? centro : mejor);
}

function rejillas(m:typeof MuPDF,page:MuPDF.PDFPage,numero:number,casillas?:Map<string,MuPDF.Rect>):RejillaDetectada[] {
  const segmentos:Segmento[]=[];
  function path(p:MuPDF.Path,ctm:MuPDF.Matrix) {
    if (casillas) {
      // MuPDF acepta null para medir el trazado sin el grosor del borde.
      const caja = p.getBounds(null!, ctm);
      const ancho = caja[2] - caja[0], alto = caja[3] - caja[1];
      if (ancho >= 5 && ancho <= 16 && Math.abs(ancho - alto) <= 1.5) {
        casillas.set(caja.map(Math.round).join(','), caja);
      }
    }
    let actual:MuPDF.Point=[0,0],inicio:MuPDF.Point=[0,0];
    const transformar=(x:number,y:number):MuPDF.Point=>[x*ctm[0]+y*ctm[2]+ctm[4],x*ctm[1]+y*ctm[3]+ctm[5]];
    const unir=(destino:MuPDF.Point)=>{
      const [x0,y0]=actual,[x1,y1]=destino;
      if((cerca(x0,x1)||cerca(y0,y1))&&Math.hypot(x1-x0,y1-y0)>4)segmentos.push({x0:Math.min(x0,x1),y0:Math.min(y0,y1),x1:Math.max(x0,x1),y1:Math.max(y0,y1)});
      actual=destino;
    };
    p.walk({moveTo(x,y){actual=inicio=transformar(x,y);},lineTo(x,y){unir(transformar(x,y));},curveTo(_a,_b,_c,_d,x,y){actual=transformar(x,y);},closePath(){unir(inicio);}});
  }
  const device=new m.Device({strokePath(p,_s,ctm){path(p,ctm);},fillPath(p,_e,ctm){path(p,ctm);}});
  try {page.runPageContents(device,m.Matrix.identity);device.close();}finally{device.destroy();}
  if(segmentos.length>10000)throw new Error('La página contiene demasiadas líneas para analizar sus tablas.');
  const horizontales=segmentos.filter(s=>cerca(s.y0,s.y1)),verticales=segmentos.filter(s=>cerca(s.x0,s.x1));
  // Agrupar bordes conectados: dos tablas independientes no comparten sus columnas.
  const grupos:Segmento[][]=[];
  const pendientes=new Set(segmentos);
  while(pendientes.size) {
    const primero=pendientes.values().next().value!;pendientes.delete(primero);
    const grupo=[primero];
    for(let i=0;i<grupo.length;i++)for(const s of pendientes) {
      const g=grupo[i];
      if (s.x0 <= g.x1 + TOLERANCIA_TRAMO && s.x1 >= g.x0 - TOLERANCIA_TRAMO
          && s.y0 <= g.y1 + TOLERANCIA_TRAMO && s.y1 >= g.y0 - TOLERANCIA_TRAMO) {
        grupo.push(s);
        pendientes.delete(s);
      }
    }
    grupos.push(grupo);
  }
  const resultado:RejillaDetectada[]=[];
  for(const grupo of grupos) {
    let hs=grupo.filter(s=>horizontales.includes(s)),vs=grupo.filter(s=>verticales.includes(s));
    let xs=unicos(vs.map(s=>s.x0)),ys=unicos(hs.map(s=>s.y0));
    // Un filete doble sólo tiene líneas horizontales: ahí no hay tabla ni bordes que juntar.
    if (!xs.length || !ys.length) continue;
    if (hayHuecos(xs) || hayHuecos(ys)) {
      const ajustarX = juntarBordes(xs), ajustarY = juntarBordes(ys);
      const ajustar = (s: Segmento) => ({ x0: ajustarX(s.x0), x1: ajustarX(s.x1), y0: ajustarY(s.y0), y1: ajustarY(s.y1) });
      [hs, vs] = [hs.map(ajustar).filter(s => s.x1 > s.x0), vs.map(ajustar).filter(s => s.y1 > s.y0)];
      [xs, ys] = [unicos(vs.map(s => s.x0)), unicos(hs.map(s => s.y0))];
    }
    if(xs.length<3||ys.length<3||xs.length*ys.length>10000)continue;
    const filas:string[][]=Array.from({length:ys.length-1},()=>Array(xs.length-1).fill(''));
    const geometria:CeldaPdf[][]=filas.map(()=>[]);
    const ocupacion = filas.map(fila => new Array<CeldaDetectada | undefined>(fila.length));
    const celdas: CeldaDetectada[] = [];
    let intentos = 0;
    const cubre=(segments:Segmento[],pos:number,inicio:number,fin:number,horizontal:boolean)=>{
      const partes=segments.filter(s=>cerca(horizontal?s.y0:s.x0,pos)).map(s=>horizontal?[s.x0,s.x1]:[s.y0,s.y1]).sort((a,b)=>a[0]-b[0]);
      let hasta=inicio;
      for (const [a, b] of partes) {
        if (b < hasta - TOLERANCIA_TRAMO) continue;
        if (a > hasta + TOLERANCIA_TRAMO) return false;
        hasta = Math.max(hasta, b);
        if (hasta >= fin - TOLERANCIA_TRAMO) return true;
      }
      return false;
    };
    for(let y=0;y<ys.length-1;y++) {
      for(let x=0;x<xs.length-1;x++) {
        if(ocupacion[y][x])continue;
        let derecha=0,abajo=0;
        buscar:for(let yy=y+1;yy<ys.length;yy++)for(let xx=x+1;xx<xs.length;xx++) {
          if(++intentos>100000)throw new Error('La rejilla es demasiado compleja. Divide el PDF antes de extraerla.');
          if(cubre(hs,ys[y],xs[x],xs[xx],true)&&cubre(hs,ys[yy],xs[x],xs[xx],true)&&cubre(vs,xs[x],ys[y],ys[yy],false)&&cubre(vs,xs[xx],ys[y],ys[yy],false)) {
            let libre=true;for(let a=y;a<yy;a++)for(let b=x;b<xx;b++)if(ocupacion[a][b])libre=false;
            if(libre){derecha=xx;abajo=yy;break buscar;}
          }
        }
        if(!derecha)continue;
        const geometriaCelda = { columna: x, extensionColumnas: derecha - x, extensionFilas: abajo - y };
        const celda: CeldaDetectada = { fila: y, geometria: geometriaCelda, fragmentos: [], negrita: true };
        for(let a=y;a<abajo;a++)for(let b=x;b<derecha;b++)ocupacion[a][b]=celda;
        celdas.push(celda);
        geometria[y].push(geometriaCelda);
      }
    }
    if(celdas.length<3)continue;
    for (let y=0;y<filas.length;y++) {
      for (let x=0;x<filas[y].length;x++) if(!ocupacion[y][x]) {
        geometria[y].push({columna:x,extensionColumnas:1,extensionFilas:1});
      }
      geometria[y].sort((a,b)=>a.columna-b.columna);
    }
    resultado.push({ xs, ys, ocupacion, celdas, tabla: { pagina: numero,
      caja: [xs[0], ys[0], xs.at(-1)!, ys.at(-1)!], filas,
      anchos: xs.slice(1).map((x, i) => x - xs[i]), celdas: geometria } });
  }
  return resultado.sort((a,b)=>a.tabla.caja[1]-b.tabla.caja[1]||a.tabla.caja[0]-b.tabla.caja[0]);
}

function tramoEn(limites: number[], centro: number): number {
  let inicio = 0, fin = limites.length - 1;
  if (centro < limites[inicio] || centro >= limites[fin]) return -1;
  while (fin - inicio > 1) {
    const medio = Math.floor((inicio + fin) / 2);
    if (centro < limites[medio]) fin = medio;
    else inicio = medio;
  }
  return inicio;
}

/**
 * Una celda de dos filas parece dos cuando el fondo de la segunda pasa por debajo
 * y su borde se toma por una línea. Se nota en que el texto la pisa.
 */
function unirCeldasPisadas({ tabla, celdas, ys }: RejillaDetectada): CeldaDetectada[] {
  const quitadas = new Set<CeldaDetectada>();
  for (const celda of celdas) {
    const { fila, geometria, fragmentos } = celda;
    if (fragmentos.length !== 1 || geometria.extensionFilas !== 1) continue;
    const { y, abajo } = fragmentos[0], margen = (abajo - y) / 4;
    const arriba = y < ys[fila] - margen, debajo = abajo > ys[fila + 1] + margen;
    if (arriba === debajo) continue;
    const vecina = celdas.find(otra => otra.fila === fila + (arriba ? -1 : 1) && !otra.fragmentos.length && !quitadas.has(otra)
      && otra.geometria.columna === geometria.columna && otra.geometria.extensionColumnas === geometria.extensionColumnas
      && otra.geometria.extensionFilas === 1);
    if (!vecina) continue;
    const [primera, segunda] = arriba ? [vecina, celda] : [celda, vecina];
    primera.geometria.extensionFilas = 2;
    primera.fragmentos = fragmentos;
    primera.negrita = celda.negrita;
    tabla.celdas[segunda.fila] = tabla.celdas[segunda.fila].filter(otra => otra !== segunda.geometria);
    quitadas.add(segunda);
  }
  return quitadas.size ? celdas.filter(celda => !quitadas.has(celda)) : celdas;
}

function completarTablas(rejillas: RejillaDetectada[], formatoTablas: boolean): TablaPdf[] {
  const tablas: TablaPdf[] = [];
  for (const rejilla of rejillas) {
    const { tabla, ys } = rejilla, celdas = unirCeldasPisadas(rejilla);
    let llenas = 0, maxLineas = 0;
    const filasNegrita = tabla.filas.map(() => true);
    for (const { fila, geometria, fragmentos, negrita } of celdas) {
      if (!fragmentos.length) continue;
      fragmentos.sort((a, b) => a.y - b.y || a.x - b.x);
      tabla.filas[fila][geometria.columna] = fragmentos.map(fragmento => fragmento.texto).join(' ').replace(/\s+/g, ' ');
      filasNegrita[fila] &&= negrita;
      if (formatoTablas) geometria.lineas = fragmentos.map(fragmento => fragmento.linea!);
      llenas++;
      maxLineas = Math.max(maxLineas, fragmentos.length);
    }
    if (llenas < 3 || maxLineas > 6) continue;
    if (formatoTablas) tabla.altos = ys.slice(1).map((y, i) => y - ys[i]);
    tabla.filasNegrita = filasNegrita.map((negrita, i) => negrita && tabla.filas[i].some(Boolean));
    tablas.push(tabla);
  }
  return tablas;
}

function agregarCaracter(linea: LineaPdf, caracter: string, estilo: Omit<TramoPdf, 'texto'>): void {
  const anterior = linea.tramos.at(-1);
  if (anterior && Object.entries(estilo).every(([k, v]) => anterior[k as keyof TramoPdf] === v)) anterior.texto += caracter;
  else linea.tramos.push({ texto: caracter, ...estilo });
}

// Word y LibreOffice dibujan las viñetas con Symbol y Wingdings, cuyos signos
// llegan como caracteres privados: sin traducir no se reconoce la lista.
const VINETA_SIMBOLO = /^(\s*)[\uf020-\uf0ff](?=\s|$)/;
const MARCA_SUELTA = /^(?:[•◦▪‣○●■□–—·*-]|(?:\d{1,3}|[a-zA-Z])[.)]|\[[ xX]\])$/u;
const MARCA_SEGURA = /^(?:[•◦▪‣○●■□]|\d{1,3}[.)])$/u;

function traducirVineta(linea: LineaPdf): void {
  const [primero, ...resto] = linea.tramos;
  if (!primero) return;
  primero.texto = primero.texto.replace(VINETA_SIMBOLO, '$1•');
  // El segundo nivel de Word es una «o» de Courier delante de texto que no lo es.
  if (primero.mono && primero.texto.trim() === 'o' && resto.some(tramo => tramo.texto.trim() && !tramo.mono)) primero.texto = '◦ ';
}

/** Una viñeta o un número sueltos, separados de su texto, van con él. */
function unirMarcasSueltas(lineas: LineaPdf[]): LineaPdf[] {
  const absorbidas = new Set<LineaPdf>(), unidas = new Map<LineaPdf, LineaPdf>();
  for (const marca of lineas) {
    const plano = texto(marca).trim(), deWord = plano === 'o' && marca.tramos.every(tramo => tramo.mono);
    if (marca.casilla !== undefined || marca.notaAlPie || !(deWord || MARCA_SUELTA.test(plano))) continue;
    const vecinas = lineas.filter(otra => otra !== marca && !otra.notaAlPie && otra.casilla === undefined);
    // Un guion entre columnas es un dato vacío, no una lista.
    if (!MARCA_SEGURA.test(plano) && vecinas.some(otra => mismoRenglon(otra, marca))) continue;
    const siguiente = vecinas.filter(otra => mismoRenglon(marca, otra)).sort((a, b) => a.caja[0] - b.caja[0])[0];
    if (!siguiente || siguiente.caja[0] - marca.caja[2] > tamanoLinea(siguiente) * 4 || unidas.has(siguiente)) continue;
    if (deWord && siguiente.tramos[0].mono) continue;
    absorbidas.add(marca);
    const [x0, y0, , y1] = marca.caja, [, yy0, x1, yy1] = siguiente.caja;
    unidas.set(siguiente, { ...siguiente, caja: [x0, Math.min(y0, yy0), x1, Math.max(y1, yy1)],
      tramos: [{ ...marca.tramos[0], texto: (deWord ? '◦' : plano) + ' ' }, ...siguiente.tramos] });
  }
  return absorbidas.size ? lineas.filter(linea => !absorbidas.has(linea)).map(linea => unidas.get(linea) ?? linea) : lineas;
}

function enlaceInterno(doc: MuPDF.PDFDocument, enlace: MuPDF.Link, destinos: DestinosPdf): string | undefined {
  try {
    const destino = doc.resolveLinkDestination(enlace);
    if (destino.chapter !== 0 || !Number.isInteger(destino.page) || destino.page < 0 || destino.page >= doc.countPages()) return;
    const numero = destino.page + 1;
    const alPrincipio = ['Fit', 'FitB', 'FitV', 'FitBV'].includes(destino.type);
    const x = !alPrincipio && Number.isFinite(destino.x) ? Math.round(destino.x * 10) / 10 : undefined;
    const y = !alPrincipio && Number.isFinite(destino.y) ? Math.round(destino.y * 10) / 10 : undefined;
    const clave = `${x ?? ''},${y ?? ''}`;
    const deLaPagina = destinos.get(numero) ?? new Map<string, DestinoPdf>();
    let registrado = deLaPagina.get(clave);
    if (!registrado) {
      registrado = { id: `pdf-dest-${numero}-${deLaPagina.size + 1}`, x, y };
      deLaPagina.set(clave, registrado);
      destinos.set(numero, deLaPagina);
    }
    return '#' + registrado.id;
  } catch {
    // Los destinos dañados conservan su texto original.
    return undefined;
  }
}

function enlacesPagina(doc: MuPDF.PDFDocument, pagina: MuPDF.PDFPage, saltos?: DestinosPdf): EnlacePdf[] {
  const enlaces = pagina.getLinks();
  try {
    const destinos: EnlacePdf[] = [];
    for (const enlace of enlaces) {
      const uri = enlace.isExternal() ? enlace.getURI() : saltos && enlaceInterno(doc, enlace, saltos);
      if (uri && /^(https?:|mailto:|tel:|ftp:|#pdf-dest-)/i.test(uri) && !/[\x00-\x1f\x7f]/.test(uri)) destinos.push({ caja: enlace.getBounds(), uri });
    }
    return destinos;
  } finally {
    for (const enlace of enlaces) enlace.destroy();
  }
}

function solapan(a: MuPDF.Rect, b: MuPDF.Rect): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

function centroMarcado(m: typeof MuPDF, dibujo: MuPDF.DisplayList, caja: MuPDF.Rect): boolean {
  const [x0, y0, x1, y1] = caja;
  const x = x0 + x1, y = y0 + y1, margen = Math.min(x1 - x0, y1 - y0) * .3;
  const pix = new m.Pixmap(m.ColorSpace.DeviceGray,
    [Math.floor(x - margen), Math.floor(y - margen), Math.ceil(x + margen), Math.ceil(y + margen)], false);
  try {
    pix.clear(255);
    const dispositivo = new m.DrawDevice(m.Matrix.identity, pix);
    try { dibujo.run(dispositivo, m.Matrix.scale(2, 2)); dispositivo.close(); }
    finally { dispositivo.destroy(); }
    const pixeles = pix.getPixels();
    return pixeles.reduce((suma, valor) => suma + valor, 0) < pixeles.length * 200;
  } finally { pix.destroy(); }
}

function aplicarCasillas(m: typeof MuPDF, page: MuPDF.PDFPage, candidatas: Iterable<MuPDF.Rect>,
    lineas: LineaPdf[], tablas: TablaPdf[]): void {
  const candidatasPorAltura = [...candidatas].sort((a, b) => a[1] - b[1]);
  if (!candidatasPorAltura.length) return;
  const porAltura = lineas.map(linea => ({ linea, centro: (linea.caja[1] + linea.caja[3]) / 2 }))
    .sort((a, b) => a.centro - b.centro || a.linea.caja[0] - b.linea.caja[0]);
  const usadas = new Set<MuPDF.Rect>();
  let dibujo: MuPDF.DisplayList | undefined;
  let inicio = 0;
  try {
    for (const { linea, centro } of porAltura) {
      if (tablas.some(tabla => dentro(linea, tabla.caja)) || !texto(linea).trim()) continue;
      while (inicio < candidatasPorAltura.length && candidatasPorAltura[inicio][3] + 2 < centro) inicio++;
      const maximo = Math.max(12, ...linea.tramos.map(tramo => tramo.tamano));
      let mejor: MuPDF.Rect | undefined;
      for (let i = inicio; i < candidatasPorAltura.length; i++) {
        const caja = candidatasPorAltura[i];
        if (caja[1] > centro + 2) break;
        const hueco = linea.caja[0] - caja[2];
        if (centro <= caja[3] + 2 && hueco >= 0 && hueco <= maximo && !usadas.has(caja) && (!mejor || caja[2] > mejor[2])) {
          mejor = caja;
        }
      }
      if (!mejor) continue;
      dibujo ??= page.toDisplayList(false);
      linea.casilla = centroMarcado(m, dibujo, mejor);
      linea.caja[0] = mejor[0];
      usadas.add(mejor);
    }
  } finally { dibujo?.destroy(); }
}

interface OpcionesEstructura {
  formatoTablas?: boolean;
  conservarEnlaces?: boolean;
  conservarSaltos?: boolean;
  conservarBaseNotas?: boolean;
  conservarCasillas?: boolean;
  prepararTexto?: (pagina: MuPDF.PDFPage, numero: number) => ((caracter: string, origen: MuPDF.Point) => boolean);
}

/**
 * Deja derechas las páginas cuyo texto está casi todo girado, como hace Flask.
 * Una hoja apaisada suele ser una vertical con el contenido tumbado y un `/Rotate`.
 */
function enderezarPaginas(doc: MuPDF.PDFDocument): void {
  for (let n = 0; n < doc.countPages(); n++) {
    const pagina = doc.loadPage(n), objeto = pagina.getObject();
    const direcciones = new Map<string, number>();
    let direccion = '', texto: MuPDF.StructuredText | undefined;
    try {
      texto = pagina.toStructuredText('preserve-whitespace');
      texto.walk({
        beginLine(_caja, _modo, [x, y]) { direccion = `${Math.round(x)},${Math.round(y)}`; },
        onChar(caracter) { if (caracter.trim()) direcciones.set(direccion, (direcciones.get(direccion) ?? 0) + 1); },
      });
      const total = [...direcciones.values()].reduce((suma, cantidad) => suma + cantidad, 0);
      const [dominante, cantidad] = [...direcciones].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
      const giro = { '0,-1': 90, '-1,0': 180, '0,1': 270, '-0,-1': 90, '-1,-0': 180, '-0,1': 270 }[dominante];
      if (giro && cantidad * 2 > total) {
        const actual = objeto.getInheritable('Rotate');
        objeto.put('Rotate', ((actual.isNumber() ? actual.asNumber() : 0) + giro) % 360);
      }
    } finally { texto?.destroy(); objeto.destroy(); pagina.destroy(); }
  }
}

export function estructuraPdf(m:typeof MuPDF,doc:MuPDF.PDFDocument,imagenes=false,avance:(n:number,total:number)=>void=()=>{},
                              { formatoTablas = false, conservarEnlaces = false, conservarSaltos = false, conservarCasillas = false,
                                conservarBaseNotas = false,
                                prepararTexto }: OpcionesEstructura = {}):PaginaPdf[] {
  // Los valores de los formularios y las anotaciones de texto también son contenido.
  doc.bake();
  enderezarPaginas(doc);
  const paginas:PaginaPdf[]=[];
  const destinos: DestinosPdf | undefined = conservarSaltos ? new Map() : undefined;
  let caracteres=0,totalImagenes=0,totalTablas=0;
  for(let n=0;n<doc.countPages();n++) {
    const page=doc.loadPage(n),lineas:LineaPdf[]=[],imgs:ImagenPdf[]=[];
    try {
      const omitirGlifo = prepararTexto?.(page, n + 1);
      const casillas = conservarCasillas ? new Map<string, MuPDF.Rect>() : undefined;
      const detectadas = rejillas(m, page, n + 1, casillas);
      const enlaces = conservarEnlaces || conservarSaltos ? enlacesPagina(doc, page, destinos) : [];
      const fragmentos = new Map<CeldaDetectada, FragmentoCelda>();
      let candidatas: RejillaDetectada[] = [];
      let enlacesDeLinea: EnlacePdf[] = [];
      const structured=page.toStructuredText('preserve-whitespace,dehyphenate'+(imagenes?',preserve-images':''));
      let linea:LineaPdf|undefined;
      let bloque = 0;
      try {structured.walk({
        beginTextBlock(){bloque++;},
        beginLine(caja, _modo, direccion){
          if (Math.abs(direccion[1]) > 0.1) { linea = undefined; return; }  // sellos, marcas laterales
          linea={caja:[...caja],tramos:[],bloque};
          lineas.push(linea);
          candidatas = detectadas.filter(({ tabla }) => solapan(caja, tabla.caja));
          enlacesDeLinea = enlaces.filter(enlace => solapan(caja, enlace.caja));
        },
        onChar(c,origen,font,size,quad,color){
          if (omitirGlifo?.(c, origen)) return;
          if(!linea)return;
          if(++caracteres>MAXIMO_CARACTERES)throw new Error('El PDF contiene demasiado texto. Divídelo primero.');
          const ubicar = candidatas.length || enlacesDeLinea.length;
          const x = ubicar ? (quad[0] + quad[2] + quad[4] + quad[6]) / 4 : 0;
          const y = ubicar ? (quad[1] + quad[3] + quad[5] + quad[7]) / 4 : 0;
          const enlace = enlacesDeLinea.find(({ caja: [x0, y0, x1, y1] }) => x >= x0 && x < x1 && y >= y0 && y < y1)?.uri;
          const estilo={tamano:Math.round(size*10)/10,negrita:font.isBold(),cursiva:font.isItalic(),
            // La letra invisible del OCR se declara de ancho fijo, y no es código.
            mono: font.isMono() && !/glyphless/i.test(font.getName()),
            color:colorHex(color),enlace,baseY: conservarBaseNotas ? Math.round(origen[1] * 10) / 10 : undefined};
          if (candidatas.length) {
            // Una sola línea del PDF puede contener texto de varias celdas.
            for (const { xs, ys, ocupacion } of candidatas) {
              const celda = ocupacion[tramoEn(ys, y)]?.[tramoEn(xs, x)];
              if (!celda) continue;
              let fragmento = fragmentos.get(celda);
              if (!fragmento) {
                fragmento = { texto: '', x: linea.caja[0], y: linea.caja[1], abajo: linea.caja[3] };
                if (formatoTablas) fragmento.linea = { caja: [Infinity, linea.caja[1], -Infinity, linea.caja[3]], tramos: [] };
                fragmentos.set(celda, fragmento);
              }
              fragmento.texto += c;
              if (!estilo.negrita && c.trim()) celda.negrita = false;
              if (fragmento.linea) {
                const caja = fragmento.linea.caja;
                if (c.trim()) {
                  caja[0] = Math.min(caja[0], quad[0], quad[2], quad[4], quad[6]);
                  caja[2] = Math.max(caja[2], quad[0], quad[2], quad[4], quad[6]);
                }
                agregarCaracter(fragmento.linea, c, estilo);
              }
            }
          }
          agregarCaracter(linea, c, estilo);
        },
        endLine() {
          if (linea) traducirVineta(linea);
          if (!linea || !fragmentos.size) return;
          for (const [celda, fragmento] of fragmentos) {
            fragmento.texto = fragmento.texto.trim();
            if (!fragmento.texto) continue;
            if (fragmento.linea) {
              const { tramos } = fragmento.linea;
              let fin = tramos.length;
              while (fin > 0 && !tramos[fin - 1].texto.trim()) fin--;
              fragmento.linea.tramos = tramos.slice(tramos.findIndex(t => t.texto.trim()), fin);
              const ajustados = fragmento.linea.tramos;
              ajustados[0].texto = ajustados[0].texto.trimStart();
              ajustados.at(-1)!.texto = ajustados.at(-1)!.texto.trimEnd();
            }
            celda.fragmentos.push(fragmento);
          }
          fragmentos.clear();
        },
        onImageBlock(caja,transform,image){
          if(!imagenes)return;
          if(image.getWidth()*image.getHeight()>MAXIMO_PIXELES)throw new Error('Una imagen supera 20 megapíxeles.');
          const width=caja[2]-caja[0],height=caja[3]-caja[1];
          if(width<=0||height<=0)return;
          const sx=Math.hypot(transform[0],transform[1]),sy=Math.hypot(transform[2],transform[3]);
          const scale=Math.min(Math.max(image.getWidth()/Math.max(sx,0.001),image.getHeight()/Math.max(sy,0.001)),Math.sqrt(MAXIMO_PIXELES/(width*height)));
          const bounds:MuPDF.Rect=[Math.floor(caja[0]*scale),Math.floor(caja[1]*scale),Math.ceil(caja[2]*scale),Math.ceil(caja[3]*scale)];
          const pix=new m.Pixmap(m.ColorSpace.DeviceRGB,bounds,true);pix.clear(0);
          try {
            const draw=new m.DrawDevice(m.Matrix.scale(scale,scale),pix);
            try{draw.fillImage(image,transform,1);draw.close();}finally{draw.destroy();}
            const datos=pix.asPNG().slice();totalImagenes+=datos.length;
            if(totalImagenes>100*1024*1024)throw new Error('Las imágenes del documento superan 100 MB.');
            imgs.push({caja:[...caja],datos});
          }finally{pix.destroy();}
        },
      });}finally{structured.destroy();}
      const tablas=completarTablas(detectadas, formatoTablas);totalTablas+=tablas.length;
      if (totalTablas > 300) throw new ErrorMotor(413,
        'Este PDF tiene más de 300 tablas. Divídelo primero con "Dividir PDF" y saca las de cada parte.');
      if (casillas?.size) aplicarCasillas(m, page, casillas.values(), lineas, tablas);
      paginas.push({numero:n+1,caja:page.getBounds(),lineas:lineas.filter(l=>texto(l).trim()),tablas,imagenes:imgs});
    }finally{page.destroy();}
    avance(n+1,doc.countPages());
  }
  if (destinos) for (const pagina of paginas) {
    const deLaPagina = destinos.get(pagina.numero);
    if (deLaPagina) pagina.destinos = [...deLaPagina.values()];
  }
  return paginas;
}

function colorHex(color: MuPDF.Color): string | undefined {
  const rgb = color.length === 1 ? [color[0], color[0], color[0]] : color;
  if (rgb.length !== 3 || rgb.every(canal => canal === 0)) return undefined;
  return rgb.map(canal => Math.round(canal * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

export const escaparMarkdown=(s:string)=>s.replace(/[\\`*_\[\]<>|]/g,'\\$&');
export function tablaMarkdown(filas:string[][]):string {
  return tablaMarkdownFormateada(filas.map(fila => fila.map(escaparMarkdown)));
}

export function tablaMarkdownFormateada(filas: string[][]): string {
  return escribirTablaMarkdown(filas.map(fila => fila.map(celda => celda.replace(/\r?\n/g, ' ').replace(/(?<!\\)\|/g, '\\|'))));
}

function escribirTablaMarkdown(filas: string[][], separador = filas[0]?.map(() => '---')): string {
  if (!separador) return '';
  return [filas[0], separador, ...filas.slice(1)].map(fila => '| ' + fila.join(' | ') + ' |').join('\n');
}

function tramosMarkdown(linea: LineaPdf, negrita = true, omitir = 0): string {
  const grupos: { texto: string; estilo: string; enlace?: string }[] = [];
  for (const tramo of linea.tramos) {
    const texto = tramo.texto.slice(omitir);
    omitir = Math.max(0, omitir - tramo.texto.length);
    if (!texto) continue;
    const estilo = tramo.mono ? '`' : '*'.repeat((negrita && tramo.negrita ? 2 : 0) + (tramo.cursiva ? 1 : 0));
    const anterior = grupos.at(-1);
    if (anterior?.estilo === estilo && anterior.enlace === tramo.enlace) anterior.texto += texto;
    else grupos.push({ texto, estilo, enlace: tramo.enlace });
  }
  const partes: { texto: string; enlace?: string }[] = [];
  for (const { texto, estilo, enlace } of grupos) {
    const formateado = tramoMarkdown(texto, estilo);
    const previa = partes.at(-1);
    if (previa && previa.enlace === enlace) previa.texto += formateado;
    else partes.push({ texto: formateado, enlace });
  }
  return partes.map(({ texto, enlace }) => enlace ? enlaceMarkdown(texto, enlace) : texto).join('').trim();
}

function tramoMarkdown(texto: string, estilo: string): string {
  const nucleo = texto.trim();
  if (!nucleo) return texto;
  const inicio = texto.length - texto.trimStart().length;
  let contenido = estilo + escaparMarkdown(nucleo) + estilo;
  if (estilo === '`') {
    const longitud = (nucleo.match(/`+/g) ?? []).reduce((maximo, grupo) => Math.max(maximo, grupo.length), 0);
    const valla = '`'.repeat(longitud + 1);
    const espacio = nucleo.startsWith('`') || nucleo.endsWith('`') ? ' ' : '';
    contenido = valla + espacio + nucleo + espacio + valla;
  }
  return texto.slice(0, inicio) + contenido + texto.slice(inicio + nucleo.length);
}

export function enlaceMarkdown(texto: string, enlace: string): string {
  const nucleo = texto.trim();
  if (!nucleo) return texto;
  const inicio = texto.length - texto.trimStart().length;
  const destino = enlace.replace(/[\s()<>\\|"*]/gu, caracter =>
    /[()*]/.test(caracter) ? '%' + caracter.charCodeAt(0).toString(16).toUpperCase() : encodeURIComponent(caracter))
    .replace(/&(?=(#[xX][\da-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);)/g, '&amp;');
  return texto.slice(0, inicio) + `[${nucleo}](${destino})` + texto.slice(inicio + nucleo.length);
}

function celdaMarkdown(lineas: LineaPdf[], esCabecera: boolean): string {
  return lineas.map(linea => tramosMarkdown(linea, !esCabecera)).join(' ').replace(/(?<!\\)\|/g, '\\|');
}

type ElementoMarkdown = { caja: MuPDF.Rect } & (
  { tipo: 'parrafo' | 'imagen'; contenido: string; parrafo?: LineaPdf; titulo?: EstiloTitulo; item?: ItemLista; nota?: boolean }
  | { tipo: 'codigo'; linea: LineaPdf }
  | { tipo: 'tabla'; tabla: TablaMarkdown }
);

interface EstiloTitulo { tamano: number; negrita: boolean }
interface ItemLista { linea: LineaPdf; marca: string; contenido: string }

interface TablaMarkdown {
  filas: string[][];
  negritas: boolean[];
  pagina: number;
  limites: MuPDF.Rect;
  caja: MuPDF.Rect;
}

const normalizarCelda = (s: string) => s.replace(/(?<!\\)[*`]+/g, '').trim().replace(/\s+/g, ' ').toLowerCase();
const esCeldaNumerica = (s: string) => esValorNumerico(normalizarCelda(s));

function filasDeCabecera({ filas, negritas }: TablaMarkdown): number {
  const titulo = filas[0].filter(Boolean).length === 1;
  return Math.min(filas.length, Math.max(titulo ? 2 : 1, negritas.indexOf(false)));
}

function unirContinuacion(anterior: TablaMarkdown, actual: TablaMarkdown): boolean {
  if (actual.pagina !== anterior.pagina + 1 || anterior.filas[0].length !== actual.filas[0].length) return false;
  const [a, b] = [anterior.limites, actual.limites];
  if (a[3] - anterior.caja[3] > Math.max(18, (a[3] - a[1]) * .1)
    || actual.caja[1] - b[1] > Math.max(18, (b[3] - b[1]) * .1)) return false;
  const tolerancia = Math.max(3, (anterior.caja[2] - anterior.caja[0]) * .02);
  if ([0, 2].some(i => Math.abs((anterior.caja[i] - a[0]) - (actual.caja[i] - b[0])) > tolerancia)) return false;

  const limite = Math.min(filasDeCabecera(anterior), filasDeCabecera(actual));
  let repetidas = 0;
  while (repetidas < limite && anterior.filas[repetidas].every((celda, i) =>
    normalizarCelda(celda) === normalizarCelda(actual.filas[repetidas][i]))) repetidas++;
  if (repetidas && repetidas < limite) return false;
  // Algunos impresores continúan directamente con datos, sin repetir el encabezado.
  if (!repetidas) {
    const ultima = anterior.filas.at(-1)!;
    const primera = actual.filas[0];
    if (actual.negritas[0] || !ultima.some(esCeldaNumerica)
      || !ultima.every((celda, i) => Boolean(celda) === Boolean(primera[i]) &&
        esCeldaNumerica(celda) === esCeldaNumerica(primera[i]))) return false;
  }
  for (const fila of actual.filas.slice(repetidas)) anterior.filas.push(fila);
  anterior.pagina = actual.pagina;
  anterior.limites = b;
  anterior.caja = actual.caja;
  return true;
}

function formatearTabla(tabla: TablaMarkdown): string {
  const [cabecera, ...datos] = tabla.filas;
  const separador = cabecera.map((_, i) => {
    const llenas = datos.map(fila => fila[i]).filter(Boolean);
    return llenas.length && llenas.filter(esCeldaNumerica).length >= llenas.length * .7 ? '---:' : '---';
  });
  return escribirTablaMarkdown(tabla.filas, separador);
}

const NUMERO_PAGINA = /^(?:p[aá]g(?:ina|\.)?\s*)?\d{1,4}(?:\s*(?:de|\/|of)\s*\d{1,4})?$/i;
const VINETA_MARKDOWN = /^\s*[•◦▪‣○●■□–—·+*-]\s+/u;
const CASILLA_MARKDOWN = /^\s*\[([ xX])\]\s+/;
const LISTA_NUMERADA = /^\s*(\d{1,3}|[a-zA-Z])[.)]\s+/;
const APARTADO_NUMERADO = /^\d{1,3}(?:\.\d{1,3})*[.)]\s+\S/;
const SALTO_PORTADA = '<div style="page-break-after: always"></div>';

function itemLista(linea: LineaPdf): ItemLista | undefined {
  if (linea.casilla !== undefined) {
    return { linea, marca: '-', contenido: (linea.casilla ? '[x] ' : '[ ] ') + tramosMarkdown(linea) };
  }
  const plano = texto(linea);
  const tarea = CASILLA_MARKDOWN.exec(plano);
  if (tarea) return { linea, marca: '-', contenido: `[${tarea[1].toLowerCase()}] ${tramosMarkdown(linea, true, tarea[0].length)}` };
  const vineta = VINETA_MARKDOWN.exec(plano);
  if (vineta) return { linea, marca: '-', contenido: tramosMarkdown(linea, true, vineta[0].length) };
  const numerada = LISTA_NUMERADA.exec(plano);
  if (numerada) {
    if (!/^\d/.test(numerada[1])) return { linea, marca: '-', contenido: tramosMarkdown(linea) };
    return { linea, marca: `${numerada[1]}.`, contenido: tramosMarkdown(linea, true, numerada[0].length) };
  }
  return undefined;
}

function escribirLista(items: ItemLista[]): string {
  const niveles: { x: number; sangria: number; ancho: number }[] = [];
  return items.map(({ linea, marca, contenido }) => {
    const x = linea.caja[0], ancho = marca.length + 1;
    while (niveles.length && x < niveles.at(-1)!.x - 6) niveles.pop();
    const previo = niveles.at(-1);
    if (!previo || x > previo.x + 6) {
      niveles.push({ x, sangria: previo ? previo.sangria + previo.ancho : 0, ancho });
    } else previo.ancho = ancho;
    return ' '.repeat(niveles.at(-1)!.sangria) + `${marca} ${contenido}`;
  }).join('\n');
}

function unirRenglones(anterior: string, siguiente: string): string {
  const unido = anterior.endsWith('-') && /^\p{Ll}/u.test(siguiente)
    ? anterior.slice(0, -1) + siguiente : `${anterior} ${siguiente}`;
  // El énfasis que sigue en el renglón siguiente se cierra una sola vez.
  const marca = /(?<![\\*])(\*{1,3})$/.exec(anterior)?.[1];
  return marca && siguiente.startsWith(marca) && siguiente[marca.length] !== '*' && !/\s/.test(siguiente[marca.length] ?? ' ')
    ? `${anterior.slice(0, -marca.length)} ${siguiente.slice(marca.length)}` : unido;
}

const tamanoLinea = (linea: LineaPdf) => Math.max(...linea.tramos.map(tramo => tramo.tamano));

function escribirCodigo(lineas: LineaPdf[]): string {
  const izquierda = lineas.reduce((minimo, linea) => Math.min(minimo, linea.caja[0]), Infinity);
  const cuerpo = lineas.map(linea => {
    const ancho = tamanoLinea(linea) * .6;
    const sangria = ancho > 0 ? Math.round((linea.caja[0] - izquierda) / ancho) : 0;
    return ' '.repeat(sangria) + texto(linea).trimEnd();
  }).join('\n');
  return bloqueCodigoMarkdown(cuerpo);
}

export function bloqueCodigoMarkdown(cuerpo: string, lenguaje = ''): string {
  const longitud = (cuerpo.match(/`{3,}/g) ?? []).reduce((maximo, grupo) => Math.max(maximo, grupo.length + 1), 3);
  const valla = '`'.repeat(longitud);
  return `${valla}${lenguaje}\n${cuerpo}${cuerpo.endsWith('\n') ? '' : '\n'}${valla}`;
}

function renglonesSeguidos(anterior: LineaPdf, siguiente: LineaPdf, tolerancia: number): boolean {
  const hueco = siguiente.caja[1] - anterior.caja[3];
  const tamano = Math.max(tamanoLinea(anterior), tamanoLinea(siguiente));
  return hueco > -tamano && hueco < tamano * tolerancia;
}

function contarTamanos(pesos: Map<number, number>, linea: LineaPdf): void {
  for (const tramo of linea.tramos) {
    if (!tramo.mono) {
      const tamano = Math.round(tramo.tamano * 2) / 2;
      pesos.set(tamano, (pesos.get(tamano) ?? 0) + tramo.texto.trim().length);
    }
  }
}

function tamanoDominante(pesos: ReadonlyMap<number, number>): number {
  return [...pesos].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
}

function estiloTitulo(linea: LineaPdf, cuerpo: number, sola: boolean): EstiloTitulo | undefined {
  const plano = texto(linea).trim();
  if (!plano || plano.length > 120 || linea.casilla !== undefined || VINETA_MARKDOWN.test(plano)
    || CASILLA_MARKDOWN.test(plano) || linea.tramos.every(tramo => tramo.mono)) return;
  const tramos = linea.tramos.filter(tramo => tramo.texto.trim());
  const negrita = tramos.every(tramo => tramo.negrita);
  const apartado = negrita && plano.length < 90 && APARTADO_NUMERADO.test(plano);
  if (LISTA_NUMERADA.test(plano) && !apartado) return;
  const tamano = Math.max(...tramos.map(tramo => tramo.tamano));
  if (tamano >= cuerpo * (negrita ? 1.15 : 1.5) || ((apartado || (sola && negrita)) && !/[:,]$/.test(plano))) {
    return { tamano: Math.round(tamano * 2) / 2, negrita };
  }
  return undefined;
}

function sinMargenesRepetidos(paginas: PaginaPdf[], dominante: number): { paginas: PaginaPdf[]; notas: string[] } {
  const enMargen = (linea: LineaPdf, caja: MuPDF.Rect) => {
    const alto = caja[3] - caja[1];
    return !linea.notaAlPie && (linea.caja[3] < caja[1] + alto * 0.08 || linea.caja[1] > caja[3] - alto * 0.08)
      && linea.tramos.every(tramo => tramo.tamano <= dominante * 1.1);
  };
  const firma = (valor: string) => valor.replace(/\p{Nd}+/gu, '#');
  const visitas = new Map<string, number>(), variantes = new Map<string, Set<string>>();
  for (const pagina of paginas) {
    const vistas = new Map<string, string>();
    for (const linea of pagina.lineas) {
      if (!enMargen(linea, pagina.caja)) continue;
      const valor = texto(linea).trim();
      vistas.set(firma(valor), valor);
    }
    for (const [clave, valor] of vistas) {
      visitas.set(clave, (visitas.get(clave) ?? 0) + 1);
      const textos = variantes.get(clave) ?? new Set<string>();
      textos.add(valor);
      variantes.set(clave, textos);
    }
  }
  const notas = new Set<string>();
  const normalizar = (valor: string) => valor.trim().replace(/\s+/g, ' ').toLowerCase();
  const umbral = Math.max(2, paginas.length * 0.6);
  const limpias = paginas.map(pagina => {
    const cuerpo = paginas.length === 1 ? new Set(pagina.lineas.filter(linea => !enMargen(linea, pagina.caja))
      .map(linea => normalizar(texto(linea)))) : undefined;
    const lineas = pagina.lineas.filter(linea => {
      if (!enMargen(linea, pagina.caja)) return true;
      const valor = texto(linea).trim();
      if (NUMERO_PAGINA.test(valor) || cuerpo?.has(normalizar(valor))) return false;
      const clave = firma(valor);
      if ((visitas.get(clave) ?? 0) < umbral) return true;
      if (variantes.get(clave)?.size === 1) {
        notas.add(linea.tramos.some(tramo => tramo.enlace) ? tramosMarkdown(linea) : escaparMarkdown(valor));
      }
      return false;
    });
    return { ...pagina, lineas };
  });
  return { paginas: limpias, notas: [...notas] };
}

/** Dos trozos del mismo renglón que MuPDF ha separado por el hueco que hay entre ellos. */
function mismoRenglon(anterior: LineaPdf, siguiente: LineaPdf): boolean {
  const [, y0, x1, y1] = anterior.caja, [x, yy0, , yy1] = siguiente.caja;
  return x >= x1 - 1 && Math.abs((y0 + y1) / 2 - (yy0 + yy1) / 2) < Math.max(yy1 - yy0, 1) * 0.45;
}

export function uneParrafos(anterior: LineaPdf, siguiente: LineaPdf, derecha: number, izquierda: number, desdeIzquierda = true): boolean {
  const [x0, , x1, y1] = anterior.caja;
  const [x, y] = siguiente.caja;
  const tamano = Math.max(...[anterior, siguiente].flatMap(linea => linea.tramos.map(tramo => tramo.tamano)));
  const hueco = y - y1;
  const puntoYFinal = x1 < derecha - (derecha - izquierda) / 4 && /[.!?:;]$/.test(texto(anterior).trimEnd());
  const etiqueta = /^\s*\S[^:]*:\s*$/.test(siguiente.tramos[0]?.texto ?? '') && siguiente.tramos[0]?.negrita;
  return hueco > -tamano && hueco < tamano * 0.6 && (!desdeIzquierda || Math.abs(x - x0) < tamano * 3) && !puntoYFinal && !etiqueta;
}

/** Los renglones centrados o llevados a la derecha, medidos enteros aunque lleguen en trozos. */
function alinearRenglones(lineas: LineaPdf[], izquierda: number, derecha: number): Map<LineaPdf, string> {
  const resultado = new Map<LineaPdf, string>(), ancho = derecha - izquierda;
  if (ancho <= 0) return resultado;
  const renglones: LineaPdf[][] = [];
  for (const linea of lineas) {
    const renglon = renglones.slice(-3).find(r => mismoRenglon(r.at(-1)!, linea) || mismoRenglon(linea, r[0]));
    if (renglon) renglon.push(linea);
    else renglones.push([linea]);
  }
  for (const renglon of renglones) {
    const x0 = Math.min(...renglon.map(l => l.caja[0])), x1 = Math.max(...renglon.map(l => l.caja[2]));
    if (x0 - izquierda < ancho * .15) continue;
    const alineacion = Math.abs((x0 + x1 - izquierda - derecha) / 2) < ancho * .06 ? 'center' : derecha - x1 < ancho * .04 ? 'right' : '';
    if (alineacion) for (const linea of renglon) resultado.set(linea, alineacion);
  }
  return resultado;
}

/** Dentro de `<p align>` el Markdown no se interpreta: el énfasis y los enlaces van como HTML. */
function markdownAHtmlSimple(texto: string): string {
  return texto.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(?<![\\*])\*(.+?)\*/g, '<em>$1</em>')
    .replace(/(?<!\\)\[((?:\\.|[^\]])*)\]\(<?([^\s)>]+)>?\)/g, '<a href="$2">$1</a>');
}

export function buscarDestino<T extends { caja: MuPDF.Rect }>(elementos: T[], destino: DestinoPdf): T | undefined {
  if (destino.x === undefined && destino.y === undefined) return elementos[0];
  const distancia = (valor: number | undefined, min: number, max: number) => valor === undefined ? 0
    : Math.max(min - valor, 0, valor - max);
  let mejor: T | undefined, menorDistancia = Infinity;
  for (const elemento of elementos) {
    const [x0, y0, x1, y1] = elemento.caja;
    const puntuacion = distancia(destino.x, x0, x1) + distancia(destino.y, y0, y1);
    if (puntuacion < menorDistancia) {
      mejor = elemento;
      menorDistancia = puntuacion;
    }
  }
  return mejor;
}

export function markdownEstructurado(paginas:PaginaPdf[], { saltoPortada = false } = {}):{texto:string;imagenes:Record<string,Uint8Array<ArrayBuffer>>} {
  const pesos = new Map<number, number>(), pesosTablas = new Map<number, number>();
  const sinTablas = paginas.map(pagina => ({
    ...pagina,
    lineas: pagina.lineas.filter(linea => {
      contarTamanos(pesos, linea);
      if (!pagina.tablas.some(tabla => dentro(linea, tabla.caja))) return true;
      contarTamanos(pesosTablas, linea);
      return false;
    }),
  }));
  const dominante = tamanoDominante(pesos);
  const limpias = sinMargenesRepetidos(enlazarNotas(sinTablas), dominante);
  limpias.paginas = limpias.paginas.map(pagina => ({ ...pagina, lineas: unirMarcasSueltas(pagina.lineas) }));
  for (const p of limpias.paginas) for (const linea of p.lineas) contarTamanos(pesosTablas, linea);
  const cuerpo = tamanoDominante(pesosTablas);
  const salida:(string | TablaMarkdown)[]=[],imagenes:Record<string,Uint8Array<ArrayBuffer>>={};
  const rutasImagen = new Map<Uint8Array<ArrayBuffer>, string>();
  const titulos: { indice: number; estilo: EstiloTitulo }[] = [];
  const anclas = new Map<number, string[]>();
  const anclar = (indice: number, ids: string[]) => anclas.set(indice, [...(anclas.get(indice) ?? []), ...ids]);
  for(const p of limpias.paginas) {
    const elementos: ElementoMarkdown[] = [];
    let tieneCitas = false;
    for (const t of p.tablas) {
      const filas = t.filas.map(fila => fila.map(s => escaparMarkdown(s).replace(/\r?\n/g, ' ')));
      for (const [i, celdas] of t.celdas.entries()) {
        for (const { columna, lineas } of celdas) if (lineas?.length) filas[i][columna] = celdaMarkdown(lineas, i === 0);
      }
      elementos.push({ caja: t.caja, tipo: 'tabla',
        tabla: { caja: t.caja, pagina: p.numero, limites: p.caja, negritas: t.filasNegrita ?? [], filas } });
    }
    const alineadas = agruparCeldasAlineadas(p.lineas.filter(linea => !linea.notaAlPie), true);
    for (const { renglones, cajas } of alineadas.grupos) {
      const filas = renglones.map((fila, i) => fila.celdas.map(celda => celdaMarkdown(celda.lineas, i === 0)));
      const caja: MuPDF.Rect = [cajas[0][0], renglones[0].caja[1], cajas.at(-1)![2], renglones.at(-1)!.caja[3]];
      const negritas = renglones.map(fila => fila.celdas.every(celda =>
        celda.lineas.every(linea => linea.tramos.every(tramo => !tramo.texto.trim() || tramo.negrita))));
      elementos.push({
        tipo: 'tabla', caja,
        tabla: { caja, pagina: p.numero, limites: p.caja, negritas, filas },
      });
    }
    for(const l of p.lineas) {
      if (alineadas.consumidas.has(l)) continue;
      // Una palabra suelta en letra fija no convierte su renglón en código.
      if (l.casilla === undefined && l.tramos.every(tramo => tramo.mono && !tramo.enlace)
        && !p.lineas.some(otra => otra !== l && (mismoRenglon(l, otra) || mismoRenglon(otra, l)) && otra.tramos.some(tramo => !tramo.mono && tramo.texto.trim()))) {
        elementos.push({ caja: l.caja, tipo: 'codigo', linea: l });
        continue;
      }
      const sola = !p.lineas.some(otra => otra !== l && (mismoRenglon(l, otra) || mismoRenglon(otra, l)));
      const titulo = l.notaAlPie ? undefined : estiloTitulo(l, cuerpo, sola);
      const item = !titulo && !l.notaAlPie ? itemLista(l) : undefined;
      let contenido = item?.contenido ?? tramosMarkdown(l, !titulo);
      if (!titulo) contenido = contenido.replace(/^(#{1,6})(?=\s)/, '\\$1');
      if (l.notaAlPie) contenido = contenido.replace(/^(\d{1,3})([.)])(?=\s)/, '$1\\$2');
      for (const seguida of l.seguidas ?? []) contenido = unirRenglones(contenido, tramosMarkdown(seguida));
      const parrafo = !titulo && !item && !l.notaAlPie ? l : undefined;
      elementos.push({caja:l.caja,tipo:'parrafo',contenido,parrafo,titulo,item,nota:l.notaAlPie});
    }
    for(const img of p.imagenes) {
      let nombre = rutasImagen.get(img.datos);
      if (!nombre) {
        nombre = `imagen-${rutasImagen.size + 1}.${img.extension ?? 'png'}`;
        rutasImagen.set(img.datos, nombre);
        imagenes[nombre] = img.datos;
      }
      elementos.push({caja:img.caja,tipo:'imagen',contenido:`![Imagen](${nombre})`});
    }
    elementos.sort((a, b) => a.caja[1] - b.caja[1] || a.caja[0] - b.caja[0]);
    const grupos: ElementoMarkdown[][] = [];
    let inicio = 0;
    for (const bloque of detectarColumnas(elementos, p.caja[0], p.caja[2] - p.caja[0])) {
      if (inicio < bloque.inicio) grupos.push(elementos.slice(inicio, bloque.inicio));
      grupos.push(bloque.izquierda, bloque.derecha);
      inicio = bloque.fin;
    }
    if (inicio < elementos.length) grupos.push(elementos.slice(inicio));
    const destinos = new Map<ElementoMarkdown, string[]>();
    if (p.destinos?.length) {
      const ordenLectura = grupos.flat();
      for (const destino of p.destinos) {
        const seleccionado = buscarDestino(ordenLectura, destino);
        if (seleccionado) destinos.set(seleccionado, [...(destinos.get(seleccionado) ?? []), destino.id]);
        else anclar(salida.length, [destino.id]);
      }
    }
    const anclarElemento = (elemento: ElementoMarkdown, indice: number) => {
      const ids = destinos.get(elemento);
      if (ids) anclar(indice, ids);
    };
    for (const grupo of grupos) {
      // Las notas tienen su propio ancho y no dicen dónde acaba un párrafo.
      const lineas = grupo.filter(e => (e.tipo === 'parrafo' && !e.nota) || e.tipo === 'codigo');
      const izquierda = lineas.reduce((min, linea) => Math.min(min, linea.caja[0]), p.caja[2]);
      const derecha = lineas.reduce((max, linea) => Math.max(max, linea.caja[2]), izquierda);
      const esCita = (linea: LineaPdf) => linea.caja[0] > izquierda + cuerpo * 1.5 && linea.tramos.every(tramo => tramo.cursiva);
      let previo: LineaPdf | undefined, inicioRenglon = 0, alineacionPrevia = '';
      const alineaciones = alinearRenglones(lineas.flatMap(e => e.tipo === 'parrafo' && e.parrafo ? [e.parrafo] : []), izquierda, derecha);
      let renglonLista: LineaPdf | undefined;
      const lista: ItemLista[] = [];
      const lineasCodigo: LineaPdf[] = [];
      const cerrarLista = () => {
        if (lista.length) salida.push(escribirLista(lista));
        lista.length = 0;
        renglonLista = undefined;
      };
      const cerrarCodigo = () => {
        if (lineasCodigo.length) salida.push(escribirCodigo(lineasCodigo));
        lineasCodigo.length = 0;
      };
      for (const elemento of grupo) {
        if (elemento.tipo === 'codigo') {
          cerrarLista();
          const anterior = lineasCodigo.at(-1);
          if (anterior && !renglonesSeguidos(anterior, elemento.linea, .9)) cerrarCodigo();
          anclarElemento(elemento, salida.length);
          lineasCodigo.push(elemento.linea);
          previo = undefined;
          continue;
        }
        cerrarCodigo();
        if (elemento.tipo === 'tabla') {
          cerrarLista();
          const anterior = salida.at(-1);
          if (!anterior || typeof anterior === 'string' || !unirContinuacion(anterior, elemento.tabla)) salida.push(elemento.tabla);
          anclarElemento(elemento, salida.length - 1);
          previo = undefined;
          continue;
        }
        if (elemento.item) {
          const tamano = tamanoLinea(elemento.item.linea);
          if (renglonLista && elemento.caja[1] - renglonLista.caja[3] >= tamano * 1.2) cerrarLista();
          anclarElemento(elemento, salida.length);
          lista.push({ ...elemento.item, contenido: elemento.contenido });
          renglonLista = elemento.item.linea;
          previo = undefined;
          continue;
        }
        const parrafo = elemento.parrafo;
        const cita = !!parrafo && esCita(parrafo);
        tieneCitas ||= cita;
        if (!cita && parrafo && renglonLista && elemento.caja[0] > lista.at(-1)!.linea.caja[0] + 2) {
          const hueco = elemento.caja[1] - renglonLista.caja[3];
          const tamano = tamanoLinea(parrafo);
          if (hueco >= -tamano * .3 && hueco < tamano * .6) {
            const ultimo = lista.at(-1)!;
            anclarElemento(elemento, salida.length);
            ultimo.contenido = unirRenglones(ultimo.contenido, elemento.contenido);
            renglonLista = parrafo;
            continue;
          }
        }
        cerrarLista();
        const ultimo = salida.at(-1);
        const mismo = !!previo && !!elemento.parrafo && mismoRenglon(previo, elemento.parrafo);
        if (elemento.titulo) titulos.push({ indice: salida.length, estilo: elemento.titulo });
        const alineacion = parrafo && !cita ? alineaciones.get(parrafo) ?? '' : '';
        if (alineacion) {
          const html = markdownAHtmlSimple(elemento.contenido.replace(/^\\(?=#)/, ''));
          const seguido = typeof ultimo === 'string' && previo && alineacion === alineacionPrevia;
          if (seguido && mismo) salida[salida.length - 1] = ultimo.replace(/<\/p>$/, () => ` ${html}</p>`);
          else if (seguido && uneParrafos(previo!, parrafo!, derecha, izquierda, false)) salida[salida.length - 1] = ultimo.replace(/<\/p>$/, () => `<br>${html}</p>`);
          else salida.push(`<p align="${alineacion}">${html}</p>`);
        } else if (typeof ultimo === 'string' && previo && !alineacionPrevia && elemento.parrafo && cita === esCita(previo)
          && (mismo || (cita ? renglonesSeguidos(previo, elemento.parrafo, .6) : uneParrafos(previo, elemento.parrafo, derecha, izquierda)))) {
          salida[salida.length - 1] = unirRenglones(ultimo, elemento.contenido);
        } else salida.push(cita ? '> ' + elemento.contenido : elemento.contenido);
        anclarElemento(elemento, salida.length - 1);
        alineacionPrevia = alineacion;
        if (!mismo) inicioRenglon = elemento.caja[0];
        // Un renglón justificado llega en trozos y acaba en el margen: el siguiente
        // se compara con el renglón entero, no con su último trozo.
        previo = mismo && elemento.parrafo && elemento.caja[2] > derecha - cuerpo ? { ...elemento.parrafo,
          caja: [inicioRenglon, elemento.caja[1], elemento.caja[2], elemento.caja[3]] } : elemento.parrafo;
      }
      cerrarLista();
      cerrarCodigo();
    }
    if (saltoPortada && p.numero === 1 && limpias.paginas.length > 1 && salida.length <= 6 && !tieneCitas
      && elementos.every(e => e.tipo === 'parrafo' && (e.parrafo || e.titulo))
      && p.lineas.reduce((longitud, linea) => longitud + texto(linea).trim().length, 0) < 400
      && titulos.some(({ estilo }) => estilo.tamano >= cuerpo * 1.8)) salida.push(SALTO_PORTADA);
  }
  const clave = ({ tamano, negrita }: EstiloTitulo) => `${tamano}-${negrita}`;
  const estilos = new Map(titulos.map(({ estilo }) => [clave(estilo), estilo]));
  const orden = [...estilos.values()].sort((a, b) => b.tamano - a.tamano || Number(b.negrita) - Number(a.negrita));
  const niveles = new Map(orden.map((estilo, i) => [clave(estilo), Math.min(i + 1, 4)]));
  for (const { indice, estilo } of titulos) salida[indice] = '#'.repeat(niveles.get(clave(estilo))!) + ' ' + salida[indice];
  const marcas = (indice: number) => (anclas.get(indice) ?? []).map(id => `<a id="${id}"></a>`);
  const bloques = salida.flatMap((elemento, i) => [...marcas(i), typeof elemento === 'string' ? elemento : formatearTabla(elemento)]);
  bloques.push(...marcas(salida.length), ...limpias.notas);
  return {texto:bloques.join('\n\n'),imagenes};
}
