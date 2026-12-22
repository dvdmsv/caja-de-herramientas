import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';

import {
  BovedaCifrada, ContrasenaIncorrecta, ITERACIONES, ParametrosClave, alAzar, aBase64, cifrar, deBase64, derivarClave,
  descifrar, leerBovedaCifrada, parametrosNuevos,
} from './boveda/cifrado';
import {
  BOVEDA_VACIA, CertificadoGuardado, ContenidoBoveda, DatosSecreto, FirmaGuardada, SecretoGuardado, anadirCertificado,
  anadirFirma, anadirSecreto, cambiarSecreto, leerContenido, limpiarDatos, quitar, renombrar,
} from './boveda/contenido';
import { borrarBoveda, copiarSecreto, guardarBoveda, guardarConDialogo, leerBoveda, puente } from './escritorio';
import { nuevoId } from './ids';
import { AlmacenBovedaLocal } from './boveda/almacen-local';
import { guardarComo } from '../shared/guardar-blob';
import { guardarSegunPreferenciaWeb } from '../shared/guardado-web';
import { SIN_SERVIDOR } from './plataforma';

/** Sin usarla este rato, se cierra sola y hay que volver a dar la contraseña. */
export const CIERRE_TRAS_MS = 15 * 60 * 1000;

/** Lo mínimo que se pide a la contraseña maestra: lo demás es cosa de cada cual. */
export const CONTRASENA_MINIMA = 8;

export type EstadoBoveda = 'no-disponible' | 'sin-crear' | 'cerrada' | 'abierta';

/** Lo que entrega «De la bóveda» en «Firmar con certificado». */
export interface CertificadoElegido {
  nombre: string;
  p12: string;
  contrasena?: string;
}

/**
 * La bóveda usa Web Crypto en un contexto seguro. Windows guarda el sobre
 * cifrado con Tauri. Android y Web lo guardan en IndexedDB.
 *
 * - La clave sale de la contraseña maestra y vive **sólo en memoria**, no
 *   extraíble, hasta que se cierra: a mano, o sola a los `CIERRE_TRAS_MS` sin
 *   usarla. Cada ventana la abre por su cuenta: la clave no sale de su página.
 * - **Cada cambio relee el archivo, lo descifra, cambia y vuelve a cifrar**.
 *   Con varias ventanas abiertas, ninguna pisa lo que guardó otra. Si otra
 *   cambió la contraseña, el descifrado falla y ésta se cierra.
 * - En el disco sólo hay texto cifrado (`boveda_disco.rs`).
 */
@Injectable({ providedIn: 'root' })
export class BovedaService {
  private readonly tauri = puente();
  private readonly subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle;
  private readonly almacen = !this.tauri && this.subtle && typeof indexedDB !== 'undefined'
    ? new AlmacenBovedaLocal() : null;

  estado: EstadoBoveda = this.disponible ? 'cerrada' : 'no-disponible';
  /** Lo que hay dentro; vacío mientras no esté abierta. */
  contenido: ContenidoBoveda = BOVEDA_VACIA;

  /** Las de PBKDF2 al crear o cambiar la contraseña. Sólo los tests las bajan. */
  iteraciones = ITERACIONES;

  private clave: CryptoKey | null = null;
  private cierre?: ReturnType<typeof setTimeout>;
  /** Hora a la que toca cerrarse, por si el reloj de `cierre` se ha parado. */
  private vence = Infinity;

  constructor() {
    // Con el teléfono dormido o el portátil suspendido, `setTimeout` no cuenta:
    // la bóveda seguía abierta al volver horas después. Se mira al volver.
    // (Con `?.`: las pruebas de los motores la crean en Node, sin página.)
    globalThis.document?.addEventListener('visibilitychange', () => this.cerrarSiHaVencido());
    globalThis.window?.addEventListener('focus', () => this.cerrarSiHaVencido());
    void this.comprobar().catch(() => this.olvidar('no-disponible'));
  }

  get disponible(): boolean {
    return !!this.subtle && (!!this.tauri || !!this.almacen);
  }

  get abierta(): boolean {
    return this.estado === 'abierta';
  }

  get copiaTemporal(): boolean {
    return !!this.tauri || (SIN_SERVIDOR && Capacitor.getPlatform() === 'android');
  }

  /**
   * Vuelve a mirar el disco. Otra ventana puede haberla creado, borrado o
   * cambiado de contraseña: quien la enseñe lo llama al aparecer.
   */
  async comprobar(): Promise<void> {
    if (!this.disponible) {
      return;
    }
    const clave = this.clave;
    const guardada = await this.leer();
    if (clave !== this.clave) return;
    if (guardada === null) {
      this.olvidar('sin-crear');
      return;
    }
    if (!clave) {
      this.estado = 'cerrada';
      return;
    }
    try {
      const contenido = leerContenido(await descifrar(this.subtle!, clave, leerBovedaCifrada(guardada)));
      if (clave === this.clave) this.contenido = contenido;
    } catch {
      if (clave === this.clave) this.cerrar();
    }
  }

  async crear(contrasena: string): Promise<void> {
    if (contrasena.length < CONTRASENA_MINIMA) {
      throw new Error(`La contraseña tiene que tener al menos ${CONTRASENA_MINIMA} caracteres.`);
    }
    if ((await this.leer()) !== null) {
      throw new Error('Ya hay una bóveda: ábrela con su contraseña.');
    }
    const parametros = parametrosNuevos(alAzar, this.iteraciones);
    const clave = await derivarClave(this.subtle!, contrasena, parametros);
    this.exigirGuardado(await this.escribir(clave, parametros, BOVEDA_VACIA, null));
    this.abrirCon(clave, BOVEDA_VACIA);
  }

  /** Lanza `ContrasenaIncorrecta` si no es la suya. */
  async abrir(contrasena: string): Promise<void> {
    const cifrada = leerBovedaCifrada(await this.leerExistente());
    const clave = await derivarClave(this.subtle!, contrasena, cifrada.clave);
    const contenido = leerContenido(await descifrar(this.subtle!, clave, cifrada));
    this.abrirCon(clave, contenido);
  }

  cerrar(): void {
    this.olvidar(this.disponible ? 'cerrada' : 'no-disponible');
  }

  /** Vuelve a cifrarlo todo con una sal y una clave nuevas. */
  async cambiarContrasena(nueva: string): Promise<void> {
    if (nueva.length < CONTRASENA_MINIMA) {
      throw new Error(`La contraseña tiene que tener al menos ${CONTRASENA_MINIMA} caracteres.`);
    }
    const anterior = await this.exportar();
    const actual = await this.descifrarConLaMia(leerBovedaCifrada(anterior));
    const parametros = parametrosNuevos(alAzar, this.iteraciones);
    const clave = await derivarClave(this.subtle!, nueva, parametros);
    this.exigirGuardado(await this.escribir(clave, parametros, actual, anterior));
    this.abrirCon(clave, actual);
  }

  /** Borra el archivo. Sin la contraseña es lo único que se puede hacer con ella. */
  async borrar(): Promise<void> {
    const anterior = await this.leer();
    this.exigirGuardado(await this.reemplazar(null, anterior));
    this.olvidar('sin-crear');
  }

  // --- lo que se guarda ---------------------------------------------------

  async guardarCertificado(datos: Omit<CertificadoGuardado, 'id' | 'anadido'>): Promise<void> {
    const certificado: CertificadoGuardado = { ...datos, id: nuevoId(), anadido: new Date().toISOString() };
    await this.modificar(contenido => anadirCertificado(contenido, certificado));
  }

  async guardarFirma(archivo: Blob, nombre: string): Promise<void> {
    const firma: FirmaGuardada = {
      id: nuevoId(),
      nombre,
      tipo: archivo.type || 'image/png',
      imagen: aBase64(new Uint8Array(await archivo.arrayBuffer())),
      anadida: new Date().toISOString(),
    };
    await this.modificar(contenido => anadirFirma(contenido, firma));
  }

  async guardarSecreto(datos: DatosSecreto): Promise<void> {
    const ahora = new Date().toISOString();
    const secreto: SecretoGuardado = { ...limpiarDatos(datos), id: nuevoId(), anadido: ahora, cambiado: ahora };
    await this.modificar(contenido => anadirSecreto(contenido, secreto));
  }

  async actualizarSecreto(id: string, datos: DatosSecreto): Promise<void> {
    const ahora = new Date().toISOString();
    await this.modificar(contenido => cambiarSecreto(contenido, id, datos, ahora));
  }

  async quitar(id: string): Promise<void> {
    await this.modificar(contenido => quitar(contenido, id));
  }

  async renombrar(id: string, nombre: string): Promise<void> {
    await this.modificar(contenido => renombrar(contenido, id, nombre));
  }

  // --- lo que se usa ------------------------------------------------------

  /** La firma como archivo, para entrar por donde entra una subida o un dibujo. */
  firmaComoArchivo(firma: FirmaGuardada): File {
    this.tocar();
    const extension = firma.tipo === 'image/jpeg' ? 'jpg' : 'png';
    return new File([deBase64(firma.imagen)], `${firma.nombre}.${extension}`, { type: firma.tipo });
  }

  /** Lo que «Firmar con certificado» necesita de un certificado guardado. */
  usarCertificado(certificado: CertificadoGuardado): CertificadoElegido {
    this.tocar();
    return { nombre: certificado.nombre, p12: certificado.p12, contrasena: certificado.contrasena };
  }

  /** Al portapapeles con protección: fuera del historial, y se borra a los 30 s. */
  async copiar(secreto: SecretoGuardado): Promise<void> {
    if (this.tauri) await copiarSecreto(this.tauri, secreto.secreto);
    else if (SIN_SERVIDOR) {
      const { copiarSecretoEnAndroid } = await import('./local/android');
      await copiarSecretoEnAndroid(secreto.secreto);
    } else await navigator.clipboard.writeText(secreto.secreto);
    this.tocar();
  }

  /** Ver, copiar o escribir en una ficha también es usarla: aplaza el cierre automático. */
  seguirUsando(): void {
    this.tocar();
  }

  /** Una imagen guardada como `data:`, para enseñarla en miniatura. */
  miniatura(firma: FirmaGuardada): string {
    return `data:${firma.tipo};base64,${firma.imagen}`;
  }

  // --- copia de seguridad ---------------------------------------------------

  /** El archivo tal cual, cifrado: se abre con la contraseña que tenga ahora. */
  async exportar(): Promise<string> {
    const guardada = await this.leer();
    if (guardada === null) {
      throw new Error('No hay ninguna bóveda que exportar.');
    }
    return guardada;
  }

  /** Devuelve la ruta o el nombre de la copia, o `null` si se cancela el guardado. */
  async guardarCopia(): Promise<string | null> {
    const fecha = new Date().toISOString().slice(0, 10);
    const copia = new Blob([await this.exportar()], { type: 'application/json' });
    const nombre = `boveda-${fecha}.json`;
    if (this.tauri) return guardarConDialogo(this.tauri, copia, nombre);
    if (SIN_SERVIDOR) {
      const { guardarEnAndroid } = await import('./local/android');
      return guardarEnAndroid(copia, nombre);
    }
    const guardado = await guardarSegunPreferenciaWeb(copia, nombre);
    if (guardado) return guardado;
    guardarComo(copia, nombre);
    return nombre;
  }

  /**
   * Sustituye la bóveda por una copia, y queda abierta con la clave de ésa. No
   * mezcla. Lanza `ContrasenaIncorrecta` o `BovedaIlegible` **antes** de tocar nada:
   * una copia que no se puede abrir no se lleva por delante la que hay.
   */
  async importar(texto: string, contrasena: string): Promise<void> {
    const anterior = await this.leer();
    const cifrada = leerBovedaCifrada(texto);
    const clave = await derivarClave(this.subtle!, contrasena, cifrada.clave);
    const contenido = leerContenido(await descifrar(this.subtle!, clave, cifrada));
    this.exigirGuardado(await this.reemplazar(texto, anterior));
    this.abrirCon(clave, contenido);
  }

  // --- por dentro ---------------------------------------------------------

  private async modificar(cambio: (contenido: ContenidoBoveda) => ContenidoBoveda): Promise<void> {
    // Un conflicto vuelve a aplicar la operación sobre la última revisión.
    // Si ha cambiado la clave o alguien la ha borrado se informa al usuario.
    for (let intento = 0; intento < 8; intento++) {
      const clave = this.clave;
      const anterior = await this.leerExistente();
      const cifrada = leerBovedaCifrada(anterior);
      const actual = await this.descifrarConLaMia(cifrada);
      const nuevo = cambio(actual);
      if (!clave || clave !== this.clave) throw new Error('La bóveda está cerrada o ha cambiado de contraseña.');
      if (await this.escribir(clave, cifrada.clave, nuevo, anterior)) {
        if (clave === this.clave) {
          this.contenido = nuevo;
          this.tocar();
        }
        return;
      }
    }
    this.exigirGuardado(false);
  }

  private exigirGuardado(guardado: boolean): void {
    if (!guardado) {
      throw new Error('La bóveda ha cambiado en otra ventana. Revisa los cambios y vuelve a intentarlo.');
    }
  }

  private async descifrarConLaMia(cifrada: BovedaCifrada): Promise<ContenidoBoveda> {
    if (!this.clave) {
      throw new Error('La bóveda está cerrada.');
    }
    try {
      return leerContenido(await descifrar(this.subtle!, this.clave, cifrada));
    } catch (error) {
      if (error instanceof ContrasenaIncorrecta) {
        this.cerrar();
        throw new Error('La contraseña de la bóveda ha cambiado en otra ventana. Vuelve a abrirla.');
      }
      throw error;
    }
  }

  private async leerExistente(): Promise<string> {
    const guardada = await this.leer();
    if (guardada === null) {
      this.olvidar('sin-crear');
      throw new Error('No hay bóveda: se ha borrado, quizá desde otra ventana.');
    }
    return guardada;
  }

  private async escribir(clave: CryptoKey, parametros: ParametrosClave, contenido: ContenidoBoveda, anterior: string | null): Promise<boolean> {
    const cifrada = await cifrar(this.subtle!, clave, parametros, contenido, alAzar);
    return this.reemplazar(JSON.stringify(cifrada), anterior);
  }

  private async leer(): Promise<string | null> {
    if (this.tauri) return leerBoveda(this.tauri);
    if (this.almacen) return this.almacen.leer();
    throw new Error('La bóveda requiere almacenamiento local y una conexión segura.');
  }

  private async reemplazar(contenido: string | null, anterior: string | null): Promise<boolean> {
    if (this.tauri) return contenido === null
      ? borrarBoveda(this.tauri, anterior) : guardarBoveda(this.tauri, contenido, anterior);
    if (this.almacen) return this.almacen.reemplazar(contenido, anterior);
    throw new Error('La bóveda requiere almacenamiento local y una conexión segura.');
  }

  private abrirCon(clave: CryptoKey, contenido: ContenidoBoveda): void {
    this.clave = clave;
    this.contenido = contenido;
    this.estado = 'abierta';
    this.vence = Infinity;
    this.tocar();
  }

  /** Cada uso aplaza el cierre automático. */
  private tocar(): void {
    if (this.cerrarSiHaVencido()) {
      return;
    }
    clearTimeout(this.cierre);
    this.vence = Date.now() + CIERRE_TRAS_MS;
    this.cierre = setTimeout(() => this.cerrar(), CIERRE_TRAS_MS);
  }

  private cerrarSiHaVencido(): boolean {
    if (!this.clave || Date.now() < this.vence) {
      return false;
    }
    this.cerrar();
    return true;
  }

  private olvidar(estado: EstadoBoveda): void {
    clearTimeout(this.cierre);
    this.clave = null;
    this.contenido = BOVEDA_VACIA;
    this.estado = estado;
  }
}
