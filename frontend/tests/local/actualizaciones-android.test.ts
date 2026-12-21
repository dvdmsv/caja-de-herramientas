import { afterEach, expect, it, vi } from 'vitest';
import { consultarPublicacionesAndroid, novedadesAndroid } from '../../src/app/core/actualizaciones-android';

function apk(version: string, abi = 'arm64-v8a') {
  const name = `CajaDeHerramientas-${version}-${abi}.apk`;
  return {
    name, state: 'uploaded', size: 130_000_000,
    browser_download_url: `https://github.com/dvdmsv/caja-de-herramientas/releases/download/android-v${version}/${name}`,
  };
}

function publicacion(version: string, assets = [apk(version)]) {
  return {
    tag_name: 'android-v' + version, assets,
    body: '## Novedades\n- feat: añade opciones\n## Arreglos\n- fix: corrige el visor',
  };
}

afterEach(() => vi.unstubAllGlobals());

it('ordena las versiones Android publicadas, compara versiones numéricamente y acumula novedades', () => {
  const lista = novedadesAndroid([
    publicacion('0.9.9'),
    publicacion('0.10.0'),
    { ...publicacion('0.20.0'), tag_name: 'v0.20.0' },
    { ...publicacion('0.21.0'), draft: true },
    { ...publicacion('0.22.0'), prerelease: true },
    publicacion('0.40.0', []),
    publicacion('0.2.0'),
  ], '0.8.0', 'arm64-v8a');
  expect(lista.map(publicacion => publicacion.version)).toEqual(['0.10.0', '0.9.9']);
  expect(lista[0]).toMatchObject({ apkCompatible: true, novedades: ['Añade opciones'], arreglos: ['Corrige el visor'] });
});

it('requiere una APK publicada en su dirección oficial y de la arquitectura instalada', () => {
  const lista = novedadesAndroid([
    publicacion('0.9.0', [apk('0.9.0', 'armeabi-v7a')]),
    publicacion('0.10.0', [{ ...apk('0.10.0'), browser_download_url: 'https://otro-host.invalid/actualizacion.apk' }]),
    publicacion('0.11.0', [{ ...apk('0.11.0'), state: 'starter', size: 0 }]),
  ], '0.8.0', 'arm64-v8a');
  expect(lista.map(publicacion => publicacion.version)).toEqual(['0.9.0']);
  expect(lista[0].apkCompatible).toBe(false);
  expect(lista[0].url).toMatch(/\/releases\/tag\/android-v0\.9\.0$/);
});

it('busca más páginas cuando la primera sólo contiene publicaciones de escritorio', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json([{ tag_name: 'v9.0.0' }], { headers: { Link: '<https://api.github.com/>; rel="next"' } }))
    .mockResolvedValueOnce(Response.json([publicacion('0.10.0')]));
  vi.stubGlobal('fetch', fetcher);
  const consulta = await consultarPublicacionesAndroid('0.8.0', 'arm64-v8a');
  expect(consulta.completa).toBe(true);
  expect(consulta.nuevas.map(release => release.version)).toEqual(['0.10.0']);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([expect.stringMatching(/&page=1$/), expect.stringMatching(/&page=2$/)]);
  expect(fetcher.mock.calls[0][1].credentials).toBe('omit');
});

it('conserva la distinción entre ausencia de versiones, lista parcial y fallo de consulta', async () => {
  const fetcher = vi.fn(async () => Response.json([{ tag_name: 'v9.0.0' }], { headers: { Link: '<https://api.github.com/>; rel="next"' } }));
  vi.stubGlobal('fetch', fetcher);
  await expect(consultarPublicacionesAndroid('0.8.0')).resolves.toEqual({ nuevas: [], completa: false });
  expect(fetcher).toHaveBeenCalledTimes(5);
  fetcher.mockResolvedValueOnce(Response.json([]));
  await expect(consultarPublicacionesAndroid('0.8.0')).resolves.toEqual({ nuevas: [], completa: true });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(consultarPublicacionesAndroid('0.8.0')).rejects.toThrow('GitHub');
});
