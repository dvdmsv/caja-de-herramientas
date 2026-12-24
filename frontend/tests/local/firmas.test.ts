import { expect, test } from 'vitest';
import { firmasDe } from '../../src/app/core/local/firmas';

test('admite una firma suelta o una lista de una o dos, como el servidor', () => {
  const suelta = { firma_id: 'a', x: .3 };
  expect(firmasDe(suelta)).toEqual([suelta]);
  expect(firmasDe({ firmas: [suelta, suelta] })).toHaveLength(2);
  for (const firmas of [[], [suelta, suelta, suelta], null, 'a', {}, [suelta, null], [suelta, 'a'], [[]]]) {
    expect(() => firmasDe({ firmas }), JSON.stringify(firmas)).toThrow(expect.objectContaining({ estado: 400 }));
  }
});
