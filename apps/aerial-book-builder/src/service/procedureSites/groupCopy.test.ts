import { expect, it, vi } from 'vitest';
import type {
  ProcedureResponse,
  ProcedureSummary,
  SopReviewers,
  SopRouteScope,
} from '../generated/types.gen';
import { LeanRejection } from '../leanCommands';
import { inspectCopies, type CopyInput } from './groupCopy';
import { submitCopy } from './copySubmission';

const sites = ['North', 'South'];
const input: CopyInput = {
  site: 'South',
  subfolder: 'Bench',
  prefix: 'S-',
  overrides: {},
  two: false,
  fallback: ['B', 'C'],
};
const source = (id: string) =>
  ({
    procedure_id: id,
    revision: '2',
    status: 'approved',
    title: 'Align',
    signoffs: 1,
    folder: 'North / Fixtures',
    tags: ['Blue'],
  }) as ProcedureSummary;
const detail = (row: ProcedureSummary) =>
  ({
    sites,
    held: false,
    current: row,
    latest: row,
    selected: row,
    content: { ...row, steps: [{ title: 'Measure' }], translations: [{ language: 'es' }] },
  }) as unknown as ProcedureResponse;
const review = (scope: SopRouteScope) =>
  ({
    sites,
    people: [
      { name: 'Pat', sid: 'A' },
      { name: 'Lee', sid: 'B' },
      { name: 'Jo', sid: 'C' },
    ],
    route: { required: [], unavailable: [], rules: [], independent: true },
    copy_preview: {
      source: scope.copy_from,
      source_site: 'North',
      destination_site: 'South',
      policy_revision: '6',
      title: 'Align',
      digest: 'a'.repeat(64),
      readers: 4,
      supervisors: 3,
      attachments: 2,
    },
  }) as unknown as SopReviewers;
const signal = new AbortController().signal;
const checks = { sites, author: 'A', reviewers: async (scope: SopRouteScope) => review(scope) };
const first = source('ONE');
const reason = 'New work area';
const receipt = { reference: 'S-ONE', revision: '1', outcome: 'draft' as const };

it('previews 500 approved sources with a single scoped read each and no retained roster or content', async () => {
  const rows = Array.from({ length: 500 }, (_, i) => source('P' + i));
  rows[0].revision_note = 'Older review notes stay out of the preflight.';
  const reviewers = vi.fn(checks.reviewers);
  const progress = vi.fn();
  const plan = await inspectCopies(rows, input, { ...checks, reviewers }, signal, progress);
  expect(reviewers).toHaveBeenCalledTimes(500);
  expect(reviewers).toHaveBeenLastCalledWith({
    folder: 'South / Bench',
    procedure_id: 'S-P499',
    copy_from: { procedure_id: 'P499', revision: '2' },
    signoffs: 1,
    tags: ['Blue'],
  });
  expect(progress).toHaveBeenLastCalledWith(500);
  expect(plan[0].review).toMatchObject({
    approvers: ['B'],
    names: ['Lee'],
    readers: 4,
    supervisors: 3,
    attachments: 2,
    digest: 'a'.repeat(64),
  });
  expect(JSON.stringify(plan)).not.toMatch(/"people"|"steps"|"route"|"Pat"/);
  expect(JSON.stringify(plan)).not.toContain('Older review notes');
  await expect(inspectCopies([...rows, first], input, checks, signal)).rejects.toThrow(/500/);
});

it('rejects duplicate IDs, same-site rows, and missing source rights before any scoped reads', async () => {
  const reviewers = vi.fn(checks.reviewers);
  const result = await inspectCopies(
    [
      first,
      source('TWO'),
      { ...source('OTHER'), folder: 'South' },
      { ...source('HIDDEN'), folder: 'East' },
    ],
    { ...input, overrides: { ONE: 's-two' } },
    { ...checks, reviewers },
    signal,
  );
  expect(result.every((item) => item.message && !item.review)).toBe(true);
  expect(reviewers).not.toHaveBeenCalled();
});

it('honors required signers first, preserves two signatures and refuses missing grants or author review', async () => {
  const rows = [
    { ...first, signoffs: 2 },
    source('TWO'),
    source('THREE'),
    source('FOUR'),
    source('FIVE'),
  ];
  const reviewers = async (scope: SopRouteScope) => {
    const data = review(scope);
    switch (scope.copy_from?.procedure_id) {
      case 'ONE':
        data.route!.required = ['C'];
        break;
      case 'TWO':
        data.route!.required = ['A'];
        break;
      case 'THREE':
        data.sites = ['South'];
        break;
      case 'FOUR':
        data.copy_preview!.readers = -1;
        break;
      case 'FIVE':
        throw new LeanRejection('Source on hold', true);
    }
    return data;
  };
  const plan = await inspectCopies(rows, input, { ...checks, reviewers }, signal);
  expect(plan[0].review?.approvers).toEqual(['C', 'B']);
  expect(plan[0].target.signoffs).toBe(2);
  expect(plan.slice(1).every((item) => !!item.message && !item.review)).toBe(true);
  expect(plan[4].message).toEqual('Source on hold');
});

it('requires an explicit second signature when the destination requires two reviewers', async () => {
  const reviewers = async (scope: SopRouteScope) => {
    const data = review(scope);
    data.route!.required = ['C', 'B'];
    return data;
  };
  const [blocked] = await inspectCopies([first], input, { ...checks, reviewers }, signal);
  expect(blocked.message).toMatch(/two independent signatures/);
  expect(blocked.review).toBeUndefined();
  const [ready] = await inspectCopies(
    [first],
    { ...input, two: true },
    { ...checks, reviewers },
    signal,
  );
  expect(ready.review?.approvers).toEqual(['C', 'B']);
});

it('shows exact alternate candidates and binds the reviewed pool without picking a signer', async () => {
  const reviewers = async (scope: SopRouteScope) => {
    const data = review(scope);
    Object.assign(data.route!, {
      pools: [{ name: 'Bench', members: ['B', 'C'] }],
      candidates: ['C', 'B'],
      pool_preview: '2'.repeat(64),
    });
    return data;
  };
  const [item] = await inspectCopies([first], input, { ...checks, reviewers }, signal);
  expect(item.review?.names).toEqual(['Jo', 'Lee']);
  const save = vi.fn(async () => receipt);
  await submitCopy(item, reason, async () => detail(first), save, vi.fn(), signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ pool_preview: '2'.repeat(64) }),
    expect.any(Function),
  );
  expect(save).not.toHaveBeenCalledWith(
    expect.objectContaining({ approvers: expect.anything() }),
    expect.any(Function),
  );
});

it('cancels preflight at a boundary and propagates uncertain access failures', async () => {
  const controller = new AbortController();
  const reviewers = vi.fn(checks.reviewers);
  await expect(
    inspectCopies([first, source('TWO')], input, { ...checks, reviewers }, controller.signal, () =>
      controller.abort(),
    ),
  ).rejects.toThrow();
  expect(reviewers).toHaveBeenCalledTimes(1);
  await expect(
    inspectCopies(
      [first],
      input,
      {
        ...checks,
        reviewers: async () => {
          throw new LeanRejection('Access changed', false);
        },
      },
      signal,
    ),
  ).rejects.toThrow('Access changed');
});

it('saves a new draft with original steps and translations, a fresh training check, and an exact recoverable receipt', async () => {
  const [item] = await inspectCopies([first], input, checks, signal);
  const report = vi.fn();
  const save = vi.fn(async () => receipt);
  await submitCopy(item, reason, async () => detail(first), save, report, signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.objectContaining({
        procedure_id: 'S-ONE',
        folder: 'South / Bench',
        steps: detail(first).content.steps,
        translations: detail(first).content.translations,
        requires_reverification: true,
        revision_note: reason,
      }),
      approvers: ['B'],
      expected_revision: '0',
      expected_status: null,
      site_copy: { source: { procedure_id: 'ONE', revision: '2' }, reviewed: 'a'.repeat(64) },
    }),
    expect.any(Function),
  );
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'ONE', target: 'S-ONE', revision: '1', submitted: true }),
  );
});

it('declines stale or controlled content before saving and never reports an uncertain save as skipped', async () => {
  const [item] = await inspectCopies([first], input, checks, signal);
  const report = vi.fn();
  const save = vi.fn(async () => receipt);
  for (const current of [
    { ...detail(first), held: true },
    { ...detail(first), held: undefined },
    { ...detail(first), source_snapshot: 'controlled' },
    detail({ ...first, tags: ['Different'] }),
    detail({ ...first, revision: '3' }),
    { ...detail(first), sites: ['North'] },
  ]) {
    await submitCopy(item, reason, async () => current as ProcedureResponse, save, report, signal);
  }
  expect(save).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledTimes(6);
  report.mockClear();
  let replay: ((reply: typeof receipt) => void) | undefined;
  await expect(
    submitCopy(
      item,
      reason,
      async () => detail(first),
      async (_, callback) => {
        replay = callback;
        throw new Error('Disconnected');
      },
      report,
      signal,
    ),
  ).rejects.toThrow('Disconnected');
  await expect(
    submitCopy(
      item,
      reason,
      async () => detail(first),
      async () => ({ ...receipt, reference: 'OTHER' }),
      report,
      signal,
    ),
  ).rejects.toThrow();
  expect(report).not.toHaveBeenCalled();
  replay!(receipt);
  expect(report).toHaveBeenCalledOnce();
});
