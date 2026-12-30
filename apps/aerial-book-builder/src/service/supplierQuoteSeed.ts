import { createContext } from 'react';
import type { InventoryRow, QuoteSupplier } from './generated/types.gen';

export type SupplierQuotePart = {
  part: string;
  description?: string | null;
  quantity?: string;
  unit?: string;
  fromMrp?: boolean;
  planningHint?: string;
};

export type SupplierQuoteSeed = SupplierQuotePart & {
  request: number;
  additionalParts?: SupplierQuotePart[];
  suggestSuppliers?: boolean;
  supplierId?: string;
  supplierName?: string;
};

export const SupplierQuoteNavigation = createContext<
  ((seed: Omit<SupplierQuoteSeed, 'request'>) => void) | null
>(null);

export function quoteDecimal(input: string, positive = false): string | null {
  const value = input
    .trim()
    .replace(/^\.(?=\d)/, '0.')
    .replace(/^0+(?=\d)/, '')
    .replace(/^(\d+)\.$/, '$1');
  if (!/^(0|[1-9]\d{0,11})(\.\d{1,6})?$/.test(value) || (positive && !/[1-9]/.test(value)))
    return null;
  return value;
}

export function quoteSeedFromRow(
  row: Pick<InventoryRow, 'partno' | 'descript' | 'purchase_sizing'> & { to_make?: number },
) {
  // The plan supplies the stock requirement. Each supplier can offer its own pack.
  const shortage = row.to_make != null && Number.isFinite(row.to_make) && row.to_make > 0;
  const sizing = row.purchase_sizing;
  const planningHint =
    shortage &&
    sizing?.status === 'sized' &&
    sizing.stock_unit &&
    sizing.purchase_unit &&
    sizing.purchase_quantity != null &&
    sizing.purchase_quantity > 0 &&
    sizing.rounded_stock_quantity != null &&
    sizing.rounded_stock_quantity >= row.to_make!
      ? `At selection · ${row.to_make} ${sizing.stock_unit} short · Suggested buy ${sizing.purchase_quantity} ${sizing.purchase_unit} (${sizing.rounded_stock_quantity} ${sizing.stock_unit})`
      : undefined;
  return {
    part: row.partno,
    description: row.descript,
    quantity: shortage ? String(row.to_make) : undefined,
    fromMrp: shortage,
    planningHint,
    unit: row.purchase_sizing?.stock_unit ?? undefined,
  };
}

export function quoteSupplierLabel(supplier: QuoteSupplier, suppliers: QuoteSupplier[]) {
  const sameName = suppliers.some(
    (other) =>
      other.supplier_id !== supplier.supplier_id &&
      other.name.toUpperCase() === supplier.name.toUpperCase(),
  );
  if (!sameName) return supplier.name;
  const id = supplier.supplier_id.startsWith('manual:') ? 'manually entered' : supplier.supplier_id;
  return `${supplier.name} (${id})`;
}
