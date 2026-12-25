//! La marca de `cierres.rs` y qué significa encontrarla al abrir. Aparte y
//! **sólo con `std`** para probarla con `rustc --test` suelto (`tests/archivos.rs`).

/// Lo que puede bailar la hora de arranque de Windows de una medida a otra.
const MARGEN_S: i64 = 120;

#[derive(Debug, PartialEq)]
pub struct Marca {
    pub version: String,
    pub sesion: u64,
    pub arranque: i64,
}

impl Marca {
    pub fn texto(&self) -> String {
        format!("{}\n{}\n{}\n", self.version, self.sesion, self.arranque)
    }

    pub fn leer(texto: &str) -> Option<Self> {
        let mut lineas = texto.lines();
        Some(Self {
            version: lineas.next()?.to_owned(),
            sesion: lineas.next()?.parse().ok()?,
            arranque: lineas.next()?.parse().ok()?,
        })
    }
}

pub fn fue_inesperado(anterior: &Marca, ahora: &Marca) -> bool {
    anterior.version == ahora.version
        && anterior.sesion == ahora.sesion
        && (anterior.arranque - ahora.arranque).abs() <= MARGEN_S
}

#[cfg(test)]
mod tests {
    use super::*;

    fn marca(version: &str, sesion: u64, arranque: i64) -> Marca {
        Marca { version: version.into(), sesion, arranque }
    }

    #[test]
    fn solo_cuenta_en_la_misma_sesion_y_version() {
        let ahora = marca("0.7.0", 7, 1000);
        assert!(fue_inesperado(&marca("0.7.0", 7, 1003), &ahora));
        assert!(!fue_inesperado(&marca("0.6.0", 7, 1000), &ahora), "se instaló otra versión");
        assert!(!fue_inesperado(&marca("0.7.0", 8, 1000), &ahora), "se cerró la sesión");
        assert!(!fue_inesperado(&marca("0.7.0", 7, -5000), &ahora), "se reinició el equipo");
    }

    #[test]
    fn la_marca_vuelve_igual_y_una_rota_no_cuenta() {
        let original = marca("0.7.0", u64::MAX, -3);
        assert_eq!(Marca::leer(&original.texto()), Some(original));
        for rota in ["", "0.7.0", "0.7.0\nx\n1", "\0\0\0"] {
            assert_eq!(Marca::leer(rota), None);
        }
    }
}
