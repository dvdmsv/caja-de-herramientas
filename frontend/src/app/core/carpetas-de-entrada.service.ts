import { Injectable, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { firstValueFrom } from 'rxjs';

import { leerCarpetaDeOrigenWeb } from '../shared/carpetas-web';
import { usaCarpetaDelOriginalWeb } from '../shared/guardado-web';
import { EscritorioService } from './escritorio.service';
import { extensionesQueAcepta } from './menu-contextual';
import { SIN_SERVIDOR } from './plataforma';
import { ApiService } from './api.service';

@Injectable({ providedIn: 'root' })
export class CarpetasDeEntradaService {
  private readonly escritorio = inject(EscritorioService);
  private readonly api = inject(ApiService);
  readonly androidNativo = SIN_SERVIDOR && Capacitor.getPlatform() === 'android';

  async guardaJuntoAlOriginal(): Promise<boolean> {
    if (this.androidNativo) {
      const { leerPreferenciaDeGuardadoAndroid } = await import('./local/android');
      return (await leerPreferenciaDeGuardadoAndroid()).modo === 'junto';
    }
    return !SIN_SERVIDOR && !this.escritorio.activo && await usaCarpetaDelOriginalWeb();
  }

  /** En Web, este selector solicita permiso de escritura si la persona elige la carpeta. */
  async leer(acepta: string, multiple: boolean): Promise<File[]> {
    if (this.androidNativo) {
      const [{ leerCarpetaEnAndroid }, uso] = await Promise.all([
        import('./local/android'), firstValueFrom(this.api.usoDeLaSesion()).catch(() => null),
      ]);
      const libres = uso ? Math.max(0, uso.tope - uso.usado) : undefined;
      return leerCarpetaEnAndroid(extensionesQueAcepta(acepta), libres, multiple, uso?.archivo_maximo);
    }
    return leerCarpetaDeOrigenWeb(acepta, multiple);
  }
}
