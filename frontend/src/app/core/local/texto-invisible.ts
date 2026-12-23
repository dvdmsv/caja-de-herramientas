/**
 * Quita de un flujo de contenido PDF el texto que no se ve: el que pinta con
 * `Tr 3` o `Tr 7` (la capa de un OCR anterior) o con transparencia cero. Todo
 * lo demás se copia byte a byte.
 *
 * Antes se hacía redibujando la página con el `DocumentWriter` de MuPDF, y eso
 * cambiaba las fuentes: una Helvetica con `WinAnsiEncoding` volvía como
 * `Identity-H` con un `ToUnicode` hecho como si los códigos fueran de
 * `StandardEncoding`. El texto se veía igual, pero «página» se extraía como
 * «p�gina» y «·» como «´»: ni se podía buscar ni copiar. Aquí no se toca nada
 * que no sea quitar operadores enteros.
 *
 * Es puro: entra un flujo y sale otro. Los Form XObject los recorre quien llama.
 */

/** Transparencia de relleno (`ca`) y de trazo (`CA`) de un estado gráfico con nombre. */
export type Transparencias = (nombre: string) => { relleno?: number; trazo?: number };

export interface EstadoTexto { modo: number; relleno: number; trazo: number }

interface OpcionesFiltro {
  conservarRecortes?: boolean;
  conservarAvance?: boolean;
  estadoInicial?: EstadoTexto;
  cambiarForma?: (nombre: string, estado: EstadoTexto) => string | undefined;
  cambiarPropiedad?: (nombre: string, operador: 'BDC' | 'DP') => string | undefined;
  editarAlternativa?: (bytes: Uint8Array, operador: 'BDC' | 'DP') => string | undefined;
  cambioDeNivel?: (delta: number) => void;
}

interface Edicion { desde: number; hasta: number; sustituto?: string }

const ESPACIO = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITADOR = new Set([...'()<>[]{}/%'].map(c => c.charCodeAt(0)));

/** Cadena literal PDF, con escapes y saltos de línea normalizados. */
function bytesDeCadena(entrada: Uint8Array, desde: number, hasta: number): Uint8Array {
  const salida: number[] = [];
  const controles: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
  for (let i = desde + 1; i < hasta - 1; i++) {
    let c = entrada[i];
    if (c === 92) {
      c = entrada[++i];
      if (c === 10 || c === 13) {
        if (c === 13 && entrada[i + 1] === 10) i++;
        continue;
      }
      if (c >= 48 && c <= 55) {
        let valor = c - 48;
        for (let cifras = 1; cifras < 3 && entrada[i + 1] >= 48 && entrada[i + 1] <= 55; cifras++) {
          valor = valor * 8 + entrada[++i] - 48;
        }
        salida.push(valor);
      } else salida.push(controles[c] ?? c);
    } else {
      if (c === 13 && entrada[i + 1] === 10) i++;
      salida.push(c === 13 ? 10 : c);
    }
  }
  return Uint8Array.from(salida);
}

function bytesDeHexadecimal(entrada: Uint8Array, desde: number, hasta: number): Uint8Array {
  const salida: number[] = [];
  let alto = -1;
  for (let i = desde + 1; i < hasta - 1; i++) {
    const c = entrada[i];
    if (ESPACIO.has(c)) continue;
    const valor = c <= 57 ? c - 48 : (c | 32) - 87;
    if (alto < 0) alto = valor;
    else { salida.push(alto * 16 + valor); alto = -1; }
  }
  if (alto >= 0) salida.push(alto * 16);
  return Uint8Array.from(salida);
}

/** Si con este estado el texto no deja nada a la vista. */
export function esInvisible({ modo, relleno, trazo }: EstadoTexto): boolean {
  if (modo === 3 || modo === 7) return true;            // ni relleno ni trazo
  const rellena = [0, 2, 4, 6].includes(modo), traza = [1, 2, 5, 6].includes(modo);
  return (!rellena || relleno === 0) && (!traza || trazo === 0);
}

export function quitarTextoInvisibleDelFlujo(entrada: Uint8Array, transparencias: Transparencias,
                                             opciones: OpcionesFiltro = {}): { contenido: Uint8Array; quitados: number } {
  const n = entrada.length;
  const ediciones: Edicion[] = [], pendientes: Edicion[] = [];
  let quitados = 0;
  let estado = opciones.estadoInicial ?? { modo: 0, relleno: 1, trazo: 1 };
  const pila: EstadoTexto[] = [];
  const editarAlternativa = opciones.editarAlternativa;
  const oculto = () => !editarAlternativa && !opciones.cambioDeNivel && !opciones.cambiarPropiedad
    && esInvisible(estado) && (!opciones.conservarRecortes || estado.modo < 4);
  // Operandos desde el último operador: dónde empieza el primero y sus textos.
  let inicioOperandos = -1;
  let ultimoNombre: { desde: number; hasta: number } | undefined;
  const operandos: string[] = [];
  let profundidad = 0;                                   // dentro de [ ] o << >>
  let claveAlternativa = -1;
  let alternativas: { clave: number; desde: number; hasta: number; bytes: Uint8Array }[] = [];
  let i = 0;

  const texto = (a: number, b: number) => {
    let valor = '';
    for (let p = a; p < b; p += 8192) valor += String.fromCharCode(...entrada.subarray(p, Math.min(b, p + 8192)));
    return valor;
  };
  const confirmarPendientes = () => {
    for (const edicion of pendientes) ediciones.push(edicion);
    quitados += pendientes.length;
    pendientes.length = 0;
  };
  const mostrarTexto = (desde: number, hasta: number, sustituto?: string) => {
    if (oculto()) {
      pendientes.push({ desde, hasta, sustituto });
      if (!opciones.conservarAvance) confirmarPendientes();
    } else {
      // El texto visible continúa desde la posición que dejaron estos glifos.
      pendientes.length = 0;
    }
  };
  const operando = (inicio: number, valor: string, nombre = false) => {
    if (profundidad === 0) {
      if (inicioOperandos < 0) inicioOperandos = inicio;
      operandos.push(valor);
      ultimoNombre = nombre && opciones.cambiarPropiedad ? { desde: inicio, hasta: i } : undefined;
    }
  };
  const probarAlternativa = (inicio: number, fin: number, hexadecimal: boolean) => {
    if (claveAlternativa < 0 || !editarAlternativa) return;
    const bytes = hexadecimal ? bytesDeHexadecimal(entrada, inicio, fin)
      : bytesDeCadena(entrada, inicio, fin);
    alternativas.push({ clave: claveAlternativa, desde: inicio, hasta: fin, bytes });
    claveAlternativa = -1;
  };

  while (i < n) {
    const c = entrada[i];
    if (ESPACIO.has(c)) { i++; continue; }
    const inicio = i;
    if (c === 0x25) {                                    // % comentario
      while (i < n && entrada[i] !== 10 && entrada[i] !== 13) i++;
      continue;
    }
    if (c === 0x28) {                                    // ( cadena literal )
      let nivel = 0;
      for (; i < n; i++) {
        if (entrada[i] === 0x5c) { i++; continue; }      // \ escapa lo que siga
        if (entrada[i] === 0x28) nivel++;
        else if (entrada[i] === 0x29 && --nivel === 0) { i++; break; }
      }
      if (entrada[i - 1] === 0x29) probarAlternativa(inicio, i, false);
      if (profundidad === 0) operando(inicio, '(');
      continue;
    }
    if (c === 0x3c) {                                    // < cadena hex > o << diccionario
      if (entrada[i + 1] === 0x3c) {
        if (profundidad === 0) operando(inicio, '<<');
        claveAlternativa = -1;
        profundidad++;
        i += 2;
        continue;
      }
      while (i < n && entrada[i] !== 0x3e) i++;
      i++;
      if (entrada[i - 1] === 0x3e) probarAlternativa(inicio, i, true);
      if (profundidad === 0) operando(inicio, '<');
      continue;
    }
    claveAlternativa = -1;
    if (c === 0x3e && entrada[i + 1] === 0x3e) { profundidad = Math.max(0, profundidad - 1); i += 2; continue; }
    if (c === 0x5b) { if (profundidad === 0) operando(inicio, '['); profundidad++; i++; continue; }
    if (c === 0x5d) { profundidad = Math.max(0, profundidad - 1); i++; continue; }
    if (c === 0x2f) {                                    // /Nombre
      i++;
      while (i < n && !ESPACIO.has(entrada[i]) && !DELIMITADOR.has(entrada[i])) i++;
      const nombre = texto(inicio + 1, i).replace(/#([\da-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
      if (editarAlternativa && profundidad === 1 && nombre === 'ActualText') claveAlternativa = inicio;
      operando(inicio, nombre, true);
      continue;
    }
    if (DELIMITADOR.has(c)) { i++; continue; }           // { } sueltos
    while (i < n && !ESPACIO.has(entrada[i]) && !DELIMITADOR.has(entrada[i])) i++;
    const palabra = texto(inicio, i);
    if (profundidad > 0) continue;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(palabra) || palabra === 'true' || palabra === 'false' || palabra === 'null') {
      operando(inicio, palabra);
      continue;
    }

    // Un operador.
    const desde = inicioOperandos >= 0 ? inicioOperandos : inicio;
    if (editarAlternativa) {
      if (palabra === 'BDC' || palabra === 'DP') {
        for (const { clave, desde, hasta, bytes } of alternativas) {
          const sustituto = editarAlternativa(bytes, palabra);
          if (sustituto !== undefined) ediciones.push({ desde: sustituto ? desde : clave, hasta, sustituto });
        }
      }
      alternativas = [];
    }
    switch (palabra) {
      case 'q':
        opciones.cambioDeNivel?.(1);
        pila.push({ ...estado });
        break;
      case 'Q':
        opciones.cambioDeNivel?.(-1);
        estado = pila.pop() ?? estado;
        break;
      case 'Tr': estado = { ...estado, modo: Number(operandos.at(-1)) || 0 }; break;
      case 'gs': {
        const t = transparencias(operandos.at(-1) ?? '');
        estado = { ...estado, relleno: t.relleno ?? estado.relleno, trazo: t.trazo ?? estado.trazo };
        break;
      }
      case 'BT': case 'ET': case 'Tm': case 'Td': case 'TD': case 'T*':
        confirmarPendientes();
        break;
      case 'BDC': case 'DP': {
        if (operandos.length !== 2 || !ultimoNombre) break;
        const sustituto = opciones.cambiarPropiedad?.(operandos[1], palabra);
        if (sustituto !== undefined) ediciones.push({ ...ultimoNombre, sustituto });
        break;
      }
      case 'Do': {
        const nombre = opciones.cambiarForma?.(operandos.at(-1) ?? '', estado);
        if (nombre) ediciones.push({ desde, hasta: i, sustituto: `/${nombre} Do` });
        break;
      }
      case 'Tj': case 'TJ':
        mostrarTexto(desde, i);
        break;
      // ' y " también pasan de renglón: eso se conserva, sólo se quita el texto.
      case "'":
        confirmarPendientes();
        mostrarTexto(desde, i, 'T*');
        break;
      case '"':
        confirmarPendientes();
        mostrarTexto(desde, i, `${operandos[0] ?? 0} Tw ${operandos[1] ?? 0} Tc T*`);
        break;
      case 'ID': {                                       // imagen en línea: datos binarios hasta EI
        i++;                                             // el espacio que sigue a ID
        while (i < n && !(ESPACIO.has(entrada[i - 1]) && entrada[i] === 0x45 && entrada[i + 1] === 0x49
          && (i + 2 >= n || ESPACIO.has(entrada[i + 2]) || DELIMITADOR.has(entrada[i + 2])))) i++;
        i += 2;
        break;
      }
    }
    inicioOperandos = -1;
    operandos.length = 0;
    ultimoNombre = undefined;
  }
  confirmarPendientes();
  if (!ediciones.length) return { contenido: entrada, quitados: 0 };
  const salida: Uint8Array[] = [];
  let copiadoHasta = 0;
  for (const { desde, hasta, sustituto } of ediciones.sort((a, b) => a.desde - b.desde)) {
    salida.push(entrada.subarray(copiadoHasta, desde));
    if (sustituto) salida.push(Uint8Array.from(sustituto, c => c.charCodeAt(0)));
    copiadoHasta = hasta;
  }
  salida.push(entrada.subarray(copiadoHasta));
  const total = salida.reduce((s, b) => s + b.length, 0), contenido = new Uint8Array(total);
  let p = 0;
  for (const b of salida) { contenido.set(b, p); p += b.length; }
  return { contenido, quitados };
}

export function equilibrioDeEstados(contenido: Uint8Array): { antes: number; despues: number } {
  let nivel = 0, minimo = 0;
  quitarTextoInvisibleDelFlujo(contenido, () => ({}), {
    cambioDeNivel(delta) {
      nivel += delta;
      minimo = Math.min(minimo, nivel);
    },
  });
  return { antes: -minimo, despues: nivel - minimo };
}
