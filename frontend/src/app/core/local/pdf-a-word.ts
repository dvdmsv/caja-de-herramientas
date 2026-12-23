import type * as MuPDF from 'mupdf';
import {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, ImageRun, WidthType,
  PageOrientation, SectionType, TableLayoutType, LineRuleType, Column, ColumnBreak, TableBorders, Tab, TabStopType,
  AlignmentType, HeightRule, Bookmark, BookmarkStart, BookmarkEnd, ExternalHyperlink, InternalHyperlink,
  type ISectionOptions, type ParagraphChild,
} from 'docx';
import { abrirPdf, base } from './pdf';
import { buscarDestino, estructuraPdf, dentro, uneParrafos, type PaginaPdf, type LineaPdf, type TablaPdf, type ImagenPdf } from './estructura-pdf';
import { CUOTA_LOCAL } from './catalogo';
import { detectarColumnas } from './pdf-columnas';
import { agruparCeldasAlineadas, centroVertical } from './pdf-tablas-alineadas';
import type { PeticionMotor, ResultadoMotor } from './tipos';

type LineaWord = LineaPdf & { marcadores?: Bookmark[] };

type Elemento = { caja: MuPDF.Rect; marcadores?: Bookmark[] } & (
  { tipo: 'parrafo'; lineas: LineaPdf[] }
  | { tipo: 'tabla'; tabla: TablaPdf; sinBordes?: boolean; cabecera?: boolean; ejes?: (EjeCelda | undefined)[] }
  | { tipo: 'imagen'; imagen: ImagenPdf }
  | { tipo: 'fila'; izquierda: LineaPdf[]; derecha: LineaPdf[]; tabulador: number; alinearDerecha: boolean }
);

// Word admite hasta 22 pulgadas por lado. Si el PDF es más grande, se escala entero.
const LADO_MAXIMO_WORD = 22 * 72;

// docx 9.5 asigna el mismo identificador numérico al crear cada Bookmark.
class MarcadorWord extends Bookmark {
  override readonly start: BookmarkStart;
  override readonly end: BookmarkEnd;

  constructor(nombre: string, numero: number) {
    super({ id: nombre, children: [] });
    this.start = new BookmarkStart(nombre, numero);
    this.end = new BookmarkEnd(numero);
  }
}

interface EjeCelda { lado: 'right' | 'center'; posicion: number }

function ejeDeColumna(cajas: MuPDF.Rect[]): EjeCelda | undefined {
  const centros = cajas.map(caja => (caja[0] + caja[2]) / 2);
  const derechos = cajas.map(caja => caja[2]);
  const amplitud = (valores: number[]) => Math.max(...valores) - Math.min(...valores);
  if (amplitud(cajas.map(caja => caja[0])) <= 2) return undefined;
  if (amplitud(derechos) <= 2) return { lado: AlignmentType.RIGHT, posicion: Math.max(...derechos) };
  if (amplitud(centros) <= 2) return { lado: AlignmentType.CENTER, posicion: (Math.min(...centros) + Math.max(...centros)) / 2 };
  return undefined;
}

function alineacionSinBordes(lineas: LineaPdf[], pagina: number) {
  const { grupos, consumidas } = agruparCeldasAlineadas(lineas);
  const elementos: Elemento[] = [];
  for (const { renglones: grupo, cajas, filas, cabecera } of grupos) {
    const primera = grupo[0];
    const columnas = cajas.length;
    if (columnas === 2) {
      const alinearDerecha = grupo.every(fila => cajas[1][2] - fila.celdas[1].caja[2] <= 3);
      for (const fila of grupo) {
        const [izquierda, derecha] = fila.celdas;
        elementos.push({ tipo: 'fila', caja: fila.caja, izquierda: izquierda.lineas, derecha: derecha.lineas,
          tabulador: derecha.caja[alinearDerecha ? 2 : 0], alinearDerecha });
      }
    } else {
      const izq = cajas[0][0], der = cajas.at(-1)![2];
      const limites = [izq, ...cajas.slice(1).map((caja, i) => (cajas[i][2] + caja[0]) / 2), der];
      const caja: MuPDF.Rect = [izq, primera.caja[1], der, grupo.at(-1)!.caja[3]];
      const cuerpo = cabecera ? grupo.slice(1) : grupo;
      const ejes = cajas.map((_, columna) => ejeDeColumna(cuerpo.map(fila => fila.celdas[columna].caja)));
      const tabla: TablaPdf = {
        pagina, caja, filas, anchos: limites.slice(1).map((x, i) => x - limites[i]),
        altos: grupo.map((fila, i) => (grupo[i + 1]?.caja[1] ?? fila.caja[3]) - fila.caja[1]),
        celdas: grupo.map(fila => fila.celdas.map(({ lineas }, columna) => ({
          columna, extensionColumnas: 1, extensionFilas: 1, lineas,
        }))),
      };
      elementos.push({ tipo: 'tabla', caja, tabla, sinBordes: true, cabecera, ejes });
    }
  }
  return { elementos, consumidas };
}

function elementosDePagina(pagina: PaginaPdf): Elemento[] {
  const lineas = pagina.lineas.filter(linea => !pagina.tablas.some(tabla => dentro(linea, tabla.caja)));
  const alineadas = alineacionSinBordes(lineas, pagina.numero);
  const elementos: Elemento[] = [
    ...pagina.tablas.map(tabla => ({ tipo: 'tabla' as const, caja: tabla.caja, tabla })),
    ...pagina.imagenes.map(imagen => ({ tipo: 'imagen' as const, caja: imagen.caja, imagen })),
    ...alineadas.elementos,
    ...lineas.filter(linea => !alineadas.consumidas.has(linea))
      .map(linea => ({ tipo: 'parrafo' as const, caja: linea.caja, lineas: [linea] })),
  ];
  return elementos.sort((a, b) => a.caja[1] - b.caja[1] || a.caja[0] - b.caja[0]);
}

function agruparParrafos(elementos: Elemento[], izquierda: number, derecha: number): Elemento[] {
  const agrupados: Elemento[] = [];
  for (const elemento of elementos) {
    const anterior = agrupados.at(-1);
    if (anterior?.tipo === 'parrafo' && elemento.tipo === 'parrafo') {
      const ultima = anterior.lineas.at(-1)!, siguiente = elemento.lineas[0];
      if (ultima.bloque === siguiente.bloque && Math.abs(ultima.tramos[0].tamano - siguiente.tramos[0].tamano) < .5 &&
          uneParrafos(ultima, siguiente, derecha, izquierda)) {
        anterior.lineas.push(siguiente);
        anterior.caja = [
          Math.min(anterior.caja[0], elemento.caja[0]), anterior.caja[1],
          Math.max(anterior.caja[2], elemento.caja[2]), Math.max(anterior.caja[3], elemento.caja[3]),
        ];
        if (elemento.marcadores) (anterior.marcadores ??= []).push(...elemento.marcadores);
        continue;
      }
    }
    agrupados.push(elemento);
  }
  return agrupados;
}

function nombreMarcador(id: string): string {
  return id.replaceAll('-', '_');
}

function hipervinculo(enlace: { link: string; children: TextRun[] }): ParagraphChild {
  return enlace.link.startsWith('#')
    ? new InternalHyperlink({ anchor: nombreMarcador(enlace.link.slice(1)), children: enlace.children })
    : new ExternalHyperlink(enlace);
}

function tramosDeLineas(lineas: LineaWord[], factor: number, conservarSaltos = false): ParagraphChild[] {
  const hijos: ParagraphChild[] = [];
  let enlace: { link: string; children: TextRun[] } | undefined;
  for (const [i, linea] of lineas.entries()) {
    if (linea.marcadores) {
      if (enlace) hijos.push(hipervinculo(enlace));
      enlace = undefined;
      hijos.push(...linea.marcadores);
    }
    for (const [j, tramo] of linea.tramos.entries()) {
      const inicioLinea = i > 0 && j === 0;
      const salto = conservarSaltos && inicioLinea &&
        centroVertical(linea.caja) - centroVertical(lineas[i - 1].caja) > (linea.caja[3] - linea.caja[1]) / 2;
      const separador = inicioLinea && !salto && !/^\s/.test(tramo.texto) &&
        !/\s$/.test(lineas[i - 1].tramos.at(-1)!.texto) ? ' ' : '';
      const run = new TextRun({
        text: separador + tramo.texto, bold: tramo.negrita, italics: tramo.cursiva,
        size: Math.max(2, Math.round(tramo.tamano * 2 * factor)),
        font: tramo.mono ? 'Courier New' : 'Calibri', color: tramo.color,
        break: salto ? 1 : undefined,
      });
      if (enlace && tramo.enlace !== enlace.link) {
        hijos.push(hipervinculo(enlace));
        enlace = undefined;
      }
      if (tramo.enlace) {
        enlace ??= { link: tramo.enlace, children: [] };
        enlace.children.push(run);
      } else hijos.push(run);
    }
  }
  if (enlace) hijos.push(hipervinculo(enlace));
  return hijos;
}

function parrafoDeLineas(lineas: LineaPdf[], sangria: number, antes: number, factor: number, marcadores: Bookmark[]): Paragraph {
  const primera = lineas[0].caja;
  const paso = lineas.length === 1 ? primera[3] - primera[1]
    : (lineas.at(-1)!.caja[1] - primera[1]) / (lineas.length - 1);
  return new Paragraph({
    children: [...marcadores, ...tramosDeLineas(lineas, factor)], indent: { left: sangria },
    spacing: { before: antes, after: 0, line: Math.max(20, Math.round(paso * 20 * factor)), lineRule: LineRuleType.EXACT },
  });
}

function parrafoDeCelda(lineas: LineaPdf[] | undefined, limites: [number, number, number], factor: number,
                        texto: string, sinBordes?: boolean, eje?: EjeCelda, marcadores: Bookmark[] = []): Paragraph {
  if (!lineas?.length) return new Paragraph({ children: [...marcadores, new TextRun(texto)], spacing: { before: 0, after: 0 } });
  const [izquierda, derecha, superior] = limites;
  const twips = (puntos: number) => Math.round(Math.max(0, puntos) * 20 * factor);
  const x0 = Math.min(...lineas.map(linea => linea.caja[0]));
  const x1 = Math.max(...lineas.map(linea => linea.caja[2]));
  const margenIzquierdo = x0 - izquierda, margenDerecho = derecha - x1;
  const centro = (x0 + x1) / 2;
  let alignment: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT;
  if (sinBordes) {
    if (eje && Math.abs(eje.posicion - (eje.lado === AlignmentType.RIGHT ? x1 : centro)) <= 2) alignment = eje.lado;
  } else if (margenIzquierdo >= 2 && Math.abs(margenIzquierdo - margenDerecho) <= 2) alignment = AlignmentType.CENTER;
  else if (margenIzquierdo - margenDerecho > 2 && margenDerecho <= margenIzquierdo / 2) alignment = AlignmentType.RIGHT;

  const diferenciaCentro = margenIzquierdo - margenDerecho;
  const indent = alignment === AlignmentType.RIGHT ? { right: twips(margenDerecho) }
    : alignment === AlignmentType.CENTER ? { left: twips(diferenciaCentro), right: twips(-diferenciaCentro) }
    : { left: twips(margenIzquierdo) };
  const alto = Math.max(...lineas.map(linea => linea.caja[3] - linea.caja[1]));
  return new Paragraph({
    alignment, indent, children: [...marcadores, ...tramosDeLineas(lineas, factor, true)],
    spacing: { before: twips(lineas[0].caja[1] - superior), after: 0, line: Math.max(20, twips(alto)), lineRule: LineRuleType.EXACT },
  });
}

function tablaEditable({ tabla, sinBordes, cabecera, ejes, marcadores }: Extract<Elemento, { tipo: 'tabla' }>,
                       sangria: number, factor: number): Table {
  const twips = (puntos: number) => Math.max(1, Math.round(puntos * 20 * factor));
  const anchos = tabla.anchos.map(twips);
  const xs = [tabla.caja[0]], ys = [tabla.caja[1]];
  for (const ancho of tabla.anchos) xs.push(xs.at(-1)! + ancho);
  for (const alto of tabla.altos ?? []) ys.push(ys.at(-1)! + alto);
  return new Table({
    columnWidths: anchos, layout: TableLayoutType.FIXED,
    width: { size: anchos.reduce((total, ancho) => total + ancho, 0), type: WidthType.DXA },
    indent: { size: sangria, type: WidthType.DXA },
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    borders: sinBordes ? TableBorders.NONE : undefined,
    rows: tabla.celdas.map((fila, i) => new TableRow({
      tableHeader: cabecera && i === 0 ? true : undefined,
      height: tabla.altos ? { value: twips(tabla.altos[i]), rule: HeightRule.ATLEAST } : undefined,
      children: fila.map(({ columna, extensionColumnas, extensionFilas, lineas }, celda) => new TableCell({
        columnSpan: extensionColumnas, rowSpan: extensionFilas,
        children: [parrafoDeCelda(lineas, [xs[columna], xs[columna + extensionColumnas], ys[i] ?? tabla.caja[1]],
          factor, tabla.filas[i][columna], sinBordes, ejes?.[columna], i === 0 && celda === 0 ? marcadores : undefined)],
      })),
    })),
  });
}

function contenido(elementos: Elemento[], izquierda: number, derecha: number, superior: number,
                   factor: number, marcadoresPaginaVacia: Bookmark[] = []): (Paragraph | Table)[] {
  const twips = (puntos: number) => Math.round(puntos * 20 * factor);
  const children: (Paragraph | Table)[] = [];
  let fin = superior;
  for (const elemento of agruparParrafos(elementos, izquierda, derecha)) {
    const marcadores = elemento.marcadores ?? [];
    const sangria = twips(Math.max(0, elemento.caja[0] - izquierda));
    const antes = twips(Math.max(0, elemento.caja[1] - fin));
    if (elemento.tipo === 'parrafo') {
      children.push(parrafoDeLineas(elemento.lineas, sangria, antes, factor, marcadores));
    } else if (elemento.tipo === 'fila') {
      children.push(new Paragraph({
        children: [...marcadores, ...tramosDeLineas(elemento.izquierda, factor), new TextRun({ children: [new Tab()] }),
          ...tramosDeLineas(elemento.derecha, factor)],
        indent: { left: sangria },
        tabStops: [{ type: elemento.alinearDerecha ? TabStopType.RIGHT : TabStopType.LEFT, position: twips(elemento.tabulador - izquierda) }],
        spacing: { before: antes, after: 0, line: Math.max(20, twips(elemento.caja[3] - elemento.caja[1])), lineRule: LineRuleType.EXACT },
      }));
    } else if (elemento.tipo === 'tabla') {
      if (antes > 20) children.push(new Paragraph({ spacing: { line: antes, after: 0, lineRule: LineRuleType.EXACT } }));
      children.push(tablaEditable(elemento, sangria, factor));
    } else {
      const [x, y, derecha, abajo] = elemento.caja;
      if (derecha <= x || abajo <= y) continue;
      children.push(new Paragraph({
        indent: { left: sangria }, spacing: { before: antes, after: 0 },
        children: [...marcadores, new ImageRun({ type: 'png', data: elemento.imagen.datos, transformation: {
          width: Math.max(1, Math.round((derecha - x) * factor * 96 / 72)),
          height: Math.max(1, Math.round((abajo - y) * factor * 96 / 72)),
        } })],
      }));
    }
    fin = Math.max(fin, elemento.caja[3]);
  }
  if (!children.length) children.push(new Paragraph({ children: marcadoresPaginaVacia, spacing: { line: 20, lineRule: LineRuleType.EXACT } }));
  return children;
}

function secciones(pagina: PaginaPdf, siguienteMarcador: () => number): ISectionOptions[] {
  const elementos = elementosDePagina(pagina);
  const lineasDeElemento = (elemento: Elemento): LineaWord[] => {
    switch (elemento.tipo) {
      case 'parrafo': return elemento.lineas;
      case 'fila': return [...elemento.izquierda, ...elemento.derecha];
      case 'tabla': return elemento.tabla.celdas.flatMap(fila => fila.flatMap(celda => celda.lineas ?? []));
      case 'imagen': return [];
    }
  };
  const marcadoresPaginaVacia: Bookmark[] = [];
  for (const destino of pagina.destinos ?? []) {
    const marcador = new MarcadorWord(nombreMarcador(destino.id), siguienteMarcador());
    const elemento = buscarDestino(elementos, destino);
    if (elemento) {
      const destinoEditable = buscarDestino(lineasDeElemento(elemento), destino) ?? elemento;
      (destinoEditable.marcadores ??= []).push(marcador);
    } else marcadoresPaginaVacia.push(marcador);
  }
  const [x0, y0, x1, y1] = pagina.caja, ancho = x1 - x0, alto = y1 - y0;
  const factor = Math.min(1, LADO_MAXIMO_WORD / Math.max(ancho, alto));
  const twips = (puntos: number) => Math.round(puntos * 20 * factor);
  const minimo = elementos.reduce((min, elemento) => Math.min(min, elemento.caja[0]), x1);
  const maximo = elementos.reduce((max, elemento) => Math.max(max, elemento.caja[2]), x0);
  const inferior = elementos.reduce((max, elemento) => Math.max(max, elemento.caja[3]), y0);
  const izquierda = elementos.length ? Math.max(x0, minimo) : x0;
  const superior = Math.max(y0, elementos[0]?.caja[1] ?? y0);
  const derecha = elementos.length ? Math.min(x1, maximo + 8) : x1;
  const horizontal = ancho > alto;
  const page = {
    size: { width: twips(Math.min(ancho, alto)), height: twips(Math.max(ancho, alto)),
      orientation: horizontal ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
    margin: {
      left: twips(izquierda - x0), right: twips(Math.max(0, x1 - derecha)),
      top: twips(superior - y0), bottom: elementos.length ? twips(Math.max(0, y1 - inferior - 24)) : 0,
      header: 0, footer: 0,
    },
  };
  const seccionesPagina: ISectionOptions[] = [];
  let cursor = 0, finY = superior;
  const tipoSeccion = () => seccionesPagina.length ? SectionType.CONTINUOUS : SectionType.NEXT_PAGE;
  const agregarTextoCompleto = (fin: number) => {
    const texto = elementos.slice(cursor, fin);
    seccionesPagina.push({
      properties: { type: tipoSeccion(), page },
      children: contenido(texto, izquierda, derecha, finY, factor, marcadoresPaginaVacia),
    });
    finY = texto.reduce((y, elemento) => Math.max(y, elemento.caja[3]), finY);
  };
  for (const columnas of detectarColumnas(elementos, x0, ancho)) {
    if (cursor < columnas.inicio) agregarTextoCompleto(columnas.inicio);
    const finIzquierda = columnas.izquierda.reduce((fin, elemento) => Math.max(fin, elemento.caja[2] + 4), izquierda);
    seccionesPagina.push({
      properties: {
        type: tipoSeccion(), page,
        column: { count: 2, equalWidth: false, children: [
          new Column({ width: twips(finIzquierda - izquierda), space: twips(columnas.derechaX - finIzquierda) }),
          new Column({ width: twips(derecha - columnas.derechaX), space: 0 }),
        ] },
      },
      children: [
        ...contenido(columnas.izquierda, izquierda, finIzquierda, finY, factor),
        new Paragraph({ children: [new ColumnBreak()], spacing: { line: 20, lineRule: LineRuleType.EXACT } }),
        ...contenido(columnas.derecha, columnas.derechaX, derecha, finY, factor),
      ],
    });
    cursor = columnas.fin;
    finY = columnas.finY;
  }
  if (cursor < elementos.length || !seccionesPagina.length) agregarTextoCompleto(elementos.length);
  return seccionesPagina;
}

export async function pdfWord(m: typeof MuPDF, p: PeticionMotor,
                              avance: (n: number, total: number) => void): Promise<ResultadoMotor> {
  if (!p.archivos.length) throw new Error('Selecciona al menos un PDF.');
  const archivos: ResultadoMotor['archivos'] = [];
  let bytes = 0;
  for (const entrada of p.archivos) {
    const pdf = await abrirPdf(m, entrada);
    try {
      const paginas = estructuraPdf(m, pdf, true, avance, { formatoTablas: true, conservarSaltos: true });
      let numeroMarcador = 0;
      const doc = new Document({
        title: pdf.getMetaData('info:Title') ?? base(entrada.name),
        creator: pdf.getMetaData('info:Author') ?? '',
        sections: paginas.flatMap(pagina => secciones(pagina, () => ++numeroMarcador)),
      });
      const blob = await Packer.toBlob(doc);
      bytes += blob.size;
      if (bytes > CUOTA_LOCAL) throw new Error('Los documentos Word superan 250 MB.');
      archivos.push({ name: base(entrada.name) + '.docx', blob });
    } finally { pdf.destroy(); }
  }
  return { archivos };
}
