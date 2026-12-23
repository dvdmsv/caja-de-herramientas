import type * as MuPDF from 'mupdf';
import { equilibrioDeEstados, quitarTextoInvisibleDelFlujo, type EstadoTexto, type Transparencias } from './texto-invisible';
import { capas, ERROR_TACHADO, textoCompacto, type planificarTachado } from './texto-tachado-pdf';
import { ErrorMotor } from './tipos';

interface ContenidoEditado { contenido: Uint8Array; recursos?: MuPDF.PDFObject }

/** Transparencias explícitas al aplicar un estado gráfico del contenido. */
function transparenciasDe(recursos: MuPDF.PDFObject): Transparencias {
  return nombre => {
    if (!recursos.isDictionary()) return {};
    const estados = recursos.get('ExtGState');
    try {
      if (!estados.isDictionary()) return {};
      const estado = estados.get(nombre);
      try {
        if (!estado.isDictionary()) return {};
        const relleno = estado.get('ca'), trazo = estado.get('CA');
        try {
          return { relleno: relleno.isNumber() ? relleno.asNumber() : undefined,
            trazo: trazo.isNumber() ? trazo.asNumber() : undefined };
        } finally { relleno.destroy(); trazo.destroy(); }
      } finally { estado.destroy(); }
    } finally { estados.destroy(); }
  };
}

function bytesDe(contenido: MuPDF.PDFObject): Uint8Array {
  const flujos: Uint8Array[] = [];
  function leer(flujo: MuPDF.PDFObject): void {
    if (!flujo.isStream()) return;
    const buffer = flujo.readStream();
    try { flujos.push(buffer.asUint8Array().slice()); } finally { buffer.destroy(); }
  }
  if (contenido.isArray()) contenido.forEach(flujo => {
    try { leer(flujo); } finally { flujo.destroy(); }
  });
  else leer(contenido);
  const datos = new Uint8Array(flujos.reduce((suma, flujo) => suma + flujo.length + 1, 0));
  let posicion = 0;
  for (const flujo of flujos) {
    datos.set(flujo, posicion);
    posicion += flujo.length;
    datos[posicion++] = 10;
  }
  return datos;
}

export function transformarContenido(doc: MuPDF.PDFDocument, n: number, matriz: MuPDF.Matrix): void {
  const pagina = doc.findPage(n);
  const anterior = pagina.get('Contents');
  const nuevo = doc.newArray();
  try {
    const balance = equilibrioDeEstados(bytesDe(anterior));
    const transformacion = matriz.map(n => n.toFixed(10)).join(' ');
    const abrir = doc.addStream(`q ${transformacion} cm\n${'q\n'.repeat(balance.antes)}`, {});
    try {
      const cerrar = doc.addStream(`\n${'Q\n'.repeat(balance.despues + 1)}`, {});
      try {
        nuevo.push(abrir);
        if (anterior.isArray()) anterior.forEach(flujo => {
          try { nuevo.push(flujo); } finally { flujo.destroy(); }
        });
        else if (!anterior.isNull()) nuevo.push(anterior);
        nuevo.push(cerrar);
        pagina.put('Contents', nuevo);
      } finally { cerrar.destroy(); }
    } finally { abrir.destroy(); }
  } finally { nuevo.destroy(); anterior.destroy(); pagina.destroy(); }
}

function copiarDiccionario(doc: MuPDF.PDFDocument, original: MuPDF.PDFObject): MuPDF.PDFObject {
  const copia = doc.newDictionary();
  if (original.isDictionary()) original.forEach((valor, clave) => {
    try { copia.put(clave, valor); } finally { valor.destroy(); }
  });
  return copia;
}

function estadoDeForma(forma: MuPDF.PDFObject, estado: EstadoTexto): EstadoTexto {
  const grupo = forma.get('Group');
  try {
    if (!grupo.isDictionary()) return estado;
    const clase = grupo.get('S');
    try { return clase.asName() === 'Transparency' ? { ...estado, relleno: 1, trazo: 1 } : estado; }
    finally { clase.destroy(); }
  } finally { grupo.destroy(); }
}

/** Filtra cada Form dibujado con el estado de esa llamada, sin modificar el original compartido. */
export function filtrarTextoInvisible(
  doc: MuPDF.PDFDocument, n: number, opciones: { conservarRecortes?: boolean; conservarAvance?: boolean } = {},
): void {
  filtrarContenido(doc, n, opciones);
}

/** Edita las alternativas seleccionadas conservando sus otros datos. */
export function editarAlternativas(
  doc: MuPDF.PDFDocument, n: number, editar: (alternativa: string) => string | undefined,
  separadas?: ReadonlySet<string>,
): void {
  filtrarContenido(doc, n, { editarAlternativa: editar, separadas });
}

function alternativaEditada(diccionario: MuPDF.PDFObject, editar: (texto: string) => string | undefined) {
  const actual = diccionario.get('ActualText');
  try { return actual.isString() ? editar(actual.asString()) : undefined; }
  finally { actual.destroy(); }
}

function escribirAlternativa(doc: MuPDF.PDFDocument, diccionario: MuPDF.PDFObject, nuevo: string) {
  if (!nuevo.trim()) diccionario.delete('ActualText');
  else {
    const cadena = doc.newString(nuevo);
    try { diccionario.put('ActualText', cadena); } finally { cadena.destroy(); }
  }
}

function posicionesDeEtiquetas(doc: MuPDF.PDFDocument, indice: number, prefijo: string, enForma = false) {
  const posiciones = new Map<number, (string | undefined)[]>();
  const pagina = doc.loadPage(indice);
  try {
    // En un Form MuPDF puede conservar el primer glifo dibujado en la extracción.
    const inicio = enForma ? '.' + prefijo.slice(1) : prefijo;
    const final = enForma ? '([\ue030-\ue039]+)\ue002' : '(\\d+)Z';
    const patron = new RegExp(inicio + final, 'g');
    for (const linea of capas(pagina).lineas) {
      const { texto, indices } = textoCompacto(linea.texto);
      for (const coincidencia of texto.matchAll(patron)) {
        const uso = Number(enForma ? [...coincidencia[1]].map(c => c.charCodeAt(0) - 0xe030).join('') : coincidencia[1]);
        const cajas = posiciones.get(uso) ?? [];
        cajas.push(linea.cajas[indices[coincidencia.index]]?.join(','));
        posiciones.set(uso, cajas);
      }
    }
    return posiciones;
  } finally { pagina.destroy(); }
}

function separarEtiquetasDeFormas(
  doc: MuPDF.PDFDocument, indice: number, plan: ReturnType<typeof planificarTachado>,
  reemplazos: Map<string, string>, conservadas: Set<string>,
): void {
  const pagina = doc.findPage(indice), recursos = pagina.getInheritable('Resources');
  const contenido = pagina.get('Contents'), anteriores = pagina.get('Resources');
  // La zona privada evita que MuPDF empareje el sondeo con letras del Form.
  const suerte = crypto.getRandomValues(new Uint32Array(1))[0].toString(16);
  const prefijo = '\ue000' + [...suerte].map(c => String.fromCharCode(0xe010 + parseInt(c, 16))).join('') + '\ue001';
  const variantes = new Map<string, ReturnType<typeof plan.variantes>>();
  const grupos = new Map<string, number[]>();
  const activos = new Set<number>(), intactas = new Set<number>();
  let cantidad = 0;
  let posible = true;

  const codigoDe = (uso: number) => prefijo
    + [...String(uso)].map(c => String.fromCharCode(0xe030 + Number(c))).join('') + '\ue002';

  function marcar(texto: string): string | undefined {
    if (!posible) return undefined;
    if (!variantes.has(texto)) variantes.set(texto, plan.variantes(texto));
    const cambios = variantes.get(texto);
    if (!cambios) return undefined;
    const usos = grupos.get(texto) ?? [];
    if (usos.length >= cambios.size) {
      posible = false;
      return undefined;
    }
    grupos.set(texto, usos);
    usos.push(cantidad);
    return codigoDe(cantidad++);
  }

  function guardarAlias(diccionario: MuPDF.PDFObject, base: string, valor: MuPDF.PDFObject): string {
    let nombre = base;
    for (;;) {
      const entrada = diccionario.get(nombre);
      const libre = entrada.isNull();
      entrada.destroy();
      if (libre) break;
      nombre += '_';
    }
    diccionario.put(nombre, valor);
    return nombre;
  }

  function preparar(
    contenido: MuPDF.PDFObject, recursos: MuPDF.PDFObject, enForma: boolean, heredados = false,
  ): ContenidoEditado | undefined {
    if (!posible) return undefined;
    const objetos = recursos.get('XObject'), propiedades = recursos.get('Properties');
    let propios: MuPDF.PDFObject | undefined, nuevas: MuPDF.PDFObject | undefined;
    const formasUsadas = new Set<string>(), formasSustituidas = new Set<string>();
    const propiedadesUsadas = new Set<string>(), propiedadesSustituidas = new Set<string>();
    let hijoHereda = false;
    const datos = bytesDe(contenido);
    try {
      const editado = quitarTextoInvisibleDelFlujo(datos, () => ({}), {
        cambiarForma(nombre) {
          if (!objetos.isDictionary()) return undefined;
          const original = objetos.get(nombre);
          try {
            const { copia, hereda } = prepararForma(original, recursos);
            hijoHereda ||= hereda;
            if (copia) {
              propios ??= copiarDiccionario(doc, objetos);
              try {
                const alias = guardarAlias(propios, `CajaForma${copia.asIndirect()}`, copia);
                formasSustituidas.add(nombre);
                formasUsadas.add(alias);
                return alias;
              } finally { copia.destroy(); }
            }
            formasUsadas.add(nombre);
            return undefined;
          } finally { original.destroy(); }
        },
        cambiarPropiedad(nombre, operador) {
          if (enForma && operador === 'BDC' && propiedades.isDictionary()) {
            const original = propiedades.get(nombre);
            try {
              if (!original.isDictionary()) return undefined;
              const actual = original.get('ActualText');
              let codigo;
              try { codigo = actual.isString() ? marcar(actual.asString()) : undefined; }
              finally { actual.destroy(); }
              if (codigo) {
                nuevas ??= copiarDiccionario(doc, propiedades);
                const copia = copiarDiccionario(doc, original);
                try {
                  escribirAlternativa(doc, copia, codigo);
                  const alias = guardarAlias(nuevas, `CajaEtiqueta${cantidad}`, copia);
                  propiedadesSustituidas.add(nombre);
                  propiedadesUsadas.add(alias);
                  return `/${alias}`;
                } finally { copia.destroy(); }
              }
            } finally { original.destroy(); }
          }
          propiedadesUsadas.add(nombre);
          return undefined;
        },
        editarAlternativa(bytes, operador) {
          if (!enForma || operador !== 'BDC') return undefined;
          const cadena = doc.newByteString(bytes);
          try {
            const codigo = marcar(cadena.asString());
            if (!codigo) return undefined;
            const marcador = doc.newString(codigo);
            try { return marcador.toString(true, true); } finally { marcador.destroy(); }
          } finally { cadena.destroy(); }
        },
      }).contenido;
      if (editado === datos || !posible) return undefined;

      function depurar(
        original: MuPDF.PDFObject, copia: MuPDF.PDFObject | undefined, sustituidos: Set<string>, usados: Set<string>,
      ) {
        if (hijoHereda) return copia;
        const retirar = new Set(sustituidos);
        if (heredados && original.isDictionary()) original.forEach((valor, nombre) => {
          try { if (typeof nombre === 'string') retirar.add(nombre); }
          finally { valor.destroy(); }
        });
        for (const nombre of retirar) {
          if (usados.has(nombre)) continue;
          copia ??= copiarDiccionario(doc, original);
          copia.delete(nombre);
        }
        return copia;
      }

      propios = depurar(objetos, propios, formasSustituidas, formasUsadas);
      nuevas = depurar(propiedades, nuevas, propiedadesSustituidas, propiedadesUsadas);
      const nuevos = copiarDiccionario(doc, recursos);
      if (propios) nuevos.put('XObject', propios);
      if (nuevas) nuevos.put('Properties', nuevas);
      return { contenido: editado, recursos: nuevos };
    } finally { nuevas?.destroy(); propios?.destroy(); propiedades.destroy(); objetos.destroy(); }
  }

  function prepararForma(forma: MuPDF.PDFObject, recursosPadre: MuPDF.PDFObject): {
    copia?: MuPDF.PDFObject; hereda: boolean;
  } {
    if (!forma.isIndirect() || !forma.isStream()) return { hereda: false };
    const subtipo = forma.get('Subtype');
    try { if (subtipo.asName() !== 'Form') return { hereda: false }; } finally { subtipo.destroy(); }
    const numero = forma.asIndirect(), locales = forma.get('Resources');
    const hereda = !locales.isDictionary();
    try {
      if (activos.has(numero) || activos.size >= 32 || intactas.has(numero)) return { hereda };
      activos.add(numero);
      let resultado;
      try { resultado = preparar(forma, hereda ? recursosPadre : locales, true, hereda); }
      finally { activos.delete(numero); }
      if (!resultado) {
        if (!hereda) intactas.add(numero);
        return { hereda };
      }
      const diccionario = copiarDiccionario(doc, forma);
      try {
        diccionario.delete('Length');
        diccionario.delete('Filter');
        diccionario.delete('DecodeParms');
        diccionario.put('Resources', resultado.recursos!);
        return { copia: doc.addStream(resultado.contenido, diccionario), hereda: false };
      } finally { resultado.recursos?.destroy(); diccionario.destroy(); }
    } finally { locales.destroy(); }
  }

  try {
    const objetos = recursos.get('XObject');
    const hayObjetos = objetos.isDictionary();
    objetos.destroy();
    if (!hayObjetos || contenido.isNull()) return;
    const preparado = preparar(contenido, recursos, false);
    if (!preparado) return;
    const sondeo = doc.addStream(preparado.contenido, {});
    let confirmar = false;
    try {
      pagina.put('Contents', sondeo);
      pagina.put('Resources', preparado.recursos!);
      const posiciones = posicionesDeEtiquetas(doc, indice, prefijo, true);
      for (const [texto, usos] of grupos) {
        const cambios = variantes.get(texto)!;
        const cajas = usos.map(uso => posiciones.get(uso));
        if (cajas.length !== cambios.size || cajas.some(caja => caja?.length !== 1 || !caja[0] || !cambios.has(caja[0]))
            || new Set(cajas.map(caja => caja?.[0])).size !== cambios.size) return;
      }
      for (const [texto, usos] of grupos) {
        const cambios = variantes.get(texto)!;
        for (const uso of usos) {
          const codigo = codigoDe(uso);
          const nuevo = cambios.get(posiciones.get(uso)![0]!);
          reemplazos.set(codigo, nuevo ?? texto);
          if (nuevo === undefined) conservadas.add(codigo);
        }
      }
      confirmar = true;
    } finally {
      if (!confirmar) {
        pagina.put('Contents', contenido);
        if (anteriores.isNull()) pagina.delete('Resources');
        else pagina.put('Resources', anteriores);
      }
      preparado.recursos?.destroy();
      sondeo.destroy();
    }
  } finally { anteriores.destroy(); contenido.destroy(); recursos.destroy(); pagina.destroy(); }
}

/** Localiza los BDC ambiguos y distingue cada uso durante el tachado. */
export function separarEtiquetasDePagina(
  doc: MuPDF.PDFDocument, indice: number, plan: ReturnType<typeof planificarTachado>,
) {
  const reemplazos = new Map<string, string>();
  const conservadas = new Set<string>();
  separarEtiquetasDeFormas(doc, indice, plan, reemplazos, conservadas);
  const pagina = doc.findPage(indice);
  const recursos = pagina.getInheritable('Resources');
  const propiedades = recursos.get('Properties');
  const contenido = pagina.get('Contents');
  const separadas = new Set<string>();
  const edicion = {
    separadas,
    recortar(texto: string) {
      conservadas.delete(texto);
      return reemplazos.get(texto) ?? plan.recortar(texto);
    },
    comprobar() {
      if (conservadas.size) throw new ErrorMotor(422, ERROR_TACHADO);
    },
  };
  let propias: MuPDF.PDFObject | undefined;
  try {
    if (contenido.isNull()) return edicion;
    const datos = bytesDe(contenido);
    const editar = (
      nombrada: (nombre: string, uso: number) => string | undefined,
      directa: (bytes: Uint8Array, uso: number) => string | undefined,
    ) => {
      let uso = 0;
      return quitarTextoInvisibleDelFlujo(datos, () => ({}), {
        cambiarPropiedad: (nombre, operador) => operador === 'BDC' ? nombrada(nombre, uso++) : undefined,
        editarAlternativa: (bytes, operador) => operador === 'BDC' ? directa(bytes, uso++) : undefined,
      }).contenido;
    };
    const usos = new Map<string, number[]>(), directas = new Map<string, number[]>();
    const anotar = (mapa: Map<string, number[]>, clave: string, uso: number) => {
      const indices = mapa.get(clave) ?? [];
      indices.push(uso);
      mapa.set(clave, indices);
    };
    editar((nombre, uso) => {
      if (propiedades.isDictionary()) anotar(usos, nombre, uso);
      return undefined;
    }, (bytes, uso) => {
      const cadena = doc.newByteString(bytes);
      try { anotar(directas, cadena.asString(), uso); }
      finally { cadena.destroy(); }
      return undefined;
    });

    const candidatas: { nombre?: string; texto: string; indices: number[]; cambios: Map<string, string | undefined> }[] = [];
    for (const [texto, indices] of directas) {
      if (indices.length < 2) continue;
      const cambios = plan.variantes(texto);
      if (cambios?.size === indices.length) candidatas.push({ texto, indices, cambios });
    }
    for (const [nombre, indices] of usos) {
      if (indices.length < 2) continue;
      const propiedad = propiedades.get(nombre);
      const actual = propiedad.get('ActualText');
      try {
        if (!actual.isString()) continue;
        const texto = actual.asString();
        const cambios = plan.variantes(texto);
        if (cambios?.size === indices.length && [...cambios.values()].includes(undefined)) {
          candidatas.push({ nombre, texto, indices, cambios });
        }
      } finally { actual.destroy(); propiedad.destroy(); }
    }
    if (!candidatas.length) return edicion;

    const prefijo = `S${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase()}Z`;
    const usosSondeados = new Set(candidatas.flatMap(({ indices }) => indices));
    const marcador = (uso: number) => usosSondeados.has(uso) ? `(${prefijo}${uso}Z)` : undefined;
    const prueba = editar((_, uso) => usosSondeados.has(uso) ? `<< /ActualText ${marcador(uso)} >>` : undefined,
      (_, uso) => marcador(uso));
    const sondeo = doc.addStream(prueba, {});
    let posiciones: ReturnType<typeof posicionesDeEtiquetas>;
    try {
      pagina.put('Contents', sondeo);
      posiciones = posicionesDeEtiquetas(doc, indice, prefijo);
    } finally { pagina.put('Contents', contenido); sondeo.destroy(); }

    const alias = new Map<number, string>();
    const marcas = new Map<number, string>();
    for (const { nombre, texto, indices, cambios } of candidatas) {
      const cajas = indices.map(uso => posiciones.get(uso));
      if (cajas.some(caja => caja?.length !== 1 || !caja[0] || !cambios.has(caja[0]))
          || new Set(cajas.map(caja => caja?.[0])).size !== cambios.size) continue;
      if (nombre === undefined) {
        for (const [i, uso] of indices.entries()) {
          const nuevo = cambios.get(cajas[i]![0]!);
          const marca = `${prefijo}${uso}Z`;
          marcas.set(uso, `(${marca})`);
          reemplazos.set(marca, nuevo ?? texto);
          if (nuevo === undefined) conservadas.add(marca);
        }
        continue;
      }
      propias ??= copiarDiccionario(doc, propiedades);
      separadas.add(nombre);
      const original = propiedades.get(nombre);
      try {
        for (const [i, uso] of indices.entries()) {
          const nuevo = cambios.get(cajas[i]![0]!);
          if (nuevo === undefined) continue;
          let nombreNuevo = `CajaTachado${uso}`;
          for (;;) {
            const anterior = propias.get(nombreNuevo);
            const libre = anterior.isNull();
            anterior.destroy();
            if (libre) break;
            nombreNuevo += '_';
          }
          const copia = copiarDiccionario(doc, original);
          try { escribirAlternativa(doc, copia, nuevo); propias.put(nombreNuevo, copia); }
          finally { copia.destroy(); }
          alias.set(uso, `/${nombreNuevo}`);
          separadas.add(nombreNuevo);
        }
      } finally { original.destroy(); }
    }
    if (propias || marcas.size) {
      const flujo = doc.addStream(editar((_, uso) => alias.get(uso), (_, uso) => marcas.get(uso)), {});
      try { pagina.put('Contents', flujo); } finally { flujo.destroy(); }
      if (propias) {
        const nuevos = copiarDiccionario(doc, recursos);
        try { nuevos.put('Properties', propias); pagina.put('Resources', nuevos); } finally { nuevos.destroy(); }
      }
    }
    return edicion;
  } finally { propias?.destroy(); contenido.destroy(); propiedades.destroy(); recursos.destroy(); pagina.destroy(); }
}

type PlanDePagina = { indice: number; plan: ReturnType<typeof planificarTachado> };
type NodoEstructural = { nodo: MuPDF.PDFObject; nuevo?: string };
type GrupoEstructural = { variantes: Map<string, string | undefined>; nodos: NodoEstructural[] };

function resolverVariantesDeEstructura(
  doc: MuPDF.PDFDocument, { indice, plan }: PlanDePagina, grupos: Map<string, GrupoEstructural>,
): void {
  const prefijo = `S${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase()}Z`;
  const anteriores: { nodo: MuPDF.PDFObject; actual: MuPDF.PDFObject }[] = [];
  const codigos = new Map<string, number[]>();
  let posiciones: ReturnType<typeof posicionesDeEtiquetas>;
  try {
    for (const [texto, { variantes, nodos }] of grupos) {
      if (nodos.length !== variantes.size) plan.recortar(texto);
      const usos: number[] = [];
      codigos.set(texto, usos);
      for (const { nodo } of nodos) {
        const uso = anteriores.length;
        usos.push(uso);
        anteriores.push({ nodo, actual: nodo.get('ActualText') });
        escribirAlternativa(doc, nodo, `${prefijo}${uso}Z`);
      }
    }
    posiciones = posicionesDeEtiquetas(doc, indice, prefijo);
  } finally {
    for (const { nodo, actual } of anteriores) {
      try { nodo.put('ActualText', actual); } finally { actual.destroy(); }
    }
  }
  for (const [texto, { variantes, nodos }] of grupos) {
    const cajas = codigos.get(texto)!.map(uso => posiciones.get(uso));
    if (cajas.some(caja => caja?.length !== 1 || !caja[0] || !variantes.has(caja[0]))
        || new Set(cajas.map(caja => caja?.[0])).size !== variantes.size) plan.recortar(texto);
    for (const [i, candidato] of nodos.entries()) candidato.nuevo = variantes.get(cajas[i]![0]!);
  }
}

/** MuPDF puede retirar ActualText al tachar parte de un elemento estructural. */
export function prepararEstructura(
  doc: MuPDF.PDFDocument, editar: ((alternativa: string) => string | undefined) | undefined,
  porPagina?: ReadonlyMap<number, PlanDePagina>,
) {
  const trailer = doc.getTrailer();
  const nodos = [{ nodo: trailer.get('Root', 'StructTreeRoot', 'K'), pagina: 0 }];
  const visitados = new Set<number>();
  const cambios: { nodo: MuPDF.PDFObject; nuevo: string }[] = [];
  const ambiguas = new Map<number, Map<string, GrupoEstructural>>();
  let resueltas = false;
  try {
    while (nodos.length) {
      const { nodo, pagina: heredada } = nodos.pop()!;
      let conservar = false;
      try {
        if (nodo.isIndirect()) {
          const xref = nodo.asIndirect();
          if (visitados.has(xref)) continue;
          visitados.add(xref);
        }
        if (nodo.isArray()) nodo.forEach(hijo => nodos.push({ nodo: hijo, pagina: heredada }));
        else if (nodo.isDictionary()) {
          const referencia = nodo.get('Pg');
          const pagina = referencia.isIndirect() ? referencia.asIndirect() : heredada;
          referencia.destroy();
          nodos.push({ nodo: nodo.get('K'), pagina });
          const plan = porPagina?.get(pagina)?.plan;
          let nuevo;
          if (plan) {
            const actual = nodo.get('ActualText');
            try {
              if (!actual.isString()) continue;
              const texto = actual.asString();
              const grupos = ambiguas.get(pagina) ?? new Map<string, GrupoEstructural>();
              const grupo = grupos.get(texto);
              const variantes = grupo?.variantes ?? plan.variantes(texto);
              if (variantes) {
                if (grupo) grupo.nodos.push({ nodo });
                else grupos.set(texto, { variantes, nodos: [{ nodo }] });
                ambiguas.set(pagina, grupos);
                conservar = true;
                continue;
              }
              nuevo = plan.recortar(texto);
            } finally { actual.destroy(); }
          } else if (editar) nuevo = alternativaEditada(nodo, editar);
          if (nuevo !== undefined) {
            cambios.push({ nodo, nuevo });
            conservar = true;
          }
        }
      } finally { if (!conservar) nodo.destroy(); }
    }
    for (const [pagina, grupos] of ambiguas) resolverVariantesDeEstructura(doc, porPagina!.get(pagina)!, grupos);
    resueltas = true;
  } catch (error) {
    cambios.forEach(({ nodo }) => nodo.destroy());
    throw error;
  } finally {
    for (const grupos of ambiguas.values()) for (const { nodos } of grupos.values()) {
      for (const { nodo, nuevo } of nodos) {
        if (resueltas && nuevo !== undefined) cambios.push({ nodo, nuevo });
        else nodo.destroy();
      }
    }
    for (const { nodo } of nodos) nodo.destroy();
    trailer.destroy();
  }
  return {
    aplicar: () => {
      for (const { nodo, nuevo } of cambios) {
        if (nodo.isDictionary()) escribirAlternativa(doc, nodo, nuevo);
      }
    },
    destroy: () => cambios.forEach(({ nodo }) => nodo.destroy()),
  };
}

export function retirarRecursosSustituidos(doc: MuPDF.PDFDocument): void {
  const trailer = doc.getTrailer();
  const raiz = trailer.get('Root', 'Pages');
  const activos = new Set<number>();
  function necesitaHeredar(nodo: MuPDF.PDFObject): boolean {
    const xref = nodo.isIndirect() ? nodo.asIndirect() : nodo.pointer;
    if (activos.has(xref) || !nodo.isDictionary()) return true;
    const recursos = nodo.get('Resources');
    const hijos = nodo.get('Kids');
    try {
      const propios = recursos.isDictionary();
      if (!hijos.isArray()) return !propios;
      let depende = false;
      activos.add(xref);
      try {
        hijos.forEach(hijo => {
          try { if (necesitaHeredar(hijo)) depende = true; }
          finally { hijo.destroy(); }
        });
      } finally { activos.delete(xref); }
      if (propios && !depende) nodo.delete('Resources');
      return depende && !propios;
    } finally { hijos.destroy(); recursos.destroy(); }
  }
  try { necesitaHeredar(raiz); }
  finally { raiz.destroy(); trailer.destroy(); }
}

function filtrarContenido(
  doc: MuPDF.PDFDocument, n: number,
  opciones: {
    conservarRecortes?: boolean;
    conservarAvance?: boolean;
    editarAlternativa?: (texto: string) => string | undefined;
    separadas?: ReadonlySet<string>;
  },
): void {
  const pagina = doc.findPage(n);
  const recursos = pagina.getInheritable('Resources');
  const contenido = pagina.get('Contents');
  const activos = new Set<number>();
  const formas = new Map<string, MuPDF.PDFObject | null>();
  const editarAlternativa = opciones.editarAlternativa;

  function editarPropiedades(recursos: MuPDF.PDFObject, separadas?: ReadonlySet<string>) {
    if (!editarAlternativa || !recursos.isDictionary()) return undefined;
    const propiedades = recursos.get('Properties');
    let copia: MuPDF.PDFObject | undefined;
    try {
      if (!propiedades.isDictionary()) return undefined;
      propiedades.forEach((diccionario, nombre) => {
        try {
          if (typeof nombre !== 'string' || separadas?.has(nombre)) return;
          const nuevo = alternativaEditada(diccionario, editarAlternativa);
          if (nuevo === undefined) return;
          copia ??= copiarDiccionario(doc, propiedades);
          const editado = copiarDiccionario(doc, diccionario);
          try {
            escribirAlternativa(doc, editado, nuevo);
            copia.put(nombre, editado);
          } finally { editado.destroy(); }
        }
        finally { diccionario.destroy(); }
      });
      return copia;
    } catch (error) {
      copia?.destroy();
      throw error;
    } finally { propiedades.destroy(); }
  }

  function editar(contenido: MuPDF.PDFObject, recursos: MuPDF.PDFObject, estadoInicial?: EstadoTexto): ContenidoEditado | null {
    const datos = bytesDe(contenido);
    const originales = recursos.isDictionary() ? recursos.get('XObject') : doc.newNull();
    const nombres = new Map<number, string>();
    let propiedades: MuPDF.PDFObject | undefined;
    let propios: MuPDF.PDFObject | undefined;
    try {
      propiedades = editarPropiedades(recursos, estadoInicial ? undefined : opciones.separadas);
      const filtrado = quitarTextoInvisibleDelFlujo(datos, transparenciasDe(recursos), {
        conservarRecortes: opciones.conservarRecortes,
        conservarAvance: opciones.conservarAvance,
        estadoInicial,
        editarAlternativa: editarAlternativa && (bytes => {
          const cadena = doc.newByteString(bytes);
          try {
            const nuevo = editarAlternativa(cadena.asString());
            if (nuevo === undefined) return undefined;
            if (!nuevo.trim()) return '';
            const reemplazo = doc.newString(nuevo);
            try { return reemplazo.toString(true, true); } finally { reemplazo.destroy(); }
          } finally { cadena.destroy(); }
        }),
        cambiarForma(nombre, estado) {
          if (!originales.isDictionary()) return undefined;
          const original = originales.get(nombre);
          try {
            const copia = filtrarForma(original, recursos, estado);
            if (!copia) return undefined;
            if (editarAlternativa) {
              // La edición de ActualText es la misma en todos los usos de la
              // forma. Sustituye el recurso para que salga del PDF la versión anterior.
              propios ??= copiarDiccionario(doc, originales);
              propios.put(nombre, copia);
              return nombre;
            }
            const indice = copia.asIndirect();
            const existente = nombres.get(indice);
            if (existente) return existente;
            propios ??= copiarDiccionario(doc, originales);
            let nuevo = `CajaOcr${indice}`;
            for (;;) {
              const previo = propios.get(nuevo);
              const libre = previo.isNull();
              previo.destroy();
              if (libre) break;
              nuevo += '_';
            }
            propios.put(nuevo, copia);
            nombres.set(indice, nuevo);
            return nuevo;
          } finally { original.destroy(); }
        },
      });
      if (filtrado.contenido === datos && !propiedades && !propios) return null;
      const nuevos = propios || propiedades ? copiarDiccionario(doc, recursos) : undefined;
      if (propios) nuevos!.put('XObject', propios);
      if (propiedades) nuevos!.put('Properties', propiedades);
      return { contenido: filtrado.contenido, recursos: nuevos };
    } finally { propiedades?.destroy(); propios?.destroy(); originales.destroy(); }
  }

  function filtrarForma(forma: MuPDF.PDFObject, heredados: MuPDF.PDFObject, estadoPadre: EstadoTexto): MuPDF.PDFObject | null {
    if (!forma.isIndirect() || !forma.isStream()) return null;
    const numero = forma.asIndirect();
    if (activos.has(numero)) return null;
    const subtipo = forma.get('Subtype');
    try { if (subtipo.asName() !== 'Form') return null; } finally { subtipo.destroy(); }

    const locales = forma.get('Resources');
    const efectivos = locales.isDictionary() ? locales : heredados;
    const estado = estadoDeForma(forma, estadoPadre);
    const clave = `${numero}/${efectivos.pointer}/${estado.modo}/${estado.relleno}/${estado.trazo}`;
    try {
      if (formas.has(clave)) return formas.get(clave) ?? null;
      activos.add(numero);
      const resultado = editar(forma, efectivos, estado);
      if (!resultado) { formas.set(clave, null); return null; }
      const diccionario = copiarDiccionario(doc, forma);
      try {
        diccionario.delete('Filter');
        diccionario.delete('DecodeParms');
        if (resultado.recursos) diccionario.put('Resources', resultado.recursos);
        const copia = doc.addStream(resultado.contenido, diccionario);
        formas.set(clave, copia);
        return copia;
      } finally { diccionario.destroy(); resultado.recursos?.destroy(); }
    } finally { locales.destroy(); activos.delete(numero); }
  }

  try {
    if (contenido.isNull()) return;
    const resultado = editar(contenido, recursos);
    if (!resultado) return;
    const flujo = doc.addStream(resultado.contenido, {});
    try {
      pagina.put('Contents', flujo);
      if (resultado.recursos) pagina.put('Resources', resultado.recursos);
    } finally { flujo.destroy(); resultado.recursos?.destroy(); }
  } finally {
    for (const forma of formas.values()) forma?.destroy();
    contenido.destroy(); recursos.destroy(); pagina.destroy();
  }
}

/** Máscara para Tesseract, a partir del texto que el renderer pinta en la página. */
export function cajasDeTextoVisible(m: typeof MuPDF, pagina: MuPDF.PDFPage): MuPDF.Rect[] {
  const cajas: MuPDF.Rect[] = [];
  const grupos: number[] = [];
  let gruposOcultos = 0, mascaras = 0;
  const sinTrazo = new m.StrokeState({ lineCap: 'Butt', lineJoin: 'Miter', lineWidth: 0, miterLimit: 1 });
  const guardar = (texto: MuPDF.Text, matriz: MuPDF.Matrix, trazo: MuPDF.StrokeState, alfa: number) => {
    if (alfa > 0 && !gruposOcultos && !mascaras) cajas.push(texto.getBounds(trazo, matriz));
  };
  const dispositivo = new m.Device({
    fillText(texto, matriz, espacio, _color, alfa) {
      try { guardar(texto, matriz, sinTrazo, alfa); } finally { texto.destroy(); espacio.destroy(); }
    },
    strokeText(texto, trazo, matriz, espacio, _color, alfa) {
      try { guardar(texto, matriz, trazo, alfa); }
      finally { texto.destroy(); trazo.destroy(); espacio.destroy(); }
    },
    beginGroup(_caja, espacio, _aislado, _calado, _fondo, alfa) {
      espacio.destroy();
      const oculto = alfa === 0 ? 1 : 0;
      grupos.push(oculto);
      gruposOcultos += oculto;
    },
    endGroup() { gruposOcultos -= grupos.pop() ?? 0; },
    beginMask(_caja, _luminosidad, espacio) { espacio.destroy(); mascaras++; },
    endMask() { mascaras--; },
  });
  try {
    pagina.runPageContents(dispositivo, m.Matrix.identity);
    dispositivo.close();
    return cajas;
  } finally { dispositivo.destroy(); sinTrazo.destroy(); }
}
