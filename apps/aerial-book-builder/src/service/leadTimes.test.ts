import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import type {
  LeadDecision,
  LeadGroup,
  LeadReport,
  LeadSourceReport,
  UserAccessResponse,
} from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import { UserAccessContext } from './userAccess';
import LeadTimes, { LeadReviewPanel } from './LeadTimes';
import {
  LeadGroups,
  LeadRows,
  LeadSummary,
  ReviewHistory,
  ReviewsToCheck,
  SourceHistory,
} from './LeadEvidence';
import {
  leadReviewFor,
  leadVisit,
  loadLeads,
  saveLeadReview,
  updateLeadReviews,
  LeadAccessLost,
  LeadConflict,
  type LeadAttempt,
} from './leadTimeClient';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reader = { context, onAccessLost: vi.fn(), generation: 'b'.repeat(64), policy: '1' };
const access: UserAccessResponse = {
  contract: 'companion-v1',
  context,
  role: 'Operator',
  systems: { revision: '1', enabled: ['lead-times'], supervised: [] },
  permissions: {
    purchasing: true,
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
  },
};
const withAccess = (element: ReactElement, value: UserAccessResponse = access) =>
  renderToStaticMarkup(createElement(UserAccessContext.Provider, { value }, element));
const group: LeadGroup = {
  basis: {
    kind: 'buy',
    part_number: '008',
    supplier_id: '007',
    revision: null,
    site: 'North',
    unit: 'EA',
    lot: 'Over 1 to 10',
  },
  estimate: {
    days: 10,
    samples: 1,
    excluded: 1,
    overdue: 1,
    scored: 1,
    on_time: 1,
    minimum: 10,
    maximum: 10,
    weighted: 10,
    raw_weighted: 10,
    mean: 10,
    median: 10,
    oldest: '2026-03-11',
    newest: '2026-03-11',
  },
  evidence: 'a'.repeat(64),
  latest: null,
  supplier_name: 'Tool Supply',
};
const decision: LeadDecision = {
  basis: group.basis,
  evidence: group.evidence,
  estimate: group.estimate,
  days: 10,
  action: 'publish',
  reviewer: 'A. Supervisor',
  reason: 'Checked inspection records',
  revision: '1',
  changed_at: '2026-03-11T10:00:00Z',
};
const report: LeadReport = {
  contract: 'companion-v1',
  context,
  kind: 'buy',
  available: true,
  as_of: '2026-03-12',
  groups: [group],
  total: 1,
  reviews: [],
  observations: [
    {
      reference: '00071',
      source: 'release',
      start: '2026-03-01',
      agreement_id: '23',
      quantity: '10',
      requested: '2026-03-06',
      first_available: '2026-03-05',
      first_days: 4,
      first_arrival: '2026-03-05',
      first_arrival_days: 4,
      opened_to_receipt_days: 17,
      clearance_days: 2,
      full_arrival: '2026-03-09',
      arrival_days: 8,
      full_usable: '2026-03-11',
      full_days: 10,
      first_promised: '2026-03-07',
      promised: '2026-03-09',
      first_on_time: false,
      on_time: true,
      weight: 1,
      used_days: 10,
      arrived: '10',
      usable: '10',
      corrected: '0',
      short: '0',
      outstanding: '0',
      held: '0',
      returned: '0',
    },
    {
      reference: '00072',
      source: 'order',
      start: '2026-03-02',
      quantity: '10',
      requested: '2026-03-05',
      promised: '2026-03-10',
      overdue: true,
      weight: 0,
      exclusions: ['returned', 'open'],
      returned: '2',
      outstanding: '1',
      short: '3',
      usable: '7',
    },
  ],
};
const history: LeadSourceReport = {
  contract: 'companion-v1',
  context,
  generation_id: reader.generation,
  as_of: '2026-03-12',
  total: 1,
  captured: true,
  lines: [
    {
      part_number: '008',
      po_number: '00071',
      item_number: '0001',
      order_date: '2026-03-01',
      due_date: '2026-03-07',
      last_receipt: '2026-03-09',
      elapsed_days: 8,
      ordered: '10',
      received: '10',
      unit: 'EA',
      stock_unit: 'EA',
      rejected: '0',
      supplier_id: '007',
      supplier_name: 'Tool Supply',
      outcome: 'late',
      exclusion: 'unproven',
    },
  ],
};
const selection = { scope: 'buy', basis: group.basis, offset: 0, search: 'unused' } as const;
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});
const signal = () => new AbortController().signal;
beforeEach(() => {
  call.mockReset();
  reader.onAccessLost.mockClear();
});

it('keeps the same workspace on Back when Inventory omits the hidden link, never across a new part or lost access', () => {
  const linked = {
    authority: 'employee-1:supervisor',
    initialKind: 'buy',
    initialSearch: '008',
  } as const;
  const menu = { ...linked, initialSearch: '' };
  expect(leadVisit(null, linked, false)).toBeNull();
  const visit = leadVisit(null, linked, true);
  const hidden = leadVisit(visit, menu, false);
  expect(hidden).toBe(visit);
  expect(leadVisit(hidden, { ...linked }, true)).toBe(visit);
  expect(leadVisit(menu, menu, false)).toBe(menu);
  expect(leadVisit(hidden, { ...linked, initialSearch: '009' }, true)?.initialSearch).toBe('009');
  expect(leadVisit(hidden, { ...linked, initialKind: 'make' }, true)).not.toBe(visit);
  expect(leadVisit(hidden, { ...menu, authority: 'employee-1:reader' }, false)).toBeNull();
  expect(leadVisit(hidden, { ...linked, authority: 'employee-2:supervisor' }, true)).not.toBe(
    visit,
  );
  expect(leadVisit(hidden, null, false)).toBeNull();
});

it('restores the original uncertain publication after Inventory, another part and Back twice', async () => {
  const a = {
    authority: 'employee-1:supervisor',
    initialKind: 'buy',
    initialSearch: '008',
  } as const;
  const b = { ...a, initialSearch: '009' };
  const menu = { ...a, initialSearch: '' };
  const pending: LeadAttempt = {
    visit: a,
    group,
    reason: 'Check the split receipt',
    action: 'publish',
    search: '00071',
    page: 30,
    detailPage: 60,
  };
  const receipt = { ...decision, reason: pending.reason };
  call
    .mockRejectedValueOnce(new Error('lost reply'))
    .mockResolvedValueOnce(reply({ contract: report.contract, context, decision: receipt }));
  const submit = (item: LeadAttempt) =>
    saveLeadReview(reader, item.group, item.action, item.reason, signal());
  let reviews = updateLeadReviews([], { type: 'remember', attempt: pending });
  await expect(submit(pending)).rejects.toThrow();
  const second = leadVisit(leadVisit(a, menu, false), b, true)!;
  expect(leadReviewFor(reviews, second)).toBeUndefined();
  const otherBasis = { ...group.basis, part_number: '009' };
  const other: LeadAttempt = {
    ...pending,
    visit: b,
    action: 'withdraw',
    reason: 'Use a different lot',
    group: { ...group, basis: otherBasis, latest: { ...decision, basis: otherBasis } },
  };
  reviews = updateLeadReviews(reviews, { type: 'remember', attempt: other });
  const back = leadVisit(leadVisit(second, menu, false), { ...a }, true)!;
  const restored = leadReviewFor(reviews, back)!;
  expect(restored).toBe(pending);
  expect(leadReviewFor(reviews, back, { ...group.basis, site: 'South' })).toBeUndefined();
  expect(leadReviewFor(reviews, back, { ...group.basis, supplier_id: '999' })).toBeUndefined();
  expect(leadReviewFor(reviews, back, { ...group.basis, lot: '1' })).toBeUndefined();
  expect(leadReviewFor(reviews, { ...back, authority: 'employee-2' }, group.basis)).toBeUndefined();
  const list = renderToStaticMarkup(createElement(ReviewsToCheck, { reviews, open: vi.fn() }));
  expect(list).toContain('2 reviews to check');
  expect(list).not.toContain(pending.reason);

  // A new read can already show this publication. Retry must use the earlier
  // revision, evidence, action and reason, never a new withdrawal or update.
  const panel = (attempt: LeadAttempt, supervise = true) =>
    renderToStaticMarkup(
      createElement(LeadReviewPanel, {
        active: true,
        reader,
        group: {
          ...attempt.group,
          latest: { ...receipt, basis: attempt.group.basis, revision: '2' },
          evidence: 'd'.repeat(64),
        },
        review: { attempt, remember: vi.fn() },
        supervise,
        saved: vi.fn(),
        denied: vi.fn(),
      }),
    );
  expect(panel(restored)).toContain(pending.reason);
  expect(panel(restored)).toContain('Retry publication');
  expect(panel(restored)).toContain('The history changed after this request');
  expect(panel(restored)).not.toContain('Withdraw scenario value');
  expect(panel(restored, false)).not.toContain('Retry publication');
  expect(call).toHaveBeenCalledTimes(1);
  expect(await submit(restored)).toEqual(receipt);
  const [first, retry] = call.mock.calls.map(([, params]) => params!);
  expect(retry.commandId).toBe(first.commandId);
  expect(retry.body).toBe(first.body);
  reviews = updateLeadReviews(reviews, { type: 'remove', basis: receipt.basis });
  expect(reviews).toEqual([other]);
  const withdrawal = panel(leadReviewFor(reviews, menu, otherBasis)!);
  expect(withdrawal).toContain('Retry withdrawal');
  expect(withdrawal).toContain(other.reason);
  expect(withdrawal).not.toContain('Publish 10 days');
  const rejected = { ...other, conflict: 'Evidence changed. Refresh to continue.' };
  reviews = updateLeadReviews(reviews, { type: 'remember', attempt: rejected });
  const conflict = panel(leadReviewFor(reviews, b)!);
  expect(conflict).toContain(rejected.conflict);
  expect(conflict).not.toContain('Retry withdrawal');
  expect(updateLeadReviews(reviews, { type: 'denied' })).toEqual([]);
});

it('does not start a hidden first visit or show a disconnected, disabled or unauthorized page', () => {
  function page(value: UserAccessResponse | null, active = true, online = true) {
    const source = {
      context,
      role: access.role,
      generation_id: reader.generation,
      policy_revision: '1',
    };
    const session = {
      subscribe: vi.fn(),
      getSource: () => (online ? source : null),
      refreshAccess: vi.fn(),
    } as unknown as InventorySession;
    return renderToStaticMarkup(
      createElement(
        UserAccessContext.Provider,
        { value },
        createElement(LeadTimes, { active, session }),
      ),
    );
  }
  expect(page(access)).toContain('Search lead times');
  expect(page(access, false)).toBe('');
  expect(page(access, true, false)).toContain('Connect and sign in');
  expect(
    page({ ...access, permissions: { ...access.permissions, purchasing: false } }),
  ).not.toContain('Search lead times');
  expect(page({ ...access, systems: null })).not.toContain('Search lead times');
  expect(page({ ...access, context: { ...context, actor_sid: 'other' } })).not.toContain(
    'Search lead times',
  );
  expect(page(null)).not.toContain('Search lead times');
  expect(call).not.toHaveBeenCalled();
});

it('shows the sample, current policy, receipt clocks, promises and exclusions independently', () => {
  const table = createElement(LeadGroups, { report, filtered: false, open: vi.fn() });
  expect(renderToStaticMarkup(table)).not.toContain('Review excluded receipts');
  const groups = withAccess(table);
  expect(groups).toContain('Review 008 Tool Supply');
  expect(groups).toContain('Small sample');
  expect(groups).toContain('Promise at receipt');
  expect(groups).toContain('Review excluded receipts');
  const missing = withAccess(
    createElement(LeadGroups, {
      report: { ...report, groups: [], total: 0 },
      filtered: true,
      open: vi.fn(),
    }),
  );
  expect(missing).toContain('Review excluded receipts');
  const summary = withAccess(
    createElement(LeadSummary, { group, configured: { lead_days: 7, lead_source: 'pcmrp' } }),
  );
  expect(summary).toContain('Review excluded receipts');
  expect(
    withAccess(
      createElement(LeadSummary, {
        group: { ...group, estimate: { ...group.estimate, excluded: 0, overdue: 0 } },
        configured: null,
      }),
    ),
  ).not.toContain('Review excluded receipts');
  for (const label of ['7 days', '10 days', 'Unpublished', '1 of 1', 'pc/MRP', 'Small sample'])
    expect(summary).toContain(label);
  const rows = renderToStaticMarkup(createElement(LeadRows, { report }));
  for (const label of [
    'Blanket #23',
    'Individual release',
    'First usable in 4 days',
    'First arrival in 4 days',
    'At full receipt',
    'Current promise',
    '17 days from opening',
    '2 days after full arrival',
    'data-label="Estimate input"',
    '8 days',
    '10 days',
    'Late',
    'On time',
    '2 returned',
    '3 short',
    'Overdue · excluded',
  ])
    expect(rows).toContain(label);
  const retained = renderToStaticMarkup(createElement(ReviewHistory, { reviews: [decision] }));
  expect(retained).toContain('Checked inspection records');
  expect(retained).toContain('A. Supervisor');
});

it('offers receipt recovery once per affected view only with Lead Times and Purchasing access', () => {
  const missing = {
    ...group,
    basis: { ...group.basis, site: 'South' },
    estimate: { samples: 0, scored: 0, on_time: 0, overdue: 0, excluded: 1 },
  };
  const list = createElement(LeadGroups, {
    report: { ...report, groups: [group, missing], total: 2 },
    filtered: false,
    open: vi.fn(),
  });
  const detail = createElement(LeadSummary, { group: missing, configured: null });
  const noPurchasing = { ...access, permissions: { ...access.permissions, purchasing: false } };
  const help = 'Review excluded receipts';
  for (const view of [list, detail]) {
    expect(withAccess(view).split(help)).toHaveLength(2);
    expect(withAccess(view, noPurchasing)).not.toContain(help);
    expect(withAccess(view, { ...access, systems: null })).not.toContain(help);
  }
  expect(withAccess(detail)).toContain('No complete, usable receipt');
  expect(withAccess(createElement(LeadRows, { report }))).not.toContain(help);
});

it('distinguishes no production sample, an unavailable source and open work from an actual same-day job', () => {
  const build: LeadReport = { ...report, kind: 'make', groups: [], total: 0, observations: [] };
  const render = (available: boolean) =>
    withAccess(
      createElement(LeadGroups, {
        report: { ...build, available },
        filtered: false,
        open: vi.fn(),
      }),
    );
  expect(render(true)).toContain('No released jobs yet');
  expect(render(true)).not.toContain('Review excluded receipts');
  expect(render(false)).toContain('unavailable');
  const open: LeadGroup = {
    ...group,
    basis: {
      ...group.basis,
      kind: 'make',
      revision: 'A',
      site: null,
      unit: null,
      supplier_id: null,
    },
    estimate: { samples: 0, scored: 0, on_time: 0, overdue: 1, excluded: 1 },
  };
  const summary = withAccess(createElement(LeadSummary, { group: open, configured: null }));
  expect(summary).toContain('No completed build sample yet');
  expect(summary).not.toContain('Review excluded receipts');
  const rows = renderToStaticMarkup(
    createElement(LeadRows, {
      report: {
        ...build,
        observations: [
          {
            reference: 'JOB-2',
            source: 'job',
            start: '2026-03-01',
            released_at: '2026-03-01T23:00:00Z',
            completed_at: '2026-03-02T01:30:00Z',
            full_usable: '2026-03-01',
            requested: null,
            quantity: '7',
            elapsed_hours: 2.5,
            full_days: 0,
            used_days: 0,
            weight: 1,
          },
        ],
      },
    }),
  );
  expect(rows).toContain('0 days');
  expect(rows).toContain('2.5 hours elapsed');
  expect(rows).toContain('Active time unavailable');
  expect(rows).toContain('Employee labor unavailable');
});

it('shows Central dates, elapsed, overlapping work and total employee labor without conflating zero and missing time', () => {
  const rows = renderToStaticMarkup(
    createElement(LeadRows, {
      report: {
        ...report,
        kind: 'make',
        observations: [
          {
            reference: 'JOB-3',
            source: 'job',
            quantity: '12',
            released_at: '2026-07-10T23:30:00Z',
            completed_at: '2026-07-11T01:30:00Z',
            start: '2026-07-10',
            full_usable: '2026-07-10',
            requested: '2026-07-10',
            elapsed_hours: 2,
            active_hours: 1,
            labor_hours: 2,
            full_days: 0,
            used_days: 0,
            weight: 1,
            on_time: true,
          },
          {
            reference: 'JOB-4',
            source: 'job',
            quantity: '8',
            start: '2026-07-12',
            requested: null,
            elapsed_hours: 1,
            active_hours: 0,
            labor_hours: 0,
            exclusions: ['open'],
          },
        ],
      },
    }),
  );
  for (const text of [
    'Released CT',
    'Completed CT',
    '2 hours elapsed',
    '1 hour active',
    'Employee labor · 2 hours',
    'On time',
    '0 hours active',
    'Employee labor · 0 hours',
    'At last update',
  ])
    expect(rows).toContain(text);
  const plantDay = new Date('2026-07-10T12:00:00').toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  expect(rows.split(plantDay)).toHaveLength(4);
  expect(rows).toContain('title="2026-07-11 01:30 UTC"');
});

it('reads all evidence behind a group and checks the exact matching live Inventory value via service IPC', async () => {
  call.mockResolvedValueOnce(reply(report)).mockResolvedValueOnce(
    reply({
      context,
      contract: report.contract,
      generation_id: reader.generation,
      policy_revision: '1',
      result: { total: 1, items: [{ partno: '008', lead_days: 7, lead_source: 'override' }] },
    }),
  );
  const value = await loadLeads(reader, selection, signal());
  expect(value).toEqual({ report, configured: { lead_days: 7, lead_source: 'override' } });
  expect(call).toHaveBeenNthCalledWith(
    1,
    'service.http',
    expect.objectContaining({ path: '/lead-times/query', commandId: '' }),
  );
  expect(JSON.parse(String(call.mock.calls[0][1]!.body))).toMatchObject({
    expected_context: context,
    search: '',
    kind: 'buy',
    basis: group.basis,
  });
  expect(JSON.parse(String(call.mock.calls[1][1]!.body))).toMatchObject({
    require_purchasing: true,
    column_filters: { partno: { type: 'set', values: ['008'] } },
  });
});

it('stops a hidden detail read before the Inventory request and only retries an interrupted review on demand', async () => {
  const read = new AbortController();
  call.mockImplementationOnce(async () => {
    read.abort();
    return reply(report);
  });
  await expect(loadLeads(reader, selection, read.signal)).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);

  const write = new AbortController();
  const receipt = reply({ contract: report.contract, context, decision });
  call
    .mockImplementationOnce(async () => {
      write.abort();
      return receipt;
    })
    .mockResolvedValueOnce(receipt);
  const send = (signal: AbortSignal) =>
    saveLeadReview(reader, group, 'publish', decision.reason, signal);
  await expect(send(write.signal)).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(2);
  expect(await send(signal())).toEqual(decision);
  const [first, retry] = call.mock.calls.slice(1).map(([, params]) => params!);
  expect(first.path).toBe('/lead-times/review');
  expect(retry.commandId).toBe(first.commandId);
  expect(retry.body).toBe(first.body);
});

it('keeps historical last receipts out of the estimate and rejects another source generation', async () => {
  call
    .mockResolvedValueOnce(reply(history))
    .mockResolvedValueOnce(reply({ ...history, generation_id: 'c'.repeat(64) }));
  const page = { scope: 'history', offset: 30, search: '008' } as const;
  expect(await loadLeads(reader, page, signal())).toEqual({ history });
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({ path: '/lead-times/history', commandId: '' }),
  );
  const markup = renderToStaticMarkup(createElement(SourceHistory, { history }));
  expect(markup).toContain('8 days');
  expect(markup).toContain('Stock unit EA');
  expect(markup).toContain('Usability unverified');
  expect(markup).toContain('last receipt');
  expect(markup).toContain('inspection');
  expect(markup).toContain('Purchased parts');
  expect(markup).not.toContain('Publish');
  await expect(loadLeads(reader, page, signal())).rejects.toThrow(LeadConflict);
});

it('never attributes a policy value from another selection or generation to this estimate', async () => {
  for (const mismatch of [
    { generation_id: 'c'.repeat(64) },
    { policy_revision: '8' },
    { result: { total: 1, items: [{ partno: 'OTHER', lead_days: 9, lead_source: 'override' }] } },
  ]) {
    call.mockResolvedValueOnce(reply(report)).mockResolvedValueOnce(
      reply({
        context,
        contract: report.contract,
        generation_id: reader.generation,
        policy_revision: reader.policy,
        result: { total: 1, items: [{ partno: '008', lead_days: 9, lead_source: 'override' }] },
        ...mismatch,
      }),
    );
    expect(await loadLeads(reader, selection, signal())).toEqual({ report, configured: null });
  }
});

it('does not display results or review replies for a different actor, denied source, or mismatched selection', async () => {
  call
    .mockResolvedValueOnce(reply({ ...report, context: { ...context, actor_sid: 'other' } }))
    .mockResolvedValueOnce(reply(report))
    .mockResolvedValueOnce(reply({ error: 'forbidden' }, 403))
    .mockResolvedValueOnce(reply({ ...report, kind: 'make' }))
    .mockResolvedValueOnce(reply({ error: 'context_changed' }, 409));
  await expect(loadLeads(reader, selection, signal())).rejects.toThrow(LeadAccessLost);
  await expect(loadLeads(reader, selection, signal())).rejects.toThrow(LeadAccessLost);
  await expect(loadLeads(reader, selection, signal())).rejects.toThrow(LeadConflict);
  await expect(saveLeadReview(reader, group, 'publish', 'review', signal())).rejects.toThrow(
    LeadAccessLost,
  );
  expect(reader.onAccessLost).toHaveBeenCalledTimes(3);
});

it('retains the same command after a lost reply and never sends a client-computed number of days', async () => {
  call
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(reply({ contract: report.contract, context, decision }));
  const send = () => saveLeadReview(reader, group, 'publish', decision.reason, signal());
  await expect(send()).rejects.toThrow();
  expect(await send()).toEqual(decision);
  const [first, second] = call.mock.calls.map(([, params]) => params!);
  expect(first.path).toBe('/lead-times/review');
  expect(first.commandId).toMatch(/^[0-9a-f-]{36}$/);
  expect(first.commandId).toBe(second.commandId);
  expect(JSON.parse(String(first.body))).toEqual({
    expected_context: context,
    expected_revision: '0',
    expected_evidence: group.evidence,
    basis: group.basis,
    action: 'publish',
    reason: decision.reason,
  });
});

it('stops on a conflicting review or unconfirmed receipt and never retries writes automatically', async () => {
  call.mockResolvedValueOnce(reply({ error: 'stale_lead' }, 409)).mockResolvedValueOnce(
    reply({
      contract: 'companion-v1',
      context,
      decision: { ...decision, evidence: 'b'.repeat(64) },
    }),
  );
  await expect(saveLeadReview(reader, group, 'publish', 'stale', signal())).rejects.toThrow(
    LeadConflict,
  );
  const sent = saveLeadReview(reader, group, 'publish', decision.reason, signal());
  await expect(sent).rejects.toThrow(/could not confirm/i);
  await expect(sent).rejects.not.toBeInstanceOf(LeadConflict);
  expect(call).toHaveBeenCalledTimes(2);
});
