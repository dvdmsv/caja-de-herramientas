import { Injectable, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import Swal from 'sweetalert2';

import { ApiService } from '../../core/api.service';
import { CierresService } from '../../core/cierres';
import { EscritorioService } from '../../core/escritorio.service';
import { InformacionAplicacionService } from '../../core/informacion-aplicacion.service';
import type { Cierre } from '../../core/informe-fallos';
import { SIN_SERVIDOR } from '../../core/plataforma';
import { RegistroSoporte } from '../../core/registro-soporte';
import { Soporte } from '../../core/soporte-nativo';
import { avisoError, mensajeDeError, ofrecerInforme } from '../notify';
import { copiarAlPortapapeles } from '../portapapeles';

/**
 * El informe de fallos, igual en las tres aplicaciones: se enseña entero y es la
 * persona quien lo manda, por donde quiera. **La aplicación no lo envía nunca**,
 * y no hay ningún servidor que lo recoja.
 */
@Injectable({ providedIn: 'root' })
export class InformeService {
  private readonly api = inject(ApiService);
  private readonly cierres = inject(CierresService);
  private readonly escritorio = inject(EscritorioService);
  private readonly informacion = inject(InformacionAplicacionService);
  private readonly registro = inject(RegistroSoporte);

  /** Lo que se cerró solo, para la franja (`shared/aviso-cierre/`). */
  readonly cierre = signal<Cierre | null>(null);

  async iniciar(): Promise<void> {
    ofrecerInforme(() => void this.abrir());
    this.escritorio.alCaerElMotor(() => void this.motorCaido());
    const nativo = SIN_SERVIDOR && Capacitor.getPlatform() === 'android' ? () => Soporte.cierre()
      : this.escritorio.activo ? () => this.escritorio.cierreInesperado() : undefined;
    const fallo = await this.cierres.recuperar(nativo);
    if (!fallo) return;
    this.registro.anotar(fallo);
    this.cierre.set(fallo.cierre!);
  }

  /** Con varias ventanas lo anota la primera que pregunta; el aviso lo enseñan todas. */
  private async motorCaido(): Promise<void> {
    const marcha = this.cierres.enMarcha();
    const nativo = await this.escritorio.cierreInesperado().catch(() => null);
    if (nativo) this.registro.anotar({ ...nativo, ...marcha });
    this.cierre.set('motor');
  }

  reiniciar(): Promise<void> {
    return this.escritorio.reiniciar();
  }

  borrar(): void {
    this.registro.borrar();
  }

  async abrir(): Promise<void> {
    let texto: string;
    try {
      texto = this.registro.texto(await this.informacion.datosDeSoporte());
    } catch (error) {
      avisoError(mensajeDeError(error, 'No se ha podido preparar el informe.'));
      return;
    }
    await Swal.fire({
      titleText: 'Informe de fallos',
      html: this.contenido(texto),
      customClass: { popup: 'informe' },
      // Como secundario: lo que se viene a hacer está arriba.
      showConfirmButton: false,
      showCancelButton: true,
      cancelButtonText: 'Cerrar',
    });
  }

  private contenido(texto: string): HTMLElement {
    const caja = document.createElement('div');
    const nota = document.createElement('p');
    nota.textContent = 'Esto es todo lo que lleva. No incluye tus archivos, sus nombres ni su contenido, '
      + 'y no se envía solo: mándalo tú por donde quieras.';
    const previo = document.createElement('pre');
    previo.className = 'informe__texto';
    // Se puede desplazar con el teclado, y el lector de pantalla sabe qué es.
    previo.tabIndex = 0;
    previo.setAttribute('role', 'region');
    previo.setAttribute('aria-label', 'Texto del informe');
    previo.textContent = texto;
    const estado = document.createElement('p');
    estado.className = 'informe__estado';
    estado.setAttribute('role', 'status');
    const botones = document.createElement('div');
    botones.className = 'informe__botones';

    const anadir = (nombre: string, icono: string, clase: string, accion: () => Promise<string>) => {
      const boton = document.createElement('button');
      boton.type = 'button';
      boton.className = `btn ${clase}`;
      const dibujo = document.createElement('i');
      dibujo.className = `bi ${icono} me-1`;
      dibujo.setAttribute('aria-hidden', 'true');
      boton.append(dibujo, nombre);
      boton.addEventListener('click', () => {
        boton.disabled = true;
        estado.textContent = '';
        accion().then(hecho => { estado.textContent = hecho; }, error => {
          // Cerrar la hoja de compartir sin elegir a nadie no es un fallo.
          if ((error as Error)?.name !== 'AbortError') estado.textContent = 'No se ha podido. Prueba con otra opción.';
        }).finally(() => { boton.disabled = false; });
      });
      botones.append(boton);
    };
    const compartir = this.compartir(texto);
    if (compartir) anadir('Compartir', 'bi-share', 'btn-primary', () => compartir().then(() => ''));
    anadir('Copiar', 'bi-clipboard', compartir ? 'btn-outline-primary' : 'btn-primary',
      () => copiarAlPortapapeles(texto).then(() => 'Copiado. Ya puedes pegarlo.'));
    anadir('Guardar', 'bi-download', 'btn-outline-primary', async () => {
      await this.guardar(texto);
      return '';
    });
    caja.append(nota, previo, botones, estado);
    return caja;
  }

  /** La hoja del sistema; en la Web y en Windows, sólo si el navegador la tiene. */
  private compartir(texto: string): (() => Promise<void>) | undefined {
    if (SIN_SERVIDOR && Capacitor.getPlatform() === 'android') return () => Soporte.compartir({ texto });
    const datos = { title: 'Informe de fallos', text: texto };
    return typeof navigator.share === 'function' && navigator.canShare?.(datos) !== false
      ? () => navigator.share(datos) : undefined;
  }

  private guardar(texto: string): Promise<void> {
    return this.api.guardarArchivo(new Blob([texto], { type: 'text/plain;charset=utf-8' }), 'informe-caja-de-herramientas.txt');
  }
}
