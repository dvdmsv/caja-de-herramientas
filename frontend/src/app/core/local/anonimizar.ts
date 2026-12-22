import type * as MuPDF from 'mupdf';
import { textosEncima } from './anotaciones-tachadas';
import { borrarDelDocumento, dondeEnElDocumento, sinRevisar } from './datos-del-documento';
import { ErrorMotor, type PeticionMotor, type ResultadoMotor } from './tipos';
import {abrirPdf,guardarPdf,base} from './pdf';
import { ajustes } from './patrones';
import type { BusquedaDatos, Coincidencia } from './patrones-python';
import type { MarcaAnonimizado } from '../api.service';
import { proyectarCuadro, rectDeCuadro } from './marca';
import { aplicarTachados, aplicarTachadosOblicuos, type CuadroOblicuo } from './tachados-pdf';
import { alinear, anclasDeRenglon, capas, type Ancla, type Renglon } from './texto-tachado-pdf';
import { editarAlternativas, prepararEstructura, retirarRecursosSustituidos } from './ocr-contenido';
import {CUOTA_LOCAL} from './catalogo';

interface Zona { tipo: string; rect: MuPDF.Rect; dato: string; oblicua?: CuadroOblicuo }

function cajaDeCoincidencia(
  cajas: Renglon['cajas'], direccion: MuPDF.Point,
): MuPDF.Rect | undefined {
  let rect: MuPDF.Rect | undefined;
  for (const caja of cajas) {
    if (!caja) continue;
    rect = rect ? [
      Math.min(rect[0], caja[0]), Math.min(rect[1], caja[1]),
      Math.max(rect[2], caja[2]), Math.max(rect[3], caja[3]),
    ] : [...caja];
  }
  if (!rect || rect[0] >= rect[2] || rect[1] >= rect[3]) return undefined;
  // Evita que el redondeo del PDF convierta un borde compartido en un solape.
  if (Math.abs(direccion[1]) < 0.0001) {
    const margen = Math.min(0.05, (rect[2] - rect[0]) / 4);
    rect[0] += margen;
    rect[2] -= margen;
  } else if (Math.abs(direccion[0]) < 0.0001) {
    const margen = Math.min(0.05, (rect[3] - rect[1]) / 4);
    rect[1] += margen;
    rect[3] -= margen;
  }
  return rect;
}

function zonaDeCoincidencia(
  m: typeof MuPDF, linea: Renglon, inicio: number, fin: number, tipo: string, dato: string,
): Zona | undefined {
  if (!linea.cuadros) {
    const rect = cajaDeCoincidencia(linea.cajas.slice(inicio, fin), linea.direccion);
    return rect && { rect, tipo, dato };
  }
  const angulo = Math.atan2(linea.direccion[1], linea.direccion[0]) * 180 / Math.PI;
  const giro = m.Matrix.rotate(-angulo);
  const cajas = linea.cuadros.slice(inicio, fin).map(cuadro =>
    cuadro && rectDeCuadro(proyectarCuadro(cuadro, giro)));
  const rect = cajaDeCoincidencia(cajas, [1, 0]);
  if (!rect) return undefined;
  const [x0, y0, x1, y1] = rect;
  const cuadro = proyectarCuadro([x0, y0, x1, y0, x0, y1, x1, y1], m.Matrix.invert(giro));
  return { rect: rectDeCuadro(cuadro), tipo, dato, oblicua: { cuadro, angulo } };
}

function posicionEnAnclas(anclas: Ancla[], indice: number): number {
  let desde = 0, hasta = anclas.length;
  while (desde < hasta) {
    const medio = (desde + hasta) >>> 1;
    if (anclas[medio][0] < indice) desde = medio + 1;
    else hasta = medio;
  }
  return desde;
}

function tramoAlternativo(
  semantica: Renglon, anclas: Ancla[], inicio: number, fin: number, tramo: [number, number],
): [number, number] | undefined {
  const primera = posicionEnAnclas(anclas, inicio);
  const ultima = posicionEnAnclas(anclas, fin);
  const cajas = semantica.cajas.slice(inicio, fin);
  if (ultima - primera === cajas.filter(caja => caja !== null).length) return undefined;
  // La sustitución corresponde al tramo dibujado entre los bordes comunes.
  const desde = primera ? anclas[primera - 1][1] + 1 : tramo[0];
  const hasta = ultima < anclas.length ? anclas[ultima][1] : tramo[1];
  return desde < hasta ? [desde, hasta] : undefined;
}

function* zonasDePagina(
  m: typeof MuPDF, lineas: Renglon[], literales: Renglon[] | undefined,
  buscar: (linea: Renglon) => Coincidencia[],
): Generator<Zona> {
  if (!literales) {
    for (const linea of lineas) for (const { inicio, fin, tipo } of buscar(linea)) {
      const zona = zonaDeCoincidencia(m, linea, inicio, fin, tipo, linea.texto.slice(inicio, fin));
      if (zona) yield zona;
    }
    return;
  }
  const { pares, hasta } = alinear(lineas, literales);
  const iguales = new Set<Renglon>();
  const vistas = new Map<Renglon, Set<string>>();
  const hallazgos = new Map<Renglon, { lista: Coincidencia[]; porDato: Map<string, [number, number][]> }>();
  const clave = (tipo: string, dato: string) => JSON.stringify([tipo, dato]);
  function buscarLiteral(linea: Renglon) {
    const previo = hallazgos.get(linea);
    if (previo) return previo;
    const lista = buscar(linea);
    const porDato = new Map<string, [number, number][]>();
    for (const { inicio, fin, tipo } of lista) {
      const dato = clave(tipo, linea.texto.slice(inicio, fin));
      const intervalos = porDato.get(dato) ?? [];
      intervalos.push([inicio, fin]);
      porDato.set(dato, intervalos);
    }
    const hallados = { lista, porDato };
    hallazgos.set(linea, hallados);
    return hallados;
  }

  for (const [i, linea] of lineas.entries()) {
    const par = pares[i];
    const contraparte = par?.linea;
    const alterada = par && par.linea.texto !== linea.texto ? par : undefined;
    if (contraparte && !alterada) iguales.add(contraparte);
    const anclas = alterada ? anclasDeRenglon(linea, alterada.linea) : [];
    for (const { inicio, fin, tipo } of buscar(linea)) {
      const dato = linea.texto.slice(inicio, fin);
      let elegida = linea, principio = inicio, limite = fin;
      const tramo = alterada && tramoAlternativo(linea, anclas, inicio, fin,
        [alterada.desde, hasta.get(i) ?? alterada.linea.cajas.length]);
      if (alterada && tramo) {
        const [desde, final] = tramo;
        const mismas = buscarLiteral(alterada.linea).porDato.get(clave(tipo, dato)) ?? [];
        const indice = posicionEnAnclas(mismas, desde);
        // Si el dato se dibuja también, sus glifos delimitan la selección.
        if (indice < mismas.length && mismas[indice][1] <= final) continue;
        elegida = alterada.linea;
        principio = desde;
        limite = final;
      }
      const zona = zonaDeCoincidencia(m, elegida, principio, limite, tipo, dato);
      if (!zona && alterada) throw new ErrorMotor(422, 'El PDF contiene texto alternativo que no se puede situar para tacharlo.');
      if (!zona) continue;
      if (alterada) {
        const marcadas = vistas.get(alterada.linea) ?? new Set<string>();
        marcadas.add(JSON.stringify([zona.rect, tipo, dato]));
        vistas.set(alterada.linea, marcadas);
      }
      yield zona;
    }
  }
  for (const linea of literales) {
    if (iguales.has(linea)) continue;
    const marcadas = vistas.get(linea);
    for (const { inicio, fin, tipo } of buscarLiteral(linea).lista) {
      const zona = zonaDeCoincidencia(m, linea, inicio, fin, tipo, linea.texto.slice(inicio, fin));
      if (zona && !marcadas?.has(JSON.stringify([zona.rect, tipo, zona.dato]))) yield zona;
    }
  }
}

/** Los datos de campos, notas y enlaces. La zona es la anotación entera. */
function* zonasEncima(m: typeof MuPDF, pagina: MuPDF.PDFPage, buscar: (linea: Renglon) => Coincidencia[]): Generator<Zona> {
  for (const { rect, renglones } of textosEncima(pagina)) {
    const vistos = new Set<string>(); // El valor de un campo y su etiqueta pueden repetir el dato.
    for (const texto of renglones) {
      const linea: Renglon = { texto, cajas: [rect], direccion: [1, 0], origen: [rect[0], rect[1]] };
      for (const { inicio, fin, tipo } of buscar(linea)) {
        const dato = texto.slice(inicio, fin), clave = JSON.stringify([tipo, dato]);
        if (vistos.has(clave)) continue;
        vistos.add(clave);
        const zona = zonaDeCoincidencia(m, linea, 0, 1, tipo, dato);
        if (zona) yield zona;
      }
    }
  }
}

function comprobarTachado(m: typeof MuPDF, pagina: MuPDF.PDFPage, busqueda: BusquedaDatos, datos: Set<string>) {
  if (!zonasEncima(m, pagina, linea => busqueda.buscar(linea.texto)).next().done) {
    throw new ErrorMotor(422, 'Queda un dato en un campo o una nota del PDF. No se ha guardado la copia.');
  }
  const { lineas, literales } = capas(pagina);
  for (const linea of [...lineas, ...(literales ?? [])]) {
    if (busqueda.buscar(linea.texto).some(({ inicio, fin }) => datos.has(linea.texto.slice(inicio, fin)))) {
      throw new ErrorMotor(422, 'El tachado dejó texto recuperable en el PDF. No se ha guardado la copia.');
    }
  }
}

export async function anonimizar(
  m: typeof MuPDF, p: PeticionMotor, avance: (hechos: number, total: number) => void,
  avisarPreparado?: () => void,
): Promise<ResultadoMotor> {
  if(!p.archivos.length||!/\.pdf$/i.test(p.archivos[0].name))throw new Error('Selecciona un PDF.');
  const inspeccionar=p.slug.endsWith('/inspeccionar');
  const color = p.opciones['color'] ?? 'negro';
  if (color !== 'negro' && color !== 'blanco') throw new ErrorMotor(400, 'El color no es válido.');
  const busqueda=await ajustes(p.opciones,avisarPreparado);
  let documento: MuPDF.PDFDocument | undefined;
  try {
    const doc = documento = await abrirPdf(m,p.archivos[0]);
    const zonas=new Map<number,Zona[]>(),recuento=new Map<string,number>(),ejemplos:string[]=[];
    const paginas: { pagina: number; marcas: MarcaAnonimizado[] }[] = [];
    const sinCapa: number[] = [];
    let total=0,conTexto=false,caracteres=0;
    for(let n=0;n<doc.countPages();n++) {
      const page = doc.loadPage(n);
      try {
        const encontradas:Zona[]=[];
        const { lineas, literales, tieneImagen } = capas(page, true);
        if (lineas.length || literales?.length) conTexto = true;
        else if (tieneImagen) sinCapa.push(n + 1);
        const buscar = (linea: Renglon) => {
          const s = linea.texto;
          caracteres+=s.length;if(caracteres>2_000_000)throw new Error('El texto supera dos millones de caracteres. Divide el PDF en tramos.');
          if(busqueda.tienePatron&&ejemplos.length<10)for(const c of busqueda.buscar(s,true)) {
            const ejemplo=s.slice(c.inicio,c.fin);if(!ejemplos.includes(ejemplo)&&ejemplos.length<10)ejemplos.push(ejemplo);
          }
          return busqueda.buscar(s);
        };
        const encima = [...zonasEncima(m, page, buscar)];
        if (encima.length) conTexto = true;
        for (const zona of [...zonasDePagina(m, lineas, literales, buscar), ...encima]) {
          encontradas.push(zona);
          total++;
          if (total > 50_000) throw new ErrorMotor(413, 'Se han encontrado más de 50000 datos. Divide el PDF o afina la expresión.');
          recuento.set(zona.tipo, (recuento.get(zona.tipo) ?? 0) + 1);
        }
        if (encontradas.length) {
          zonas.set(n, encontradas);
          const [x0, y0, x1, y1] = page.getBounds();
          const ancho = x1 - x0, alto = y1 - y0;
          const normalizar: MuPDF.Matrix = [1 / ancho, 0, 0, 1 / alto, -x0 / ancho, -y0 / alto];
          const marcas = encontradas.map(({ tipo, rect: [a, b, c, d], oblicua }) => {
            const rect = [(a - x0) / ancho, (b - y0) / alto, (c - x0) / ancho, (d - y0) / alto];
            if (!oblicua) return { tipo, rect };
            return { tipo, rect: rect.map(v => Math.max(0, Math.min(1, v))),
              cuadro: proyectarCuadro(oblicua.cuadro, normalizar) };
          });
          paginas.push({ pagina: n + 1, marcas });
        }
      }finally{page.destroy();}
      avance(n+1,doc.countPages());
    }
    if(!conTexto)throw new ErrorMotor(422, 'Este PDF no tiene texto y necesita OCR. Pásalo antes por «PDF con OCR» y vuelve aquí.');
    const buscarTexto = (texto: string) => busqueda.buscar(texto);
    const fuera = dondeEnElDocumento(doc, buscarTexto);
    if(inspeccionar)return {archivos:[],datos:{fuera_de_pagina:fuera,sin_revisar:sinRevisar(doc),total,recuento:[...recuento].map(([tipo,cuantas])=>({tipo,cuantas})),paginas,ejemplos,paginas_sin_capa:sinCapa}};
    if(!total&&!fuera.length)throw new ErrorMotor(422, 'No se ha encontrado ninguno de los datos marcados. El documento se queda como estaba.');
    const datosPorPagina = new Map<number, Set<string>>();
    const datosDocumento = new Set<string>();
    for (const [n, lista] of zonas) {
      const datos = new Set(lista.map(zona => zona.dato));
      datosPorPagina.set(n, datos);
      for (const dato of datos) datosDocumento.add(dato);
    }
    const recortarEstructura = busqueda.prepararRecorte(datosDocumento);
    let estructura: ReturnType<typeof prepararEstructura>;
    try { estructura = prepararEstructura(doc, texto => recortarEstructura(texto)); }
    finally { recortarEstructura.destroy(); }
    try {
      for (const [n, lista] of zonas) {
        aplicarTachados(m, doc, n, lista.filter(zona => !zona.oblicua).map(({ rect }) => ({ rect, color })));
        aplicarTachadosOblicuos(m, doc, n, lista.flatMap(zona => zona.oblicua ? [{ ...zona.oblicua, color }] : []));
        const recortar = busqueda.prepararRecorte(datosPorPagina.get(n)!);
        try { editarAlternativas(doc, n, recortar); }
        finally { recortar.destroy(); }
      }
      estructura.aplicar();
    } finally { estructura.destroy(); }
    for (const [n, datos] of datosPorPagina) {
      const pagina = doc.loadPage(n);
      try { comprobarTachado(m, pagina, busqueda, datos); }
      finally { pagina.destroy(); }
    }
    borrarDelDocumento(doc, buscarTexto);
    retirarRecursosSustituidos(doc);
    const blob=guardarPdf(doc);
    if(blob.size>CUOTA_LOCAL)throw new Error('El resultado supera 250 MB.');
    return {archivos:[{name:base(p.archivos[0].name)+'-anonimizado.pdf',blob}],datos:{tachadas:total,paginas_sin_capa:sinCapa}};
  }finally{documento?.destroy();busqueda.destroy();}
}
