import { HttpClient } from '@angular/common/http';
import { DOCUMENT, Injectable, inject } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { firstValueFrom } from 'rxjs';

import { identificarCompilacionWeb } from './compilacion-web';
import { EscritorioService } from './escritorio.service';
import { SIN_SERVIDOR } from './plataforma';
import { RegistroSoporte } from './registro-soporte';

declare const __CAJA_REVISION__: string | undefined;

interface EntornoAndroid {
  version: string;
  compilacion: number;
  android: string;
  sdk: number;
  webView?: string;
  arquitectura: string;
  memoriaMiB?: number;
  nucleos: number;
}

interface IdentidadAplicacion {
  plataforma: 'Windows' | 'Android' | 'Web';
  version?: string;
  revision?: string;
  entorno?: EntornoAndroid;
}

const Soporte = registerPlugin<{ entorno(): Promise<EntornoAndroid> }>('Soporte');

export function versionVisible(identidad: IdentidadAplicacion): string | null {
  const { plataforma, version, revision, entorno } = identidad;
  if (version) {
    return `${plataforma} · versión ${version}${entorno ? ` · compilación ${entorno.compilacion}` : ''}`;
  }
  return revision ? `${plataforma} · revisión ${revision}` : null;
}

@Injectable({ providedIn: 'root' })
export class InformacionAplicacionService {
  private readonly escritorio = inject(EscritorioService);
  private readonly documento = inject(DOCUMENT);
  private readonly http = inject(HttpClient);
  private readonly registro = inject(RegistroSoporte);
  private identificacion?: Promise<IdentidadAplicacion>;

  identidad(): Promise<IdentidadAplicacion> {
    return this.identificacion ??= this.identificar();
  }

  private async identificar(): Promise<IdentidadAplicacion> {
    if (SIN_SERVIDOR) {
      const entorno = Capacitor.getPlatform() === 'android' ? await Soporte.entorno().catch(() => undefined) : undefined;
      return { plataforma: 'Android', version: entorno?.version, entorno };
    }
    if (this.escritorio.activo) {
      return { plataforma: 'Windows', version: (await this.escritorio.version()) ?? undefined };
    }

    const revision = typeof __CAJA_REVISION__ === 'string' ? revisionGit(__CAJA_REVISION__) : undefined;
    const paquete = identificarCompilacionWeb(this.documento, new URL(this.documento.baseURI))?.revision;
    return { plataforma: 'Web', revision: revision ?? paquete };
  }

  async datosDeSoporte(): Promise<string[]> {
    const identidad = await this.identidad();
    const lineas = [`Caja de herramientas · ${versionVisible(identidad) ?? identidad.plataforma}`];
    if (identidad.entorno) {
      const entorno = identidad.entorno;
      lineas.push(`Sistema: Android ${entorno.android} (API ${entorno.sdk})`,
        `Arquitectura de la aplicación: ${entorno.arquitectura}`, `Núcleos disponibles: ${entorno.nucleos}`);
      if (entorno.webView) lineas.push(`WebView: ${entorno.webView}`);
      if (entorno.memoriaMiB) lineas.push(`Memoria del dispositivo: ${entorno.memoriaMiB} MiB`);
    } else if (identidad.plataforma === 'Web') {
      const navegador = this.documento.defaultView?.navigator;
      if (navegador) {
        const entorno = entornoWeb(navegador.userAgent);
        lineas.push(...entorno);
        if (navegador.hardwareConcurrency) lineas.push(`Núcleos disponibles: ${navegador.hardwareConcurrency}`);
      }
      const salud = await firstValueFrom(this.http.get<{ status: string; revision?: string }>('/api/health', { timeout: 2500 }))
        .catch(() => undefined);
      lineas.push(`API: ${salud?.status === 'ok' ? 'disponible' : 'sin confirmación'}`);
      const revision = revisionGit(salud?.revision);
      if (revision) lineas.push(`Revisión de la API: ${revision}`);
    }
    return lineas;
  }

  diagnostico(datos: string[]): string {
    const fallos = this.registro.recientes();
    return [...datos, '', 'Fallos recientes de esta sesión (UTC)', ...(fallos.length ? fallos : ['Sin fallos registrados'])].join('\n');
  }
}

function revisionGit(valor?: string): string | undefined {
  return typeof valor === 'string' && /^[a-f0-9]{7,64}$/i.test(valor) ? valor.toLowerCase() : undefined;
}

function entornoWeb(agente: string): string[] {
  const opciones = [
    ['Edge', /Edg(?:A|iOS)?\/([\d.]+)/], ['Opera', /OPR\/([\d.]+)/], ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
    ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/], ['Safari', /Version\/([\d.]+).*Safari\//],
  ] as const;
  const lineas: string[] = [];
  for (const [nombre, patron] of opciones) {
    const version = patron.exec(agente)?.[1];
    if (version) {
      lineas.push(`Navegador: ${nombre} ${version}`);
      break;
    }
  }
  const sistema = /Android [\d.]+|Windows NT [\d.]+|(?:iPhone|iPad) OS [\d_]+|Mac OS X [\d_.]+|CrOS [\w]+ [\d.]+|Linux/.exec(agente)?.[0];
  if (sistema) lineas.push(`Sistema (navegador): ${sistema.replaceAll('_', '.')}`);
  return lineas;
}
