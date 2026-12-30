import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { readLotTrace } from './client';
import type { LotTrace, LotTraceQuery, LotTraceResponse, UsagePage } from './generated/types.gen';
import { lotInputProblem, otherParents, validLotReply } from './inventoryLotTrace';
import { LotEvidence } from './LotTracePanel';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const basis = {
  part_number: 'COMP',
  lot: 'Batch-7',
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
};
const query: LotTraceQuery = { ...basis, expected_context: context };
const shared = { part_number: 'COMP', lot: 'Batch-7', receipt_id: 'R1', unit: 'EA' };
const trace: LotTrace = {
  source_reference: 'Reviewed trace sheet 102',
  receipts: [
    {
      ...shared,
      receiver: '000123',
      po_number: '000516',
      item_number: '0001',
      quantity: '5',
      state: 'accepted',
    },
  ],
  confirmed: [1, 2].map((i) => ({
    ...shared,
    issue_id: 'I' + i,
    job: 'WO-' + i,
    parent: 'ROOT-' + i,
    quantity: '2',
    state: 'issued',
  })),
  gaps: [{ issue_id: 'I3', reason: 'receipt_missing' }],
};
const reply: LotTraceResponse = { ...basis, context, contract: 'companion-v1', trace };
const usage: UsagePage = {
  items: [1, 2, 3, 4, 5].map((i) => ({ part_number: 'ROOT-' + i, description: 'Assembly ' + i })),
  total: 5,
};

it('shows two confirmed issues separately from three unverified design parents', () => {
  expect(validLotReply(reply, query)).toBe(true);
  expect(otherParents(trace, usage).map((r) => r.part_number)).toEqual([
    'ROOT-3',
    'ROOT-4',
    'ROOT-5',
  ]);
  const html = renderToStaticMarkup(createElement(LotEvidence, { reply, usage }));
  expect(html).toContain('Confirmed issues in retained records (2)');
  expect(html).toContain('Other possible parents (3 unverified)');
  expect(html).toContain('Receiver 000123');
  expect(html).toContain('WO-2');
  expect(html).toContain('I3');
  expect(html).not.toContain('5 affected');
});
it('distinguishes no capture from no matches and discloses partial design coverage', () => {
  const html = renderToStaticMarkup(
    createElement(LotEvidence, {
      reply: { ...reply, trace: null },
      usage: { ...usage, total: 12 },
    }),
  );
  expect(html).toContain('No verified lot evidence is available');
  expect(html).toContain('Actual use is unknown.');
  expect(html).toContain('5 of 12 design parents');
  expect(html).not.toContain('Confirmed issues in retained records (0)');
  expect(otherParents(trace, usage)).toHaveLength(3);
});
it('rejects the wrong generation or lot and any impossible receipt-to-issue claim', () => {
  expect(validLotReply(reply, { ...query, lot: 'batch-7' })).toBe(false);
  expect(validLotReply(reply, { ...query, generation_id: 'b'.repeat(64) })).toBe(false);
  for (const change of [
    { lot: null },
    { receipt_id: null },
    { unit: 'BOX' },
    { part_number: 'OTHER' },
    { quantity: '4' },
    { issue_id: 'I2' },
    { state: 'reversed' as const },
  ]) {
    expect(
      validLotReply(
        {
          ...reply,
          trace: {
            ...trace,
            confirmed: [{ ...trace.confirmed[0], ...change }, trace.confirmed[1]],
          },
        },
        query,
      ),
    ).toBe(false);
  }
  expect(
    validLotReply(
      { ...reply, trace: { ...trace, receipts: [{ ...trace.receipts[0], state: 'held' }] } },
      query,
    ),
  ).toBe(false);
});
it('sends only the exact lot read through the signed transport', async () => {
  const invoke = vi.mocked(sidecarCall);
  invoke.mockResolvedValue({
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify(reply)),
  });
  expect(
    (await readLotTrace({ headers: { 'X-PCMRP-Contract': 'companion-v1' }, body: query })).data,
  ).toEqual(reply);
  expect(invoke.mock.calls[0][1]).toMatchObject({
    path: '/inventory/lot-trace',
    body: JSON.stringify(query),
    commandId: '',
  });
});

it('requires the full valid trace key even when a response echoes an invalid lot', () => {
  const values = ['Batch-7', 'a b', 'A'.repeat(256), '🚜'.repeat(256)];
  const invalid = [
    '',
    ' Batch-7',
    'Batch-7 ',
    'A\nB',
    'ab\u0000',
    'A'.repeat(257),
    '🚜'.repeat(257),
  ];
  for (const lot of [...values, ...invalid]) {
    const accepted = values.includes(lot);
    expect(lotInputProblem(lot) === undefined, lot).toBe(accepted);
    expect(validLotReply({ ...reply, lot, trace: null }, { ...query, lot })).toBe(accepted);
  }
});
