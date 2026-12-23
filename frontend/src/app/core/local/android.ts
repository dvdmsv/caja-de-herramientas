import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { App } from '@capacitor/app';
import type { NgZone } from '@angular/core';
import type { Router } from '@angular/router';
import type { Observable } from 'rxjs';
import { avisoError, avisoInfo, elegirArchivoDeCarpeta, mensajeDeError } from '../../shared/notify';
import { ErrorDeCarpetaDeGuardado, ErrorDeGuardado, type CarpetaDeGuardado, type JuntoAlOriginal } from '../../shared/preferencia-guardado';
import { anotarOrigen } from '../origen-archivo';
import { rutaDeAtajo } from './atajos';
import { CUOTA_LOCAL, MAXIMO_ARCHIVO } from './catalogo';
import { avisoLimiteDeArchivo, MIB } from './limites';
import { DecodificacionHeicNoDisponible, ErrorMotor } from './tipos';

interface DocumentoTemporal { ruta: string; nombre: string; tipo: string }

type PreferenciaDeGuardadoAndroid = CarpetaDeGuardado | JuntoAlOriginal | { modo: 'preguntar' };

const Documentos = registerPlugin<{
  inicioDeAplicacion(): Promise<{ id: string }>;
  espacioLibre(): Promise<{ bytes: number }>;
  guardar(opciones: DocumentoTemporal & { idCarpetaOriginal?: string }): Promise<{ guardado: false } | { guardado: true; nombre: string }>;
  compartir(opciones: DocumentoTemporal): Promise<void>;
  imprimir(opciones: DocumentoTemporal & { paginas: number }): Promise<void>;
  elegirCarpetaDeGuardado(): Promise<{ elegida: boolean }>;
  guardarEnCarpeta(opciones: DocumentoTemporal): Promise<void>;
  cerrarCarpetaDeGuardado(): Promise<void>;
  leerPreferenciaDeGuardado(): Promise<PreferenciaDeGuardadoAndroid>;
  elegirCarpetaPreferida(): Promise<{ elegida: boolean }>;
  preguntarSiempreAlGuardar(): Promise<void>;
  guardarJuntoAlOriginal(): Promise<void>;
}>('Documentos');

export async function leerInicioDeAplicacionAndroid(): Promise<string> {
  const { id } = await Documentos.inicioDeAplicacion();
  return id;
}
export async function leerEspacioLibreAndroid(): Promise<number> {
  const { bytes } = await Documentos.espacioLibre();
  return bytes;
}

const Imagenes = registerPlugin<{
  heicAJpeg(opciones: { ruta: string }): Promise<{ ruta: string }>;
  heicAPng(opciones: { ruta: string; conservarTamano?: boolean }): Promise<{ ruta: string }>;
}>('Imagenes');
const HtmlPdf = registerPlugin<{
  convertir(opciones: { ruta: string; ancho: number; alto: number }): Promise<{ ruta: string }>;
  cancelar(): Promise<void>;
}>('HtmlPdf');
interface Llegado {
  ruta?: string;
  nombre: string;
  tipo?: string;
  tamano?: number;
  grande?: boolean;
  sinCuota?: boolean;
  sinEspacio?: boolean;
  error?: boolean;
}
type CarpetaDeEntrada = { elegida: false } |
  { elegida: true; archivos: { id: number; nombre: string; tamano: number }[]; sobran: number; idCarpetaOriginal?: string };
const Llegadas = registerPlugin<{
  tomar(): Promise<{ llegadas?: Llegado[][]; archivos?: Llegado[] }>;
  soltar(opciones: { rutas: string[] }): Promise<void>;
  addListener(evento: 'llegada', escuchar: () => void): Promise<unknown>;
  elegirCarpetaDeEntrada(opciones: { extensiones: string[] }): Promise<CarpetaDeEntrada>;
  copiarDeCarpeta(opciones: { id: number; maximo: number }): Promise<Llegado>;
  cerrarCarpetaDeEntrada(): Promise<void>;
}>('Llegadas');
const Atajos = registerPlugin<{ fijar(opciones: { atajos: { slug: string; nombre: string }[] }): Promise<void> }>('Atajos');
const Portapapeles = registerPlugin<{ copiarSecreto(opciones: { texto: string }): Promise<void> }>('Portapapeles');

export async function copiarSecretoEnAndroid(texto: string): Promise<void> {
  if (Capacitor.getPlatform() === 'android') await Portapapeles.copiarSecreto({ texto });
  else await navigator.clipboard.writeText(texto);
}

/** Guardar y compartir abren una ventana del sistema: una cada vez. */
let ocupado = false;
/** Si la carpeta temporal de las exportaciones ya está creada en este arranque. */
let carpetaDeExportacion = false;

/**
 * Deja el `Blob` en `cache/exportaciones` para que lo use el lado nativo, y lo
 * borra al acabar. Va por bloques de 512 KB para no construir el base64 del
 * archivo entero en memoria.
 */
async function enCache<T>(blob: Blob, usar: (uri: string) => Promise<T>, senal?: AbortSignal): Promise<T> {
  const path = `exportaciones/${crypto.randomUUID()}`;
  try {
    senal?.throwIfAborted();
    // Una vez por arranque: crearla cuando ya existe también acaba como error en la consola.
    if (!carpetaDeExportacion) {
      await Filesystem.mkdir({ path: 'exportaciones', directory: Directory.Cache, recursive: true }).catch(() => undefined);
      carpetaDeExportacion = true;
    }
    if (!blob.size) await Filesystem.writeFile({ path, directory: Directory.Cache, data: '' });
    for (let inicio = 0; inicio < blob.size; inicio += 512 * 1024) {
      senal?.throwIfAborted();
      const datos = await new Promise<string>((resolve, reject) => {
        const lector = new FileReader();
        lector.onload = () => resolve(String(lector.result).split(',')[1]);
        lector.onerror = () => reject(new Error('No se ha podido preparar el archivo.'));
        lector.readAsDataURL(blob.slice(inicio, inicio + 512 * 1024));
      });
      senal?.throwIfAborted();
      if (inicio === 0) await Filesystem.writeFile({ path, directory: Directory.Cache, data: datos });
      else await Filesystem.appendFile({ path, directory: Directory.Cache, data: datos });
    }
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
    senal?.throwIfAborted();
    return await usar(uri);
  } finally {
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined);
  }
}

/** Lee un archivo que ha dejado el lado nativo en la caché, sin pasarlo por base64. */
async function leerNativo(uri: string, nombre: string, tipo = '', senal?: AbortSignal): Promise<File> {
  const url = Capacitor.convertFileSrc(uri);
  const respuesta = await (senal ? fetch(url, { signal: senal }) : fetch(url));
  if (!respuesta.ok) throw new Error(`No se ha podido leer ${nombre}.`);
  return new File([await respuesta.blob()], nombre, { type: tipo });
}

async function leerCopiaLlegada(ruta: string, nombre: string, tipo?: string): Promise<File> {
  try { return await leerNativo(ruta, nombre, tipo); }
  finally { await Llegadas.soltar({ rutas: [ruta] }).catch(() => undefined); }
}

async function conVentana<T>(accion: () => Promise<T>): Promise<T> {
  if (ocupado) throw new Error('Termina antes con el archivo anterior.');
  ocupado = true;
  try { return await accion(); } finally { ocupado = false; }
}

/** Lee los archivos de la carpeta elegida y retira cada copia temporal al importarla. */
export async function leerCarpetaEnAndroid(
  extensiones: string[], libres = CUOTA_LOCAL, multiple = true, maximo = MAXIMO_ARCHIVO,
): Promise<File[]> {
  return conVentana(async () => {
    const carpeta = await Llegadas.elegirCarpetaDeEntrada({ extensiones });
    if (!carpeta.elegida) return [];
    const archivos: File[] = [];
    let grandes = 0, sinEspacio = 0, discoLleno = 0, fallidos = 0;
    try {
      const elegidos = multiple || carpeta.archivos.length === 0 ? carpeta.archivos
        : await elegirUnoDeAndroid(carpeta.archivos);
      if (elegidos === null) return [];
      const origen = carpeta.idCarpetaOriginal
        ? { plataforma: 'android' as const, idCarpeta: carpeta.idCarpetaOriginal } : undefined;
      for (const { id, tamano } of elegidos) {
        if (tamano > maximo) { grandes++; continue; }
        if (tamano > libres || libres <= 0) { sinEspacio++; continue; }
        try {
          const copia = await Llegadas.copiarDeCarpeta({ id, maximo: Math.min(maximo, libres) });
          if (copia.sinEspacio) { discoLleno++; continue; }
          if (copia.grande) {
            if (maximo <= libres) grandes++;
            else sinEspacio++;
            continue;
          }
          if (!copia.ruta) { fallidos++; continue; }
          const archivo = await leerCopiaLlegada(copia.ruta, copia.nombre, copia.tipo);
          if (archivo.size > maximo) { grandes++; continue; }
          if (archivo.size > libres) { sinEspacio++; continue; }
          if (!archivo.size) { fallidos++; continue; }
          if (origen) anotarOrigen(archivo, origen);
          archivos.push(archivo);
          libres -= archivo.size;
        } catch { fallidos++; }
      }
    } finally {
      await Llegadas.cerrarCarpetaDeEntrada().catch(() => undefined);
    }
    const avisos = [
      !carpeta.archivos.length && 'La carpeta no contiene archivos compatibles.',
      carpeta.sobran && `Quedan ${carpeta.sobran} archivos fuera del límite de 500 por carpeta.`,
      grandes && `${grandes} archivos superan el límite de ${maximo / MIB} MB por archivo.`,
      sinEspacio && `${sinEspacio} archivos no caben en el espacio de trabajo.`,
      discoLleno && `${discoLleno} archivos no se han copiado por falta de espacio en el teléfono.`,
      fallidos && `No se han podido leer ${fallidos} archivos.`,
    ].filter(Boolean);
    if (avisos.length) avisoInfo(avisos.join(' '));
    return archivos;
  });
}

async function elegirUnoDeAndroid<T extends { nombre: string }>(archivos: T[]): Promise<T[] | null> {
  const indice = await elegirArchivoDeCarpeta(archivos.map(archivo => archivo.nombre));
  return indice === null ? null : [archivos[indice]];
}

export async function leerPreferenciaDeGuardadoAndroid(): Promise<PreferenciaDeGuardadoAndroid> {
  return Documentos.leerPreferenciaDeGuardado();
}

export async function elegirCarpetaPreferidaAndroid(): Promise<PreferenciaDeGuardadoAndroid | null> {
  return conVentana(async () => {
    const { elegida } = await Documentos.elegirCarpetaPreferida();
    return elegida ? Documentos.leerPreferenciaDeGuardado() : null;
  });
}

export async function preguntarSiempreAlGuardarEnAndroid(): Promise<PreferenciaDeGuardadoAndroid> {
  return conVentana(async () => {
    await Documentos.preguntarSiempreAlGuardar();
    return { modo: 'preguntar' };
  });
}

export async function guardarJuntoAlOriginalEnAndroid(): Promise<PreferenciaDeGuardadoAndroid> {
  return conVentana(async () => {
    await Documentos.guardarJuntoAlOriginal();
    return { modo: 'junto' };
  });
}

export async function guardarEnAndroid(blob: Blob, nombre: string, idCarpetaOriginal?: string): Promise<string | null> {
  if (Capacitor.getPlatform() !== 'android') {
    // Permite comprobar la compilación Android también en un navegador local.
    const url = URL.createObjectURL(blob), enlace = document.createElement('a');
    enlace.href = url; enlace.download = nombre; enlace.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return nombre;
  }
  return conVentana(() => enCache(blob, async ruta => {
    try {
      const resultado = await Documentos.guardar({
        ruta, nombre, tipo: blob.type || tipoPorNombre(nombre), ...(idCarpetaOriginal ? { idCarpetaOriginal } : {}),
      });
      return resultado.guardado ? resultado.nombre || nombre : null;
    } catch (error) {
      throw errorDeGuardadoAndroid(error);
    }
  }));
}

function errorDeGuardadoAndroid(error: unknown): unknown {
  const fallo = error as { code?: string; message?: string } | null;
  if (fallo?.code === 'CARPETA_GUARDADO_NO_DISPONIBLE') {
    return new ErrorDeCarpetaDeGuardado(
      'La carpeta de guardado no está disponible. Puedes cambiarla en Ajustes o volver a preguntar al guardar.',
      { cause: error },
    );
  }
  if ((fallo?.code === 'GUARDADO_FALLIDO' || fallo?.code === 'GUARDADO_INCOMPLETO') && typeof fallo.message === 'string') {
    return new ErrorDeGuardado(fallo.message, { cause: error });
  }
  return error;
}

export async function imprimirEnAndroid(blob: Blob, nombre: string, paginas: number, senal: AbortSignal): Promise<void> {
  await conVentana(() => enCache(blob, ruta =>
    Documentos.imprimir({ ruta, nombre, tipo: blob.type, paginas }), senal));
}

/** Pide una sola carpeta y prepara en caché un resultado cada vez. */
export async function guardarTodosEnAndroid(archivos: { nombre: string; contenido: () => Promise<Blob> }[]): Promise<number> {
  if (!archivos.length) return 0;
  return conVentana(async () => {
    const { elegida } = await Documentos.elegirCarpetaDeGuardado();
    if (!elegida) return 0;
    let guardados = 0;
    try {
      for (const { nombre, contenido } of archivos) {
        const blob = await contenido();
        await enCache(blob, ruta => Documentos.guardarEnCarpeta({ ruta, nombre, tipo: blob.type || tipoPorNombre(nombre) }));
        guardados++;
      }
      return guardados;
    } catch (causa) {
      const error = errorDeGuardadoAndroid(causa);
      if (!guardados) throw error;
      const detalle = mensajeDeError(error, error instanceof Error ? error.message : 'No se ha podido guardar el archivo siguiente.');
      throw new Error(`Se han guardado ${guardados} de ${archivos.length}. ${detalle}`, { cause: error });
    } finally {
      await Documentos.cerrarCarpetaDeGuardado().catch(() => undefined);
    }
  });
}

/** La hoja de compartir de Android, para mandar un resultado a otra app sin guardarlo antes. */
export async function compartirEnAndroid(blob: Blob, nombre: string): Promise<void> {
  if (Capacitor.getPlatform() !== 'android') {
    await navigator.share?.({ files: [new File([blob], nombre, { type: blob.type })] });
    return;
  }
  await conVentana(() => enCache(blob, ruta =>
    Documentos.compartir({ ruta, nombre, tipo: blob.type || tipoPorNombre(nombre) })));
}

/** La app que recibe decide qué ofrecer por el tipo: un PDF sin él no se abre como PDF. */
function tipoPorNombre(nombre: string): string {
  const tipos: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
    webp: 'image/webp', svg: 'image/svg+xml', zip: 'application/zip', md: 'text/markdown', txt: 'text/plain',
    csv: 'text/csv', json: 'application/json', epub: 'application/epub+zip',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    p12: 'application/x-pkcs12', crt: 'application/x-x509-ca-cert' };
  return tipos[nombre.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';
}

/** HEIC/HEIF a JPEG con el decodificador de Android: el WebView no los lee. */
export async function heicAJpeg(archivo: File, senal?: AbortSignal): Promise<File> {
  return transformarHeic(archivo, 'jpg', senal);
}

export async function heicAPng(archivo: File, senal?: AbortSignal, conservarTamano?: boolean): Promise<File> {
  return transformarHeic(archivo, 'png', senal, conservarTamano);
}

/**
 * Si el HEIC trae un canal alfa. Android lo descarta sin avisar, y el fondo
 * transparente salía opaco: esas fotos las abre el decodificador empaquetado.
 * Se declara en la cabecera, delante de los datos de la imagen.
 */
async function tieneTransparencia(archivo: Blob): Promise<boolean> {
  const cabecera = new TextDecoder('latin1').decode(await archivo.slice(0, 256 * 1024).arrayBuffer());
  return cabecera.includes('urn:mpeg:hevc:2015:auxid:1') || cabecera.includes('auxiliary:alpha');
}

async function transformarHeic(archivo: File, extension: 'jpg' | 'png', senal?: AbortSignal,
                               conservarTamano = false): Promise<File> {
  if (Capacitor.getPlatform() !== 'android') {
    throw new DecodificacionHeicNoDisponible('El decodificador HEIC de Android no está disponible.');
  }
  if (extension === 'png' && await tieneTransparencia(archivo)) {
    throw new DecodificacionHeicNoDisponible('El decodificador HEIC de Android descarta la transparencia.');
  }
  return enCache(archivo, async ruta => {
    const convertida = await (extension === 'png' ? Imagenes.heicAPng({ ruta, conservarTamano }) : Imagenes.heicAJpeg({ ruta }))
      .catch(error => {
        if (error?.code === '413') throw new ErrorMotor(413, error.message);
        if (error?.code === 'HEIC_DECODIFICACION') throw new DecodificacionHeicNoDisponible(error.message);
        throw error;
      });
    try {
      senal?.throwIfAborted();
      return await leerNativo(convertida.ruta, archivo.name.replace(/(?:\.hei[cf])?$/i, `.${extension}`),
        extension === 'png' ? 'image/png' : 'image/jpeg', senal);
    }
    finally { await Filesystem.deleteFile({ path: convertida.ruta }).catch(() => undefined); }
  }, senal);
}

/** El documento maquetado por el WebView, en milímetros de papel. `null` si este teléfono no puede. */
export async function imprimirHtml(html: string, ancho: number, alto: number, senal: AbortSignal): Promise<ArrayBuffer | null> {
  if (Capacitor.getPlatform() !== 'android') return null;
  const cancelar = () => { void HtmlPdf.cancelar(); };
  return enCache(new File([html], 'documento.html', { type: 'text/html' }), async ruta => {
    senal.addEventListener('abort', cancelar, { once: true });
    try {
      const impreso = await HtmlPdf.convertir({ ruta, ancho, alto });
      try { return await (await leerNativo(impreso.ruta, 'documento.pdf', 'application/pdf', senal)).arrayBuffer(); }
      finally { await Filesystem.deleteFile({ path: impreso.ruta }).catch(() => undefined); }
    } finally { senal.removeEventListener('abort', cancelar); }
  }, senal);
}

/** Lo que está abierto encima de la página: un diálogo, la vista previa, un menú o una hoja. */
function capaAbierta(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '.swal2-popup:not(.swal2-toast), [role=dialog][aria-modal=true], [aria-expanded=true]');
}

/**
 * Atrás de Android, como en cualquier aplicación: primero cierra lo que haya
 * abierto encima; si no, vuelve a la pantalla anterior; y desde el inicio
 * minimiza. Antes iba siempre al inicio, y con la vista previa de un resultado
 * abierta se perdía la pantalla de resultados.
 *
 * Para cerrar manda un Escape, que todas las capas ya atienden por el teclado.
 * Si después la capa sigue ahí —algo marcado como desplegado que no se cierra
 * con Escape—, se navega igual: Atrás nunca se queda sin hacer nada.
 */
async function atras(router: Router): Promise<void> {
  const capa = capaAbierta();
  if (capa) {
    capa.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise(listo => setTimeout(listo, 50));
    if (capaAbierta() !== capa) return;
  }
  if (router.url === '/') { void App.minimizeApp(); return; }
  // Angular numera sus navegaciones en `history.state`: la primera es la 1.
  // Más allá hay una pantalla anterior de esta aplicación a la que volver.
  if ((history.state?.navigationId ?? 1) > 1) history.back();
  else void router.navigateByUrl('/');
}

/** Lo que llega de otras apps («Abrir con», «Compartir»), ya copiado por LlegadasPlugin. */
export async function recogerLlegadas(
  entregar: (archivos: File[]) => Promise<void>,
  limites?: () => Promise<{ maximo?: number; libres: number }>,
): Promise<void> {
  const { llegadas, archivos } = await Llegadas.tomar();
  const grupos = llegadas ?? (archivos?.length ? [archivos] : []);
  if (!grupos.length) return;
  const gruposLeidos: File[][] = [];
  const fallidos: string[] = [];
  const grandes: string[] = [];
  const sinEspacio: string[] = [];
  const discoLleno: string[] = [];
  const disponibles = await limites?.().catch(() => undefined);
  const maximo = disponibles?.maximo ?? MAXIMO_ARCHIVO;
  let libres = disponibles?.libres ?? CUOTA_LOCAL;
  for (const grupo of grupos) {
    const leidos: File[] = [];
    for (const archivo of grupo) {
      if (archivo.ruta) {
        try {
          const tamano = archivo.tamano ?? 0;
          if (tamano > maximo || tamano > libres || !libres) {
            await Llegadas.soltar({ rutas: [archivo.ruta] }).catch(() => undefined);
            (tamano > maximo ? grandes : sinEspacio).push(archivo.nombre);
            continue;
          }
          const entrada = await leerCopiaLlegada(archivo.ruta, archivo.nombre, archivo.tipo);
          if (entrada.size > maximo) grandes.push(archivo.nombre);
          else if (entrada.size > libres) sinEspacio.push(archivo.nombre);
          else if (!entrada.size) fallidos.push(archivo.nombre);
          else {
            leidos.push(entrada);
            libres -= entrada.size;
          }
        } catch {
          fallidos.push(archivo.nombre);
        }
      } else if (archivo.grande) grandes.push(archivo.nombre);
      else if (archivo.sinCuota) sinEspacio.push(archivo.nombre);
      else if (archivo.sinEspacio) discoLleno.push(archivo.nombre);
      else fallidos.push(archivo.nombre);
    }
    if (leidos.length) gruposLeidos.push(leidos);
  }
  for (const leidos of gruposLeidos) await entregar(leidos);
  const avisos = [
    grandes.length && `${avisoLimiteDeArchivo(maximo)} No se ha abierto: ${grandes.join(', ')}.`,
    sinEspacio.length && `No caben en el espacio de trabajo: ${sinEspacio.join(', ')}.`,
    discoLleno.length && `Falta espacio en el teléfono para copiar: ${discoLleno.join(', ')}.`,
    fallidos.length && `La otra aplicación no ha dejado leer: ${fallidos.join(', ')}.`,
  ].filter(Boolean);
  if (avisos.length) avisoError(avisos.join(' '));
}

const CLAVE_PDF_RECIBIDO = 'caja-pdf-recibido-android';

export function abrirPdfRecibidoEnPortada(): boolean {
  try { return localStorage.getItem(CLAVE_PDF_RECIBIDO) === 'portada'; }
  catch { return false; }
}

export function elegirDestinoPdfRecibido(portada: boolean): void {
  if (portada) localStorage.setItem(CLAVE_PDF_RECIBIDO, 'portada');
  else localStorage.removeItem(CLAVE_PDF_RECIBIDO);
}

export interface Arranque {
  router: Router;
  zona: NgZone;
  /** Lleva a la portada o a su herramienta lo que llega de fuera (`EscritorioService.entregar`). */
  entregar(archivos: File[]): Promise<void>;
  limitesDeEntrada(): Promise<{ maximo?: number; libres: number }>;
  /** Las favoritas, para los atajos del icono, y cuándo cambian. */
  favoritas(): { slug: string; nombre: string }[];
  cambianFavoritas: Observable<void>;
}

export async function iniciarAndroid({ router, zona, entregar, limitesDeEntrada, favoritas, cambianFavoritas }: Arranque): Promise<void> {
  document.documentElement.classList.add('android-local');
  if (Capacitor.getPlatform() !== 'android') return;
  // En la app, pellizcar no amplía la interfaz entera: medido en el visor, el
  // WebView llegaba a ×5 con la barra de herramientas fuera de la pantalla y
  // sin forma de volver. Las páginas las amplía el visor por su cuenta
  // (`gesto-zoom.ts`) y la letra sigue el tamaño de fuente del sistema. En la
  // web no se toca: ahí el zoom del navegador es de quien lee.
  document.querySelector('meta[name=viewport]')?.setAttribute('content',
    'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no');
  // Lo que llega del lado nativo no pasa por zone.js: sin volver a la zona,
  // la página no se repintaría.
  const enZona = <T>(f: () => Promise<T>) => zona.run(f);
  await App.addListener('backButton', () => void enZona(() => atras(router)));
  // Si se ha abierto desde «Compartir», el aviso ya está esperando: lo entrega
  // en cuanto hay alguien escuchando (`retainUntilConsumed`).
  let anterior = Promise.resolve();
  await Llegadas.addListener('llegada', () => {
    anterior = anterior.then(() => enZona(() => recogerLlegadas(entregar, limitesDeEntrada)))
      .catch(error => avisoError(error instanceof Error ? error.message : String(error)));
  });
  const irA = (url: string) => {
    const ruta = rutaDeAtajo(url);
    if (ruta) void enZona(() => router.navigateByUrl(ruta));
  };
  await App.addListener('appUrlOpen', ({ url }) => irA(url));
  // `getLaunchUrl` devuelve la URL con que se abrió la actividad cada vez que
  // se le pregunta, y la página se recarga si el sistema mata el WebView: sin
  // recordarla, cada recarga volvía a saltar a la herramienta del atajo.
  // `sessionStorage` vive lo que el proceso, igual que esa URL.
  const lanzada = await App.getLaunchUrl().catch(() => undefined);
  if (lanzada?.url && sessionStorage.getItem('caja-arranque') !== lanzada.url) {
    sessionStorage.setItem('caja-arranque', lanzada.url);
    irA(lanzada.url);
  }
  const fijarAtajos = () => void Atajos.fijar({ atajos: favoritas() }).catch(() => undefined);
  fijarAtajos();
  cambianFavoritas.subscribe(fijarAtajos);
}

const Certificados = registerPlugin<{
  crear(opciones: Record<string, unknown>): Promise<{ p12: string; crt: string }>;
}>('Certificados');

export async function crearCertificadoAndroid(opciones: Record<string, unknown>) {
  if (Capacitor.getPlatform() !== 'android') throw new Error('La creación de certificados requiere la aplicación instalada en Android.');
  const r = await Certificados.crear(opciones);
  const binario = atob(r.p12), bytes = Uint8Array.from(binario, c => c.charCodeAt(0));
  return [
    { name: 'certificado.p12', blob: new Blob([bytes], { type: 'application/x-pkcs12' }) },
    { name: 'certificado.crt', blob: new Blob([r.crt], { type: 'application/x-pem-file' }) },
  ];
}
