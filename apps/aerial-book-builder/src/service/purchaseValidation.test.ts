import { describe, expect, it } from 'vitest';
import {
  correctionReason,
  initialReceiptQuantity,
  receiptProblem,
  sellerProblem,
} from './purchaseValidation';

describe('receiving checks', () => {
  const line = { stock_unit: 'EA', purchase_unit: 'BX', units_per_purchase: '6' };
  it('requires an explicit correction smaller than the untouched original quantity', () => {
    expect(initialReceiptQuantity('correct_receipt', '6')).toBe('');
    expect(initialReceiptQuantity('accept_receipt', '6')).toBe('6');
    for (const value of ['', '0', '6', '9'])
      expect(receiptProblem('correct_receipt', value, '6', line)).toMatch(/less than 6 EA/);
    expect(receiptProblem('correct_receipt', '3', '6', line)).toBeNull();
    expect(correctionReason('hold_processed')).toMatch(/processed/);
    expect(correctionReason('later_receipt')).toMatch(/newer/);
    expect(correctionReason('minimum_quantity')).toMatch(/smallest/);
    expect(correctionReason(undefined)).toBeNull();
  });
  it('keeps receipt and debit quantities exact and permits releasing one item from a six-pack', () => {
    for (const action of ['receive_po', 'correct_receipt', 'reject_receipt'] as const) {
      expect(receiptProblem(action, '1', '6', line)).toContain('BX');
      expect(receiptProblem(action, '0.006', '6', line)).toBeNull();
      expect(receiptProblem(action, '0.0061', '6', line)).toContain('EA');
    }
    expect(receiptProblem('accept_receipt', '1', '6', line)).toBeNull();
    expect(receiptProblem('accept_receipt', '6', '6', line)).toBeNull();
    expect(receiptProblem('accept_receipt', '7', '6', line)).toContain('6 EA');
  });
});

describe('supplier review', () => {
  const line = {
    part_number: '001',
    stock_unit: 'EA',
    purchase_unit: 'BX',
    units_per_purchase: '12',
    catalog: {
      generation_id: '1'.repeat(64),
      purchase_unit: 'BX',
      stock_per_purchase_unit: '12.0',
    },
  };
  it('explains why manual quotes are draft-only without hiding the draft', () => {
    expect(sellerProblem('Manual:Shop', [line])).toContain('draft');
    expect(sellerProblem('V1', [line])).toBeNull();
  });
  it('names the part and source conversion when a quote disagrees with its current catalog', () => {
    expect(sellerProblem('V1', [{ ...line, units_per_purchase: '6' }])).toContain('12.0 EA');
    expect(sellerProblem('V1', [{ ...line, purchase_unit: 'CT' }])).toContain('BX');
    expect(
      sellerProblem('V1', [
        { ...line, catalog: { ...line.catalog, stock_per_purchase_unit: null } },
      ]),
    ).toContain('001');
  });
});
