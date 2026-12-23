import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.dvdmsv.cajadeherramientas',
  appName: 'Caja de herramientas',
  webDir: 'dist/android/browser',
  // Sin registro ni en depuración: Capacitor escribe en logcat los parámetros de cada
  // llamada nativa, y al firmar van ahí el certificado y su contraseña.
  android: { allowMixedContent: false, minWebViewVersion: 130, loggingBehavior: 'none' },
  server: { errorPath: 'assets/android-webview.html' },
};

export default config;
