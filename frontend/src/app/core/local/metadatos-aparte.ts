import type { CampoPng } from './textos-png';

/** Lo que Exiv2 no ve de un formato: cómo enseñarlo y cómo quitarlo antes de llamarlo. */
export interface MetadatosAparte {
  clave: string;
  campos: (blob: Blob) => Promise<CampoPng[]>;
  quitar: (blob: Blob, seleccion: string[] | null) => Promise<Blob>;
  /** Lo que haya que recomponer cuando Exiv2 ya ha escrito su copia. */
  rematar?: (antes: Blob, despues: Blob) => Promise<Blob>;
}

export async function metadatosAparte(nombre: string): Promise<MetadatosAparte | undefined> {
  if (/\.png$/i.test(nombre)) {
    const { camposDeTextoPng, sinTextosPng } = await import('./textos-png');
    return { clave: 'textos-png', campos: camposDeTextoPng, quitar: sinTextosPng };
  }
  if (/\.(jpe?g|jpe|jfif)$/i.test(nombre)) {
    const { OTROS_JPEG, camposDeBloquesJpeg, reajustarImagenesAnadidas, sinBloquesJpeg } = await import('./bloques-jpeg');
    return { clave: OTROS_JPEG, campos: camposDeBloquesJpeg, quitar: sinBloquesJpeg,
      rematar: reajustarImagenesAnadidas };
  }
  return undefined;
}
