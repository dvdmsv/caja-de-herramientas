import type { DocumentoPdf } from '../../core/pdf.service';
import { Zip, ZipPassThrough } from 'fflate';

/**
 * Imprimir el documento desde el visor.
 *
 * Se dibuja cada página en el navegador y se imprimen como imágenes desde un
 * `iframe` oculto. No se manda el PDF al visor de PDF del navegador: en la
 * aplicación de Windows no lo hay, y en un móvil Android tampoco. 150 ppp es lo
 * que piden las impresoras de oficina para que el texto salga limpio sin que
 * cien páginas se coman la memoria.
 *
 * Lo que tenga cambios sin guardar lo prepara antes el servidor (el visor le
 * pide el PDF ya editado), así que lo impreso es exactamente lo que se
 * guardaría: tachados de verdad, textos, campos y páginas giradas o quitadas.
 */

const PPP = 150;

async function conCancelacion<T>(promesa: Promise<T>, senal: AbortSignal): Promise<T> {
  let cancelar!: () => void;
  const interrupcion = new Promise<never>((_, rechazar) => { cancelar = () => rechazar(senal.reason); });
  if (senal.aborted) cancelar();
  else senal.addEventListener('abort', cancelar, { once: true });
  try { return await Promise.race([promesa, interrupcion]); }
  finally { senal.removeEventListener('abort', cancelar); }
}

async function* imagenesDeImpresion(documento: DocumentoPdf, senal: AbortSignal): AsyncGenerator<Blob> {
  for (let numero = 1; numero <= documento.paginas; numero++) {
    senal.throwIfAborted();
    const lienzo = await documento.lienzoDeImpresion(numero, PPP, senal);
    let imagen: Blob;
    try {
      imagen = await conCancelacion(new Promise<Blob>((resolver, rechazar) =>
        lienzo.toBlob(blob => (blob ? resolver(blob) : rechazar(new Error('Sin imagen'))), 'image/png')), senal);
    } finally {
      lienzo.width = 0;
      lienzo.height = 0;
    }
    senal.throwIfAborted();
    yield imagen;
  }
}

/** Dibuja todas las páginas y devuelve sus imágenes, como direcciones `blob:`. */
export async function paginasParaImprimir(documento: DocumentoPdf,
                                          alProgresar: (hechas: number) => void,
                                          senal: AbortSignal): Promise<string[]> {
  const urls: string[] = [];
  try {
    for await (const imagen of imagenesDeImpresion(documento, senal)) {
      urls.push(URL.createObjectURL(imagen));
      alProgresar(urls.length);
    }
    return urls;
  } catch (err) {
    urls.forEach(url => URL.revokeObjectURL(url));
    throw err;
  }
}

/** Las páginas para el servicio de impresión Android. Cada PNG ya está comprimido. */
export async function prepararImpresionAndroid(documento: DocumentoPdf, alProgresar: (hechas: number) => void,
                                               senal: AbortSignal): Promise<Blob> {
  const bloques: BlobPart[] = [];
  const zip = new Zip((error, bloque) => {
    if (error) throw error;
    bloques.push(new Uint8Array(bloque));
  });
  let numero = 0;
  for await (const imagen of imagenesDeImpresion(documento, senal)) {
    const bytes = await conCancelacion(imagen.arrayBuffer(), senal);
    senal.throwIfAborted();
    const pagina = new ZipPassThrough(`${numero}.png`);
    zip.add(pagina);
    pagina.push(new Uint8Array(bytes), true);
    alProgresar(++numero);
  }
  zip.end();
  return new Blob(bloques, { type: 'application/zip' });
}

/**
 * Abre el diálogo de imprimir con esas imágenes, una por hoja y encajada en
 * ella, y lo limpia todo al cerrarse. Resuelve cuando el diálogo se ha abierto.
 */
export async function imprimirImagenes(urls: string[], titulo: string, senal: AbortSignal): Promise<void> {
  const marco = document.createElement('iframe');
  marco.setAttribute('aria-hidden', 'true');
  Object.assign(marco.style, { position: 'fixed', right: '0', bottom: '0', width: '0',
                               height: '0', border: '0', visibility: 'hidden' });
  document.body.append(marco);

  let plazo: ReturnType<typeof setTimeout> | undefined;
  const limpiar = () => {
    clearTimeout(plazo);
    urls.forEach(url => URL.revokeObjectURL(url));
    marco.remove();
  };
  try {
    senal.throwIfAborted();
    const ventana = marco.contentWindow!;
    const doc = marco.contentDocument!;
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title></title><style>
    @page { margin: 0; }
    html, body { margin: 0; padding: 0; }
    img { display: block; width: 100%; height: 100vh; object-fit: contain;
          break-after: page; page-break-after: always; }
    img:last-child { break-after: auto; page-break-after: auto; }
  </style></head><body></body></html>`);
    doc.close();
    // El título del documento es el nombre que propone «Guardar como PDF».
    doc.title = titulo;
    const imagenes = urls.map(url => {
      const imagen = doc.createElement('img');
      imagen.src = url;
      doc.body.append(imagen);
      return imagen;
    });
    await conCancelacion(Promise.all(imagenes.map(imagen => imagen.decode())), senal);
    senal.throwIfAborted();

    ventana.addEventListener('afterprint', () => setTimeout(limpiar, 0), { once: true });
    // Límite para los navegadores que no avisan al cerrar el diálogo.
    plazo = setTimeout(limpiar, 10 * 60 * 1000);
    ventana.focus();
    ventana.print();
  } catch (error) {
    limpiar();
    throw error;
  }
}
