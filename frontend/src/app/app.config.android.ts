import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { ApplicationConfig } from '@angular/core';
import { provideRouter, withInMemoryScrolling } from '@angular/router';
import { routes } from './app.routes';
import { localInterceptor } from './core/local/local.interceptor';
import { registroSoporteInterceptor } from './core/registro-soporte';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes, withInMemoryScrolling({ scrollPositionRestoration: 'top', anchorScrolling: 'enabled' })),
    provideHttpClient(withXhr(), withInterceptors([registroSoporteInterceptor, localInterceptor])),
  ],
};
