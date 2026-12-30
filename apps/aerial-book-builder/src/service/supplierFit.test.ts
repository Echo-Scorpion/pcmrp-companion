import { describe, expect, it } from 'vitest';
import { activeOffer, quotedMinimum, supplierFit } from './supplierFit';
import type { InventoryRow, QuoteReply, RequestedQuoteLine } from './generated/types.gen';
import type { SupplierTerms } from './purchasingSupplierLookup';

const row = {
  partno: 'SEAL',
  to_make: 7,
  purchase_sizing: {
    status: 'sized',
    stock_unit: 'EA',
    purchase_unit: 'BOX',
    purchase_quantity: 1,
    stock_per_purchase_unit: 12,
    rounded_stock_quantity: 12,
  },
} as InventoryRow;
const terms: SupplierTerms = {
  status: 'available',
  stale: false,
  captured_at: '2026-12-21',
  partno: 'SEAL',
  stock_unit: 'EA',
  purchase_unit: 'BOX',
  stock_per_purchase_unit: '12',
  pack_size_stock: '12',
  options: [],
};
const listed = {
  supplier_id: 'V1',
  name: 'Supply',
  selectable: true,
  review_reason: null,
  source_status: null,
  lead_time_days: null,
  vendor_part_number: null,
  payment_terms: null,
  currency: null,
  ship_to_address: null,
  price_date: null,
  price_breaks: [
    { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '2' },
    { minimum_purchase: '2', minimum_stock: '24', price_per_stock_unit: '1' },
  ],
};

describe('Catalog fit for the planned pack', () => {
  it('distinguishes a declined request or open counter from an eligible reply for the same part', () => {
    const suppliers = [{ supplier_id: 'V1', name: 'Supply' }];
    const offer = {
      part_number: 'SEAL',
      supplier_id: 'V1',
      revision: '2',
      price_basis: 'pack',
      units_per_pack: '12',
      minimum_units: '1',
    } as QuoteReply;
    const decline = {
      part_number: 'SEAL',
      supplier_id: 'V1',
      kind: 'decline' as const,
      reply_revision: null,
    };
    expect(activeOffer({ suppliers, replies: [], activities: [decline] }, 'SEAL', 'V1')).toEqual({
      message: 'Supplier declined',
    });
    expect(
      activeOffer({ suppliers, replies: [offer], activities: [decline] }, 'SEAL', 'V1'),
    ).toEqual({ message: 'Supplier declined' });
    expect(
      activeOffer(
        { suppliers, replies: [], activities: [{ ...decline, part_number: 'SEAL-2' }] },
        'SEAL',
        'V1',
      ).message,
    ).toBe('Awaiting reply');
    expect(
      activeOffer(
        { suppliers, replies: [offer], activities: [{ ...decline, supplier_id: 'V2' }] },
        'SEAL',
        'V1',
      ).reply,
    ).toBe(offer);
    expect(
      activeOffer(
        {
          suppliers,
          replies: [offer],
          activities: [{ ...decline, kind: 'counter', reply_revision: '2' }],
        },
        'SEAL',
        'V1',
      ).message,
    ).toContain('Counteroffer');
    expect(activeOffer({ suppliers, replies: [offer] }, 'SEAL', 'V1').reply).toBe(offer);
    const line = { part_number: 'SEAL', stock_unit: 'EA', quantity: '7' } as RequestedQuoteLine;
    expect(
      quotedMinimum(
        row,
        terms,
        listed,
        line,
        { ...offer, award_block: 'specification' },
        '2026-10-20',
      ),
    ).toContain('Specification changed');
  });
  it('distinguishes an actual quoted minimum from a catalog price break and checks the exact pack', () => {
    const line = { part_number: 'SEAL', stock_unit: 'EA', quantity: '7' } as RequestedQuoteLine;
    const reply = {
      part_number: 'SEAL',
      supplier_id: 'V1',
      price_basis: 'pack',
      units_per_pack: '12',
      minimum_units: '2',
      valid_until: '2026-10-20',
    } as QuoteReply;
    const check = (change: Partial<QuoteReply>) =>
      quotedMinimum(row, terms, listed, line, { ...reply, ...change }, '2026-10-20');
    expect(check({})).toContain('Below minimum');
    expect(check({ minimum_units: '1' })).toContain('Meets minimum');
    expect(check({ minimum_units: '12', price_basis: 'unit', units_per_pack: '1' })).toContain(
      'Meets minimum',
    );
    expect(check({ minimum_units: null })).toContain('No minimum');
    expect(check({ units_per_pack: '10' })).toContain('pack conversion');
    expect(check({ valid_until: '2026-10-19' })).toContain('Expired');
    expect(check({ part_number: 'SEAL-2' })).toContain('identity');
    expect(check({ supplier_id: 'V5' })).toContain('identity');
  });
  it('checks the sized quantity and treats price breaks as thresholds, never minimum orders', () => {
    expect(supplierFit(row, terms, listed)).toMatchObject({ match: true, threshold: '0' });
    const higher = { ...listed, price_breaks: listed.price_breaks.slice(1) };
    expect(supplierFit(row, terms, higher)).toMatchObject({
      match: false,
      reason: expect.stringContaining('starts at 2 BOX'),
    });
    const two = {
      ...row,
      purchase_sizing: {
        ...row.purchase_sizing!,
        rounded_stock_quantity: 24,
        purchase_quantity: 2,
      },
    };
    expect(supplierFit(two, terms, higher)).toMatchObject({ match: true, threshold: '2' });
  });
  it('separates unverified conversion, conflicting catalog, obsolete choice and changed terms', () => {
    for (const patch of [
      { stock_per_purchase_unit: null },
      { pack_size_stock: '11' },
      { stock_unit: 'M' },
      { partno: 'OTHER' },
      { stale: true },
    ]) {
      expect(supplierFit(row, { ...terms, ...patch }, listed).match).toBe(false);
    }
    expect(
      supplierFit(row, terms, { ...listed, selectable: false, review_reason: 'Discontinued' }),
    ).toMatchObject({ match: false, reason: 'Discontinued' });
    expect(supplierFit(row, terms, listed, true)).toMatchObject({
      match: false,
      reason: expect.stringContaining('changed'),
    });
    expect(
      supplierFit(row, terms, {
        ...listed,
        price_breaks: [
          ...listed.price_breaks,
          { minimum_purchase: '3', minimum_stock: '7', price_per_stock_unit: '2' },
        ],
      }).match,
    ).toBe(false);
  });
  it('does not qualify a remembered option without an active purchase quantity', () => {
    expect(supplierFit(undefined, terms, listed).match).toBe(false);
    expect(supplierFit({ ...row, to_make: 0 }, terms, listed).match).toBe(false);
    expect(
      supplierFit(
        { ...row, purchase_sizing: { ...row.purchase_sizing!, status: 'unknown_pack' } },
        terms,
        listed,
      ).match,
    ).toBe(false);
  });
});
