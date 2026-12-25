//! Saber que la aplicación, o su motor, se cerró sola. **No envía nada**: la
//! página enseña una franja y suma el cierre al informe que la persona puede
//! mandar si quiere (`frontend/src/app/shared/informe/`).
//!
//! - **La aplicación.** Al abrir se deja una marca en la carpeta de datos y se
//!   quita al salir, reiniciar o actualizar. Si al abrir sigue ahí, la vez
//!   anterior acabó mal.
//! - **El motor** (el backend). Lo ve `esperar_listo` al cerrarse su salida con
//!   la aplicación abierta.
//!
//! Apagar Windows o cerrar la sesión mata la aplicación sin avisarla, y no es un
//! fallo: la marca dice de qué sesión de Windows es, y si ha cambiado no cuenta.
//! También dice la versión, porque instalar otra a mano cierra la que hay.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::marca_cierre::{fue_inesperado, Marca};
use crate::soporte::carpeta_de_datos;

const MARCA: &str = "en-marcha.txt";

#[derive(Default)]
pub struct Cierres {
    /// Lo que aún no se le ha contado a la página: `aplicacion` o `motor`.
    pendiente: Mutex<Option<&'static str>>,
    saliendo: AtomicBool,
}

fn ruta(app: &AppHandle) -> Option<PathBuf> {
    Some(carpeta_de_datos(app)?.join(MARCA))
}

/// Mira cómo acabó la vez anterior y deja la marca de ésta. Si no se puede
/// escribir se sigue igual: sólo se pierde el aviso.
pub fn empezar(app: &AppHandle) {
    let Some(ruta) = ruta(app) else { return };
    let (sesion, arranque) = sesion_de_windows();
    let ahora = Marca { version: app.package_info().version.to_string(), sesion, arranque };
    let anterior = fs::read_to_string(&ruta).ok().and_then(|texto| Marca::leer(&texto));
    if anterior.is_some_and(|anterior| fue_inesperado(&anterior, &ahora)) {
        *app.state::<Cierres>().pendiente.lock().unwrap() = Some("aplicacion");
    }
    marcar(&ruta, &ahora);
}

fn marcar(ruta: &std::path::Path, marca: &Marca) {
    if let Some(carpeta) = ruta.parent() {
        let _ = fs::create_dir_all(carpeta);
    }
    let _ = fs::write(ruta, marca.texto());
}

/// Se sale a propósito: ni la aplicación ni el motor han fallado.
pub fn acabar(app: &AppHandle) {
    app.state::<Cierres>().saliendo.store(true, Ordering::SeqCst);
    if let Some(ruta) = ruta(app) {
        let _ = fs::remove_file(ruta);
    }
}

/// Al final no se sale (la instalación de la versión nueva ha fallado).
pub fn seguir(app: &AppHandle) {
    app.state::<Cierres>().saliendo.store(false, Ordering::SeqCst);
    if let Some(ruta) = ruta(app) {
        let (sesion, arranque) = sesion_de_windows();
        marcar(&ruta, &Marca { version: app.package_info().version.to_string(), sesion, arranque });
    }
}

/// La salida del motor se ha cerrado después de estar listo.
pub fn motor_cerrado(app: &AppHandle) {
    let cierres = app.state::<Cierres>();
    if cierres.saliendo.load(Ordering::SeqCst) {
        return;
    }
    *cierres.pendiente.lock().unwrap() = Some("motor");
    for ventana in app.webview_windows().into_values() {
        let _ = ventana.eval("window.dispatchEvent(new Event('escritorio:motor-caido'))");
    }
}

/// Una sola vez: con varias ventanas, lo cuenta la primera que pregunta.
pub fn tomar(app: &AppHandle) -> Option<&'static str> {
    app.state::<Cierres>().pendiente.lock().unwrap().take()
}

/// El inicio de sesión de Windows y la hora a la que arrancó el equipo. Hacen
/// falta los dos: con el inicio rápido, apagar no reinicia el reloj del sistema,
/// y el número de la sesión puede repetirse tras un reinicio de verdad.
#[cfg(windows)]
fn sesion_de_windows() -> (u64, i64) {
    use std::mem::{size_of, zeroed};
    use std::time::{SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{GetTokenInformation, TokenStatistics, TOKEN_QUERY, TOKEN_STATISTICS};
    use windows_sys::Win32::System::SystemInformation::GetTickCount64;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut sesion = 0;
    // SAFETY: el token es del propio proceso y se cierra aquí; el tamaño que se
    // pasa es el de la estructura que se rellena.
    unsafe {
        let mut token = zeroed();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) != 0 {
            let mut datos: TOKEN_STATISTICS = zeroed();
            let mut escrito = 0;
            if GetTokenInformation(token, TokenStatistics, (&raw mut datos).cast(),
                                   size_of::<TOKEN_STATISTICS>() as u32, &mut escrito) != 0 {
                let id = datos.AuthenticationId;
                sesion = ((id.HighPart as u32 as u64) << 32) | u64::from(id.LowPart);
            }
            CloseHandle(token);
        }
    }
    let ahora = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
    (sesion, ahora - (unsafe { GetTickCount64() } / 1000) as i64)
}

#[cfg(not(windows))]
fn sesion_de_windows() -> (u64, i64) {
    (0, 0)
}
