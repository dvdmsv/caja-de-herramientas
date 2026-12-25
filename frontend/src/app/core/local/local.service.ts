import { causaInterna, puntosDe, type Causa } from '../informe-fallos';
import { Injectable } from '@angular/core';
import { HttpErrorResponse, HttpRequest } from '@angular/common/http';
import { AlmacenLocal, metadatos } from './almacen';
import { HERRAMIENTAS_LOCALES, MAXIMO_PIXELES_IMAGEN, OPERACIONES_DE_IMAGEN, PASOS_COMPRESION_PDF } from './catalogo';
import type { EstadoTrabajo } from '../../shared/progreso';
import type { OperacionPdfNativa } from './ghostscript';
import { CLAVES_FIRMA, firmasDe } from './firmas';
import { DecodificacionHeicNoDisponible, ErrorMotor, type EntradaMotor, type HeicDecodificado, type IndiceHeic,
  type EstilosHtmlConsultados, type HtmlImpreso, type OpcionesMotor, type PeticionMotor, type ResultadoMotor, type SvgRasterizado,
  type SvgVectorizado } from './tipos';
import { validarFormatoTablas, validarLoteImagenPdf } from './limites';
import { Turno } from './turno';
import { FORMATOS_CONVERSION } from './formatos-imagen';
import { esRetencionTrabajo, plazoEnSegundos } from '../retencion-trabajo';
import { SesionTrabajoLocal } from './sesion-trabajo';
import { CABECERA_ENTRADA_LOTE, CABECERA_SEGUIMIENTO, esFinDeTrabajo, idDeSeguimiento, loteReanudable,
  type LoteReanudable } from '../historial-trabajos';
import { base64, type FaseNativa, type InformarFaseNativa } from './transferencia-nativa';
import { CARPETAS_DE_ENTRADA_ANDROID } from '../origen-http';
import { fechaDeFirma } from './fecha-de-firma';

function trabajoCancelado(): HttpErrorResponse {
  return new HttpErrorResponse({ status: 409, error: { error: 'Operación cancelada.' } });
}

interface TrabajoLocal {
  id: string;
  control: AbortController;
  estado: EstadoTrabajo;
}

type InformarTrabajo = (etapa: string, hechos?: number, total?: number, unidad?: EstadoTrabajo['unidad']) => void;

const ETAPAS_PDF: Record<OperacionPdfNativa, string> = {
  grises: 'Convirtiendo a escala de grises',
  linearizar: 'Optimizando PDF para web',
  reconstruir: 'Reconstruyendo PDF',
  pdfa1: 'Convirtiendo a PDF/A',
  pdfa2: 'Convirtiendo a PDF/A',
};

function faseDeTransferencia(informar: InformarTrabajo, motor: string, orden = ''): InformarFaseNativa {
  const etapas = {
    entrada: 'Preparando el archivo',
    motor,
    salida: 'Recibiendo el resultado',
    limpieza: 'Limpiando archivos temporales',
  };
  return (fase, hechos, total) => informar(etapas[fase] + orden, hechos, total, total ? 'bloques' : undefined);
}

function posicion(actual: number, total: number): string {
  return total > 1 ? ` · Archivo ${actual} de ${total}` : '';
}

@Injectable({ providedIn: 'root' })
export class LocalService {
  private readonly almacen = new AlmacenLocal();
  private readonly retencion = new SesionTrabajoLocal(this.almacen);

  private readonly turno = new Turno();
  private readonly trabajos = new Set<TrabajoLocal>();
  private sesion = new AbortController();
  private vaciado?: Promise<void>;
  private vistaMarkdown?: { worker: Worker; temporizador: ReturnType<typeof setTimeout> };

  /**
   * Lo que pone a trabajar un motor espera su turno (`turno.ts`). El progreso,
   * la cancelación, la sesión y los archivos no: tienen que contestar justo
   * mientras otro trabaja.
   */
  async atender(req: HttpRequest<unknown>, signal: AbortSignal): Promise<unknown> {
    const ruta = req.url.split('?')[0];
    if (ruta === '/api/session' && req.method === 'DELETE') {
      this.vaciado ??= this.vaciarSesion().finally(() => {
        this.sesion = new AbortController();
        this.vaciado = undefined;
      });
      await this.vaciado;
      return {};
    }
    if (this.vaciado) {
      await this.vaciado;
      if (signal.aborted) throw trabajoCancelado();
    }
    if (ruta === '/api/session/uso') {
      const { usado, limites, caduca, retencion } = await this.retencion.consultar();
      return { usado, tope: limites.espacio, archivo_maximo: limites.archivo, imagen_maxima: MAXIMO_PIXELES_IMAGEN,
        caduca, retencion, plazo: plazoEnSegundos(retencion), al_cerrar: retencion === 'al_reiniciar' };
    }
    if (ruta === '/api/session/limites' && req.method === 'POST') {
      await this.almacen.cambiarLimites(req.body);
      return {};
    }
    if (ruta === '/api/session/keepalive') {
      await this.retencion.consultar(true);
      return {};
    }
    if (ruta === '/api/session/retencion' && req.method === 'POST') {
      const plazo = (req.body as { retencion?: unknown } | null)?.retencion;
      if (!esRetencionTrabajo(plazo)) throw new ErrorMotor(422, 'Elige un plazo de conservación válido.');
      await this.retencion.consultar(true, plazo);
      return {};
    }
    signal = AbortSignal.any([signal, this.sesion.signal]);
    if (ruta === '/api/session/trabajos' && req.method === 'GET') {
      await this.retencion.consultar();
      return { trabajos: await this.almacen.recuperarTrabajos() };
    }
    const seguimiento = /^\/api\/session\/trabajos\/([0-9a-f]{32})$/.exec(ruta);
    if (seguimiento) return this.gestionarSeguimiento(seguimiento[1], req, signal);
    const usaMotor = ruta === '/api/files/zip' || (ruta.startsWith('/api/tools/') && !ruta.endsWith('/formatos'))
      || /^\/api\/files\/[0-9a-f]{32}\/paginas$/.test(ruta);
    if (usaMotor) return this.trabajoDeMotor(req, signal);
    if (ruta === '/api/files' || ruta.startsWith('/api/files/')) {
      return this.retencion.ejecutar(() => {
        if (signal.aborted) throw trabajoCancelado();
        return this.resolver(req, signal);
      });
    }
    return this.resolver(req, signal);
  }

  private async vaciarSesion(): Promise<void> {
    this.sesion.abort();
    this.cerrarVistaMarkdown();
    // Los motores nativos retiran sus temporales antes de soltar el turno.
    await this.turno.esperar();
    await this.almacen.eliminar();
    await this.retencion.consultar();
  }

  private async gestionarSeguimiento(id: string, req: HttpRequest<unknown>, signal: AbortSignal): Promise<unknown> {
    const datos = req.body as { herramienta?: unknown; estado?: unknown; reanudacion?: Partial<LoteReanudable> } | null;
    switch (req.method) {
      case 'PUT': {
        const herramienta = datos?.herramienta;
        if (typeof herramienta !== 'string' || !herramienta.trim() || herramienta.length > 120) {
          throw new ErrorMotor(400, 'Nombre de herramienta no válido.');
        }
        const plan = datos?.reanudacion;
        const reanudacion = plan && loteReanudable(plan.slug, plan.opciones, plan.pendientes);
        if (plan && !reanudacion) throw new ErrorMotor(400, 'El lote no se puede conservar para reanudar.');
        await this.retencion.ejecutar(() => this.almacen.iniciarTrabajo(id, herramienta, signal, reanudacion));
        break;
      }
      case 'PATCH':
        if (!esFinDeTrabajo(datos?.estado)) throw new ErrorMotor(400, 'Estado de seguimiento no válido.');
        await this.almacen.terminarTrabajo(id, datos.estado);
        break;
      case 'DELETE':
        await this.almacen.quitarTrabajo(id);
        break;
      default:
        throw new ErrorMotor(404, 'Ese seguimiento no está disponible.');
    }
    return {};
  }

  private async trabajoDeMotor(req: HttpRequest<unknown>, signal: AbortSignal): Promise<unknown> {
    // El mismo trabajo puede pasar por varios motores antes de guardar sus resultados.
    const trabajo: TrabajoLocal = {
      id: req.headers.get('X-Trabajo-Id') ?? '', control: new AbortController(),
      estado: { modo: 'pasos', etapa: 'Esperando turno', desde: Date.now() / 1000, cancelable: true },
    };
    if (trabajo.id) this.trabajos.add(trabajo);
    const operacion = AbortSignal.any([signal, trabajo.control.signal]);
    try {
      return await this.retencion.ejecutar(() => this.turno.ejecutar(operacion, () => {
        const ruta = req.url.split('?')[0];
        if (ruta !== '/api/tools/visor-markdown/previsualizar' && ruta !== '/api/tools/markdown-a-pdf') {
          this.cerrarVistaMarkdown();
        }
        trabajo.estado = { ...trabajo.estado, etapa: 'Preparando archivos', desde: Date.now() / 1000 };
        return this.resolver(req, operacion, trabajo);
      }, trabajoCancelado));
    } catch (error) {
      if (operacion.aborted) throw trabajoCancelado();
      throw error;
    } finally {
      this.trabajos.delete(trabajo);
    }
  }

  private async resolver(req: HttpRequest<unknown>, signal: AbortSignal, enCurso?: TrabajoLocal): Promise<unknown> {
    const ruta = req.url.split('?')[0];
    const o = (req.body ?? {}) as OpcionesMotor;
    const seguimiento = idDeSeguimiento(req.headers.get(CABECERA_SEGUIMIENTO));
    const entrada = req.headers.get(CABECERA_ENTRADA_LOTE);
    const paso = entrada === null ? undefined : { entrada, slug: ruta.replace('/api/tools/', '') };
    if (paso && (!seguimiento || !idDeSeguimiento(entrada) || !ruta.startsWith('/api/tools/') || req.method !== 'POST'
        || !Array.isArray(o.file_ids) || o.file_ids.length !== 1 || o.file_ids[0] !== entrada)) {
      throw new ErrorMotor(400, 'La entrada de este lote no es válida.');
    }
    if (ruta.startsWith('/api/progreso/')) {
      const id = ruta.split('/')[3];
      if (ruta.endsWith('/cancelar')) {
        for (const pendiente of this.trabajos) {
          if (pendiente.id === id) pendiente.control.abort();
        }
        return {};
      }
      return { estado: [...this.trabajos].find(item => item.id === id)?.estado ?? null };
    }
    const informar: InformarTrabajo = (etapa, hechos, total, unidad) => {
      if (!enCurso || signal.aborted) return;
      const { desde } = enCurso.estado;
      enCurso.estado = { modo: 'pasos', etapa, desde: enCurso.estado.etapa === etapa ? desde : Date.now() / 1000,
        cancelable: true, hechos, total, unidad };
    };
    const procesar = (peticion: PeticionMotor, etapa?: string) => this.procesar(peticion, signal, informar, etapa);
    const guardar = async (resultados: EntradaMotor[]) => {
      informar('Guardando resultados');
      const documentos = Array.isArray(o.file_ids) ? o.file_ids.filter(id => typeof id === 'string') : [];
      return (await this.almacen.guardar(resultados, true, signal, seguimiento, paso, documentos)).map(metadatos);
    };
    if (ruta === '/api/files' && req.body instanceof FormData) {
      const entradas = req.body.getAll('files').filter((a): a is File => a instanceof File);
      if (!entradas.length) throw new Error('Elige al menos un archivo.');
      const carpetas = req.context.get(CARPETAS_DE_ENTRADA_ANDROID);
      const { archivos, rechazados } = await this.almacen.subir(entradas.map((a, i) => ({
        name: a.name, blob: a, idCarpetaOriginal: carpetas[i],
      })), signal, seguimiento);
      if (!archivos.length && rechazados.length) throw new ErrorMotor(rechazados[0].status, rechazados[0].error);
      return { files: archivos.map(metadatos), ...(rechazados.length ? { rechazados } : {}) };
    }
    const archivo = /^\/api\/files\/([0-9a-f]{32})(?:\/(download|paginas))?$/.exec(ruta);
    if (archivo) {
      const [, id, accion] = archivo;
      if (req.method === 'DELETE') { await this.almacen.eliminar(id); return {}; }
      if (req.method === 'PATCH') return metadatos(await this.almacen.renombrar(id, String(o['name'] ?? '')));
      const entrada = await this.almacen.leer(id);
      if (accion === 'download') return entrada.blob;
      if (accion === 'paginas') {
        if (entrada.blob.type.startsWith('image/') || esHeic(entrada)) return { paginas: 1 };
        const resultado = await procesar({ slug: 'paginas', archivos: [entrada], opciones: {} }, 'Contando páginas');
        return JSON.parse(await resultado.archivos[0].blob.text());
      }
    }
    if (/^\/api\/tools\/[^/]+\/formatos$/.test(ruta)) {
      if (ruta === '/api/tools/convertir-imagen/formatos' || ruta === '/api/tools/pdf-a-imagen/formatos') {
        const formatos = ruta.includes('pdf-a-imagen') ? FORMATOS_CONVERSION.filter(f => f.id !== 'PDF') : FORMATOS_CONVERSION;
        return { formatos: formatos.map(({ id, nombre, extension, calidad }) => ({ id, nombre, extension, calidad })) };
      }
      return { formatos: [
        { id: 'JPEG', nombre: 'JPG', extension: '.jpg', calidad: true },
        { id: 'PNG', nombre: 'PNG', extension: '.png', calidad: false },
        { id: 'WEBP', nombre: 'WebP', extension: '.webp', calidad: true },
      ] };
    }
    if (req.method === 'POST' && ['/api/tools/marca-de-tiempo/previsualizar', '/api/tools/numerar-paginas/previsualizar', '/api/tools/efecto-escaner/previsualizar', '/api/tools/marca-de-agua/previsualizar'].includes(ruta)) {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new Error('Selecciona un PDF.');
      const entrada = await this.almacen.leer(o.file_ids[0]);
      const resultado = await procesar({ slug: ruta.replace('/api/tools/', ''), archivos: [entrada], opciones: o,
        recursos: await this.recursos(o, signal) }, 'Preparando vista previa');
      return resultado.archivos[0].blob;
    }
    if (req.method === 'POST' && ruta === '/api/tools/editar-imagen/previsualizar') {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new ErrorMotor(400, 'Selecciona una imagen.');
      const entrada = await this.almacen.leer(o.file_ids[0]);
      const resultado = await procesar({ slug: 'editar-imagen/previsualizar', archivos: [entrada], opciones: {} },
        'Preparando vista previa');
      return { ...resultado.datos, imagen: await base64(resultado.archivos[0].blob) };
    }
    if (req.method === 'POST' && ruta === '/api/tools/leer-codigo/inspeccionar') {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new Error('Selecciona una imagen o un PDF.');
      const archivos = await Promise.all(o.file_ids.map(id => this.almacen.leer(id)));
      const resultado = await procesar({ slug: 'leer-codigo/inspeccionar', archivos, opciones: o }, 'Buscando códigos');
      return resultado.datos;
    }
    if (req.method === 'POST' && ruta === '/api/tools/documento-a-pdf') {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new ErrorMotor(400, 'Selecciona al menos un documento.');
      if (o.file_ids.some(id => typeof id !== 'string')) throw new ErrorMotor(400, 'La lista de archivos no es válida.');
      const entradas = await Promise.all(o.file_ids.map(id => this.almacen.leer(id)));
      const noAdmitido = entradas.find(entrada => !/\.(docx?|odt|rtf|txt|xlsx?|ods|pptx?|odp)$/i.test(entrada.name));
      if (noAdmitido) {
        throw new ErrorMotor(400, `"${noAdmitido.name}" no es un documento de oficina.`);
      }
      const { operarFirma } = await import('./firmas-digitales');
      const archivos: EntradaMotor[] = [];
      for (const [indice, entrada] of entradas.entries()) {
        const avance = faseDeTransferencia(informar, 'Convirtiendo documento Office', posicion(indice + 1, entradas.length));
        try {
          const { archivo } = await operarFirma(entrada, 'office', {}, signal, undefined, avance);
          if (!archivo) throw new Error('Office no ha generado un PDF válido.');
          archivos.push(archivo);
        } catch (error) {
          signal.throwIfAborted();
          const detalle = error instanceof Error ? ` ${error.message}` : '';
          throw new ErrorMotor(error instanceof ErrorMotor ? error.estado : 422,
            `No se ha podido convertir "${entrada.name}".${detalle}`, error);
        }
      }
      return { files: await guardar(archivos) };
    }
    if(req.method==='POST'&&['/api/tools/limpiar-metadatos','/api/tools/limpiar-metadatos/inspeccionar'].includes(ruta)) {
      if(!Array.isArray(o.file_ids)||!o.file_ids.length)throw new Error('Selecciona al menos un archivo.');
      const inspeccionar=ruta.endsWith('/inspeccionar'),seleccion=o['seleccion'],cambios=o['cambios'];
      for(const value of [seleccion,cambios])if(value!==undefined&&value!==null&&(typeof value!=='object'||Array.isArray(value)))throw new Error('Los ajustes de metadatos no son válidos.');
      const archivos:EntradaMotor[]=[],informes:unknown[]=[];
      for(const [indice, id] of o.file_ids.entries()) {
        if(signal.aborted)throw new Error('Operación cancelada.');
        const entrada=await this.almacen.leer(id);
        const orden = posicion(indice + 1, o.file_ids.length);
        const etapa = (inspeccionar ? 'Leyendo metadatos' : 'Editando metadatos') + orden;
        const bmp = /\.bmp$/i.test(entrada.name);
        const tiff = /\.tiff?$/i.test(entrada.name);
        if (bmp || tiff || /\.pdf$/i.test(entrada.name)) {
          const motor = bmp ? 'metadatos-bmp' : tiff ? 'metadatos-tiff' : 'limpiar-metadatos';
          const result = await procesar({
            slug: inspeccionar ? `${motor}/inspeccionar` : motor, archivos: [entrada], opciones: { ...o, file_ids: [id] },
          }, etapa);
          archivos.push(...result.archivos);
          if(inspeccionar)informes.push(...result.datos!['metadatos'] as unknown[]);
        } else {
          const selected=seleccion==null?null:(seleccion as Record<string,unknown>)[id]??[],edited=cambios==null?{}:(cambios as Record<string,unknown>)[id]??{};
          if((selected!==null&&(!Array.isArray(selected)||!selected.every(v=>typeof v==='string')))||!edited||typeof edited!=='object'||Array.isArray(edited))throw new Error('Los ajustes de metadatos no son válidos.');
          for(const [key,value] of Object.entries(edited))if(typeof value!=='string'||value.length>500||(Array.isArray(selected)&&selected.includes(key)))throw new Error('El cambio de metadatos no es válido.');
          const heic = esHeic(entrada);
          const borrar = selected === null || selected.length > 0;
          const sufijo = borrar || o['a_fondo'] === true ? '-sin-metadatos' : '-metadatos';
          if (heic && !inspeccionar && !borrar && !Object.keys(edited).length) {
            archivos.push({ ...entrada, name: entrada.name.replace(/(\.[^.]+)$/, `${sufijo}$1`) });
            continue;
          }
          const { operarFirma } = await import('./firmas-digitales');
          const avance = faseDeTransferencia(informar, inspeccionar ? 'Leyendo metadatos' : 'Editando metadatos', orden);
          const cambiosNormalizados = Object.fromEntries(Object.entries(edited)
            .map(([clave, valor]) => [clave, (valor as string).trim()]));
          const heicAPng = heic && !inspeccionar;
          // Exiv2 no ve estos bloques: se quitan antes y él hace el resto.
          const { metadatosAparte } = await import('./metadatos-aparte');
          const aparte = await metadatosAparte(entrada.name);
          const eleccion = selected as string[] | null;
          const fuente = aparte && !inspeccionar ? { ...entrada, blob: await aparte.quitar(entrada.blob, eleccion) } : entrada;
          const pendientes = aparte ? eleccion?.filter(clave => clave !== aparte.clave) ?? null : selected;
          if (aparte && !inspeccionar && pendientes?.length === 0 && !Object.keys(edited).length) {
            archivos.push({ ...fuente, name: entrada.name.replace(/(\.[^.]+)$/, `${sufijo}$1`) });
            continue;
          }
          const result = await operarFirma(fuente, 'metadatos', {
            inspeccionar, seleccion: pendientes, cambios: cambiosNormalizados, heic_a_png: heicAPng,
          }, signal, undefined, avance);
          if (inspeccionar) {
            const campos = (result.metadatos?.campos ?? []) as { clave: string }[];
            const deTexto = aparte ? await aparte.campos(entrada.blob) : [];
            informes.push({ id, archivo: entrada.name, ...result.metadatos,
              campos: [...campos, ...deTexto.filter(t => !campos.some(c => c.clave === t.clave))] });
          }
          else if (result.archivo) {
            const extension = heicAPng ? '.png' : '$1';
            result.archivo.name = entrada.name.replace(/(\.[^.]+)$/, sufijo + extension);
            if (aparte?.rematar) result.archivo.blob = await aparte.rematar(fuente.blob, result.archivo.blob);
            archivos.push(result.archivo);
          }
          signal.throwIfAborted();
        }
      }
      if(signal.aborted)throw new Error('Operación cancelada.');
      return inspeccionar ? { metadatos: informes } : { files: await guardar(archivos) };
    }
    if (req.method === 'POST' && ['/api/tools/firmar-certificado/certificado', '/api/tools/firmar-certificado/apariencia'].includes(ruta)) {
      const { FirmasAndroid } = await import('./firmas-digitales');
      informar('Leyendo certificado');
      signal.throwIfAborted();
      const datos = await FirmasAndroid.certificado(o);
      signal.throwIfAborted();
      if (ruta.endsWith('/certificado')) return datos;
      const resultado = await procesar({ slug: 'firmar-certificado/apariencia', archivos: [],
        opciones: { ...o, datos_certificado: datos }, recursos: await this.recursos(o, signal) }, 'Preparando sello visible');
      return resultado.archivos[0].blob;
    }
    if(req.method==='POST'&&(ruta==='/api/tools/comprobar-firmas/inspeccionar'||ruta==='/api/tools/firmar-certificado'||(ruta==='/api/tools/marca-de-tiempo'&&(o['modo']??'criptografico')==='criptografico'))) {
      if(!Array.isArray(o.file_ids)||!o.file_ids.length)throw new Error('Selecciona un PDF.');
      const modo=ruta.includes('comprobar-firmas')?'inspeccionar':ruta.includes('marca-de-tiempo')?'tiempo':'firmar';
      if(modo!=='inspeccionar'&&o.file_ids.length!==1)throw new Error('Selecciona un solo PDF por operación.');
      const entradas=await Promise.all(o.file_ids.map(id=>this.almacen.leer(id)));
      const { FirmasAndroid, operarFirma } = await import('./firmas-digitales');
      let opciones=o;
      if(modo==='firmar') {
        informar('Leyendo certificado');
        signal.throwIfAborted();
        const datos=await FirmasAndroid.certificado(o);
        signal.throwIfAborted();
        const preparado = await procesar({ slug: 'firmar-certificado/preparar', archivos: [entradas[0]],
          opciones: { ...o, datos_certificado: datos, fecha_firma: fechaDeFirma(new Date()) },
          recursos: await this.recursos(o, signal) }, 'Preparando firma');
        opciones={...o,...preparado.datos,apariencia:preparado.archivos.length?await base64(preparado.archivos[0].blob):''};
      }
      const etapa = modo === 'inspeccionar' ? 'Comprobando firmas' : modo === 'tiempo' ? 'Solicitando sello de tiempo' : 'Firmando PDF';
      const informes: unknown[] = [], archivos: EntradaMotor[] = [];
      for (const [indice, entrada] of entradas.entries()) {
        const avance = faseDeTransferencia(informar, etapa, posicion(indice + 1, entradas.length));
        const resultado = await operarFirma(entrada, modo, opciones, signal, undefined, avance);
        if (modo === 'inspeccionar') informes.push({ id: o.file_ids[indice], archivo: entrada.name, firmas: resultado.firmas });
        else if (resultado.archivo) archivos.push(resultado.archivo);
      }
      signal.throwIfAborted();
      return modo === 'inspeccionar' ? { informes } : { files: await guardar(archivos) };
    }
    if (req.method === 'POST' && ruta === '/api/tools/pdf-a-pdfa') {
      if(!Array.isArray(o.file_ids)||!o.file_ids.length)throw new Error('Selecciona al menos un PDF.');
      const perfil=o['perfil']??'2b',conOcr=o['ocr']??false,idioma=o['idioma']??'spa+eng';
      if(!['1b','2b'].includes(String(perfil))||typeof conOcr!=='boolean'||!['spa','eng','spa+eng'].includes(String(idioma)))throw new Error('Las opciones de PDF/A no son válidas.');
      let entradas:EntradaMotor[]=await Promise.all(o.file_ids.map(id=>this.almacen.leer(id)));
      await procesar({ slug: 'pdf-a-pdfa/validar', archivos: entradas, opciones: {} }, 'Validando archivos PDF');
      if(conOcr) {
        const reconocidas:EntradaMotor[]=[];
        for(const entrada of entradas) {
          const resultado = await procesar({ slug: 'ocr-pdf', archivos: [entrada], opciones: { idioma, rehacer: false } },
            'Reconociendo texto' + posicion(reconocidas.length + 1, entradas.length));
          reconocidas.push({...resultado.archivos[0],name:entrada.name});
        }
        entradas=reconocidas;
      }
      const archivos = await this.convertirNativo(entradas, signal, informar, perfil === '1b' ? 'pdfa1' : 'pdfa2');
      const recursos = Object.fromEntries(entradas.map((entrada, n) => [String(n), entrada]));
      if(perfil==='1b') {
        const restaurado = await procesar({ slug: 'pdf-a-pdfa/restaurar-texto', archivos, opciones: {}, recursos }, 'Restaurando capa de texto');
        const modificados = restaurado.datos?.['modificados'];
        if (Array.isArray(modificados) && modificados.length) {
          const capaRestaurada = modificados.map(i => ({ name: entradas[i].name, blob: restaurado.archivos[i].blob }));
          const convertidos = await this.convertirNativo(capaRestaurada, signal, informar, 'pdfa1');
          modificados.forEach((indice, n) => { archivos[indice] = convertidos[n]; });
        }
      }
      const verificado = await procesar({ slug: 'pdf-a-pdfa/verificar', archivos, opciones: { perfil }, recursos }, 'Conservando enlaces y verificando PDF/A');
      return { files: await guardar(verificado.archivos) };
    }
    if (req.method === 'POST' && ruta === '/api/tools/pdf-a-grises') {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new ErrorMotor(400, 'Selecciona al menos un PDF.');
      if (o.file_ids.some(id => typeof id !== 'string')) throw new ErrorMotor(400, 'La lista de archivos no es válida.');
      const entradas = await Promise.all(o.file_ids.map(id => this.almacen.leer(id)));
      await procesar({ slug: 'pdf-a-grises/validar', archivos: entradas, opciones: {} }, 'Validando archivos PDF');
      const archivos: EntradaMotor[] = [];
      for (const [indice, original] of entradas.entries()) {
        const orden = posicion(indice + 1, entradas.length);
        const avance: InformarTrabajo = (etapa, hechos, total, unidad) => informar(etapa + orden, hechos, total, unidad);
        const preparado = await procesar({ slug: 'pdf-a-grises/preparar', archivos: [original], opciones: {} }, 'Preparando anotaciones' + orden);
        const convertidos = await this.convertirNativo(preparado.archivos, signal, avance, 'grises');
        const resultado = await procesar({ slug: 'pdf-a-grises/reintegrar', archivos: convertidos, opciones: {},
          recursos: { original } }, 'Restaurando la estructura del PDF' + orden);
        archivos.push(...resultado.archivos);
      }
      return { files: await guardar(archivos) };
    }
    if (req.method === 'POST' && ruta === '/api/tools/crear-certificado') {
      const { crearCertificadoAndroid } = await import('./android');
      informar('Generando certificado');
      signal.throwIfAborted();
      const archivos = await crearCertificadoAndroid(o);
      signal.throwIfAborted();
      return { files: await guardar(archivos) };
    }
    if (req.method === 'POST' && ruta === '/api/tools/firmar/previsualizar') {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new Error('Selecciona una imagen.');
      const entrada = await this.almacen.leer(o.file_ids[0]);
      const resultado = await procesar({ slug: 'firmar/previsualizar', archivos: [entrada], opciones: o }, 'Preparando vista previa');
      return resultado.archivos[0].blob;
    }
    if (req.method === 'POST' && ruta === '/api/tools/firmar/preparar') {
      const resultado = await procesar({ slug: 'firmar/preparar', archivos: [], opciones: o,
        recursos: await this.recursos(o, signal, true) }, 'Preparando firma');
      return resultado.archivos[0].blob;
    }
    if (req.method === 'POST' && ruta === '/api/tools/visor-markdown/previsualizar') {
      const ids = o.file_ids ?? [];
      if (!Array.isArray(ids)) throw new Error('La selección de archivos no es válida.');
      const archivos = await Promise.all(ids.map(id => this.almacen.leer(id)));
      const resultado = await procesar({ slug: 'visor-markdown/previsualizar', archivos, opciones: o }, 'Preparando vista previa');
      return resultado.datos;
    }
    if (req.method === 'POST' && (ruta === '/api/tools/extraer-tablas' || ruta === '/api/tools/extraer-tablas/inspeccionar')) {
      const ids = o.file_ids;
      if (!Array.isArray(ids) || !ids.length) throw new ErrorMotor(400, 'Selecciona un PDF.');
      if (ids.some(id => typeof id !== 'string')) throw new ErrorMotor(400, 'La lista de archivos no es válida.');
      const inspeccionar = ruta.endsWith('/inspeccionar');
      if (!inspeccionar) validarFormatoTablas(o['formato']);
      if (!/^[0-9a-f]{32}$/.test(ids[0])) throw new ErrorMotor(400, 'Identificador de archivo no válido.');
      const entrada = await this.almacen.leer(ids[0]);
      const resultado = await procesar({ slug: ruta.replace('/api/tools/', ''), archivos: [entrada], opciones: o },
        inspeccionar ? 'Buscando tablas' : 'Extrayendo tablas');
      return inspeccionar ? resultado.datos : { files: await guardar(resultado.archivos) };
    }
    if (req.method === 'POST' && ['/api/tools/pdf-a-epub/inspeccionar', '/api/tools/anonimizar-pdf/inspeccionar', '/api/tools/anonimizar-pdf/probar'].includes(ruta)) {
      const ids = o.file_ids ?? [];
      if (!Array.isArray(ids)) throw new Error('La selección de archivos no es válida.');
      const archivos = await Promise.all(ids.map(id => this.almacen.leer(id)));
      const resultado = await procesar({ slug: ruta.replace('/api/tools/', ''), archivos, opciones: o }, 'Inspeccionando documentos');
      return resultado.datos;
    }
    if (req.method === 'POST' && ['/api/tools/comprimir-pdf', '/api/tools/comprimir-pdf/minimo'].includes(ruta) && o['web'] === true) {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new ErrorMotor(400, 'Selecciona un PDF.');
      const entrada = await this.almacen.leer(o.file_ids[0]);
      const minimo = ruta.endsWith('/minimo');
      const valor = o['objetivo_mb'] === undefined ? 0 : o['objetivo_mb'];
      const objetivo = Number(valor);
      if ((typeof valor !== 'number' && typeof valor !== 'boolean' && (typeof valor !== 'string' || !valor.trim()))
          || !Number.isFinite(objetivo) || objetivo < 0 || objetivo > 1000) {
        throw new ErrorMotor(400, 'El tamaño objetivo no es válido.');
      }
      const porTamano = objetivo > 0, bytes = Math.floor(objetivo * 1024 * 1024);
      let mejor: EntradaMotor | undefined;
      const recorrerPasos = minimo || porTamano;
      const pasos = recorrerPasos ? PASOS_COMPRESION_PDF.length : 1;
      for (let paso = 0; paso < pasos; paso++) {
        const orden = pasos > 1 ? ` · Intento ${paso + 1} de ${pasos}` : '';
        const candidato = await procesar({ slug: 'comprimir-pdf/paso', archivos: [entrada],
          opciones: { ...o, web: false, objetivo_mb: 0, paso: recorrerPasos ? paso : undefined } }, 'Comprimiendo PDF' + orden);
        const progresoIntento: InformarTrabajo = (etapa, hechos, total, unidad) => informar(etapa + orden, hechos, total, unidad);
        const [final] = await this.convertirNativo(candidato.archivos, signal, progresoIntento, 'linearizar');
        if (!mejor || final.blob.size < mejor.blob.size) mejor = final;
        if (!minimo && porTamano && final.blob.size <= bytes) break;
      }
      signal.throwIfAborted();
      if (minimo) return { minimo: mejor!.blob.size, original: entrada.blob.size };
      return { files: await guardar([mejor!]), resumen: { antes: entrada.blob.size, despues: mejor!.blob.size },
        ...(porTamano ? { objetivo: { bytes, logrado: mejor!.blob.size <= bytes } } : {}) };
    }
    if (req.method === 'POST' && ruta === '/api/tools/comprimir-pdf/minimo') {
      if (!Array.isArray(o.file_ids) || !o.file_ids.length) throw new Error('Selecciona un PDF.');
      const archivos = [await this.almacen.leer(o.file_ids[0])];
      const resultado = await procesar({ slug: 'comprimir-pdf/minimo', archivos, opciones: o }, 'Calculando tamaño mínimo');
      return resultado.datos;
    }
    if (req.method === 'POST' && ruta === '/api/tools/aplanar-pdf') {
      return this.aplanar(o, signal, informar, seguimiento);
    }
    const slug = ruta === '/api/files/zip' ? 'zip' : ruta.replace('/api/tools/', '');
    if (req.method === 'POST' && (slug === 'zip' || slug === 'visor/guardar' || HERRAMIENTAS_LOCALES.has(slug))) {
      const ids = o.file_ids ?? [];
      if (!Array.isArray(ids)) throw new Error('La selección de archivos no es válida.');
      if (slug === 'imagen-a-pdf') validarLoteImagenPdf(ids.length);
      const archivos = await Promise.all(ids.map(id => this.almacen.leer(id)));
      const etapa = slug === 'zip' ? 'Empaquetando archivos' : slug === 'ocr-pdf' ? 'Reconociendo texto' : undefined;
      const resultado = await procesar({ slug, archivos, opciones: o,
        recursos: await this.recursos(o, signal, slug === 'firmar') }, etapa);
      return { ...resultado.datos, files: await guardar(resultado.archivos), resumen: resultado.resumen, objetivo: resultado.objetivo };
    }
    throw new Error('Esta función todavía no está disponible en Android.');
  }

  private async aplanar(opciones: OpcionesMotor, signal: AbortSignal, informar: InformarTrabajo, seguimiento?: string) {
    const ids = opciones.file_ids;
    if (!Array.isArray(ids) || !ids.length) {
      throw new HttpErrorResponse({ status: 400, error: { error: 'Selecciona al menos un PDF.' } });
    }
    const archivos: EntradaMotor[] = [];
    const reparados: string[] = [];
    for (const [indice, id] of ids.entries()) {
      signal.throwIfAborted();
      const entrada = await this.almacen.leer(id);
      const peticion = { slug: 'aplanar-pdf', archivos: [entrada], opciones };
      const orden = posicion(indice + 1, ids.length);
      const avance: InformarTrabajo = (etapa, hechos, total, unidad) => informar(etapa + orden, hechos, total, unidad);
      let resultado = await this.procesar(peticion, signal, avance, 'Aplanando documentos');
      if (resultado.reconstruir) {
        const reconstruccion = resultado.reconstruir;
        let arreglo: EntradaMotor[];
        try {
          arreglo = await this.convertirNativo([entrada], signal, avance, 'reconstruir');
        } catch (error) {
          signal.throwIfAborted();
          if (/espacio|supera(n|do)? .* (MB|minutos)|requiere la aplicación instalada/i.test(String(error))) throw error;
          const mensaje = reconstruccion.huella === null
            ? `"${entrada.name}" no se ha podido abrir: el archivo está dañado o no es un PDF.`
            : `No se ha podido aplanar "${entrada.name}": su estructura interna está dañada y ni reparándolo se ha podido guardar.`;
          throw new HttpErrorResponse({ status: 422, error: { error: mensaje, causa: causaInterna(error) } });
        }
        resultado = await this.procesar({ ...peticion, archivos: arreglo, reconstruccion }, signal, avance, 'Aplanando documentos');
        reparados.push(entrada.name);
      }
      archivos.push(...resultado.archivos);
    }
    informar('Guardando resultados');
    return { files: (await this.almacen.guardar(archivos, true, signal, seguimiento, undefined, ids)).map(metadatos), reparados };
  }

  private async recursos(o: OpcionesMotor, signal?: AbortSignal, conservarFirma = false): Promise<Record<string, EntradaMotor>> {
    const recursos: Record<string, EntradaMotor> = {};
    const ids: [string, unknown][] = ['imagen_id', 'trazo_id'].map(clave => [clave, o[clave]]);
    // Sólo «Firmar documento» puede llevar varias.
    const firmas = conservarFirma ? firmasDe(o) : [o];
    firmas.forEach((firma, n) => ids.push([CLAVES_FIRMA[n], firma['firma_id']]));
    for (const [clave, id] of ids) {
      if (typeof id === 'string' && id) {
        const entrada = await this.almacen.leer(id);
        recursos[clave] = esHeic(entrada) && !(conservarFirma && CLAVES_FIRMA.some(firma => firma === clave))
          ? await decodificarHeic(entrada, true, signal) : entrada;
      }
    }
    return recursos;
  }

  private async convertirNativo(
    entradas: EntradaMotor[], signal: AbortSignal, informar: InformarTrabajo, operacion: OperacionPdfNativa,
  ): Promise<EntradaMotor[]> {
    const { convertirGrises } = await import('./ghostscript');
    return convertirGrises(entradas, signal, (fase, archivo, hechos, total) => {
      const avance = faseDeTransferencia(informar, ETAPAS_PDF[operacion], posicion(archivo, entradas.length));
      avance(fase, hechos, total);
    }, undefined, operacion);
  }

  private tomarVistaMarkdown(): Worker | undefined {
    const vista = this.vistaMarkdown;
    if (!vista) return;
    clearTimeout(vista.temporizador);
    this.vistaMarkdown = undefined;
    return vista.worker;
  }

  private cerrarVistaMarkdown(): void {
    this.tomarVistaMarkdown()?.terminate();
  }

  private async procesar(
    peticion: PeticionMotor, signal: AbortSignal, informar: InformarTrabajo, etapa = 'Procesando en tu teléfono',
  ): Promise<ResultadoMotor> {
    // ZIP e inspección conservan los bytes originales. Los motores de píxeles
    // necesitan una representación que WebView pueda decodificar.
    if (OPERACIONES_DE_IMAGEN.has(peticion.slug) || peticion.slug === 'leer-codigo/inspeccionar'
        || OPERACIONES_DE_FIRMA_MANUSCRITA.has(peticion.slug)) {
      const indicesHeic: IndiceHeic[] = peticion.archivos.flatMap((entrada, indice) => esHeic(entrada) ? [indice] : []);
      if (OPERACIONES_DE_FIRMA_MANUSCRITA.has(peticion.slug)) {
        indicesHeic.push(...CLAVES_FIRMA.filter(clave => {
          const firma = peticion.recursos?.[clave];
          return !!firma && esHeic(firma);
        }));
      }
      if (indicesHeic.length) peticion = { ...peticion, indicesHeic };
    }
    signal.throwIfAborted();
    informar(etapa);
    return new Promise((resolve, reject) => {
      const esVistaMarkdown = peticion.slug === 'visor-markdown/previsualizar';
      const convierteTexto = peticion.slug === 'html-a-pdf' || peticion.slug === 'markdown-a-pdf';
      const reutilizable = esVistaMarkdown || peticion.slug === 'markdown-a-pdf';
      const worker = (reutilizable ? this.tomarVistaMarkdown() : undefined)
        ?? new Worker(new URL('./motor.worker', import.meta.url), { type: 'module' });
      const vidaWorker = new AbortController();
      let terminado = false;
      const limpiar = (conservar = false) => {
        terminado = true;
        if (conservar) {
          worker.onmessage = null;
          worker.onerror = null;
          // Mantiene listo Pygments mientras el usuario ajusta la vista o exporta.
          const temporizador = setTimeout(() => this.cerrarVistaMarkdown(), 30_000);
          this.vistaMarkdown = { worker, temporizador };
        } else worker.terminate();
        vidaWorker.abort(); clearTimeout(plazo);
        signal.removeEventListener('abort', cancelar);
      };
      const cancelar = () => {
        if (terminado) return;
        limpiar(); reject(trabajoCancelado());
      };
      const auxiliar = peticion.slug === 'anonimizar-pdf/probar' || peticion.slug === 'anonimizar-pdf/inspeccionar';
      let preparandoBusqueda = auxiliar;
      const agotarPlazo = (mensaje: string) => {
        limpiar();
        reject(new Error(mensaje));
      };
      // El OCR crece con las páginas (4,6 s cada una en un OnePlus 6 con un
      // solo Tesseract): con cinco minutos no pasaba de unas 65. Se puede
      // cancelar y enseña por qué página va, así que se le deja una hora.
      const ocr = peticion.slug === 'ocr-pdf';
      let plazo = setTimeout(() => {
        agotarPlazo(auxiliar ? 'El motor local de expresiones no se ha iniciado en un minuto. Vuelve a intentarlo.'
          : ocr ? 'El reconocimiento ha superado una hora. Prueba a dividir el PDF.'
          : 'La operación ha superado cinco minutos. Prueba con un archivo más pequeño.');
      }, auxiliar ? 60_000 : ocr ? 3_600_000 : 300_000);
      signal.addEventListener('abort', cancelar, { once: true });
      worker.onmessage = async ({ data }) => {
        if (terminado) return;
        if (data.tipo === 'busqueda-preparada') {
          if (preparandoBusqueda) {
            preparandoBusqueda = false;
            clearTimeout(plazo);
            plazo = setTimeout(() => agotarPlazo(
              'La búsqueda ha superado diez segundos. Simplifica la expresión o divide el PDF.',
            ), 10_000);
          }
          return;
        }
        if (data.tipo === 'progreso') {
          informar(etapa, data.hechos, data.total);
          return;
        }
        if (data.tipo === 'solicitar-svg' && (convierteTexto || peticion.slug === 'a-markdown')) {
          const mensaje: SvgRasterizado = { tipo: 'svg-rasterizado', png: null };
          try {
            const { svgAPng } = await import('./svg-a-png');
            mensaje.png = await svgAPng(data.svg, vidaWorker.signal);
          } catch {
            // Una ilustración ilegible conserva el texto alternativo del documento.
          } finally {
            if (!terminado) worker.postMessage(mensaje);
          }
          return;
        }
        if (data.tipo === 'solicitar-svg-vectorial' && convierteTexto) {
          const mensaje: SvgVectorizado = { tipo: 'svg-vectorizado', grafico: null };
          try {
            const { svgAPdf } = await import('./svg-a-pdf');
            mensaje.grafico = await svgAPdf(data.svg, vidaWorker.signal);
          } catch {
            // Una ilustración fuera del soporte vectorial puede seguir pasando por el puente a PNG.
          } finally {
            if (!terminado) worker.postMessage(mensaje);
          }
          return;
        }
        if (data.tipo === 'solicitar-estilos-html' && convierteTexto) {
          const mensaje: EstilosHtmlConsultados = { tipo: 'estilos-html-consultados', estilos: null };
          try {
            const { consultarEstilos } = await import('./html-estilos-webview');
            mensaje.estilos = await consultarEstilos(data.html, data.marca, data.consulta, vidaWorker.signal);
          } catch {
            // Si el WebView no puede consultar la cascada, se conserva la maquetación habitual.
          } finally {
            if (!terminado) worker.postMessage(mensaje);
          }
          return;
        }
        if (data.tipo === 'solicitar-impresion-html' && convierteTexto) {
          const mensaje: HtmlImpreso = { tipo: 'html-impreso', pdf: null };
          try {
            const { imprimirHtml } = await import('./android');
            mensaje.pdf = await imprimirHtml(data.html, data.ancho, data.alto, vidaWorker.signal);
          } catch {
            // Con un WebView antiguo, o si falla, el documento lo maqueta MuPDF.
          } finally {
            if (!terminado) worker.postMessage(mensaje, mensaje.pdf ? [mensaje.pdf] : []);
          }
          return;
        }
        if (data.tipo === 'solicitar-heic' && peticion.indicesHeic?.includes(data.indice)) {
          const indice: IndiceHeic = data.indice;
          const original = typeof indice === 'string' ? peticion.recursos?.[indice] : peticion.archivos[indice];
          if (!original) { limpiar(); reject(new ErrorMotor(422, 'Falta la imagen HEIC.')); return; }
          informar(typeof indice === 'string' ? 'Decodificando trazo HEIC'
            : 'Decodificando imagen HEIC' + posicion(indice + 1, peticion.archivos.length));
          const mensaje: HeicDecodificado = { tipo: 'heic-decodificado', indice, entrada: null };
          try {
            const convertida = await decodificarHeic(original, true, signal, true);
            mensaje.entrada = { ...convertida, origen: { name: original.name, size: original.blob.size } };
          } catch (error) {
            if (terminado) return;
            if (!(error instanceof DecodificacionHeicNoDisponible)) { limpiar(); reject(error); return; }
          }
          if (!terminado) worker.postMessage(mensaje);
          return;
        }
        limpiar(esVistaMarkdown && data.tipo === 'resultado');
        if (data.tipo === 'resultado') resolve(data.resultado);
        else if (data.estado !== undefined) reject(new HttpErrorResponse({ status: data.estado, error: { error: data.mensaje, causa: data.causa } }));
        else reject(Object.assign(new Error(data.mensaje), { causa: data.causa }));
      };
      // Un worker que muere sin contestar: casi siempre es memoria (medido con
      // cuatro Tesseract a la vez), y muy pocas veces un WebView viejo.
      worker.onerror = ({ filename, lineno, colno }) => {
        if (terminado) return;
        limpiar();
        const causa: Causa = { tipo: 'MotorDetenido', puntos: puntosDe({ name: '', message: '', stack: `at ${filename}:${lineno}:${colno}` }) };
        reject(Object.assign(new Error('El motor local se ha detenido, probablemente por falta de memoria. Prueba con un documento más pequeño o cierra otras aplicaciones; si se repite, actualiza Android System WebView.'), { causa }));
      };
      try {
        worker.postMessage(peticion);
      } catch (error) {
        limpiar();
        reject(error);
      }
    });
  }
}

const OPERACIONES_DE_FIRMA_MANUSCRITA = new Set([
  'firmar', 'firmar/previsualizar', 'firmar/preparar',
]);

function esHeic(entrada: EntradaMotor): boolean {
  return /\.hei[cf]$/i.test(entrada.name) || /^image\/hei[cf]$/i.test(entrada.blob.type);
}

async function decodificarHeic(entrada: EntradaMotor, sinPerdida = false, senal?: AbortSignal,
                               conservarTamano?: boolean): Promise<EntradaMotor> {
  const { heicAJpeg, heicAPng } = await import('./android');
  const nombre = new File([entrada.blob], entrada.name, { type: entrada.blob.type });
  const file = sinPerdida ? await heicAPng(nombre, senal, conservarTamano) : await heicAJpeg(nombre, senal);
  return { name: file.name, blob: file };
}
