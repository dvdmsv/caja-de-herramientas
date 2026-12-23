#pragma once

#include <functional>
#include <string_view>
#include <vector>

namespace avif {
using Bytes = std::vector<unsigned char>;
using EditarExif = std::function<Bytes(std::string_view)>;

bool reconoce(const Bytes& archivo);

struct Metadatos {
    Bytes exif;
    bool xmp = false;
};

Metadatos inspeccionar(const Bytes& archivo);

// Edita los elementos de metadatos de HEIF/AVIF y conserva la codificación de la imagen.
void editar(Bytes& archivo, const EditarExif& editarExif, bool borrarXmp, bool crearExif);
}
