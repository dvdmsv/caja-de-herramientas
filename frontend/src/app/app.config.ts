import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { ApplicationConfig } from '@angular/core';
import { provideRouter, withInMemoryScrolling, withNavigationErrorHandler } from '@angular/router';

import { routes } from './app.routes';
import { alFallarLaNavegacion } from './core/codigo-retirado';
import { sessionInterceptor } from './core/session.interceptor';
import { registroSoporteInterceptor } from './core/registro-soporte';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes, withInMemoryScrolling({ scrollPositionRestoration: 'top' }),
      withNavigationErrorHandler(fallo => void alFallarLaNavegacion(fallo))),
    // `withXhr()` no es herencia del pasado: desde Angular 22 el cliente HTTP
    // usa `fetch` por defecto, y fetch **no informa del progreso de subida**.
    // Sin esto, la barra que enseña `app-file-queue` al subir un archivo grande
    // se quedaría a cero hasta terminar de golpe.
    provideHttpClient(withXhr(), withInterceptors([registroSoporteInterceptor, sessionInterceptor])),
  ],
};
