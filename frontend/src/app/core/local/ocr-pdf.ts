import type * as MuPDF from 'mupdf';
import {createWorker,OEM,type Worker as WorkerOCR} from 'tesseract.js';
import {abrirPdf,guardarPdf,base} from './pdf';
import { estampar, numerosPdf } from './marca';
import { cajasDeTextoVisible, filtrarTextoInvisible } from './ocr-contenido';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

/** Inserta una página PDF como Form, adaptando su sistema de coordenadas. */
export function incorporar(m:typeof MuPDF,destino:MuPDF.PDFDocument,n:number,origen:MuPDF.PDFDocument) {
  const page=origen.loadPage(0),target=destino.loadPage(n),obj=origen.findPage(0),map=destino.newGraftMap();
  try {
    const bounds=page.getBounds(),box=target.getBounds();
    let matrix=m.Matrix.concat(page.getTransform(),m.Matrix.translate(-bounds[0],-bounds[1]));
    matrix=m.Matrix.concat(matrix,m.Matrix.scale((box[2]-box[0])/(bounds[2]-bounds[0]),(box[3]-box[1])/(bounds[3]-bounds[1])));
    matrix=m.Matrix.concat(matrix,m.Matrix.translate(box[0],box[1]));
    const contents=obj.get('Contents'),originalResources=obj.getInheritable('Resources');
    const resources=map.graftObject(originalResources);
    try {
      let texto='';
      const leer=(stream:MuPDF.PDFObject)=>{const buf=stream.readStream();try{texto+=buf.asString()+'\n';}finally{buf.destroy();}};
      if(contents.isArray())for(let i=0;i<contents.length;i++){const s=contents.get(i);try{leer(s);}finally{s.destroy();}}
      else if(!contents.isNull())leer(contents);
      estampar(m,destino,n,`q ${numerosPdf(matrix)} cm\n${texto}\nQ`,resources as unknown as Record<string,unknown>);
    }finally{contents.destroy();originalResources.destroy();resources.destroy();}
  }finally{page.destroy();target.destroy();obj.destroy();map.destroy();}
}

/** Quita la capa anterior y obtiene las zonas de texto que debe omitir Tesseract. */
export function quitarTextoInvisible(m: typeof MuPDF, doc: MuPDF.PDFDocument, n: number): MuPDF.Rect[] {
  filtrarTextoInvisible(doc, n, { conservarRecortes: true, conservarAvance: true });
  const pagina = doc.loadPage(n);
  try { return cajasDeTextoVisible(m, pagina); }
  finally { pagina.destroy(); }
}

/**
 * Cuántos Tesseract a la vez. Reconocer es lo lento y cada página es
 * independiente, así que se reparten. Medido en un OnePlus 6 (8 núcleos,
 * 8 GB) con 40 páginas A4 escaneadas: 186 s con uno, 104 con dos, 80 con tres,
 * y con cuatro el WebView se queda sin memoria (`pixdata_malloc fail`): todos
 * reservan la suya de WebAssembly en el mismo proceso. De ahí el tope de tres,
 * y menos con poca memoria. Lo que de verdad ocupa es el tamaño de cada página:
 * eso lo limita además `PIXELES_A_LA_VEZ`.
 */
export function trabajadoresOcr(nucleos: number | undefined, memoriaGb: number | undefined): number {
  const porNucleos = Math.floor((nucleos || 2) / 2);
  const porMemoria = memoriaGb === undefined ? 3 : memoriaGb < 2 ? 1 : memoriaGb < 4 ? 2 : 3;
  return Math.max(1, Math.min(3, porNucleos, porMemoria));
}

/**
 * Píxeles reconociéndose a la vez. Tres A4 a 200 ppp son unos 11,7 Mpx y caben;
 * una página puede llegar a 20 Mpx, y ésa va sola.
 */
export const PIXELES_A_LA_VEZ = 12_000_000;

/** Si una página más cabe con las que ya se están reconociendo. La primera cabe siempre. */
export function cabeOtra(enCurso: number, pixelesEnCurso: number, pixeles: number, maximo: number): boolean {
  return enCurso === 0 || (enCurso < maximo && pixelesEnCurso + pixeles <= PIXELES_A_LA_VEZ);
}

/**
 * Qué ha pasado con una página. Sin memoria, Tesseract no lanza ningún error:
 * escribe `pixdata_malloc fail` en la consola y devuelve el texto vacío, igual
 * que con una página en blanco. La diferencia está en el TSV, que en una página
 * en blanco trae al menos la fila de la página.
 */
export function resultadoOcr(datos: { text?: string | null; tsv?: string | null }): 'texto' | 'en blanco' | 'sin memoria' {
  if (datos.text?.trim()) return 'texto';
  return datos.tsv?.trim() ? 'en blanco' : 'sin memoria';
}

export async function ocrPdf(m:typeof MuPDF,p:PeticionMotor,avance:(n:number,total:number)=>void):Promise<ResultadoMotor> {
  if(!p.archivos.length||!/\.pdf$/i.test(p.archivos[0].name))throw new ErrorMotor(400, 'Selecciona un PDF.');
  const idioma=p.opciones['idioma']??'spa+eng',rehacer=p.opciones['rehacer']??false;
  if(typeof idioma!=='string'||!['spa','eng','spa+eng'].includes(idioma)||typeof rehacer!=='boolean')throw new ErrorMotor(400, 'Las opciones de OCR no son válidas.');
  const doc=await abrirPdf(m,p.archivos[0]);
  let maximo=trabajadoresOcr(navigator.hardwareConcurrency,(navigator as {deviceMemory?:number}).deviceMemory);
  const creados:WorkerOCR[]=[],libres:WorkerOCR[]=[];
  const crear=async()=>{
    const assets=new URL('/assets/ocr/',self.location.origin).href;
    const w=await createWorker(idioma,OEM.LSTM_ONLY,{workerPath:assets+'worker.min.js',corePath:assets,langPath:assets,gzip:false,cacheMethod:'none',workerBlobURL:false});
    creados.push(w);return w;
  };
  // Las capas de texto reconocidas, por página. Se incorporan al final y en
  // orden: son PDF de pocos KB y así MuPDF sólo toca el documento desde aquí.
  const capas=new Map<number,Uint8Array>();
  const enCurso=new Set<Promise<void>>();
  // Las que se quedaron sin memoria, para repetirlas al final de una en una.
  const repetir=new Map<number,{png:Uint8Array<ArrayBuffer>;dpi:string}>();
  const reconocer=async(w:WorkerOCR,pagina:number,png:Uint8Array<ArrayBuffer>,dpi:string)=>{
    await w.setParameters({user_defined_dpi:dpi});
    const {data}=await w.recognize(new Blob([png]),{pdfTextOnly:true},{pdf:true,text:true,tsv:true});
    const estado=resultadoOcr(data);
    if(estado==='texto'&&data.pdf)capas.set(pagina,Uint8Array.from(data.pdf));
    return estado!=='sin memoria';
  };
  const cerrar=async(w:WorkerOCR)=>{creados.splice(creados.indexOf(w),1);await w.terminate();};
  let fallo: { error: unknown } | undefined;
  const comprobarFallo = () => { if (fallo) throw fallo.error; };
  const total=doc.countPages();let hechos=0,pixelesEnCurso=0;
  const contar=()=>{hechos++;avance(hechos,total);};
  try {
    for(let n=0;n<total;n++) {
      comprobarFallo();
      let page=doc.loadPage(n);
      try {
        const text=page.toStructuredText('');let hayTexto=false;
        try{hayTexto=Boolean(text.asText().trim());}finally{text.destroy();}
        if(hayTexto&&!rehacer){contar();continue;}
        const box=page.getBounds(),scale=Math.min(200/72,Math.sqrt(20_000_000/((box[2]-box[0])*(box[3]-box[1]))));
        const ancho = Math.ceil(box[2]*scale)-Math.floor(box[0]*scale), alto = Math.ceil(box[3]*scale)-Math.floor(box[1]*scale);
        const pixeles=ancho*alto;
        while(!cabeOtra(enCurso.size,pixelesEnCurso,pixeles,maximo)) {
          await Promise.race(enCurso);
          comprobarFallo();
        }
        let visibles: MuPDF.Rect[] = [];
        if (rehacer) {
          page.destroy();
          visibles = quitarTextoInvisible(m, doc, n);
          page = doc.loadPage(n);
        }
        const pix=page.toPixmap(m.Matrix.scale(scale,scale),m.ColorSpace.DeviceRGB,false,false);
        let png:Uint8Array<ArrayBuffer>;
        try {
          const pixels=pix.getPixels(),stride=pix.getStride();
          for(const r of visibles) {
            const x0=Math.max(0,Math.floor(r[0]*scale)-pix.getX()),x1=Math.min(pix.getWidth(),Math.ceil(r[2]*scale)-pix.getX());
            const y0=Math.max(0,Math.floor(r[1]*scale)-pix.getY()),y1=Math.min(pix.getHeight(),Math.ceil(r[3]*scale)-pix.getY());
            if (x0 >= x1 || y0 >= y1) continue;
            for(let y=y0;y<y1;y++)pixels.fill(255,y*stride+x0*3,y*stride+x1*3);
          }
          png=pix.asPNG().slice();
        }finally{pix.destroy();}
        pixelesEnCurso+=pixeles;
        const pagina=n,dpi=String(Math.round(scale*72));
        const tarea=(async()=>{
          const w=libres.pop()??await crear();
          let bien=true;
          try { bien=await reconocer(w,pagina,png,dpi); }
          finally { if(bien)libres.push(w); }
          if(bien){contar();return;}
          // Un motor que no ha podido crecer seguiría fallando: se suelta, y
          // con él su memoria, y desde aquí se trabaja con uno menos.
          repetir.set(pagina,{png,dpi});
          maximo=Math.max(1,maximo-1);
          await cerrar(w);
        })().catch(error => { fallo ??= { error }; }).finally(() => {
          pixelesEnCurso -= pixeles;
          enCurso.delete(tarea);
        });
        enCurso.add(tarea);
      }finally{page.destroy();}
    }
    await Promise.all(enCurso);
    comprobarFallo();
    if(repetir.size)for(const w of libres.splice(0))await cerrar(w);
    for(const [pagina,{png,dpi}] of repetir) {
      const w=await crear();
      try {
        if(!await reconocer(w,pagina,png,dpi))throw new ErrorMotor(413,
          `No hay memoria suficiente para reconocer la página ${pagina+1}. Cierra otras aplicaciones o divide el PDF.`);
      }finally{await cerrar(w);}
      contar();
    }
    for(const n of [...capas.keys()].sort((a,b)=>a-b)) {
      const layer=new m.PDFDocument(capas.get(n)!);
      try{incorporar(m,doc,n,layer);}finally{layer.destroy();}
    }
    // MuPDF 1.28.1 puede deduplicar incorrectamente Forms recién injertados: los
    // guarda sin su contenido, y la página se queda sin el texto reconocido.
    // Recoger objetos sin fusionarlos conserva la estructura y el contenido.
    const blob=guardarPdf(doc,{garbage:2});
    if(blob.size>250*1024*1024)throw new ErrorMotor(413, 'El PDF reconocido supera 250 MB.');
    return {archivos:[{name:base(p.archivos[0].name)+'-con-texto.pdf',blob}]};
  }finally{
    // Si una página falla, las que siguen en marcha no deben quedar colgando.
    await Promise.all(enCurso);
    doc.destroy();
    await Promise.allSettled(creados.map(w=>w.terminate()));
  }
}
