import {it,expect,vi} from 'vitest';
import {convertirGrises,type PuenteGhostscript} from '../../src/app/core/local/ghostscript';

function puente(salida=new Uint8Array([37,80,68,70,45])) {
  const entrada:Uint8Array[]=[];
  const p:PuenteGhostscript={
    crear:vi.fn(async()=>({id:'trabajo'})),
    escribir:vi.fn(async({data})=>{entrada.push(Uint8Array.from(atob(data),c=>c.charCodeAt(0)));}),
    grises:vi.fn(async()=>({size:salida.length})),
    leer:vi.fn(async({offset})=>({data:btoa(String.fromCharCode(...salida.subarray(offset,offset+4096)))})),
    liberar:vi.fn(async()=>{}),
  };
  return {p,entrada};
}
it('transfiere por bloques y recupera todos los bytes del resultado',async()=>{
  const bytes=Uint8Array.from({length:700000},(_,i)=>i%251),{p,entrada}=puente(bytes);
  const informar = vi.fn();
  const result=await convertirGrises([{name:'Plano.PDF',blob:new Blob([bytes])}],new AbortController().signal,informar,p);
  expect(entrada.map(x=>x.length)).toEqual([524288,175712]);
  expect(new Uint8Array(await new Blob(entrada).arrayBuffer())).toEqual(bytes);
  expect(new Uint8Array(await result[0].blob.arrayBuffer())).toEqual(bytes);
  expect(result[0].name).toBe('Plano-grises.pdf');expect(p.liberar).toHaveBeenCalledWith({id:'trabajo'});
  const llamadas = informar.mock.calls;
  expect(llamadas.slice(0, 5)).toEqual([
    ['entrada', 1, 0, 2], ['entrada', 1, 1, 2], ['entrada', 1, 2, 2],
    ['motor', 1, undefined, undefined], ['salida', 1, 0, 2],
  ]);
  expect(llamadas.slice(-2)).toEqual([['salida', 1, 2, 2], ['limpieza', 1, undefined, undefined]]);
});
it('cancela una conversión en curso y libera los temporales',async()=>{
  const {p}=puente(),c=new AbortController();
  p.grises=vi.fn(async()=>{c.abort();return {size:5};});
  await expect(convertirGrises([{name:'a.pdf',blob:new Blob(['%PDF-'])}],c.signal,()=>{},p)).rejects.toThrow('cancelada');
  expect(p.liberar).toHaveBeenCalledOnce();expect(p.leer).not.toHaveBeenCalled();
});
it('permite cancelar durante la transferencia de entrada o de salida y sólo libera una vez', async () => {
  const entradas = [{ name: 'a.pdf', blob: new Blob(['%PDF-']) }];
  const preparar = new AbortController();
  const { p: entrada } = puente();
  entrada.escribir = vi.fn(async () => { preparar.abort(); });
  await expect(convertirGrises(entradas, preparar.signal, () => {}, entrada)).rejects.toThrow('cancelada');
  expect(entrada.grises).not.toHaveBeenCalled();
  expect(entrada.liberar).toHaveBeenCalledOnce();

  const recoger = new AbortController();
  const { p: salida } = puente();
  salida.leer = vi.fn(async () => {
    recoger.abort();
    return { data: btoa('%PDF-') };
  });
  await expect(convertirGrises(entradas, recoger.signal, () => {}, salida)).rejects.toThrow('cancelada');
  expect(salida.leer).toHaveBeenCalledOnce();
  expect(salida.liberar).toHaveBeenCalledOnce();
});
it('no devuelve un lote parcial si falla un archivo y siempre libera',async()=>{
  const {p}=puente();p.grises=vi.fn().mockResolvedValueOnce({size:5}).mockRejectedValueOnce(new Error('PDF dañado'));
  await expect(convertirGrises(['a','b'].map(n=>({name:n+'.pdf',blob:new Blob(['%PDF-'])})),new AbortController().signal,()=>{},p)).rejects.toThrow('dañado');
  expect(p.liberar).toHaveBeenCalledTimes(2);
});
it('rechaza tamaños de salida inválidos y lecturas truncadas',async()=>{
  const {p}=puente(),e=[{name:'a.pdf',blob:new Blob(['%PDF-'])}];
  p.grises=async()=>({size:251*1024*1024});
  await expect(convertirGrises(e,new AbortController().signal,()=>{},p)).rejects.toThrow('250 MB');
  p.grises=async()=>({size:5});p.leer=async()=>({data:''});
  await expect(convertirGrises(e,new AbortController().signal,()=>{},p)).rejects.toThrow('completo');
});
it('valida el lote antes de crear archivos nativos',async()=>{
  const {p}=puente();
  await expect(convertirGrises([{name:'a.txt',blob:new Blob(['texto'])}],new AbortController().signal,()=>{},p)).rejects.toThrow('PDF');
  expect(p.crear).not.toHaveBeenCalled();
});
it('pide reconstrucción por el puente sin linearizar y conserva el nombre de entrada', async () => {
  const { p } = puente();
  p.linearizar = vi.fn();
  p.reconstruir = vi.fn(async () => ({ size: 5 }));
  const [reparado] = await convertirGrises([{ name: 'entrada.pdf', blob: new Blob(['%PDF-']) }],
    new AbortController().signal, () => {}, p, 'reconstruir');
  expect(p.linearizar).not.toHaveBeenCalled();
  expect(p.reconstruir).toHaveBeenCalledWith({ id: 'trabajo' });
  expect(p.liberar).toHaveBeenCalledWith({ id: 'trabajo' });
  expect(reparado.name).toBe('entrada.pdf');
  expect(await reparado.blob.text()).toBe('%PDF-');
});
