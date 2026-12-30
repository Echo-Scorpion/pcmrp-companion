import { expect, it } from 'vitest';
import { quantityAttributes } from './quantityAttributes';

it('distinguishes negative stock from a positive requirement in every table', () => {
  expect(quantityAttributes(-2)).toEqual({ 'data-negative': true });
  expect(quantityAttributes(-0.095)).toEqual({ 'data-negative': true });
  expect(quantityAttributes(0.095, 'needed')).toEqual({ 'data-short': true });
  expect(quantityAttributes(1)).toBeUndefined();
  for (const amount of [0, null, undefined]) {
    expect(quantityAttributes(amount)).toBeUndefined();
    expect(quantityAttributes(amount, 'needed')).toBeUndefined();
  }
});
