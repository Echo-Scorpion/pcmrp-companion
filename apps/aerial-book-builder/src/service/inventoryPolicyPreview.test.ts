import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import type { PolicyPreviewQuery, PolicyPreviewResponse } from './generated/types.gen';
import { PolicyImpactSummary } from './PolicyPreviewPanel';
import { proposedChange, verifiedImpact } from './inventoryPolicyPreview';
import { previewInventoryPolicy } from './client';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const basis = { generation_id: 'a'.repeat(64), policy_revision: '2' };
const query: PolicyPreviewQuery = {
  expected_context: context,
  ...basis,
  snapshot_id: 'planning:1',
  change: { kind: 'classify_parts', parts: [{ part_number: 'FAB-1', ticket_type: 'Purchased' }] },
};
const before = {
  part_type: 'FAB',
  lead_days: 3,
  order_demand: 2,
  to_make: 2,
  sourcing: 'make' as const,
  shortages: true,
  mrp: true,
  work_order: true,
  production: true,
};
const after = {
  ...before,
  part_type: 'Purchased',
  sourcing: 'buy' as const,
  shortages: false,
  work_order: false,
};
const preview: PolicyPreviewResponse = {
  contract: 'companion-v1',
  context,
  ...basis,
  impact: {
    snapshot_id: 'planning:1',
    changed_parts: 1,
    hidden_parts: 1,
    hidden_shortages: 1,
    hidden_mrp: 0,
    new_buy: 1,
    order_count: 1,
    orders: ['5001'],
    next_book: { sales_order: '5001', root_part_number: 'UTLN-A', need_by: '2026-12-28' },
    rows: [{ part_number: 'FAB-1', before, after }],
  },
};

it('uses the precise edit for both shortcuts and a distinct proposal for lead time', () => {
  expect(
    proposedChange({ kind: 'classification', part_number: 'FAB-1', ticket_type: 'Purchased' }),
  ).toEqual(query.change);
  expect(
    proposedChange({
      kind: 'classify-selection',
      part_numbers: ['FAB-1'],
      ticket_type: 'Purchased',
    }),
  ).toEqual(query.change);
  expect(proposedChange({ kind: 'part-lead', part_number: 'FAB-1', days: null })).toEqual({
    kind: 'set_part_lead',
    part_number: 'FAB-1',
    days: null,
  });
  expect(proposedChange({ kind: 'type-default', name: 'FAB', days: 12 })).toEqual({
    kind: 'change_type_default',
    name: 'FAB',
    days: 12,
  });
});

it('shows changed sourcing, hidden rows, affected order and Book eligibility without claiming a document changed', () => {
  const html = renderToStaticMarkup(createElement(PolicyImpactSummary, { impact: preview.impact }));
  for (const label of [
    'Newly set to Buy',
    'Newly hidden parts',
    'Make → Buy',
    'Shortages shown → hidden',
    'Book work order eligible → excluded',
    'SO 5001',
    'UTLN-A',
    '2026-12-28',
    'Saved documents stay unchanged',
  ])
    expect(html).toContain(label);
  expect(verifiedImpact(preview, query)).toBe(true);
  expect(verifiedImpact(preview, { ...query, policy_revision: '3' })).toBe(false);
  expect(verifiedImpact(preview, { ...query, snapshot_id: 'planning:2' })).toBe(false);
  expect(
    verifiedImpact({ ...preview, impact: { ...preview.impact, hidden_parts: 2 } }, query),
  ).toBe(false);
});
it('uses only the signed read protocol even for a bulk policy preview', async () => {
  const invoke = vi.mocked(sidecarCall);
  invoke.mockResolvedValue({
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify(preview)),
  });
  const result = await previewInventoryPolicy({
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: query,
  });
  expect(result.data).toEqual(preview);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0][1]).toMatchObject({
    path: '/inventory/policy-preview',
    commandId: '',
    body: JSON.stringify(query),
  });
});
