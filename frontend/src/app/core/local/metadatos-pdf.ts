import type * as MuPDF from 'mupdf';
import {abrirPdf,guardarPdf,base} from './pdf';
import type {PeticionMotor,ResultadoMotor} from './tipos';
import { filtrarTextoInvisible } from './ocr-contenido';
import {estampar, numerosPdf} from './marca';
import { darRecursosALasFormas } from './tachados-pdf';

const campos = [
  ['title','Title','Título'], ['author','Author','Autor'], ['subject','Subject','Asunto'],
  ['keywords','Keywords','Palabras clave'], ['creator','Creator','Creado con'],
  ['producer','Producer','Generado por'], ['creationDate','CreationDate','Fecha de creación'],
  ['modDate','ModDate','Fecha de modificación'],
] as const;

function objeto(valor:unknown):Record<string,unknown> {
  if(!valor || typeof valor!=='object' || Array.isArray(valor))throw new Error('Los ajustes de metadatos no son válidos.');
  return valor as Record<string,unknown>;
}
function fecha(clave:string,valor:string):string {
  if(!valor||!['creationDate','modDate'].includes(clave))return valor;
  const r=/^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}):(\d{2}))?$/.exec(valor);
  if(!r)throw new Error('Escribe la fecha como 31/12/2026 o 31/12/2026 09:30.');
  const [,d,m,y,h='00',min='00']=r;
  const date=new Date(`${y}-${m}-${d}T${h}:${min}:00Z`);
  if(!Number.isFinite(date.getTime())||date.getUTCDate()!==Number(d)||date.getUTCMonth()+1!==Number(m))throw new Error('La fecha no es válida.');
  return `D:${y}${m}${d}${h}${min}00`;
}
function legible(valor:string):string {
  const r=/^D:(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2}))?/.exec(valor);
  return r?`${r[3]}/${r[2]}/${r[1]}${r[4]?` ${r[4]}:${r[5]}`:''}`:valor;
}

function sanearObjetos(trailer: MuPDF.PDFObject): void {
  const pendientes = [trailer];
  const vistos = new Set<number>();
  const vaciarAdjunto = (flujo: MuPDF.PDFObject) => {
    if (flujo.isStream()) {
      flujo.writeStream(' ');
      flujo.delete('Params');
    }
  };
  try {
    while (pendientes.length) {
      const objeto = pendientes.pop()!;
      try {
        if (objeto.isIndirect()) {
          const referencia = objeto.asIndirect();
          if (vistos.has(referencia)) continue;
          vistos.add(referencia);
        }
        if (objeto.isDictionary() || objeto.isStream()) {
          const accion = objeto.get('S');
          const tipo = objeto.get('Type');
          const archivos = objeto.get('EF');
          try {
            if (accion.asName() === 'JavaScript') {
              objeto.delete('S');
              objeto.delete('JS');
            }
            for (const clave of ['Metadata', 'AF', 'EmbeddedFiles']) objeto.delete(clave);
            if (objeto.isStream() && tipo.asName() === 'Metadata') objeto.writeStream('deleted');
            if (archivos.isDictionary()) archivos.forEach(flujo => {
              try { vaciarAdjunto(flujo); } finally { flujo.destroy(); }
            });
          } finally { accion.destroy(); tipo.destroy(); archivos.destroy(); }
        }
        if (objeto.isDictionary() || objeto.isStream() || objeto.isArray()) {
          objeto.forEach(hijo => pendientes.push(hijo));
        }
      } finally { objeto.destroy(); }
    }
  } finally { pendientes.forEach(objeto => objeto.destroy()); }
}

function fondoTachado(anotacion: MuPDF.PDFAnnotation, objeto: MuPDF.PDFObject): string {
  const valor = objeto.get('IC');
  try {
    const operador = valor.isArray() ? ({ 1: 'g', 3: 'rg', 4: 'k' } as Record<number, string>)[valor.length] : '';
    if (!operador) return '';
    const color: number[] = [];
    valor.forEach(item => {
      try { if (item.isNumber()) color.push(item.asNumber()); } finally { item.destroy(); }
    });
    if (color.length !== valor.length || color.some(canal => canal < 0 || canal > 1)) return '';
    const [x0, y0, x1, y1] = anotacion.getRect();
    return `${numerosPdf(color)} ${operador} ${numerosPdf([x0, y0, x1 - x0, y1 - y0])} re f\n`;
  } finally { valor.destroy(); }
}

/** Lo que quien preparó el tachado quiso que se leyera en su lugar. */
function textoTachado(fuente: MuPDF.Font, pagina: MuPDF.PDFPage, objeto: MuPDF.PDFObject): string {
  const leer = (clave: string) => {
    const valor = objeto.get(clave);
    try { return valor.isString() ? valor.asString() : ''; } finally { valor.destroy(); }
  };
  const texto = leer('OverlayText').trim();
  if (!texto) return '';
  const alineacion = objeto.get('Q'), ajuste = alineacion.isNumber() ? alineacion.asNumber() : 0;
  alineacion.destroy();
  const estilo = leer('DA');
  const color = /(?:^|\s)((?:[\d.]+\s+){1,4}(?:g|rg|k))(?=\s|$)/.exec(estilo)?.[1] ?? '0 g';
  const glifos = (palabra: string) => [...palabra].map(c => fuente.encodeCharacter(c) || fuente.encodeCharacter('?'));
  const medir = (palabra: string, cuerpo: number) =>
    glifos(palabra).reduce((ancho, glifo) => ancho + fuente.advanceGlyph(glifo), 0) * cuerpo;
  // Se maqueta en el espacio del PDF: en una página girada, el texto gira con ella.
  const rect = objeto.get('Rect'), esquinas: number[] = [];
  rect.forEach(valor => { esquinas.push(valor.asNumber()); valor.destroy(); });
  rect.destroy();
  const x0 = Math.min(esquinas[0], esquinas[2]), y1 = Math.max(esquinas[1], esquinas[3]);
  const ancho = Math.abs(esquinas[2] - esquinas[0]), alto = Math.abs(esquinas[3] - esquinas[1]);
  // Como en Flask, encoge hasta que quepa. Por debajo de 4 puntos no se leería.
  for (let cuerpo = Number(/([\d.]+)\s+Tf/.exec(estilo)?.[1]) || 11; cuerpo >= 4; cuerpo -= 0.5) {
    const lineas: string[] = [''];
    for (const palabra of texto.split(/\s+/)) {
      const junta = [lineas.at(-1), palabra].filter(Boolean).join(' ');
      if (lineas.at(-1) && medir(junta, cuerpo) > ancho) lineas.push(palabra);
      else lineas[lineas.length - 1] = junta;
    }
    const interlineado = cuerpo * 1.2;
    if (lineas.length * interlineado > alto || lineas.some(linea => medir(linea, cuerpo) > ancho)) continue;
    const arriba = y1 - (alto - lineas.length * interlineado) / 2;
    return `q ${numerosPdf(pagina.getTransform())} cm BT /F ${cuerpo} Tf ${color}\n` + lineas.map((linea, i) => {
      const x = x0 + (ancho - medir(linea, cuerpo)) * (ajuste === 1 ? 0.5 : ajuste === 2 ? 1 : 0);
      const codigos = glifos(linea).map(glifo => glifo.toString(16).padStart(4, '0')).join('');
      return `1 0 0 1 ${numerosPdf([x, arriba - i * interlineado - cuerpo * 0.95])} Tm <${codigos}> Tj\n`;
    }).join('') + 'ET Q\n';
  }
  return '';
}

function limpiezaProfunda(m: typeof MuPDF, doc: MuPDF.PDFDocument): void {
  const campos = doc.newNull();
  try { doc.resetForm(campos, false); } finally { campos.destroy(); }
  for (let n = 0; n < doc.countPages(); n++) {
    const pagina = doc.loadPage(n);
    const objeto = doc.findPage(n);
    let tachados = false;
    let rellenos = '';
    let fuente: MuPDF.Font | undefined;
    try {
      objeto.delete('Thumb');
      const anotaciones = pagina.getAnnotations();
      try {
        for (const anotacion of anotaciones) {
          const anotada = anotacion.getObject();
          const respuesta = anotada.get('IRT');
          try {
            if (!respuesta.isNull()) pagina.deleteAnnotation(anotacion);
            else {
              anotada.delete('Popup');
              if (anotacion.getType() === 'Redact') {
                tachados = true;
                rellenos += fondoTachado(anotacion, anotada)
                  + textoTachado(fuente ??= new m.Font('Helvetica'), pagina, anotada);
              }
            }
          } finally { respuesta.destroy(); anotada.destroy(); }
        }
      } finally { anotaciones.forEach(anotacion => anotacion.destroy()); }
      if (tachados) darRecursosALasFormas(doc, n);
      if (tachados) pagina.applyRedactions(false, m.PDFPage.REDACT_IMAGE_NONE,
        m.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, m.PDFPage.REDACT_TEXT_REMOVE);
      pagina.update();
      const lista = objeto.get('Annots');
      try {
        if (lista.isArray()) {
          for (let i = lista.length - 1; i >= 0; i--) {
            const anotada = lista.get(i);
            const tipo = anotada.get('Subtype');
            try { if (tipo.asName() === 'Popup') lista.delete(i); }
            finally { anotada.destroy(); tipo.destroy(); }
          }
        }
      } finally { lista.destroy(); }
    } finally { pagina.destroy(); objeto.destroy(); }
    if (rellenos && fuente) {
      const referencia = doc.addFont(fuente);
      try { estampar(m, doc, n, rellenos, { Font: { F: referencia } }); }
      finally { referencia.destroy(); }
    }
    fuente?.destroy();
    filtrarTextoInvisible(doc, n, { conservarRecortes: true });
  }
  const trailer = doc.getTrailer();
  trailer.delete('Info');
  sanearObjetos(trailer);
}

/**
 * Con la xref en un flujo, MuPDF 1.28.1 pierde en silencio lo que se cambie en el
 * trailer si es lo primero que se toca: quitar `Info` no lo quitaba. Un cambio
 * previo en otro objeto crea el trailer que se guardará: hay que pedirlo después.
 */
function prepararCabecera(doc: MuPDF.PDFDocument): void {
  const trailer = doc.getTrailer(), root = trailer.get('Root');
  try {
    root.put('CajaTemporal', 1);
    root.delete('CajaTemporal');
  } finally { root.destroy(); trailer.destroy(); }
}

/** Adaptador PDF. Las imágenes se procesan en su adaptador sin rasterizar JPEG. */
export async function metadatosPdf(m:typeof MuPDF,p:PeticionMotor,avance:(n:number,total:number)=>void):Promise<ResultadoMotor> {
  if(!p.archivos.length)throw new Error('Selecciona al menos un archivo.');
  const inspeccionar=p.slug.endsWith('/inspeccionar');
  const seleccion=p.opciones['seleccion']==null?null:objeto(p.opciones['seleccion']);
  const cambios=p.opciones['cambios']==null?{}:objeto(p.opciones['cambios']);
  const fondo=p.opciones['a_fondo']??false;
  if(typeof fondo!=='boolean')throw new Error('La opción de limpieza a fondo no es válida.');
  const resultado:ResultadoMotor={archivos:[]};
  const informes:unknown[]=[];
  for(const [i,entrada] of p.archivos.entries()) {
    const id=p.opciones.file_ids?.[i]??String(i);
    const doc=await abrirPdf(m,entrada);
    try {
      prepararCabecera(doc);
      const trailer=doc.getTrailer(),root=trailer.get('Root');
      try {
        if(inspeccionar) {
          const listado:Array<{clave:string;etiqueta:string;valor:string;texto:string;editable:boolean}>=campos.map(([clave,pdf,etiqueta])=>{
            const texto=legible((doc.getMetaData('info:'+pdf)??'').trim());
            return {clave,etiqueta,texto,valor:texto.length>120?texto.slice(0,119)+'…':texto,editable:true};
          });
          const xmp=root.get('Metadata');
          try {if(!xmp.isNull())listado.push({clave:'xmp',etiqueta:'Metadatos XMP',valor:'un bloque incrustado en el documento',texto:'',editable:false});}finally{xmp.destroy();}
          informes.push({id,archivo:entrada.name,campos:listado,ubicacion:false});
          continue;
        }
        const borrar=seleccion===null?null:seleccion[id]??[];
        if(borrar!==null&&(!Array.isArray(borrar)||!borrar.every(x=>typeof x==='string')))throw new Error('La selección de metadatos no es válida.');
        const nuevos=objeto(cambios[id]??{});
        for(const [clave,valor] of Object.entries(nuevos)) {
          if(!campos.some(c=>c[0]===clave)||typeof valor!=='string'||valor.length>500)throw new Error('El cambio de metadatos no es válido.');
          if(Array.isArray(borrar)&&borrar.includes(clave))throw new Error('No se puede borrar y cambiar el mismo dato.');
          fecha(clave,valor.trim());
        }
        if(fondo) limpiezaProfunda(m, doc);
        if(borrar===null) {trailer.delete('Info');root.delete('Metadata');}
        else {
          // Tras la limpieza a fondo ya no hay Info: no queda nada que borrar.
          const info=trailer.get('Info');
          try {if(info.isDictionary())for(const [clave,pdf] of campos)if(borrar.includes(clave))info.delete(pdf);}finally{info.destroy();}
          if(borrar.includes('xmp'))root.delete('Metadata');
        }
        for(const [clave,valor] of Object.entries(nuevos)) {
          const campo=campos.find(c=>c[0]===clave)!;
          doc.setMetaData('info:'+campo[1],fecha(clave,(valor as string).trim()));
        }
        const sinCambios=!fondo&&Array.isArray(borrar)&&borrar.length===0&&Object.keys(nuevos).length===0;
        resultado.archivos.push({name:base(entrada.name)+(fondo||borrar===null||(Array.isArray(borrar)&&borrar.length)?'-sin-metadatos.pdf':'-metadatos.pdf'),blob:sinCambios?entrada.blob:guardarPdf(doc,{clean:true,...(fondo?{garbage:2}:{})})});
      }finally{root.destroy();trailer.destroy();}
    }finally{doc.destroy();avance(i+1,p.archivos.length);}
  }
  if(inspeccionar)resultado.datos={metadatos:informes};
  return resultado;
}
