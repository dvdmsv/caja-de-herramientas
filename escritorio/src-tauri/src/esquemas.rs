//! Qué enlaces salen de la aplicación, según su esquema.
//!
//! Un PDF puede llevar enlaces a cualquier esquema (`file:`, el de otro
//! programa), y eso no se lanza a ciegas. Sólo usa `std`: la CI lo prueba con
//! `rustc` suelto (`tests/archivos.rs`).

/// Un enlace, que se abre en otra ventana.
pub fn es_enlace_corriente(esquema: &str) -> bool {
    matches!(esquema, "http" | "https" | "mailto")
}

/// Al navegar, además, `afirma://`: es como `autoscript.js` lanza AutoFirma
/// (`document.location`), y sin él la firma se queda en «Cargando» sin error.
/// Los enlaces de un PDF no pasan por aquí: van con `target="_blank"`.
pub fn se_abre_al_navegar(esquema: &str) -> bool {
    es_enlace_corriente(esquema) || esquema == "afirma"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autofirma_se_lanza_al_navegar_y_no_desde_un_enlace() {
        assert!(se_abre_al_navegar("afirma"));
        assert!(!es_enlace_corriente("afirma"));
    }

    #[test]
    fn solo_salen_los_esquemas_conocidos() {
        for esquema in ["http", "https", "mailto"] {
            assert!(se_abre_al_navegar(esquema) && es_enlace_corriente(esquema), "{esquema}");
        }
        for esquema in ["file", "ms-settings", "javascript", ""] {
            assert!(!se_abre_al_navegar(esquema) && !es_enlace_corriente(esquema), "{esquema}");
        }
    }
}
