import { record } from '../lib/remoteProtocol';
import type { ServiceContext } from './generated/types.gen';
import type { SupplierOption, SupplierTerms } from './purchasingSupplierLookup';

export type SupplierChoice = { id: string; fingerprint: string };

export function supplierChoiceKey(context: ServiceContext, part: string) {
  return `pcmrp-service:v1:${context.instance_id}:${context.actor_sid}:supplier-choice:${encodeURIComponent(part)}`;
}

export function readSupplierChoice(key: string): SupplierChoice | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      record(parsed) &&
      typeof parsed.id === 'string' &&
      typeof parsed.fingerprint === 'string' &&
      /^[0-9a-f]{64}$/.test(parsed.fingerprint)
    )
      return { id: parsed.id, fingerprint: parsed.fingerprint };
  } catch {
    // A fresh selection can replace an unreadable local preference.
  }
  return null;
}

/** Remember which terms the buyer reviewed without copying supplier prices to WebView storage. */
export async function supplierFingerprint(terms: SupplierTerms, option: SupplierOption) {
  const fields = [
    option.supplier_id,
    option.name,
    option.vendor_part_number,
    option.selectable,
    option.review_reason,
    option.source_status,
    option.payment_terms,
    option.currency,
    option.price_breaks.map((price) => [
      price.minimum_purchase,
      price.minimum_stock,
      price.price_per_stock_unit,
    ]),
    option.lead_time_days,
    option.price_date,
    option.ship_to_address,
    terms.stock_unit,
    terms.purchase_unit,
    terms.stock_per_purchase_unit,
    terms.pack_size_stock,
  ];
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
