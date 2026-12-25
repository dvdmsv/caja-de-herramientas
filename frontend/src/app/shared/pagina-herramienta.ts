import { DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, defer, finalize, firstValueFrom, switchMap } from 'rxjs';

import { ApiService, ArchivoServidor, Resultado, ResumenTamano, VistaPrevia } from '../core/api.service';
import { EscritorioService } from '../core/escritorio.service';
import { loteReanudable, type LoteReanudable } from '../core/historial-trabajos';
import { UsoService } from '../core/uso.service';
import { TrabajosService } from '../core/trabajos.service';
import { ArchivoEnCola } from './file-queue/file-queue.component';
import { buscarPorSlug } from '../core/tools';
import { nuevoId } from '../core/ids';
import { sinAhorro } from './ahorro';
import {
  conEsperaDeLote, EstadoLote, FalloDeLote, finalDelLote, sumarResumen, textoDelLote,
} from './lote';
import { aviso, avisoErrorConInforme, avisoExito, avisoFallo, avisoInfo, mensajeDeError } from './notify';
import { AvanceTrabajo, avance, EstadoTrabajo } from './progreso';
import { esInformable } from '../core/informe-fallos';
import { repartirSubida } from './subida';
import { queElegir } from './tipos-archivo';

/** Cada cuánto se pregunta por dónde va el trabajo. */
const INTERVALO_SONDEO = 1000;

/**
 * Tope de preguntas de un mismo trabajo: algo más que el plazo más largo del
 * servidor (300 s de gunicorn), para que la última palabra sea siempre la
 * respuesta y no este reloj.
 */
const VUELTAS_MAXIMAS = 330;

/**
 * Comportamiento común a todas las páginas de herramienta: subir en cuanto se
 * sueltan los archivos, ejecutar la herramienta, mostrar el resultado y limpiar.
 *
 * Cada herramienta sólo aporta lo suyo: su `slug`, sus `opciones` y su
 * plantilla. Todo lo demás vive aquí para que las páginas no se repitan.
 */
export abstract class PaginaHerramienta {
  protected readonly api = inject(ApiService);
  private readonly usoSesion = inject(UsoService);
  /** En la aplicación de Windows: progreso en la barra de tareas y aviso al terminar. */
  private readonly escritorio = inject(EscritorioService);
  private readonly trabajos = inject(TrabajosService);
  private readonly cicloDeVista = inject(DestroyRef);
  private inicioTrabajo = 0;
  private seguimiento?: string;

  /**
   * La sesión se puede vaciar desde la barra superior, no sólo desde aquí: la
   * cola tiene que soltar entonces unos archivos que ya no están en el servidor.
   */
  private readonly alVaciarSesion = this.usoSesion.vaciada
    .pipe(takeUntilDestroyed())
    .subscribe(motivo => {
      if (motivo === 'caducidad' && (this.progreso >= 0 || this.procesando)) {
        // La primera operación tras el plazo puede estar subiendo archivos nuevos.
        this.archivos = this.archivos.filter(archivo => !archivo.id);
        this.olvidarResultado();
      } else {
        this.reiniciar();
      }
    });

  archivos: ArchivoEnCola[] = [];
  resultados: ArchivoServidor[] = [];
  resumen: ResumenTamano | null = null;
  /** Sólo la rellenan las herramientas que devuelven texto, como "a Markdown". */
  vistasPrevias: VistaPrevia[] = [];

  /** -1 cuando no hay ninguna subida en marcha. */
  progreso = -1;
  procesando = false;

  /** El último parte del trabajo; `null` mientras espera turno. */
  trabajo: EstadoTrabajo | null = null;
  cancelando = false;

  /** Por qué archivo va un lote (`unoPorUno`); `null` si no hay lote en marcha. */
  lote: EstadoLote | null = null;

  /**
   * Cómo se pinta el trabajo. Es un campo y no un getter a propósito: con un
   * getter, cada pasada de detección de cambios volvería a leer el reloj y el
   * valor cambiaría **dentro** de la misma pasada, que es justo lo que Angular
   * en desarrollo señala como binding inestable.
   *
   * Se recalcula en cada latido del sondeo, que es cuando puede cambiar algo.
   */
  avanceTrabajo: AvanceTrabajo = avance(null, 0);

  private trabajoId = '';
  /** Cuándo se vio empezar la etapa actual, por el reloj de aquí. */
  private vistoEn = 0;
  private sondeo?: ReturnType<typeof setInterval>;

  /** Identificador de la herramienta en el servidor y en el catálogo. */
  protected abstract readonly slug: string;

  /** Cuántos archivos hacen falta como mínimo para poder ejecutarla. */
  protected readonly minimoArchivos: number = 1;

  /**
   * Herramientas de un solo archivo que admiten lotes: con varios en la cola se
   * ejecutan una vez por archivo, en orden y con las mismas opciones (ver
   * `shared/lote.ts`). El backend no sabe nada: sigue leyendo `file_ids[0]`.
   */
  protected readonly unoPorUno: boolean = false;

  /** Opciones propias de la herramienta que se envían al servidor. */
  protected opciones(): Record<string, unknown> {
    return {};
  }

  /**
   * Gancho para quien necesite hacer algo con los archivos en cuanto están
   * arriba —"Editar metadatos" los inspecciona—. Se llama en toda subida que
   * acabe bien, también en los reintentos.
   */
  protected alTerminarSubida(): void {}

  /**
   * Gancho para quien necesite algo más de la respuesta que los archivos
   * —"Comparar PDF" saca de ahí su recuento—. Se llama sólo si ha ido bien.
   */
  protected alTerminar(_resultado: Resultado): void {}

  /**
   * Gancho para quien guarde algo más que la cola y los resultados —una
   * segunda cola, una vista previa, un informe—. Se llama al empezar de cero y
   * también cuando la sesión se vacía desde la barra superior, así que no debe
   * hablar con el servidor: ahí ya no queda nada.
   */
  protected alReiniciar(): void {}

  /** Texto del aviso cuando termina bien. */
  protected get mensajeExito(): string {
    return 'Listo';
  }

  protected get devuelveOriginalSinAhorro(): boolean {
    return true;
  }

  /** Para pasarse a `app-tool-controls` desde la plantilla. */
  get pagina(): PaginaHerramienta {
    return this;
  }

  get ocupado(): boolean {
    return this.progreso >= 0 || this.procesando || this.usoSesion.vaciando();
  }

  get pendientes(): ArchivoEnCola[] {
    return this.archivos.filter(archivo => archivo.estado !== 'subido');
  }

  get listo(): boolean {
    return this.archivos.length >= this.minimoArchivos && this.pendientes.length === 0 && !this.ocupado;
  }

  /**
   * Por qué no se puede pulsar todavía el botón principal, dicho para quien lo
   * mira; `null` si se puede, o si no hay nada útil que decir.
   *
   * Un botón apagado sin explicación obliga a adivinar. Esta versión cubre lo
   * común a todas; las herramientas que redefinen `listo` con requisitos
   * propios redefinen también esto, empezando por `super.motivoBloqueo`.
   */
  get motivoBloqueo(): string | null {
    if (this.usoSesion.vaciando()) {
      return 'Espera a que termine el vaciado del espacio de trabajo.';
    }
    if (this.listo || this.procesando) {
      return null;
    }
    if (this.progreso >= 0) {
      return 'Espera a que termine la subida.';
    }
    if (this.archivos.some(archivo => archivo.estado === 'error')) {
      return 'Algún archivo no se ha podido subir: reintenta la subida o quítalo de la lista.';
    }
    if (this.minimoArchivos > 0 && this.archivos.length === 0) {
      return `Elige ${queElegir(buscarPorSlug(this.slug)?.acepta ?? '')} para empezar.`;
    }
    if (this.archivos.length < this.minimoArchivos) {
      return `Añade al menos ${this.minimoArchivos} archivos.`;
    }
    return null;
  }

  /** Los archivos se suben al soltarlos: al pulsar el botón ya están arriba. */
  alAgregar(nuevos: ArchivoEnCola[]): void {
    this.olvidarResultado();
    this.subir(nuevos);
  }

  /** Cambiar la lista invalida el resultado anterior, que ya no le corresponde. */
  alCambiarLista(): void {
    this.olvidarResultado();
  }

  reintentar(): void {
    const fallidos = this.archivos.filter(archivo => archivo.estado === 'error');
    if (fallidos.length > 0) {
      this.subir(fallidos);
    }
  }

  ejecutar(): void {
    if (!this.listo) {
      return;
    }
    this.procesando = true;
    this.cancelando = false;
    // El orden de la lista es el orden con el que trabaja el servidor.
    const ids = this.archivos.map(archivo => archivo.id!).filter(Boolean);
    if (this.unoPorUno && ids.length > 1) {
      const plan = navigator.locks ? loteReanudable(this.slug, this.opciones(), ids) : undefined;
      if (plan) {
        const id = nuevoId();
        void this.trabajos.conLoteExclusivo(id, () => {
          this.iniciarSeguimiento(() => this.cancelar(), plan, id);
          return this.ejecutarLote(plan);
        }).catch(error => {
          this.procesando = false;
          avisar(error, 'No se ha podido iniciar el lote.');
        });
      } else {
        this.iniciarSeguimiento(() => this.cancelar());
        void this.ejecutarLote();
      }
      return;
    }

    this.iniciarSeguimiento(() => this.cancelar());
    this.lanzar(ids).subscribe({
      next: resultado => {
        this.procesando = false;
        this.avisarAlTerminar(true, resultado.files);
        this.resultados = resultado.files;
        this.resumen = resultado.resumen ?? null;
        this.vistasPrevias = resultado.vistas_previas ?? [];
        if (!this.cicloDeVista.destroyed) this.alTerminar(resultado);
        // Los resultados también ocupan sitio, y es justo lo que sorprende.
        this.usoSesion.refrescar();
        if (!this.cicloDeVista.destroyed) this.avisarExito();
      },
      error: err => {
        this.procesando = false;
        const cancelado = (err as { status?: number })?.status === 409;
        this.avisarAlTerminar(cancelado ? null : false, [], mensajeDeError(err, ''));
        if (cancelado) {
          // Lo ha parado quien mira: no es un fallo y no se cuenta como tal.
          if (!this.cicloDeVista.destroyed) avisoInfo('Trabajo cancelado.');
          return;
        }
        this.cancelando = false;
        if (!this.cicloDeVista.destroyed) avisar(err, 'No se ha podido completar la operación.');
      },
    });
  }

  /** Un trabajo con su identificador y su sondeo, que se para al acabar. */
  private lanzar(ids: string[], plan?: LoteReanudable): Observable<Resultado> {
    const trabajo = nuevoId();
    this.trabajoId = trabajo;
    this.trabajo = null;
    this.vistoEn = Date.now();
    this.refrescarAvance();
    this.arrancarSondeo();
    return defer(() => this.seguimientoDuradero()).pipe(
      switchMap(seguimiento => this.api.ejecutar(this.slug, { file_ids: ids, ...(plan?.opciones ?? this.opciones()) },
        trabajo, seguimiento, plan ? ids[0] : undefined)),
      finalize(() => this.pararSondeo()),
    );
  }

  /**
   * Un archivo detrás de otro, nunca a la vez: en la web contarían contra el
   * tope de trabajos por IP, y en la aplicación de Windows se repartirían la
   * misma máquina. Si uno falla se sigue con los demás y se dice al final;
   * cancelar para el que va y no empieza los siguientes.
   */
  private async ejecutarLote(plan?: LoteReanudable): Promise<void> {
    const cola = this.archivos.filter(archivo => archivo.id);
    this.olvidarResultado();
    const fallos: FalloDeLote[] = [];
    let hechos = 0;
    let cancelado = false;
    let informable = false;

    for (const [indice, archivo] of cola.entries()) {
      if (this.cancelando) {
        cancelado = true;
        break;
      }
      this.lote = { actual: indice + 1, total: cola.length };
      try {
        const resultado = await conEsperaDeLote(() => firstValueFrom(this.lanzar([archivo.id!], plan)), () => this.cancelando);
        hechos++;
        this.resultados = [...this.resultados, ...resultado.files];
        this.resumen = sumarResumen(this.resumen, resultado.resumen);
        if (!this.cicloDeVista.destroyed) this.alTerminar(resultado);
        this.usoSesion.refrescar();
      } catch (err) {
        if (this.cancelando || (err as { status?: number })?.status === 409) {
          cancelado = true;
          break;
        }
        informable ||= esInformable(err);
        fallos.push({ nombre: archivo.name, mensaje: mensajeDeError(err, 'No se ha podido completar.') });
      }
    }

    this.lote = null;
    this.procesando = false;
    this.cancelando = false;
    await this.avisarAlTerminar(cancelado ? null : fallos.length === 0, this.resultados,
      fallos.map(fallo => `${fallo.nombre}: ${fallo.mensaje}`).join(' '));
    if (this.cicloDeVista.destroyed) return;
    const final = finalDelLote(cola.length, hechos, fallos, cancelado);
    switch (final.tipo) {
      case 'exito': this.avisarExito(); break;
      case 'info': avisoInfo(final.texto); break;
      case 'aviso': informable ? avisoErrorConInforme(final.texto, true) : aviso(final.texto); break;
      case 'error': avisoErrorConInforme(final.texto, informable); break;
    }
  }

  private avisarExito(): void {
    if (this.devuelveOriginalSinAhorro && sinAhorro(this.resumen)) {
      avisoInfo('Ya estaba optimizado: te dejamos el original.');
    } else {
      avisoExito(this.mensajeExito);
    }
  }

  /** Pide parar el trabajo; lo para el propio trabajo, no esta llamada. */
  cancelar(): void {
    if (!this.procesando || this.cancelando || !this.trabajoId) {
      return;
    }
    this.cancelando = true;
    this.actualizarSeguimiento();
    this.api.cancelarTrabajo(this.trabajoId).subscribe({
      error: err => {
        this.cancelando = false;
        this.actualizarSeguimiento();
        avisoFallo(err, 'No se ha podido cancelar el trabajo.');
      },
    });
  }

  /**
   * Pregunta cada segundo por dónde va, mientras dura.
   *
   * Con `setInterval` y no con rxjs, como el keepalive del visor. El tope de
   * vueltas es una red de seguridad para el caso de que la respuesta no llegue
   * nunca —una pestaña que se queda abierta, un corte de red—: sin él, la
   * pregunta se repetiría para siempre.
   */
  private arrancarSondeo(): void {
    this.pararSondeo();
    let vueltas = 0;
    this.sondeo = setInterval(() => {
      if (++vueltas > VUELTAS_MAXIMAS || !this.procesando) {
        this.pararSondeo();
        return;
      }
      // El reloj corre aunque la consulta no conteste: lo que lleva el trabajo
      // se sabe aquí, y la barra estimada se mueve con eso.
      this.refrescarAvance();
      this.api.progresoDelTrabajo(this.trabajoId).subscribe({
        next: ({ estado }) => {
          // Cada etapa cuenta su propio tiempo: el servidor cambia `desde` al
          // empezar el trabajo, así que es lo que dice si esto es nuevo.
          if (estado && estado.desde !== this.trabajo?.desde) {
            this.vistoEn = Date.now();
          }
          this.trabajo = estado;
          this.refrescarAvance();
        },
        // Si una consulta falla no se dice nada: es un dato de cortesía y la
        // herramienta sigue su curso.
        error: () => {},
      });
    }, INTERVALO_SONDEO);
  }

  /**
   * El tiempo se mide con el reloj **de aquí** desde que se vio empezar la
   * etapa, y no con el `desde` del servidor: los dos relojes no tienen por qué
   * coincidir, y una diferencia de unos segundos dejaría la barra descolocada
   * desde el primer momento.
   */
  private refrescarAvance(): void {
    const actual = avance(this.trabajo, Date.now() - this.vistoEn);
    this.avanceTrabajo = this.lote ? { ...actual, etapa: `${textoDelLote(this.lote)} · ${actual.etapa}` } : actual;
    this.escritorio.progreso(this.avanceTrabajo);
    this.actualizarSeguimiento();
  }

  private actualizarSeguimiento(): void {
    if (this.seguimiento) {
      this.trabajos.avanzar(this.seguimiento, this.avanceTrabajo, this.trabajo?.cancelable ?? false, this.cancelando);
    }
  }

  private nombreHerramienta(): string {
    return buscarPorSlug(this.slug)?.nombre ?? 'Caja de herramientas';
  }

  protected iniciarSeguimiento(cancelar?: () => void, reanudacion?: LoteReanudable, id?: string): void {
    this.inicioTrabajo = Date.now();
    this.seguimiento = this.trabajos.iniciar(this.nombreHerramienta(), cancelar, reanudacion, id);
  }

  protected async seguimientoDuradero(): Promise<string | undefined> {
    return this.seguimiento && this.trabajos.seguimientoDuradero(this.seguimiento);
  }

  /** Conserva el resultado aunque la persona haya navegado a otra pantalla. */
  protected avisarAlTerminar(bien: boolean | null, archivos: ArchivoServidor[], mensaje = ''): Promise<void> | undefined {
    let fin: Promise<void> | undefined;
    if (this.seguimiento) {
      const estado = bien === null ? 'cancelado' : bien ? 'completado' : archivos.length ? 'parcial' : 'fallido';
      fin = this.trabajos.finalizar(this.seguimiento, estado, archivos, mensaje);
      this.seguimiento = undefined;
    }
    this.escritorio.terminado(this.nombreHerramienta(), bien,
      Date.now() - this.inicioTrabajo, this.archivos.map(archivo => archivo.name), mensaje);
    return fin;
  }

  protected pararSondeo(): void {
    clearInterval(this.sondeo);
    this.sondeo = undefined;
  }

  empezarDeCero(): void {
    // El reinicio lo hace `alVaciarSesion`, igual que si se vacía desde la barra.
    this.usoSesion.vaciar().subscribe({
      error: err => avisoFallo(err, 'No se han podido borrar los archivos.'),
    });
  }

  private reiniciar(): void {
    this.archivos = [];
    this.olvidarResultado();
    this.progreso = -1;
    this.alReiniciar();
  }

  private olvidarResultado(): void {
    this.trabajo = null;
    this.resultados = [];
    this.resumen = null;
    this.vistasPrevias = [];
  }

  /**
   * Sube una tanda de archivos llevando su progreso y su estado.
   *
   * Es `protected` y admite un aviso final porque hay herramientas, como la de
   * firmar, que manejan dos colas distintas y necesitan reaccionar en cuanto
   * una de ellas termina.
   */
  protected subir(items: ArchivoEnCola[], alTerminar?: () => void): void {
    items = items.filter(item => item.estado !== 'subido');
    if (!items.length) {
      this.alTerminarSubida();
      alTerminar?.();
      return;
    }
    items.forEach(item => (item.estado = 'subiendo'));
    this.progreso = 0;

    this.api.subir(items.map(item => item.file!)).subscribe({
      next: estado => {
        if (estado.tipo === 'progreso') {
          this.progreso = estado.porcentaje;
          return;
        }
        // El servidor puede admitir unos y rechazar otros; quién se queda con
        // cada identificador lo decide `repartirSubida`, que está aparte y
        // probada: desalinear esto no da ningún error, da el documento
        // equivocado.
        const reparto = repartirSubida(items, estado.archivos, estado.rechazados);
        reparto.admitidos.forEach(({ item, id }) => {
          item.id = id;
          item.estado = 'subido';
        });

        if (reparto.descartados.length > 0) {
          // Fuera de la cola: dejarlos ahí en rojo invita a reintentar algo que
          // va a volver a fallar, porque el problema es el archivo.
          const fuera = reparto.descartados.map(descartado => descartado.item);
          this.archivos = this.archivos.filter(archivo => !fuera.includes(archivo));
          avisoInfo(reparto.descartados.map(descartado => descartado.error).join(' '));
        }
        this.progreso = -1;
        this.usoSesion.refrescar();
        this.alTerminarSubida();
        alTerminar?.();
      },
      error: err => {
        items.forEach(item => (item.estado = 'error'));
        this.progreso = -1;
        const codigo = (err as { status?: number })?.status;
        // Un archivo que no vale o que no cabe sale de la cola: reintentarlo
        // volvería a fallar igual.
        if (codigo === 400 || codigo === 413) {
          this.archivos = this.archivos.filter(archivo => !items.includes(archivo));
        }
        avisar(err, 'No se han podido subir los archivos.');
      },
    });
  }
}

/**
 * Cuenta un error como lo que es.
 *
 * La pregunta que decide el tono: **¿esto se arregla esperando?** Si el servidor
 * dice que hay cola (429) o que está saturado (503), no ha fallado nada: en un
 * minuto funciona, y parar al usuario con un diálogo que tiene que cerrar sobra.
 * Que el documento sea demasiado grande (413) o tarde demasiado (504) sí es algo
 * que hay que leer y decidir, y lo demás es un fallo de verdad.
 */
function avisar(err: unknown, respaldo: string): void {
  const codigo = (err as { status?: number })?.status;
  // Un 503 con causa no es saturación: el trabajo se cayó, y repetirlo no lo arregla.
  if ((codigo === 429 || codigo === 503) && !esInformable(err)) {
    avisoInfo(mensajeDeError(err, respaldo));
  } else {
    avisoFallo(err, respaldo);
  }
}
