import { expect, test } from 'vitest';
import { estimateCatalogPrice } from './inventoryPriceEstimate';

const units = {
  stock_unit: 'EA',
  purchase_unit: 'PACK',
  stock_per_purchase_unit: '10',
  pack_size_stock: '10',
  stale: false,
};
const supplier = {
  selectable: true,
  review_reason: null,
  price_breaks: [
    { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '2.25' },
    { minimum_purchase: '2', minimum_stock: '20', price_per_stock_unit: '1.05' },
    { minimum_purchase: '3', minimum_stock: '30', price_per_stock_unit: '0.95' },
  ],
};

test('price a stock quantity at the threshold reached by whole packs and show the next break', () => {
  expect(estimateCatalogPrice('17', units, supplier)).toEqual({
    ordered: '20',
    packs: '2',
    surplus: '3',
    price: '1.05',
    subtotal: '21',
    threshold: '2',
    next: '3',
    nextStock: '30',
  });
  expect(estimateCatalogPrice('20.000001', units, supplier)).toMatchObject({
    ordered: '30',
    packs: '3',
    surplus: '9.999999',
    subtotal: '28.5',
    next: null,
  });
});

test('a unit conversion alone never forces a whole package and a missing base rate stays unknown', () => {
  expect(
    estimateCatalogPrice(
      '7',
      {
        ...units,
        purchase_unit: 'YD',
        stock_unit: 'FT',
        stock_per_purchase_unit: '3',
        pack_size_stock: null,
      },
      {
        ...supplier,
        price_breaks: supplier.price_breaks.slice(0, 1),
      },
    ),
  ).toMatchObject({ ordered: '7', packs: null, subtotal: '15.75' });
  expect(
    estimateCatalogPrice('5', units, { ...supplier, price_breaks: supplier.price_breaks.slice(1) }),
  ).toMatchObject({ price: null, subtotal: null, next: '2', nextStock: '20' });
});

test('do not quote a subtotal against ambiguous or stale catalog data', () => {
  for (const change of [
    { stock_per_purchase_unit: '0' },
    { purchase_unit: null },
    { stock_unit: '' },
    { pack_size_stock: '11' },
    { stale: true },
    { stock_per_purchase_unit: null },
  ])
    expect(estimateCatalogPrice('17', { ...units, ...change }, supplier)).toBeNull();
  for (const change of [
    { selectable: false },
    { review_reason: 'unverified' },
    { price_breaks: [] },
    { price_breaks: [...supplier.price_breaks].reverse() },
    { price_breaks: [{ minimum_purchase: '2', minimum_stock: '19', price_per_stock_unit: '9' }] },
    { price_breaks: [{ minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '0' }] },
  ])
    expect(estimateCatalogPrice('17', units, { ...supplier, ...change })).toBeNull();
  for (const input of ['0', '-1', '1e3', ''])
    expect(estimateCatalogPrice(input, units, supplier)).toBeNull();
});
