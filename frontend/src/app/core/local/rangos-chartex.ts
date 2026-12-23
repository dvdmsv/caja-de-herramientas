import * as XLSX from 'xlsx';

const RANGO_LOCAL = /^(?:'((?:[^']|'')+)'|([^'!\[\]]+))!(\$?[a-z]{1,3}\$?[1-9]\d{0,6}(?::\$?[a-z]{1,3}\$?[1-9]\d{0,6})?)$/i;

export type LeerRangoChartEx = (formula: string, direccion?: string) => ReadonlyMap<number, string>[];

export function rangosChartEx(bytes: Uint8Array): LeerRangoChartEx {
  const libro = XLSX.read(bytes, { type: 'array', cellFormula: false, cellHTML: false });
  const nombres = new Map((libro.Workbook?.Names ?? []).filter(n => n.Sheet === undefined)
    .map(n => [n.Name.toLowerCase(), n.Ref]));
  return (formula, direccion) => {
    const referencia = formula.trim().replace(/^=/, '');
    const rango = RANGO_LOCAL.exec(nombres.get(referencia.toLowerCase()) ?? referencia);
    if (!rango) return [];
    const nombre = rango[1]?.replaceAll("''", "'") ?? rango[2];
    const hoja = libro.SheetNames.find(n => n.toLowerCase() === nombre.toLowerCase());
    if (!hoja) return [];
    const { s, e } = XLSX.utils.decode_range(rango[3].replaceAll('$', '').toUpperCase());
    if (e.r < s.r || e.c < s.c || e.r >= 1048576 || e.c >= 16384) return [];
    const porFilas = direccion === 'row' || direccion !== 'col' && s.r === e.r && s.c !== e.c;
    const niveles = new Map<number, Map<number, string>>();
    for (const [clave, celda] of Object.entries(libro.Sheets[hoja])) {
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(clave) || celda.v === undefined || celda.v === null) continue;
      const { r, c } = XLSX.utils.decode_cell(clave);
      if (r < s.r || r > e.r || c < s.c || c > e.c) continue;
      const columna = porFilas ? r - s.r : c - s.c;
      if (!niveles.has(columna)) niveles.set(columna, new Map());
      niveles.get(columna)!.set(porFilas ? c - s.c : r - s.r, String(celda.v));
    }
    return [...niveles].sort((a, b) => a[0] - b[0]).map(([, valores]) => valores);
  };
}
