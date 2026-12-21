import type * as MuPDF from 'mupdf';

interface ColumnasPdf<T> {
  inicio: number;
  fin: number;
  izquierda: T[];
  derecha: T[];
  derechaX: number;
  finY: number;
  coincidencias: number;
}

/** Un canal vertical común permite leer un bloque entero antes de saltar de columna. */
export function detectarColumnas<T extends { tipo: string; caja: MuPDF.Rect }>(
  elementos: readonly T[], x0: number, ancho: number,
): ColumnasPdf<T>[] {
  const margenes = new Map<number, MuPDF.Rect[]>();
  for (const { tipo, caja } of elementos) {
    if (tipo !== 'parrafo') continue;
    const x = Math.round(caja[0] / 4) * 4;
    if (x <= x0 + ancho * .25 || x >= x0 + ancho * .8) continue;
    const grupo = margenes.get(x);
    if (grupo) grupo.push(caja);
    else margenes.set(x, [caja]);
  }
  const candidatos: ColumnasPdf<T>[] = [];
  for (const [frontera, anclas] of margenes) {
    if (anclas.length < 3) continue;
    const derechaX = anclas.reduce((x, caja) => Math.min(x, caja[0]), Infinity);
    const altoRenglon = anclas[0][3] - anclas[0][1];
    const hueco = 2 * altoRenglon;
    const canalMinimo = Math.max(3, altoRenglon / 3);
    const estaALaIzquierda = ({ caja }: T) => caja[2] <= derechaX - canalMinimo;
    let inicio = 0;
    const cerrarBloque = (limite: number) => {
      const segmento = elementos.slice(inicio, limite);
      const alineadas = segmento.filter(e => e.tipo === 'parrafo' && Math.abs(e.caja[0] - frontera) < 4);
      if (alineadas.length < 3) return;
      const [primera, ultima] = [alineadas[0].caja[1], alineadas.at(-1)!.caja[3]];
      const cercanas = segmento.filter(e => e.tipo === 'parrafo' && estaALaIzquierda(e) &&
        e.caja[3] > primera - 3 && e.caja[1] < ultima + 3);
      if (cercanas.length < 3) return;
      const inicioY = Math.min(primera, cercanas[0].caja[1]);
      let finY = Math.max(ultima, cercanas.at(-1)!.caja[3]);
      let desde = inicio + segmento.findIndex(e => e.caja[3] > inicioY);
      let hasta = desde;
      // Incluye el comienzo o el final de una columna más larga cuando sigue
      // pegada al cuerpo. Los huecos dentro del cuerpo no cambian su orden.
      while (desde > inicio && elementos[desde].caja[1] - elementos[desde - 1].caja[3] <= hueco) desde--;
      while (hasta < limite && elementos[hasta].caja[1] - finY <= hueco) {
        finY = Math.max(finY, elementos[hasta].caja[3]);
        hasta++;
      }
      const izquierda: T[] = [], derecha: T[] = [];
      for (let i = desde; i < hasta; i++) (estaALaIzquierda(elementos[i]) ? izquierda : derecha).push(elementos[i]);
      candidatos.push({
        inicio: desde, fin: hasta, izquierda, derecha, derechaX, finY,
        coincidencias: Math.min(alineadas.length, cercanas.length),
      });
    };
    for (const [i, elemento] of elementos.entries()) {
      // El texto o una figura que cruza el canal separa zonas de la página.
      if (!estaALaIzquierda(elemento) && elemento.caja[0] < derechaX - 2) {
        cerrarBloque(i);
        inicio = i + 1;
      }
    }
    cerrarBloque(elementos.length);
  }
  const bloques: ColumnasPdf<T>[] = [];
  candidatos.sort((a, b) => b.coincidencias - a.coincidencias || a.inicio - b.inicio);
  for (const candidato of candidatos) {
    if (!bloques.some(bloque => bloque.inicio < candidato.fin && candidato.inicio < bloque.fin)) bloques.push(candidato);
  }
  return bloques.sort((a, b) => a.inicio - b.inicio);
}
