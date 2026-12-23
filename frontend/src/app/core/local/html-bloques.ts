import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { Document as DocumentoMuPdf } from 'mupdf';
import { forzarDespues, separadorDePagina } from './html-saltos';
import type { BloqueDeAlturaFijaHtml } from './tipos';

type Elemento = DefaultTreeAdapterMap['element'];
type Nodo = DefaultTreeAdapterMap['node'];
type AbrirHtml = (alto: number) => DocumentoMuPdf;
type Bloque = BloqueDeAlturaFijaHtml & { nodo: Elemento; uri: string };
const TOLERANCIA = 0.1;

function declarar(nodo: Elemento, propiedad: string): void {
  const estilo = nodo.attrs.find(a => a.name === 'style');
  if (estilo) estilo.value += ';' + propiedad + '!important';
  else nodo.attrs.push({ name: 'style', value: propiedad + '!important' });
}

/** Mantiene cada caja de altura fija en una página si cabe entera en ella. */
export function prepararPaginacionDeBloques(raiz: Nodo, elementos: Elemento[], bloques: BloqueDeAlturaFijaHtml[],
                                           abrir: AbrirHtml, alto: number, margen: number,
                                           flotantes?: ReadonlySet<Elemento>) {
  const pagina = alto - 2 * margen;
  const prefijo = `bloque-${crypto.randomUUID()}`;
  const grupos: Bloque[][] = [], marcas: Elemento[] = [];
  const anteriores = new Map<Elemento, Elemento>();
  const padres = new Set<Nodo>();
  for (const bloque of bloques) {
    const nodo = elementos[bloque.indice], padre = nodo.parentNode;
    if (!padre || bloque.alto > pagina || bloque.alto <= bloque.inicio) continue;
    // MuPDF aplica la altura desde el borde interior superior, incluido el relleno inferior.
    declarar(nodo, `height:${bloque.alto - bloque.inicio}pt`);
    if (bloque.bordes) {
      declarar(nodo, `border-top-width:${bloque.bordes[0]}pt`);
      declarar(nodo, `border-bottom-width:${bloque.bordes[1]}pt`);
    }
    if (!padres.has(padre)) {
      padres.add(padre);
      let anterior: Elemento | undefined;
      for (const hijo of padre.childNodes) {
        if (arbolHtml.isElementNode(hijo)) {
          if (anterior) anteriores.set(hijo, anterior);
          anterior = hijo;
        } else if (arbolHtml.isTextNode(hijo) && hijo.value.trim()) anterior = undefined;
      }
    }
    let grupo = grupos.at(-1), previo = grupo?.at(-1);
    if (!grupo || !previo || previo.nodo !== anteriores.get(nodo) || previo.despues || bloque.antes) {
      grupo = [];
      grupos.push(grupo);
    }
    const id = `${prefijo}-${bloque.indice}`;
    const marca = arbolHtml.createElement('marca-bloque', html.NS.HTML, [
      { name: 'id', value: id },
      { name: 'style', value: 'display:block!important;height:0!important;margin:0!important;padding:0!important;border:0!important' },
    ]);
    const primero = nodo.childNodes[0];
    if (primero) arbolHtml.insertBefore(nodo, marca, primero);
    else arbolHtml.appendChild(nodo, marca);
    marcas.push(marca);
    grupo.push({ ...bloque, nodo, uri: '#' + id });
  }
  const limpiar = () => { for (const marca of marcas) arbolHtml.detachNode(marca); };
  if (!grupos.length) return;

  const porInicio = new Map(grupos.map((grupo, i) => [grupo[0].nodo, i + 1]));
  const porLimite = new Map<Elemento, number>();
  const pendientes = [raiz];
  let vistos = 0;
  while (pendientes.length) {
    const nodo = pendientes.pop()!;
    if (arbolHtml.isElementNode(nodo)) {
      vistos = porInicio.get(nodo) ?? vistos;
      if (nodo.tagName === 'table' || flotantes?.has(nodo)) porLimite.set(nodo, vistos);
    }
    if ('childNodes' in nodo) for (let i = nodo.childNodes.length - 1; i >= 0; i--) pendientes.push(nodo.childNodes[i]);
  }

  let continuo: DocumentoMuPdf | undefined;
  const posiciones = (documento: DocumentoMuPdf, grupo: Bloque[]) => grupo.map(bloque => {
    const posicion = documento.resolveLinkDestination(bloque.uri);
    return { pagina: posicion.page, y: posicion.y - bloque.inicio };
  });
  let medidas: ReturnType<typeof posiciones>[];
  try {
    continuo = abrir(1_000_000);
    medidas = grupos.map(grupo => posiciones(continuo!, grupo));
  } catch (error) {
    limpiar();
    throw error;
  } finally { continuo?.destroy(); }

  let normal: DocumentoMuPdf | undefined, siguiente = 0;
  const invalidar = () => {
    normal?.destroy();
    normal = undefined;
  };
  return {
    hasta(antesDe?: Elemento, antesDeGrupo?: (limite: Elemento) => boolean): boolean {
      const limite = antesDe ? porLimite.get(antesDe) ?? siguiente : grupos.length;
      let cambiado = false;
      for (; siguiente < limite; siguiente++) {
        const grupo = grupos[siguiente], posicionesContinuas = medidas[siguiente];
        if (antesDeGrupo?.(grupo[0].nodo)) {
          invalidar();
          cambiado = true;
        }
        if (posicionesContinuas.some(pos => pos.pagina < 0 || !Number.isFinite(pos.y) || pos.pagina !== posicionesContinuas[0].pagina)) continue;
        normal ??= abrir(alto);
        const actuales = posiciones(normal, grupo);
        let { pagina: hoja, y } = actuales[0], modificado = false;
        if (hoja < 0 || !Number.isFinite(y)) continue;
        for (const [i, bloque] of grupo.entries()) {
          if (y > TOLERANCIA && y + bloque.alto > pagina + TOLERANCIA) {
            hoja++;
            y = 0;
            if (modificado || actuales[i].pagina !== hoja || actuales[i].y > TOLERANCIA) {
              const previo = grupo[i - 1];
              if (previo) forzarDespues(previo.nodo, 'always');
              else arbolHtml.insertBefore(bloque.nodo.parentNode!, separadorDePagina('always'), bloque.nodo);
              if (bloque.margenSuperior) declarar(bloque.nodo, 'margin-top:0');
              modificado = true;
            }
          }
          if (i + 1 < grupo.length) y += posicionesContinuas[i + 1].y - posicionesContinuas[i].y;
        }
        if (modificado) {
          invalidar();
          cambiado = true;
        }
      }
      // La tabla o la banda que sigue puede cambiar la paginación.
      if (antesDe) invalidar();
      return cambiado;
    },
    destruir() {
      invalidar();
      limpiar();
    },
  };
}
