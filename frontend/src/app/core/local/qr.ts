import QRCode from 'qrcode';
import type { OpcionesMotor, ResultadoMotor } from './tipos';
import { ErrorMotor } from './tipos';

const MAXIMO_CONTENIDO = 1200;
const NIVELES = { baja: 'L', media: 'M', alta: 'Q', maxima: 'H' } as const;
const escaparWifi = (valor: string) => valor.replace(/([\\;,:"])/g, '\\$1');
const escaparVCard = (valor: string) => valor.replace(/([\\;,])/g, '\\$1').replace(/\n/g, '\\n');
const urlencode = (valor: string) => encodeURIComponent(valor).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function campo(o: OpcionesMotor, clave: string, mensaje = '', maximo = 200): string {
  const valor = String(o[clave] || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').trim();
  if (!valor && mensaje) throw new ErrorMotor(400, mensaje);
  if ([...valor].length > maximo) throw new ErrorMotor(400, `«${clave}» no puede pasar de ${maximo} caracteres.`);
  return valor;
}

export function contenidoQr(o: OpcionesMotor): string {
  switch (o['tipo'] ?? 'texto') {
    case 'texto': return campo(o, 'texto', 'Escribe el texto o el enlace.', MAXIMO_CONTENIDO);
    case 'telefono': return `tel:${campo(o, 'telefono', 'Escribe el número de teléfono.')}`;
    case 'wifi': {
      const red = campo(o, 'red', 'Escribe el nombre de la red wifi.');
      const seguridad = o['seguridad'] ?? 'WPA', oculta = o['oculta'] ?? false;
      if (!['WPA', 'WEP', 'nopass'].includes(String(seguridad))) throw new ErrorMotor(400, 'La seguridad wifi no es válida.');
      if (typeof oculta !== 'boolean') throw new ErrorMotor(400, 'El valor de «oculta» debe ser verdadero o falso.');
      const clave = campo(o, 'clave', seguridad === 'nopass' ? '' : 'Escribe la contraseña de la red, o elige «sin contraseña».');
      const partes = [`S:${escaparWifi(red)}`, `T:${seguridad}`];
      if (seguridad !== 'nopass') partes.push(`P:${escaparWifi(clave)}`);
      if (oculta) partes.push('H:true');
      return `WIFI:${partes.join(';')};;`;
    }
    case 'correo': {
      const direccion = campo(o, 'correo', 'Escribe la dirección de correo.');
      const asunto = campo(o, 'asunto'), mensaje = campo(o, 'mensaje', '', MAXIMO_CONTENIDO);
      const extras = [];
      if (asunto) extras.push(`subject=${urlencode(asunto)}`);
      if (mensaje) extras.push(`body=${urlencode(mensaje)}`);
      return `mailto:${direccion}${extras.length ? '?' + extras.join('&') : ''}`;
    }
    case 'contacto': {
      const nombre = escaparVCard(campo(o, 'nombre', 'Escribe el nombre del contacto.'));
      const lineas = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${nombre}`, `N:${nombre};;;;`];
      for (const [clave, etiqueta] of [['organizacion', 'ORG'], ['telefono', 'TEL'], ['correo', 'EMAIL'], ['web', 'URL']]) {
        const valor = campo(o, clave);
        if (valor) lineas.push(`${etiqueta}:${etiqueta === 'URL' ? valor.replace(/\n/g, '%0A') : escaparVCard(valor)}`);
      }
      return [...lineas, 'END:VCARD'].join('\n');
    }
    default: throw new ErrorMotor(400, 'El tipo de QR no es válido.');
  }
}

export async function generarQr(o: OpcionesMotor): Promise<ResultadoMotor> {
  const texto = contenidoQr(o);
  if ([...texto].length > MAXIMO_CONTENIDO) throw new ErrorMotor(400, `El contenido pasa de ${MAXIMO_CONTENIDO} caracteres.`);
  const formato = o['formato'] ?? 'png';
  if (formato !== 'png' && formato !== 'svg') throw new ErrorMotor(400, 'El formato del QR no es válido.');
  const pedida = String(o['correccion'] ?? 'media');
  if (!Object.hasOwn(NIVELES, pedida)) throw new ErrorMotor(400, 'La corrección del QR no es válida.');
  const valor = Number(o['escala'] ?? 10);
  if (!Number.isFinite(valor)) throw new ErrorMotor(400, 'La escala debe ser un número.');
  const escala = Math.max(4, Math.min(20, Math.trunc(valor)));
  let codigo: ReturnType<typeof QRCode.create>;
  try { codigo = QRCode.create(texto, { errorCorrectionLevel: NIVELES[pedida as keyof typeof NIVELES] }); }
  catch { throw new ErrorMotor(422, 'El contenido no cabe con este nivel de corrección.'); }
  const lado = (codigo.modules.size + 8) * escala;
  const cuadrados: [number, number][] = [];
  for (let y = 0; y < codigo.modules.size; y++) for (let x = 0; x < codigo.modules.size; x++) {
    if (codigo.modules.get(y, x)) cuadrados.push([(x + 4) * escala, (y + 4) * escala]);
  }
  let blob: Blob;
  const svg = formato === 'svg';
  if (svg) {
    blob = new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="${lado}" height="${lado}" viewBox="0 0 ${lado} ${lado}"><rect width="100%" height="100%" fill="white"/><g fill="black">`,
      ...cuadrados.map(([x, y]) => `<rect x="${x}" y="${y}" width="${escala}" height="${escala}"/>`), '</g></svg>'], { type: 'image/svg+xml' });
  } else {
    const canvas = new OffscreenCanvas(lado, lado), ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, lado, lado);
    ctx.fillStyle = '#000'; cuadrados.forEach(([x, y]) => ctx.fillRect(x, y, escala, escala));
    blob = await canvas.convertToBlob({ type: 'image/png' });
  }
  return { archivos: [{ name: `codigo-qr.${svg ? 'svg' : 'png'}`, blob }] };
}
