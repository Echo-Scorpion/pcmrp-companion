import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TraceResults } from './PartTraceView';
import { context } from './reportTestFixtures';
import { partTrace, traceTarget } from './partTrace';
import type { OperatorTraceResponse } from './generated/types.gen';

const proposal = 'd98915c2-8468-4999-afa2-209b7f7a6724';
const base = {
  revision: '3',
  occurred_at: '2026-12-20T12:13:14.000000Z',
  reason: null,
  order_id: null,
  proposal_id: null,
};
const trace: OperatorTraceResponse = {
  context,
  contract: 'companion-v1',
  part_number: '007',
  has_more: true,
  purchasing: true,
  events: [
    { ...base, kind: 'publication', summary: 'Company capture' },
    {
      ...base,
      kind: 'purchase',
      summary: 'Approve · approved',
      order_id: '16',
      reason: 'Change quantity',
    },
    {
      ...base,
      kind: 'part_ecn',
      summary: 'Submitted for review',
      proposal_id: proposal,
      reason: 'New tooling',
    },
    { ...base, kind: 'classification', summary: 'Part Type assigned · FAB' },
  ],
};

it('keeps exact ECN and purchasing evidence separate from current inventory', () => {
  const result = partTrace(trace, context, '007', true);
  expect(traceTarget(result.events[0], '007')).toBeNull();
  expect(traceTarget(result.events[1], '007')).toEqual({
    workflow: 'purchase-orders',
    orderId: '16',
    revision: '3',
  });
  expect(traceTarget(result.events[2], '007')).toEqual({
    workflow: 'ecns',
    part: '007',
    proposalId: proposal,
  });
  const html = renderToStaticMarkup(
    createElement(TraceResults, { result, onOpen: () => {}, canOpenInventory: true }),
  );
  for (const term of [
    'New tooling',
    'Change quantity',
    'No reason recorded',
    'older records',
    'Open revision',
    'Open ECN',
    '>Current inventory</button>',
  ])
    expect(html).toContain(term);
  expect(html).not.toContain(context.actor_sid);
  expect(html).not.toContain(proposal);
  expect(html).not.toMatch(/type="submit"/);
});

it.each([
  { proposalId: proposal, reason: 'Checked gauge' },
  { proposalId: null, reason: 'Text withheld. Check the original.' },
])(
  'shows the recorded correction with only the authorized ECN route %#',
  ({ proposalId, reason }) => {
    const resolution = {
      ...trace.events[2],
      summary: 'Correction resolved',
      proposal_id: proposalId,
      reason,
    };
    const result = partTrace({ ...trace, events: [resolution] }, context, '007', true);
    const html = renderToStaticMarkup(
      createElement(TraceResults, { result, onOpen: () => {}, canOpenInventory: true }),
    );
    expect(html).toContain('Correction resolved');
    expect(html).toContain(reason);
    expect(html).not.toContain('New tooling');
    expect(html).not.toContain(proposal);
    expect(html.includes('Open ECN')).toBe(!!proposalId);
    expect(traceTarget(result.events[0], '007')).toEqual(
      proposalId ? { workflow: 'ecns', part: '007', proposalId } : null,
    );
  },
);

it('omits buying evidence for a restricted reader and preserves an open policy draft', () => {
  const result = partTrace(
    { ...trace, purchasing: false, events: [trace.events[0]] },
    context,
    '007',
    false,
  );
  const html = renderToStaticMarkup(
    createElement(TraceResults, { result, onOpen: () => {}, canOpenInventory: false }),
  );
  expect(html).toContain('Purchasing access');
  expect(html).toContain('No part-specific');
  expect(html).not.toContain('Open revision');
  expect(html).not.toContain('>Current inventory</button>');
  expect(html).toContain('company-wide');
});

it.each([
  { context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } },
  { part_number: '07' },
  { events: [{ ...trace.events[2], actor_sid: context.actor_sid }] },
  { events: [{ ...trace.events[1], kind: 'new_action' }] },
  { events: [{ ...trace.events[2], proposal_id: 'bad' }] },
  { events: [{ ...trace.events[3], order_id: '1' }] },
  { events: [{ ...trace.events[0], summary: 'TEST\\User' }] },
  { events: [{ ...trace.events[0], reason: 'S-1-5-21-1-2-3-1002' }] },
  { events: [{ ...trace.events[0], occurred_at: 'not a date' }] },
  { events: [{ ...trace.events[0], occurred_at: '2026-02-31T12:00:00.000000Z' }] },
  { events: [{ ...trace.events[2], reason: 'Login TEST' }] },
  { events: Array(17).fill(trace.events[0]) },
  { purchasing: false },
])('refuses changed, malformed or cross-scope results %#', (extra) => {
  expect(() => partTrace({ ...trace, ...extra }, context, '007', true)).toThrow();
});

it('cannot expand permissions from a response alone', () => {
  expect(() => partTrace(trace, context, '007', false)).toThrow();
});
