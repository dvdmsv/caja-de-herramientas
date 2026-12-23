import { compararVersiones, leerNotas, RELEASES, type NovedadesDeVersion } from './novedades';

export type AbiDeTelefono = 'arm64-v8a' | 'armeabi-v7a';
export type CanalAndroid = { tipo: 'play' | 'apk'; abi?: AbiDeTelefono };

export interface PublicacionAndroid extends NovedadesDeVersion {
  apkCompatible: boolean;
}

export interface ConsultaAndroid {
  nuevas: PublicacionAndroid[];
  completa: boolean;
}

const REPOSITORIO = 'https://github.com/dvdmsv/caja-de-herramientas/releases';
const ETIQUETA = /^android-v(\d{1,5}\.\d{1,2}\.\d{1,2})$/;
const MAXIMO_PAGINAS = 5;

interface PublicacionGitHubAndroid {
  tag_name?: unknown;
  body?: unknown;
  published_at?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}

function apkPublicada(release: PublicacionGitHubAndroid, version: string, abi: AbiDeTelefono): boolean {
  if (!Array.isArray(release.assets)) return false;
  const nombre = `CajaDeHerramientas-${version}-${abi}.apk`;
  const url = `${REPOSITORIO}/download/android-v${version}/${nombre}`;
  return release.assets.some(asset => asset?.name === nombre && asset.browser_download_url === url &&
    (asset.state === undefined || asset.state === 'uploaded') && (asset.size === undefined || asset.size > 0));
}

export function novedadesAndroid(releases: unknown[], instalada: string, abi?: AbiDeTelefono): PublicacionAndroid[] {
  const versiones = new Map<string, PublicacionAndroid>();
  for (const valor of releases) {
    if (!valor || typeof valor !== 'object') continue;
    const release = valor as PublicacionGitHubAndroid;
    if (release.draft || release.prerelease || typeof release.tag_name !== 'string') continue;
    const version = ETIQUETA.exec(release.tag_name)?.[1];
    if (!version || compararVersiones(version, instalada) <= 0 || versiones.has(version)) continue;
    if (!apkPublicada(release, version, 'arm64-v8a') && !apkPublicada(release, version, 'armeabi-v7a')) continue;
    versiones.set(version, {
      version,
      fecha: typeof release.published_at === 'string' ? release.published_at : null,
      url: `${REPOSITORIO}/tag/android-v${version}`,
      apkCompatible: Boolean(abi && apkPublicada(release, version, abi)),
      ...leerNotas(typeof release.body === 'string' ? release.body : null),
    });
  }
  return [...versiones.values()].sort((a, b) => compararVersiones(b.version, a.version));
}

export async function consultarPublicacionesAndroid(instalada: string, abi?: AbiDeTelefono): Promise<ConsultaAndroid> {
  const señal = AbortSignal.timeout(6000);
  const releases: unknown[] = [];
  for (let pagina = 1; pagina <= MAXIMO_PAGINAS; pagina++) {
    const respuesta = await fetch(`${RELEASES}&page=${pagina}`, {
      credentials: 'omit',
      redirect: 'error',
      headers: { Accept: 'application/vnd.github+json' },
      signal: señal,
    });
    if (!respuesta.ok) throw new Error('GitHub no ha podido atender la consulta de versiones.');
    const lote: unknown = await respuesta.json();
    if (!Array.isArray(lote)) throw new Error('GitHub ha devuelto una lista de versiones que no se puede leer.');
    releases.push(...lote);
    if (!respuesta.headers.get('Link')?.includes('rel="next"') && lote.length < 50) {
      return { nuevas: novedadesAndroid(releases, instalada, abi), completa: true };
    }
  }
  return { nuevas: novedadesAndroid(releases, instalada, abi), completa: false };
}
