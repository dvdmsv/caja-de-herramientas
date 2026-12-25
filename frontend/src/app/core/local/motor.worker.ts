/// <reference lib="webworker" />
import { causaInterna } from '../informe-fallos';
import { convertirEpub } from './epub';
import { firmarLocal } from './firma';
import { leerCodigos } from './codigos';
import type * as MuPDF from 'mupdf';
import { crearZip } from './zip';
import { ejecutarPdf } from './pdf';
import { ejecutarImagen, lienzoDeEntrada } from './imagenes';
import { generarQr } from './qr';
import type {
  ConsultarEstilosHtml, EntradaMotor, EstilosHtmlConsultados, HeicDecodificado, HtmlImpreso, ImprimirHtml, IndiceHeic, PeticionMotor,
  RasterizarSvg, ResultadoMotor, SvgRasterizado, SvgVectorizado, VectorizarSvg,
} from './tipos';
import { ErrorMotor } from './tipos';
import { OPERACIONES_DE_IMAGEN } from './catalogo';

function solicitarHeic(indice: IndiceHeic): Promise<EntradaMotor | null> {
  return new Promise(resolve => {
    const recibir = ({ data }: MessageEvent<PeticionMotor | HeicDecodificado>) => {
      if ('tipo' in data && data.tipo === 'heic-decodificado' && data.indice === indice) {
        removeEventListener('message', recibir);
        resolve(data.entrada);
      }
    };
    addEventListener('message', recibir);
    postMessage({ tipo: 'solicitar-heic', indice });
  });
}

const solicitarSvg: RasterizarSvg = svg => new Promise(resolve => {
  const recibir = ({ data }: MessageEvent<PeticionMotor | HeicDecodificado | SvgRasterizado>) => {
    if ('tipo' in data && data.tipo === 'svg-rasterizado') {
      removeEventListener('message', recibir);
      resolve(data.png);
    }
  };
  addEventListener('message', recibir);
  postMessage({ tipo: 'solicitar-svg', svg });
});

const solicitarSvgVectorial: VectorizarSvg = svg => new Promise(resolve => {
  const recibir = ({ data }: MessageEvent<PeticionMotor | SvgVectorizado>) => {
    if ('tipo' in data && data.tipo === 'svg-vectorizado') {
      removeEventListener('message', recibir);
      resolve(data.grafico);
    }
  };
  addEventListener('message', recibir);
  postMessage({ tipo: 'solicitar-svg-vectorial', svg });
});

const solicitarEstilos: ConsultarEstilosHtml = (html, marca, consulta) => new Promise(resolve => {
  const recibir = ({ data }: MessageEvent<PeticionMotor | EstilosHtmlConsultados>) => {
    if ('tipo' in data && data.tipo === 'estilos-html-consultados') {
      removeEventListener('message', recibir);
      resolve(data.estilos);
    }
  };
  addEventListener('message', recibir);
  postMessage({ tipo: 'solicitar-estilos-html', html, marca, consulta });
});

const solicitarImpresion: ImprimirHtml = (html, ancho, alto) => new Promise(resolve => {
  const recibir = ({ data }: MessageEvent<PeticionMotor | HtmlImpreso>) => {
    if ('tipo' in data && data.tipo === 'html-impreso') {
      removeEventListener('message', recibir);
      resolve(data.pdf);
    }
  };
  addEventListener('message', recibir);
  postMessage({ tipo: 'solicitar-impresion-html', html, ancho, alto });
});

addEventListener('message', async ({ data }: MessageEvent<PeticionMotor | HeicDecodificado | SvgRasterizado | SvgVectorizado | EstilosHtmlConsultados | HtmlImpreso>) => {
  if ('tipo' in data) return;
  try {
    const avance = (hechos: number, total: number) => postMessage({ tipo: 'progreso', hechos, total });
    const avisarPreparado = () => postMessage({ tipo: 'busqueda-preparada' });
    let resultado: ResultadoMotor;
    if (data.slug === 'anonimizar-pdf/probar') resultado = { archivos: [], datos: await (await import('./patrones')).probarPatron(data.opciones, avisarPreparado) };
    else if (data.slug === 'visor-markdown/previsualizar') resultado = await (await import('./markdown')).visorMarkdown(data);
    else if (data.slug === 'generar-qr') resultado = await generarQr(data.opciones);
    else if (data.slug.startsWith('metadatos-bmp')) resultado = await (await import('./metadatos-bmp')).metadatosBmp(data);
    else if (data.slug.startsWith('metadatos-tiff')) resultado = await (await import('./metadatos-tiff')).metadatosTiff(data);
    else if (data.slug === 'zip') {
      resultado = await crearZip(data.archivos, String(data.opciones['name'] || 'resultados.zip'));
    } else {
      // Se sirve desde la APK, junto al .wasm; nunca se descarga de un CDN.
      const url = new URL('/assets/mupdf/mupdf.js', self.location.origin).href;
      const m: typeof MuPDF = await import(/* @vite-ignore */ url);
      if (data.slug === 'visor/guardar') {
        resultado = await (await import('./visor-pdf')).guardarVisorPdf(m, data);
        postMessage({ tipo: 'resultado', resultado });
        return;
      }
      if (['markdown-a-pdf', 'html-a-pdf', 'correo-a-pdf', 'epub-a-pdf'].includes(data.slug)) {
        await (await import('./fuente-reserva')).instalarFuenteDeReserva(m);
      }
      if (data.slug.startsWith('pdf-a-grises/')) {
        resultado = await (await import('./pdf-grises')).grisesPdf(m, data);
        postMessage({ tipo: 'resultado', resultado });
        return;
      }
      if (data.slug === 'a-markdown') {
        resultado = await (await import('./a-markdown')).aMarkdown(m, data, avance, solicitarSvg);
        postMessage({ tipo: 'resultado', resultado });
        return;
      }
      if (data.recursos?.['imagen_id']) {
        const recurso = data.recursos['imagen_id'];
        recurso.blob = await (await lienzoDeEntrada(m, recurso)).convertToBlob({ type: 'image/png' });
      }
      if (data.slug === 'anonimizar-pdf' || data.slug === 'anonimizar-pdf/inspeccionar') {
        const { anonimizar } = await import('./anonimizar');
        resultado = await anonimizar(m, data, avance, data.slug.endsWith('/inspeccionar') ? avisarPreparado : undefined);
      } else resultado = data.slug.startsWith('limpiar-metadatos') ? await (await import('./metadatos-pdf')).metadatosPdf(m, data, avance) : data.slug.startsWith('marca-de-tiempo') ? await (await import('./marca-tiempo')).fechaVisible(m, data, avance) : data.slug.startsWith('firmar-certificado/') ? await (await import('./apariencia-certificado')).aparienciaCertificado(m, data) : data.slug.startsWith('pdf-a-pdfa/') ? await (await import('./pdfa')).comprobarPdfa(m, data) : data.slug === 'ocr-pdf' ? await (await import('./ocr-pdf')).ocrPdf(m, data, avance) : data.slug === 'pdf-a-word' ? await (await import('./pdf-a-word')).pdfWord(m, data, avance) : data.slug.startsWith('pdf-a-epub') ? await (await import('./pdf-a-epub')).pdfEpub(m, data, avance) : data.slug.startsWith('extraer-tablas') ? await (await import('./extraer-tablas')).extraerTablas(m, data, avance) : data.slug === 'correo-a-pdf' ? await (await import('./correo')).correoPdf(m, data, avance) : ['comprimir-pdf', 'comprimir-pdf/minimo', 'comprimir-pdf/paso'].includes(data.slug) ? await (await import('./comprimir-pdf')).comprimirPdf(m, data, avance) : data.slug === 'comparar-pdf' ? await (await import('./comparar-pdf')).compararPdf(m, data, avance) : ['markdown-a-pdf', 'html-a-pdf'].includes(data.slug) ? await (await import('./documentos-texto')).convertirTexto(m, data, avance, { rasterizar: solicitarSvg, vectorizar: solicitarSvgVectorial, estilos: solicitarEstilos, imprimir: solicitarImpresion }) : ['firmar', 'firmar/preparar', 'firmar/previsualizar'].includes(data.slug) ? await firmarLocal(m, data, avance, solicitarHeic) : data.slug === 'leer-codigo/inspeccionar' ? await leerCodigos(m, data, avance, solicitarHeic) : data.slug === 'epub-a-pdf' ? await convertirEpub(m, data, avance) : OPERACIONES_DE_IMAGEN.has(data.slug)
        ? await ejecutarImagen(m, data, avance, solicitarHeic) : await ejecutarPdf(m, data, avance);
    }
    postMessage({ tipo: 'resultado', resultado });
  } catch (error) {
    postMessage({ tipo: 'error', mensaje: error instanceof Error ? error.message : 'No se ha podido procesar el archivo.',
      estado: error instanceof ErrorMotor ? error.estado : undefined, causa: causaInterna(error) });
  }
});
