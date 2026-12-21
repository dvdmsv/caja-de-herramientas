const PUNTOS_POR_UNIDAD: Record<string, number> = {
  px: 0.75, pt: 1, pc: 12, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, q: 72 / 101.6,
};

export function longitudCss(valor: string, base: number): number | undefined {
  const medida = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(px|pt|pc|in|cm|mm|q|%)?$/i.exec(valor);
  if (medida) {
    const unidad = medida[2]?.toLowerCase() ?? 'px';
    return Number(medida[1]) * (unidad === '%' ? base / 100 : PUNTOS_POR_UNIDAD[unidad]);
  }
  const calculo = /^calc\(([^ ]+)\s+([+-])\s+([^ ]+)\)$/.exec(valor);
  if (calculo) {
    const a = longitudCss(calculo[1], base), b = longitudCss(calculo[3], base);
    if (a !== undefined && b !== undefined) return calculo[2] === '+' ? a + b : a - b;
  }
  return undefined;
}

export function posicionCss(valor: string, espacio: number): number {
  const borde = /^(left|right|top|bottom)(?:\s+(.+))?$/.exec(valor);
  if (borde) {
    const desplazamiento = borde[2] ? longitudCss(borde[2], espacio) ?? 0 : 0;
    return /right|bottom/.test(borde[1]) ? espacio - desplazamiento : desplazamiento;
  }
  return valor === 'center' ? espacio / 2 : longitudCss(valor, espacio) ?? 0;
}
