import { defaultTreeAdapter as arbolHtml, html, type DefaultTreeAdapterMap } from 'parse5';
import type { Document as DocumentoMuPdf } from 'mupdf';
import { marcarParrafo, separarTextoDesde, type LineaPaginada } from './html-parrafos-tabla';
import { separadorDePagina } from './html-saltos';
import type { ParrafoDeTablaHtml } from './tipos';

type Nodo = DefaultTreeAdapterMap['node'];
type Elemento = DefaultTreeAdapterMap['element'];
type Parrafo = { nodo: Elemento; estilo: ParrafoDeTablaHtml; continuado: boolean };

function marcarExtremo(nodo: Elemento, id: string, alPrincipio: boolean) {
  const marca = arbolHtml.createElement('marca-parrafo', html.NS.HTML, [
    { name: 'id', value: id },
    { name: 'style', value: 'display:inline!important;margin:0!important;padding:0!important;border:0!important' },
  ]);
  if (alPrincipio && nodo.childNodes.length) arbolHtml.insertBefore(nodo, marca, nodo.childNodes[0]);
  else arbolHtml.appendChild(nodo, marca);
  return marca;
}

function corteNecesario(lineas: LineaPaginada[], estilo: ParrafoDeTablaHtml, puedeMoverse: boolean) {
  if (lineas.length < 2) return;
  const primera = lineas[0], ultima = lineas.at(-1)!;
  const hayTextoAntes = puedeMoverse && primera.y > Math.max(0, estilo.inicio) + estilo.interlineado + 0.1;
  const primerSalto = lineas.findIndex(linea => linea.pagina > primera.pagina);
  if (primerSalto < 0) return;
  if (primerSalto < estilo.huerfanas && hayTextoAntes) return { mover: true } as const;
  const comienzoFinal = lineas.findIndex(linea => linea.pagina === ultima.pagina);
  const corte = lineas.length - estilo.viudas;
  if (corte >= comienzoFinal) return;
  const penultima = lineas[comienzoFinal - 1].pagina;
  const comienzoAnterior = lineas.findIndex(linea => linea.pagina === penultima);
  if (corte - comienzoAnterior >= estilo.huerfanas) return { mover: false, desde: lineas[corte].desde } as const;
  if (comienzoAnterior === 0 && hayTextoAntes) return { mover: true } as const;
  return undefined;
}

/** Revisa los párrafos anteriores a la siguiente caja que necesita su posición paginada. */
export function prepararPaginacionDeParrafos(raiz: Nodo, elementos: Elemento[], estilos: ParrafoDeTablaHtml[],
                                             abrir: (alto: number) => DocumentoMuPdf, alto: number, margen: number) {
  const clave = `data-parrafo-${crypto.randomUUID()}`;
  const porIndice = new Map(estilos.map(estilo => [String(estilo.indice), estilo]));
  for (const { indice } of estilos) elementos[indice]?.attrs.push({ name: clave, value: String(indice) });
  const procesados = new WeakSet<Elemento>();
  const buscar = (antesDe?: Elemento) => {
    const parrafos: Parrafo[] = [], nodos = [raiz];
    while (nodos.length) {
      const nodo = nodos.pop()!;
      if (nodo === antesDe) return parrafos;
      if (arbolHtml.isElementNode(nodo)) {
        // Las tablas ya resuelven sus propios saltos, incluidas las bandas de flotantes.
        if (nodo.tagName === 'table') continue;
        const indice = nodo.attrs.find(a => a.name === clave)?.value;
        const estilo = indice === undefined ? undefined : porIndice.get(indice);
        if (estilo && !procesados.has(nodo)) {
          // Si el flotante cambia el ancho, el fragmento fuera de la banda sigue siendo parte del mismo párrafo.
          parrafos.push({ nodo, estilo, continuado: nodo !== elementos[estilo.indice] });
        }
      }
      if ('childNodes' in nodo) for (let i = nodo.childNodes.length - 1; i >= 0; i--) nodos.push(nodo.childNodes[i]);
    }
    return antesDe ? [] : parrafos;
  };
  let serie = 0;
  return {
    hasta(antesDe?: Elemento): boolean {
      const parrafos = buscar(antesDe);
      if (!parrafos.length) return false;
      const marcas = parrafos.map(({ nodo, estilo, continuado }) => {
        const id = `${clave}-${serie++}`;
        return { nodo, estilo, continuado, id, comienzo: marcarExtremo(nodo, id, true), final: marcarExtremo(nodo, id + '-fin', false) };
      });
      let normal: DocumentoMuPdf | undefined;
      let cambiado = false;
      const invalidar = () => { normal?.destroy(); normal = undefined; };
      try {
        for (const { nodo, estilo, continuado, id } of marcas) {
          procesados.add(nodo);
          let movido = false;
          while (true) {
            normal ??= abrir(alto);
            const primero = normal.resolveLinkDestination('#' + id);
            const ultimo = normal.resolveLinkDestination('#' + id + '-fin');
            if (primero.page < 0 || ultimo.page <= primero.page) break;
            invalidar();
            const marcador = marcarParrafo(nodo, estilo, 0, id + '-linea');
            let corte: ReturnType<typeof corteNecesario>;
            let punto: ReturnType<typeof marcador.puntoEn>;
            try {
              normal = abrir(alto);
              const lineas = marcador.medirPaginado(normal, alto - 2 * margen);
              corte = lineas && lineas.at(-1)?.pagina === ultimo.page
                ? corteNecesario(lineas, estilo, !movido && !continuado) : undefined;
              punto = corte && !corte.mover ? marcador.puntoEn(corte.desde) : undefined;
            } finally {
              marcador.restaurar();
              invalidar();
            }
            if (!corte) break;
            if (corte.mover && nodo.parentNode) {
              arbolHtml.insertBefore(nodo.parentNode, separadorDePagina('always'), nodo);
              const css = nodo.attrs.find(a => a.name === 'style');
              if (css) css.value += ';margin-top:0!important';
              else nodo.attrs.push({ name: 'style', value: 'margin-top:0!important' });
              movido = true;
              cambiado = true;
            } else {
              if (punto) {
                const resto = separarTextoDesde(nodo, punto.texto, punto.posicion);
                arbolHtml.appendChild(nodo, separadorDePagina('always'));
                for (const hijo of [...resto.childNodes]) {
                  arbolHtml.detachNode(hijo);
                  arbolHtml.appendChild(nodo, hijo);
                }
                cambiado = true;
              }
              break;
            }
          }
        }
      } finally {
        invalidar();
        for (const { comienzo, final } of marcas) {
          arbolHtml.detachNode(comienzo);
          arbolHtml.detachNode(final);
        }
      }
      return cambiado;
    },
    destruir(): void {
      const nodos = [raiz];
      while (nodos.length) {
        const nodo = nodos.pop()!;
        if (arbolHtml.isElementNode(nodo)) nodo.attrs = nodo.attrs.filter(a => a.name !== clave);
        if ('childNodes' in nodo) for (const hijo of nodo.childNodes) nodos.push(hijo);
      }
    },
  };
}
