import { expect, test, type Page } from '@playwright/test';
import type {
  ApprovalChoices,
  BuyerReportQuery,
  BuyerReportPage,
  DeliverySupport,
  PurchaseCommand,
  PurchaseOrder,
  PurchasePlanningReview,
  PurchaseListQuery,
  PurchaseSummary,
  PurchaseTraceEvent,
  QuoteDetail,
  ReplacementMatches,
  SavePurchaseDraft,
} from '../../src/service/generated/types.gen';
import { openServiceWorkflow } from './serviceNavigation';
import {
  activityLine,
  activityPage,
  inspectionOrder,
  recordedOrder,
} from '../fixtures/receiverEvidence';
import { mockQuoteService } from './supplierQuoteCases';
import { planningRows } from './purchasingMrpCases';
import { purchaseReadinessCases, type ReadinessReply } from './purchaseReadinessCases';
import { catalog, loadCatalog } from './supplierTermsFixture';

declare global {
  interface Window {
    __purchaseService?: (
      path: string,
      body: string,
      commandId?: string,
    ) => Promise<{ status: number; data: unknown }>;
  }
}

export const demoQuote: QuoteDetail = {
  request_id: '103',
  created_at: '2026-12-04T14:00:00Z',
  lines: [
    { part_number: 'COMP', description: 'Bracket, zinc plated', quantity: '7', stock_unit: 'EA' },
    { part_number: 'TUBE', description: 'Powder-coated tubing', quantity: '6', stock_unit: 'FT' },
  ],
  suppliers: [
    { supplier_id: 'V1', name: 'North Supply' },
    { supplier_id: 'V2', name: 'Central Tool' },
  ],
  replies: [
    {
      part_number: 'COMP',
      supplier_id: 'V1',
      revision: '1',
      price: '18.25',
      price_basis: 'pack',
      units_per_pack: '5',
      order_units: '2',
      currency: 'USD',
      reference: 'N-422',
      lead_days: 3,
      recorded_at: '2026-12-05T14:00:00Z',
      quoted_total: '36.50',
      freight: '0',
      lot_charge: '0',
      tax_percent: '0',
      discount_percent: '0',
    },
    {
      part_number: 'COMP',
      supplier_id: 'V2',
      revision: '1',
      price: '7.00',
      price_basis: 'unit',
      units_per_pack: '1',
      order_units: '7',
      currency: 'USD',
      reference: 'C-841',
      lead_days: 8,
      recorded_at: '2026-12-05T14:10:00Z',
      quoted_total: '49.00',
      freight: '0',
      lot_charge: '0',
      tax_percent: '0',
      discount_percent: '0',
    },
    {
      part_number: 'TUBE',
      supplier_id: 'V1',
      revision: '1',
      price: '0.75',
      price_basis: 'unit',
      units_per_pack: '1',
      order_units: '6',
      currency: 'USD',
      reference: 'N-422',
      lead_days: 3,
      recorded_at: '2026-12-05T14:00:00Z',
      quoted_total: '4.50',
      freight: '0',
      lot_charge: '0',
      tax_percent: '0',
      discount_percent: '0',
    },
  ],
  supplier_totals: [
    {
      supplier_id: 'V1',
      currency: 'USD',
      quoted_lines: 2,
      total_lines: 2,
      quoted_total: '41.00',
      freight: '0',
      lot_charge: '0',
      tax: '0',
      delivered_total: '41.00',
    },
    { supplier_id: 'V2', currency: 'USD', quoted_lines: 1, total_lines: 2, quoted_total: '49.00' },
  ],
};

export async function mockPurchaseOrders(
  page: Page,
  {
    onlineWriter = true,
    quote = demoQuote,
    now = () => '2026-12-09T13:00:00Z',
    missFirstSave = false,
    missFirstReceipt = false,
    lostReceipt,
    lostIssue,
    initialOrder,
    supportsSplitPromises,
    supportsReceiptReviews,
    planningReview,
    approvalChoices,
    traceEvents,
    replacementMatches,
    readiness,
    receiptOutcomes = [],
    sourceFailures = [],
    report,
    onAction,
  }: {
    onlineWriter?: boolean;
    /** null starts with an empty inbox. The draft must use replies entered on screen. */
    quote?: QuoteDetail | null;
    now?: () => string;
    missFirstSave?: boolean;
    /** Commit a first delivery before losing its reply, then return a stale order once. */
    missFirstReceipt?: boolean;
    lostReceipt?: (order: PurchaseOrder, command: PurchaseCommand, id: string) => PurchaseOrder;
    lostIssue?: (order: PurchaseOrder) => PurchaseOrder;
    initialOrder?: PurchaseOrder;
    supportsSplitPromises?: boolean;
    supportsReceiptReviews?: boolean;
    approvalChoices?: () => ApprovalChoices;
    traceEvents?: PurchaseTraceEvent[];
    planningReview?: (
      kind: PurchasePlanningReview['kind'],
      order: PurchaseOrder,
    ) => PurchasePlanningReview | null;
    replacementMatches?: () => ReplacementMatches | undefined;
    readiness?: () => ReadinessReply | Promise<ReadinessReply>;
    receiptOutcomes?: ('conflict' | 'unavailable' | 'unknown')[];
    sourceFailures?: ('before' | 'during')[];
    onAction?: (order: PurchaseOrder, command: PurchaseCommand) => void;
    report?: (query: BuyerReportQuery) => BuyerReportPage;
  } = {},
) {
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  const delivery: DeliverySupport = {
    available: onlineWriter,
    operations: onlineWriter
      ? [
          'issue_po',
          'receive_po',
          'accept_receipt',
          'reject_receipt',
          'correct_receipt',
          'cancel_po',
          'amend_po',
        ]
      : [],
  };
  const envelope = {
    contract: 'companion-v1',
    context,
    delivery,
    ...(supportsSplitPromises && { supports_split_promises: true }),
    ...(supportsReceiptReviews && { supports_receipt_reviews: true }),
    ...(planningReview && { supports_planning_review: true }),
    ...(approvalChoices && { supports_approval_routes: true }),
    ...(traceEvents && { supports_trace: true }),
  };
  let order = initialOrder;
  if (order?.po_number && !order.freight_summary) {
    const approved = order.document.freight ?? null;
    order.freight_summary = {
      approved,
      assigned: approved ?? '0.00',
      remaining: '0.00',
      extra: '0.00',
    };
    order.receipts
      .filter((item) => item.operation === 'receive_po')
      .forEach((item, index) => {
        item.freight_charged = index ? '0.00' : (approved ?? '0.00');
      });
  }
  const writes: string[] = [];
  const actions: PurchaseCommand[] = [];
  const searches: PurchaseListQuery[] = [];
  const commandIds: string[] = [];
  const receiptChecks: string[] = [];
  let accepted: { id: string; before: PurchaseOrder } | undefined;
  const versions = new Map<string, PurchaseOrder>();
  const buyer = 'A. Buyer';
  const quotes = await mockQuoteService(page, { initial: quote ?? undefined });
  await page.exposeFunction('__purchaseService', async (path: string, raw: string, key: string) => {
    const time = now();
    if (path.endsWith('/report')) {
      const query = JSON.parse(raw) as BuyerReportQuery;
      const match = !query.part_number || query.part_number === 'COMP';
      const items = match
        ? [
            {
              part_number: 'COMP',
              po_number: '000321',
              item_number: '01',
              supplier_id: 'V1',
              supplier_name: 'North Supply',
              terms: 'Net 30',
              order_date: '2026-11-30',
              last_receipt: '2026-12-02',
              due_date: '2026-12-06',
              ordered: '20',
              received: '7',
              stock_open: '13',
              unit: 'EA',
              stock_unit: 'EA',
              status: 'partial',
              cost: '2.45',
              currency: null,
              alternate_currency: null,
              late: true,
            },
          ]
        : [];
      return {
        status: 200,
        data: {
          ...envelope,
          generation_id: '1'.repeat(64),
          cursor: '1',
          policy_revision: '1',
          role: 'Operator',
          freshness: { last_load: time, is_stale: false, offline: false },
          result: report?.(query) ?? {
            items,
            total: items.length,
            late_count: items.length,
            open_count: items.length,
            partial_count: items.length,
            undated_count: 0,
            excluded_count: 0,
            captured: true,
          },
        },
      };
    }
    if (path.endsWith('/list')) {
      const query = JSON.parse(raw) as PurchaseListQuery;
      searches.push(query);
      if (query.include_posting_readiness && readiness) {
        const { status = 200, ...evidence } = await readiness();
        return { status, data: { ...envelope, orders: [], next_before_id: null, ...evidence } };
      }
      const shown: PurchaseSummary[] = [];
      const searchable = [
        order?.po_number,
        order?.document.supplier_name,
        order?.confirmation?.reference,
        ...(order?.document.lines.map((line) => line.part_number) ?? []),
      ]
        .join(' ')
        .toLowerCase();
      if (
        order &&
        (!query.freight_variance_only ||
          order.freight_summary?.invoices?.some((bill) => bill.difference !== '0.00')) &&
        (!query.search || searchable.includes(query.search.toLowerCase())) &&
        (!query.awaiting_confirmation ||
          (['open', 'partial'].includes(order.status) && !order.confirmation)) &&
        (query.queue === 'approval'
          ? order.status === 'submitted'
          : query.queue === 'receiving'
            ? !!order.po_number
            : true)
      ) {
        const doc = order.document;
        shown.push({
          open_replacements: order.receipts.flatMap((item) => {
            const line = doc.lines.find((row) => row.line_id === item.line_id);
            if (
              !line ||
              !item.debit_number ||
              !item.replacement_open_quantity ||
              item.credit?.resolution !== 'replacement_agreement'
            )
              return [];
            return [
              {
                debit_number: item.debit_number,
                receiver_number: item.receiver_number,
                reference: item.credit.reference,
                part_number: line.part_number,
                stock_unit: line.stock_unit,
                open_quantity: item.replacement_open_quantity,
              },
            ];
          }),
          order_id: order.order_id,
          status: order.status,
          confirmation: order.confirmation,
          approval_route: order.approval_route,
          delivered_total: doc.delivered_total,
          revision: order.revision,
          po_number: order.po_number,
          currency: doc.currency,
          delivery_date: doc.delivery_date ?? null,
          parts: doc.lines.map((l) => l.part_number),
          total: doc.total,
          reference: doc.reference ?? '',
          supplier_id: doc.supplier_id,
          supplier_name: doc.supplier_name,
          updated_at: time,
          updated_by: buyer,
        });
      }
      return {
        status: 200,
        data: {
          ...envelope,
          orders: shown,
          next_before_id: null,
          supports_freight_review: !!order?.freight_summary,
        },
      };
    }
    if (path.endsWith('/detail')) {
      const {
        revision,
        replacement_lookup,
        receipt_command_id,
        review,
        review_revision,
        approvers_for,
        trace,
      } = JSON.parse(raw);
      if (trace && traceEvents) {
        expect(key).toBeFalsy();
        expect(revision).toBeUndefined();
        expect(trace.through).toBe(order!.revision);
        const start = Number(trace.after ?? 0);
        const events = traceEvents.slice(start, start + 8);
        const last = events.at(-1)?.revision;
        return {
          status: 200,
          data: {
            ...envelope,
            order,
            trace: {
              through: trace.through,
              events,
              next_after: last === trace.through ? null : last,
            },
          },
        };
      }
      if (approvers_for && approvalChoices) {
        expect(key).toBeFalsy();
        expect(revision).toBeUndefined();
        expect(approvers_for).toBe(order!.revision);
        return { status: 200, data: { ...envelope, order, approval_choices: approvalChoices() } };
      }
      if (review && planningReview) {
        expect(key).toBeFalsy();
        expect(revision).toBeUndefined();
        expect(review_revision).toBe(order!.revision);
        return {
          status: 200,
          data: { ...envelope, order, planning_review: planningReview(review, order!) },
        };
      }
      if (lostIssue && !revision && actions.length) {
        expect(key).toBeFalsy();
        expect(receipt_command_id).toBeUndefined();
        order = lostIssue(order!);
      }
      if (receipt_command_id && accepted) {
        expect(key).toBeFalsy();
        expect(receipt_command_id).toBe(accepted.id);
        expect(JSON.parse(raw).order_id).toBe(accepted.before.order_id);
        receiptChecks.push(receipt_command_id);
        if (receiptChecks.length === 1)
          return { status: 200, data: { ...envelope, order: accepted.before } };
      }
      if (receipt_command_id && lostReceipt) {
        expect(key).toBeFalsy();
        expect(receipt_command_id).toBe(commandIds[0]);
        order = lostReceipt(order!, actions[0], receipt_command_id);
      }
      if (replacement_lookup) {
        expect(revision).toBeUndefined();
        const matches = replacementMatches?.();
        expect(replacement_lookup).toEqual({
          expected_context: context,
          expected_revision: order?.revision,
          debit_number: order?.receipts.find((item) => item.debit_number)?.debit_number,
          ...(supportsReceiptReviews &&
            matches?.allocation_reference && {
              allocation_reference: matches.allocation_reference,
            }),
        });
        if (!matches) return { status: 400, data: { error: 'invalid' } };
        return { status: 200, data: { ...envelope, order, replacement_matches: matches } };
      }
      return {
        status: 200,
        data: { ...envelope, order: revision ? versions.get(revision) : order },
      };
    }
    expect(key).toMatch(/^[a-f0-9-]{36}$/u);
    if (path.endsWith('/save')) {
      const input = JSON.parse(raw) as SavePurchaseDraft;
      expect(input.expected_context).toEqual(context);
      if (writes.includes(key)) return { status: 200, data: { ...envelope, order } };
      writes.push(key);
      const awarded = quote ?? quotes.request();
      if (!awarded) throw Error('Create a quote request before saving a draft');
      const lines = input.lines.map((line, index) => {
        if (!quote) expect(line.request_id).toBe(awarded.request_id);
        const base = awarded.lines.find((item) => item.part_number === line.part_number)!;
        const offer = awarded.replies.find(
          (q) => q.part_number === line.part_number && q.supplier_id === input.supplier_id,
        )!;
        const units = line.purchase_quantity ?? offer.order_units;
        expect(line.reply_revision).toBe(offer.revision);
        return {
          line_id: 'aaaaaaa1-1111-4555-8555-11111111111' + index,
          request_id: line.request_id,
          part_number: base.part_number,
          description: base.description,
          stock_unit: base.stock_unit,
          catalog:
            base.part_number === 'COMP'
              ? {
                  generation_id: '1'.repeat(64),
                  vendor_part_number: '00041-Z',
                  payment_terms: 'Net 30',
                  lead_time_days: '8',
                  purchase_unit: 'pack',
                  stock_per_purchase_unit: '5',
                  price_date: '2026-10-19',
                  price_tier:
                    Number(units) >= 3
                      ? {
                          minimum_purchase: '3',
                          minimum_stock: '15',
                          price_per_stock_unit: '2.4600',
                        }
                      : {
                          minimum_purchase: '0',
                          minimum_stock: '0',
                          price_per_stock_unit: '3.7500',
                        },
                }
              : undefined,
          requested_quantity: base.quantity,
          purchase_quantity: units,
          purchase_unit: offer.price_basis === 'pack' ? 'pack' : base.stock_unit,
          expected_date: line.expected_date ?? input.delivery_date ?? null,
          stock_quantity: String(Number(units) * Number(offer.units_per_pack)),
          units_per_purchase: offer.units_per_pack,
          offer,
          amount: (Number(units) * Number(offer.price)).toFixed(2),
        };
      });
      order = {
        order_id: input.release_of ? '45' : '44',
        revision: String(writes.length),
        document: {
          lines,
          supplier_name: awarded.suppliers.find((s) => s.supplier_id === input.supplier_id)!.name,
          supplier_id: input.supplier_id,
          currency: lines[0].offer.currency,
          total: lines.reduce((a, b) => a + Number(b.amount), 0).toFixed(2),
          freight: '0',
          tax: '0',
          lot_charge: '0',
          delivered_total: lines.reduce((a, b) => a + Number(b.amount), 0).toFixed(2),
          copy_of: input.release_of ?? null,
          release_of: input.release_of,
          related_document:
            input.related_document ?? (input.release_of ? order?.document.related_document : null),
          blanket: input.blanket,
          change: 'issue_po',
          delivery_date: input.delivery_date ?? null,
          reference: input.reference ?? '',
          terms: input.terms ?? '',
          ship_to: input.ship_to ?? '',
          notes: input.notes ?? '',
        },
        status: 'draft',
        po_number: null,
        issued_revision: null,
        pending_operation: null,
        history: order?.history ?? [],
        receipts: [],
        balances: lines.map((line) => ({
          line_id: line.line_id,
          usable_quantity: '0',
          held_quantity: '0',
          rejected_quantity: '0',
          open_quantity: line.stock_quantity,
          holds: [],
        })),
      };
      if (missFirstReceipt) {
        // This scenario purchases the entire single-line reply, including quoted freight.
        const price = awarded.supplier_totals.find((row) => row.supplier_id === input.supplier_id)!;
        order.document.freight = price.freight ?? '0';
        order.document.delivered_total = price.delivered_total ?? order.document.total;
      }
    } else {
      const command = JSON.parse(raw) as PurchaseCommand;
      expect(command.expected_context).toEqual(context);
      if (
        supportsSplitPromises &&
        command.action === 'acknowledge' &&
        command.expected_revision !== order!.revision
      )
        return { status: 409, data: { error: 'stale_order' } };
      expect(command.expected_revision).toBe(order!.revision);
      actions.push(command);
      commandIds.push(key);
      if (lostIssue && command.action === 'issue')
        return { status: 503, data: { error: 'temporarily_unavailable' } };
      if (lostReceipt && command.receipt)
        return { status: 503, data: { error: 'temporarily_unavailable' } };
      const stop = command.action === 'approve_issue' && sourceFailures.shift();
      if (stop === 'before') return { status: 409, data: { error: 'source_unverified' } };
      if (missFirstReceipt && !accepted && command.action === 'receive_po') {
        expect(command.order_id).toBe(order!.order_id);
        accepted = { id: key, before: order! };
      }
      order = structuredClone(order!);
      order.revision = String(Number(order.revision) + 1);
      const outcome =
        stop === 'during'
          ? 'source_unverified'
          : command.action === 'receive_po' && receiptOutcomes.shift();
      if (outcome) {
        order.history.unshift({
          revision: order.revision,
          recorded_at: time,
          actor: buyer,
          status: 'sending',
          action: command.action,
          reason: '',
        });
        order.revision = String(Number(order.revision) + 1);
        if (outcome === 'unknown') {
          order.status = 'uncertain';
          if (command.action !== 'receive_po') throw new Error('Unexpected uncertain operation');
          order.pending_operation = command.action;
        }
        if (outcome === 'source_unverified') order.status = 'approved';
        order.history.unshift({
          revision: order.revision,
          recorded_at: time,
          actor: buyer,
          status: order.status,
          action: outcome,
          reason:
            outcome === 'conflict' ? 'This packing slip is already recorded for this line.' : '',
        });
        versions.set(order.revision, structuredClone(order));
        return { status: 200, data: { ...envelope, order } };
      }
      if (command.action === 'acknowledge') order.confirmation = command.confirmation;
      if (command.action === 'submit') order.status = 'submitted';
      if (command.action === 'approve') {
        order.status = order.document.blanket ? 'blanket' : 'approved';
        if (order.document.blanket)
          order.agreement = {
            release_count: 0,
            pending_count: 0,
            balances: order.document.lines.map((line) => ({
              part_number: line.part_number,
              remaining: line.stock_quantity,
              reserved: '0',
              committed: '0',
            })),
          };
      }
      if (command.action === 'approve_issue' || command.action === 'issue') {
        order.po_number = '004159';
        const approved = order.document.freight ?? null;
        order.freight_summary = {
          approved,
          assigned: '0.00',
          remaining: approved ?? '0.00',
          extra: '0.00',
        };
        order.issued_revision = order.revision;
        order.status = 'open';
      }
      if (onAction) onAction(order, command);
      else if (command.action === 'receive_po' && command.receipt) {
        order.status = 'partial';
        const slip = command.receipt;
        order.receipts.push({
          ...slip,
          receiver_number: '000113',
          freight_charged: order.freight_summary?.remaining,
          operation: 'receive_po',
          actor: buyer,
          recorded_at: time,
          reason: '',
        });
        order.balances[0].usable_quantity = slip.stock_quantity;
        order.balances[0].open_quantity = String(
          Number(order.document.lines[0].stock_quantity) - Number(slip.stock_quantity),
        );
        if (accepted?.id === key) {
          Object.assign(order.receipts.at(-1)!, {
            command_id: key,
            posted_revision: order.revision,
            slip_quantity: command.slip_quantity ?? null,
          });
          const freight = order.freight_summary!;
          freight.assigned = freight.remaining ?? '0.00';
          freight.remaining = '0.00';
        }
      }
    }
    order.history.unshift({
      revision: order.revision,
      recorded_at: time,
      actor: buyer,
      status: order.status,
      action: actions.at(-1)?.action ?? 'create',
      reason: '',
    });
    versions.set(order.revision, structuredClone(order));
    if (accepted?.id === key || (missFirstSave && order.revision === '1'))
      return { status: 503, data: { error: 'temporarily_unavailable' } };
    return { status: 200, data: { ...envelope, order } };
  });
  return {
    order: () => order,
    versions,
    writes,
    actions,
    commandIds,
    receiptChecks,
    searches,
    delivery,
    quotes,
  };
}

purchaseReadinessCases(mockPurchaseOrders);

function receivingAmendment(freight: string | null) {
  const order = recordedOrder();
  order.status = 'draft';
  const document = order.document;
  document.freight = freight;
  document.delivered_total = freight === null ? null : '91.35';
  document.lines[0].offer.freight = freight;
  order.issued_document = structuredClone(document);
  document.change = 'amend_po';
  document.change_reason = 'Supplier sent a new price';
  return order;
}

for (const original of [null, '0.00']) {
  test(
    `a received PO keeps ${original === null ? 'unquoted' : 'waived'} freight when looking up another price @unattended`,
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }) => {
      const order = receivingAmendment(original);
      const document = order.document;
      const line = document.lines[0];
      const quote: QuoteDetail = {
        request_id: line.request_id,
        created_at: demoQuote.created_at,
        suppliers: [{ supplier_id: document.supplier_id, name: document.supplier_name }],
        lines: [
          {
            part_number: line.part_number,
            description: line.description,
            quantity: '19',
            stock_unit: 'EA',
          },
        ],
        replies: [
          { ...line.offer, revision: '3', price: '20', quoted_total: '80', freight: '12.37' },
        ],
        supplier_totals: [],
      };
      const service = await mockPurchaseOrders(page, { initialOrder: order, quote });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      const fee = page.getByLabel(/Confirmed freight/);
      await expect(fee).toHaveJSProperty('readOnly', true);
      await expect(fee).toHaveValue(original ?? '');
      await page.getByRole('button', { name: 'Add quoted parts' }).click();
      const picker = page.getByRole('dialog', { name: 'Add quoted parts' });
      const applyReply = picker.getByRole('button', { name: 'Use this reply' });
      await expect(applyReply).toBeVisible();
      await expect(picker.getByText(/RFQ freight 12.37 USD/)).toBeVisible();
      if (original === null) {
        await expect(applyReply).toBeDisabled();
        await expect(picker.getByText(/Choose a reply with freight left blank/)).toBeVisible();
      } else {
        const search = picker.getByRole('searchbox', { name: 'Search by part or request' });
        await expect(search).toBeFocused();
        await search.fill('NO-SUCH-RFQ');
        await expect(applyReply).toHaveCount(0);
        await expect(picker.getByText('No matching replies in these results.')).toBeVisible();
        await expect(applyReply).toHaveCount(0);
        await search.fill('RFQ ' + line.request_id);
        await expect(applyReply).toBeEnabled();
        await expect(applyReply).toHaveAccessibleName('Use this reply · ' + line.part_number);
        await picker.getByRole('button', { name: 'Clear search' }).press('Enter');
        await expect(search).toBeFocused();
        await expect(search).toHaveValue('');
        await expect(applyReply).toBeEnabled();
        await applyReply.click();
      }
      await picker.getByRole('button', { name: 'Done' }).click();
      await expect(fee).toHaveValue(original ?? '');
      await expect(page.getByText(/Confirm freight above/)).toHaveCount(0);
      expect(service.writes).toHaveLength(0);
    },
  );
}

test(
  'a received PO with saved freight to review never asks the buyer to edit a locked amount @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const order = receivingAmendment(null);
    order.document.freight_review = true;
    const line = order.document.lines[0];
    line.offer.freight = '12.37';
    line.offer.order_units = '5';
    line.offer.quoted_total = '108.75';
    const service = await mockPurchaseOrders(page, { initialOrder: order });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await expect(page.getByLabel(/Confirmed freight/)).toHaveJSProperty('readOnly', true);
    await expect(page.getByText(/Confirm freight above/)).toHaveCount(0);
    await expect(page.getByText(/Choose a reply with freight left blank/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit for approval' })).toBeDisabled();
    const instructions = page.getByLabel('Supplier instructions');
    await instructions.fill('Please call before delivery.');
    await page.getByRole('button', { name: 'Why is freight locked?' }).click();
    const step = page.locator('.guide-steps [aria-current="step"]');
    await expect(step).toContainText('Check freight after receiving');
    await expect(step).toContainText('next receipt');
    await page.getByRole('button', { name: 'Return to task' }).click();
    await expect(instructions).toHaveValue('Please call before delivery.');
    expect(service.writes).toHaveLength(0);
  },
);

test(
  'split delivery freight stays separate from a supplier invoice @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }, info) => {
    await page.addInitScript(() => {
      window.__detachedPreview = true;
    });
    const initial = recordedOrder();
    initial.freight_summary = {
      approved: '12.00',
      assigned: '12.00',
      extra: '0.00',
      remaining: '0.00',
    };
    initial.receipts[0].freight_charged = '12.00';
    initial.receipts.at(-1)!.freight_charged = '0.00';
    const service = await mockPurchaseOrders(page, {
      initialOrder: initial,
      onAction(order, { invoice, receipt, reason }) {
        if (invoice) {
          order.freight_summary!.invoices = [
            { ...invoice, assigned: '12.00', difference: '8.00', revision: order.revision },
          ];
        } else if (receipt) {
          order.receipts.push({
            ...receipt,
            receiver_number: '000521',
            actor: 'Receiving',
            recorded_at: '2026-12-14T15:00:00Z',
            operation: 'receive_po',
            freight_charged: '3.50',
            extra_freight: '3.50',
            reason: reason ?? '',
          });
          order.freight_summary = { ...order.freight_summary!, extra: '3.50', assigned: '15.50' };
          order.status = 'received';
          order.balances[0].usable_quantity = '16';
          order.balances[0].open_quantity = '0';
        }
      },
    });
    const capture = async (file: string) => {
      if (process.env.COMPANION_FREIGHT_SCREENSHOTS)
        await page.screenshot({ path: info.outputPath(file + '.png') });
    };
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Receive 000071' }).click();
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    const receive = dialog.getByRole('button', { name: 'Receive into stock' });
    const slip = dialog.getByLabel('Packing slip', { exact: true });
    await slip.fill('S-092');
    await expect(dialog.getByText('Freight this delivery')).toBeVisible();
    await expect(dialog.getByText('0.00 USD', { exact: true }).first()).toBeVisible();
    await expect(receive).toBeEnabled();
    await expect(dialog.getByText(/pc\/MRP practice copy · Usable stock/)).toBeInViewport({
      ratio: 0.99,
    });
    await capture('delivery');
    await dialog.getByRole('button', { name: 'Add extra freight' }).click();
    await dialog.getByLabel('Extra freight (USD)').fill('3.50');
    await dialog.getByLabel('Reason').fill('Express delivery');
    const approval = dialog.getByLabel(/I approve/);
    await expect(receive).toBeDisabled();
    await approval.check();
    await expect(approval).toBeInViewport();
    await expect(receive).toBeEnabled();
    await slip.fill('S-093');
    await expect(approval).not.toBeChecked();
    await expect(receive).toBeDisabled();
    await approval.check();
    await expect(dialog.getByText(/pc\/MRP practice copy · Usable stock/)).toBeInViewport({
      ratio: 0.99,
    });
    await capture('approval');
    await receive.click();
    await expect(dialog).not.toBeVisible();
    expect(service.actions[0].extra_freight).toEqual({
      amount: '3.50',
      reviewed_shipment_total: '3.50',
    });
    await page.getByRole('button', { name: 'Compare invoice' }).click();
    const invoice = page.getByRole('dialog', { name: 'Compare invoice freight' });
    await invoice.getByLabel('Supplier invoice').fill('BILL-12');
    await invoice.getByLabel('Invoice freight (USD)').fill('20');
    await invoice.getByLabel(/000117/).check();
    await expect(invoice.locator('label').filter({ hasText: '000117' })).toBeInViewport({
      ratio: 0.99,
    });
    await expect(invoice.getByText('8.00 USD above receiver freight')).toBeVisible();
    await expect(invoice.getByText('8.00 USD above receiver freight')).toBeInViewport();
    await expect(
      invoice.getByText('000071 · ' + service.order()!.receipts.at(-1)!.received_date).last(),
    ).toBeAttached();
    await capture('invoice');
    await invoice.getByRole('button', { name: 'Save comparison' }).click();
    await expect(invoice).not.toBeVisible();
    expect(service.actions[1]).toMatchObject({
      action: 'compare_freight',
      invoice: { amount: '20.00', reference: 'BILL-12', receivers: ['000117'] },
    });
    await expect(page.getByText('8.00 USD above receiver freight')).toBeVisible();
    await page.getByText('8.00 USD above receiver freight').scrollIntoViewIfNeeded();
    await capture('review');
    await page.getByLabel('Freight to review').check();
    await expect(
      page.getByRole('button', { name: 'Correct comparison for BILL-12' }),
    ).toBeVisible();
  },
);

test(
  'earlier receiver freight is checked in pc/MRP without applying a new receipt @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const initialOrder = recordedOrder();
    initialOrder.freight_summary = {
      approved: '12.00',
      assigned: null,
      remaining: null,
      extra: '0.00',
    };
    const service = await mockPurchaseOrders(page, {
      initialOrder,
      onAction(order, command) {
        expect(command.action).toBe('reconcile_freight');
        order.freight_summary = {
          approved: '12.00',
          assigned: '12.00',
          remaining: '0.00',
          extra: '0.00',
        };
        order.receipts[0].freight_charged = '12.00';
        order.receipts.at(-1)!.freight_charged = '0.00';
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const check = page.getByRole('button', { name: 'Check freight in pc/MRP' });
    await check.click();
    await expect(check).toHaveCount(0);
    await page.getByRole('button', { name: 'Receive 000071' }).click();
    const receive = page.getByRole('dialog', { name: 'Receive 000071' });
    await expect(receive.getByText('0.00 USD', { exact: true }).first()).toBeVisible();
    expect(service.actions.map((command) => command.action)).toEqual(['reconcile_freight']);
  },
);

test(
  'Inventory supplier shortcut starts the RFQ with the stock shortage and only the chosen supplier @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await mockPurchaseOrders(page);
    await page.goto('/');
    const part = 'FAB-001';
    const row = { ...planningRows(1)[0], partno: part };
    await page.evaluate((row) => {
      window.__purchasingFixture = { rows: [row] };
    }, row);
    await loadCatalog(page, catalog(part));
    await page.getByRole('button', { name: 'Find FAB-001 in Inventory', exact: true }).click();
    const drawer = page.getByRole('complementary', { name: 'Part details' });
    await drawer.getByRole('tab', { name: 'Purchasing' }).click();
    await drawer.getByRole('button', { name: 'Request quote from Third Supply' }).click();
    await expect(page.getByLabel('Requested quantity for FAB-001')).toHaveValue('7');
    await expect(
      page.getByText('At selection · 7 EA short · Suggested buy 1 PACK (10 EA)'),
    ).toBeVisible();
    await expect(page.getByLabel('Stock unit for FAB-001')).toHaveValue('EA');
    const recipients = page.getByRole('region', { name: 'Quote request preview' });
    await expect(recipients).toContainText('Third Supply');
    await expect(recipients).not.toContainText('First Supply');
    await page.getByLabel('Requested quantity for FAB-001').fill('8.5');
    await openServiceWorkflow(page, 'Inventory');
    await drawer.getByRole('button', { name: 'Request quote for FAB-001' }).click();
    await expect(page.getByLabel('Requested quantity for FAB-001')).toHaveValue('8.5');
    await expect(recipients).toContainText('Third Supply');
  },
);

test(
  'inspection previews separate count errors, release and return at short heights @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1024, height: 540 });
    await page.addInitScript(() => {
      window.__detachedPreview = true;
    });
    const service = await mockPurchaseOrders(page, { initialOrder: inspectionOrder() });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const receiving = page.getByRole('region', { name: 'Receiving', exact: true });
    await expect(receiving).toContainText('Detached pc/MRP practice copy');
    await expect(receiving).toContainText('Keep rejected pieces on Hold until handoff');
    for (const [action, amount, effect, confirm] of [
      ['Return to vendor', '2', '0 EA usable · 8 EA on Hold · 0 EA due', 'Return to vendor'],
      ['Return to vendor', '10', '0 EA usable · 0 EA on Hold · 0 EA due', 'Return to vendor'],
      ['Release', '8', '8 EA usable · 2 EA on Hold · 0 EA due', 'Release to stock'],
      ['Correct', '2', '0 EA usable · 8 EA on Hold · 2 EA due', 'Correct receipt'],
    ]) {
      await receiving
        .getByRole('button', { name: action + ' 000071 from receiver 000117' })
        .click();
      const dialog = page.getByRole('dialog', { name: action + ' 000071' });
      await dialog.getByLabel(/Quantity (from inspection|to subtract)/).fill(amount);
      const preview = dialog.getByRole('status');
      await expect(preview).toContainText('Preview only');
      await expect(preview).toContainText(effect);
      await expect(dialog).toContainText('Receiver 000117 · Packing slip 00081');
      await preview.scrollIntoViewIfNeeded();
      await expect(preview).toBeInViewport();
      await expect(dialog.getByRole('button', { name: confirm, exact: true })).toBeInViewport();
      if (action === 'Return to vendor') {
        await expect(dialog).toContainText('Verify pickup separately');
        await expect(dialog).toContainText('No credit or payment');
      }
      if (process.env.COMPANION_PO_SCREENSHOTS === '1')
        await page.screenshot({ path: info.outputPath(action + '-' + amount + '.png') });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
    }
    expect(service.actions).toEqual([]);
  },
);

test(
  'a lost return reply reads back one debit without implying pickup or credit @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1100, height: 600 });
    let checks = 0;
    const service = await mockPurchaseOrders(page, {
      initialOrder: inspectionOrder(),
      lostReceipt(order, command, id) {
        if (++checks === 1) return order;
        const result = structuredClone(order);
        const balance = result.balances[0];
        balance.rejected_quantity = '2';
        balance.held_quantity = balance.holds[0].quantity = '8';
        balance.holds[0].correction_block = 'hold_processed';
        result.revision = '8';
        result.history.unshift({
          ...order.history[0],
          action: 'reject_receipt',
          reason: command.reason!,
          revision: result.revision,
        });
        result.receipts.push({
          ...command.receipt!,
          receiver_number: '000117',
          debit_number: '000984',
          operation: 'reject_receipt',
          command_id: id,
          posted_revision: '8',
          actor: 'Receiving',
          recorded_at: '2026-12-14T15:00:00Z',
          reason: command.reason!,
        });
        return result;
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page
      .getByRole('button', { name: 'Return to vendor 000071 from receiver 000117' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Return to vendor 000071' });
    await expect(dialog).toContainText('Verify pc/MRP destination');
    await dialog.getByLabel('Quantity from inspection').fill('2');
    await dialog.getByLabel('Inspection date').fill('2026-12-14');
    await dialog.getByLabel('Reason').fill('Coating damage');
    await dialog.getByRole('button', { name: 'Return to vendor', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Do not post it again');
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Check order' }).click();
    const review = page.getByRole('region', { name: 'Receipt review 000071' });
    await expect(review).toContainText('Debit 000984');
    await expect(review).toContainText('0 EA usable · 8 EA on Hold');
    await expect(review).toContainText('0 EA due on this line');
    await expect(review).toContainText('Pickup unconfirmed');
    await expect(review).toContainText('Credit expected');
    await review.scrollIntoViewIfNeeded();
    expect(await review.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    if (process.env.COMPANION_PO_SCREENSHOTS === '1')
      await page.screenshot({ path: info.outputPath('return-review.png') });
    service.versions.set('6', inspectionOrder());
    await page
      .locator('.po-panel .po-details summary')
      .filter({ hasText: /History · \d+ events?/ })
      .click();
    await page.getByRole('button', { name: 'Revision 6', exact: true }).click();
    const earlier = page.getByRole('dialog', { name: 'Order revision 6' });
    await expect(earlier).toContainText('Historical · Revision 6');
    await expect(earlier).toContainText('10 EA on Hold');
    await expect(earlier).not.toContainText('Debit 000984');
    await expect(
      earlier.getByRole('button', { name: /Return to vendor|Record supplier/ }),
    ).toHaveCount(0);
    if (process.env.COMPANION_PO_SCREENSHOTS === '1')
      await page.screenshot({ path: info.outputPath('return-before-debit.png') });
    expect(checks).toBe(2);
    expect(service.actions.map((item) => item.action)).toEqual(['reject_receipt']);
  },
);

test(
  'a verified no-charge replacement clears only the accepted quantity without receiving it twice @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const initialOrder = recordedOrder();
    const debit = initialOrder.receipts.find((item) => item.debit_number)!;
    delete debit.replacement_order_id;
    debit.credit = { resolution: 'replacement_agreement', reference: 'NCR-9' };
    debit.replacement_open_quantity = '2';
    const proof = { po_number: '002081', receiver_number: '000123', packing_slip: 'RET-27' };
    let supported = true;
    const service = await mockPurchaseOrders(page, {
      initialOrder,
      replacementMatches() {
        if (!supported) return undefined;
        return {
          debit_number: '000984',
          limited: false,
          deliveries: [
            {
              po_number: '002083',
              receiver_number: '000126',
              packing_slip: 'RET-28',
              stock_quantity: '2',
              received_date: '2026-12-15',
            },
            { ...proof, stock_quantity: '1', received_date: '2026-12-14' },
          ],
        };
      },
      onAction(order, command) {
        const returned = order.receipts.find((r) => r.debit_number === command.debit_number)!;
        expect(command.replacement_delivery).toEqual(proof);
        returned.replacement_deliveries = [
          {
            ...proof,
            stock_quantity: '1',
            received_date: '2026-12-14',
            order_id: '102',
            posted_revision: '6',
            linked_by: 'A. Receiver',
            linked_at: '2026-12-14T15:00:00Z',
          },
        ];
        returned.replacement_open_quantity = '1';
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const tabs = page.getByRole('navigation', { name: 'Purchase order views' });
    await tabs.getByRole('button', { name: 'Replacements', exact: true }).click();
    const list = page.getByRole('complementary', { name: 'Purchase order list' });
    const row = list.getByRole('button', { name: /002071/ });
    await expect(row).toContainText('000071 · 2 EA still due');
    await expect(row).toContainText('NCR-9');
    await row.click();
    const review = page.getByRole('region', { name: 'Receipt review 000071' });
    await expect(review).toContainText('No delivery linked');
    await expect(review).toContainText('Agreement adds no stock');
    await expect(page.getByRole('button', { name: 'Create replacement draft' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Link delivery', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Link replacement delivery' });
    const submit = dialog.getByRole('button', { name: 'Link verified delivery' });
    const choices = dialog.getByRole('combobox', { name: 'Matching deliveries' });
    await expect(choices.locator('option')).toHaveCount(3);
    await expect(choices.locator('option').last()).toContainText(/1 EA.*14.*2026.*002081.*000123/);
    await expect(dialog.getByLabel('Replacement PO')).toHaveValue('');
    await expect(submit).toBeDisabled();
    await choices.selectOption('002081-000123');
    await expect(dialog.getByLabel('Replacement PO')).toHaveValue('002081');
    await expect(dialog.getByLabel('Receiver number')).toHaveValue('000123');
    await expect(dialog.getByLabel('Packing slip')).toHaveValue('RET-27');
    expect(service.actions).toEqual([]);
    await dialog.getByLabel('Replacement PO').fill('002071');
    await expect(choices).toHaveValue('');
    await expect(submit).toBeDisabled();
    await expect(dialog.getByText('Use a different PO', { exact: false })).toBeVisible();
    await choices.selectOption('002081-000123');
    supported = false;
    await submit.click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toContainText('000071 · 1 EA still due');
    await expect(page.getByRole('button', { name: 'PO 002081 · Receiver 000123' })).toBeVisible();
    await expect(review).toContainText('1 EA accepted · Slip RET-27');
    await expect(review).toContainText('1 EA still due');
    await expect(review).toContainText('Do not receive again');
    if (process.env.COMPANION_PO_SCREENSHOTS === '1') {
      await review.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('replacement-link.png') });
    }
    expect(service.actions).toMatchObject([
      {
        action: 'link_replacement',
        debit_number: '000984',
        replacement_delivery: {
          po_number: '002081',
          receiver_number: '000123',
          packing_slip: 'RET-27',
        },
      },
    ]);
    expect(service.order()?.balances).toEqual(initialOrder.balances);
    // On an older worker the previous revision's matches must disappear. Manual entry still works.
    await page.getByRole('button', { name: 'Link delivery', exact: true }).click();
    await expect(dialog.getByText('Checking for matching deliveries…')).toHaveCount(0);
    await expect(choices).toHaveCount(0);
    await dialog.getByLabel('Replacement PO').fill('002084');
    await dialog.getByLabel('Receiver number').fill('000127');
    await dialog.getByLabel('Packing slip').fill('RET-29');
    await expect(submit).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(service.actions).toHaveLength(1);
  },
);

test(
  'a declined receipt keeps reviewed details on the current revision and never retries itself @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page, {
      initialOrder: recordedOrder(),
      receiptOutcomes: ['conflict', 'unavailable'],
      onAction(order, { receipt }) {
        if (!receipt) throw new Error('Expected the corrected receipt');
        order.receipts.push({
          ...receipt,
          receiver_number: '000120',
          operation: 'receive_po',
          freight_charged: '0.00',
          actor: 'A. Receiver',
          recorded_at: '2026-12-14T15:00:00Z',
          reason: '',
        });
        order.balances[0].held_quantity = '5';
        order.balances[0].open_quantity = '3';
        order.balances[0].holds.push({
          packing_slip: receipt.packing_slip,
          received_date: receipt.received_date,
          receiver_number: '000120',
          quantity: receipt.stock_quantity,
        });
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Receive 000071' }).click();
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    const slip = dialog.getByLabel('Packing slip');
    const quantity = dialog.getByLabel('Quantity received');
    const date = dialog.getByLabel('Received date');
    const hold = dialog.getByLabel('Hold for inspection');
    const post = dialog.getByRole('button', { name: 'Receive into inspection' });
    const review = dialog.getByLabel(/I reviewed the receipt/);
    await quantity.fill('3');
    await date.fill('2026-12-14');
    await hold.check();
    await slip.fill('1'.repeat(21));
    await expect(slip).toHaveValue('1'.repeat(21));
    await expect(post).toBeDisabled();
    await expect(dialog.getByRole('alert')).toContainText('20 characters');
    await slip.fill('S-漢');
    await expect(dialog.getByRole('alert')).toContainText('Windows-1252');
    await expect(post).toBeDisabled();
    expect(service.actions).toHaveLength(0);
    await slip.fill('S-092');
    await post.click();
    await expect(dialog.getByRole('alert')).toContainText('packing slip is already recorded');
    await expect(slip).toHaveValue('S-092');
    await expect(quantity).toHaveValue('3');
    await expect(date).toHaveValue('2026-12-14');
    await expect(hold).toBeChecked();
    await expect(post).toBeDisabled();
    expect(service.actions).toHaveLength(1);
    await slip.fill('S-093');
    await review.check();
    await post.click();
    await expect(dialog.getByRole('alert')).toContainText('unavailable');
    await expect(review).not.toBeChecked();
    await expect(post).toBeDisabled();
    expect(service.actions).toHaveLength(2);
    await review.check();
    await post.click();
    await expect(dialog).not.toBeVisible();
    expect(service.actions.map((input) => input.expected_revision)).toEqual(['16', '18', '20']);
    expect(new Set(service.commandIds).size).toBe(3);
    expect(service.actions[2].receipt).toEqual(service.actions[1].receipt);
    expect(service.order()?.receipts.at(-1)).toMatchObject({
      packing_slip: 'S-093',
      stock_quantity: '3',
      received_date: '2026-12-14',
      area: 'Hold',
    });
  },
);

for (const removed of ['accept_receipt', 'reject_receipt'] as const) {
  test(
    'a declined receipt keeps Hold selected but blocks retry without ' + removed + ' @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }) => {
      const service = await mockPurchaseOrders(page, {
        initialOrder: recordedOrder(),
        receiptOutcomes: ['unavailable'],
      });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      await page.getByRole('button', { name: 'Receive 000071' }).click();
      const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
      const hold = dialog.getByLabel('Hold for inspection');
      const post = dialog.getByRole('button', { name: 'Receive into inspection' });
      const review = dialog.getByLabel(/I reviewed the receipt/);
      await dialog.getByLabel('Packing slip').fill('S-094');
      await dialog.getByLabel('Received date').fill('2026-12-14');
      await dialog.getByLabel('Quantity received').fill('3');
      await hold.check();
      service.delivery.operations = service.delivery.operations.filter((op) => op !== removed);
      await post.click();
      await expect(dialog).toContainText('Hold is no longer available');
      await expect(hold).toBeChecked();
      await review.check();
      await expect(post).toBeDisabled();
      await dialog.getByLabel('Quantity received').press('Enter');
      await expect(hold).toBeChecked();
      await hold.uncheck();
      await expect(hold).toBeDisabled();
      await expect(review).not.toBeChecked();
      const stores = dialog.getByRole('button', { name: 'Receive into stock' });
      await expect(stores).toBeDisabled();
      await review.check();
      await expect(stores).toBeEnabled();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      expect(service.actions).toHaveLength(1);
      expect(service.actions[0].receipt?.area).toBe('Hold');
    },
  );
}

test(
  'a lost receipt on the awarded quote keeps the same PO, balance and one freight charge @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const quote = structuredClone(demoQuote);
    quote.lines = quote.lines.filter((line) => line.part_number === 'COMP');
    quote.replies = quote.replies.filter((reply) => reply.part_number === 'COMP');
    quote.replies[0].freight = '8.00';
    Object.assign(quote.supplier_totals[0], {
      quoted_lines: 1,
      total_lines: 1,
      quoted_total: '36.50',
      freight: '8.00',
      delivered_total: '44.50',
    });
    quote.supplier_totals[1].total_lines = 1;
    let time = '2026-12-09T13:00:00Z';
    await page.clock.setFixedTime(new Date(time));
    const service = await mockPurchaseOrders(page, {
      now: () => time,
      quote,
      missFirstReceipt: true,
      supportsReceiptReviews: true,
    });
    const click = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: true }).click();
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await click(/RFQ 103/);
    await click('Create draft PO for North Supply');
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await page.getByLabel('Requested delivery').fill('2026-12-11');
    await click('Submit for approval');
    await click('Approve and issue to pc/MRP');
    const heading = page.getByRole('heading', { name: 'PO 004159', exact: true });
    await expect(heading).toBeVisible();
    const issued = structuredClone(service.order()!);
    expect(issued).toMatchObject({
      order_id: '44',
      po_number: '004159',
      document: {
        supplier_id: 'V1',
        lines: [
          {
            request_id: '103',
            part_number: 'COMP',
            stock_quantity: '10',
            offer: { reference: 'N-422' },
          },
        ],
      },
      receipts: [],
      freight_summary: { approved: '8.00', assigned: '0.00', remaining: '8.00' },
    });
    const lineId = issued.document.lines[0].line_id;
    time = '2026-12-11T14:00:00Z';
    await page.clock.setFixedTime(new Date(time));
    await click('Receiving');
    await click(/PO 004159.*North Supply/);
    const receive = page.getByRole('button', { name: 'Receive COMP', exact: true });
    await receive.click();
    const dialog = page.getByRole('dialog', { name: 'Receive COMP' });
    const quantity = dialog.getByLabel('Quantity received');
    const freight = dialog.locator('.po-freight [aria-live]');
    await expect(quantity).toHaveValue('10');
    await dialog.getByLabel('Received date').fill('2026-12-11');
    await dialog.getByLabel('Packing slip', { exact: true }).fill('PS-206');
    await quantity.fill('5');
    await dialog.getByLabel(/Slip quantity/).fill('6');
    await expect(freight).toHaveText('8.00 USD');
    await dialog.getByRole('button', { name: 'Receive into stock' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Do not post it again');
    await expect(quantity).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Receive into stock' })).toHaveCount(0);
    const commandId = service.commandIds[2];
    expect(service.receiptChecks).toEqual([commandId]);
    expect(service.actions[2]).toMatchObject({
      action: 'receive_po',
      expected_revision: issued.revision,
      receipt: { line_id: lineId, packing_slip: 'PS-206', stock_quantity: '5', area: 'Stores' },
    });
    const accepted = structuredClone(service.order()!);
    expect(accepted).toMatchObject({
      order_id: issued.order_id,
      po_number: issued.po_number,
      status: 'partial',
      receipts: [
        {
          command_id: commandId,
          operation: 'receive_po',
          line_id: lineId,
          packing_slip: 'PS-206',
          stock_quantity: '5',
          freight_charged: '8.00',
        },
      ],
      balances: [{ line_id: lineId, usable_quantity: '5', held_quantity: '0', open_quantity: '5' }],
      freight_summary: { approved: '8.00', assigned: '8.00', remaining: '0.00', extra: '0.00' },
    });
    const writes = [...service.writes];
    await dialog.getByRole('button', { name: 'Check order' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: /PO 004159.*North Supply/ })).toBeVisible();
    const balances = page.getByRole('table', { name: 'Receipt balances' });
    const expected = ['10 EA', '5 EA', '0 EA', '0 EA', '5 EA', 'Receive'];
    await expect(balances.getByRole('cell')).toHaveText(expected);
    await page.getByText('Receipt history · 1', { exact: true }).click();
    await expect(page.getByText(/Receiver 000113 · Slip PS-206 · Stores/)).toContainText(
      'Freight 8.00 USD',
    );
    await receive.click();
    await expect(quantity).toHaveValue('5');
    await expect(freight).toHaveText('0.00 USD');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await page
      .locator('.po-workspace')
      .getByRole('button', { name: 'Refresh', exact: true })
      .click();
    await expect(page.getByRole('button', { name: /PO 004159.*North Supply/ })).toContainText(
      'Partly received',
    );
    await expect(balances.getByRole('cell')).toHaveText(expected);
    expect(service.receiptChecks).toEqual([commandId, commandId]);
    expect(service.actions.map((action) => action.action)).toEqual([
      'submit',
      'approve_issue',
      'receive_po',
    ]);
    expect(service.writes).toEqual(writes);
    expect(service.order()).toEqual(accepted);
  },
);

test(
  'a lost receipt keeps the entered details and Check order only reads the original command @unattended @help-recovery',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    let checks = 0;
    const service = await mockPurchaseOrders(page, {
      initialOrder: recordedOrder(),
      lostReceipt(order, command, id) {
        checks++;
        if (checks === 1) return order;
        return {
          ...order,
          revision: '18',
          receipts: [
            ...order.receipts,
            {
              ...command.receipt!,
              command_id: id,
              receiver_number: '000120',
              posted_revision: '18',
              operation: 'receive_po',
              freight_charged: '0.00',
              actor: 'A. Receiver',
              recorded_at: '2026-12-14T15:00:00Z',
              reason: '',
            },
          ],
          balances: order.balances.map((balance) => ({
            ...balance,
            held_quantity: '5',
            open_quantity: '3',
            holds: [
              ...balance.holds,
              {
                packing_slip: 'S-095',
                received_date: '2026-12-14',
                receiver_number: '000120',
                quantity: '3',
              },
            ],
          })),
        };
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Receive 000071' }).click();
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    const quantity = dialog.getByLabel('Quantity received');
    const slip = dialog.getByLabel('Packing slip');
    const date = dialog.getByLabel('Received date');
    const hold = dialog.getByLabel('Hold for inspection');
    await quantity.fill('3');
    await slip.fill('S-095');
    await date.fill('2026-12-14');
    await hold.check();
    await dialog.getByRole('button', { name: 'Receive into inspection' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Do not post it again');
    await expect(quantity).toHaveValue('3');
    await expect(slip).toHaveValue('S-095');
    await expect(date).toHaveValue('2026-12-14');
    await expect(hold).toBeChecked();
    for (const field of [quantity, slip, date, hold]) await expect(field).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Receive into inspection' })).toHaveCount(0);
    const explain = dialog.getByRole('button', { name: 'Help with a lost reply' });
    await expect(explain).toBeVisible();
    await explain.click();
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    const step = help.getByRole('heading', { name: 'Check the original order' });
    await expect(step).toBeFocused();
    await expect(step).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(explain).toBeFocused();
    await expect(quantity).toHaveValue('3');
    await expect(slip).toHaveValue('S-095');
    await expect(date).toHaveValue('2026-12-14');
    await expect(hold).toBeChecked();
    expect(checks).toBe(1);
    expect(service.actions.map((action) => action.action)).toEqual(['receive_po']);
    await dialog.getByRole('button', { name: 'Check order' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole('table', { name: 'Receipt balances' })).toContainText('5 EA');
    expect(checks).toBe(2);
    expect(service.actions.map((action) => action.action)).toEqual(['receive_po']);
  },
);

test(
  'an unrelated change after a lost receipt stays unresolved across repeated checks and a refresh @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    let checks = 0;
    const service = await mockPurchaseOrders(page, {
      initialOrder: recordedOrder(),
      lostReceipt(order) {
        checks++;
        return {
          ...order,
          revision: '17',
          history: [
            {
              action: 'acknowledge',
              revision: '17',
              status: order.status,
              actor: 'Another buyer',
              reason: '',
              recorded_at: '2026-12-14T15:00:00Z',
            },
          ],
        };
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Receive 000071' }).click();
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    await dialog.getByLabel('Packing slip').fill('S-096');
    await dialog.getByRole('button', { name: 'Receive into stock' }).click();
    await dialog.getByRole('button', { name: 'Check order' }).click();
    await expect.poll(() => checks).toBe(2);
    await expect(dialog.getByRole('alert')).toContainText('Do not post it again');
    await expect(dialog.getByLabel('Packing slip')).toHaveValue('S-096');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Check order' })).toBeInViewport();
    await page
      .locator('.po-workspace')
      .getByRole('button', { name: 'Refresh', exact: true })
      .click();
    await expect(page.getByText(/Packing slip S-096/)).toBeVisible();
    await page.getByRole('button', { name: 'Check order' }).click();
    await expect.poll(() => checks).toBe(3);
    await expect(page.getByText(/Do not post it again/)).toBeVisible();
    expect(service.actions.map((action) => action.action)).toEqual(['receive_po']);
  },
);

test(
  'a lost PO amendment freezes the original until the order confirms it @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const initialOrder = recordedOrder();
    initialOrder.status = 'approved';
    initialOrder.document.change = 'amend_po';
    let checks = 0;
    const service = await mockPurchaseOrders(page, {
      initialOrder,
      lostIssue(order) {
        if (++checks === 1) return order;
        return {
          ...order,
          status: 'partial',
          revision: '18',
          issued_revision: '18',
          history: [
            { ...order.history[0], revision: '18', status: 'partial', action: 'amend_po' },
            ...order.history,
          ],
        };
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const amend = page.getByRole('button', { name: 'Amend in pc/MRP' });
    await amend.click();
    await expect(page.getByRole('alert')).toContainText(
      'Amendment unconfirmed. Do not post it again.',
    );
    await expect(page.getByRole('heading', { name: 'PO ' + initialOrder.po_number })).toBeVisible();
    await expect(amend).toHaveCount(0);
    await expect(page.getByText(/Approved · release required/i)).toHaveCount(0);
    await page.getByRole('button', { name: 'Check order' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.po-panel .po-stage').first()).toHaveText('Partly received');
    await page
      .locator('.po-panel .po-details summary')
      .filter({ hasText: /History · \d+ events?/ })
      .click();
    await expect(page.getByText('Amendment posted', { exact: true })).toBeVisible();
    expect(service.actions.map((a) => a.action)).toEqual(['issue']);
    expect(checks).toBe(2);
  },
);

test(
  'an uncertain receipt offers verification only, never the declined receipt form @unattended @help-recovery',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page, {
      initialOrder: recordedOrder(),
      receiptOutcomes: ['unknown'],
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const receive = page.getByRole('button', { name: 'Receive 000071' });
    await receive.click();
    const dialog = page.getByRole('dialog', { name: 'Receive 000071' });
    await dialog.getByLabel('Packing slip').fill('S-094');
    await dialog.getByRole('button', { name: 'Receive into stock' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(receive).toHaveCount(0);
    const check = page.getByRole('region', { name: 'Check original posting' });
    await expect(check).toContainText('Receipt');
    await expect(check).toContainText('packing slip');
    await expect(check).toContainText('Do not receive it again');
    await expect(check).toBeInViewport({ ratio: 0.95 });
    await expect(check.getByRole('button', { name: 'Check pc/MRP' })).toBeInViewport();
    const explain = check.getByRole('button', { name: 'Help with verification' });
    await expect(explain).toBeVisible();
    await explain.click();
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    await expect(help.getByRole('heading', { name: 'Check before retrying' })).toBeFocused();
    await help.getByRole('button', { name: 'Return to task' }).click();
    await expect(explain).toBeFocused();
    expect(service.actions.map((command) => command.action)).toEqual(['receive_po']);
    if (process.env.COMPANION_PO_SCREENSHOTS === '1') {
      await page.screenshot({ path: test.info().outputPath('posting-recovery.png') });
    }
    const history = page
      .locator('.po-panel .po-details')
      .filter({ has: page.getByText(/History ·/) });
    await history.locator('summary').click();
    await expect(history.getByText('Receipt requested', { exact: true })).toBeVisible();
    await expect(history.locator('summary')).toBeInViewport();
    await page.getByRole('button', { name: 'Check pc/MRP' }).click();
    await expect.poll(() => service.actions.map((c) => c.action)).toEqual(['receive_po', 'verify']);
    await expect(receive).toHaveCount(0);
  },
);

test(
  'buyer searches clear the previous PO and its actions until a matching result opens @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const heading = page.getByRole('heading', { name: 'PO 002071' });
    const confirm = page.getByRole('button', { name: 'Record supplier confirmation' });
    const search = page.getByRole('searchbox', { name: 'Find purchase orders' });
    await expect(heading).toBeVisible();
    await search.fill('No such supplier');
    await expect(page.getByText('No orders in this view.')).toBeVisible();
    await expect(heading).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'No matching orders' })).toBeVisible();
    await search.fill('000071');
    await expect(heading).toBeVisible();
    await expect(confirm).toBeVisible();
    expect(service.searches.at(-1)?.search).toBe('000071');
    expect(service.actions).toHaveLength(0);
  },
);

test(
  'buyer can keep unsaved draft edits when starting a different order search @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    const terms = page.getByLabel('Payment terms');
    await terms.fill('Net 30');
    const search = page.getByRole('searchbox', { name: 'Find purchase orders' });
    const locale = page.locator('.workspace-language select');
    await locale.selectOption('es');
    await search.fill('Different order');
    const spanish = page.getByRole('dialog', {
      name: '¿Descartar los cambios sin guardar de la orden de compra?',
    });
    await expect(
      spanish.getByText('El último borrador guardado seguirá disponible.'),
    ).toBeVisible();
    await expect(
      spanish.getByRole('button', { name: 'Descartar cambios sin guardar' }),
    ).toBeVisible();
    await spanish.getByRole('button', { name: 'Seguir editando' }).click();
    await locale.selectOption('en');
    const prompt = page.getByRole('dialog', { name: 'Discard unsaved order edits?' });
    await expect(terms).toHaveValue('Net 30');
    await expect(search).toHaveValue('');
    await search.fill('Different order');
    await prompt.getByRole('button', { name: 'Discard unsaved edits' }).click();
    await expect(page.getByRole('heading', { name: 'No matching orders' })).toBeVisible();
    await expect(terms).toHaveCount(0);
    expect(service.writes).toHaveLength(1);
  },
);

test(
  'buyer combines order filters with a search and clears all criteria from an empty result @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const initialOrder = recordedOrder();
    initialOrder.freight_summary = {
      approved: '12.00',
      assigned: '12.00',
      extra: '0.00',
      remaining: '0.00',
    };
    const service = await mockPurchaseOrders(page, { initialOrder });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const heading = page.getByRole('heading', { name: 'PO 002071' });
    const search = page.getByRole('searchbox', { name: 'Find purchase orders' });
    const waiting = page.getByLabel('Awaiting supplier confirmation');
    const freight = page.getByLabel('Freight to review');
    await expect(heading).toBeVisible();
    await search.fill('000071');
    await waiting.check();
    await freight.check();
    await expect(page.getByRole('heading', { name: 'No matching orders' })).toBeVisible();
    await expect(heading).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Record supplier confirmation' })).toHaveCount(0);
    expect(service.searches.at(-1)).toMatchObject({
      search: '000071',
      awaiting_confirmation: true,
      freight_variance_only: true,
    });
    await freight.uncheck();
    await expect(waiting).toBeChecked();
    await expect(search).toHaveValue('000071');
    await expect(heading).toBeVisible();
    await freight.check();
    await waiting.uncheck();
    await expect(freight).toBeChecked();
    await search.clear();
    await expect(
      page.getByRole('heading', { name: 'No orders with freight to review' }),
    ).toBeVisible();
    await waiting.check();
    await search.fill('No such supplier');
    await expect
      .poll(() => service.searches.at(-1))
      .toMatchObject({
        search: 'No such supplier',
        awaiting_confirmation: true,
        freight_variance_only: true,
      });
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(search).toHaveValue('');
    await expect(waiting).not.toBeChecked();
    await expect(freight).not.toBeChecked();
    await expect(heading).toBeVisible();
    expect(service.actions).toHaveLength(0);
  },
);

test(
  'buyer can follow up on unconfirmed orders without losing a part search @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const search = page.getByRole('searchbox', { name: 'Find purchase orders' });
    const waiting = page.getByRole('checkbox', { name: 'Awaiting supplier confirmation' });
    const list = page.getByRole('complementary', { name: 'Purchase order list' });
    await search.fill('000071');
    await expect(list.getByText('Awaiting confirmation')).toBeVisible();
    await waiting.check();
    await expect(search).toHaveValue('000071');
    await expect
      .poll(() => service.searches.at(-1))
      .toMatchObject({
        queue: 'all',
        search: '000071',
        awaiting_confirmation: true,
      });
    await page.getByRole('button', { name: 'Record supplier confirmation' }).click();
    const dialog = page.getByRole('dialog', { name: 'Supplier confirmation · PO 002071' });
    await dialog.getByLabel('Supplier confirmation reference').fill('AC-007');
    await dialog.getByLabel('Acknowledged on').fill('2026-12-09');
    await dialog.getByLabel('Promised delivery').fill('2027-01-05');
    await dialog.getByRole('button', { name: 'Save confirmation' }).click();
    await expect(list.getByText('No orders in this view.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Update confirmation' })).toBeVisible();
    await waiting.uncheck();
    await expect(search).toHaveValue('000071');
    await expect(list.getByText(/Promised.*2027/)).toBeVisible();
    expect(service.order()?.document.lines[0].expected_date).toEqual('2026-12-12');
    expect(service.actions.map((command) => command.action)).toEqual(['acknowledge']);
  },
);

test(
  'buyer turns a chosen supplier into an editable draft, routes it to approval and receives stock @unattended',
  {
    annotation: { type: 'purchasing-enabled' },
  },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page, { missFirstSave: true });
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
    const comparison = page.getByRole('table', { name: 'Supplier replies for COMP' });
    await expect(comparison.getByText('Lowest total')).toBeVisible();
    const start = page.getByRole('button', { name: 'Create draft PO for North Supply' });
    await start.click();
    await expect(page.getByRole('alert')).toContainText('could not be confirmed');
    await start.click();
    await expect(page.getByRole('heading', { name: 'Draft 44' })).toBeVisible();
    expect(service.writes).toHaveLength(1);
    await expect(page.getByText('00041-Z', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Order quantity for COMP')).toHaveValue('2');
    await expect(page.getByText('Catalog · 3.7500 / EA')).toBeVisible();
    await page.getByLabel('Order quantity for COMP').fill('3');
    await expect(page.getByText('Catalog · 3.7500 / EA')).toHaveCount(0);
    await expect(page.getByText('Save to check the catalog price break')).toBeVisible();
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await page.getByLabel('Requested delivery').fill('2027-02-08');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect.poll(() => service.order()?.document.total).toBe('59.25');
    await expect(page.getByText('Catalog · 2.4600 / EA')).toBeVisible();
    await expect(page.getByText('From 3 packs · pc/MRP base currency')).toBeVisible();
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect.poll(() => service.order()?.status).toBe('submitted');
    await page.getByRole('button', { name: 'Awaiting approval', exact: true }).click();
    await page.getByRole('button', { name: 'Approve and issue to pc/MRP' }).click();
    await expect(page.getByRole('heading', { name: 'PO 004159' })).toBeVisible();
    await expect(
      page
        .getByRole('table', { name: 'Purchase order lines' })
        .getByText('00041-Z', { exact: true }),
    ).toBeVisible();
    await expect(page.locator('.po-print-sheet')).toContainText('Supplier item 00041-Z');
    await expect(page.getByText('Catalog · 2.4600 / EA')).toBeVisible();
    await expect(page.locator('.po-print-sheet')).not.toContainText('2.4600');
    await expect(page.locator('.po-print-sheet')).not.toContainText('base currency');
    await page.getByRole('button', { name: 'Receive COMP' }).click();
    const dialog = page.getByRole('dialog', { name: 'Receive COMP' });
    await expect(dialog.getByRole('checkbox', { name: 'Hold for inspection' })).not.toBeChecked();
    await dialog.getByLabel('Packing slip').fill('PACK-001');
    await dialog.getByLabel('Quantity received').fill('4');
    await dialog.getByRole('button', { name: 'Receive into stock' }).click();
    await expect.poll(() => service.order()?.status).toBe('partial');
    expect(service.actions.at(-1)?.receipt?.area).toBe('Stores');
    await expect(page.getByRole('row', { name: /COMP.*11 EA/ })).toBeVisible();
    await page.getByRole('button', { name: 'Buyer report', exact: true }).click();
    const table = page.getByRole('table', { name: 'pc/MRP purchase activity' });
    await expect(
      table.getByRole('row', { name: /000321.*North Supply.*COMP.*13 EA/ }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print report' })).toBeVisible();
  },
);

test(
  'buyer can save a draft and correct pc/MRP quantity limits before submitting @unattended @help-recovery',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    const submit = page.getByRole('button', { name: 'Submit for approval' });
    const packs = page.getByLabel('Order quantity for COMP');
    const feet = page.getByLabel('Order quantity for TUBE');
    await packs.fill('2000000');
    await expect(page.getByText(/COMP.*Stock quantity.*10 million/i)).toBeVisible();
    await expect(packs).toHaveAttribute('aria-invalid', 'true');
    await expect(submit).toBeDisabled();
    await packs.fill('2');
    await feet.fill('1.0001');
    await expect(packs).toHaveAttribute('aria-invalid', 'false');
    await expect(feet).toHaveAttribute('aria-invalid', 'true');
    const recover = page.getByRole('button', { name: 'Help with quantity limits' });
    const writes = service.writes.length;
    await recover.click();
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    await expect(help.getByRole('heading', { name: 'Correct a quantity' })).toBeFocused();
    await help.getByRole('button', { name: 'Return to task' }).click();
    await expect(recover).toBeFocused();
    await expect(feet).toHaveValue('1.0001');
    expect(service.writes).toHaveLength(writes);
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect.poll(() => service.order()?.document.lines[1].purchase_quantity).toBe('1.0001');
    await expect(page.getByText(/TUBE.*Purchase quantity.*three decimal/i)).toBeVisible();
    await expect(submit).toBeDisabled();
    await feet.fill('1.001');
    await expect(feet).toHaveAttribute('aria-invalid', 'false');
    await expect(recover).toHaveCount(0);
    await expect(submit).toBeEnabled();
    expect(service.actions).toHaveLength(0);
  },
);

test(
  'buyer sees an unrepresentable stock cost without rounding the supplier reply @unattended @help-recovery',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const quote = structuredClone(demoQuote);
    quote.replies[0].price = '18.250001';
    quote.replies[0].quoted_total = '36.500002';
    quote.supplier_totals[0].quoted_total = quote.supplier_totals[0].delivered_total = '41.000002';
    const service = await mockPurchaseOrders(page, { quote });
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await expect(page.getByText(/COMP.*per EA.*six decimal.*revised quote/i)).toBeVisible();
    const recover = page.getByRole('button', { name: 'Help with price precision' });
    await recover.click();
    const help = page.getByRole('dialog', { name: 'Documentation & Tutorials' });
    await expect(help.getByRole('heading', { name: 'Check the price conversion' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(recover).toBeFocused();
    await expect(page.getByRole('button', { name: 'Submit for approval' })).toBeDisabled();
    expect(service.order()?.document.lines[0].offer.price).toBe('18.250001');
    expect(service.actions).toHaveLength(0);
  },
);

test(
  'foreign quote keeps the offered prices and can be saved before USD posting @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const quote = structuredClone(demoQuote);
    for (const entry of [...quote.replies, ...quote.supplier_totals]) {
      if (entry.supplier_id === 'V1') entry.currency = 'EUR';
    }
    const service = await mockPurchaseOrders(page, { quote });
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await expect(page.getByText(/only issue.*USD.*supplier/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit for approval' })).toBeDisabled();
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect.poll(() => service.order()?.document.terms).toBe('Net 30');
    const draft = service.order()!;
    expect(draft.status).toBe('draft');
    expect(draft.document.currency).toBe('EUR');
    expect(draft.document.total).toBe('41.00');
    expect(draft.document.lines[0].offer.price).toBe('18.25');
    expect(service.actions).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'Submit for approval' })).toBeDisabled();
  },
);

test(
  'PO retry waits for the buyer after a failed source check @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page, { sourceFailures: ['before', 'during'] });
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await page.getByLabel('Requested delivery').fill('2027-02-08');
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    const issue = page.getByRole('button', { name: 'Approve and issue to pc/MRP' });
    await expect(issue).toBeEnabled();
    const submitted = service.order()?.revision;
    await issue.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Check requested' })).toBeVisible();
    await expect(issue).toBeEnabled();
    expect(service.order()?.revision).toBe(submitted);
    expect(service.order()?.status).toBe('submitted');
    await issue.click();
    await expect(page.getByText(/Your approval was saved/)).toBeVisible();
    const manual = page.getByRole('button', { name: 'Issue to pc/MRP', exact: true });
    await expect(manual).toBeEnabled();
    expect(service.order()?.status).toBe('approved');
    expect(service.order()?.po_number).toBeNull();
    expect(service.actions.map((a) => a.action)).toEqual([
      'submit',
      'approve_issue',
      'approve_issue',
    ]);
    await manual.click();
    await expect(page.getByRole('heading', { name: 'PO 004159' })).toBeVisible();
    await expect(page.getByText(/Your approval was saved/)).toHaveCount(0);
    expect(service.actions.map((a) => a.action)).toEqual([
      'submit',
      'approve_issue',
      'approve_issue',
      'issue',
    ]);
  },
);

test(
  'buyer can approve without a writer and sees the difference between approved and issued @unattended',
  {
    annotation: { type: 'purchasing-enabled' },
  },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page, { onlineWriter: false });
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await page.getByLabel('Requested delivery').fill('2027-02-08');
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByText('Approval only · pc/MRP unavailable')).toBeVisible();
    await expect(page.getByText(/Approval adds no incoming stock/)).toBeVisible();
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect.poll(() => service.order()?.status).toBe('approved');
    await expect(page.getByText(/Approved · release required/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Issue to pc/MRP' })).toBeDisabled();
    await expect(page.getByText(/Approval adds no incoming stock/)).toBeVisible();
    await page.getByRole('button', { name: 'Approved', exact: true }).click();
    await expect(page.getByText(/Approval adds no incoming stock/)).toBeVisible();
    expect(service.actions.map((item) => item.action)).toEqual(['submit', 'approve']);
    expect(service.order()?.po_number).toBeNull();
  },
);

test(
  'a missing inspection reply stays visible on a connection without posting @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }, testInfo) => {
    const initialOrder = recordedOrder();
    initialOrder.status = 'uncertain';
    initialOrder.pending_operation = 'reject_receipt';
    const service = await mockPurchaseOrders(page, { onlineWriter: false, initialOrder });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: 'Needs verification', exact: true }).click();
    const check = page.getByRole('region', { name: 'Check original posting' });
    await expect(check).toContainText('Supplier return');
    await expect(check).toContainText('debit');
    await expect(check).toContainText('original connection');
    await expect(check).toContainText('Production posting disabled');
    await expect(page.getByText(/Last confirmed balances/)).toBeVisible();
    const review = page.getByRole('region', { name: 'Receipt review 000071' });
    await expect(review).toContainText('Credit received · CN-005');
    await expect(review).toContainText('Pickup unconfirmed');
    await expect(check.getByRole('button', { name: 'Check pc/MRP' })).toBeDisabled();
    await expect(page.getByRole('heading', { name: 'PO ' + initialOrder.po_number })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^(Receive |Repeat as draft|Return to vendor)/ }),
    ).toHaveCount(0);
    expect(await check.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    if (process.env.COMPANION_PO_SCREENSHOTS === '1')
      await page.screenshot({ path: testInfo.outputPath('pending-return.png') });
    expect(service.actions).toEqual([]);
  },
);

for (const [change, summary] of [
  ['amend_po', 'Approval alone leaves the issued PO unchanged'],
  ['cancel_po', 'Approval alone leaves the open balance in place'],
] as const) {
  test(
    'approval alone keeps the issued order unchanged for ' + change + ' @unattended',
    { annotation: { type: 'purchasing-enabled' } },
    async ({ page }, testInfo) => {
      const initialOrder = recordedOrder();
      initialOrder.status = 'approved';
      initialOrder.document.change = change;
      const service = await mockPurchaseOrders(page, { onlineWriter: false, initialOrder });
      await page.goto('/');
      await openServiceWorkflow(page, 'Purchase orders');
      await expect(page.getByText(summary, { exact: false })).toBeVisible();
      await expect(page.getByText(/Approval adds no incoming stock/)).toHaveCount(0);
      const firstOrder = page.locator('.po-summary').first();
      const view = page.viewportSize();
      if (view && view.width >= 700 && view.height >= 475) {
        await expect(firstOrder.locator('b')).toBeInViewport({ ratio: 0.95 });
      } else {
        await firstOrder.scrollIntoViewIfNeeded();
      }
      await expect(firstOrder.locator('span').first()).toBeInViewport({ ratio: 0.9 });
      await firstOrder.locator('span').first().click({ trial: true });
      await expect(
        page.getByRole('heading', { name: 'PO ' + initialOrder.po_number }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', {
          name: change === 'amend_po' ? 'Amend in pc/MRP' : 'Cancel in pc/MRP',
        }),
      ).toBeDisabled();
      if (process.env.COMPANION_PO_SCREENSHOTS === '1')
        await page.screenshot({ path: testInfo.outputPath(change + '.png') });
      expect(service.actions).toEqual([]);
    },
  );
}

test(
  'blanket approvals are separate from scheduled releases and never issue supply @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await page.getByRole('checkbox', { name: 'Blanket agreement' }).check();
    await page.getByLabel('Order quantity for COMP').fill('10');
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await page.getByLabel('Release through', { exact: true }).fill('2089-12-31');
    await page.getByLabel('Contract reference', { exact: true }).fill('B-740');
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByRole('button', { name: 'Approve agreement' })).toBeVisible();
    await expect(page.getByRole('button', { name: /issue to pc\/MRP/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Approve agreement' }).click();
    await expect(page.getByRole('heading', { name: 'Agreement B-740' })).toBeVisible();
    const newRelease = page.getByRole('button', { name: 'New release' });
    await expect(newRelease).toBeEnabled();
    expect(service.actions.map((command) => command.action)).toEqual(['submit', 'approve']);
    expect(service.order()?.po_number).toBeNull();
    await newRelease.click();
    const dialog = page.getByRole('dialog', { name: 'Release from B-740' });
    await dialog.getByLabel('Requested delivery').fill('2088-12-30');
    await dialog.getByLabel('Release quantity for COMP').fill('11');
    const create = dialog.getByRole('button', { name: 'Create release draft' });
    await expect(create).toBeDisabled();
    await dialog.getByLabel('Release quantity for COMP').fill('3');
    await expect(dialog).toContainText('15 EA');
    await create.click();
    await expect(page.getByRole('heading', { name: 'Draft 45' })).toBeVisible();
    expect(service.order()?.document).toMatchObject({
      release_of: '44',
      related_document: 'B-740',
      lines: [
        {
          part_number: 'COMP',
          purchase_quantity: '3',
          stock_quantity: '15',
          expected_date: '2088-12-30',
        },
      ],
    });
    await expect(page.getByLabel('Payment terms')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Add quoted parts' })).toHaveCount(0);
  },
);

test(
  'purchase limits tell a buyer who can approve the current order and still allow return @unattended',
  { annotation: [{ type: 'purchasing-enabled' }, { type: 'limited-approver' }] },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await page.getByLabel('Requested delivery').fill('2027-02-08');
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByText('Your limit is 40.00 USD.')).toBeVisible();
    await expect(page.getByText(/exceeds your approval limit/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve and issue to pc/MRP' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Return for changes' })).toBeEnabled();
    expect(service.order()?.status).toBe('submitted');
  },
);

test(
  'RFQ shows its original planning balance and opens the exact current MRP part @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const initial = structuredClone(demoQuote);
    initial.lines[0].recommendation = {
      generation_id: 'c'.repeat(64),
      policy_revision: '19',
      stock_unit: 'EA',
      order_demand: 12,
      shelf_demand: 2,
      on_hand: 4,
      open_purchase_supply: 3,
      shortage: 7,
      purchase_quantity: 2,
      purchase_unit: 'PACK',
      sizing_status: 'sized',
    };
    await mockQuoteService(page, { initial });
    await page.goto('/');
    const rows = planningRows(2);
    rows[0].partno = 'COMP';
    rows[1].partno = 'COMP-2';
    await page.evaluate((rows) => {
      window.__purchasingFixture = { rows };
    }, rows);
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'MRP at request for COMP' }).click();
    const dialog = page.getByRole('dialog', { name: 'MRP at request · COMP' });
    await expect(dialog.getByText('12 EA')).toBeVisible();
    await expect(dialog.getByText('2 PACK')).toBeVisible();
    await expect(dialog.getByText(/Policy 19/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Open current MRP' }).click();
    const table = page.getByRole('table', { name: 'Material requirements' });
    await expect(table.getByRole('rowheader')).toHaveText(['COMP']);
    await expect(table.getByText('Buy 1 PACK')).toBeVisible();
  },
);

test(
  'receiving records a supplier promise separately from requested dates and fulfillment @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await page.getByRole('button', { name: 'Create draft PO for North Supply' }).click();
    await page.getByLabel('Payment terms').fill('Net 30');
    await page.getByLabel('Ship to').fill('Main building');
    await page.getByLabel('Requested delivery').fill('2027-02-08');
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await page.getByRole('button', { name: 'Approve and issue to pc/MRP' }).click();
    await expect(page.getByRole('heading', { name: 'PO 004159' })).toBeVisible();
    await page.getByRole('button', { name: 'Receiving', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Awaiting supplier confirmation' }).check();
    await page.getByRole('button', { name: 'Record supplier confirmation' }).click();
    const dialog = page.getByRole('dialog', { name: 'Supplier confirmation · PO 004159' });
    const save = dialog.getByRole('button', { name: 'Save confirmation' });
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Supplier confirmation reference').fill('AC-1');
    await dialog.getByLabel('Acknowledged on').fill('2026-12-09');
    await dialog.getByLabel('Promised delivery').fill('2026-12-01');
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Promised delivery').fill('2027-02-17');
    await dialog.getByLabel('Shipment or tracking reference').fill('Carrier 660');
    await dialog.getByText('Different dates by part').click();
    await dialog.getByLabel('Promised date for COMP').fill('2027-02-09');
    await save.click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText('No orders in this view.')).toBeVisible();
    await expect(page.getByText(/Tracking Carrier 660/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Receive COMP' })).toBeEnabled();
    expect(service.order()?.confirmation?.lines?.[0].promised_date).toEqual('2027-02-09');
    expect(service.order()?.document.delivery_date).toEqual('2027-02-08');
    expect(service.order()?.receipts).toHaveLength(0);
    expect(service.order()?.status).toBe('open');
    await page.getByRole('checkbox', { name: 'Awaiting supplier confirmation' }).uncheck();
    await page.getByRole('button', { name: 'Update confirmation' }).click();
    await expect(dialog.getByLabel('Promised date for COMP')).toHaveValue('2027-02-09');
    await expect(save).toBeDisabled();
  },
);

test(
  'Orders carries a PO number into captured history and shows the part description @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const queries: BuyerReportQuery[] = [];
    const service = await mockPurchaseOrders(page, {
      report(query) {
        queries.push(query);
        if (query.scope !== 'history' || query.search !== '000087') return activityPage(0);
        return {
          ...activityPage(1),
          open_count: 0,
          items: [
            {
              ...activityLine(87),
              status: 'closed',
              stock_open: '0',
              inventory_description: 'Left lift bracket',
            },
          ],
        };
      },
    });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('searchbox', { name: 'Find purchase orders' }).fill('000087');
    await page.getByRole('button', { name: 'Search PO history' }).click();
    await expect(page.getByRole('searchbox', { name: 'Search buyer report' })).toHaveValue(
      '000087',
    );
    await expect(page.getByRole('button', { name: 'History', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const row = page
      .getByRole('table', { name: 'pc/MRP purchase activity' })
      .getByRole('row', { name: /000087.*PL-000087/ });
    await expect(row).toContainText('Left lift bracket');
    await expect(row).toContainText('Closed');
    expect(queries.at(-1)).toMatchObject({ scope: 'history', search: '000087' });
    await page.screenshot({ path: test.info().outputPath('buyer-history.png') });
    expect(service.writes).toHaveLength(0);
  },
);
