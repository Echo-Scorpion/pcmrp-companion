import { expect, type Page } from '@playwright/test';
import type {
  PurchaseOrder,
  PurchaseSummary,
  QuoteDetail,
  QuoteDetailQuery,
  QuoteReplyBody,
  SavePurchaseDraft,
} from '../../src/service/generated/types.gen';
import { splitReplyFixture } from '../fixtures/splitQuoteReply';
import { mockQuoteService } from './supplierQuoteCases';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const envelope = { contract: 'companion-v1', context };
const pin = { part_number: 'PIN', description: 'Retaining pin', stock_unit: 'EA', quantity: '2' };
const created = '2026-12-01T15:00:00Z';
const answered = '2026-12-09T15:00:00Z';
const revisedAt = '2026-12-15T16:30:00Z';

export async function followUpExample(page: Page) {
  const { request, offer } = splitReplyFixture();
  const first = { ...offer, supplier_id: 'A', reference: 'A-01', recorded_at: answered };
  const firstReply = {
    kind: 'reply' as const,
    terms: first,
    reply_revision: '1',
    recorded_at: answered,
    recorded_by: 'Buying desk',
    counter_price: null,
    evidence: null,
  };
  const initial: QuoteDetail = {
    ...request,
    request_id: '22',
    created_at: created,
    follow_up: { response_due: '2026-12-10', owner: 'Buying desk' },
    suppliers: [...request.suppliers, { supplier_id: 'C', name: 'Third Supply' }],
    lines: [...request.lines, pin],
    replies: [first],
    supplier_totals: [
      { supplier_id: 'A', quoted_lines: 1, total_lines: 2, currency: 'USD', quoted_total: '120' },
    ],
    history: { entries: [], next_offset: null },
  };
  const declines = initial.lines.map(({ part_number }, i) => ({
    supplier_id: 'C',
    part_number,
    kind: 'decline' as const,
    event_id: String(i + 1),
    counter_price: null,
    reply_revision: null,
  }));
  return mockQuoteService(page, {
    initial,
    saveBatch: ({ supplier_id, lines }) => {
      if (supplier_id === 'C') {
        expect(lines).toMatchObject([
          { part_number: '007', kind: 'decline', expected_revision: null },
          { part_number: 'PIN', kind: 'decline', expected_revision: null },
        ]);
        // The next history read is for First Supply's priced bracket.
        return {
          ...initial,
          activities: declines,
          history: { entries: [firstReply], next_offset: null },
        };
      }
      expect(supplier_id).toBe('A');
      expect(lines).toMatchObject([
        { part_number: '007', kind: 'counter', expected_revision: '1', counter_price: '11' },
      ]);
      const [proposal] = lines;
      if (!('evidence' in proposal)) throw new Error('Expected the buyer’s counteroffer record.');
      return {
        ...initial,
        history: {
          entries: [
            {
              ...firstReply,
              kind: 'counter',
              counter_price: '11',
              recorded_at: revisedAt,
              evidence: proposal.evidence,
            },
            firstReply,
          ],
          next_offset: null,
        },
        activities: [
          ...declines,
          {
            supplier_id: 'A',
            part_number: '007',
            kind: 'counter',
            event_id: '3',
            counter_price: '11',
            reply_revision: '1',
          },
        ],
      };
    },
  });
}

// The two RFQs overlap on the bracket. Only First Supply was asked about the pin.
function batchExample() {
  const { request, offer, revised, order, line } = splitReplyFixture();
  const specification = { document: 'BR-01', revision: 'C' };
  const bracket = {
    ...request.lines[0],
    specification,
    needs: [
      { need_by: '2027-01-12', quantity: '4' },
      { need_by: '2027-01-20', quantity: '6' },
    ],
  };
  const a = {
    ...offer,
    supplier_id: 'A',
    reference: 'A-01',
    specification,
    recorded_at: answered,
    arrival_date: '2027-01-16',
    price: '10',
    quoted_total: '100',
    freight: '0',
  };
  const b = {
    ...offer,
    reference: 'B-01',
    specification,
    recorded_at: answered,
    arrival_date: '2027-01-10',
    lead_days: 2,
  };
  const newer = { ...b, ...revised, recorded_at: revisedAt };
  const common = {
    created_at: created,
    follow_up: { response_due: '2026-12-10', owner: 'Buying desk' },
  };
  const first: QuoteDetail = {
    ...common,
    request_id: '23',
    suppliers: [request.suppliers[0]],
    lines: [{ ...bracket, reviewed_for: ['A'] }, pin],
    replies: [
      a,
      {
        ...a,
        specification: undefined,
        part_number: 'PIN',
        price: '1',
        order_units: '2',
        quoted_total: '2',
      },
    ],
    supplier_totals: [
      {
        supplier_id: 'A',
        currency: 'USD',
        quoted_lines: 2,
        total_lines: 2,
        quoted_total: '102',
        tax: '0',
        lot_charge: '0',
        freight: '0',
        delivered_total: '102',
      },
    ],
  };
  const second: QuoteDetail = {
    ...common,
    request_id: '24',
    suppliers: [request.suppliers[1]],
    lines: [{ ...bracket, reviewed_for: ['B'] }],
    replies: [b],
    supplier_totals: [
      {
        supplier_id: 'B',
        currency: 'USD',
        quoted_lines: 1,
        total_lines: 1,
        quoted_total: '120',
        tax: '0',
        lot_charge: '0',
        freight: '17',
        delivered_total: '137',
      },
    ],
  };
  const six = {
    ...line,
    request_id: '23',
    offer: a,
    purchase_quantity: '6',
    stock_quantity: '6',
    line_id: '01234567-1111-4222-8333-222222222222',
    amount: '60',
    expected_date: '2027-01-20',
    split_award: { ...line.split_award, stock_share: '6' },
  };
  const four = { ...line, offer: b, expected_date: '2027-01-12' };
  const draft: PurchaseOrder = {
    ...order,
    document: {
      ...order.document,
      lines: [four],
      ship_to: 'Stores',
      delivery_date: four.expected_date,
      delivered_total: '53',
      tax: '0',
      lot_charge: '0',
    },
  };
  const firstDraft: PurchaseOrder = {
    ...order,
    order_id: '202',
    document: {
      ...draft.document,
      supplier_id: 'A',
      supplier_name: 'First Supply',
      lines: [six],
      total: '60',
      freight_override: '3',
      freight: '3',
      delivered_total: '63',
      delivery_date: six.expected_date,
    },
  };
  return { first, second, newer, firstDraft, draft };
}

function summary(order: PurchaseOrder): PurchaseSummary {
  const doc = order.document;
  return {
    order_id: order.order_id,
    revision: order.revision,
    status: order.status,
    po_number: order.po_number,
    supplier_id: doc.supplier_id,
    supplier_name: doc.supplier_name,
    currency: doc.currency,
    parts: ['007'],
    reference: '',
    delivery_date: doc.delivery_date ?? null,
    total: doc.total,
    delivered_total: doc.delivered_total,
    split_award: doc.lines[0].split_award,
    updated_at: order.history[0]?.recorded_at ?? answered,
    updated_by: 'Buying desk',
  };
}

export async function competingExample(page: Page, stage: 'allocate' | 'revise') {
  const { first, second, newer, firstDraft, draft } = batchExample();
  const requests = [second, first];
  const issued: PurchaseOrder = {
    ...firstDraft,
    status: 'open',
    po_number: '002071',
    revision: '4',
    issued_revision: '4',
    issued_document: firstDraft.document,
    history: [
      {
        action: 'issue_po',
        actor: 'Buying desk',
        status: 'open',
        recorded_at: '2026-12-14T15:00:00Z',
        reason: '',
        revision: '4',
      },
    ],
    balances: [
      {
        line_id: firstDraft.document.lines[0].line_id,
        open_quantity: '6',
        usable_quantity: '0',
        held_quantity: '0',
        rejected_quantity: '0',
        holds: [],
      },
    ],
  };
  await page.exposeFunction('__quoteService', (path: string, raw: string, key?: string) => {
    if (path === '/quotes/list') {
      const rows = requests.map((request) => ({
        request_id: request.request_id,
        created_at: request.created_at,
        follow_up: request.follow_up,
        supplier_names: request.suppliers.map((s) => s.name),
        part_numbers: request.lines.map((l) => l.part_number),
        reply_count: request.replies.length,
      }));
      return { status: 200, data: { ...envelope, requests: rows, next_before_id: null } };
    }
    if (path === '/quotes/reply') {
      expect(stage).toBe('revise');
      expect(key).toBeTruthy();
      const input = JSON.parse(raw) as QuoteReplyBody;
      expect(input).toMatchObject({
        request_id: '24',
        supplier_id: 'B',
        part_number: '007',
        expected_revision: '1',
        expected_context: context,
        reference: 'B-02',
        price: '10',
        payment_terms: 'Net 15',
        discount_percent: '10',
        tax_percent: '5',
        freight: '17',
        specification: newer.specification,
        arrival_date: newer.arrival_date,
      });
      second.replies = [newer];
      Object.assign(second.supplier_totals[0], {
        quoted_total: '90',
        tax: '4.5',
        delivered_total: '111.5',
      });
      return { status: 200, data: { ...envelope, request: second } };
    }
    expect(path).toBe('/quotes/detail');
    const query = JSON.parse(raw) as QuoteDetailQuery;
    const own = requests.find((q) => q.request_id === query.request_id)!;
    const other = own === first ? second : first;
    const comparisons = query.include_comparisons
      ? [
          {
            request_id: other.request_id,
            suppliers: other.suppliers,
            line_count: other.lines.length,
            lines: [other.lines[0]],
            replies: [other.replies[0]],
          },
        ]
      : undefined;
    return { status: 200, data: { ...envelope, request: { ...own, comparisons } } };
  });

  const delivery = { available: false, operations: [] };
  const response = { ...envelope, delivery };
  const writes: SavePurchaseDraft[] = [];
  await page.exposeFunction('__purchaseService', (path: string, raw: string, key?: string) => {
    if (path === '/purchase-orders/list') {
      const orders = stage === 'revise' ? [summary(issued), summary(draft)] : [];
      return { status: 200, data: { ...response, orders, next_before_id: null } };
    }
    if (path === '/purchase-orders/detail') {
      const id = JSON.parse(raw).order_id;
      expect([issued.order_id, draft.order_id]).toContain(id);
      return { status: 200, data: { ...response, order: id === issued.order_id ? issued : draft } };
    }
    expect(path).toBe('/purchase-orders/save');
    expect(key).toBeTruthy();
    const input = JSON.parse(raw) as SavePurchaseDraft;
    expect(input.expected_context).toEqual(context);
    writes.push(input);
    if (stage === 'allocate') {
      expect(input).toMatchObject({
        supplier_id: 'A',
        freight_override: '3',
        lines: [{ part_number: '007', request_id: '23', reply_revision: '1' }],
        split_award: {
          first_quantity: '6',
          second_quantity: '4',
          second_supplier_id: 'B',
          second_request_id: '24',
          second_reply_revision: '1',
          second_freight: '5',
        },
      });
      return {
        status: 200,
        data: { ...response, order: firstDraft, split_order_id: draft.order_id },
      };
    }
    expect(input).toMatchObject({
      order_id: '201',
      expected_revision: '1',
      supplier_id: 'B',
      terms: 'Net 15',
      freight_override: '5',
      lines: [
        {
          part_number: '007',
          request_id: '24',
          reply_revision: '2',
          purchase_quantity: '4',
          purchase_unit: 'EA',
        },
      ],
    });
    expect(input.split_award).toBeUndefined();
    expect(second.replies[0].revision).toBe('2');
    draft.revision = '2';
    draft.document = {
      ...draft.document,
      terms: input.terms,
      total: '36',
      tax: '1.8',
      delivered_total: '42.8',
      lines: [{ ...draft.document.lines[0], offer: newer, amount: '36' }],
    };
    return { status: 200, data: { ...response, order: draft } };
  });
  return { writes, issued, draft };
}
