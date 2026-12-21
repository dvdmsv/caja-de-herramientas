import type * as MuPDF from 'mupdf';
import * as XLSX from 'xlsx';
import {abrirPdf,base} from './pdf';
import {estructuraPdf} from './estructura-pdf';
import { validarFormatoTablas } from './limites';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';

const MAXIMO_CIFRAS_EXCEL = 15;
const MINIMO_POSITIVO_EXCEL = 2.2250738585072014e-308;
const MAXIMO_EXCEL = 9.99999999999999e307;

export function importe(texto: string): number | string {
  const coincidencia = /^\s*(\()?\s*([-+])?\s*([€$£])?\s*(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+,\d+|\d+)\s*([€$£])?\s*(\))?\s*$/.exec(texto);
  if (!coincidencia) return texto;
  const [, abre, signo, moneda, numero, sufijo, cierra] = coincidencia;
  if (Boolean(abre) !== Boolean(cierra) || (!/[.,]/.test(numero) && !moneda && !sufijo)) return texto;
  const cantidad = numero.replaceAll('.', '').replace(',', '.');
  const cifras = cantidad.replace('.', '').replace(/^0+|0+$/g, '');
  if (cifras.length > MAXIMO_CIFRAS_EXCEL) return texto;
  const valor = Number(cantidad);
  if (cifras && (valor < MINIMO_POSITIVO_EXCEL || valor > MAXIMO_EXCEL)) return texto;
  return abre || signo === '-' ? -valor : valor;
}

function tablaMarkdown(filas: string[][]): string {
  const columnas = Math.max(...filas.map(fila => fila.length));
  const linea = (fila: string[]) => '| ' + Array.from({ length: columnas }, (_, i) => fila[i] ?? '').join(' | ') + ' |';
  const texto = (celda: string) => celda.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_{}\[\]()#+.!|>~\-]/g, '\\$&');
  const [cabeceras, ...celdas] = filas.map(fila => fila.map(texto));
  return [linea(cabeceras), linea(Array(columnas).fill('---')), ...celdas.map(linea)].join('\n');
}

export async function extraerTablas(m:typeof MuPDF,p:PeticionMotor,avance:(n:number,total:number)=>void):Promise<ResultadoMotor> {
  const [entrada] = p.archivos;
  if (!entrada) throw new ErrorMotor(400, 'Selecciona un PDF.');
  const inspeccionar = p.slug.endsWith('/inspeccionar');
  const formato = inspeccionar ? undefined : validarFormatoTablas(p.opciones['formato']);
  if (!/\.pdf$/i.test(entrada.name)) throw new ErrorMotor(400, `"${entrada.name}" no es un PDF.`);
  const doc = await abrirPdf(m, entrada);
  try {
    const tablas=estructuraPdf(m,doc,false,avance).flatMap(p=>p.tablas);
    if(inspeccionar)return {archivos:[],datos:{total:tablas.length,tablas:tablas.map(t=>({pagina:t.pagina,filas:t.filas.length,columnas:Math.max(...t.filas.map(f=>f.length))}))}};
    if (!tablas.length) throw new ErrorMotor(422,
      'No se ha encontrado ninguna tabla dibujada en este PDF. Si sus tablas están alineadas sólo con espacios, '
      + 'no se pueden distinguir del texto corriente. Y si es un escaneado, pásalo antes por "PDF con OCR".');
    const nombre = base(entrada.name);
    if(formato==='csv')return {archivos:tablas.map((t,i)=>({
      name:`${nombre}-pagina-${t.pagina}-tabla-${String(i+1).padStart(String(tablas.length).length,'0')}.csv`,
      blob:new Blob(['\uFEFF'+t.filas.map(f=>f.map(c=>/[;"\r\n]/.test(c)?'"'+c.replace(/"/g,'""')+'"':c).join(';')).join('\r\n')+'\r\n'],{type:'text/csv;charset=utf-8'}),
    }))};
    if(formato==='json')return {archivos:[{name:nombre+'-tablas.json',blob:new Blob([JSON.stringify({tablas:tablas.map((t,i)=>({pagina:t.pagina,indice:i+1,filas:t.filas.map(f=>f.map(importe))}))},null,2)+'\n'],{type:'application/json'})}]};
    if(formato==='markdown')return {archivos:[{name:nombre+'-tablas.md',blob:new Blob([tablas.map((t,i)=>`## Tabla ${i+1} · Página ${t.pagina}\n\n${tablaMarkdown(t.filas)}`).join('\n\n')+'\n'],{type:'text/markdown'})}]};
    const libro=XLSX.utils.book_new();
    const porPagina = new Map<number, number>();
    for (const { pagina } of tablas) porPagina.set(pagina, (porPagina.get(pagina) ?? 0) + 1);
    for(const [i,t] of tablas.entries()) {
      const hoja=XLSX.utils.aoa_to_sheet(t.filas.map(f=>f.map(importe)));
      const nombre = porPagina.get(t.pagina) === 1 ? `Página ${t.pagina}` : `Página ${t.pagina} · ${i + 1}`;
      XLSX.utils.book_append_sheet(libro, hoja, nombre);
    }
    const datos=XLSX.write(libro,{type:'array',bookType:'xlsx',compression:true}) as ArrayBuffer;
    return {archivos:[{name:nombre+'-tablas.xlsx',blob:new Blob([datos],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})}]};
  }finally{doc.destroy();}
}
