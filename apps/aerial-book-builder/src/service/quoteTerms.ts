import { quoteDecimal } from './supplierQuoteSeed';
import { validSpec } from './quoteReview';
import type { QuoteReply, ReplyLine } from './generated/types.gen';

export function replyFields(reply?: QuoteReply) {
  return {
    price: reply?.price ?? '',
    price_basis: reply?.price_basis ?? ('unit' as 'unit' | 'pack'),
    units_per_pack: reply?.price_basis === 'pack' ? reply.units_per_pack : '',
    reference: reply?.reference ?? '',
    currency: reply?.currency ?? 'USD',
    lead_days: reply?.lead_days?.toString() ?? '',
    valid_until: reply?.valid_until ?? '',
    arrival_date: reply?.arrival_date ?? '',
    document: reply?.specification?.document ?? '',
    revision: reply?.specification?.revision ?? '',
    payment_terms: reply?.payment_terms ?? '',
    freight: reply?.freight ?? '',
    lot_charge: reply?.lot_charge ?? '',
    minimum_units: reply?.minimum_units ?? '',
    discount_percent: reply?.discount_percent ?? '',
    tax_percent: reply?.tax_percent ?? '',
  };
}
export type ReplyFields = ReturnType<typeof replyFields>;
type ReplyCheck = { issue: string; value?: never } | { issue?: never; value: ReplyLine };
const digits = (value: string, places: number) => (value.split('.')[1]?.length ?? 0) <= places;

function rate(value: string, places: number) {
  const n = quoteDecimal(value);
  if (!value.trim()) return undefined;
  return n && digits(n, places) && Number(n) <= 100 ? n : null;
}
export function charge(value: string) {
  const n = quoteDecimal(value);
  if (!value.trim()) return undefined;
  return n && digits(n, 2) && n.split('.')[0].length <= 11 ? n : null;
}

/** The same validation and omissions apply to a single line or an entire supplier response. */
export function replyLine(
  fields: ReplyFields,
  part_number: string,
  expected_revision: string | null,
  expected_activity?: string | null,
): ReplyCheck {
  const price = quoteDecimal(fields.price);
  if (!price) return { issue: 'Enter a price with up to six decimal places.' };
  const document = fields.document.trim(),
    revision = fields.revision.trim();
  const specification = document || revision ? { document, revision } : undefined;
  if (specification && !validSpec(specification))
    return { issue: 'Enter a document number and revision without a file path.' };
  const { price_basis, currency } = fields;
  const units_per_pack = price_basis === 'unit' ? '1' : quoteDecimal(fields.units_per_pack, true);
  if (!units_per_pack) return { issue: 'Enter the number of stock units in one pack.' };
  if (!/^[A-Z]{3}$/.test(currency)) return { issue: 'Use a three-letter currency.' };
  const minimum_units = fields.minimum_units.trim()
    ? quoteDecimal(fields.minimum_units, true)
    : undefined;
  if (minimum_units === null) return { issue: 'The minimum order must be positive.' };
  if (price_basis === 'pack' && minimum_units && !/^\d+(?:\.0+)?$/.test(minimum_units))
    return { issue: 'The supplier minimum must be a whole number of packs.' };
  const freight = charge(fields.freight),
    lot_charge = charge(fields.lot_charge);
  if (freight === null || lot_charge === null)
    return { issue: 'Freight and setup charges use up to two decimal places.' };
  const discount_percent = rate(fields.discount_percent, 2),
    tax_percent = rate(fields.tax_percent, 4);
  if (discount_percent === null)
    return { issue: 'Use a discount from 0 to 100 with up to two decimal places.' };
  if (tax_percent === null)
    return { issue: 'Use a tax rate from 0 to 100 with up to four decimal places.' };
  const lead_days = fields.lead_days ? Number(fields.lead_days) : null;
  if (lead_days !== null && (!/^\d+$/.test(fields.lead_days) || lead_days > 3650))
    return { issue: 'Use a lead time of 0 to 3,650 days.' };
  return {
    value: {
      part_number,
      expected_revision,
      expected_activity: expected_activity || undefined,
      specification,
      arrival_date: fields.arrival_date || undefined,
      price,
      currency,
      price_basis,
      units_per_pack,
      reference: fields.reference.trim() || null,
      valid_until: fields.valid_until || null,
      lead_days,
      payment_terms: fields.payment_terms.trim() || undefined,
      minimum_units,
      freight,
      lot_charge,
      tax_percent,
      discount_percent,
    },
  };
}

export function zeroBlankCharges(fields: ReplyFields) {
  return {
    ...fields,
    freight: fields.freight.trim() || '0',
    lot_charge: fields.lot_charge.trim() || '0',
    discount_percent: fields.discount_percent.trim() || '0',
    tax_percent: fields.tax_percent.trim() || '0',
  };
}

export const sharedKeys = [
  'reference',
  'currency',
  'lead_days',
  'valid_until',
  'payment_terms',
  'freight',
  'lot_charge',
] as const;
export type SharedKey = (typeof sharedKeys)[number];

export function sharedReplyFields(values: ReplyFields[]) {
  const shown = replyFields();
  const mixed = new Set<SharedKey>();
  for (const key of sharedKeys) {
    const unique = new Set(values.map((row) => row[key]));
    if (unique.size === 1) shown[key] = values[0][key];
    else if (unique.size > 1) {
      shown[key] = '';
      mixed.add(key);
    }
  }
  return { shown, mixed };
}
