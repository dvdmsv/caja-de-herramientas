#include <exiv2/exiv2.hpp>
#include "avif.hpp"
#include "json.hpp"
#include <fstream>
#include <iomanip>
#include <locale>
#include <map>
#include <set>
#include <sstream>
#include <utility>
#include <iostream>
#include <sys/resource.h>
#include <sys/prctl.h>
#include <signal.h>
using json=nlohmann::json;
static const std::map<uint16_t,std::string> etiquetas={
 {0x010f,"Marca de la cámara"},{0x0110,"Modelo de la cámara"},{0xa434,"Objetivo"},
 {0x0131,"Software"},{0x0132,"Fecha"},{0x9003,"Fecha de la toma"},{0x013b,"Autor"},
 {0x8298,"Copyright"},{0x013c,"Equipo"},{0xa431,"Número de serie"}};
static json bloque(const std::string& key,const std::string& label,const std::string& value){return {{"clave",key},{"etiqueta",label},{"valor",value},{"texto",""},{"editable",false}};}

static double gradosGps(const Exiv2::ExifData& exif, const char* clave, const char* ref) {
 const auto dato = exif.findKey(Exiv2::ExifKey(clave));
 if (dato == exif.end() || dato->count() != 3) throw std::runtime_error("Coordenada incompleta.");
 double grados = 0;
 double escala = 1;
 for (size_t i = 0; i < 3; ++i) {
  const auto [numerador, denominador] = dato->toRational(i);
  if (!denominador) throw std::runtime_error("Coordenada no válida.");
  grados += static_cast<double>(numerador) / denominador / escala;
  escala *= 60;
 }
 const auto direccion = exif.findKey(Exiv2::ExifKey(ref));
 const auto signo = direccion != exif.end() ? direccion->toString() : "";
 return signo == "S" || signo == "W" ? -grados : grados;
}

static std::string coordenadasGps(const Exiv2::ExifData& exif) {
 try {
  const auto latitud = gradosGps(exif, "Exif.GPSInfo.GPSLatitude", "Exif.GPSInfo.GPSLatitudeRef");
  const auto longitud = gradosGps(exif, "Exif.GPSInfo.GPSLongitude", "Exif.GPSInfo.GPSLongitudeRef");
  std::ostringstream texto;
  texto.imbue(std::locale::classic());
  texto << std::fixed << std::setprecision(5) << latitud << ", " << longitud;
  return texto.str();
 } catch (const std::exception&) {
  return "sí, con coordenadas dentro";
 }
}

static bool etiquetaEditable(const Exiv2::Exifdatum& dato) {
 return etiquetas.count(dato.tag()) && (dato.groupName() == "Image" || dato.groupName() == "Photo");
}
static std::vector<unsigned char> leer(const std::string& path){std::ifstream in(path,std::ios::binary);return {std::istreambuf_iterator<char>(in),{}};}
static void escribir(const std::string& path,const std::vector<unsigned char>& bytes){std::ofstream out(path,std::ios::binary);out.write(reinterpret_cast<const char*>(bytes.data()),bytes.size());if(!out)throw std::runtime_error("No se puede guardar la imagen.");}
static bool elegido(const json& o,const std::string& key){auto s=o.value("seleccion",json(nullptr));return s.is_null()||(s.is_array()&&std::find(s.begin(),s.end(),key)!=s.end());}
static void informe(const std::string& path,const json& report){std::ofstream out(path);out<<report.dump(-1,' ',false,json::error_handler_t::replace);if(!out)throw std::runtime_error("No se puede guardar el informe.");}
// Punteros a otros directorios y la orientación: no son datos de nadie. Sin la
// orientación, una foto vertical se ve tumbada, así que se conserva siempre.
static bool esOrientacion(const Exiv2::Exifdatum& dato) { return dato.key() == "Exif.Image.Orientation"; }
static bool esPuntero(const Exiv2::Exifdatum& dato) {
 return dato.tag() == 0x8769 || dato.tag() == 0x8825 || dato.tag() == 0xa005;
}
static bool esEstructura(const Exiv2::Exifdatum& dato) { return esOrientacion(dato) || esPuntero(dato); }

static void editarExif(Exiv2::ExifData& exif, bool todo, const std::set<std::string>& borrar,
                       const json& changes, bool orientacionAplicada = false,
                       bool sinGiroEnExif = false) {
 for(auto it=exif.begin();it!=exif.end();) {
  bool gps=it->groupName()=="GPSInfo";
  // Exiv2 los vuelve a poner si hacen falta. Uno huérfano impedía escribir el EXIF.
  if (esPuntero(*it)) { it = exif.erase(it); continue; }
  // En un AVIF el giro va en el contenedor; el del EXIF no se usa.
  if (esOrientacion(*it) && !orientacionAplicada && !sinGiroEnExif) {
   const auto valor = it->count() ? it->toInt64() : 0;
   if (valor >= 2 && valor <= 8) { ++it; continue; }
   it = exif.erase(it);
   continue;
  }
  const bool orientacion = orientacionAplicada && esOrientacion(*it);
  const bool remove = todo || orientacion || (gps ? borrar.count("gps")
    : borrar.count(etiquetaEditable(*it) ? "exif:" + std::to_string(it->tag()) : "exif:otros"));
  if(remove)it=exif.erase(it);else ++it;
 }
 for(auto it=changes.begin();it!=changes.end();++it) {
  if(!it.value().is_string()||it.key().rfind("exif:",0)!=0)throw std::runtime_error("El cambio no es válido.");
  if(borrar.count(it.key()))throw std::runtime_error("No se puede borrar y cambiar el mismo dato.");
  auto text=it.value().get<std::string>();if(text.size()>2000)throw std::runtime_error("El valor supera 500 caracteres.");
  auto id=std::stoul(it.key().substr(5));if(id>65535||!etiquetas.count(static_cast<uint16_t>(id)))throw std::runtime_error("El metadato no es editable.");
  bool encontrado=false;
  for (auto dato = exif.begin(); dato != exif.end();) {
   if (dato->tag() == id && etiquetaEditable(*dato)) {
    encontrado = true;
    if (text.empty()) {
     dato = exif.erase(dato);
     continue;
    }
    dato->setValue(text);
   }
   ++dato;
  }
  if (!encontrado && !text.empty()) {
   Exiv2::ExifKey key(static_cast<uint16_t>(id), id >= 0x9000 ? "Photo" : "Image");
   exif[key.key()] = text;
  }
 }
}

static Exiv2::ByteOrder leerExifAvif(std::string_view datos, Exiv2::ExifData& exif) {
 if (datos.empty()) return Exiv2::littleEndian;
 if (datos.size() < 4) throw std::runtime_error("La cabecera EXIF del AVIF está truncada.");
 size_t offset = 0;
 for (unsigned char byte : datos.substr(0, 4)) offset = (offset << 8) | byte;
 if (offset > datos.size() - 4) throw std::runtime_error("La dirección EXIF del AVIF no es válida.");
 datos.remove_prefix(4 + offset);
 auto orden = Exiv2::ExifParser::decode(exif, reinterpret_cast<const Exiv2::byte*>(datos.data()), datos.size());
 if (orden == Exiv2::invalidByteOrder) throw std::runtime_error("No se puede leer el EXIF del AVIF.");
 return orden;
}

static avif::Bytes editarExifAvif(std::string_view datos, bool todo, const std::set<std::string>& borrar,
                                  const json& changes) {
 Exiv2::ExifData exif;
 const auto orden = leerExifAvif(datos, exif);
 editarExif(exif, todo, borrar, changes, false, true);
 if (exif.empty()) return {};
 Exiv2::Blob tiff;
 Exiv2::ExifParser::encode(tiff, orden, exif);
 if (tiff.empty()) throw std::runtime_error("No se puede escribir el EXIF del AVIF.");
 avif::Bytes salida(4, 0); // TIFF empieza justo después del campo de desplazamiento.
 salida.insert(salida.end(), tiff.begin(), tiff.end());
 return salida;
}

int main(int argc,char** argv) {
 if(argc!=5)return 2;
 prctl(PR_SET_PDEATHSIG,SIGKILL);
 rlimit cpu{120,121},size{250ULL*1024*1024,250ULL*1024*1024};setrlimit(RLIMIT_CPU,&cpu);setrlimit(RLIMIT_FSIZE,&size);
 try {
  json options;std::ifstream settings(argv[3]);settings>>options;
  auto raw=leer(argv[1]);if(raw.empty()||raw.size()>50ULL*1024*1024)throw std::runtime_error("La imagen supera 50 MB o está vacía.");
  const bool inspeccionar=options.value("inspeccionar",false);
  const auto selected=options.value("seleccion",json(nullptr)),changes=options.value("cambios",json::object());
  if(!selected.is_null()&&!selected.is_array())throw std::runtime_error("La selección no es válida.");
  if(!changes.is_object())throw std::runtime_error("Los cambios no son válidos.");
  const bool noop=selected.is_array()&&selected.empty()&&changes.empty();
  const bool heicAPng = !inspeccionar && !noop && options.value("heic_a_png", false);
  // Los bloques de imagen GIF se copian literalmente, incluyendo todos los frames.
  if(raw.size()>=13&&std::string(raw.begin(),raw.begin()+3)=="GIF") {
   if(!changes.empty())throw std::runtime_error("Los datos de GIF no son editables.");
   size_t pos=13+((raw[10]&128)?3ULL*(1ULL<<((raw[10]&7)+1)):0);
   if(pos>raw.size())throw std::runtime_error("El GIF está dañado.");
   std::vector<unsigned char> output(raw.begin(),raw.begin()+pos);json report={{"campos",json::array()},{"ubicacion",false},{"mime","image/gif"}};
   bool comentario=false,xmp=false,fin=false;
   auto bloques=[&](){while(true){if(pos>=raw.size())throw std::runtime_error("El GIF está truncado.");size_t n=raw[pos++];if(!n)break;if(n>raw.size()-pos)throw std::runtime_error("El GIF está truncado.");pos+=n;}};
   while(pos<raw.size()) {
    const size_t start=pos;unsigned char tipo=raw[pos++];bool quitar=false;
    if(tipo==0x3b){output.insert(output.end(),raw.begin()+start,raw.end());fin=true;break;}
    if(tipo==0x21) {
     if(pos>=raw.size())throw std::runtime_error("El GIF está truncado.");auto etiqueta=raw[pos++];
     if(etiqueta==0xfe){comentario=true;quitar=elegido(options,"comentario");}
     if(etiqueta==0xff&&pos+12<=raw.size()&&raw[pos]==11&&std::string(raw.begin()+pos+1,raw.begin()+pos+12)=="XMP DataXMP"){xmp=true;quitar=elegido(options,"xmp");}
     bloques();
    }else if(tipo==0x2c) {
     if(pos+9>raw.size())throw std::runtime_error("El GIF está truncado.");auto packed=raw[pos+8];pos+=9;
     if(packed&128)pos+=3ULL*(1ULL<<((packed&7)+1));
     if(pos>=raw.size())throw std::runtime_error("El GIF está truncado.");pos++;bloques();
    }else throw std::runtime_error("El GIF está dañado.");
    if(!quitar||noop||inspeccionar)output.insert(output.end(),raw.begin()+start,raw.begin()+pos);
   }
   if(!fin)throw std::runtime_error("El GIF está truncado.");
   if(comentario)report["campos"].push_back(bloque("comentario","Comentario","un bloque incrustado en el archivo"));
   if(xmp)report["campos"].push_back(bloque("xmp","Metadatos XMP","un bloque incrustado en el archivo"));
   if(!inspeccionar)escribir(argv[2],output);informe(argv[4],report);return 0;
  }
  // ICO puede contener varios PNG y DIB. Se conservan todas las entradas.
  if(raw.size()>=6&&raw[0]==0&&raw[1]==0&&raw[2]==1&&raw[3]==0) {
   size_t count=raw[4]+256U*raw[5];if(count==0||count>256||6+16*count>raw.size())throw std::runtime_error("El icono está dañado.");
   auto u32=[&](size_t p){return uint32_t(raw[p])|(uint32_t(raw[p+1])<<8)|(uint32_t(raw[p+2])<<16)|(uint32_t(raw[p+3])<<24);};
   std::vector<unsigned char> output(raw.begin(),raw.begin()+6+16*count);json report={{"campos",json::array()},{"ubicacion",false},{"mime","image/x-icon"}};std::set<std::string> keys;
   bool hayPng = false;
   for(size_t i=0;i<count;i++) {
    size_t entry=6+i*16,len=u32(entry+8),offset=u32(entry+12);
    if(offset<6+16*count||offset>raw.size()||len>raw.size()-offset)throw std::runtime_error("El icono está dañado.");
    std::vector<unsigned char> part(raw.begin()+offset,raw.begin()+offset+len);
    if(part.size()>=8&&part[0]==137&&part[1]==80&&part[2]==78&&part[3]==71) {
     hayPng = true;
     std::string in=std::string(argv[2])+"-ico-"+std::to_string(i)+".png",out=in+".out",meta=in+".json";escribir(in,part);
     char* args[]={argv[0],in.data(),out.data(),argv[3],meta.data()};
     if(main(5,args)!=0)throw std::runtime_error("No se pueden procesar los metadatos del icono.");
     json child;std::ifstream m(meta);m>>child;
     if(child.value("ubicacion",false))report["ubicacion"]=true;
     for(const auto& campo:child["campos"])if(keys.insert(campo["clave"].get<std::string>()).second)report["campos"].push_back(campo);
     if(!inspeccionar)part=leer(out);
     std::remove(in.c_str());std::remove(out.c_str());std::remove(meta.c_str());
    }
    uint32_t start=static_cast<uint32_t>(output.size()),size=static_cast<uint32_t>(part.size());
    for(int b=0;b<4;b++){output[entry+8+b]=(size>>(8*b))&255;output[entry+12+b]=(start>>(8*b))&255;}
    output.insert(output.end(),part.begin(),part.end());
   }
   if (!hayPng && !changes.empty()) throw std::runtime_error("El icono no contiene variantes PNG con EXIF editable.");
   if(!inspeccionar)escribir(argv[2],noop?raw:output);informe(argv[4],report);return 0;
  }
  const bool esAvif = avif::reconoce(raw);
  Exiv2::XmpParser::initialize();
  Exiv2::Image::UniquePtr image;
  Exiv2::ExifData exif;
  bool xmpAvif = false;
  if (esAvif) {
   const auto metadatos = avif::inspeccionar(raw);
   if (!metadatos.exif.empty())
    leerExifAvif({reinterpret_cast<const char*>(metadatos.exif.data()), metadatos.exif.size()}, exif);
   xmpAvif = metadatos.xmp;
  } else {
   image = Exiv2::ImageFactory::open(argv[1]);
   if (!image) throw std::runtime_error("No se puede leer la imagen.");
   image->readMetadata();
   exif = image->exifData();
  }
  const std::string vacio;
  const auto& paqueteXmp = image ? std::as_const(*image).xmpPacket() : vacio;
  json report={{"campos",json::array()},{"ubicacion",false},{"mime",esAvif ? "image/avif" : image->mimeType()}};
  std::set<uint16_t> mostradas;int otros=0;
  for(const auto& datum:exif) {
   auto tag=datum.tag();
   if(datum.groupName()=="GPSInfo"){report["ubicacion"]=true;continue;}
   auto known=etiquetas.find(tag);
   if(esEstructura(datum))continue;
   if(!etiquetaEditable(datum)){otros++;continue;}
   if(!mostradas.insert(tag).second)continue;
   auto text=datum.toString();if(text.size()>1024*1024)throw std::runtime_error("El metadato es demasiado grande.");
   report["campos"].push_back({{"clave","exif:"+std::to_string(tag)},{"etiqueta",known->second},{"texto",text},{"valor",text},{"editable",true}});
  }
  if(report["ubicacion"].get<bool>())report["campos"].push_back(bloque("gps","Ubicación",coordenadasGps(exif)));
  if(otros)report["campos"].push_back(bloque("exif:otros","Otros datos de la cámara",std::to_string(otros)+" campos técnicos (exposición, resolución…)"));
  if (xmpAvif || (image && (!image->xmpData().empty() || !paqueteXmp.empty())))
   report["campos"].push_back(bloque("xmp", "Metadatos XMP", "un bloque incrustado en el archivo"));
  if(image && !image->iptcData().empty())report["campos"].push_back(bloque("iptc","Datos IPTC (pies de foto, autoría)","un bloque incrustado en el archivo"));
  if(image && !image->comment().empty())report["campos"].push_back(bloque("comentario","Comentario",image->comment()));
  if(!inspeccionar) {
   if(noop||(image&&changes.empty()&&(image->mimeType()=="image/x-ms-bmp"||image->mimeType()=="image/bmp"))){escribir(argv[2],raw);informe(argv[4],report);return 0;}
   std::set<std::string> borrar;
   if(selected.is_array())for(const auto& v:selected){if(!v.is_string())throw std::runtime_error("La selección no es válida.");borrar.insert(v.get<std::string>());}
   bool todo=selected.is_null();
   if (esAvif) {
    const bool tocarExif = todo || !changes.empty() || borrar.count("gps") ||
      std::any_of(borrar.begin(), borrar.end(), [](const auto& clave) { return clave.rfind("exif:", 0) == 0; });
    avif::EditarExif editar;
    if (tocarExif) editar = [&](std::string_view datos) { return editarExifAvif(datos, todo, borrar, changes); };
    avif::editar(raw, editar, todo || borrar.count("xmp"), !changes.empty());
    escribir(argv[2], raw);
    informe(argv[4], report);
    return 0;
   }
   editarExif(exif, todo, borrar, changes, heicAPng);
   if (!heicAPng) {
    std::ifstream in(argv[1], std::ios::binary);
    std::ofstream out(argv[2], std::ios::binary);
    out << in.rdbuf();
    if (!out) throw std::runtime_error("No se puede guardar la imagen.");
   }
   auto output=Exiv2::ImageFactory::open(argv[2]);output->readMetadata();output->setExifData(exif);
   if (todo || borrar.count("xmp")) { output->clearXmpData(); output->clearXmpPacket(); }
   else if (!paqueteXmp.empty()) {
    if (heicAPng) output->setXmpPacket(paqueteXmp);
    output->writeXmpFromPacket(true);
   } else if (heicAPng) output->setXmpData(image->xmpData());
   if (todo || borrar.count("iptc")) output->clearIptcData();
   else if (heicAPng) output->setIptcData(image->iptcData());
   if (todo || borrar.count("comentario")) output->clearComment();
   else if (heicAPng) output->setComment(image->comment());
   output->writeMetadata();
   report["mime"] = output->mimeType();
  }
  std::ofstream out(argv[4]);out<<report.dump(-1,' ',false,json::error_handler_t::replace);if(!out)throw std::runtime_error("No se puede escribir el informe.");
  Exiv2::XmpParser::terminate();return 0;
 }catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
}
