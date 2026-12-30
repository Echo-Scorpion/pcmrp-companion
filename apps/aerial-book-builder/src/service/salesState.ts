import Big from 'big.js';
import { useEffect, useMemo, useState } from 'react';
import { catalogSearchDelay } from './catalogSearchDelay';
import type { SalesSession } from './salesClient';
import type {
  SalesAmounts,
  SalesBalance,
  SalesChange,
  SalesDelivery,
  SalesDetail,
  SalesDocument,
  SalesItem,
  SalesSummary,
} from './generated/types.gen';

export type SalesIntent = {
  action: SalesChange['action'];
  order?: SalesSummary;
  generation: string | null;
  document?: SalesDocument;
  template?: SalesChange['template'];
  target?: {
    lineId: string;
    label: string;
    part: string;
    unit: string;
    remaining: string;
    required: string | null;
  };
};
export type Propose = (intent: SalesIntent) => void;

export function salesReviewState(
  intent: SalesIntent,
  pending: boolean,
  reason: string,
  quantity: string,
  dateChanged: boolean,
) {
  if (pending) return 'pending';
  // A save or amendment is already counted by its editor underneath the dialog.
  if (intent.document) return null;
  return reason || (intent.target && (quantity || dateChanged)) ? 'draft' : null;
}

export const label: Record<SalesSummary['status'], string> = {
  draft: 'Draft',
  open: 'Open',
  held: 'On hold',
  cancelled: 'Cancelled',
  fulfilled: 'Fulfilled',
};
export const actionText: Record<SalesChange['action'], string> = {
  save: 'Save draft',
  duplicate: 'Create duplicate draft',
  confirm: 'Confirm order',
  hold: 'Place on hold',
  resume: 'Release hold',
  amend: 'Apply amendment',
  fulfill: 'Record fulfillment',
  cancel: 'Cancel order',
};
export const historyText: Record<SalesChange['action'], string> = {
  save: 'Saved draft',
  duplicate: 'Duplicated into draft',
  confirm: 'Confirmed order',
  hold: 'Placed on hold',
  resume: 'Released hold',
  amend: 'Amended order',
  fulfill: 'Recorded fulfillment',
  cancel: 'Cancelled order',
};
export const blockText: Record<NonNullable<SalesBalance['blocked']>, string> = {
  native_order: 'Matches an open pc/MRP order. Review for duplicate demand.',
  native_serial: 'This serial already appears on a pc/MRP order.',
  part_missing: 'Part missing or ambiguous in the current pc/MRP snapshot.',
  stock_unit: 'The stock unit differs from pc/MRP.',
  aerial_backlog: 'Aerial backlog. Materials wait for Assembly in pc/MRP.',
  review_source: 'Awaiting a check against the current pc/MRP snapshot.',
};
export const problem = (error: unknown) =>
  error instanceof Error ? error.message : 'This action could not be completed.';
export const pageSize = 40;

export type ReportPosition = { offset: number; basis: string; refresh: number };

// Navigating back to the first page must check the same snapshot as moving forward.
// An explicit refresh starts at the top while preserving the operator's filters.
export function reportWindow(refresh: number, position?: ReportPosition) {
  const page = position?.refresh === refresh ? position : undefined;
  return { offset: page?.offset ?? 0, basis: page?.basis, limit: pageSize };
}

export function useSalesFilter(search: string) {
  const next = search.trim();
  const [value, setValue] = useState(next);
  useEffect(() => {
    if (value === next) return;
    const timer = setTimeout(() => setValue(next), catalogSearchDelay(next));
    return () => clearTimeout(timer);
  }, [next, value]);
  return value === next ? value : undefined;
}

export function today() {
  const value = new Date();
  return new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export const emptyDelivery = (): SalesDelivery => ({
  line_id: null,
  quantity: '1',
  requested_on: null,
  promised_on: null,
  required_on: null,
});

export const emptyLine = (): SalesItem => ({
  ...emptyDelivery(),
  part_number: '',
  description: '',
  unit: '',
  serial: '',
  unit_price: null,
  discount_pct: '0',
  tax_pct: null,
  comments: '',
  blanket: false,
  releases: [],
});

export const emptyOrder = (): SalesDocument => ({
  ordered_on: today(),
  account_number: '',
  customer: '',
  customer_po: '',
  contact: '',
  bill_to: '',
  ship_to: '',
  ship_via: '',
  terms: '',
  currency: null,
  comments: '',
  lines: [emptyLine()],
});

export const quantityPattern = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,6})?$/;
const percent = (places: number) =>
  new RegExp(
    '^(?:(?:0|[1-9][0-9]?)(?:\\.[0-9]{1,' + places + '})?|100(?:\\.0{1,' + places + '})?)$',
  );
const discount = percent(2);
const tax = percent(4);
export const positive = (value: string) => quantityPattern.test(value) && Big(value).gt(0);

export type SalesIssue = { field: string; message: string };

const normalizedReference = (value: string) => value.trim().replace(/\s+/gu, ' ').toUpperCase();
const requiredHeader = [
  ['account_number', 'Enter the account number.'],
  ['customer', 'Enter the customer name.'],
  ['customer_po', 'Enter the customer PO for this order.'],
  ['bill_to', 'Enter the billing address in Bill to.'],
  ['ship_to', 'Enter the delivery address in Ship to.'],
  ['terms', 'Enter the payment terms.'],
  ['currency', 'Set the currency for this order.'],
] as const;

// The same first issue drives draft readiness and keyboard focus when reviewing an amendment.
export function salesIssue(
  doc: SalesDocument,
  firm: boolean,
  original?: SalesDetail,
): SalesIssue | undefined {
  if (!doc.ordered_on) return { field: 'ordered_on', message: 'Enter the order date.' };
  if (doc.currency && !/^[A-Z]{3}$/.test(doc.currency))
    return { field: 'currency', message: 'Use a three-letter currency code.' };
  if (firm) {
    for (const [field, message] of requiredHeader)
      if (!doc[field]?.trim()) return { field, message };
    const from = original?.origin;
    if (
      from &&
      [from.order_number, from.customer_po].some(
        (key) => normalizedReference(key) === normalizedReference(doc.customer_po),
      )
    )
      return {
        field: 'customer_po',
        message: 'Enter a new customer PO. This reference belongs to the copied order.',
      };
  }
  const serials = new Map<string, number>();
  let count = 0;
  for (const [index, line] of doc.lines.entries()) {
    const issue = (field: string, message: string) => ({
      field: 'lines.' + index + '.' + field,
      message: 'Line ' + (index + 1) + ' · ' + message,
    });
    count += 1 + line.releases.length;
    if (count > 250)
      return issue('quantity', 'Keep the order within 250 lines and releases combined.');
    if (!line.part_number.trim()) return issue('part_number', 'Choose a part number.');
    if (Array.from(line.part_number.trim().toUpperCase()).length > 256)
      return issue(
        'part_number',
        'Use at most 256 characters after converting the part number to uppercase.',
      );
    if (!positive(line.quantity))
      return issue('quantity', 'Use a positive quantity with up to six decimal places.');
    if (firm && !line.unit.trim())
      return issue('unit', 'Use Find to select a part with its stock unit.');
    const serial = normalizedReference(line.serial);
    if (firm && serial) {
      const previous = serials.get(serial);
      if (previous) return issue('serial', 'This serial is already on line ' + previous + '.');
      serials.set(serial, index + 1);
    }
    if (firm && line.unit_price == null) return issue('unit_price', 'Enter the unit price.');
    if (line.unit_price != null && !quantityPattern.test(line.unit_price))
      return issue('unit_price', 'Use a nonnegative unit price with up to six decimal places.');
    if (!discount.test(line.discount_pct))
      return issue(
        'discount_pct',
        'Discount percentages run from 0 to 100 with up to two decimal places.',
      );
    if (firm && line.tax_pct == null)
      return issue('tax_pct', 'Enter the tax rate. Use zero when no tax applies.');
    if (line.tax_pct != null && !tax.test(line.tax_pct))
      return issue('tax_pct', 'Tax percentages run from 0 to 100 with up to four decimal places.');
    const portions = line.blanket ? line.releases : [line];
    let scheduled = Big(0);
    for (const [n, portion] of portions.entries()) {
      const field = line.blanket ? 'releases.' + n + '.' : '';
      const name = line.blanket ? 'Release ' + (n + 1) + ' · ' : '';
      if (!positive(portion.quantity))
        return issue(field + 'quantity', name + 'Use a positive release quantity.');
      const filled = original && balanceOf(original, portion)?.fulfilled;
      if (filled && Big(portion.quantity).lt(filled))
        return issue(
          field + 'quantity',
          name + 'Keep at least ' + filled + ' ' + line.unit + ' already fulfilled.',
        );
      if (line.blanket) {
        scheduled = scheduled.plus(portion.quantity);
        if (scheduled.gt(line.quantity))
          return issue(
            field + 'quantity',
            name + 'Scheduled releases exceed the blanket quantity.',
          );
      }
      if (firm) {
        for (const key of ['requested_on', 'promised_on', 'required_on'] as const)
          if (!portion[key])
            return issue(field + key, name + 'Enter requested, promised and required dates.');
      }
    }
  }
}

export function validateDocument(doc: SalesDocument, firm: boolean, original?: SalesDetail) {
  return salesIssue(doc, firm, original)?.message;
}

export function estimate(doc: SalesDocument): SalesAmounts | null {
  const currency = doc.currency;
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return null;
  const places = 'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF'
    .split(' ')
    .includes(currency)
    ? 0
    : 'BHD IQD JOD KWD LYD OMR TND'.split(' ').includes(currency)
      ? 3
      : ['CLF', 'UYW'].includes(currency)
        ? 4
        : 2;
  const rounded = (value: Big) => value.round(places, Big.roundHalfUp);
  let gross = Big(0);
  let reduction = Big(0);
  let taxes = Big(0);
  for (const line of doc.lines) {
    if (
      !positive(line.quantity) ||
      !line.unit_price ||
      !quantityPattern.test(line.unit_price) ||
      !line.tax_pct ||
      !tax.test(line.tax_pct) ||
      !discount.test(line.discount_pct)
    )
      return null;
    const amount = rounded(Big(line.quantity).times(line.unit_price));
    const saving = rounded(amount.times(line.discount_pct).times('0.01'));
    gross = gross.plus(amount);
    reduction = reduction.plus(saving);
    taxes = taxes.plus(rounded(amount.minus(saving).times(line.tax_pct).times('0.01')));
  }
  const net = gross.minus(reduction);
  return {
    gross: gross.toFixed(places),
    discount: reduction.toFixed(places),
    net: net.toFixed(places),
    tax: taxes.toFixed(places),
    total: net.plus(taxes).toFixed(places),
  };
}

export function balanceOf(record: SalesDetail, slice: SalesDelivery) {
  return record.balances[slice.line_id ?? ''];
}

// An old response cannot be shown for a new identity, filter, source generation or reopened page.
export function useSalesRead<Query extends object, Page>(
  active: boolean,
  seller: SalesSession,
  load: (seller: SalesSession, query: Query, signal: AbortSignal) => Promise<Page>,
  query: Query,
) {
  const key = JSON.stringify(query);
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(
    () => (active ? { seller, load, query: JSON.parse(key) as Query, attempt } : undefined),
    [active, key, seller, load, attempt],
  );
  const [result, setResult] = useState<{ request: typeof request; data?: Page; error?: string }>();
  useEffect(() => {
    if (!request) return;
    const ctl = new AbortController();
    void request.load(request.seller, request.query, ctl.signal).then(
      (data) => {
        if (!ctl.signal.aborted) setResult({ request, data });
      },
      (err) => {
        if (!ctl.signal.aborted) setResult({ request, error: problem(err) });
      },
    );
    return () => ctl.abort();
  }, [request]);
  const current = request && result?.request === request ? result : undefined;
  return { data: current?.data, error: current?.error, retry: () => setAttempt((n) => n + 1) };
}
