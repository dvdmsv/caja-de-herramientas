/**
 * El texto en líneas que no pasan de `maximo`, cortando entre palabras; una que no
 * cabe entera se corta por donde haga falta. Es `partir` de `backend/api/firma_digital.py`.
 */
export function partirLineas(texto: string, maximo: number, medir: (texto: string) => number): string[] {
  const lineas: string[] = [];
  let actual = '';
  for (const palabra of texto.split(/\s+/).filter(Boolean)) {
    const junta = actual ? `${actual} ${palabra}` : palabra;
    if (medir(junta) <= maximo) { actual = junta; continue; }
    if (actual) lineas.push(actual);
    actual = '';
    for (const letra of palabra) {
      if (actual && medir(actual + letra) > maximo) { lineas.push(actual); actual = ''; }
      actual += letra;
    }
  }
  return actual ? [...lineas, actual] : lineas;
}
