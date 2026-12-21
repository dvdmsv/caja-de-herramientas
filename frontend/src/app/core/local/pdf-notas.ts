import type * as MuPDF from 'mupdf';
import type { DestinoPdf, LineaPdf, PaginaPdf, TramoPdf } from './estructura-pdf';

const LLAMADA = /^(?:[1-9][0-9]{0,2}|[*†‡]|\([1-9][0-9]{0,2}\)|\[[1-9][0-9]{0,2}\])$/;
const NOTA = /^\s*([1-9][0-9]{0,2}|[*†‡]|\([1-9][0-9]{0,2}\)|\[[1-9][0-9]{0,2}\])[.)]?\s+\S/;
// Estas marcas se reconocen por su escritura, sin mirar el tamaño ni la altura:
// el superíndice como carácter propio («hora¹») y el número entre signos («(1)»).
const MARCA_PROPIA = /([⁰¹²³⁴⁵⁶⁷⁸⁹]+|\([1-9][0-9]{0,2}\)|\[[1-9][0-9]{0,2}\])/;
const SOLO_MARCA_PROPIA = new RegExp(`^${MARCA_PROPIA.source}$`);
const ANTES_DE_LLAMADA = /[\p{L}.,;:)\]”»]$/u;
// Los exponentes de una medida («25 m³») se imprimen igual que una llamada.
const EXPONENTE = /(?:^|[\s\d/·])[kcdmµ]?m$/;
const NOTA_CON_SIGNO = /^\s*(?:[1-9][0-9]{0,2}|[*†‡]|\([1-9][0-9]{0,2}\)|\[[1-9][0-9]{0,2}\])[.)]\s+\S/;
const FRASE_CERRADA = /[.!?:;…][)\]»”"']*$/;

// Desde aquí hacia abajo, en proporción al alto de la página, se buscan las notas.
const PIE = 0.75;

const textoDe = (linea: LineaPdf) => linea.tramos.map(tramo => tramo.texto).join('');
const tamanoDe = (linea: LineaPdf) => Math.max(0, ...linea.tramos.filter(tramo => tramo.texto.trim()).map(tramo => tramo.tamano));
const inicioDelPie = ({ caja: [, arriba, , abajo] }: PaginaPdf) => arriba + (abajo - arriba) * PIE;

interface Llamada {
  linea: LineaPdf;
  indice: number;
  tamanoCuerpo: number;
}

interface LecturaNotas {
  pagina: PaginaPdf;
  referencias: Map<string, Llamada[]>;
  notas: Map<string, LineaPdf[]>;
  destinos: DestinoPdf[];
  cambios: Map<LineaPdf, LineaPdf>;
}

function agregar<T>(mapa: Map<string, T[]>, marca: string, valor: T): void {
  const valores = mapa.get(marca);
  if (valores) valores.push(valor);
  else mapa.set(marca, [valor]);
}

const sinVolados = (valor: string) => valor.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, c => c.normalize('NFKC'));

function separarMarcasPropias(linea: LineaPdf): LineaPdf {
  if (!MARCA_PROPIA.test(textoDe(linea))) return linea;
  return { ...linea, tramos: linea.tramos.flatMap(tramo => tramo.texto.split(MARCA_PROPIA).filter(Boolean)
    .map(texto => ({ ...tramo, texto }))) };
}

function elevada(marca: TramoPdf, vecino: TramoPdf): boolean {
  return LLAMADA.test(sinVolados(marca.texto).trim()) && (SOLO_MARCA_PROPIA.test(marca.texto) || (marca.tamano <= vecino.tamano * 0.85
    && marca.baseY !== undefined && vecino.baseY !== undefined && vecino.baseY - marca.baseY >= vecino.tamano * 0.18));
}

/** La marca de una nota impresa en superíndice, que suele ir pegada a su texto. */
function marcaElevada(linea: LineaPdf): string | undefined {
  const [marca, vecino] = linea.tramos.filter(tramo => tramo.texto.trim());
  return vecino && elevada(marca, vecino) ? sinVolados(marca.texto).trim() : undefined;
}

function abreNota(linea: LineaPdf, sinSigno = true): boolean {
  return !!linea.notaAlPie || !!marcaElevada(linea) || (sinSigno ? NOTA : NOTA_CON_SIGNO).test(textoDe(linea));
}

function marcar(nota: LineaPdf): LineaPdf {
  const tramos = [...nota.tramos];
  if (marcaElevada(nota)) {
    // «²2019 fue…» se leería «22019» al perder el superíndice.
    const indice = tramos.findIndex(tramo => tramo.texto.trim());
    const siguiente = tramos[indice + 1];
    if (!/\s$/.test(tramos[indice].texto) && !/^\s/.test(siguiente.texto)) {
      tramos[indice + 1] = { ...siguiente, texto: ' ' + siguiente.texto };
    }
  }
  return { ...nota, tramos, notaAlPie: true };
}

function leerMarcas(pagina: PaginaPdf): LecturaNotas {
  const referencias = new Map<string, Llamada[]>();
  const notas = new Map<string, LineaPdf[]>();
  const inicioPie = inicioDelPie(pagina);
  for (const linea of pagina.lineas) {
    if (linea.caja[1] >= inicioPie) {
      const marca = marcaElevada(linea) ?? NOTA.exec(textoDe(linea))?.[1];
      if (marca) agregar(notas, marca, linea);
      continue;
    }
    for (let indice = 1; indice < linea.tramos.length; indice++) {
      const tramo = linea.tramos[indice], previo = linea.tramos[indice - 1];
      const marca = sinVolados(tramo.texto).trim();
      const anterior = previo.texto.trimEnd();
      if (ANTES_DE_LLAMADA.test(anterior) && elevada(tramo, previo) && !(/^[23]$/.test(marca) && EXPONENTE.test(anterior))) {
        agregar(referencias, marca, { linea, indice, tamanoCuerpo: previo.tamano });
      }
    }
  }

  return { pagina, referencias, notas, destinos: [...pagina.destinos ?? []], cambios: new Map() };
}

function registrar({ pagina, destinos }: LecturaNotas, linea: LineaPdf): string {
  const [x0, y0, x1, y1] = linea.caja;
  const x = Math.round((x0 + x1) * 5) / 10, y = Math.round((y0 + y1) * 5) / 10;
  const existente = destinos.find(destino => destino.x === x && destino.y === y);
  if (existente) return `#${existente.id}`;
  const id = `pdf-dest-${pagina.numero}-${destinos.length + 1}`;
  destinos.push({ id, x, y });
  return `#${id}`;
}

function letraDeNota(linea: LineaPdf, tamanoCuerpo: number): boolean {
  return linea.tramos.every(tramo => !tramo.texto.trim() || tramo.tamano <= tamanoCuerpo * 0.82);
}

function enlazar(marca: string, { linea, indice }: Llamada, nota: LineaPdf,
  origen: LecturaNotas, destino: LecturaNotas): void {
  const marcadaNota = destino.cambios.get(nota);
  if (!marcadaNota?.notaAlPie) return;
  const indiceNota = marcadaNota.tramos.findIndex(tramo => tramo.texto.trim());
  const tramo = marcadaNota.tramos[indiceNota];
  const comienzo = tramo.texto.length - tramo.texto.trimStart().length;
  const fin = comienzo + marca.length;
  const llamada = linea.tramos[indice];
  if (llamada.enlace || tramo.enlace || sinVolados(tramo.texto.slice(comienzo, fin)) !== marca) return;

  const marcada = origen.cambios.get(linea) ?? { ...linea, tramos: [...linea.tramos] };
  marcada.tramos[indice] = { ...llamada, enlace: registrar(destino, nota) };
  origen.cambios.set(linea, marcada);
  const marcados: TramoPdf[] = [{ ...tramo, texto: tramo.texto.slice(0, fin), enlace: registrar(origen, linea) }];
  if (tramo.texto.slice(fin)) marcados.push({ ...tramo, texto: tramo.texto.slice(fin) });
  const tramos = [...marcadaNota.tramos];
  tramos.splice(indiceNota, 1, ...marcados);
  destino.cambios.set(nota, { ...marcadaNota, tramos });
}

const firmaDePie = (linea: LineaPdf) => `${textoDe(linea).trim().replace(/\p{Nd}+/gu, '#')}|${Math.round(linea.caja[1])}`;
const porAltura = (a: LineaPdf, b: LineaPdf) => a.caja[1] - b.caja[1] || a.caja[0] - b.caja[0];

/** Pasa a la nota los renglones que la continúan en la página y devuelve el último. */
function recoger(nota: LineaPdf, ultima: LineaPdf, seguidas: LineaPdf[], lineas: Set<LineaPdf>, derecha: number,
  pies: ReadonlyMap<string, number>): LineaPdf {
  const tamano = tamanoDe(nota), izquierda = nota.caja[0];
  for (const linea of [...lineas].sort(porAltura)) {
    if (linea.caja[1] <= ultima.caja[1] + tamano * 0.5 || Math.abs(linea.caja[0] - izquierda) >= tamano * 3) continue;
    const cerrada = FRASE_CERRADA.test(textoDe(ultima).trimEnd());
    const corta = ultima.caja[2] < derecha - (derecha - izquierda) * 0.25;
    // «17 de mayo» puede ser el renglón siguiente; «3. El código», otra nota.
    const otra = abreNota(linea, cerrada);
    if (linea.caja[1] - ultima.caja[3] >= tamano * 0.6 || Math.abs(tamanoDe(linea) - tamano) > 0.5 || otra
        || (cerrada && corta) || (pies.get(firmaDePie(linea)) ?? 0) > 1) break;
    seguidas.push(linea);
    lineas.delete(linea);
    ultima = linea;
  }
  return ultima;
}

/**
 * El renglón que sigue a una nota cortada por el final del folio.
 *
 * Unir dos textos ajenos es peor que dejar la nota en dos párrafos: sólo se
 * acepta si la frase quedó a medias y el pie siguiente la retoma.
 */
function continuacion(nota: LineaPdf, ultima: LineaPdf, lineas: Set<LineaPdf>, inicioPie: number,
  pies: ReadonlyMap<string, number>): LineaPdf | undefined {
  const tamano = tamanoDe(nota), ordenadas = [...lineas].sort(porAltura);
  const candidata = ordenadas.find(linea => linea.caja[1] >= inicioPie && (pies.get(firmaDePie(linea)) ?? 0) < 2);
  if (!candidata || abreNota(candidata, false)
      || Math.abs(tamanoDe(candidata) - tamano) > 0.5 || Math.abs(candidata.caja[0] - nota.caja[0]) >= tamano * 3) return;
  if (!textoDe(ultima).trimEnd().endsWith('-') && !/^\s*\p{Ll}/u.test(textoDe(candidata))) return;
  const encima = ordenadas.filter(linea => linea.caja[1] < candidata.caja[1]);
  const seguida = encima.some(linea => candidata.caja[1] - linea.caja[3] < tamano * 0.6 && Math.abs(tamanoDe(linea) - tamano) <= 0.5);
  return !seguida && encima.some(linea => tamano <= tamanoDe(linea) * 0.82) ? candidata : undefined;
}

function completarNotas(paginas: PaginaPdf[]): PaginaPdf[] {
  const pies = new Map<string, number>();
  for (const pagina of paginas) {
    const firmas = new Set(pagina.lineas.filter(linea => linea.caja[1] >= inicioDelPie(pagina)).map(firmaDePie));
    for (const firma of firmas) pies.set(firma, (pies.get(firma) ?? 0) + 1);
  }
  const completas = new Map<LineaPdf, { caja: MuPDF.Rect; seguidas: LineaPdf[] }>();
  let abierta: { nota: LineaPdf; ultima: LineaPdf; pagina: number } | undefined;
  const restantes = paginas.map(pagina => {
    const lineas = new Set(pagina.lineas);
    const derecha = pagina.lineas.reduce((maximo, linea) => Math.max(maximo, linea.caja[2]), 0);
    let nota: LineaPdf | undefined, ultima: LineaPdf | undefined;
    if (abierta?.pagina === pagina.numero - 1) {
      ultima = continuacion(abierta.nota, abierta.ultima, lineas, inicioDelPie(pagina), pies);
      if (ultima) {
        nota = abierta.nota;
        const { seguidas } = completas.get(nota)!;
        seguidas.push(ultima);
        lineas.delete(ultima);
        ultima = recoger(nota, ultima, seguidas, lineas, derecha, pies);
      }
    }
    for (const actual of pagina.lineas.filter(linea => linea.notaAlPie).sort(porAltura)) {
      const seguidas: LineaPdf[] = [];
      nota = actual;
      ultima = recoger(nota, nota, seguidas, lineas, derecha, pies);
      // La caja abarca sus renglones: de ella depende el orden de lectura.
      const caja: MuPDF.Rect = [nota.caja[0], nota.caja[1],
        seguidas.reduce((maximo, linea) => Math.max(maximo, linea.caja[2]), nota.caja[2]), ultima.caja[3]];
      completas.set(nota, { caja, seguidas });
    }
    abierta = nota && ultima && !FRASE_CERRADA.test(textoDe(ultima).trimEnd())
      && ultima.caja[2] >= derecha - (derecha - nota.caja[0]) * 0.25
      && ![...lineas].some(linea => linea.caja[1] > ultima!.caja[1] && abreNota(linea))
      ? { nota, ultima, pagina: pagina.numero } : undefined;
    return lineas;
  });
  return paginas.map((pagina, i) => ({ ...pagina, lineas: pagina.lineas.filter(linea => restantes[i].has(linea))
    .map(linea => completas.get(linea)?.seguidas.length ? { ...linea, ...completas.get(linea)! } : linea) }));
}

export function enlazarNotas(paginas: PaginaPdf[]): PaginaPdf[] {
  const lecturas = paginas.map(pagina => leerMarcas({ ...pagina, lineas: pagina.lineas.map(separarMarcasPropias) }));
  for (const lectura of lecturas) {
    for (const [marca, candidatas] of lectura.notas) {
      const llamadas = lectura.referencias.get(marca);
      if (!llamadas) continue;
      const tamanoCuerpo = llamadas.reduce((maximo, llamada) => Math.max(maximo, llamada.tamanoCuerpo), 0);
      for (const candidata of candidatas) {
        if (letraDeNota(candidata, tamanoCuerpo)) lectura.cambios.set(candidata, marcar(candidata));
      }
      if (candidatas.length === 1 && llamadas.length === 1) enlazar(marca, llamadas[0], candidatas[0], lectura, lectura);
    }
  }
  for (let i = 1; i < lecturas.length; i++) {
    const anterior = lecturas[i - 1], siguiente = lecturas[i];
    if (siguiente.pagina.numero !== anterior.pagina.numero + 1) continue;
    const [, arriba, , abajo] = anterior.pagina.caja;
    for (const [marca, referencias] of anterior.referencias) {
      const candidatas = siguiente.notas.get(marca);
      // El emparejamiento local tiene prioridad, incluso si es ambiguo.
      if (anterior.notas.has(marca) || siguiente.referencias.has(marca) || !candidatas?.length) continue;
      const tardias = referencias.filter(referencia => referencia.linea.caja[1] >= arriba + (abajo - arriba) * 0.60);
      if (!tardias.length) continue;
      const tamanoCuerpo = tardias.reduce((maximo, llamada) => Math.max(maximo, llamada.tamanoCuerpo), 0);
      for (const candidata of candidatas) {
        if (letraDeNota(candidata, tamanoCuerpo)) siguiente.cambios.set(candidata, marcar(candidata));
      }
      if (candidatas.length === 1 && referencias.length === 1) enlazar(marca, tardias[0], candidatas[0], anterior, siguiente);
    }
  }
  const enlazadas = lecturas.map(({ pagina, destinos, cambios }) => cambios.size
    ? { ...pagina, destinos, lineas: pagina.lineas.map(linea => cambios.get(linea) ?? linea) } : pagina);
  return lecturas.some(({ cambios }) => cambios.size) ? completarNotas(enlazadas) : enlazadas;
}
