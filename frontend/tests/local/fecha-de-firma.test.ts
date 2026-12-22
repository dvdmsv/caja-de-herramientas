import { expect, it } from 'vitest';
import { fechaDeFirma } from '../../src/app/core/local/fecha-de-firma';

const con = (desfase: number) => Object.assign(new Date(2026, 11, 2, 1, 8, 4), { getTimezoneOffset: () => desfase });

it.each([[-60, 'UTC+01:00'], [0, 'UTC+00:00'], [210, 'UTC-03:30']])('el sello lleva la hora local y su diferencia (%i)', (desfase, zona) => {
  expect(fechaDeFirma(con(desfase))).toBe(`02/12/2026 01:08:04 ${zona}`);
});
