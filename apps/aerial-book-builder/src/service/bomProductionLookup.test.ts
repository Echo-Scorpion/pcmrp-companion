import { expect, test } from 'vitest';
import { lookupFields, productionLookup } from './bomProductionLookup';

test('production lookup keeps full Work Order and preparation identities distinct', () => {
  const parse = (v: string) => lookupFields(productionLookup(v).id);
  expect(parse('  ')).toEqual({});
  expect(parse(' wo-0123456789abcdEF ')).toEqual({ release_id: 'WO-0123456789ABCDEF' });
  const matched = { preparation_id: '1122334455667788aabbccddeeff0011' };
  expect(parse('11223344-5566-7788-aabb-ccddeeff0011')).toEqual(matched);
  expect(parse('1122334455667788AABBCCDDEEFF0011')).toEqual(matched);
  for (const value of ['WO-789', '11223344', 'work-order.pdf', '-1122334455667788AABBCCDDEEFF0011'])
    expect(productionLookup(value).invalid).toBe(true);
});
