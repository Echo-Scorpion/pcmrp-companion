import { expect, it, vi } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { splitReplyFixture } from '../../tests/fixtures/splitQuoteReply';
import type { PurchaseOrder, QuoteDetail, QuoteReply } from './generated/types.gen';
import { proposalChanges } from './purchaseChanges';
import { submitSavedDraft } from './purchaseClient';
import {
  approvalEffect,
  confirmedPurchaseWork,
  postingCheck,
  unconfirmedMessage,
} from './purchasePosting';
import {
  approvalProblem,
  draftRows,
  historyEventLabel,
  purchaseDateReview,
  purchasingBalance,
  quoteAward,
  reviewAward,
} from './purchaseProjection';
import { historicalCopy } from './purchaseReprint';
import { compareQuoteLine } from './quoteComparison';
import { quoteGroups, suggestQuoteSuppliers } from './quoteGroups';
import { reviewSplitReply } from './quoteRefresh';
import { splitBids, splitPreview } from './quoteSplit';
import { quoteSeedFromRow } from './supplierQuoteSeed';

// Stop at the command boundary. No transport, storage, account or service participates.
const captureSubmission = vi.hoisted(() => vi.fn());
vi.mock('./buyerCommand', () => ({ retainedWrite: captureSubmission }));
vi.mock('./client', () => ({ updatePurchaseOrder: vi.fn() }));

const part = (part_number: string) => ({
  part_number,
  description: 'Bracket',
  quantity: '1',
  stock_unit: 'EA',
});
const vendor = (supplier_id: string) => ({ supplier_id, name: 'Same name' });

it('uses a common supplier for the last RFQ slot whenever one can cover the remaining parts', () => {
  const reserved = Array.from({ length: 24 }, (_, i) => vendor('S' + i));
  const candidates = ['A', 'B', 'C'].map(vendor);
  const lines = ['0', '1', '2', '3'].map(part);
  const parts = lines.map((line) => line.part_number);
  for (let a = 1; a < 8; a++) {
    for (let b = 1; b < 8; b++) {
      for (let c = 1; c < 8; c++) {
        if (!(a & b & c)) continue;
        const options = [a, b, c].map((mask) =>
          candidates.filter((_, index) => mask & (1 << index)),
        );
        const choices = { '0': reserved, '1': options[0], '2': options[1], '3': options[2] };
        for (const order of [parts, [...parts].reverse()]) {
          const picked = suggestQuoteSuppliers(reserved, order, choices, new Set(), {});
          expect(picked.slice(0, 24)).toEqual(reserved);
          expect(picked).toHaveLength(25);
          const last = candidates.indexOf(picked[24]);
          expect(a & b & c & (1 << last), JSON.stringify({ a, b, c, order })).not.toBe(0);
          expect(quoteGroups(lines, picked, choices, {}).missing).toEqual([]);
        }
      }
    }
  }
});

it('covers four overlapping RFQ parts with the last two supplier slots when possible', () => {
  const reserved = Array.from({ length: 23 }, (_, i) => vendor('S' + i));
  const incoming = ['01', '02', '03', '04'];
  const lines = ['prior', ...incoming].map(part);
  const missed: string[] = [];
  // B and C cover all four with CE. Replacing CE with EF requires a third slot.
  for (const last of ['EF', 'CE']) {
    for (let mask = 0; mask < 16; mask++) {
      const pairs = ['AB', 'AC', 'BD', last].map((pair, i) =>
        mask & (1 << i) ? pair[1] + pair[0] : pair,
      );
      const options = {
        prior: reserved,
        ...Object.fromEntries(incoming.map((id, i) => [id, [...pairs[i]].map(vendor)])),
      };
      for (let start = 0; start < incoming.length; start++) {
        const order = [...incoming.slice(start), ...incoming.slice(0, start)];
        const picked = suggestQuoteSuppliers(reserved, order, options, new Set(), {});
        expect(picked.slice(0, 23)).toEqual(reserved);
        const added = picked.slice(23).map((s) => s.supplier_id);
        expect(added).toHaveLength(2);
        expect(new Set(added).size).toBe(2);
        const missing = quoteGroups(lines, picked, options, {}).missing.map((l) => l.part_number);
        expect(missing).toEqual(
          incoming.filter((_, i) => !added.some((id) => pairs[i].includes(id))),
        );
        if (last === 'EF') expect(missing).toHaveLength(1);
        else if (missing.length) missed.push(JSON.stringify({ pairs, order, added, missing }));
      }
    }
  }
  expect(missed).toEqual([]);
});

it('covers each part before filling the remaining quote list with competing suppliers', () => {
  for (let slots = 2; slots <= 12; slots++) {
    const retained = Array.from({ length: 25 - slots }, (_, i) => vendor('R' + i));
    const parts = Array.from({ length: slots * 2 }, (_, i) => 'P' + i);
    // Popular vendor A covers the first half. Picking it leaves too few slots
    // for the second half. Each B is needed once for the corresponding pair.
    const choices = Object.fromEntries(
      parts.map((id, index) => [
        id,
        [vendor(index < slots ? 'A' : 'C' + index), vendor('B' + (index % slots))],
      ]),
    );
    for (const order of [parts, [...parts].reverse()]) {
      const picked = suggestQuoteSuppliers(retained, order, choices, new Set(), {});
      expect(picked.slice(0, retained.length)).toEqual(retained);
      expect(picked).toHaveLength(25);
      expect(quoteGroups(parts.map(part), picked, choices, {}).missing).toEqual([]);
      const blocked = suggestQuoteSuppliers(retained, order, choices, new Set(['B0']), {
        A: ['P0'],
      });
      expect(quoteGroups(parts.map(part), blocked, choices, { A: ['P0'] }).missing).toContainEqual(
        part('P0'),
      );
      expect(blocked).not.toContainEqual(vendor('B0'));
    }
  }
});

it('partitions every eligible part and supplier pair once even for shared supplier names', () => {
  const selected = ['a', 'B', 'manual:Extra'].map(vendor);
  const lines = ['01', '02', '03'].map(part);
  const excluded = { A: ['01'], 'MANUAL:EXTRA': ['02'] };
  for (let mask = 0; mask < 64; mask++) {
    const expected: string[] = [];
    const options = Object.fromEntries(
      lines.map(({ part_number: number }, i) => {
        const available = [];
        if (mask & (1 << (2 * i))) {
          available.push(vendor('A'));
          if (i !== 0) expected.push('a/' + number);
        }
        if (mask & (2 << (2 * i))) {
          available.push(vendor('B'));
          expected.push('B/' + number);
        }
        if (i !== 1) expected.push('manual:Extra/' + number);
        return [number, available];
      }),
    );
    for (const suppliers of [selected, [...selected].reverse()]) {
      const { groups, empty, missing } = quoteGroups(lines, suppliers, options, excluded);
      const actual = groups.flatMap((group) =>
        group.lines.flatMap((line) =>
          group.suppliers.map((supplier) => supplier.supplier_id + '/' + line.part_number),
        ),
      );
      expect(actual.sort()).toEqual(expected.sort());
      expect(empty).toEqual(
        suppliers.filter((s) => !expected.some((p) => p.startsWith(s.supplier_id + '/'))),
      );
      expect(missing).toEqual(
        lines.filter((line) => !expected.some((p) => p.endsWith('/' + line.part_number))),
      );
    }
  }
});

function offer(supplier_id: string, price: number, freight: number, pack = 1): QuoteReply {
  const count = Math.ceil(10 / pack);
  return {
    part_number: '01',
    supplier_id,
    revision: supplier_id === 'A' ? '1' : '2',
    price_basis: pack === 1 ? 'unit' : 'pack',
    units_per_pack: String(pack),
    order_units: String(count),
    price: String(price),
    currency: 'USD',
    quoted_total: String(count * price),
    freight: String(freight),
    lot_charge: '0',
    tax_percent: '0',
    discount_percent: '0',
    recorded_at: '2026-01-01T12:00:00Z',
  };
}

const required = { ...part('01'), quantity: '10' };
function rfq(replies: QuoteReply[]): QuoteDetail {
  return {
    request_id: '73',
    lines: [required],
    created_at: replies[0].recorded_at,
    replies,
    suppliers: replies.map((item) => vendor(item.supplier_id)),
    supplier_totals: [],
  };
}

it('selects only a strict delivered winner and drafts the matching supplier revision', () => {
  for (const pack of [1, 3, 6]) {
    for (const charge of [0, 1, 8, 10, 12]) {
      for (const price of [1, 2, 3, 5, 10]) {
        const a = offer('A', 2, 0);
        const b = offer('B', price, charge, pack);
        const delivered = Math.ceil(10 / pack) * price + charge;
        for (const list of [
          [a, b],
          [b, a],
        ]) {
          const request = rfq(list);
          const { lowest, bids } = compareQuoteLine(request, required);
          expect(lowest).toBe(delivered === 20 ? undefined : delivered < 20 ? b : a);
          expect(new Set(bids.map((bid) => bid.label)).size).toBe(2);
          for (const reply of list) {
            const [row] = draftRows(request, reply.supplier_id);
            expect(row.offer).toBe(reply);
            expect(row.units_per_purchase).toBe(reply.units_per_pack);
            expect(quoteAward(request, [row.offer])).toEqual({
              supplier_id: reply.supplier_id,
              lines: [{ request_id: '73', reply_revision: reply.revision, part_number: '01' }],
            });
          }
          expect(() => quoteAward(request, list)).toThrow();
        }
      }
    }
  }
  for (const mismatch of [
    { currency: 'CAD' },
    { freight: null },
    { tax_percent: null },
    { discount_percent: null },
    { lot_charge: null },
    { valid_until: '2000-01-01' },
    { award_block: 'specification' as const },
    { specification: { document: 'Bracket', revision: 'B' } },
  ]) {
    const request = rfq([offer('A', 1, 0), { ...offer('B', 2, 0), ...mismatch }]);
    expect(compareQuoteLine(request, required).lowest).toBeUndefined();
  }
});

it('requires the exact stock split before pack surplus and freight can make two draft orders', () => {
  for (const pack of [1, 3, 5]) {
    const request = rfq([offer('A', 2, 90), offer('B', 12, 70, pack)]);
    const [first, second] = splitBids(compareQuoteLine(request, required).bids);
    for (let i = 1; i < 10; i++) {
      for (const delta of [-1, 0, 1]) {
        const other = 10 - i + delta;
        for (const freight of ['', '-1', '1.001', '0', '5']) {
          const preview = splitPreview(
            required,
            { bid: first, quantity: String(i), freight: '3' },
            { bid: second, quantity: String(other), freight },
          );
          expect(preview.remainder).toBe(String(-delta));
          const ready = delta === 0 && (freight === '0' || freight === '5');
          expect(!!preview.input).toBe(ready);
          if (!ready) continue;
          const packs = Math.ceil(other / pack);
          expect(preview.second?.stock).toBe(String(packs * pack));
          expect(preview.first?.delivered).toBe(String(2 * i + 3));
          expect(preview.second?.delivered).toBe(String(12 * packs + Number(freight)));
          expect(preview.input?.split_award).toMatchObject({
            first_quantity: String(i),
            second_quantity: String(other),
            second_supplier_id: 'B',
            second_reply_revision: '2',
            second_freight: freight,
          });
        }
      }
    }
  }
});

it('only reviews a newer split reply with the original pack unit and count', () => {
  const { order, line, request, revised } = splitReplyFixture();
  for (const pack of [1, 2, 3, 5]) {
    const packs = Math.ceil(4 / pack);
    const fullPacks = Math.ceil(10 / pack);
    const basis = {
      price_basis: 'pack' as const,
      units_per_pack: String(pack),
      order_units: String(fullPacks),
    };
    const old = {
      ...line,
      offer: { ...line.offer, ...basis, quoted_total: String(12 * fullPacks) },
      units_per_purchase: String(pack),
      purchase_quantity: String(packs),
      purchase_unit: 'BX',
      stock_quantity: String(packs * pack),
      amount: String(12 * packs),
    };
    const doc = { ...order.document, total: old.amount, lines: [old] };
    const frozen = structuredClone(doc);
    for (const unit of ['BX', 'ROLL']) {
      for (const revision of ['1', '2', '9007199254740993']) {
        const updated = {
          ...request,
          replies: [{ ...revised, revision, ...basis, quoted_total: String(9 * fullPacks) }],
        };
        const result = reviewSplitReply(
          doc,
          { ...old, purchase_unit: unit },
          'Net 30',
          '5',
          updated,
        );
        expect('problem' in result).toBe(unit !== 'BX' || revision === '1');
        if (!('problem' in result)) {
          expect(result.line).toMatchObject({
            purchase_unit: 'BX',
            purchase_quantity: String(packs),
            split_award: old.split_award,
          });
          expect(result.line.offer.revision).toBe(revision);
          // The supplier quoted ten stock units. This draft covers four.
          expect(result.amount).toBe(String(9 * packs));
          expect(result.delivered).toBe(String((945 * packs + 500) / 100));
          expect(result.terms).toBe('Net 15');
        }
        expect(doc).toEqual(frozen);
      }
    }
  }
});

it('recovers each changed quote condition in the issued to proposed comparison', () => {
  const { order } = splitReplyFixture();
  const doc = order.document;
  const original = doc.lines[0];
  const variants: [string, Partial<QuoteReply>][] = [
    ['Specification', { specification: { document: 'ALT', revision: 'B' } }],
    ['Quoted terms', { payment_terms: 'Net 60' }],
    ['Quoted minimum', { minimum_units: '3' }],
    ['Price valid through', { valid_until: '2090-06-01' }],
    ['Quoted arrival', { arrival_date: '2090-07-01' }],
    ['Price basis', { price_basis: 'pack' }],
    ['Quoted freight', { freight: '5.55' }],
  ];
  for (const [field, delta] of variants) {
    const line = { ...original, offer: { ...original.offer, revision: '2', ...delta } };
    const changed = { ...doc, lines: [line] };
    const changes = proposalChanges(doc, changed);
    const inverse = proposalChanges(changed, doc);
    const condition = original.part_number + ' · ' + field;
    expect(changes.map((row) => row.field)).toContain(condition);
    expect(inverse).toEqual(
      changes.map(({ field, previous, proposed }) => ({
        field,
        previous: proposed,
        proposed: previous,
      })),
    );
    expect(proposalChanges(changed, structuredClone(changed))).toEqual([]);
  }
});

it('keeps approval limits inclusive while showing subcent excess, missing totals and currency differences', () => {
  for (const extra of ['0', '0.01']) {
    for (const [total, positive] of [
      ['1000001.9999999999999999999999', false],
      ['1000002', false],
      ['1000002.0000000000000000000001', true],
    ] as const) {
      const limit = { currency: 'USD', amount: extra === '0' ? '1000002' : '1000002.01' };
      const doc = { currency: 'USD', delivered_total: total, freight_review: false };
      expect(approvalProblem(doc, limit, extra)).toBe(positive ? 'above_approval_limit' : null);
      expect(approvalProblem({ ...doc, freight_review: true }, limit, extra)).toBe(
        'approval_total_unknown',
      );
      expect(approvalProblem({ ...doc, delivered_total: null }, limit, extra)).toBe(
        'approval_total_unknown',
      );
      expect(approvalProblem({ ...doc, currency: 'CAD' }, limit, extra)).toBe('approval_currency');
    }
  }
});

it('allows historical print only for a retained verified issue with matching identity and event', () => {
  const fixture = recordedOrder();
  for (const action of ['issue_po', 'amend_po'] as const) {
    const event = { ...fixture.history[0], revision: '4', action, status: 'open' as const };
    const original: PurchaseOrder = {
      ...fixture,
      revision: '4',
      issued_revision: '4',
      status: 'open',
      receipts: [],
      history: [event],
    };
    for (const superseded of [true, false]) {
      for (const cancelled of [true, false]) {
        for (const retained of [true, false]) {
          const current: PurchaseOrder = {
            ...original,
            revision: '20',
            issued_revision: superseded ? '14' : '4',
            status: cancelled ? 'cancelled' : 'open',
            history: retained ? [event] : [],
          };
          const text = historicalCopy(current, original);
          if (superseded && !retained) expect(text).toBeNull();
          else
            expect(text).toContain(
              cancelled ? 'cancelled' : superseded ? 'Superseded' : 'reference',
            );
          const invalid: Partial<PurchaseOrder>[] = [
            { order_id: '0000' },
            { po_number: '0000' },
            { issued_revision: '3' },
            { history: [{ ...event, action: 'submit' }] },
            { status: 'uncertain' },
            { issued_document: original.document },
            { document: { ...original.document, blanket: true } },
          ];
          for (const changes of invalid)
            expect(historicalCopy(current, { ...original, ...changes })).toBeNull();
        }
      }
    }
  }
});

it('keeps revised or unavailable choices assigned until the buyer reviews each affected part', () => {
  const date = '2030-01-01';
  const chosen = ['01', '02'].map((part_number) => ({
    ...offer('A', 4, 0),
    part_number,
    valid_until: date,
    revision: '9007199254740992',
  }));
  const states = ['current', 'newer', 'expired', 'different vendor', 'withdrawn', 'blocked'];
  for (const first of states) {
    for (const second of states) {
      const selection = [first, second];
      const replies = chosen.flatMap((reply, i): QuoteReply[] => {
        switch (selection[i]) {
          case 'withdrawn':
            return [];
          case 'expired':
            return [{ ...reply, valid_until: '2029-12-31' }];
          case 'newer':
            return [{ ...reply, revision: '9007199254740993' }];
          case 'different vendor':
            return [{ ...reply, supplier_id: 'B' }];
          case 'blocked':
            return [{ ...reply, award_block: 'specification' }];
          default:
            return [{ ...reply }];
        }
      });
      const unchosen = { ...offer('B', 1, 0), part_number: '03' };
      const expected = chosen.filter((_, i) => selection[i] === 'current');
      const stale = chosen
        .filter((_, i) => selection[i] !== 'current')
        .map((row) => row.part_number);
      for (const list of [[unchosen, ...replies], [...replies].reverse().concat(unchosen)]) {
        const review = reviewAward(list, chosen, date);
        expect(review.selected.map((row) => row.part_number).sort()).toEqual(
          expected.map((row) => row.part_number),
        );
        expect(review.changedParts).toEqual(stale);
        expect([...review.assigned.keys()]).toEqual(['01', '02']);
        expect(review.available).toContain(unchosen);
        expect(review.included(unchosen)).toBe(false);
        const cleared = reviewAward(list, review.selected, date);
        expect(cleared.changedParts).toEqual([]);
        expect(cleared.selected).toEqual(review.selected);
      }
    }
  }
});

it('keeps the requested stock shortage independent from the catalog package suggestion', () => {
  for (const shortage of [-1, 0, 0.000001, 0.25, 1, 7, 10, 10.25, 25]) {
    for (const pack of [1, 3, 10, 25]) {
      const count = Math.ceil(shortage / pack);
      const sizing = {
        status: 'sized' as const,
        purchase_unit: 'PK',
        purchase_quantity: count,
        stock_unit: 'EA',
        stock_per_purchase_unit: pack,
        rounded_stock_quantity: count * pack,
        order_multiple_stock: pack,
        source: 'pcmrp_purchase_package' as const,
        review_reasons: [],
      };
      const item = { partno: 'A', descript: 'Bracket', to_make: shortage };
      const row = quoteSeedFromRow({ ...item, purchase_sizing: sizing });
      const reviewed = quoteSeedFromRow({
        ...item,
        purchase_sizing: { ...sizing, status: 'review_units' },
      });
      expect(row.quantity).toBe(shortage > 0 ? String(shortage) : undefined);
      expect(row.quantity).toBe(reviewed.quantity);
      expect(row.unit).toBe('EA');
      expect(row.fromMrp).toBe(shortage > 0);
      expect(!!row.planningHint).toBe(shortage > 0);
      expect(reviewed.planningHint).toBeUndefined();
    }
  }
});

it('keeps confirmed, interrupted and approval-only purchase states distinct for each PO action', () => {
  const initial = recordedOrder();
  for (const action of ['issue_po', 'amend_po', 'cancel_po'] as const) {
    const confirmed = historyEventLabel({
      status: action === 'cancel_po' ? 'cancelled' : 'open',
      action,
    });
    const saved: PurchaseOrder = {
      ...initial,
      status: 'approved',
      pending_operation: null,
      document: { ...initial.document, change: action },
    };
    expect(confirmedPurchaseWork(saved, null)).toBe(true);
    expect(approvalEffect(action)).toMatch(/approval/i);
    const consequence = {
      issue_po: 'no incoming stock',
      amend_po: 'issued PO unchanged',
      cancel_po: 'open balance in place',
    };
    expect(approvalEffect(action)).toContain(consequence[action]);
    expect(approvalEffect(action)).not.toBe(confirmed);
    for (const status of ['sending', 'uncertain'] as const) {
      const waiting = { ...saved, pending_operation: action, status };
      expect(confirmedPurchaseWork(waiting, null)).toBe(false);
      expect(historyEventLabel({ status, action })).toContain(
        status === 'sending' ? 'requested' : 'unconfirmed',
      );
      expect(historyEventLabel({ status, action })).not.toBe(confirmed);
      expect(unconfirmedMessage(waiting, 'verify')).toBe(unconfirmedMessage(waiting, 'issue'));
      expect(unconfirmedMessage(waiting, 'verify')).toContain('Do not post it again');
      for (const approve of [false, true]) {
        for (const available of [false, true]) {
          for (const admitted of [false, true]) {
            const review = postingCheck(
              action,
              { available, operations: admitted ? [action] : [] },
              { approve, receive: true },
            );
            expect(review.allowed).toBe(approve);
            expect(review.available).toBe(available && admitted);
            expect(review.instruction.includes('without sending it again')).toBe(
              approve && available && admitted,
            );
          }
        }
      }
    }
  }
});

it('flags only dates before the PO date and never loses a recorded zero balance', () => {
  const days = [null, '2032-02-28', '2032-02-29', '2032-03-01'];
  for (const [order, order_date] of days.entries()) {
    for (const [due, due_date] of days.entries()) {
      for (const [received, last_receipt] of days.entries()) {
        const risk = purchaseDateReview({ order_date, due_date, last_receipt });
        expect(!!risk?.includes('Due')).toBe(due > 0 && due < order);
        expect(!!risk?.toLowerCase().includes('receipt')).toBe(received > 0 && received < order);
      }
    }
  }
  for (const status of ['closed', 'fulfilled', 'partial', 'excluded'] as const) {
    for (const stock_open of [null, '0', '0.000001', '12']) {
      const label = purchasingBalance({ status, stock_open, stock_unit: 'EA' });
      if (stock_open == null || status === 'excluded') expect(label).not.toContain('EA open');
      else expect(label).toContain(stock_open + ' EA open');
    }
  }
});

it('respects removed suppliers and excluded parts when adding a second RFQ selection', () => {
  const suppliers = ['A', 'B', 'C'].map(vendor);
  const lines = ['01', '02'].map(part);
  const options = { '01': suppliers, '02': [...suppliers].reverse() };
  const first = suggestQuoteSuppliers([], ['01'], options, new Set(), {});
  for (let removedMask = 0; removedMask < 8; removedMask++) {
    for (let excludedMask = 0; excludedMask < 8; excludedMask++) {
      const removed = new Set<string>();
      const excluded: Record<string, string[]> = {};
      const expected: string[] = [];
      for (const [i, { supplier_id: id }] of suppliers.entries()) {
        if (removedMask & (1 << i)) removed.add(id);
        if (excludedMask & (1 << i)) excluded[id] = ['02'];
        if (!removed.has(id)) {
          expected.push(id + '/01');
          if (!excluded[id]) expected.push(id + '/02');
        }
      }
      const retained = first.filter((s) => !removed.has(s.supplier_id));
      const second = suggestQuoteSuppliers(retained, ['02'], options, removed, excluded);
      const repeated = suggestQuoteSuppliers(second, ['01', '02'], options, removed, excluded);
      for (const recipients of [second, repeated]) {
        expect(recipients).toEqual(retained);
        const result = quoteGroups(lines, recipients, options, excluded);
        const pairs = result.groups.flatMap((group) =>
          group.suppliers.flatMap((s) =>
            group.lines.map((line) => s.supplier_id + '/' + line.part_number),
          ),
        );
        expect(pairs.sort()).toEqual(expected);
      }
    }
  }
});

it('ranks competing RFQs only for equivalent needs and separately attributable freight', () => {
  const needs = [
    { need_by: '2031-01-10', quantity: '3' },
    { need_by: '2031-02-01', quantity: '7' },
  ];
  const line = { ...required, needs, specification: { document: 'FRAME', revision: 'A' } };
  const local = { ...offer('A', 3, 0), specification: line.specification };
  const equivalent = needs.map((need) => ({ ...need, quantity: need.quantity + '.00' })).reverse();
  const alternatives = [
    { ...line, quantity: '10.00', needs: equivalent },
    { ...line, needs: [needs[0], { ...needs[1], need_by: '2031-02-02' }] },
    { ...line, needs: [needs[0], { ...needs[1], quantity: '6' }] },
    { ...line, stock_unit: 'FT' },
    { ...line, specification: { document: 'FRAME', revision: 'B' } },
  ];
  for (const [index, other] of alternatives.entries()) {
    for (const lineCount of [1, 2]) {
      for (const freight of [0, 3]) {
        const competing = { ...offer('B', 2, freight), specification: other.specification };
        const request: QuoteDetail = {
          ...rfq([local]),
          lines: [line],
          comparisons: [
            {
              request_id: '74',
              line_count: lineCount,
              suppliers: [vendor('B')],
              lines: [other],
              replies: [competing],
            },
          ],
        };
        const { lowest, bids } = compareQuoteLine(request, line, '2030-12-01');
        const same = index === 0;
        const attributable = lineCount === 1 || freight === 0;
        expect(bids[1].requestId).toBe('74');
        expect(bids[1].comparable).toBe(same);
        expect(bids[1].amounts?.delivered).toBe(attributable ? String(20 + freight) : null);
        expect(lowest).toBe(same && attributable ? competing : undefined);
        expect(splitBids(bids).map((bid) => bid.requestId)).toEqual(same ? ['73', '74'] : ['73']);
      }
    }
  }
});

it('submits only the reviewed order and immediate saved revision after a replay', async () => {
  const { order, line } = splitReplyFixture();
  const buyer = {
    context: { instance_id: '11111111-1111-4111-8111-111111111111', actor_sid: 'buyer' },
    onAccessLost: vi.fn(),
  };
  const signal = new AbortController().signal;
  for (const [before, immediate, later] of [
    ['1', '2', '3'],
    ['99', '100', '101'],
    ['9007199254740991', '9007199254740992', '9007199254740993'],
    ['9007199254740992', '9007199254740993', '9007199254740994'],
  ]) {
    const draft = {
      supplier_id: order.document.supplier_id,
      order_id: order.order_id,
      expected_revision: before,
      lines: [
        {
          part_number: line.part_number,
          request_id: line.request_id,
          reply_revision: line.offer.revision,
        },
      ],
    };
    for (const id of [order.order_id, '202']) {
      for (const revision of [before, immediate, later]) {
        captureSubmission.mockClear();
        const pending = submitSavedDraft(
          buyer,
          draft,
          { ...order, order_id: id, revision },
          signal,
        );
        if (id !== order.order_id || revision !== immediate) {
          await expect(pending).rejects.toThrow(/review the latest version/i);
          expect(captureSubmission).not.toHaveBeenCalled();
          continue;
        }
        await pending;
        expect(captureSubmission).toHaveBeenCalledTimes(1);
        expect(captureSubmission.mock.calls[0][2]).toEqual({
          action: 'submit',
          expected_context: buyer.context,
          order_id: order.order_id,
          expected_revision: immediate,
        });
      }
    }
  }
});
