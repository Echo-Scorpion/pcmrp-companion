import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { splitReplyFixture } from '../../tests/fixtures/splitQuoteReply';
import type { PurchaseOrder, QuoteDetail, QuoteReply } from './generated/types.gen';
import { PurchaseDraft } from './PurchaseDraft';
import { orderInput } from './purchaseProjection';
import { reviewSplitReply } from './quoteRefresh';
import { SplitReplyReview } from './SplitQuoteRefresh';

const { offer, line, order, revised, request } = splitReplyFixture();
const review = (reply: Partial<QuoteReply> = {}, edits: Partial<QuoteDetail> = {}) =>
  reviewSplitReply(order.document, line, 'Net 30', '5', {
    ...request,
    replies: [{ ...revised, ...reply }],
    ...edits,
  });

it('reviews only the selected supplier and stages four units at its revised net price', () => {
  const result = reviewSplitReply(order.document, line, 'Net 30', '5', request);
  if ('problem' in result) throw new Error(result.problem);
  expect(result.terms).toBe('Net 15');
  expect(result.line.offer).toEqual(revised);
  expect(result.line.split_award).toEqual(line.split_award);
  expect(result.amount).toBe('36');
  expect(result.delivered).toBe('42.8');
  expect(orderInput(result.line)).toEqual({
    request_id: '24',
    part_number: '007',
    reply_revision: '2',
    expected_date: '2031-05-14',
    purchase_unit: 'EA',
    purchase_quantity: '4',
  });
  expect(line.offer.revision).toBe('1');
  const html = renderToStaticMarkup(
    createElement(SplitReplyReview, {
      review: result,
      current: line,
      terms: 'Net 30',
      apply: vi.fn(),
    }),
  );
  for (const text of [
    'Use reply 2',
    'B-02',
    'Net 30',
    'Net 15',
    '36.00 USD',
    '42.80 USD',
    '5.00 USD',
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(/PRIVATE-A|First Supply|90\.00 USD/);
});

it('refuses another RFQ, supplier, line, specification, currency or stock requirement', () => {
  for (const edits of [
    { request_id: '23' },
    { suppliers: [{ supplier_id: 'B', name: 'Another Supply' }] },
    { lines: [{ ...request.lines[0], quantity: '11' }] },
    { lines: [{ ...request.lines[0], stock_unit: 'FT' }] },
    { replies: [] },
  ])
    expect(review({}, edits)).toHaveProperty('problem');
  for (const changed of [
    { supplier_id: 'A' },
    { part_number: '008' },
    { specification: { document: 'BRACKET', revision: 'C' } },
    { award_block: 'specification' as const },
    { currency: 'EUR' },
    { valid_until: '2000-01-01' },
    { revision: '1' },
    { minimum_units: '5' },
    { price_basis: 'pack' as const, units_per_pack: '2' },
    { price_basis: 'pack' as const, units_per_pack: '1' },
  ])
    expect(review(changed)).toHaveProperty('problem');
});

it('can replace an expired price but requires shipment freight and a newer exact revision', () => {
  const expired = {
    ...line,
    offer: { ...offer, valid_until: '2001-01-01', revision: '9007199254740992' },
  };
  const latest = {
    ...request,
    replies: [{ ...revised, revision: '9007199254740993' }],
  };
  const document = { ...order.document, lines: [expired] };
  expect(reviewSplitReply(document, expired, 'Net 30', undefined, latest)).toHaveProperty(
    'problem',
  );
  const staged = reviewSplitReply(document, expired, 'Net 30', '0', latest);
  if ('problem' in staged) throw new Error(staged.problem);
  expect(staged.line.offer.revision).toBe('9007199254740993');
  expect(staged.delivered).toBe('37.8');
  expect(reviewSplitReply(document, staged.line, staged.terms, '0', latest)).toHaveProperty(
    'problem',
  );
});

it('clears withdrawn supplier terms and preserves a separate buyer entry and whole-pack surplus', () => {
  expect(review({ payment_terms: null })).toMatchObject({ terms: '' });
  const original = {
    ...offer,
    price_basis: 'pack' as const,
    units_per_pack: '3',
    order_units: '4',
  };
  const pack = {
    ...line,
    offer: original,
    purchase_quantity: '2',
    stock_quantity: '6',
    purchase_unit: 'BX',
    units_per_purchase: '3',
  };
  const result = reviewSplitReply({ ...order.document, lines: [pack] }, pack, 'COD', '5', {
    ...request,
    replies: [{ ...original, revision: '2', price: '21', payment_terms: null, quoted_total: '84' }],
  });
  expect(result).toMatchObject({
    terms: 'COD',
    amount: '42',
    delivered: '47',
    line: { purchase_quantity: '2', purchase_unit: 'BX', split_award: { stock_share: '4' } },
  });
});

function renderDraft(draft: PurchaseOrder) {
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  return renderToStaticMarkup(
    createElement(PurchaseDraft, {
      record: {
        order: draft,
        contract: 'companion-v1',
        context,
        delivery: { available: false, operations: [] },
      },
      buyer: { context, onAccessLost: vi.fn() },
      active: true,
      prepare: true,
      approve: false,
      receive: false,
      pending: false,
      dirty: false,
      problem: '',
      edit: vi.fn(),
      open: vi.fn(),
      releases: vi.fn(),
      onDirty: vi.fn(),
      resetProblem: vi.fn(),
    }),
  );
}

it('offers the dedicated check only on unissued split drafts and keeps quantities fixed', () => {
  const html = renderDraft(order);
  expect(html).toContain('Check latest reply');
  expect(html).toMatch(/aria-label="Order quantity for 007"[^>]*readOnly/i);
  expect(html).not.toContain('Add quoted parts');
  for (const other of [
    { ...order, po_number: '002071' },
    { ...order, issued_revision: '4' },
    { ...order, status: 'submitted' as const },
    { ...order, document: { ...order.document, change: 'amend_po' as const } },
    { ...order, document: { ...order.document, lines: [{ ...line, split_award: undefined }] } },
  ])
    expect(renderDraft(other)).not.toContain('Check latest reply');
});
