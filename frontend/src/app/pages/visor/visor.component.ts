
import {
  AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, ElementRef, HostListener,
  NgZone, OnDestroy, ViewChild, inject, signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Capacitor } from '@capacitor/core';
import { filter, firstValueFrom } from 'rxjs';
import { RouterLink } from '@angular/router';

import { COMPACTA, cumple } from '../../core/pantalla';
import { SIN_SERVIDOR } from '../../core/plataforma';
import { EntradaArchivo, TraspasoService } from '../../core/traspaso.service';
import { ApiService, ArchivoServidor, ZonasAnonimizado } from '../../core/api.service';
import { CarpetasDeEntradaService } from '../../core/carpetas-de-entrada.service';
import { nuevoId } from '../../core/ids';
import { MemoriaDocumentoService, Recuerdo } from '../../core/memoria-documento.service';
import { origenDelArchivo } from '../../core/origen-archivo';
import { UsoService } from '../../core/uso.service';
import {
  AdjuntoPdf, AperturaCancelada, CapaPdf, DocumentoPdf, MarcadorPdf, PdfService,
} from '../../core/pdf.service';
import { VisorRenderService } from '../../core/visor-render.service';
import {
  avisoError, avisoExito, aviso, confirmar, mensajeDeError, pedirContrasena,
} from '../../shared/notify';
import { IDS_DE_DATO, nombreDeDato } from '../../shared/datos-personales';
import { avisosSinRevisar } from '../../shared/sin-revisar';
import { copiarAlPortapapeles } from '../../shared/portapapeles';
import { Coincidencia, IndiceTexto, OpcionesBusqueda } from './buscador';
import { DestinoPdf } from './enlaces';
import { Propiedad, etiquetasUtiles, paginaDeEtiqueta, propiedades } from './documento-info';
import { GestoZoom } from './gesto-zoom';
import {
  Creada, EstiloDibujo, FirmaPendiente, HerramientaDibujo,
} from './capa-dibujo.component';
import { VisorFirmaComponent } from './firma-visor.component';
import { ExistentePdf } from '../../core/pdf.service';
import { mostrarAtajos } from './atajos';
import { VisorPresentacionComponent } from './presentacion.component';
import { imprimirImagenes, paginasParaImprimir, prepararImpresionAndroid } from './impresion';
import { Punto, anclar, desplazamientoTras, factorPermitido } from './zoom';
import {
  Anotacion, CambioDeAnotacion, Cambios, ColorSubrayado, ColorTachado, Figura, Marca, Texto,
} from './cambios';
import {
  Disposicion, MODOS_LECTURA, Medida, ModoLectura, PaginaColocada, calcularDisposicion,
  columnasDe, escalaParaAjustar, filasVisibles, paginaEnFoco, paginaVecina,
} from './disposicion';
import {
  AccionSeleccion, CambioDeColor, CampoRelleno, EstiloEscritura, Seleccion, TextoEditado,
  TextoMovido, TextoNuevo, VisorPaginaComponent,
} from './pagina.component';
import { Pestana, VisorPanelComponent } from './panel.component';
import {
  COLORES_TEXTO, ColorTexto, FUENTES, Fuente, TAMANO_MAXIMO, TAMANO_MINIMO, TAMANO_POR_DEFECTO,
  tamanoValido,
} from './tipografia';

type Herramienta = 'leer' | 'subrayar' | 'tachar' | 'texto' | HerramientaDibujo;

const DE_DIBUJO = new Set<string>(['nota', 'dibujar', 'forma', 'sello', 'firma']);

/** Los sellos que se ofrecen; se puede escribir cualquier otro. */
const SELLOS = ['APROBADO', 'RECIBIDO', 'REVISADO', 'BORRADOR', 'PAGADO', 'COPIA', 'URGENTE'];
type ModoZoom = 'ancho' | 'pagina' | 'libre';

/** Una página lista para colocarse en el lienzo de lectura. */
interface EnPantalla {
  colocada: PaginaColocada;
  top: number;
}

interface EstadoDocumento {
  recuerdo: Recuerdo;
  cambios: Cambios;
  resultado: ArchivoServidor | null;
  descargaOriginal: boolean;
  fileId: string | null;
  contrasena?: string | null;
  pestana: Pestana;
  panelAbierto: boolean;
  consulta: string;
  opcionesBusqueda: OpcionesBusqueda;
  desplazamiento?: { top: number; left: number; ancho: number; alto: number };
}

interface DocumentoEnVisor {
  archivo: File;
  huella: string;
  estado?: EstadoDocumento;
}

const SEPARACION = 16;
const ESCALA_MINIMA = 0.2;
const ESCALA_MAXIMA = 6;

/** Cada cuánto se le dice al servidor que seguimos aquí. */
const KEEPALIVE = 15 * 60 * 1000;

/** Cuánto se espera antes de guardar la posición y el borrador en el navegador. */
const ESPERA_MEMORIA = 800;

/** Compartido para que las páginas sin marcas no reciban un array nuevo cada vez. */
const SIN_MARCAS: Marca[] = [];
const SIN_COINCIDENCIAS: Coincidencia[] = [];
const SIN_ANOTACIONES: Anotacion[] = [];

/**
 * A partir de cuántas coincidencias se avisa de que repasarlas no es realista.
 *
 * El visor existe para **revisar** antes de borrar; con miles de marcas eso ya
 * no lo hace nadie, y para eso está la herramienta suelta. No se impide —puede
 * que quien lo haga sepa lo que quiere—, se dice.
 */
const REVISABLES = 500;

@Component({
  selector: 'app-visor',
  imports: [FormsModule, RouterLink, VisorPaginaComponent, VisorPanelComponent,
            VisorPresentacionComponent, VisorFirmaComponent],
  templateUrl: './visor.component.html',
  styleUrl: './visor.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VisorComponent implements AfterViewInit, OnDestroy {
  @ViewChild('lectura') lecturaRef?: ElementRef<HTMLElement>;
  @ViewChild('lienzo') lienzoRef?: ElementRef<HTMLElement>;

  // --- documento --------------------------------------------------------
  archivo: File | null = null;
  documento: DocumentoPdf | null = null;
  documentosAbiertos: DocumentoEnVisor[] = [];
  documentoActivo: DocumentoEnVisor | null = null;
  /** Si está desplegada la pregunta de dónde abrir el siguiente documento. */
  preguntandoDonde = false;
  readonly puedeAbrirDesdeCarpeta = signal(false);
  readonly eligiendoDeCarpeta = signal(false);
  medidas: Medida[] = [];
  indice: MarcadorPdf[] = [];
  /** Las etiquetas de página del documento («iv», «A-3»), si aportan algo. */
  etiquetas: string[] | null = null;
  propiedades: Propiedad[] = [];
  capas: CapaPdf[] = [];
  adjuntos: AdjuntoPdf[] = [];
  /** Sube al encender o apagar una capa, para que las páginas se redibujen. */
  versionCapas = 0;
  /** Las capas tal y como se dejaron la última vez, hasta que se sepa cuáles hay. */
  private capasRecordadas?: Record<string, boolean>;
  cargando = false;
  arrastrando = false;

  // --- vista ------------------------------------------------------------
  escala = 1;
  /**
   * Cómo encaja la página al abrir un documento.
   *
   * En pantalla ancha se enseña la página entera: ajustar al ancho hace que una
   * A4 salga al 190 % y sólo se vea el tercio de arriba, que no es forma de
   * empezar a leer. En una pantalla compacta manda el ancho, porque la página
   * completa dejaría el texto ilegible (y en un móvil apaisado, diminuta).
   */
  modoZoom: ModoZoom = cumple(COMPACTA) ? 'ancho' : 'pagina';
  modoLectura: ModoLectura = 'continuo';
  /** Si está desplegada la elección del modo de lectura en la barra. */
  eligiendoModo = false;
  readonly modosLectura = MODOS_LECTURA;
  readonly nombresModo: Record<ModoLectura, { titulo: string; icono: string }> = {
    continuo: { titulo: 'Todas seguidas', icono: 'bi-view-stacked' },
    pagina: { titulo: 'Página a página', icono: 'bi-file-earmark' },
    dos: { titulo: 'Dos páginas', icono: 'bi-layout-split' },
    libro: { titulo: 'Libro: la portada sola y luego de dos en dos', icono: 'bi-book' },
  };
  oscuro = false;
  /** Si se está en el modo presentación. */
  presentando = false;
  paginaActual = 1;
  visibles: EnPantalla[] = [];
  disposicion: Disposicion = { filas: [], altoTotal: 0, anchoTotal: 0 };

  // --- edición ----------------------------------------------------------
  cambios = new Cambios();
  herramienta: Herramienta = 'leer';
  readonly enAndroid = SIN_SERVIDOR;
  /** Si al soltar una selección leyendo se ofrece qué hacer con ella. */
  menuAlSeleccionar = true;
  colorSubrayado: ColorSubrayado = 'amarillo';
  colorTachado: ColorTachado = 'negro';
  /** Con qué sale el próximo texto que se escriba. */
  estiloEscritura: EstiloEscritura = {
    fuente: 'sans', tamano: TAMANO_POR_DEFECTO, color: 'negro', negrita: false, cursiva: false,
  };
  /** El texto seleccionado, al que aplica lo que se toque en la barra. */
  textoActivo: string | null = null;
  /** Si el documento trae campos rellenables; hasta saberlo, no se anuncia nada. */
  hayCampos = false;
  /** Si se enseñan esos campos como controles. */
  conFormulario = true;
  /** Si se está buscando datos personales; el botón se apaga mientras tanto. */
  buscandoDatos = false;
  /** Con qué sale la próxima nota, dibujo, forma o sello. Se recuerda entre documentos. */
  estiloDibujo: EstiloDibujo = {
    color: 'rojo', grosor: 2, figura: 'rectangulo', sello: 'APROBADO', selloConFecha: true,
  };
  readonly sellos = SELLOS;
  readonly figuras: { figura: Figura; titulo: string; icono: string }[] = [
    { figura: 'rectangulo', titulo: 'Rectángulo', icono: 'bi-square' },
    { figura: 'elipse', titulo: 'Elipse', icono: 'bi-circle' },
    { figura: 'linea', titulo: 'Línea', icono: 'bi-slash-lg' },
    { figura: 'flecha', titulo: 'Flecha', icono: 'bi-arrow-up-right' },
  ];
  readonly grosores = [1, 2, 4, 8];
  /** La firma ya preparada, esperando a que se pulse dónde ponerla. */
  firma: FirmaPendiente | null = null;
  pidiendoFirma = false;
  /** La nota, el dibujo, la forma, el sello o la firma elegidos. */
  anotacionElegida: string | null = null;
  /** Las anotaciones que traía el documento, para el panel; se leen al abrir la pestaña. */
  existentesDelDocumento: ExistentePdf[] | null = null;

  private readonly resultadosPorPagina = new Map<number, Coincidencia[]>();
  private resultadosIndexados: Coincidencia[] | null = null;
  private readonly anotacionesPorPagina = new Map<number, Anotacion[]>();
  private anotacionesIndexadas: Anotacion[] | null = null;
  /** Marcas por página, para no filtrar la lista entera en cada repintado. */
  private readonly marcasPorPagina = new Map<number, Marca[]>();
  /** Sobre qué lista se armó el índice; si cambia la identidad, se rehace. */
  private marcasIndexadas: Marca[] | null = null;

  readonly fuentes = FUENTES;
  readonly coloresTexto = COLORES_TEXTO;
  readonly tamanoMinimo = TAMANO_MINIMO;
  readonly tamanoMaximo = TAMANO_MAXIMO;
  guardando = false;
  private sePidioCopia = false;
  descargaOriginal = false;
  resultado: ArchivoServidor | null = null;
  /** Mientras se preparan las páginas para imprimir: cuántas van. */
  imprimiendo: { hechas: number; total: number; preparando: boolean } | null = null;
  private cancelarImpresion?: AbortController;

  // --- panel y búsqueda -------------------------------------------------
  /**
   * En pantallas compactas el documento manda: el panel se abre a mano. Cuenta
   * también el móvil apaisado, que por ancho parecería un escritorio.
   */
  panelAbierto = !cumple(COMPACTA);
  pestana: Pestana = 'paginas';
  consulta = '';
  resultados: Coincidencia[] = [];
  resultadoActual = -1;
  opcionesBusqueda: OpcionesBusqueda = { palabraEntera: false, mayusculas: false };
  indexadas = 0;
  indexando = false;

  private readonly traspaso = inject(TraspasoService);
  private readonly api = inject(ApiService);
  private readonly carpetas = inject(CarpetasDeEntradaService);
  private readonly destruccion = inject(DestroyRef);
  private readonly pdf = inject(PdfService);
  private readonly render = inject(VisorRenderService);
  private readonly memoria = inject(MemoriaDocumentoService);
  private readonly usoSesion = inject(UsoService);
  private readonly zone = inject(NgZone);
  private readonly cd = inject(ChangeDetectorRef);

  private readonly buscador = new IndiceTexto();
  private huella = '';
  private apertura = 0;
  private revision = 0;
  private subida?: Promise<string>;
  private fileId: string | null = null;
  private temporizadorMemoria?: ReturnType<typeof setTimeout>;
  private temporizadorKeepalive?: ReturnType<typeof setInterval>;
  private pendienteDeCuadro = false;
  private pendienteDeTamano = false;
  private observadorTamano?: ResizeObserver;
  private ultimaVentana = '';
  private gesto?: GestoZoom;
  /** El punto fijo del gesto en curso, en coordenadas del lienzo de lectura. */
  private origenGesto: Punto | null = null;
  private readonly llegadasPendientes: EntradaArchivo[] = [];
  private vistaPreparada = false;

  // --- ciclo de vida ----------------------------------------------------

  constructor() {
    this.usoSesion.vuelveAlPrimerPlano.pipe(takeUntilDestroyed()).subscribe(() => this.mantenerSesion());
    this.usoSesion.vaciada.pipe(takeUntilDestroyed()).subscribe(() => this.olvidarArchivosDeTrabajo());
    void this.carpetas.guardaJuntoAlOriginal()
      .then(activo => this.puedeAbrirDesdeCarpeta.set(activo)).catch(() => undefined);
    if (this.enAndroid) {
      this.traspaso.lleganAlVisor.pipe(takeUntilDestroyed()).subscribe(archivos => {
        this.llegadasPendientes.push(...archivos.map(file => ({ file, name: file.name, size: file.size })));
        this.abrirSiguienteLlegada();
      });
    }
    const preferencias = this.memoria.preferencias();
    if (typeof preferencias['menuAlSeleccionar'] === 'boolean') {
      this.menuAlSeleccionar = preferencias['menuAlSeleccionar'] as boolean;
    }
    if (preferencias['modoZoom'] === 'ancho' || preferencias['modoZoom'] === 'pagina') {
      this.modoZoom = preferencias['modoZoom'];
    }
    const estilo = preferencias['estiloDibujo'];
    if (estilo && typeof estilo === 'object') {
      this.estiloDibujo = { ...this.estiloDibujo, ...(estilo as Partial<EstiloDibujo>) };
    }
  }

  ngAfterViewInit(): void {
    // El visor es de la familia de los PDF: sus botones, en ese color (estilos/tema.css).
    document.documentElement.dataset['categoria'] = 'pdf';
    // Un PDF que llega de otra herramienta ("Usar en…" o soltado en el inicio).
    const [llegado] = this.traspaso.tomar();
    if (llegado?.file) {
      this.llegadasPendientes.unshift(llegado);
    }
    this.vistaPreparada = true;
    if (this.llegadasPendientes.length) setTimeout(() => {
      if (!this.destruccion.destroyed) this.abrirSiguienteLlegada();
    });
    // El desplazamiento no pasa por Angular: se dispara decenas de veces por
    // segundo y sólo interesa cuando cambia lo que hay que enseñar.
    this.zone.runOutsideAngular(() => {
      this.lecturaRef?.nativeElement.addEventListener('scroll', this.alDesplazar, { passive: true });
    });
    this.temporizadorKeepalive = setInterval(() => this.mantenerSesion(), KEEPALIVE);

    // Se vigila el tamaño real del área de lectura en vez de adivinar cuándo
    // cambia. Cubre de una vez el panel que se abre o se cierra, la ventana que
    // se redimensiona y —lo que fallaba— el primer cálculo, que se hacía antes
    // de que el panel existiera en el DOM y dejaba la página descentrada.
    this.zone.runOutsideAngular(() => {
      const lectura = this.lecturaRef?.nativeElement;
      if (lectura) {
        this.observadorTamano = new ResizeObserver(() => this.alCambiarTamano());
        this.observadorTamano.observe(lectura);
        this.gesto = new GestoZoom(lectura,
          factor => factorPermitido(this.escala, factor, ESCALA_MINIMA, ESCALA_MAXIMA),
          (factor, origen) => this.ampliarProvisional(factor, origen),
          (factor, origen) => this.zone.run(() => this.ampliarEn(factor, origen)));
      }
    });
  }

  private readonly alCambiarTamano = (): void => {
    if (!this.documento || this.pendienteDeTamano) {
      return;
    }
    this.pendienteDeTamano = true;
    requestAnimationFrame(() => {
      this.pendienteDeTamano = false;
      this.zone.run(() => this.recolocarTrasTamano());
    });
  };

  /**
   * Como `ampliarEn`: el alto nuevo se aplica antes de desplazarse. Si no, el
   * navegador recorta el salto al alto viejo, y girar el móvil en la página 3
   * dejaba en la 2.
   */
  private recolocarTrasTamano(): void {
    const lectura = this.lecturaRef?.nativeElement;
    if (!lectura || !this.documento) {
      return;
    }
    const { disposicion: antes, paginaActual: pagina } = this;
    const arriba = lectura.scrollTop;
    this.recalcular(false);
    this.cd.detectChanges();
    lectura.scrollTop = desplazamientoTras(antes, this.disposicion, arriba);
    this.actualizarVisibles();
    // En la última página el tope del desplazamiento puede haber dejado arriba la anterior.
    if (this.paginaActual !== pagina) {
      this.irAPagina(pagina, false);
      this.actualizarVisibles();
    }
    this.cd.detectChanges();
  }

  ngOnDestroy(): void {
    if (document.documentElement.dataset['categoria'] === 'pdf') {
      delete document.documentElement.dataset['categoria'];
    }
    this.lecturaRef?.nativeElement.removeEventListener('scroll', this.alDesplazar);
    this.observadorTamano?.disconnect();
    this.gesto?.destruir();
    clearInterval(this.temporizadorKeepalive);
    clearTimeout(this.temporizadorMemoria);
    this.llegadasPendientes.length = 0;
    this.cerrar();
    this.documentosAbiertos = [];
    this.documentoActivo = null;
  }

  @HostListener('window:beforeunload', ['$event'])
  alSalir(evento: BeforeUnloadEvent): void {
    this.guardarEnMemoria();
    if (this.cambios.hayAlgo && !this.resultado) {
      evento.preventDefault();
    }
  }

  // --- abrir ------------------------------------------------------------

  private abrirSiguienteLlegada(): void {
    if (!this.vistaPreparada || this.cargando) return;
    const llegada = this.llegadasPendientes.shift();
    if (llegada?.file) void this.abrir(llegada.file, llegada.id, this.enAndroid);
  }

  alSoltarArchivo(evento: DragEvent): void {
    evento.preventDefault();
    this.arrastrando = false;
    const archivo = evento.dataTransfer?.files?.[0];
    if (archivo) {
      this.abrir(archivo);
    }
  }

  alElegirArchivo(evento: Event): void {
    this.abrirDesdeSelector(evento, false);
  }

  alElegirEnOtraPestana(evento: Event): void {
    this.abrirDesdeSelector(evento, true);
  }

  private abrirDesdeSelector(evento: Event, nuevaPestana: boolean): void {
    const selector = evento.target as HTMLInputElement;
    const archivo = selector.files?.[0];
    // Se vacía para que volver a elegir el mismo archivo cuente como un cambio:
    // si no, el navegador no avisa y parecería que el botón no hace nada.
    selector.value = '';
    if (archivo) {
      this.preguntandoDonde = false;
      void this.abrir(archivo, undefined, nuevaPestana);
    }
  }

  async abrirDesdeCarpeta(nuevaPestana = false): Promise<void> {
    if (this.cargando || this.eligiendoDeCarpeta()) return;
    this.eligiendoDeCarpeta.set(true);
    this.preguntandoDonde = false;
    const apertura = this.apertura;
    try {
      if (!await this.carpetas.guardaJuntoAlOriginal()) {
        this.puedeAbrirDesdeCarpeta.set(false);
        return;
      }
      if (apertura !== this.apertura || this.cargando || this.destruccion.destroyed) return;
      const [archivo] = await this.carpetas.leer('.pdf,application/pdf', false);
      if (!archivo || apertura !== this.apertura || this.cargando || this.destruccion.destroyed) return;
      if (!nuevaPestana && !await this.confirmarSustitucion()) return;
      if (apertura === this.apertura && !this.cargando && !this.destruccion.destroyed) {
        await this.abrir(archivo, undefined, nuevaPestana);
      }
    } catch (error) {
      if (!this.destruccion.destroyed) {
        avisoError(mensajeDeError(error, error instanceof Error ? error.message : 'No se ha podido leer la carpeta.'));
      }
    } finally {
      this.eligiendoDeCarpeta.set(false);
    }
  }

  // --- abrir otro documento ---------------------------------------------

  alternarDondeAbrir(): void {
    this.preguntandoDonde = !this.preguntandoDonde;
  }

  /**
   * Recoge la pregunta, pero no ahora mismo.
   *
   * El enlace de la ventana nueva se quita del DOM al recogerla, y quitarlo
   * dentro de su propio clic cancela la navegación: la pestaña no se abría.
   * Se deja para el ciclo siguiente, cuando el navegador ya la ha lanzado.
   */
  cerrarPreguntaDespues(): void {
    setTimeout(() => {
      this.preguntandoDonde = false;
      this.cd.markForCheck();
    });
  }

  /**
   * Cierra la pregunta al pulsar en cualquier otro sitio.
   *
   * Va por `click` y no por `pointerdown`: con `pointerdown` se cerraría antes
   * de que llegara el clic al propio botón de la pregunta.
   */
  @HostListener('document:click', ['$event'])
  alPulsarFueraDeLaPregunta(evento: Event): void {
    if (this.preguntandoDonde
        && !(evento.target as HTMLElement)?.closest?.('.abrir-otro')) {
      this.preguntandoDonde = false;
      this.cd.markForCheck();
    }
  }

  /**
   * Abre otro documento aquí mismo.
   *
   * Lo que estuviera a medias no se pierde —al cerrar se guarda en el
   * navegador y vuelve al abrir otra vez ese archivo—, pero conviene decirlo:
   * lo que no hay es un PDF con los cambios dentro hasta que se guarda.
   */
  async abrirEnEstaVentana(selector: HTMLInputElement): Promise<void> {
    if (await this.confirmarSustitucion()) selector.click();
  }

  private confirmarSustitucion(): Promise<boolean> {
    if (!this.hayCambios || (this.enAndroid && this.resultado)) return Promise.resolve(true);
    return confirmar(
      'Tienes cambios sin guardar',
      'Se quedan apuntados en este navegador y vuelven al abrir de nuevo este archivo, '
      + 'pero todavía no están dentro del PDF. ¿Abres otro documento?',
      'Abrir otro');
  }

  /**
   * Soltar un PDF encima del que está abierto lo abre aquí, con la misma
   * pregunta que «Abrir otro» si hay cambios sin guardar.
   */
  alArrastrarSobreDocumento(evento: DragEvent): void {
    if (this.documento && evento.dataTransfer?.types.includes('Files')) {
      evento.preventDefault();
      this.arrastrando = true;
    }
  }

  async alSoltarSobreDocumento(evento: DragEvent): Promise<void> {
    if (!this.documento) {
      return;
    }
    evento.preventDefault();
    this.arrastrando = false;
    const archivo = evento.dataTransfer?.files?.[0];
    if (!archivo) {
      return;
    }
    if (this.hayCambios && !await confirmar(
      'Tienes cambios sin guardar',
      'Se quedan apuntados en este navegador y vuelven al abrir de nuevo este archivo, '
      + 'pero todavía no están dentro del PDF. ¿Abres el que has soltado?',
      'Abrir')) {
      return;
    }
    this.abrir(archivo);
  }

  ayuda(): void {
    mostrarAtajos();
  }

  abrirEnOtraPestana(selector: HTMLInputElement): void {
    this.preguntandoDonde = false;
    selector.click();
  }

  async activarDocumento(pestana: DocumentoEnVisor): Promise<void> {
    if (pestana !== this.documentoActivo) await this.abrir(pestana.archivo, undefined, true, pestana);
  }

  async cerrarDocumento(pestana: DocumentoEnVisor): Promise<void> {
    if (this.cargando) return;
    const activa = pestana === this.documentoActivo;
    const cambios = activa ? this.cambios : pestana.estado?.cambios;
    const resultado = activa ? this.resultado : pestana.estado?.resultado;
    if (cambios?.hayAlgo && !resultado && !await confirmar(
      'Tienes cambios sin guardar',
      'El borrador se recupera al volver a abrir este PDF. ¿Cierras el documento?',
      'Cerrar documento')) return;
    if (!this.documentosAbiertos.includes(pestana) || this.cargando) return;
    if (pestana === this.documentoActivo) {
      const i = this.documentosAbiertos.indexOf(pestana);
      const siguiente = this.documentosAbiertos[i + 1] ?? this.documentosAbiertos[i - 1];
      if (siguiente) {
        await this.activarDocumento(siguiente);
        if (pestana === this.documentoActivo) return;
      } else {
        this.cerrar();
        this.documentoActivo = null;
      }
    }
    this.documentosAbiertos = this.documentosAbiertos.filter(una => una !== pestana);
    this.cd.markForCheck();
  }

  async abrir(archivo: File, idExistente?: string, nuevaPestana = false, destino?: DocumentoEnVisor): Promise<void> {
    // Por la extensión o por el tipo: lo que llega de otro programa al
    // arrastrar a veces no trae «.pdf» en el nombre.
    if (!archivo.name.toLowerCase().endsWith('.pdf') && archivo.type !== 'application/pdf') {
      avisoError('El visor sólo abre archivos PDF.');
      return;
    }

    if (this.enAndroid && this.cargando) return;
    if (!this.enAndroid) this.cerrar();
    let apertura = this.apertura;
    this.cargando = true;
    this.cd.markForCheck();

    let abierto: DocumentoPdf | undefined;
    try {
      const huellaDelArchivo = destino?.huella ?? await this.memoria.huella(archivo);
      if (apertura !== this.apertura) return;
      const huella = this.enAndroid && !destino ? `${huellaDelArchivo}:${archivo.name}` : huellaDelArchivo;
      if (this.enAndroid && !destino) {
        const carpeta = this.carpetaDeEntradaAndroid(archivo);
        destino = this.documentosAbiertos.find(pestana =>
          pestana.huella === huella && this.carpetaDeEntradaAndroid(pestana.archivo) === carpeta);
        if (destino && destino === this.documentoActivo) return;
      }
      const guardado = destino?.estado;
      abierto = await this.pdf.abrir(archivo, incorrecta =>
        !incorrecta && guardado?.contrasena ? Promise.resolve(guardado.contrasena)
          : pedirContrasena(archivo.name, incorrecta));
      if (apertura !== this.apertura) return;
      const [medidas, indice, etiquetas] = await Promise.all([abierto.medidas(), abierto.indice(), abierto.etiquetas()]);
      if (apertura !== this.apertura) return;
      let recuerdo = guardado?.recuerdo ?? this.memoria.recordar(huella);
      if (this.enAndroid && !recuerdo && huella !== huellaDelArchivo) {
        recuerdo = this.memoria.recordar(huellaDelArchivo);
      }
      if (!recuerdo) {
        const anterior = this.memoria.recordar(await this.memoria.huellaAnterior(archivo));
        if (apertura !== this.apertura) return;
        if (anterior?.borrador && await confirmar('Recuperar un borrador antiguo',
          'Podría pertenecer a otro PDF parecido. ¿Quieres revisar sus cambios en este documento?',
          'Recuperar borrador')) {
          recuerdo = anterior;
        }
      }
      if (apertura !== this.apertura) return;
      if (this.enAndroid) {
        const anterior = this.documentoActivo;
        if (anterior) {
          const lectura = this.lecturaRef?.nativeElement;
          anterior.estado = {
            recuerdo: { ...this.recuerdoActual(false), actualizado: Date.now() },
            cambios: this.cambios, resultado: this.resultado, descargaOriginal: this.descargaOriginal,
            fileId: this.fileId, contrasena: this.documento?.contrasena,
            pestana: this.pestana, panelAbierto: this.panelAbierto,
            consulta: this.consulta, opcionesBusqueda: this.opcionesBusqueda,
            desplazamiento: lectura && { top: lectura.scrollTop, left: lectura.scrollLeft,
              ancho: lectura.clientWidth, alto: lectura.clientHeight },
          };
        }
        this.cerrar();
        apertura = this.apertura;
        this.documentoActivo = destino ?? { archivo, huella };
        if (destino) destino.estado = undefined;
        else if (!anterior || nuevaPestana) this.documentosAbiertos = [...this.documentosAbiertos, this.documentoActivo];
        else this.documentosAbiertos = this.documentosAbiertos.map(pestana => pestana === anterior ? this.documentoActivo! : pestana);
      }
      this.archivo = destino?.archivo ?? archivo;
      this.fileId = guardado?.fileId ?? idExistente ?? null;
      this.documento = abierto;
      this.medidas = medidas;
      this.indice = indice;
      this.etiquetas = etiquetasUtiles(etiquetas);
      this.huella = huella;
      // No hace esperar: sólo se ve en una pestaña del panel.
      abierto.datos(archivo.size).then(datos => {
        if (abierto === this.documento) {
          this.propiedades = propiedades(datos);
          this.cd.markForCheck();
        }
      }, err => console.warn('No se han podido leer las propiedades del documento:', err));
      this.cargarCapasYAdjuntos(abierto);
      // La página recordada se guarda aparte: al recolocar, el visor recalcula
      // cuál se está mirando a partir del desplazamiento, que todavía es cero.
      const recordada = this.recuperar(recuerdo);
      if (guardado) {
        this.cambios = guardado.cambios;
        this.resultado = guardado.resultado;
        this.descargaOriginal = guardado.descargaOriginal;
        this.pestana = guardado.pestana;
        this.panelAbierto = guardado.panelAbierto;
        this.consulta = guardado.consulta;
        this.opcionesBusqueda = guardado.opcionesBusqueda;
      } else if (this.enAndroid) {
        this.panelAbierto = !cumple(COMPACTA);
        this.pestana = 'paginas';
        this.opcionesBusqueda = { palabraEntera: false, mayusculas: false };
      }
      this.refrescarMarcas();
      this.recalcular();
      if (this.enAndroid) this.cd.detectChanges();
      // Lo demás no hace esperar a la lectura: el documento ya está en pantalla.
      const lectura = this.lecturaRef?.nativeElement;
      const desplazamiento = guardado?.desplazamiento;
      if (lectura && desplazamiento && lectura.clientWidth === desplazamiento.ancho
          && lectura.clientHeight === desplazamiento.alto) {
        lectura.scrollTo({ top: desplazamiento.top, left: desplazamiento.left });
        this.actualizarVisibles();
      } else {
        this.irAPagina(recordada, false);
      }
      if (!this.enAndroid) {
        void this.subirAlServidor().catch(() => { /* Se reintenta al guardar. */ });
      }
      this.indexarEnSegundoPlano();
    } catch (err) {
      if (apertura !== this.apertura) return;
      if (!(err instanceof AperturaCancelada)) {
        console.error('No se ha podido abrir el PDF:', err);
        avisoError(this.porQueNoAbre(err));
      }
      if (!this.enAndroid) {
        this.cerrar();
        this.cd.markForCheck();
      }
    } finally {
      if (abierto && abierto !== this.documento) abierto.cerrar();
      if (apertura === this.apertura) {
        this.cargando = false;
        this.cd.markForCheck();
        this.abrirSiguienteLlegada();
      }
    }
  }

  private carpetaDeEntradaAndroid(archivo: File): string | undefined {
    const origen = origenDelArchivo(archivo);
    return origen?.plataforma === 'android' ? origen.idCarpeta : undefined;
  }

  private porQueNoAbre(err: unknown): string {
    const fallo = err as { name?: string; message?: string };
    if (fallo?.name === 'PasswordException') {
      return 'El PDF está protegido con contraseña y no se ha podido abrir.';
    }
    if (fallo?.name === 'InvalidPDFException') {
      return 'El archivo no es un PDF válido o está dañado.';
    }
    return `No se ha podido abrir el documento${fallo?.message ? ` (${fallo.message})` : ''}.`;
  }

  cerrar(): void {
    this.apertura++;
    this.cargando = false;
    this.subida = undefined;
    this.sePidioCopia = false;
    this.guardando = false;
    this.cancelarImpresion?.abort();
    this.guardarEnMemoria();
    clearTimeout(this.temporizadorMemoria);
    this.render.cancelar('');
    this.documento?.cerrar();
    this.documento = null;
    this.archivo = null;
    this.medidas = [];
    this.indice = [];
    this.etiquetas = null;
    this.propiedades = [];
    this.capas = [];
    this.adjuntos = [];
    this.capasRecordadas = undefined;
    this.anotacionElegida = null;
    this.existentesDelDocumento = null;
    this.firma = null;
    this.herramienta = 'leer';
    this.pidiendoFirma = false;
    this.presentando = false;
    this.visibles = [];
    this.disposicion = { filas: [], altoTotal: 0, anchoTotal: 0 };
    this.cambios = new Cambios();
    this.textoActivo = null;
    this.hayCampos = false;
    this.buscador.limpiar();
    this.resultados = [];
    this.resultadoActual = -1;
    this.consulta = '';
    this.buscandoDatos = false;
    this.indexando = false;
    this.indexadas = 0;
    this.paginaActual = 1;
    this.fileId = null;
    this.huella = '';
    this.invalidarResultado();
  }

  // --- disposición y desplazamiento -------------------------------------

  private recalcular(conservarPagina = true): void {
    const lectura = this.lecturaRef?.nativeElement;
    if (!lectura || !this.medidas.length) {
      return;
    }

    if (this.modoZoom !== 'libre') {
      const primera = this.medidas.find(m => !this.cambios.eliminadas.has(m.numero)) ?? this.medidas[0];
      const disponible = (lectura.clientWidth - SEPARACION * (this.columnas - 1)) / this.columnas;
      this.escala = escalaParaAjustar(primera, this.cambios.rotacionDe(primera.numero), disponible,
                                      lectura.clientHeight, this.modoZoom, SEPARACION);
    }

    // La página que se está leyendo, antes de que cambie la disposición: con
    // otra escala u otro ancho, el mismo desplazamiento en píxeles cae en un
    // sitio distinto del documento y se perdería el sitio.
    const enCurso = this.paginaActual;

    this.disposicion = calcularDisposicion(this.medidas, {
      escala: this.escala,
      columnas: this.columnas,
      anchoDisponible: lectura.clientWidth,
      separacion: SEPARACION,
      rotaciones: this.cambios.rotaciones,
      eliminadas: this.cambios.eliminadas,
      portada: this.modoLectura === 'libro',
      solo: this.modoLectura === 'pagina' ? enCurso : undefined,
    });
    this.actualizarVisibles();

    if (conservarPagina && this.paginaActual !== enCurso) {
      // Con el alto nuevo ya puesto, o el navegador recortaría el salto al viejo.
      this.cd.detectChanges();
      this.irAPagina(enCurso, false);
      this.actualizarVisibles();
    }
  }

  private readonly alDesplazar = (): void => {
    if (this.pendienteDeCuadro) {
      return;
    }
    this.pendienteDeCuadro = true;
    requestAnimationFrame(() => {
      this.pendienteDeCuadro = false;
      const antes = this.ultimaVentana;
      const pagina = this.paginaActual;
      this.actualizarVisibles();
      // Sólo se molesta a Angular si de verdad ha cambiado algo de lo que se ve.
      if (antes !== this.ultimaVentana || pagina !== this.paginaActual) {
        this.zone.run(() => this.cd.detectChanges());
        this.recordarMasTarde();
      }
    });
  };

  private actualizarVisibles(): void {
    const lectura = this.lecturaRef?.nativeElement;
    if (!lectura) {
      return;
    }
    const [desde, hasta] = filasVisibles(this.disposicion, lectura.scrollTop, lectura.clientHeight);
    this.ultimaVentana = `${desde}-${hasta}:${this.escala}:${this.modoLectura}`;

    const enPantalla: EnPantalla[] = [];
    for (let i = desde; i <= hasta; i++) {
      const fila = this.disposicion.filas[i];
      fila?.paginas.forEach(colocada => enPantalla.push({ colocada, top: fila.top }));
    }
    this.visibles = enPantalla;
    this.paginaActual = paginaEnFoco(this.disposicion, lectura.scrollTop, lectura.clientHeight);

    // Lo que se está mirando se dibuja antes que lo que sólo está de reserva.
    this.render.priorizar(new Set(enPantalla.map(
      ({ colocada }) => `${colocada.numero}:${colocada.rotacion}:${this.escala}:${this.versionCapas}`)));
  }

  /**
   * Lo escrito en el cuadro de página cuando el documento tiene etiquetas: la
   * etiqueta («iv») o el número. Si no es ninguna, el cuadro vuelve a la actual.
   */
  irAEtiqueta(campo: HTMLInputElement): void {
    const pagina = paginaDeEtiqueta(campo.value, this.etiquetas, this.medidas.length);
    if (pagina) {
      this.irAPagina(pagina);
    }
    campo.value = this.etiquetas?.[this.paginaActual - 1] ?? String(this.paginaActual);
  }

  /** Capas y adjuntos, para la pestaña «Documento»: no hacen esperar a la lectura. */
  private async cargarCapasYAdjuntos(documento: DocumentoPdf): Promise<void> {
    try {
      const [capas, adjuntos] = await Promise.all([documento.capas(), documento.adjuntos()]);
      if (documento !== this.documento) {
        return;
      }
      this.adjuntos = adjuntos;
      // Como se dejaron la última vez; las que ya no existan, se ignoran.
      const recordadas = this.capasRecordadas ?? {};
      for (const capa of capas.filter(c => c.id in recordadas && recordadas[c.id] !== c.visible)) {
        await documento.verCapa(capa.id, recordadas[capa.id]);
        if (documento !== this.documento) return;
        capa.visible = recordadas[capa.id];
        this.versionCapas++;
      }
      this.capas = capas;
      this.cd.markForCheck();
    } catch (err) {
      console.warn('No se han podido leer las capas o los adjuntos:', err);
    }
  }

  /** Encender o apagar una capa: sólo cambia lo que se ve, no el archivo. */
  async verCapa({ id, visible }: { id: string; visible: boolean }): Promise<void> {
    const documento = this.documento;
    if (!documento) {
      return;
    }
    await documento.verCapa(id, visible);
    if (documento !== this.documento) return;
    this.capas = this.capas.map(capa => (capa.id === id ? { ...capa, visible } : capa));
    this.versionCapas++;
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  async descargarAdjunto(adjunto: { id: string; nombre: string }): Promise<void> {
    try {
      const contenido = await this.documento!.contenidoDeAdjunto(adjunto.id);
      await this.api.guardarArchivo(new Blob([contenido as BlobPart]), adjunto.nombre);
    } catch (err) {
      avisoError(mensajeDeError(err, 'No se ha podido guardar el adjunto.'));
    }
  }

  /** Ir a una página desde el panel: en móvil, además, lo cierra. */
  irAPaginaDesdePanel(numero: number): void {
    this.irADestinoDesdePanel({ pagina: numero, y: null });
  }

  irADestinoDesdePanel(destino: DestinoPdf): void {
    this.irADestino(destino);
    if (cumple(COMPACTA)) {
      this.panelAbierto = false;
    }
  }

  /** Un enlace o una entrada del índice: a su página, y a su altura si la da. */
  irADestino({ pagina, y }: DestinoPdf): void {
    this.irAPagina(pagina, true, y);
  }

  irAPagina(numero: number, suave = true, y: number | null = null): void {
    // Página a página sólo está colocada la que se ve: para ir a otra, se
    // coloca ésa en su lugar.
    if (this.modoLectura === 'pagina' && numero !== this.paginaActual
        && this.medidas.some(medida => medida.numero === numero)) {
      this.paginaActual = numero;
      this.recalcular(false);
      this.cd.detectChanges();
      this.lecturaRef?.nativeElement.scrollTo({ top: 0 });
      suave = false;
    }
    const fila = this.disposicion.filas.find(f => f.paginas.some(p => p.numero === numero));
    const lectura = this.lecturaRef?.nativeElement;
    if (!fila || !lectura) {
      return;
    }
    // La altura viene sobre la página del archivo; si se ha girado a mano, ya
    // no es la de la pantalla y se va al principio de la página.
    const colocada = fila.paginas.find(p => p.numero === numero)!;
    const dentro = y !== null && colocada.rotacion === 0 ? y * colocada.alto : 0;
    const destino = Math.max(0, fila.top + dentro - SEPARACION);
    // Un desplazamiento suave está bien para ir a la página de al lado; para
    // cruzar doscientas es un viaje de varios segundos con la pantalla medio
    // vacía. A partir de un par de pantallas, se salta y ya está.
    const lejos = Math.abs(destino - lectura.scrollTop) > lectura.clientHeight * 2;
    lectura.scrollTo({ top: destino, behavior: suave && !lejos ? 'smooth' : 'auto' });
    this.paginaActual = numero;
  }

  // --- zoom y vista -----------------------------------------------------

  ajustar(modo: ModoZoom): void {
    this.modoZoom = modo;
    // Se recuerda para los documentos siguientes: quien prefiere leer a lo
    // ancho no debería tener que decirlo en cada archivo que abre.
    this.memoria.guardarPreferencia('modoZoom', modo);
    this.recalcular();
  }

  /** Los botones y el teclado amplían sobre el centro de lo que se ve. */
  aplicarZoom(factor: number): void {
    const lectura = this.lecturaRef?.nativeElement;
    if (!lectura) {
      return;
    }
    const caja = lectura.getBoundingClientRect();
    this.ampliarEn(factor, { x: caja.left + caja.width / 2, y: caja.top + caja.height / 2 });
  }

  /**
   * Durante el gesto, sólo se escala con CSS alrededor del punto: es inmediato
   * y no hace dibujar nada. Lo de verdad lo hace `ampliarEn` al soltar.
   */
  private ampliarProvisional(factor: number, origen: Punto): void {
    const lienzo = this.lienzoRef?.nativeElement;
    if (!lienzo) {
      return;
    }
    if (!this.origenGesto) {
      const caja = lienzo.getBoundingClientRect();
      this.origenGesto = { x: origen.x - caja.left, y: origen.y - caja.top };
      lienzo.style.transformOrigin = `${this.origenGesto.x}px ${this.origenGesto.y}px`;
    }
    lienzo.style.transform = `scale(${factor})`;
  }

  /**
   * Amplía dejando quieto lo que hay bajo `origen` (en coordenadas de la
   * ventana): se recoloca, se aplica antes de tocar el desplazamiento —si no, el
   * navegador lo recortaría al alto viejo— y se desplaza lo que haya movido
   * `anclar`.
   */
  private ampliarEn(factor: number, origen: Punto): void {
    const lectura = this.lecturaRef?.nativeElement;
    const lienzo = this.lienzoRef?.nativeElement;
    if (!lectura || !lienzo || !this.documento) {
      return;
    }
    let punto = this.origenGesto;
    if (!punto) {
      const caja = lienzo.getBoundingClientRect();
      punto = { x: origen.x - caja.left, y: origen.y - caja.top };
    }
    this.origenGesto = null;
    lienzo.style.transform = '';

    const antes = this.disposicion;
    this.modoZoom = 'libre';
    this.escala = Math.min(ESCALA_MAXIMA, Math.max(ESCALA_MINIMA, this.escala * factor));
    this.recalcular(false);
    this.cd.detectChanges();

    const despues = anclar(antes, this.disposicion, punto);
    lectura.scrollLeft += despues.x - punto.x;
    lectura.scrollTop += despues.y - punto.y;
    this.actualizarVisibles();
    this.cd.detectChanges();
    this.recordarMasTarde();
  }

  get columnas(): number {
    return columnasDe(this.modoLectura);
  }

  elegirModo(modo: ModoLectura): void {
    this.modoLectura = modo;
    this.eligiendoModo = false;
    this.recalcular();
    this.recordarMasTarde();
  }

  /** «Siguiente» o «anterior», según el modo: de fila en fila. */
  pasarPagina(paso: number): void {
    this.irAPagina(paginaVecina(this.medidas.map(medida => medida.numero), this.cambios.eliminadas,
                                this.paginaActual, paso, this.modoLectura));
  }

  presentar(): void {
    this.presentando = true;
  }

  /** Las páginas que se presentan: las que no se han quitado. */
  get paginasVivas(): number[] {
    return this.medidas.map(medida => medida.numero)
      .filter(numero => !this.cambios.eliminadas.has(numero));
  }

  /** Al salir se sigue por la página en la que se estaba presentando. */
  alSalirDePresentacion(pagina: number): void {
    this.presentando = false;
    this.cd.detectChanges();
    this.irAPagina(pagina, false);
    this.lecturaRef?.nativeElement.focus();
  }

  alternarOscuro(): void {
    this.oscuro = !this.oscuro;
    this.recordarMasTarde();
  }

  alternarPanel(): void {
    // Recolocar lo hace el observador de tamaño en cuanto el panel entra o sale.
    this.panelAbierto = !this.panelAbierto;
  }

  abrirPestana(pestana: Pestana): void {
    this.pestana = pestana;
    this.panelAbierto = true;
  }

  // --- edición ----------------------------------------------------------

  alSeleccionar(seleccion: Seleccion): void {
    if (this.herramienta === 'leer') {
      return;
    }
    this.marcarSeleccion(seleccion, this.herramienta === 'subrayar' ? 'subrayado' : 'tachado',
                         this.herramienta === 'subrayar' ? this.colorSubrayado : this.colorTachado);
  }

  /**
   * Lo que se pide desde el menú que sale al terminar de seleccionar.
   *
   * Subrayar y tachar pasan por el mismo sitio que las herramientas de la
   * barra, para no perderse la regla de que repasar algo ya marcado sustituye
   * la marca en vez de apilar otra encima.
   */
  async alPedirAccion(peticion: AccionSeleccion): Promise<void> {
    const { accion, pagina, rects, texto, color } = peticion;
    const seleccion: Seleccion = { pagina, rects, texto };

    if (accion === 'subrayar') {
      this.marcarSeleccion(seleccion, 'subrayado', color ?? this.colorSubrayado);
      return;
    }
    if (accion === 'tachar') {
      this.marcarSeleccion(seleccion, 'tachado', this.colorTachado);
      return;
    }
    if (accion === 'buscar') {
      this.abrirPestana('buscar');
      this.buscar(texto);
      this.siguienteResultado();
      this.cd.markForCheck();
      return;
    }

    try {
      await copiarAlPortapapeles(texto);
      avisoExito('Texto copiado');
    } catch {
      avisoError('El navegador no ha dejado copiar. Selecciona el texto y usa Ctrl+C.');
    }
  }

  alternarMenuAlSeleccionar(): void {
    this.menuAlSeleccionar = !this.menuAlSeleccionar;
    this.memoria.guardarPreferencia('menuAlSeleccionar', this.menuAlSeleccionar);
  }

  private marcarSeleccion(seleccion: Seleccion, tipo: 'subrayado' | 'tachado',
                          color: ColorSubrayado | ColorTachado): void {
    // Repasar algo ya marcado sustituye la marca anterior en vez de apilar otra
    // encima: es lo que uno espera al cambiarle el color.
    const sustituye = this.cambios.solapadas(seleccion.pagina, tipo, seleccion.rects);

    this.cambios.marcar({
      tipo,
      pagina: seleccion.pagina,
      color,
      rects: seleccion.rects,
      texto: seleccion.texto,
    }, sustituye);
    this.invalidarResultado();
    this.refrescarMarcas();
  }

  /**
   * Busca DNI, teléfonos, correos y cuentas, y los deja **marcados para
   * revisar**, no tachados.
   *
   * Ésa es toda la diferencia con la herramienta «Anonimizar PDF», que los
   * tacha de una y devuelve el archivo: aquí se ven, se quitan los que sobren y
   * se añaden a mano los que el patrón no puede conocer —un nombre, una
   * dirección— antes de guardar. Por eso es un solo paso al deshacer.
   *
   * Quien busca es el servidor. Rehacer aquí las expresiones y sus
   * comprobaciones —la letra del DNI, el dígito de la cuenta— sería garantizar
   * que las dos versiones dejan de coincidir a la primera corrección.
   */
  async tacharDatosPersonales(): Promise<void> {
    if (!this.documento || this.buscandoDatos) {
      return;
    }
    // Quien busca es «Anonimizar PDF» en el servidor, y no recibe contraseñas.
    if (this.documento.contrasena) {
      aviso('En un PDF con contraseña no se pueden buscar los datos personales. Márcalos a mano, '
        + 'o quítale antes la contraseña con «Proteger PDF».');
      return;
    }
    const apertura = this.apertura;
    this.buscandoDatos = true;
    try {
      const zonas = await this.buscarDatosPersonales();
      if (apertura !== this.apertura) return;
      const fuera = [
        ...(zonas.fuera_de_pagina?.length
          ? ['También hay datos en los metadatos o en el índice del documento. El visor no los cambia: '
            + 'los borra «Anonimizar PDF».'] : []),
        ...avisosSinRevisar(zonas.sin_revisar),
      ].join(' ');
      if (zonas.total === 0) {
        aviso('No se ha encontrado ningún DNI, NIE, teléfono, correo ni cuenta bancaria en las páginas.'
          + (fuera && ` ${fuera}`));
        return;
      }

      const desglose = zonas.recuento
        .map(fila => `${fila.cuantas} · ${nombreDeDato(fila.tipo)}`)
        .join('\n');
      // Por encima de esto, repasarlas una a una deja de ser algo que nadie
      // vaya a hacer, y la herramienta suelta las aplica de una vez.
      const demasiadas = zonas.total > REVISABLES
        ? `\n\nSon muchas para repasarlas una a una. Si no las vas a revisar, ` +
          '«Anonimizar PDF» las tacha todas de una vez y te devuelve el archivo.'
        : '';
      const seguir = await confirmar(
        `Se han encontrado ${zonas.total}`,
        `${desglose}\n\nSe marcan para que los revises: podrás quitar los que sobren y ` +
        'añadir a mano lo que no tiene forma fija, como un nombre. No se borra nada ' +
        `hasta que guardes.${demasiadas}${fuera && `\n\n${fuera}`}`,
        'Marcarlos');
      if (!seguir) {
        return;
      }

      if (apertura !== this.apertura) return;
      const nuevas = zonas.paginas.flatMap(pagina => pagina.marcas.map(marca => ({
        tipo: 'tachado' as const,
        pagina: pagina.pagina,
        color: this.colorTachado,
        rects: [marca.rect as Marca['rects'][number]],
        cuadro: marca.cuadro,
        texto: nombreDeDato(marca.tipo),
      })));
      this.cambios.marcarVarias(nuevas);
      this.invalidarResultado();
      this.elegirHerramienta('tachar');
      this.refrescarMarcas();
    } catch (err) {
      if (apertura === this.apertura) avisoError(mensajeDeError(err, 'No se han podido buscar los datos personales.'));
    } finally {
      if (apertura === this.apertura) {
        this.buscandoDatos = false;
        this.cd.markForCheck();
      }
    }
  }

  /** Como `enviarCambios`: si el archivo ya no está en el servidor, se resube. */
  private async buscarDatosPersonales(): Promise<ZonasAnonimizado> {
    return this.conArchivoServidor(id => firstValueFrom(this.api.inspeccionarAnonimizado(id, IDS_DE_DATO, '')));
  }

  elegirHerramienta(herramienta: Herramienta): void {
    // La firma necesita antes la firma: se pide y, al tenerla, se activa.
    if (herramienta === 'firma' && !this.firma) {
      this.pidiendoFirma = true;
      return;
    }
    this.herramienta = herramienta;
    if (herramienta !== 'texto') {
      this.textoActivo = null;
    }
    if (herramienta !== 'firma') {
      this.firma = null;
    }
  }

  /** Si la herramienta activa dibuja en la capa de anotaciones, cuál. */
  get herramientaDibujo(): HerramientaDibujo | null {
    return DE_DIBUJO.has(this.herramienta) ? this.herramienta as HerramientaDibujo : null;
  }

  cambiarEstiloDibujo(cambio: Partial<EstiloDibujo>): void {
    this.estiloDibujo = { ...this.estiloDibujo, ...cambio };
    this.memoria.guardarPreferencia('estiloDibujo', this.estiloDibujo);
    // Con una elegida, el color se le aplica también a ella.
    if (cambio.color && this.anotacionElegida) {
      this.alCambiarAnotacion({ id: this.anotacionElegida, cambio: { color: cambio.color } });
    }
  }

  alTenerFirma(firma: FirmaPendiente): void {
    this.pidiendoFirma = false;
    this.firma = firma;
    this.herramienta = 'firma';
    this.cd.markForCheck();
    aviso('Pulsa en la página donde quieras poner la firma. Luego puedes moverla y cambiar su tamaño.');
  }

  // --- notas, dibujos, formas, sellos y firmas ------------------------------

  alCrearAnotacion(creada: Creada, pagina: number): void {
    const anotacion = this.cambios.anotar({ ...creada, pagina } as Parameters<Cambios['anotar']>[0]);
    // Una nota se abre para escribirla; un sello o una firma se dejan elegidos
    // para moverlos, y se vuelve a leer: se ponen de uno en uno.
    if (anotacion.tipo !== 'trazo' && anotacion.tipo !== 'forma') {
      this.anotacionElegida = anotacion.id;
    }
    if (anotacion.tipo === 'sello' || anotacion.tipo === 'imagen') {
      this.herramienta = 'leer';
      this.firma = null;
    }
    this.refrescarAnotaciones();
  }

  alCambiarAnotacion({ id, cambio }: { id: string; cambio: CambioDeAnotacion }): void {
    if (this.cambios.cambiarAnotacion(id, cambio)) {
      this.refrescarAnotaciones();
    }
  }

  alQuitarAnotacion(id: string): void {
    this.cambios.quitarAnotacion(id);
    if (this.anotacionElegida === id) {
      this.anotacionElegida = null;
    }
    this.refrescarAnotaciones();
  }

  elegirAnotacion(id: string | null): void {
    if (this.anotacionElegida !== id) {
      this.anotacionElegida = id;
      this.cd.markForCheck();
    }
  }

  borrarExistente(existente: ExistentePdf): void {
    this.cambios.borrarExistente({ id: existente.id, pagina: existente.pagina });
    this.refrescarAnotaciones();
  }

  recuperarExistente(id: string): void {
    this.cambios.recuperarExistente(id);
    this.refrescarAnotaciones();
  }

  /** Como `marcasDe`: por un índice que se rehace cuando cambia la lista. */
  anotacionesDe(numero: number): Anotacion[] {
    if (this.anotacionesIndexadas !== this.cambios.anotaciones) {
      this.anotacionesPorPagina.clear();
      for (const anotacion of this.cambios.anotaciones) {
        const suyas = this.anotacionesPorPagina.get(anotacion.pagina);
        if (suyas) {
          suyas.push(anotacion);
        } else {
          this.anotacionesPorPagina.set(anotacion.pagina, [anotacion]);
        }
      }
      this.anotacionesIndexadas = this.cambios.anotaciones;
    }
    return this.anotacionesPorPagina.get(numero) ?? SIN_ANOTACIONES;
  }

  /** Copias nuevas para las páginas, que van en OnPush. */
  private refrescarAnotaciones(): void {
    this.cambios.anotaciones = [...this.cambios.anotaciones];
    this.cambios.borradas = new Map(this.cambios.borradas);
    this.invalidarResultado();
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  /**
   * Las anotaciones que traía el documento, para la lista del panel. Página a
   * página y en segundo plano: en un documento largo son cientos de lecturas.
   */
  async cargarExistentesDelDocumento(): Promise<void> {
    const documento = this.documento;
    if (!documento || this.existentesDelDocumento) {
      return;
    }
    this.existentesDelDocumento = [];
    for (let numero = 1; numero <= documento.paginas && documento === this.documento; numero++) {
      try {
        const deEsta = await documento.existentes(numero);
        if (deEsta.length && documento === this.documento) {
          this.existentesDelDocumento = [...this.existentesDelDocumento!, ...deEsta];
          this.cd.markForCheck();
        }
      } catch {
        /* una página ilegible no corta el resto */
      }
    }
  }

  /** Si hay que marcar sobre la selección de texto (subrayar o tachar). */
  get marcando(): boolean {
    return this.herramienta === 'subrayar' || this.herramienta === 'tachar';
  }

  // --- campos del formulario --------------------------------------------

  alEncontrarCampos(cuantos: number): void {
    if (cuantos > 0 && !this.hayCampos) {
      this.hayCampos = true;
      this.cd.markForCheck();
    }
  }

  alRellenarCampo({ nombre, valor, original }: CampoRelleno): void {
    if (!this.cambios.rellenar(nombre, valor, original)) {
      return;
    }
    // Copia nueva para que las páginas, que van en OnPush, se enteren.
    this.cambios.campos = new Map(this.cambios.campos);
    this.invalidarResultado();
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  alternarFormulario(): void {
    this.conFormulario = !this.conFormulario;
  }

  // --- textos escritos encima -------------------------------------------

  alCrearTexto(nuevo: TextoNuevo, pagina: number): void {
    const escrito = this.cambios.escribir({ pagina, ...nuevo, ...this.estiloEscritura });
    this.textoActivo = escrito.id;
    this.tocado();
  }

  alEditarTexto({ id, texto }: TextoEditado): void {
    if (this.cambios.editarTexto(id, { texto })) {
      this.tocado();
    }
  }

  alMoverTexto({ id, x, y }: TextoMovido): void {
    if (this.cambios.moverTexto(id, x, y)) {
      this.tocado();
    }
  }

  alQuitarTexto(id: string): void {
    this.cambios.quitarTexto(id);
    if (this.textoActivo === id) {
      this.textoActivo = null;
    }
    this.tocado();
  }

  alPulsarTexto(id: string | null): void {
    if (this.textoActivo === id) {
      return;
    }
    this.textoActivo = id;
    // Con un texto seleccionado, la barra enseña y toca su estilo.
    const texto = id ? this.cambios.textos.find(t => t.id === id) : null;
    if (texto) {
      const { fuente, tamano, color, negrita, cursiva } = texto;
      this.estiloEscritura = { fuente, tamano, color, negrita, cursiva };
    }
    this.cd.markForCheck();
  }

  /**
   * Lo que se toca en la barra.
   *
   * Con un texto seleccionado le cambia a él; sin nada seleccionado, fija cómo
   * saldrá el siguiente. En los dos casos queda como estilo por defecto, que es
   * lo que uno espera después de haberlo elegido una vez.
   */
  cambiarEstilo(cambio: Partial<EstiloEscritura>): void {
    this.estiloEscritura = { ...this.estiloEscritura, ...cambio };
    if (this.textoActivo && this.cambios.editarTexto(this.textoActivo, cambio)) {
      this.tocado();
      return;
    }
    this.cd.markForCheck();
  }

  cambiarTamano(valor: number | string): void {
    this.cambiarEstilo({ tamano: tamanoValido(Number(valor)) });
  }

  textosDe(numero: number): Texto[] {
    return this.cambios.textos.filter(texto => texto.pagina === numero);
  }

  /** Un cambio en los textos: copia nueva para las páginas, que van en OnPush. */
  private tocado(): void {
    this.cambios.textos = [...this.cambios.textos];
    this.invalidarResultado();
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  cambiarColorMarca({ id, color }: CambioDeColor): void {
    this.cambios.cambiarColor(id, color);
    this.invalidarResultado();
    this.refrescarMarcas();
  }

  quitarMarca(id: string): void {
    this.cambios.quitarMarca(id);
    this.invalidarResultado();
    this.refrescarMarcas();
  }

  girarPagina(numero: number): void {
    this.cambios.girar(numero);
    this.invalidarResultado();
    this.recalcular();
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  eliminarPagina(numero: number): void {
    this.cambios.eliminar(numero);
    this.invalidarResultado();
    this.recalcular();
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  private invalidarResultado(): void {
    this.revision++;
    this.descargaOriginal = false;
    this.resultado = null;
  }

  restaurarPagina(numero: number): void {
    this.invalidarResultado();
    this.cambios.restaurar(numero);
    this.recalcular();
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  deshacer(): void {
    this.cambios.deshacer();
    this.trasDeshacerORehacer();
  }

  rehacer(): void {
    this.cambios.rehacer();
    this.trasDeshacerORehacer();
  }

  /** Lo que cambie puede ser cualquier cosa: todo se da por nuevo. */
  private trasDeshacerORehacer(): void {
    this.cambios.textos = [...this.cambios.textos];
    this.cambios.campos = new Map(this.cambios.campos);
    this.cambios.marcas = [...this.cambios.marcas];
    if (this.anotacionElegida && !this.cambios.anotaciones.some(a => a.id === this.anotacionElegida)) {
      this.anotacionElegida = null;
    }
    this.refrescarAnotaciones();
    this.recalcular();
  }

  private refrescarMarcas(): void {
    // Copia nueva para que las páginas, que van en OnPush, se enteren.
    this.cambios.marcas = [...this.cambios.marcas];
    this.recordarMasTarde();
    this.cd.markForCheck();
  }

  /** Sin esto, Angular rehace la página entera en cada desplazamiento. */
  porNumero = (_: number, visible: EnPantalla) => `${this.apertura}:${visible.colocada.numero}`;

  /**
   * Las marcas de una página, desde un índice y no filtrando la lista entera.
   *
   * Esto lo llama la plantilla **por cada página visible en cada ciclo de
   * detección de cambios**, o sea en cada movimiento del ratón. Con un `filter`
   * eso era recorrer todas las marcas del documento tantas veces como páginas
   * hubiera en pantalla, y además devolver un array nuevo cada vez, lo que
   * obliga a repintar aunque nada haya cambiado. Con unas pocas marcas daba
   * igual; con las miles que puede dejar «buscar y tachar todo» en un documento
   * largo, no.
   *
   * El índice se rehace cuando cambia la **identidad** del array, que es
   * justamente lo que hace `refrescarMarcas()` en cada cambio.
   */
  marcasDe(numero: number): Marca[] {
    if (this.marcasIndexadas !== this.cambios.marcas) {
      this.marcasPorPagina.clear();
      for (const marca of this.cambios.marcas) {
        const suyas = this.marcasPorPagina.get(marca.pagina);
        if (suyas) {
          suyas.push(marca);
        } else {
          this.marcasPorPagina.set(marca.pagina, [marca]);
        }
      }
      this.marcasIndexadas = this.cambios.marcas;
    }
    return this.marcasPorPagina.get(numero) ?? SIN_MARCAS;
  }

  // --- guardar ----------------------------------------------------------

  get hayCambios(): boolean {
    return this.cambios.hayAlgo;
  }

  get puedeGuardar(): boolean {
    return this.hayCambios || this.sePidioCopia;
  }

  async guardar(): Promise<void> {
    if (!this.documento || !this.puedeGuardar || this.guardando) {
      return;
    }
    if (!this.hayCambios) {
      this.descargaOriginal = true;
      this.memoria.guardar(this.huella, this.recuerdoActual(false));
      this.cd.markForCheck();
      return;
    }
    const apertura = this.apertura;
    const revision = this.revision;
    this.sePidioCopia = true;
    this.guardando = true;
    this.cd.markForCheck();

    try {
      const respuesta = await this.enviarCambios();
      if (revision !== this.revision || apertura !== this.apertura) {
        this.api.eliminar(respuesta.files[0].id).subscribe({ error: () => undefined });
        return;
      }
      this.resultado = respuesta.files[0];
      // Lo guardado ya no es un borrador que haya que recuperar.
      this.memoria.guardar(this.huella, this.recuerdoActual(false));
      avisoExito('Documento guardado');
    } catch (err) {
      if (apertura === this.apertura) avisoError(mensajeDeError(err, 'No se han podido guardar los cambios.'));
    } finally {
      if (apertura === this.apertura) this.guardando = false;
      this.cd.markForCheck();
    }
  }

  /**
   * Manda los cambios, y si el archivo ya no está en el servidor lo vuelve a
   * subir y reintenta.
   *
   * La sesión se borra por inactividad y una lectura larga no toca el servidor:
   * sin este reintento, tres horas de trabajo se perderían al guardar.
   */
  private async enviarCambios(senal?: AbortSignal): Promise<{ files: ArchivoServidor[] }> {
    const cuerpo = {
      ...this.cambios.aPeticion(this.medidas.length),
      contrasena: this.documento?.contrasena ?? undefined,
    };
    return this.conArchivoServidor(async id => {
      senal?.throwIfAborted();
      const trabajo = senal && nuevoId();
      const cancelar = trabajo ? () => this.api.cancelarTrabajo(trabajo).subscribe({ error: () => undefined }) : undefined;
      if (cancelar) senal?.addEventListener('abort', cancelar, { once: true });
      try {
        return await firstValueFrom(this.api.ejecutar('visor/guardar', { ...cuerpo, file_ids: [id] }, trabajo));
      } finally { if (cancelar) senal?.removeEventListener('abort', cancelar); }
    });
  }

  /**
   * Imprimir lo que se ve. Con cambios sin guardar, el servidor prepara antes
   * el PDF editado —sin guardarlo en ningún sitio— y se imprime ése: es la
   * única forma de que lo impreso sea exactamente lo que se guardaría.
   */
  async imprimir(): Promise<void> {
    if (!this.documento || !this.archivo || this.cancelarImpresion) {
      return;
    }
    const nombre = this.archivo.name.replace(/\.pdf$/i, '');
    const cancelar = new AbortController();
    this.cancelarImpresion = cancelar;
    this.imprimiendo = { hechas: 0, total: this.documento.paginas, preparando: this.hayCambios };
    this.cd.markForCheck();

    let archivoEditado: ArchivoServidor | undefined;
    let abierto: DocumentoPdf | undefined;
    try {
      let documento = this.documento;
      if (this.hayCambios) {
        const { files: [archivo] } = await this.enviarCambios(cancelar.signal);
        archivoEditado = archivo;
        cancelar.signal.throwIfAborted();
        const blob = await firstValueFrom(this.api.contenido(archivo));
        // Sale con la misma contraseña que el original, que ya se sabe.
        const contrasena = documento.contrasena;
        cancelar.signal.throwIfAborted();
        abierto = await this.pdf.abrir(new File([blob], archivo.name),
          async incorrecta => (incorrecta ? null : contrasena));
        cancelar.signal.throwIfAborted();
        documento = abierto;
        this.imprimiendo = { hechas: 0, total: documento.paginas, preparando: false };
        this.cd.markForCheck();
      }
      const informar = (hechas: number) => {
        this.imprimiendo = { ...this.imprimiendo!, hechas };
        this.cd.markForCheck();
      };
      if (this.enAndroid && Capacitor.getPlatform() === 'android') {
        const paginas = await prepararImpresionAndroid(documento, informar, cancelar.signal);
        const { imprimirEnAndroid } = await import('../../core/local/android');
        await imprimirEnAndroid(paginas, nombre, documento.paginas, cancelar.signal);
      } else {
        const urls = await paginasParaImprimir(documento, informar, cancelar.signal);
        await imprimirImagenes(urls, nombre, cancelar.signal);
      }
    } catch (err) {
      if (!cancelar.signal.aborted && (err as { name?: string })?.name !== 'AbortError') {
        avisoError(mensajeDeError(err, 'No se ha podido preparar la impresión.'));
      }
    } finally {
      this.imprimiendo = null;
      this.cancelarImpresion = undefined;
      abierto?.cerrar();
      if (archivoEditado) {
        // Era sólo para imprimir: que no ocupe la cuota de la sesión.
        this.api.eliminar(archivoEditado.id).subscribe({ error: () => undefined });
      }
      this.cd.markForCheck();
    }
  }

  cancelarLaImpresion(): void {
    this.cancelarImpresion?.abort();
  }

  descargar(): void {
    if (this.descargaOriginal) {
      void this.guardarCopia();
      return;
    }
    if (this.resultado) {
      this.api.descargar(this.resultado).subscribe({
        error: err => avisoError(mensajeDeError(err, 'No se ha podido descargar el archivo.')),
      });
    }
  }

  /** Exporta el PDF original. */
  async guardarCopia(): Promise<void> {
    if (!this.archivo) {
      return;
    }
    try {
      await this.api.guardarArchivo(this.archivo, this.archivo.name);
    } catch (err) {
      avisoError(mensajeDeError(err, 'No se ha podido guardar la copia.'));
    }
  }

  private async conArchivoServidor<T>(operacion: (id: string) => Promise<T>): Promise<T> {
    const apertura = this.apertura;
    const id = await this.subirAlServidor();
    if (apertura !== this.apertura) throw new AperturaCancelada();
    try {
      return await operacion(id);
    } catch (err) {
      if (apertura !== this.apertura || (err as { status?: number })?.status !== 404) throw err;
      if (this.fileId === id) this.fileId = null;
      const nuevo = await this.subirAlServidor();
      if (apertura !== this.apertura) throw new AperturaCancelada();
      return operacion(nuevo);
    }
  }

  private async subirAlServidor(): Promise<string> {
    if (this.fileId) return this.fileId;
    if (this.subida) return this.subida;
    if (!this.archivo) throw new AperturaCancelada();
    const apertura = this.apertura;
    this.subida = firstValueFrom(this.api.subir([this.archivo]).pipe(filter(e => e.tipo === 'hecho')))
      .then(estado => {
        if (apertura !== this.apertura) throw new AperturaCancelada();
        const id = estado.archivos[0]?.id;
        if (!id) throw new Error(estado.rechazados[0]?.error ?? 'No se ha podido subir el documento.');
        this.fileId = id;
        return id;
      }).finally(() => {
        if (apertura === this.apertura) this.subida = undefined;
      });
    return this.subida;
  }

  private mantenerSesion(): void {
    const archivo = this.fileId;
    if (archivo && this.usoSesion.enPrimerPlano) {
      this.api.mantenerSesion().subscribe({
        error: err => {
          if (archivo === this.fileId && (err as { status?: number })?.status === 410) this.olvidarArchivosDeTrabajo();
        },
      });
    }
  }

  private olvidarArchivosDeTrabajo(): void {
    // Los archivos del espacio de trabajo pueden caducar mientras las pestañas
    // conservan el PDF abierto y sus cambios en memoria.
    this.fileId = null;
    this.resultado = null;
    for (const pestana of this.documentosAbiertos) {
      if (pestana.estado) {
        pestana.estado.fileId = null;
        pestana.estado.resultado = null;
      }
    }
    this.cd.markForCheck();
  }

  // --- búsqueda ---------------------------------------------------------

  /**
   * Lee el texto de todo el documento sin estorbar.
   *
   * Se hace en los ratos muertos del navegador: en un documento largo esto
   * tarda, y no puede hacer esperar a quien sólo quiere leer.
   */
  private indexarEnSegundoPlano(): void {
    const documento = this.documento;
    if (!documento) {
      return;
    }
    this.indexando = true;
    let numero = 1;

    const siguiente = async () => {
      if (documento !== this.documento) return;
      if (numero > documento.paginas) {
        this.indexando = false;
        this.cd.markForCheck();
        return;
      }
      try {
        const pagina = await documento.pagina(numero);
        const { items } = await pagina.getTextContent();
        if (documento !== this.documento) return;
        this.buscador.anadir(numero, items);
      } catch {
        /* una página ilegible no debe cortar el resto */
      }
      if (documento !== this.documento) return;
      this.indexadas = numero++;
      if (this.consulta.length > 1) {
        this.resultados = this.buscador.buscar(this.consulta, this.opcionesBusqueda);
      }
      this.cd.markForCheck();
      programar(siguiente);
    };
    programar(siguiente);
  }

  /**
   * Actualiza los resultados según se escribe, **sin moverse del sitio**.
   *
   * Saltar en cada tecla es desconcertante: al teclear "petición" el documento
   * daría siete saltos. Se va a un resultado cuando se pulsa Intro o se elige
   * uno de la lista.
   */
  buscar(consulta: string): void {
    this.consulta = consulta;
    this.resultados = consulta.trim().length > 1
      ? this.buscador.buscar(consulta, this.opcionesBusqueda)
      : [];
    this.resultadoActual = -1;
    this.cd.markForCheck();
  }

  irAResultado(indice: number): void {
    if (!this.resultados.length) {
      return;
    }
    this.resultadoActual = (indice + this.resultados.length) % this.resultados.length;
    this.irAPagina(this.resultados[this.resultadoActual].pagina);
  }

  /** Intro en el buscador: al primer resultado, y luego al siguiente. */
  siguienteResultado(atras = false): void {
    this.irAResultado(this.resultadoActual + (atras ? -1 : 1));
  }

  cambiarOpcionesBusqueda(cambio: OpcionesBusqueda): void {
    this.opcionesBusqueda = { ...this.opcionesBusqueda, ...cambio };
    this.buscar(this.consulta);
  }

  /** Como `marcasDe`: por un índice que se rehace cuando cambia la lista. */
  coincidenciasDe(numero: number): Coincidencia[] {
    if (this.resultadosIndexados !== this.resultados) {
      this.resultadosPorPagina.clear();
      for (const resultado of this.resultados) {
        const suyos = this.resultadosPorPagina.get(resultado.pagina);
        if (suyos) {
          suyos.push(resultado);
        } else {
          this.resultadosPorPagina.set(resultado.pagina, [resultado]);
        }
      }
      this.resultadosIndexados = this.resultados;
    }
    return this.resultadosPorPagina.get(numero) ?? SIN_COINCIDENCIAS;
  }

  /** El resultado en el que se está, si cae en esta página. */
  actualDe(numero: number): Coincidencia | null {
    const actual = this.resultados[this.resultadoActual];
    return actual?.pagina === numero ? actual : null;
  }

  // --- memoria entre visitas --------------------------------------------

  /** Devuelve la página por la que se iba, que es lo único que no se aplica solo. */
  private recuperar(recuerdo: Recuerdo | null): number {
    if (!recuerdo) {
      if (this.enAndroid) {
        const zoom = this.memoria.preferencias()['modoZoom'];
        this.modoZoom = zoom === 'ancho' || zoom === 'pagina' ? zoom : cumple(COMPACTA) ? 'ancho' : 'pagina';
        this.modoLectura = 'continuo';
        this.oscuro = false;
      }
      return 1;
    }
    this.paginaActual = Math.min(recuerdo.pagina || 1, this.medidas.length);
    this.escala = recuerdo.escala || 1;
    this.modoZoom = (recuerdo.modoZoom as ModoZoom) || this.modoZoom;
    this.modoLectura = (MODOS_LECTURA as string[]).includes(recuerdo.modoLectura ?? '')
      ? recuerdo.modoLectura as ModoLectura
      : recuerdo.columnas === 2 ? 'dos' : 'continuo';
    this.oscuro = !!recuerdo.oscuro;
    this.capasRecordadas = recuerdo.capas;
    if (recuerdo.borrador) {
      this.cambios = Cambios.desdeBorrador(recuerdo.borrador);
    }
    return this.paginaActual;
  }

  private recordarMasTarde(): void {
    clearTimeout(this.temporizadorMemoria);
    this.temporizadorMemoria = setTimeout(() => this.guardarEnMemoria(), ESPERA_MEMORIA);
  }

  private guardarEnMemoria(): void {
    if (this.huella) {
      this.memoria.guardar(this.huella, this.recuerdoActual(true));
    }
  }

  private recuerdoActual(conBorrador: boolean) {
    return {
      pagina: this.paginaActual,
      escala: this.escala,
      modoZoom: this.modoZoom,
      columnas: this.columnas,
      modoLectura: this.modoLectura,
      oscuro: this.oscuro,
      capas: this.capas.length
        ? Object.fromEntries(this.capas.map(capa => [capa.id, capa.visible]))
        : this.capasRecordadas,
      borrador: conBorrador && !this.resultado && this.cambios.hayAlgo ? this.cambios.aBorrador() : undefined,
    };
  }

  // --- teclado ----------------------------------------------------------

  @HostListener('window:keydown', ['$event'])
  alPulsarTecla(evento: KeyboardEvent): void {
    const destino = evento.target as HTMLElement;
    const escribiendo = destino?.matches?.('input, textarea, select');
    // En un campo de texto, `Ctrl+Z` es el deshacer del navegador y no se toca.
    // En una casilla, una opción o un desplegable no hay tal cosa, así que ahí
    // el atajo sí tiene que llegar al visor.
    const escribiendoTexto = destino?.matches?.(
      'textarea, input:not([type=checkbox]):not([type=radio])');
    // La presentación atiende sus propias teclas.
    if (!this.documento || this.presentando) {
      return;
    }
    if (evento.key === '?') {
      evento.preventDefault();
      mostrarAtajos();
      return;
    }
    if (evento.key === 'F5') {
      evento.preventDefault();
      this.presentar();
      this.cd.markForCheck();
      return;
    }
    // Ctrl+Y y Ctrl+Mayús+Z rehacen, como en cualquier editor.
    const tecla = evento.key.toLowerCase();
    if (evento.ctrlKey && !escribiendoTexto && (tecla === 'y' || (tecla === 'z' && evento.shiftKey))) {
      evento.preventDefault();
      this.rehacer();
      return;
    }
    if (evento.ctrlKey && tecla === 'z' && !escribiendoTexto) {
      evento.preventDefault();
      this.deshacer();
      return;
    }
    // Intro dentro del buscador salta al siguiente resultado; el resto de
    // atajos no se cuelan mientras se escribe.
    if (escribiendo) {
      if (evento.key === 'Enter' && (evento.target as HTMLElement).matches('input[type=search]')) {
        evento.preventDefault();
        this.siguienteResultado(evento.shiftKey);
        this.cd.markForCheck();
      }
      return;
    }

    const atajos: Record<string, () => void> = {
      ArrowRight: () => this.pasarPagina(1),
      ArrowLeft: () => this.pasarPagina(-1),
      PageDown: () => this.pasarPagina(1),
      PageUp: () => this.pasarPagina(-1),
      Home: () => this.irAPagina(1),
      End: () => this.irAPagina(this.medidas.length),
      '+': () => this.aplicarZoom(1.25),
      '-': () => this.aplicarZoom(0.8),
      g: () => this.abrirPestana('paginas'),
      // Esc va soltando de dentro afuera: lo elegido, la herramienta, el panel.
      Escape: () => {
        if (this.anotacionElegida) {
          this.anotacionElegida = null;
        } else if (this.herramienta !== 'leer') {
          this.elegirHerramienta('leer');
        } else {
          this.panelAbierto = false;
        }
      },
    };

    // Ctrl + y Ctrl − amplían el documento y no la interfaz, como en cualquier
    // lector de PDF; Ctrl 0 vuelve a la página entera.
    if (evento.ctrlKey && ['+', '=', '-', '0'].includes(evento.key)) {
      evento.preventDefault();
      if (evento.key === '0') {
        this.ajustar('pagina');
      } else {
        this.aplicarZoom(evento.key === '-' ? 0.8 : 1.25);
      }
      this.cd.markForCheck();
      return;
    }
    if (evento.ctrlKey && evento.key.toLowerCase() === 'p') {
      evento.preventDefault();
      this.imprimir();
      return;
    }
    if (evento.ctrlKey && evento.key.toLowerCase() === 'f') {
      evento.preventDefault();
      this.abrirPestana('buscar');
      setTimeout(() => document.querySelector<HTMLInputElement>('input[type=search]')?.focus());
      this.cd.markForCheck();
      return;
    }
    if (evento.ctrlKey && evento.key.toLowerCase() === 'z') {
      evento.preventDefault();
      this.deshacer();
      return;
    }
    if ((evento.key === 'Delete' || evento.key === 'Backspace') && this.anotacionElegida) {
      evento.preventDefault();
      this.alQuitarAnotacion(this.anotacionElegida);
      return;
    }
    if ((evento.key === 'Delete' || evento.key === 'Backspace') && this.textoActivo) {
      evento.preventDefault();
      this.alQuitarTexto(this.textoActivo);
      return;
    }
    if (evento.key === 'F3' || (evento.key === 'Enter' && this.pestana === 'buscar')) {
      evento.preventDefault();
      this.siguienteResultado(evento.shiftKey);
      this.cd.markForCheck();
      return;
    }

    // Página a página, las flechas verticales desplazan dentro de la página y,
    // al llegar al borde, pasan a la de al lado.
    if (this.modoLectura === 'pagina' && (evento.key === 'ArrowDown' || evento.key === 'ArrowUp')) {
      const lectura = this.lecturaRef!.nativeElement;
      const abajo = evento.key === 'ArrowDown';
      const enElBorde = abajo
        ? lectura.scrollTop + lectura.clientHeight >= lectura.scrollHeight - 1
        : lectura.scrollTop <= 0;
      if (enElBorde) {
        evento.preventDefault();
        this.pasarPagina(abajo ? 1 : -1);
        this.cd.markForCheck();
        return;
      }
    }

    const accion = atajos[evento.key];
    if (accion) {
      evento.preventDefault();
      accion();
      this.cd.markForCheck();
    }
  }
}

/** Trabajo de fondo, en los ratos libres del navegador si los hay. */
function programar(tarea: () => void): void {
  const idle = (window as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
  if (idle) {
    idle(tarea);
  } else {
    setTimeout(tarea, 16);
  }
}
