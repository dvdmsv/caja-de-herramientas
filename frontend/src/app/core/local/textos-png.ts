/**
 * Los textos sueltos de un PNG: autor, título, programa, o las instrucciones con
 * las que se generó la imagen. Exiv2 sólo conoce la descripción y los deja donde
 * estaban sin decirlo. La misma lista está en `metadatos_contenedores.py`.
 */
const CLAVES: Record<string, string | null> = {
  'Raw profile type exif': null, 'Raw profile type APP1': null, 'XML:com.adobe.xmp': null,
  'Raw profile type xmp': null, 'Raw profile type iptc': null, 'Raw profile type icc': null,
  'Raw profile type icm': null, Description: null, Comment: 'comentario', comment: 'comentario',
};
const FIRMA = [137, 80, 78, 71, 13, 10, 26, 10];
const VENTANA = 256 * 1024;

interface BloquePng { desde: number; hasta: number; clave: string; nombre: string }

/** Recorre el PNG por ventanas: los píxeles no se llegan a leer. */
async function bloquesDeTexto(blob: Blob): Promise<BloquePng[]> {
  let inicio = 0, ventana = new Uint8Array(await blob.slice(0, VENTANA).arrayBuffer());
  if (FIRMA.some((byte, i) => ventana[i] !== byte)) return [];
  const encontrados: BloquePng[] = [];
  for (let desde = 8; desde + 12 <= blob.size;) {
    if (desde + 96 > inicio + ventana.length && inicio + ventana.length < blob.size) {
      inicio = desde;
      ventana = new Uint8Array(await blob.slice(inicio, inicio + VENTANA).arrayBuffer());
    }
    const en = desde - inicio;
    const tamano = new DataView(ventana.buffer).getUint32(en);
    const tipo = String.fromCharCode(...ventana.subarray(en + 4, en + 8));
    const hasta = desde + tamano + 12;
    if (hasta > blob.size || tipo === 'IEND') break;
    if (tipo === 'tIME') encontrados.push({ desde, hasta, clave: 'textos-png', nombre: 'fecha de guardado' });
    if (tipo === 'tEXt' || tipo === 'zTXt' || tipo === 'iTXt') {
      const texto = String.fromCharCode(...ventana.subarray(en + 8, en + 8 + Math.min(tamano, 80)));
      const nombre = texto.includes('\0') ? texto.slice(0, texto.indexOf('\0')) : tipo;
      const clave = Object.hasOwn(CLAVES, nombre) ? CLAVES[nombre] : 'textos-png';
      if (clave) encontrados.push({ desde, hasta, clave, nombre });
    }
    desde = hasta;
  }
  return encontrados;
}

export interface CampoPng { clave: string; etiqueta: string; valor: string; texto: string; editable: boolean }

export async function camposDeTextoPng(blob: Blob): Promise<CampoPng[]> {
  const bloques = await bloquesDeTexto(blob);
  const nombres = [...new Set(bloques.filter(b => b.clave === 'textos-png').map(b => b.nombre))].join(', ');
  const campos: CampoPng[] = [];
  if (bloques.some(b => b.clave === 'comentario')) {
    campos.push({ clave: 'comentario', etiqueta: 'Comentario', valor: 'un bloque incrustado en el archivo', texto: '', editable: false });
  }
  if (nombres) {
    campos.push({ clave: 'textos-png', etiqueta: 'Textos del PNG', editable: false, texto: '',
      valor: nombres.length > 120 ? nombres.slice(0, 119) + '…' : nombres });
  }
  return campos;
}

/** Quita los textos elegidos, o todos con `null`, y copia el resto byte a byte. */
export async function sinTextosPng(blob: Blob, seleccion: string[] | null): Promise<Blob> {
  const sobran = (await bloquesDeTexto(blob)).filter(b => !seleccion || seleccion.includes(b.clave));
  if (!sobran.length) return blob;
  const partes: Blob[] = [];
  let cursor = 0;
  for (const { desde, hasta } of sobran) {
    partes.push(blob.slice(cursor, desde));
    cursor = hasta;
  }
  return new Blob([...partes, blob.slice(cursor)], { type: blob.type });
}
