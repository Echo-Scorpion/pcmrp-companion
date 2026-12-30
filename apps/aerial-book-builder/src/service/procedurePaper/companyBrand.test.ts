import { expect, it } from 'vitest';
import { newProcedure } from '../procedureWork';
import { applyBrand, checkedPolicy, normalizedBrand, sameBrand } from './companyBrand';

it('keeps installed, intentionally hidden and custom company marks distinct', () => {
  expect(sameBrand(null, {})).toBe(false);
  expect(sameBrand({}, { name: null })).toBe(true);
  expect(normalizedBrand({ name: '  Workshop  ' })).toEqual({ name: 'Workshop' });
  const draft = newProcedure({});
  expect(applyBrand(draft, null)).toBe(draft);
  const copy = applyBrand(draft, { name: 'Workshop' });
  expect(copy.paper?.brand).toEqual({ name: 'Workshop' });
  const hidden = applyBrand({ ...copy, paper: { ...copy.paper, cover: true } }, {});
  expect(hidden.paper).toMatchObject({ cover: true, brand: {} });
  expect(copy.paper?.brand?.name).toBe('Workshop');
  expect(draft.paper).toBeUndefined();
});

it('rejects ambiguous, invalid and unbounded company marks on signed responses', () => {
  for (const available of [true, false])
    expect(checkedPolicy({ available, revision: '0', brand: null })).toEqual({
      available,
      revision: '0',
      brand: null,
    });
  const policy = { available: true, revision: '1', brand: { name: 'Sample' } };
  expect(checkedPolicy(policy)).toEqual(policy);
  for (const extra of [
    { available: false },
    { revision: 'x' },
    { brand: undefined },
    { brand: { name: 'a'.repeat(49) } },
    { brand: { logo: { mime: 'image/png', data: 'file:///x', alt: 'Sample' } } },
    { brand: { url: 'invalid' } },
  ]) {
    expect(() => checkedPolicy({ ...policy, ...extra })).toThrow();
  }
});
