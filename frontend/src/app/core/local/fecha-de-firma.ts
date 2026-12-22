/** La hora que se lee en el sello: la del teléfono, con su diferencia con UTC. */
export function fechaDeFirma(fecha: Date): string {
  const dos = (n: number) => String(n).padStart(2, '0');
  const minutos = -fecha.getTimezoneOffset(), zona = Math.abs(minutos);
  return `${dos(fecha.getDate())}/${dos(fecha.getMonth() + 1)}/${fecha.getFullYear()} `
    + `${dos(fecha.getHours())}:${dos(fecha.getMinutes())}:${dos(fecha.getSeconds())} `
    + `UTC${minutos < 0 ? '-' : '+'}${dos(Math.floor(zona / 60))}:${dos(zona % 60)}`;
}
