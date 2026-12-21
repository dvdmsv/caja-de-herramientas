export type OrigenArchivo =
  { plataforma: 'windows'; ruta: string } |
  { plataforma: 'android'; idCarpeta: string } |
  { plataforma: 'web'; carpeta: FileSystemDirectoryHandle };

const origenes = new WeakMap<Blob, OrigenArchivo>();

export function anotarOrigen(archivo: Blob, origen: OrigenArchivo): void {
  origenes.set(archivo, origen);
}

export function origenDelArchivo(archivo: Blob): OrigenArchivo | undefined {
  return origenes.get(archivo);
}

function carpetaDeWindows(ruta: string): string {
  return ruta.slice(0, Math.max(ruta.lastIndexOf('\\'), ruta.lastIndexOf('/')) + 1);
}

export async function mismaCarpeta(primero: OrigenArchivo, otro?: OrigenArchivo): Promise<boolean> {
  if (!otro) return false;
  if (primero === otro) return true;
  if (primero.plataforma === 'windows' && otro.plataforma === 'windows') {
    return carpetaDeWindows(primero.ruta) === carpetaDeWindows(otro.ruta);
  }
  if (primero.plataforma === 'android' && otro.plataforma === 'android') {
    return primero.idCarpeta === otro.idCarpeta;
  }
  if (primero.plataforma === 'web' && otro.plataforma === 'web') {
    return primero.carpeta === otro.carpeta || await primero.carpeta.isSameEntry(otro.carpeta).catch(() => false);
  }
  return false;
}
