//! «Ayuda y diagnóstico», en Ajustes: lo que Windows pone en el informe de
//! fallos y la carpeta de datos.
//!
//! El informe lo compone la página (`core/informe-fallos.ts`), igual en la Web,
//! Windows y Android; de aquí salen el sistema, la memoria y los ajustes
//! avanzados cambiados. **Nada del registro del backend**: ahí pueden aparecer
//! nombres y rutas de archivos (hasta la 0.6.0 se copiaban sus últimas líneas).

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::ajustes::Avanzado;

/// `%LOCALAPPDATA%\merge-pdf`: registros, ajustes y archivos de trabajo.
pub fn carpeta_de_datos(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().local_data_dir().ok()?.join("merge-pdf"))
}

pub fn informacion(aplicado: &Avanzado) -> Vec<String> {
    let cambiados = ajustes_cambiados(aplicado);
    vec![
        format!("Sistema: {}", version_de_windows()),
        format!("Núcleos disponibles: {}", std::thread::available_parallelism().map_or(0, |n| n.get())),
        format!("Memoria: {}", memoria()),
        if cambiados.is_empty() {
            "Ajustes avanzados: los de serie".into()
        } else {
            format!("Ajustes avanzados: {}", cambiados.join(", "))
        },
    ]
}

fn ajustes_cambiados(avanzado: &Avanzado) -> Vec<String> {
    let mut cambiados = Vec::new();
    if let Some(porcentaje) = avanzado.memoria_porcentaje {
        cambiados.push(if porcentaje == 0 { "memoria sin tope".into() } else { format!("memoria {porcentaje} %") });
    }
    if avanzado.prioridad_baja == Some(false) {
        cambiados.push("prioridad normal".into());
    }
    if let Some(mb) = avanzado.subida_max_mb {
        cambiados.push(format!("subida {mb} MB"));
    }
    if let Some(mb) = avanzado.cuota_mb {
        cambiados.push(format!("espacio por ventana {mb} MB"));
    }
    if avanzado.sello_tiempo.is_some() {
        cambiados.push("otro servidor de sello de tiempo".into());
    }
    cambiados
}

#[cfg(windows)]
fn memoria() -> String {
    let total = crate::trabajo::memoria_total().map_or("?".into(), |bytes| format!("{:.1} GB", bytes as f64 / 1e9));
    let tope = crate::trabajo::tope_de_memoria(None)
        .map_or("sin tope".into(), |bytes| format!("tope de serie {:.1} GB", bytes as f64 / 1e9));
    format!("{total} ({tope})")
}

#[cfg(not(windows))]
fn memoria() -> String {
    "?".into()
}

/// «Windows 11 Pro 24H2 (26100)», del registro, que es lo que dice la verdad:
/// las API de versión mienten a los programas sin manifiesto.
#[cfg(windows)]
fn version_de_windows() -> String {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let Ok(clave) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
    else {
        return "?".into();
    };
    let leer = |nombre: &str| clave.get_value::<String, _>(nombre).unwrap_or_default();
    let compilacion = leer("CurrentBuild");
    // El registro sigue diciendo «Windows 10» en Windows 11: lo distingue la
    // compilación, a partir de la 22000.
    let mut producto = leer("ProductName");
    if compilacion.parse::<u32>().is_ok_and(|n| n >= 22000) {
        producto = producto.replace("Windows 10", "Windows 11");
    }
    format!("{producto} {} ({compilacion})", leer("DisplayVersion")).trim().to_string()
}

#[cfg(not(windows))]
fn version_de_windows() -> String {
    std::env::consts::OS.into()
}
