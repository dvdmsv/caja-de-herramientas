import { HttpContextToken } from '@angular/common/http';

// El contexto de HttpClient llega al motor local sin viajar en la petición.
export const CARPETAS_DE_ENTRADA_ANDROID = new HttpContextToken<readonly (string | undefined)[]>(() => []);
