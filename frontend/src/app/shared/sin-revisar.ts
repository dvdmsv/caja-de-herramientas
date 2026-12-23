import type { SinRevisar } from '../core/api.service';

const MAXIMO_NOMBRES = 3;

/**
 * Los avisos de lo que «Anonimizar PDF» no mira en este documento. Los comparten
 * la herramienta y el visor, para que los dos digan lo mismo.
 */
export function avisosSinRevisar(datos: SinRevisar | undefined): string[] {
  const avisos: string[] = [];
  const adjuntos = datos?.adjuntos ?? [];
  if (adjuntos.length) {
    const nombres = adjuntos.slice(0, MAXIMO_NOMBRES).map(nombre => `«${nombre}»`).join(', ');
    const resto = adjuntos.length - MAXIMO_NOMBRES;
    avisos.push(`Lleva ${adjuntos.length === 1 ? 'un archivo adjunto' : `${adjuntos.length} archivos adjuntos`} `
      + `que no se ${adjuntos.length === 1 ? 'revisa' : 'revisan'}: ${nombres}${resto > 0 ? ` y ${resto} más` : ''}. `
      + '«Editar metadatos» puede quitarlos con la limpieza a fondo.');
  }
  if (datos?.firmas) {
    avisos.push(`Tiene ${datos.firmas === 1 ? 'una firma digital' : `${datos.firmas} firmas digitales`}. El certificado `
      + 'lleva el nombre de quien firmó, y a menudo su DNI, y sigue dentro del archivo aunque se tache la página.');
  }
  return avisos;
}
