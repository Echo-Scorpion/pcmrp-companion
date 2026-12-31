import { counter, sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import {
  changeCompanionSale,
  getCompanionSale,
  listCompanionSales,
  readSalesReport,
  searchSalesParts,
  searchSalesSource,
  searchSalesCustomers,
  searchSalesOrders,
  saveSalesCustomer,
} from './client';
import type {
  SalesChange,
  SalesCustomerPage,
  SalesCustomerQuery,
  SalesCustomerReceipt,
  SalesRegisterQuery,
  SalesRegisterPage,
  SaveSalesCustomer,
  SalesDetail,
  SalesDetailQuery,
  SalesListPage,
  SalesListQuery,
  SalesPartPage,
  SalesReceipt,
  SalesReportPage,
  SalesReportQuery,
  SalesSearch,
  SalesSourcePage,
  SalesSourceQuery,
  ServiceContext,
} from './generated/types.gen';

export type SalesSession = {
  context: ServiceContext;
  generation: string;
  supervisor: boolean;
  onAccessLost: () => void;
};

export class SalesFailure extends Error {
  uncertain: boolean;
  constructor(message: string, uncertain = false) {
    super(message);
    this.uncertain = uncertain;
  }
}

const messages: Record<string, string> = {
  customer_duplicate:
    'That account number is in use. Search for it first or enter a different number.',
  customer_stale:
    'That customer has changed. Reopen the account and review the latest details before saving.',
  customer_invalid:
    'Review the customer identity and status. Imported customer details are read only.',
  customer_unavailable: 'The customer address book needs the matching service and database update.',
  sales_stale:
    'This order has a newer revision. Reopen it and review the changes before trying again.',
  sales_source_changed: 'The pc/MRP snapshot changed. Refresh and review the current lines.',
  sales_incomplete:
    'Enter the customer, account, new customer PO, bill-to and ship-to addresses and terms.',
  sales_dates: 'Each firm line and release needs requested, promised and required dates.',
  sales_prices:
    'Set the currency, price and tax rate on every line. Enter zero when no tax applies.',
  sales_duplicate:
    'This PO or serial already identifies another commitment. Check the original order and use a new customer PO and distinct serials.',
  sales_identity:
    'Keep existing line identities, parts, serials and units. Orders with fulfillment also retain their customer reference, date and currency.',
  sales_transition:
    'This action is unavailable in the current order state. Refresh and check its status.',
  sales_reason: 'Describe the reason for this change.',
  sales_releases: 'Dated releases must fit within the blanket quantity.',
  sales_fulfilled:
    'Keep delivered lines and releases. Quantities cannot fall below fulfillment already recorded.',
  sales_quantity:
    'Enter a positive quantity within the remaining balance and a date between the order date and today.',
  sales_part:
    'Check that every part and stock unit matches pc/MRP. Aerials still classified as Part cannot be fulfilled.',
  sales_copy:
    'Select up to 100 lines from one order and customer. Refresh to check their current details.',
  sales_limit: 'Narrow the report or reduce the number of lines and releases.',
  sales_no_change: 'Make a change before saving another revision.',
  sales_report_changed: 'The report changed during review. Refresh before continuing.',
  changed_command:
    'This request differs from the earlier attempt. Reopen the order to check the saved result.',
};

type Envelope = { contract: 'companion-v1'; context: ServiceContext };
type Reply<T> = { data?: T; response?: Response; error?: { error?: string } };
const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const uncertainMessage =
  'The service did not confirm this change. Retry the same request to check its result.';
const receiptStates: Record<SalesChange['action'], SalesReceipt['status'][]> = {
  save: ['draft'],
  duplicate: ['draft'],
  confirm: ['open'],
  hold: ['held'],
  resume: ['open'],
  amend: ['held', 'open', 'fulfilled'],
  fulfill: ['open', 'fulfilled'],
  cancel: ['cancelled'],
};

async function checked<T extends Envelope>(
  seller: SalesSession,
  reply: Promise<Reply<T>>,
  signal: AbortSignal,
  write = false,
) {
  const { data, response, error } = await reply.catch((): Reply<T> => ({}));
  signal.throwIfAborted();
  if (
    response?.status === 401 ||
    response?.status === 403 ||
    error?.error === 'context_changed' ||
    (data && !sameContext(seller.context, data.context))
  ) {
    seller.onAccessLost();
    throw new SalesFailure(
      'Your sign-in or Sales access changed. Check your access before continuing.',
    );
  }
  if (response?.status === 409)
    throw new SalesFailure(
      messages[error?.error ?? ''] ?? 'The order changed. Refresh before continuing.',
    );
  if (response?.status === 404 || response?.status === 426)
    throw new SalesFailure('The order or Sales feature is unavailable on this service.');
  if (response?.status === 400 || response?.status === 422)
    throw new SalesFailure('Check the order fields, quantities, dates and decimal places.');
  if (response?.status !== 200 || data?.contract !== 'companion-v1') {
    throw new SalesFailure(
      write ? uncertainMessage : 'Sales could not connect. Refresh to try again.',
      write,
    );
  }
  return data;
}

export const salesList = (seller: SalesSession, body: SalesListQuery, signal: AbortSignal) =>
  checked<SalesListPage>(seller, listCompanionSales({ headers, body, signal }), signal);

export const salesSource = (seller: SalesSession, body: SalesSourceQuery, signal: AbortSignal) =>
  checked<SalesSourcePage>(seller, searchSalesSource({ headers, body, signal }), signal);

export const salesParts = (seller: SalesSession, body: SalesSearch, signal: AbortSignal) =>
  checked<SalesPartPage>(seller, searchSalesParts({ headers, body, signal }), signal);

export async function salesReport(
  seller: SalesSession,
  body: SalesReportQuery,
  signal: AbortSignal,
) {
  if (body.offset && !body.basis) throw new SalesFailure(messages.sales_report_changed);
  const page = await checked<SalesReportPage>(
    seller,
    readSalesReport({ headers, body, signal }),
    signal,
  );
  if (!page.basis || (body.basis && page.basis !== body.basis))
    throw new SalesFailure(messages.sales_report_changed);
  return page;
}

export async function salesDetail(
  seller: SalesSession,
  body: SalesDetailQuery,
  signal: AbortSignal,
) {
  const record = await checked<SalesDetail>(
    seller,
    getCompanionSale({ headers, body, signal }),
    signal,
  );
  if (
    record.order.order_id !== body.order_id ||
    !counter(record.order.revision) ||
    !counter(record.latest_revision) ||
    BigInt(record.order.revision) > BigInt(record.latest_revision) ||
    (body.revision ?? record.latest_revision) !== record.order.revision
  )
    throw new SalesFailure(
      'A different order or revision was returned. Refresh before continuing.',
    );
  return record;
}

export async function salesChange(seller: SalesSession, body: SalesChange, signal: AbortSignal) {
  if (!sameContext(body.expected_context, seller.context)) {
    throw new SalesFailure('This request belongs to another sign-in.');
  }
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 256 * 1024)
    throw new SalesFailure(
      'This order exceeds the service limit. Reduce the notes or number of releases.',
    );
  return retainedWrite(
    'sales',
    seller.context,
    body,
    async (key) => {
      const receipt = await checked<SalesReceipt>(
        seller,
        changeCompanionSale({
          headers: { ...headers, 'X-PCMRP-Command-Id': key },
          body,
          signal,
        }),
        signal,
        true,
      );
      if (
        !counter(receipt.order_id) ||
        !counter(receipt.revision) ||
        !receiptStates[body.action].includes(receipt.status) ||
        (body.order_id && receipt.order_id !== body.order_id) ||
        BigInt(receipt.revision) !== BigInt(body.expected_revision ?? '0') + 1n
      )
        throw new SalesFailure(uncertainMessage, true);
      return receipt;
    },
    signal,
  );
}

export async function salesOrders(
  seller: SalesSession,
  body: SalesRegisterQuery,
  signal: AbortSignal,
) {
  const page = await checked<SalesRegisterPage>(
    seller,
    searchSalesOrders({ headers, body, signal }),
    signal,
  );
  if (page.generation_id !== seller.generation)
    throw new SalesFailure(messages.sales_source_changed);
  return page;
}

export async function salesCustomers(
  seller: SalesSession,
  body: SalesCustomerQuery,
  signal: AbortSignal,
) {
  const page = await checked<SalesCustomerPage>(
    seller,
    searchSalesCustomers({ headers, body, signal }),
    signal,
  );
  if (page.generation_id !== seller.generation)
    throw new SalesFailure(messages.sales_source_changed);
  if ((body.customer_id ?? null) !== (page.detail?.customer_id ?? null))
    throw new SalesFailure(messages.customer_stale);
  return page;
}

export async function saveCustomer(
  seller: SalesSession,
  body: SaveSalesCustomer,
  signal: AbortSignal,
) {
  if (
    !sameContext(body.expected_context, seller.context) ||
    body.expected_generation !== seller.generation
  )
    throw new SalesFailure(
      'The sign-in or customer source changed. Reopen the customer before saving.',
    );
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 256 * 1024)
    throw new SalesFailure('Reduce the length or number of contacts and addresses before saving.');
  return retainedWrite(
    'sales-customer',
    seller.context,
    body,
    async (key) => {
      const receipt = await checked<SalesCustomerReceipt>(
        seller,
        saveSalesCustomer({
          headers: { ...headers, 'X-PCMRP-Command-Id': key },
          body,
          signal,
        }),
        signal,
        true,
      );
      if (
        !/^[0-9a-f]{64}$/.test(receipt.customer_id) ||
        (body.customer_id && body.customer_id !== receipt.customer_id) ||
        !counter(receipt.revision) ||
        BigInt(receipt.revision) !== BigInt(body.expected_revision) + 1n
      )
        throw new SalesFailure(uncertainMessage, true);
      return receipt;
    },
    signal,
  );
}
