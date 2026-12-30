import { uiText } from '../interfaceLanguage';
import { it, expect, vi } from 'vitest';
import type {
  ProcedureResponse,
  ProcedureSummary,
  SopApprovalPlan,
  SopRouteScope,
  SaveProcedure,
} from '../generated/types.gen';
import { LeanRejection } from '../leanCommands';
import { emptyChange, proposedChanges } from './catalog';
import { inspectBatch, submitBatch, type BatchChecks } from './batch';

const row = (procedure_id: string) =>
  ({
    procedure_id,
    title: 'Use the fixture',
    station: 'Weld',
    operation: 'Fit',
    revision: '3',
    status: 'approved',
    tags: ['Fixture'],
    requires_reverification: true,
    signoffs: 2,
    part_number: '0012',
    languages: ['en', 'es'],
    approvals: 2,
    changed_at: '2026-12-01',
    revision_note: 'Correct the reading.',
  }) satisfies ProcedureSummary;
const detail = (source: ProcedureSummary) =>
  ({
    selected: source,
    current: source,
    latest: source,
    held: false,
    content: {
      procedure_id: source.procedure_id,
      language: 'en',
      signoffs: source.signoffs,
      requires_reverification: true,
      steps: [
        {
          title: 'Read the gauge',
          instruction: 'Read the blue mark',
          expected: '12',
          critical: true,
        },
      ],
      tags: source.tags,
      translations: [{ language: 'es', title: 'Prueba' }],
    },
    approvers: [
      { sid: 'one', name: 'Morgan' },
      { sid: 'two', name: 'Ray' },
    ],
  }) as unknown as ProcedureResponse;
const a = row('A'),
  b = row('B'),
  c = row('C');
const plan = proposedChanges([a, b, c], {
  ...emptyChange,
  folderAction: 'set',
  folder: 'Welding / Cell 1',
});
const signal = new AbortController().signal;
const people = [
  { sid: 'one', name: 'Morgan' },
  { sid: 'two', name: 'Ray' },
  { sid: 'three', name: 'Ash' },
  { sid: 'other-account', name: 'Morgan' },
];
function checks(
  read: BatchChecks['read'] = async (item) => detail(item),
  reviewers: BatchChecks['reviewers'] = async () => ({ people }),
): BatchChecks {
  return { read, reviewers, author: 'author' };
}

it('previews a separate accountable owner and never replaces the author or signers', async () => {
  const plan = proposedChanges([a, b], { ...emptyChange, ownership: { sid: 'three' } });
  const verify = checks(async (item) => ({
    ...detail(item),
    accountable_owner: item.procedure_id === 'A' ? people[1] : people[2],
  }));
  const preview = await inspectBatch(plan, verify, signal);
  expect(preview[0].detailsPreview).toContainEqual({
    label: 'Accountable owner',
    before: 'Ray',
    after: 'Ash',
  });
  expect(preview[1].ready).toBe(false);
  const sent: Omit<SaveProcedure, 'expected_context'>[] = [];
  await submitBatch(
    preview,
    'Review responsibility',
    verify,
    async (command) => {
      sent.push(command);
      return { outcome: 'draft', revision: '4', reference: command.content.procedure_id };
    },
    () => {},
    signal,
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    accountable_owner: { sid: 'three' },
    approvers: ['one', 'two'],
    content: { requires_reverification: false },
  });
  expect(sent[0].content).not.toHaveProperty('accountable_owner');
});

it('rechecks owner identity even when the label matches and permits explicit clearing after loss of access', async () => {
  const source = { ...detail(a), accountable_owner: people[0] };
  const plan = proposedChanges([a], { ...emptyChange, ownership: { sid: 'three' } });
  const preview = await inspectBatch(
    plan,
    checks(async () => source),
    signal,
  );
  const stale = checks(
    async () => source,
    async () => ({ people: people.filter((person) => person.sid !== 'three') }),
  );
  const save = vi.fn();
  const results: boolean[] = [];
  await submitBatch(
    preview,
    'Test lost access',
    stale,
    save,
    (result) => results.push(result.submitted),
    signal,
  );
  expect(save).not.toHaveBeenCalled();
  expect(results).toEqual([false]);
  const clear = proposedChanges([a], { ...emptyChange, ownership: { sid: null } });
  const verify = checks(async () => ({
    ...source,
    accountable_owner: { sid: 'disabled', name: 'Former colleague' },
  }));
  const remove = await inspectBatch(clear, verify, signal);
  expect(remove[0].ready).toBe(true);
  const changes: Omit<SaveProcedure, 'expected_context'>[] = [];
  await submitBatch(
    remove,
    'Remove the former owner',
    verify,
    async (body) => {
      changes.push(body);
      return { outcome: 'draft', revision: '4', reference: 'A' };
    },
    () => {},
    signal,
  );
  expect(changes[0].accountable_owner).toEqual({ sid: null });
});

it('checks and saves a 500-instruction tag change against each current approval', async () => {
  const roots = Array.from({ length: 500 }, (_, i) => row('WI-' + String(i + 1).padStart(3, '0')));
  const plan = proposedChanges(roots, {
    ...emptyChange,
    addTags: 'Shift B',
    removeTags: 'Fixture',
  });
  const reads = new Map<string, number>();
  const verify = checks(async (item) => {
    const count = (reads.get(item.procedure_id) ?? 0) + 1;
    reads.set(item.procedure_id, count);
    return { ...detail(item), held: count === 2 && item.procedure_id === 'WI-201' };
  });
  const preview = await inspectBatch(plan, verify, signal);
  expect(preview.filter((p) => p.ready)).toHaveLength(500);
  expect(preview[499].changes).toContainEqual({
    label: 'Tags',
    before: 'Fixture',
    after: 'Shift B',
  });
  const results: string[] = [];
  const save = vi.fn(async ({ content }: Pick<SaveProcedure, 'content'>) => ({
    outcome: 'draft' as const,
    revision: '4',
    reference: content.procedure_id,
  }));
  await submitBatch(
    preview,
    'Review reading tags.',
    verify,
    save,
    (row) => results.push(row.id),
    signal,
  );
  expect(results).toEqual(roots.map((r) => r.procedure_id));
  expect(save).toHaveBeenCalledTimes(499);
  expect(save.mock.calls.some(([q]) => q.content.procedure_id === 'WI-201')).toBe(false);
  expect(
    save.mock.calls.every(
      ([q]) => q.content.tags?.join(',') === 'Shift B' && !q.content.requires_reverification,
    ),
  ).toBe(true);
  expect([...reads.values()].every((count) => count === 2)).toBe(true);
});

it('cannot expose a partial preview when cancelled on a later row', async () => {
  const controller = new AbortController();
  const read = vi.fn(async (item: ProcedureSummary) => detail(item));
  await expect(
    inspectBatch(plan, checks(read), controller.signal, (count) => {
      if (count === 2) controller.abort();
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps ordered signatures during a library move and leaves the old handover note in history', async () => {
  const verify = checks(async (row) => ({
    ...detail(row),
    handoff: {
      ordered: true,
      contributors: [{ sid: 'three', name: 'Ash' }],
      unavailable: [],
      note: 'Please check',
    },
  }));
  const batch = await inspectBatch(plan.slice(0, 1), verify, signal);
  expect(batch[0].route).toMatch(/in order/i);
  const save = vi.fn(async () => ({ outcome: 'draft' as const, reference: 'A', revision: '4' }));
  await submitBatch(batch, 'Move the gauge', verify, save, vi.fn(), signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ handoff: { ordered: true }, approvers: ['one', 'two'] }),
    expect.any(Function),
  );
});

it('shows ineligible changes before saving and rechecks a later change without superseding it', async () => {
  const get = vi.fn(async (item: ProcedureSummary) => {
    const d = detail(item);
    if (item.procedure_id === 'B') return { ...d, latest: { ...b, revision: '4' } };
    return d;
  });
  const batch = await inspectBatch(plan, checks(get), signal);
  expect(batch.map((x) => x.ready)).toEqual([true, false, true]);
  expect(batch[0].route).toContain('Morgan');
  expect(batch[1].message).toMatch(/newer/);
  const save = vi.fn(async () => ({ outcome: 'draft' as const, reference: 'A', revision: '4' }));
  const results: string[] = [];
  await submitBatch(
    batch,
    'Move into cell 1',
    checks(async (item) => ({ ...detail(item), held: item === c })),
    save,
    (receipt) => results.push(receipt.message),
    signal,
  );
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(
    {
      expected_revision: '3',
      expected_status: 'approved',
      expect_no_holds: true,
      approvers: ['one', 'two'],
      content: {
        ...detail(a).content,
        requires_reverification: false,
        folder: 'Welding / Cell 1',
        revision_note: 'Move into cell 1',
      },
    },
    expect.any(Function),
  );
  expect(results[0]).toMatch(/Revision 4/);
  expect(results[1]).toMatch(/hold/i);
  expect(detail(a).content.folder).toBeUndefined();
});
it('does not send a batch to different people with the same display name', async () => {
  const batch = await inspectBatch([plan[0]], checks(), signal);
  const save = vi.fn(async () => ({ outcome: 'draft' as const, reference: 'A', revision: '4' }));
  const report = vi.fn();
  await submitBatch(
    batch,
    'Move into cell 1',
    checks(async (item) => {
      const source = detail(item);
      return {
        ...source,
        approvers: source.approvers?.map((person, i) =>
          i ? person : { ...person, sid: 'other-account' },
        ),
      };
    }),
    save,
    report,
    signal,
  );
  expect(save).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 'A',
      submitted: false,
      message: expect.stringMatching(/reviewers changed/i),
    }),
  );
});
it('records each confirmed draft and stops after the first uncertain save', async () => {
  const batch = await inspectBatch(plan, checks(), signal);
  const sent: string[] = [];
  const confirmed: string[] = [];
  await expect(
    submitBatch(
      batch,
      'Refresh the folder',
      checks(),
      async (draft) => {
        const key = draft.content.procedure_id;
        sent.push(key);
        if (key === 'B') throw new Error('Unconfirmed');
        return { outcome: 'draft', reference: key, revision: '4' };
      },
      (entry) => confirmed.push(entry.id),
      signal,
    ),
  ).rejects.toThrow(/Unconfirmed/);
  expect(sent).toEqual(['A', 'B']);
  expect(confirmed).toEqual(['A']);
});
it('skips unchanged and newly linked content and refuses a mismatched receipt', async () => {
  const copy = proposedChanges([a], { ...emptyChange, addTags: 'fixture' });
  const get = vi.fn(async (item) => detail(item));
  const batch = await inspectBatch(copy, checks(get), signal);
  expect(batch[0].ready).toBe(false);
  expect(get).not.toHaveBeenCalled();
  const linked = await inspectBatch(
    [plan[0]],
    checks(async (item) => ({
      ...detail(item),
      links_changed: [{ procedure_id: 'S', revision: '1' }],
    })),
    signal,
  );
  expect(linked[0].ready).toBe(false);
  const approved = await inspectBatch([plan[0]], checks(get), signal);
  await expect(
    submitBatch(
      approved,
      'New tags',
      checks(get),
      async () => ({ outcome: 'draft', reference: 'B', revision: '4' }),
      () => {},
      signal,
    ),
  ).rejects.toThrow(/receipt/);
});

const required: SopApprovalPlan = {
  rules: ['New weld cell'],
  independent: true,
  required: ['three'],
  unavailable: [],
};
const single = (row: ProcedureSummary) => {
  const source = detail(row);
  return {
    ...source,
    content: { ...source.content, signoffs: 1 as const },
    approvers: people.slice(0, 1),
  };
};

it('checks the final folder and tags twice, keeps existing reviewers and avoids requalification', async () => {
  const [move] = proposedChanges([{ ...a, signoffs: 1 }], {
    ...emptyChange,
    folderAction: 'set',
    folder: 'Production/QA',
    addTags: 'Weld',
    removeTags: 'Fixture',
  });
  const reviewers = vi.fn(async (_scope: SopRouteScope) => ({ people, route: required }));
  const service = checks(async (row) => single(row), reviewers);
  const batch = await inspectBatch([move], service, signal);
  expect(batch[0]).toMatchObject({
    ready: true,
    route: expect.stringMatching(/Morgan.*Ash/),
    rules: expect.stringContaining('New weld cell'),
  });
  const save = vi.fn(async () => ({ reference: 'A', revision: '4', outcome: 'draft' as const }));
  await submitBatch(batch, 'Move the gauges', service, save, vi.fn(), signal);
  const scope = { procedure_id: 'A', folder: 'Production / QA', tags: ['Weld'] };
  expect(reviewers.mock.calls).toEqual([[scope], [scope]]);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      approvers: ['one', 'three'],
      content: {
        ...single(a).content,
        folder: scope.folder,
        tags: scope.tags,
        requires_reverification: false,
        signoffs: 2,
        revision_note: 'Move the gauges',
      },
    }),
    expect.any(Function),
  );
});

it('skips locally invalid rows, unavailable reviewers, self-review and conflicting routes', async () => {
  const tags = ['1', '2', '3', '4', '5', '6', '7', '8'];
  const patches = proposedChanges([{ ...a, tags }, b, c, row('D'), row('E'), row('F')], {
    ...emptyChange,
    addTags: 'Weld',
  });
  const reviewers = vi.fn(async ({ procedure_id }: SopRouteScope) => {
    if (procedure_id === 'B') return { people, route: { ...required, independent: false } };
    if (procedure_id === 'C') return { people, route: { ...required, unavailable: ['three'] } };
    if (procedure_id === 'D') return { people, route: { ...required, required: [] } };
    if (procedure_id === 'E') return { people: people.slice(1) };
    return { people };
  });
  const batch = await inspectBatch(
    patches,
    { ...checks(undefined, reviewers), author: 'one' },
    signal,
  );
  expect(batch.map((item) => item.ready)).toEqual([false, false, false, false, false, true]);
  expect(reviewers).toHaveBeenCalledTimes(5);
  for (const [index, message] of [
    /tags/i,
    /two/i,
    /unavailable/i,
    /author/i,
    /reviewer/i,
  ].entries())
    expect(batch[index].message).toMatch(message);
});

it('skips a changed rule, then a known save conflict, and still sends the last eligible row', async () => {
  const batch = await inspectBatch(plan, checks(), signal);
  const current = checks(undefined, async ({ procedure_id }) => ({
    people,
    route: procedure_id === 'A' ? { ...required, required: ['one'] } : null,
  }));
  const attempted: string[] = [];
  const saved = vi.fn();
  await submitBatch(
    batch,
    'Move',
    current,
    async (draft) => {
      const reference = draft.content.procedure_id;
      attempted.push(reference);
      if (reference === 'B') throw new LeanRejection('A newer rule applies.', true);
      return { reference, revision: '4', outcome: 'draft' };
    },
    saved,
    signal,
  );
  expect(attempted).toEqual(['B', 'C']);
  expect(saved.mock.calls.map(([entry]) => [entry.id, entry.submitted])).toEqual([
    ['A', false],
    ['B', false],
    ['C', true],
  ]);
  expect(saved.mock.calls[1][0].message).toContain('newer rule');
});

it('fails closed on an unresolved write, revoked access, or an interrupted route check', async () => {
  const batch = await inspectBatch(plan, checks(), signal);
  const unresolved = vi.fn(async (_draft: Omit<SaveProcedure, 'expected_context'>) => {
    throw new LeanRejection('Uncertain', false);
  });
  await expect(submitBatch(batch, 'Move', checks(), unresolved, vi.fn(), signal)).rejects.toThrow(
    'Uncertain',
  );
  expect(unresolved).toHaveBeenCalledOnce();
  const save = vi.fn();
  const revoked = checks(undefined, async () => {
    throw new Error('Access changed');
  });
  await expect(submitBatch(batch, 'Move', revoked, save, vi.fn(), signal)).rejects.toThrow(
    'Access changed',
  );
  const controller = new AbortController();
  const abort = checks(undefined, async () => {
    controller.abort();
    return { people };
  });
  await expect(
    submitBatch(batch, 'Move', abort, save, vi.fn(), controller.signal),
  ).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
});

it('keeps a two-signature minimum and never fills a missing reviewer by guessing', async () => {
  const service = checks(
    async (item) => ({ ...detail(item), approvers: [] }),
    async ({ procedure_id }) => {
      if (procedure_id === 'A') return { people, route: required };
      if (procedure_id === 'B') return { people: people.slice(0, 1) };
      return { people, route: { ...required, required: [] } };
    },
  );
  const batch = await inspectBatch(plan, service, signal);
  expect(batch.map((item) => item.ready)).toEqual([false, false, true]);
  expect(batch[0].message).toMatch(/second reviewer/);
  expect(batch[1].message).toMatch(/too few/i);
  const sent: Omit<SaveProcedure, 'expected_context'>[] = [];
  await submitBatch(
    batch,
    'Move',
    service,
    async (draft) => {
      sent.push(draft);
      return { outcome: 'draft', reference: draft.content.procedure_id, revision: '4' };
    },
    vi.fn(),
    signal,
  );
  expect(sent).toHaveLength(1);
  expect(sent[0].approvers).toBeUndefined();
  expect(sent[0].content.signoffs).toBe(2);
});

it('checks retained approval rules when removing the final tag and moving to Unfiled', async () => {
  const source = { ...a, folder: 'Production' };
  const patches = proposedChanges([source], {
    ...emptyChange,
    folderAction: 'remove',
    removeTags: 'Fixture',
  });
  const reviewers = vi.fn(async (_scope: SopRouteScope) => ({ people, route: required }));
  const batch = await inspectBatch(
    patches,
    checks(async (item) => {
      const original = detail(item);
      return { ...original, content: { ...original.content, folder: item.folder } };
    }, reviewers),
    signal,
  );
  expect(reviewers).toHaveBeenCalledWith({
    procedure_id: 'A',
    folder: null,
    tags: [],
    signoffs: 2,
  });
  expect(batch[0]).toMatchObject({ ready: false, rules: expect.stringContaining('New weld cell') });
});

it('continues after a confirmed missing row and fails closed on incomplete checks', async () => {
  const service = checks(async (row) => {
    if (row === a) throw new LeanRejection('No longer available', true);
    if (row === b) return { ...detail(row), held: undefined } as unknown as ProcedureResponse;
    return detail(row);
  });
  const batch = await inspectBatch(plan, service, signal);
  expect(batch.map((item) => item.ready)).toEqual([false, false, true]);
  expect(batch[0].message).toContain('No longer available');
  expect(batch[1].message).toMatch(/hold/i);
});

it('never disables training for a patch containing changes to the actual work', async () => {
  const changed = { ...plan[0], fields: { ...plan[0].fields, steps: [] } };
  const [item] = await inspectBatch([changed], checks(), signal);
  expect(item.ready).toBe(false);
  expect(item.message).toMatch(/individual/i);
});

it('confirms the exact alternate group a second time and never turns the pool into fixed assignments', async () => {
  const candidates = people.slice(0, 3).map(({ sid }) => sid);
  let digest = 'a'.repeat(64);
  const service = checks(
    async (item) => ({ ...detail(item), review_pool: true, approvers: people.slice(0, 3) }),
    async ({ signoffs }) => {
      expect(signoffs).toBe(2);
      return {
        people,
        route: {
          ...required,
          required: [],
          pools: [{ name: 'New weld cell', members: candidates }],
          candidates,
          pool_preview: digest,
        },
      };
    },
  );
  const batch = await inspectBatch(plan.slice(0, 1), service, signal);
  expect(batch[0]).toMatchObject({ ready: true, signoffs: 2, pool_preview: digest, approvers: [] });
  const save = vi.fn(async () => ({ reference: 'A', revision: '4', outcome: 'draft' as const }));
  const report = vi.fn();
  digest = 'b'.repeat(64);
  await submitBatch(batch, 'Move', service, save, report, signal);
  expect(save).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({
      submitted: false,
      message: expect.stringMatching(/reviewers changed/i),
    }),
  );
  const updated = await inspectBatch(plan.slice(0, 1), service, signal);
  await submitBatch(updated, 'Move', service, save, report, signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ pool_preview: digest }),
    expect.any(Function),
  );
  expect(save.mock.calls[0]).not.toHaveProperty('0.approvers');
});

it('can switch languages after reviewing paper and ordered signatures without changing a reviewer or draft', async () => {
  let ordered = true;
  let employee = 'Ready';
  const check = checks(
    async (item) => ({
      ...detail(item),
      handoff: { ordered, contributors: [], unavailable: [], note: '' },
      content: { ...detail(item).content, paper: { header_colour: '#000000' } },
    }),
    async () => ({
      people: [
        { sid: 'one', name: employee },
        { sid: 'two', name: 'Review' },
      ],
    }),
  );
  const proposals = proposedChanges([a], {
    ...emptyChange,
    details: { colours: { header_colour: '#ffffff' } },
  });
  const batch = await inspectBatch(proposals, { ...check, t: uiText('es') }, signal);
  expect(batch[0].route).toBe('En orden · Ready y Review');
  expect(batch[0].message).toBe('Listo para revisar');
  const save = vi.fn(async () => ({ reference: 'A', revision: '4', outcome: 'draft' as const }));
  const result = vi.fn();
  await submitBatch(batch, 'Ready', { ...check, t: uiText('en') }, save, result, signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      approvers: ['one', 'two'],
      handoff: { ordered: true },
      content: expect.objectContaining({ revision_note: 'Ready' }),
    }),
    expect.any(Function),
  );
  expect(result).toHaveBeenCalledWith(expect.objectContaining({ submitted: true }));
  save.mockClear();
  ordered = false;
  await submitBatch(batch, 'Ready', check, save, result, signal);
  ordered = true;
  employee = 'Different name';
  await submitBatch(batch, 'Ready', check, save, result, signal);
  expect(save).not.toHaveBeenCalled();
  expect(result.mock.calls.slice(1).map(([row]) => row.submitted)).toEqual([false, false]);
});
