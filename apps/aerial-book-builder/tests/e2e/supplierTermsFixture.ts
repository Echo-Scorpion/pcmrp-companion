import type { Page } from '@playwright/test';
import type { SupplierOption, SupplierTerms } from '../../src/service/purchasingSupplierLookup';

export const firstSupplier: SupplierOption = {
  supplier_id: 'V1',
  name: 'First Supply',
  vendor_part_number: 'B-201',
  selectable: true,
  review_reason: null,
  source_status: 'APP',
  payment_terms: 'Net 30',
  currency: 'USD',
  price_breaks: [
    { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '1.2345' },
    { minimum_purchase: '2', minimum_stock: '24', price_per_stock_unit: '1.05' },
  ],
  lead_time_days: '8',
  price_date: '2026-12-01',
  ship_to_address: null,
};

export function catalog(partno: string): SupplierTerms {
  return {
    partno,
    captured_at: new Date().toISOString(),
    stale: false,
    status: 'available',
    stock_unit: 'EA',
    purchase_unit: 'BOX',
    stock_per_purchase_unit: '12',
    pack_size_stock: '12',
    options: [
      firstSupplier,
      {
        ...firstSupplier,
        supplier_id: 'V2',
        name: 'Second Supply',
        lead_time_days: null,
        currency: null,
        review_reason: 'Conflicting supplier records for this part.',
        selectable: false,
        price_breaks: [],
        source_status: null,
      },
      {
        ...firstSupplier,
        supplier_id: 'V3',
        name: 'Third Supply',
        currency: null,
        source_status: null,
        lead_time_days: '1',
        price_breaks: [
          { minimum_purchase: '0', minimum_stock: '0', price_per_stock_unit: '0.875' },
        ],
      },
    ],
  };
}

export async function loadCatalog(page: Page, terms: SupplierTerms) {
  await page.evaluate((terms) => {
    (window.__supplierCatalog ??= {})[terms.partno] = terms;
  }, terms);
}
