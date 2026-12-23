#include "avif.hpp"

#include <algorithm>
#include <cstdint>
#include <map>
#include <set>
#include <stdexcept>
#include <utility>

namespace avif {
namespace {
using Vista = std::string_view;
using Id = uint32_t;

[[noreturn]] void invalido() {
    throw std::runtime_error("La estructura de metadatos AVIF no es válida.");
}

Vista vista(const Bytes& bytes) {
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
}

class Lector {
public:
    explicit Lector(Vista datos) : restante(datos) {}

    Vista leer(size_t n) {
        if (n > restante.size()) invalido();
        const auto parte = restante.substr(0, n);
        restante.remove_prefix(n);
        return parte;
    }

    uint64_t entero(unsigned ancho) {
        if (ancho > 8) invalido();
        uint64_t valor = 0;
        for (unsigned char byte : leer(ancho)) valor = (valor << 8) | byte;
        return valor;
    }

    Vista cadena() {
        const auto fin = restante.find('\0');
        if (fin == Vista::npos) invalido();
        return leer(fin + 1).substr(0, fin);
    }

    Vista restante;
};

struct Caja {
    Vista tipo;
    Vista contenido;
    Vista completa;
    bool hastaElFinal;
};

Caja leerCaja(Lector& lector) {
    const Vista contenido = lector.restante;
    auto tamano = lector.entero(4);
    const auto tipo = lector.leer(4);
    size_t cabecera = 8;
    const bool hastaElFinal = tamano == 0;
    if (tamano == 1) {
        tamano = lector.entero(8);
        cabecera = 16;
    } else if (hastaElFinal) tamano = contenido.size();
    if (tamano < cabecera || tamano > contenido.size()) invalido();
    return {tipo, lector.leer(static_cast<size_t>(tamano) - cabecera),
            contenido.substr(0, static_cast<size_t>(tamano)), hastaElFinal};
}

std::vector<Caja> cajas(Vista contenido) {
    std::vector<Caja> resultado;
    Lector lector(contenido);
    while (!lector.restante.empty()) resultado.push_back(leerCaja(lector));
    return resultado;
}

Vista buscar(const std::vector<Caja>& lista, Vista tipo) {
    Vista encontrada;
    for (const auto& caja : lista) {
        if (caja.tipo != tipo) continue;
        if (encontrada.data()) invalido();
        encontrada = caja.contenido;
    }
    return encontrada;
}

void entero(Bytes& destino, uint64_t valor, unsigned ancho) {
    if (ancho < 8 && (valor >> (8 * ancho))) invalido();
    for (unsigned i = ancho; i > 0; --i) destino.push_back(static_cast<unsigned char>(valor >> (8 * (i - 1))));
}

void agregar(Bytes& destino, Vista datos) {
    if (!datos.empty()) destino.insert(destino.end(), datos.begin(), datos.end());
}

void caja(Bytes& destino, Vista tipo, Vista contenido) {
    entero(destino, contenido.size() + 8, 4);
    agregar(destino, tipo);
    agregar(destino, contenido);
}

struct Informacion {
    Id id;
    unsigned proteccion;
    Vista tipo;
    Vista mime;
    Vista caja;
};

std::vector<Informacion> leerInformacion(Vista datos) {
    Lector lector(datos);
    auto version = lector.entero(1);
    lector.leer(3);
    if (version > 1) invalido();
    const auto cantidad = lector.entero(version ? 4 : 2);
    std::vector<Informacion> items;
    std::set<Id> vistos;
    for (uint64_t i = 0; i < cantidad; ++i) {
        auto item = leerCaja(lector);
        if (item.tipo != "infe") invalido();
        Lector info(item.contenido);
        const auto versionItem = info.entero(1);
        info.leer(3);
        if (versionItem < 2 || versionItem > 3) invalido();
        auto id = static_cast<Id>(info.entero(versionItem == 3 ? 4 : 2));
        if (!vistos.insert(id).second) invalido();
        auto proteccion = static_cast<unsigned>(info.entero(2));
        auto tipo = info.leer(4);
        info.cadena();
        const Vista mime = tipo == "mime" ? info.cadena() : Vista{};
        items.push_back({id, proteccion, tipo, mime, item.completa});
    }
    if (!lector.restante.empty()) invalido();
    return items;
}

bool esXmp(const Informacion& item) {
    return item.tipo == "mime" && (item.mime == "application/rdf+xml" || item.mime == "application/xmp+xml");
}

Id idPrimario(Vista pitm) {
    if (!pitm.data()) return 0;
    Lector primario(pitm);
    const auto version = primario.entero(1);
    primario.leer(3);
    if (version > 1) invalido();
    return static_cast<Id>(primario.entero(version ? 4 : 2));
}

struct Extension {
    uint64_t indice;
    uint64_t offset;
    uint64_t longitud;
};

struct Ubicacion {
    unsigned metodo;
    unsigned referencia;
    uint64_t base;
    std::vector<Extension> extensiones;
};

struct Ubicaciones {
    std::map<Id, Ubicacion> items;
    unsigned anchoIndice;
};

Ubicaciones leerUbicaciones(Vista datos) {
    Lector lector(datos);
    const auto version = lector.entero(1);
    lector.leer(3);
    if (version > 2) invalido();
    auto medidas = lector.entero(2);
    const unsigned anchoOffset = (medidas >> 12) & 15, anchoLongitud = (medidas >> 8) & 15;
    const unsigned anchoBase = (medidas >> 4) & 15, anchoIndice = version ? medidas & 15 : 0;
    if (std::max({anchoOffset, anchoLongitud, anchoBase, anchoIndice}) > 8) invalido();
    Ubicaciones resultado{{}, anchoIndice};
    const unsigned anchoId = version == 2 ? 4 : 2;
    const auto cantidad = lector.entero(anchoId);
    for (uint64_t i = 0; i < cantidad; ++i) {
        auto id = static_cast<Id>(lector.entero(anchoId));
        const auto metodo = version ? static_cast<unsigned>(lector.entero(2) & 15) : 0;
        const auto referencia = static_cast<unsigned>(lector.entero(2));
        auto base = lector.entero(anchoBase);
        auto cuenta = lector.entero(2);
        const auto anchoExtension = anchoIndice + anchoOffset + anchoLongitud;
        if (anchoExtension ? cuenta > lector.restante.size() / anchoExtension : cuenta > 1) invalido();
        Ubicacion ubicacion{metodo, referencia, base, {}};
        for (uint64_t j = 0; j < cuenta; ++j) {
            const auto indice = lector.entero(anchoIndice);
            const auto offset = lector.entero(anchoOffset);
            const auto longitud = lector.entero(anchoLongitud);
            ubicacion.extensiones.push_back({indice, offset, longitud});
        }
        if (!resultado.items.emplace(id, std::move(ubicacion)).second) invalido();
    }
    if (!lector.restante.empty()) invalido();
    return resultado;
}

Bytes escribirUbicaciones(const Ubicaciones& ubicaciones) {
    const auto& items = ubicaciones.items;
    const bool largos = items.size() > 0xffff || (!items.empty() && items.rbegin()->first > 0xffff);
    const unsigned anchoId = largos ? 4 : 2;
    unsigned version = largos ? 2 : ubicaciones.anchoIndice ? 1 : 0;
    unsigned anchoOffset = 4, anchoLongitud = 4, anchoBase = 0;
    for (const auto& [_, ubicacion] : items) {
        if (ubicacion.metodo) version = std::max(version, 1u);
        if (ubicacion.base) anchoBase = std::max(anchoBase, ubicacion.base > UINT32_MAX ? 8u : 4u);
        for (const auto& extension : ubicacion.extensiones) {
            if (extension.offset > UINT32_MAX) anchoOffset = 8;
            if (extension.longitud > UINT32_MAX) anchoLongitud = 8;
        }
    }
    Bytes salida{static_cast<unsigned char>(version), 0, 0, 0,
                 static_cast<unsigned char>((anchoOffset << 4) | anchoLongitud),
                 static_cast<unsigned char>((anchoBase << 4) | ubicaciones.anchoIndice)};
    entero(salida, items.size(), anchoId);
    for (const auto& [id, ubicacion] : items) {
        entero(salida, id, anchoId);
        if (version) entero(salida, ubicacion.metodo, 2);
        entero(salida, ubicacion.referencia, 2);
        entero(salida, ubicacion.base, anchoBase);
        entero(salida, ubicacion.extensiones.size(), 2);
        for (const auto& extension : ubicacion.extensiones) {
            entero(salida, extension.indice, ubicaciones.anchoIndice);
            entero(salida, extension.offset, anchoOffset);
            entero(salida, extension.longitud, anchoLongitud);
        }
    }
    return salida;
}

struct Referencia {
    Vista tipo;
    Id origen;
    std::vector<Id> destinos;
};

std::vector<Referencia> leerReferencias(Vista datos) {
    if (!datos.data()) return {};
    Lector lector(datos);
    const auto version = lector.entero(1);
    lector.leer(3);
    if (version > 1) invalido();
    const unsigned anchoId = version ? 4 : 2;
    std::vector<Referencia> resultado;
    for (const auto& parte : cajas(lector.restante)) {
        Lector ref(parte.contenido);
        Referencia referencia{parte.tipo, static_cast<Id>(ref.entero(anchoId)), {}};
        const auto cantidad = ref.entero(2);
        for (uint64_t i = 0; i < cantidad; ++i) referencia.destinos.push_back(static_cast<Id>(ref.entero(anchoId)));
        if (!ref.restante.empty()) invalido();
        resultado.push_back(std::move(referencia));
    }
    return resultado;
}

Bytes escribirReferencias(const std::vector<Referencia>& referencias, const std::set<Id>& retirados, bool largos) {
    // Las referencias se pueden ensanchar al añadir un identificador de 32 bits.
    for (const auto& ref : referencias) {
        if (ref.origen > 0xffff || std::any_of(ref.destinos.begin(), ref.destinos.end(),
                [](Id id) { return id > 0xffff; })) largos = true;
    }
    const unsigned anchoId = largos ? 4 : 2;
    Bytes salida{static_cast<unsigned char>(largos ? 1 : 0), 0, 0, 0};
    for (const auto& ref : referencias) {
        if (retirados.count(ref.origen)) continue;
        Bytes destinos;
        for (Id id : ref.destinos) if (!retirados.count(id)) entero(destinos, id, anchoId);
        if (destinos.empty()) continue;
        Bytes datos;
        entero(datos, ref.origen, anchoId);
        entero(datos, destinos.size() / anchoId, 2);
        agregar(datos, vista(destinos));
        caja(salida, ref.tipo, vista(datos));
    }
    return salida;
}

Bytes filtrarPropiedades(Vista datos, const std::set<Id>& retirados) {
    Bytes salida;
    for (const auto& parte : cajas(datos)) {
        if (parte.tipo != "ipma") {
            agregar(salida, parte.completa);
            continue;
        }
        Lector ipma(parte.contenido);
        const auto cabecera = ipma.leer(4);
        const auto version = static_cast<unsigned char>(cabecera[0]);
        if (version > 1) invalido();
        const unsigned anchoAsociacion = (cabecera[3] & 1) ? 2 : 1;
        const unsigned anchoId = version ? 4 : 2;
        const auto cuenta = ipma.entero(4);
        Bytes asociaciones;
        size_t quedan = 0;
        for (uint64_t i = 0; i < cuenta; ++i) {
            auto comienzo = ipma.restante;
            auto id = static_cast<Id>(ipma.entero(anchoId));
            const auto cantidad = ipma.entero(1);
            ipma.leer(static_cast<size_t>(cantidad) * anchoAsociacion);
            if (retirados.count(id)) continue;
            agregar(asociaciones, comienzo.substr(0, comienzo.size() - ipma.restante.size()));
            ++quedan;
        }
        if (!ipma.restante.empty()) invalido();
        Bytes contenido;
        agregar(contenido, cabecera);
        entero(contenido, quedan, 4);
        agregar(contenido, vista(asociaciones));
        caja(salida, "ipma", vista(contenido));
    }
    return salida;
}

using Tramo = std::pair<size_t, size_t>; // Intervalo absoluto [inicio, fin).

bool toca(const std::vector<Tramo>& zonas, const Tramo& tramo) {
    if (tramo.first >= tramo.second) return false;
    auto zona = std::lower_bound(zonas.begin(), zonas.end(), tramo.first,
        [](const Tramo& candidata, size_t valor) { return candidata.second <= valor; });
    return zona != zonas.end() && zona->first < tramo.second;
}

Tramo tramo(Vista archivo, const Ubicacion& ubicacion, const Extension& extension,
            const std::vector<Vista>& datosMedios, Vista idat) {
    if (ubicacion.base > archivo.size() || extension.offset > archivo.size() - ubicacion.base) invalido();
    const auto relativo = static_cast<size_t>(ubicacion.base + extension.offset);
    if (ubicacion.metodo == 1) {
        if (!idat.data() || relativo > idat.size() || extension.longitud > idat.size() - relativo) invalido();
        const auto inicio = static_cast<size_t>(idat.data() - archivo.data()) + relativo;
        const auto largo = extension.longitud ? static_cast<size_t>(extension.longitud) : idat.size() - relativo;
        return {inicio, inicio + largo};
    }
    for (auto medio : datosMedios) {
        const auto inicio = static_cast<size_t>(medio.data() - archivo.data());
        const auto fin = inicio + medio.size();
        if (relativo >= inicio && relativo < fin && extension.longitud <= fin - relativo)
            return {relativo, extension.longitud ? relativo + static_cast<size_t>(extension.longitud) : fin};
    }
    invalido();
}

void escribir32(Bytes& datos, size_t offset, size_t valor) {
    if (valor > UINT32_MAX) invalido();
    for (unsigned i = 0; i < 4; ++i) datos[offset + i] = static_cast<unsigned char>(valor >> (24 - 8 * i));
}
}

bool reconoce(const Bytes& archivo) {
    if (archivo.size() < 16 || vista(archivo).substr(4, 4) != "ftyp") return false;
    Lector lector(vista(archivo));
    Lector tipo(leerCaja(lector).contenido);
    const auto mayor = tipo.leer(4);
    tipo.leer(4);
    if (mayor == "avif" || mayor == "avis") return true;
    while (tipo.restante.size() >= 4) {
        const auto compatible = tipo.leer(4);
        if (compatible == "avif" || compatible == "avis") return true;
    }
    return false;
}

Metadatos inspeccionar(const Bytes& archivo) {
    const auto original = vista(archivo);
    const auto raiz = cajas(original);
    std::vector<Vista> medios;
    for (const auto& parte : raiz) if (parte.tipo == "mdat") medios.push_back(parte.contenido);
    Metadatos resultado;
    const auto examinar = [&](const std::vector<Caja>& contenedor) {
        const auto meta = buscar(contenedor, "meta");
        if (meta.size() < 4) return;
        const auto partes = cajas(meta.substr(4));
        const auto info = buscar(partes, "iinf");
        if (!info.data()) return;
        const auto items = leerInformacion(info);
        resultado.xmp |= std::any_of(items.begin(), items.end(), esXmp);
        if (!resultado.exif.empty()) return;
        const auto primario = idPrimario(buscar(partes, "pitm"));
        const auto referencias = leerReferencias(buscar(partes, "iref"));
        const Informacion* elegido = nullptr;
        for (const auto& item : items) {
            if (item.tipo != "Exif") continue;
            if (!elegido) elegido = &item;
            if (primario && std::any_of(referencias.begin(), referencias.end(), [&](const auto& ref) {
                return ref.tipo == "cdsc" && ref.origen == item.id &&
                    std::find(ref.destinos.begin(), ref.destinos.end(), primario) != ref.destinos.end();
            })) {
                elegido = &item;
                break;
            }
        }
        if (!elegido) return;
        const auto ubicaciones = leerUbicaciones(buscar(partes, "iloc"));
        const auto encontrada = ubicaciones.items.find(elegido->id);
        if (encontrada == ubicaciones.items.end()) invalido();
        const auto& ubicacion = encontrada->second;
        if (elegido->proteccion || ubicacion.metodo > 1 || ubicacion.referencia) invalido();
        const auto idat = buscar(partes, "idat");
        for (const auto& extension : ubicacion.extensiones) {
            const auto [inicio, fin] = tramo(original, ubicacion, extension, medios, idat);
            if (fin - inicio > archivo.size() - resultado.exif.size()) invalido();
            agregar(resultado.exif, original.substr(inicio, fin - inicio));
        }
    };
    examinar(raiz);
    const auto moov = cajas(buscar(raiz, "moov"));
    examinar(moov);
    for (const auto& pista : moov) if (pista.tipo == "trak") examinar(cajas(pista.contenido));
    return resultado;
}

namespace {
struct Edicion {
    std::vector<Caja> partes;
    std::vector<Informacion> info;
    Ubicaciones ubicaciones{{}, 0};
    std::vector<Referencia> referencias;
    std::map<Id, Bytes> reemplazos;
    std::set<Id> retirados;
    Vista meta;
    Vista idat;
    Id nuevo = 0;

    bool modificada() const { return !retirados.empty() || !reemplazos.empty(); }
};

Edicion preparar(Vista meta, Vista archivo, const std::vector<Vista>& medios, const EditarExif& cambiarExif,
                 bool borrarXmp, bool crearExif, std::vector<Tramo>& antiguos) {
    Edicion edicion;
    edicion.meta = meta;
    if (meta.data()) {
        if (meta.size() < 4 || meta[0] != 0) invalido();
        edicion.partes = cajas(meta.substr(4));
        const auto iinf = buscar(edicion.partes, "iinf"), iloc = buscar(edicion.partes, "iloc");
        if (static_cast<bool>(iinf.data()) != static_cast<bool>(iloc.data())) invalido();
        if (iinf.data()) {
            edicion.info = leerInformacion(iinf);
            edicion.ubicaciones = leerUbicaciones(iloc);
        }
        edicion.idat = buscar(edicion.partes, "idat");
        edicion.referencias = leerReferencias(buscar(edicion.partes, "iref"));
    }

    bool habiaExif = false;
    for (const auto& item : edicion.info) {
        const bool exif = item.tipo == "Exif";
        habiaExif |= exif;
        const bool xmp = esXmp(item);
        if (!(exif && cambiarExif) && !(xmp && borrarXmp)) continue;
        const auto encontrada = edicion.ubicaciones.items.find(item.id);
        if (encontrada == edicion.ubicaciones.items.end()) invalido();
        const auto& ubicacion = encontrada->second;
        if (item.proteccion || ubicacion.metodo > 1 || ubicacion.referencia || ubicacion.extensiones.empty()) invalido();
        Bytes anterior;
        for (const auto& extension : ubicacion.extensiones) {
            const auto [inicio, fin] = tramo(archivo, ubicacion, extension, medios, edicion.idat);
            antiguos.emplace_back(inicio, fin);
            if (exif) {
                if (fin - inicio > archivo.size() - anterior.size()) invalido();
                agregar(anterior, archivo.substr(inicio, fin - inicio));
            }
        }
        auto resultado = exif ? cambiarExif(vista(anterior)) : Bytes{};
        if (resultado.empty()) edicion.retirados.insert(item.id);
        else edicion.reemplazos.emplace(item.id, std::move(resultado));
    }

    if (crearExif && cambiarExif && !habiaExif) {
        auto contenido = cambiarExif({});
        if (!contenido.empty()) {
            const auto principal = idPrimario(buscar(edicion.partes, "pitm"));
            const auto& ubicaciones = edicion.ubicaciones.items;
            Id maximo = std::max(principal, ubicaciones.empty() ? 0u : ubicaciones.rbegin()->first);
            for (const auto& item : edicion.info) maximo = std::max(maximo, item.id);
            for (const auto& ref : edicion.referencias) {
                maximo = std::max(maximo, ref.origen);
                for (Id id : ref.destinos) maximo = std::max(maximo, id);
            }
            if (maximo == UINT32_MAX) invalido();
            edicion.nuevo = maximo + 1;
            edicion.reemplazos.emplace(edicion.nuevo, std::move(contenido));
            if (principal) edicion.referencias.push_back({"cdsc", edicion.nuevo, {principal}});
        }
    }
    return edicion;
}

void comprobarZonas(Vista archivo, const std::vector<Vista>& medios,
                    const std::vector<Tramo>& zonas, const Edicion& edicion) {
    if (zonas.empty()) return;
    for (const auto& [id, ubicacion] : edicion.ubicaciones.items) {
        if (edicion.reemplazos.count(id) || edicion.retirados.count(id) || ubicacion.referencia) continue;
        // Los elementos construidos por referencia pueden reutilizar un elemento que se edita.
        if (ubicacion.metodo == 2) {
            for (const auto& ref : edicion.referencias) if (ref.tipo == "iloc" && ref.origen == id)
                for (Id destino : ref.destinos)
                    if (edicion.reemplazos.count(destino) || edicion.retirados.count(destino)) invalido();
            continue;
        }
        if (ubicacion.metodo > 2) invalido();
        for (const auto& extension : ubicacion.extensiones) {
            if (toca(zonas, tramo(archivo, ubicacion, extension, medios, edicion.idat))) invalido();
        }
    }
}

Bytes escribirMeta(Edicion& edicion, size_t base, Bytes& adicionales, std::map<Bytes, uint64_t>& escritos,
                  Vista manejador) {
    for (const auto& [id, datos] : edicion.reemplazos) {
        auto [it, nuevo] = escritos.emplace(datos, base + adicionales.size());
        if (nuevo) agregar(adicionales, vista(datos));
        edicion.ubicaciones.items[id] = {0, 0, 0, {{0, it->second, datos.size()}}};
    }
    for (Id id : edicion.retirados) edicion.ubicaciones.items.erase(id);

    Bytes entradas;
    const auto cantidad = edicion.info.size() - edicion.retirados.size() + (edicion.nuevo ? 1 : 0);
    const bool largo = cantidad > 0xffff;
    entradas.insert(entradas.end(), {static_cast<unsigned char>(largo ? 1 : 0), 0, 0, 0});
    entero(entradas, cantidad, largo ? 4 : 2);
    for (const auto& item : edicion.info) if (!edicion.retirados.count(item.id)) agregar(entradas, item.caja);
    if (edicion.nuevo) {
        const bool idLargo = edicion.nuevo > 0xffff;
        Bytes datos{static_cast<unsigned char>(idLargo ? 3 : 2), 0, 0, 0};
        entero(datos, edicion.nuevo, idLargo ? 4 : 2);
        entero(datos, 0, 2);
        agregar(datos, Vista("ExifExif\0", 9));
        caja(entradas, "infe", vista(datos));
    }

    Bytes resultado{0, 0, 0, 0};
    if (!edicion.meta.data()) caja(resultado, "hdlr", manejador);
    for (const auto& parte : edicion.partes) {
        if (parte.tipo == "iinf") caja(resultado, "iinf", vista(entradas));
        else if (parte.tipo == "iloc") caja(resultado, "iloc", vista(escribirUbicaciones(edicion.ubicaciones)));
        else if (parte.tipo == "iref")
            caja(resultado, "iref", vista(escribirReferencias(edicion.referencias, edicion.retirados, edicion.nuevo > 0xffff)));
        else if (parte.tipo == "iprp" && !edicion.retirados.empty())
            caja(resultado, "iprp", vista(filtrarPropiedades(parte.contenido, edicion.retirados)));
        else caja(resultado, parte.tipo, parte.contenido);
    }
    if (!buscar(edicion.partes, "iinf").data()) caja(resultado, "iinf", vista(entradas));
    if (!buscar(edicion.partes, "iloc").data()) caja(resultado, "iloc", vista(escribirUbicaciones(edicion.ubicaciones)));
    if (!edicion.referencias.empty() && !buscar(edicion.partes, "iref").data())
        caja(resultado, "iref", vista(escribirReferencias(edicion.referencias, edicion.retirados, edicion.nuevo > 0xffff)));
    return resultado;
}

bool pistaPrincipal(const std::vector<Caja>& pista) {
    const auto mdia = buscar(pista, "mdia");
    const auto hdlr = buscar(cajas(mdia), "hdlr");
    const auto tipo = hdlr.size() >= 12 ? hdlr.substr(8, 4) : Vista{};
    if (tipo != "pict" && tipo != "vide") return false;
    return !buscar(cajas(buscar(pista, "tref")), "auxl").data();
}

void comprobarPista(const std::vector<Caja>& pista, const std::vector<Tramo>& zonas, size_t largoArchivo) {
    if (zonas.empty()) return;
    const auto mdia = cajas(buscar(pista, "mdia"));
    const auto minf = cajas(buscar(mdia, "minf"));
    const auto tabla = cajas(buscar(minf, "stbl"));
    const auto stco = buscar(tabla, "stco"), co64 = buscar(tabla, "co64");
    if (!stco.data() && !co64.data()) return;
    if (stco.data() && co64.data()) invalido();
    Lector trozos(stco.data() ? stco : co64);
    trozos.leer(4);
    const auto cantidad = trozos.entero(4);
    if (!cantidad) return;

    Lector distribucion(buscar(tabla, "stsc"));
    distribucion.leer(4);
    auto grupos = distribucion.entero(4);
    if (!grupos) invalido();
    Lector tamanos(buscar(tabla, "stsz"));
    const bool compacto = !tamanos.restante.data();
    if (compacto) tamanos = Lector(buscar(tabla, "stz2"));
    tamanos.leer(4);
    const auto fijo = tamanos.entero(4);
    if (compacto && fijo != 4 && fijo != 8 && fijo != 16) invalido();
    const auto totalMuestras = tamanos.entero(4);
    uint64_t muestra = 0;
    unsigned compacto4 = 0;
    uint64_t siguiente = distribucion.entero(4), porTrozo = 0;
    if (siguiente != 1) invalido();
    for (uint64_t indice = 1; indice <= cantidad; ++indice) {
        if (indice == siguiente) {
            porTrozo = distribucion.entero(4);
            distribucion.leer(4); // Índice en la tabla de descripciones.
            siguiente = --grupos ? distribucion.entero(4) : cantidad + 1;
            if (siguiente <= indice || siguiente > cantidad + 1) invalido();
        }
        if (!porTrozo || porTrozo > totalMuestras - muestra) invalido();
        uint64_t longitud = 0;
        if (!compacto && fijo) {
            longitud = fijo * porTrozo;
            muestra += porTrozo;
        } else for (uint64_t i = 0; i < porTrozo; ++i, ++muestra) {
            if (compacto && fijo == 4) {
                if (!(muestra & 1)) compacto4 = static_cast<unsigned>(tamanos.entero(1));
                longitud += (compacto4 >> ((muestra & 1) ? 0 : 4)) & 15;
            } else longitud += tamanos.entero(compacto ? static_cast<unsigned>(fijo / 8) : 4);
        }
        const auto offset = trozos.entero(stco.data() ? 4 : 8);
        if (offset > largoArchivo || longitud > largoArchivo - offset ||
            toca(zonas, {static_cast<size_t>(offset), static_cast<size_t>(offset + longitud)})) invalido();
    }
    if (muestra != totalMuestras || grupos || !trozos.restante.empty()) invalido();
}

void dejarHueco(Bytes& archivo, Vista original, const Caja& parte) {
    const auto inicio = static_cast<size_t>(parte.completa.data() - original.data());
    const auto contenido = static_cast<size_t>(parte.contenido.data() - original.data());
    std::copy_n("free", 4, archivo.begin() + inicio + 4);
    std::fill(archivo.begin() + contenido, archivo.begin() + inicio + parte.completa.size(), 0);
}

bool ocupar(Bytes& archivo, Vista original, const Caja& espacio, Vista tipo, Vista contenido) {
    const auto tamano = 8 + contenido.size();
    if (tamano > espacio.completa.size()) return false;
    const auto sobrante = espacio.completa.size() - tamano;
    if (sobrante && sobrante < 8) return false;
    const auto inicio = static_cast<size_t>(espacio.completa.data() - original.data());
    escribir32(archivo, inicio, tamano);
    std::copy(tipo.begin(), tipo.end(), archivo.begin() + inicio + 4);
    std::copy(contenido.begin(), contenido.end(), archivo.begin() + inicio + 8);
    if (sobrante) {
        escribir32(archivo, inicio + tamano, sobrante);
        std::copy_n("free", 4, archivo.begin() + inicio + tamano + 4);
        std::fill(archivo.begin() + inicio + tamano + 8, archivo.begin() + inicio + espacio.completa.size(), 0);
    }
    return true;
}
}

void editar(Bytes& archivo, const EditarExif& editarExif, bool borrarXmp, bool crearExif) {
    if (!editarExif && !borrarXmp) return;
    const Vista original = vista(archivo);
    const auto raiz = cajas(original);
    std::vector<Vista> medios;
    for (const auto& parte : raiz) if (parte.tipo == "mdat") medios.push_back(parte.contenido);
    const auto meta = buscar(raiz, "meta");
    if (!meta.data()) invalido();

    std::vector<Tramo> antiguos;
    auto raizMeta = preparar(meta, original, medios, editarExif, borrarXmp, crearExif, antiguos);
    const auto moov = cajas(buscar(raiz, "moov"));
    auto moovMeta = preparar(buscar(moov, "meta"), original, medios, editarExif, borrarXmp, false, antiguos);
    const auto manejador = buscar(raizMeta.partes, "hdlr");
    std::map<const char*, Edicion> pistas;
    for (const auto& parte : moov) {
        if (parte.tipo != "trak") continue;
        const auto pista = cajas(parte.contenido);
        pistas.emplace(parte.completa.data(), preparar(buscar(pista, "meta"), original, medios,
            editarExif, borrarXmp, crearExif && pistaPrincipal(pista), antiguos));
    }
    const bool movieModificada = moovMeta.modificada() || std::any_of(pistas.begin(), pistas.end(),
        [](const auto& entrada) { return entrada.second.modificada(); });
    if (!raizMeta.modificada() && !movieModificada) return;

    std::sort(antiguos.begin(), antiguos.end());
    std::vector<Tramo> zonas;
    for (auto zona : antiguos) {
        if (!zonas.empty() && zona.first <= zonas.back().second) zonas.back().second = std::max(zonas.back().second, zona.second);
        else zonas.push_back(zona);
    }
    comprobarZonas(original, medios, zonas, raizMeta);
    comprobarZonas(original, medios, zonas, moovMeta);
    for (const auto& [_, edicion] : pistas) comprobarZonas(original, medios, zonas, edicion);
    for (const auto& parte : moov) if (parte.tipo == "trak") comprobarPista(cajas(parte.contenido), zonas, archivo.size());

    // Las tablas originales quedan vacías y los offsets de los datos de imagen y de las pistas se mantienen.
    for (const auto& [inicio, fin] : zonas) std::fill(archivo.begin() + inicio, archivo.begin() + fin, 0);
    const auto base = archivo.size() + 8;
    Bytes adicionales;
    std::map<Bytes, uint64_t> escritos;
    Bytes metaNueva, movieNueva;
    if (raizMeta.modificada()) metaNueva = escribirMeta(raizMeta, base, adicionales, escritos, manejador);
    if (movieModificada) for (const auto& parte : moov) {
        if (parte.tipo == "meta" && moovMeta.modificada()) {
            caja(movieNueva, "meta", vista(escribirMeta(moovMeta, base, adicionales, escritos, manejador)));
        } else if (parte.tipo == "trak" && pistas.at(parte.completa.data()).modificada()) {
            auto& pista = pistas.at(parte.completa.data());
            Bytes tramoPista;
            for (const auto& hija : cajas(parte.contenido)) {
                if (hija.tipo == "meta") caja(tramoPista, "meta", vista(escribirMeta(pista, base, adicionales, escritos, manejador)));
                else caja(tramoPista, hija.tipo, hija.contenido);
            }
            if (!pista.meta.data()) caja(tramoPista, "meta", vista(escribirMeta(pista, base, adicionales, escritos, manejador)));
            caja(movieNueva, "trak", vista(tramoPista));
        } else caja(movieNueva, parte.tipo, parte.contenido);
    }
    for (const auto& parte : raiz) {
        const auto inicio = static_cast<size_t>(parte.completa.data() - original.data());
        if (parte.hastaElFinal) escribir32(archivo, inicio, parte.completa.size());
    }
    const auto colocar = [&](Vista tipo, const Bytes& contenido) {
        if (contenido.empty()) return true;
        for (const auto& parte : raiz) if (parte.tipo == tipo) {
            if (ocupar(archivo, original, parte, tipo, vista(contenido))) return true;
            dejarHueco(archivo, original, parte);
        }
        for (const auto& parte : raiz)
            if (parte.tipo == "free" && ocupar(archivo, original, parte, tipo, vista(contenido))) return true;
        return false;
    };
    const bool metaColocada = colocar("meta", metaNueva);
    const bool movieColocada = colocar("moov", movieNueva);
    if (!adicionales.empty()) caja(archivo, "mdat", vista(adicionales));
    if (!metaColocada) caja(archivo, "meta", vista(metaNueva));
    if (!movieColocada) caja(archivo, "moov", vista(movieNueva));
}
}
