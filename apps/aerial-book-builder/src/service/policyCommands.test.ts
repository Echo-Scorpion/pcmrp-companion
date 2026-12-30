import { beforeEach, expect, it, vi } from 'vitest';
import {
  classifyParts,
  setPartLead,
  changeTypeDefault,
  createPartType,
  updatePartType,
  deletePartType,
} from './client';
import {
  PolicyCommands,
  validIntent,
  canApplyPolicyEdit,
  assignmentRevision,
  type PolicyEdit,
} from './policyCommands';
import { MemoryStorage } from '../pilot/testFixtures';
import type { InventorySession } from './inventorySession';
import type { ChangeResponse } from './generated/types.gen';

vi.mock('./client', () => ({
  classifyParts: vi.fn(),
  setPartLead: vi.fn(),
  changeTypeDefault: vi.fn(),
  createPartType: vi.fn(),
  updatePartType: vi.fn(),
  deletePartType: vi.fn(),
}));
const lead = vi.mocked(setPartLead);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const edit = { kind: 'part-lead' as const, part_number: 'COMP', days: 2.5 };
function reply(status: ChangeResponse['status'] = 'applied') {
  const data: ChangeResponse = {
    contract: 'companion-v1',
    context,
    status,
    policy_revision: '2',
    cursor: '3',
    reason: null,
  };
  return {
    data,
    request: new Request('https://fixture.invalid'),
    response: new Response('', { status: status === 'applied' ? 200 : 409 }),
  };
}
function fixture(storage = new MemoryStorage()) {
  const snapshot = {
    online: true,
    blocked: false,
    view: { role: 'Administrator', context, policy_revision: '7' },
  } as ReturnType<InventorySession['getSnapshot']>;
  const owner = {
    getSnapshot: () => snapshot,
    refresh: vi.fn(async () => true),
    refreshPolicy: vi.fn(async (_cursor: string, _revision: string) => true),
    denyAccess: vi.fn(),
  };
  const commands = new PolicyCommands(context.instance_id, storage, owner);
  const stop = commands.start();
  return { commands, storage, snapshot, owner, stop };
}
it('checks each employee grant, Windows identity and command independently', () => {
  const operator = { context, role: 'Operator' as const };
  const none = {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
  };
  const typeEdit: PolicyEdit = { kind: 'classification', part_number: 'COMP', ticket_type: 'FAB' };
  const create: PolicyEdit = { kind: 'type-create', value: { name: 'New', color: '#123456' } };
  for (const permission of Object.keys(none) as (keyof typeof none)[]) {
    const access = {
      contract: 'companion-v1' as const,
      ...operator,
      permissions: { ...none, [permission]: true },
    };
    expect(canApplyPolicyEdit(operator, access, typeEdit)).toBe(permission === 'assign_part_types');
    expect(canApplyPolicyEdit(operator, access, { ...typeEdit, ticket_type: null })).toBe(false);
    expect(canApplyPolicyEdit(operator, access, create)).toBe(permission === 'manage_part_types');
    expect(
      canApplyPolicyEdit(operator, access, {
        kind: 'type-update',
        name: 'FAB',
        changes: { show_in_mrp: false, show_in_shortages: true, shortage_destination: 'drawings' },
      }),
    ).toBe(permission === 'manage_part_types');
    expect(canApplyPolicyEdit(operator, access, { kind: 'type-delete', name: 'New' })).toBe(
      permission === 'manage_part_types',
    );
    expect(
      canApplyPolicyEdit(operator, access, {
        kind: 'type-update',
        name: 'FAB',
        changes: { show_in_mrp: false, sourcing: 'buy' },
      }),
    ).toBe(false);
    expect(canApplyPolicyEdit(operator, access, edit)).toBe(false);
    expect(
      canApplyPolicyEdit(
        operator,
        { ...access, context: { ...context, actor_sid: context.actor_sid + '1' } },
        typeEdit,
      ),
    ).toBe(false);
  }
  expect(canApplyPolicyEdit(operator, null, typeEdit)).toBe(false);
  expect(canApplyPolicyEdit({ ...operator, role: 'Administrator' }, null, edit)).toBe(true);
});

beforeEach(() => {
  vi.resetAllMocks();
  lead.mockResolvedValue(reply());
  vi.mocked(classifyParts).mockResolvedValue(reply());
  vi.mocked(changeTypeDefault).mockResolvedValue(reply());
});

it('retains before dispatch, preserves fractional days and the displayed expected revision', async () => {
  const { commands, storage, owner } = fixture();
  lead.mockImplementationOnce(async (request) => {
    expect(storage.length).toBe(1);
    const saved = JSON.parse(storage.getItem(storage.key(0)!)!);
    expect(saved.id).toBe(request.headers['X-PCMRP-Command-Id']);
    expect(saved.body.edit.days).toBe(2.5);
    expect(request.body).toEqual({
      expected_context: context,
      expected_revision: '1',
      part_number: 'COMP',
      days: 2.5,
    });
    return reply();
  });
  await commands.submit(edit, '1', context);
  expect(commands.getSnapshot()).toMatchObject({ busy: false, pending: [], outcome: 'applied' });
  expect(storage.length).toBe(0);
  expect(owner.refreshPolicy).toHaveBeenCalledExactlyOnceWith('3', '2');
});

it('publishes the acknowledged edit and exact revision before refreshing Inventory', async () => {
  const { commands, owner } = fixture();
  owner.refreshPolicy.mockImplementationOnce(async () => {
    expect(commands.getSnapshot().lastApplied).toMatchObject({
      id: commands.getSnapshot().confirmedCommandId,
      revision: '2',
      intent: { expected_context: context, expected_revision: '1', edit },
    });
    return true;
  });
  await commands.submit(edit, '1', context);
  const applied = commands.getSnapshot().lastApplied;
  lead.mockResolvedValueOnce(reply('stale_revision'));
  await commands.submit({ ...edit, days: 9 }, '1', context);
  expect(commands.getSnapshot().lastApplied).toBe(applied);
});

it('lets the editor close once confirmed even while Inventory is still recalculating', async () => {
  const { commands, owner } = fixture();
  let finish!: (ok: boolean) => void;
  owner.refreshPolicy.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const closed = vi.fn();
  const save = commands
    .submit({ kind: 'classification', part_number: 'COMP', ticket_type: 'FAB' }, '1', context)
    .then(closed);
  await vi.waitFor(() => expect(owner.refreshPolicy).toHaveBeenCalledOnce());
  try {
    expect(closed).toHaveBeenCalledWith('applied');
  } finally {
    finish(true);
    await save;
  }
});

it('releases a confirmed write before Inventory returns without unlocking a subsequent pending write', async () => {
  const { commands, owner } = fixture();
  let finishRead!: (ok: boolean) => void;
  let finishWrite!: (value: ReturnType<typeof reply>) => void;
  owner.refreshPolicy.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRead = resolve;
      }),
  );
  const first = commands.submit(edit, '1', context);
  await vi.waitFor(() => expect(owner.refreshPolicy).toHaveBeenCalledOnce());
  expect(commands.getSnapshot()).toMatchObject({ busy: false, pending: [], outcome: 'applied' });
  lead.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof reply>>((resolve) => {
        finishWrite = resolve;
      }),
  );
  const second = commands.submit({ ...edit, part_number: 'OTHER' }, '2', context);
  expect(commands.getSnapshot().busy).toBe(true);
  finishRead(true);
  await first;
  expect(commands.getSnapshot()).toMatchObject({ busy: true, pending: [expect.anything()] });
  finishWrite(reply());
  await second;
  expect(commands.getSnapshot()).toMatchObject({ busy: false, pending: [], outcome: 'applied' });
  expect(lead).toHaveBeenCalledTimes(2);
});

it.each(['Operator', 'offline', 'blocked'])('does not queue or send while %s', async (mode) => {
  const { commands, snapshot, storage } = fixture();
  if (mode === 'Operator') snapshot.view!.role = 'Operator';
  if (mode === 'offline') snapshot.online = false;
  if (mode === 'blocked') snapshot.blocked = true;
  await commands.submit(edit, '1', context);
  expect(lead).not.toHaveBeenCalled();
  expect(storage.length).toBe(0);
});

it('keeps an uncertain command across restart and retries the exact input only on request', async () => {
  const first = fixture();
  lead.mockRejectedValueOnce(new Error('Response lost'));
  await first.commands.submit(edit, '1', context);
  const pending = first.commands.getSnapshot().pending[0];
  first.stop();
  const next = fixture(first.storage);
  expect(next.commands.getSnapshot().pending).toEqual([pending]);
  expect(lead).toHaveBeenCalledTimes(1);
  await next.commands.submit({ ...edit, days: 20 }, '7', context);
  expect(lead).toHaveBeenCalledTimes(1);
  await next.commands.retry(pending.id);
  expect(lead).toHaveBeenCalledTimes(2);
  expect(lead.mock.calls[1][0]?.body).toEqual(lead.mock.calls[0][0]?.body);
  expect(lead.mock.calls[1][0]?.headers).toEqual(lead.mock.calls[0][0]?.headers);
  expect(next.commands.getSnapshot().pending).toHaveLength(0);
});

it('cannot retry another actor’s retained intent', async () => {
  const { commands, snapshot } = fixture();
  lead.mockRejectedValueOnce(new Error('Response lost'));
  await commands.submit(edit, '1', context);
  snapshot.view = { ...snapshot.view!, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } };
  await commands.retry(commands.getSnapshot().pending[0].id);
  expect(lead).toHaveBeenCalledTimes(1);
});

it('preserves the originating Book and exact part across recovery without changing the service request', async () => {
  const first = fixture();
  const book = { preparation_id: 'a'.repeat(32), part_number: edit.part_number };
  lead.mockRejectedValueOnce(new Error('Response lost'));
  await first.commands.submit(edit, '1', context, { book });
  const retained = first.commands.getSnapshot().pending[0];
  expect(retained.body.book).toEqual(book);
  expect(lead.mock.calls[0][0]?.body).not.toHaveProperty('book');
  first.stop();

  const reopened = fixture(first.storage);
  expect(reopened.commands.getSnapshot().pending[0]).toEqual(retained);
  await reopened.commands.retry(retained.id);
  expect(lead.mock.calls[1][0]?.body).toEqual(lead.mock.calls[0][0]?.body);
  expect(reopened.commands.getSnapshot().confirmedCommandId).toBe(retained.id);
  for (const invalid of [
    { ...book, part_number: 'OTHER' },
    { ...book, preparation_id: '' },
  ]) {
    await reopened.commands.submit(edit, '2', context, { book: invalid });
  }
  expect(lead).toHaveBeenCalledTimes(2);
});

it('recovers the exact selected Book parts with one anchored preparation and the original command ID', async () => {
  const first = fixture();
  const edit = {
    kind: 'classify-selection' as const,
    part_numbers: ['FAB-1', 'FAB-2'],
    ticket_type: 'WELD',
  };
  const book = { preparation_id: 'a'.repeat(32), part_number: 'FAB-1' };
  const classify = vi.mocked(classifyParts);
  classify.mockRejectedValueOnce(new Error('Reply lost')).mockResolvedValueOnce(reply());
  await first.commands.submit(edit, '1', context, {
    book: { ...book, part_number: 'NOT-SELECTED' },
  });
  expect(classify).not.toHaveBeenCalled();
  await first.commands.submit(edit, '1', context, { book });
  const retained = first.commands.getSnapshot().pending[0];
  first.stop();
  const reopened = fixture(first.storage);
  expect(reopened.commands.getSnapshot().pending[0]).toEqual(retained);
  expect(retained.body.book).toEqual(book);
  expect(retained.body.edit).toEqual(edit);
  await reopened.commands.retry(retained.id);
  const [original, retry] = classify.mock.calls.map(([options]) => options);
  expect(original.body).not.toHaveProperty('book');
  expect(retry.body).toEqual(original.body);
  expect(retry.headers['X-PCMRP-Command-Id']).toBe(original.headers['X-PCMRP-Command-Id']);
  expect(reopened.commands.getSnapshot().pending).toHaveLength(0);
});

it('identifies a removed registry type when a retained selection is rejected', async () => {
  const { commands } = fixture();
  const rejected = reply('invalid_change');
  rejected.data.reason = 'unknown_part_type';
  vi.mocked(classifyParts).mockResolvedValueOnce(rejected);
  await commands.submit(
    { kind: 'classify-selection', part_numbers: ['FAB-1', 'FAB-2'], ticket_type: 'OLD' },
    '1',
    context,
  );
  expect(commands.getSnapshot()).toMatchObject({
    pending: [],
    outcome: 'invalid_change',
    message: expect.stringContaining('no longer in the shared registry'),
  });
});

it.each(['stale_revision', 'invalid_change', 'changed_command'] as const)(
  'acknowledges a retained %s without resubmitting',
  async (status) => {
    const { commands, storage } = fixture();
    lead.mockResolvedValueOnce(reply(status));
    await commands.submit(edit, '1', context);
    expect(commands.getSnapshot()).toMatchObject({ outcome: status, pending: [] });
    expect(storage.length).toBe(0);
    expect(lead).toHaveBeenCalledOnce();
  },
);

it('retains uncertain outcome after closing and does not treat cancellation as a failed write', async () => {
  const { commands, stop, storage } = fixture();
  let finish!: (value: ReturnType<typeof reply>) => void;
  lead.mockImplementationOnce(
    () =>
      new Promise<ReturnType<typeof reply>>((resolve) => {
        finish = resolve;
      }),
  );
  const sending = commands.submit(edit, '1', context);
  stop();
  finish(reply());
  await sending;
  expect(storage.length).toBe(1);
  expect(commands.getSnapshot().outcome).toBeNull();
});

it.each([401, 403, 426])(
  'withdraws reads after write access status %i and retains explicit recovery',
  async (status) => {
    const { commands, owner } = fixture();
    lead.mockResolvedValueOnce({
      data: undefined,
      error: { error: 'forbidden' },
      response: new Response('', { status }),
      request: new Request('https://fixture.invalid'),
    });
    await commands.submit(edit, '1', context);
    expect(owner.denyAccess).toHaveBeenCalledOnce();
    expect(commands.getSnapshot().pending).toHaveLength(1);
  },
);

it('never sends when durable local retention fails', async () => {
  const { commands, storage } = fixture();
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Full');
  });
  await commands.submit(edit, '1', context);
  expect(commands.getSnapshot().storageError).toBe(true);
  expect(lead).not.toHaveBeenCalled();
});

it('keeps service commands separate from synthetic pilot recovery keys', async () => {
  const storage = new MemoryStorage();
  storage.setItem(`pcmrp-pilot:v1:${context.instance_id}:command:unrelated`, 'old pilot data');
  const { commands } = fixture(storage);
  await commands.submit(edit, '1', context);
  expect(commands.getSnapshot().storageError).toBe(false);
  expect(storage.length).toBe(1);
});

it('dispatches only named classification and type-default commands', async () => {
  const { commands } = fixture();
  await commands.submit(
    { kind: 'classification', part_number: 'COMP', ticket_type: null },
    '1',
    context,
  );
  expect(vi.mocked(classifyParts).mock.lastCall?.[0]?.body).toMatchObject({
    parts: [{ part_number: 'COMP', ticket_type: null }],
  });
  await commands.submit({ kind: 'type-default', name: 'FAB', days: 10 }, '2', context);
  expect(vi.mocked(changeTypeDefault).mock.lastCall?.[0]?.body).toMatchObject({
    name: 'FAB',
    days: 10,
  });
});

it('rejects malformed persisted intent and invalid days without dispatch', async () => {
  const value = { edit, expected_context: context, expected_revision: '1' };
  expect(validIntent(value)).toBe(true);
  for (const bad of [NaN, Infinity, -1, 3651, '2'])
    expect(validIntent({ ...value, edit: { ...edit, days: bad } })).toBe(false);
  expect(validIntent({ ...value, role: 'Administrator' })).toBe(false);
  expect(validIntent({ ...value, edit: { kind: 'type-default', name: 'FAB', days: 2.5 } })).toBe(
    false,
  );
});

it.each(['CNC Plasma', null])(
  'applies %s to an exact selection in one replay-safe command',
  async (type) => {
    const first = fixture();
    const parts = ['00142', 'A-99'];
    vi.mocked(classifyParts).mockRejectedValueOnce(new Error('Response lost'));
    await first.commands.submit(
      { kind: 'classify-selection', part_numbers: parts, ticket_type: type },
      '7',
      context,
    );
    const pending = first.commands.getSnapshot().pending[0];
    parts.push('DO-NOT-EDIT');
    first.stop();
    const next = fixture(first.storage);
    expect(next.commands.getSnapshot().pending).toEqual([pending]);
    expect(classifyParts).toHaveBeenCalledTimes(1);
    await next.commands.retry(pending.id);
    const requests = vi.mocked(classifyParts).mock.calls.map(([input]) => input);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request?.headers?.['X-PCMRP-Command-Id']).toBe(pending.id);
      expect(request?.body).toEqual({
        expected_context: context,
        expected_revision: '7',
        parts: [
          { part_number: '00142', ticket_type: type },
          { part_number: 'A-99', ticket_type: type },
        ],
      });
    }
    expect(next.commands.getSnapshot().pending).toEqual([]);
  },
);

it('refuses an empty, oversized or overlapping part selection before storing or sending it', async () => {
  const { commands, storage } = fixture();
  const parts = Array.from({ length: 501 }, (_, i) => `P-${i}`);
  const classify = (part_numbers: string[]) => ({
    kind: 'classify-selection' as const,
    part_numbers,
    ticket_type: 'CNC Plasma',
  });
  expect(
    validIntent({
      edit: classify(parts.slice(0, 500)),
      expected_context: context,
      expected_revision: '7',
    }),
  ).toBe(true);
  for (const invalid of [[], parts, ['a', ' A '], ['']]) {
    await commands.submit(classify(invalid), '7', context);
  }
  expect(storage.length).toBe(0);
  expect(classifyParts).not.toHaveBeenCalled();
});

it('retains and retries the exact named Part Type update without filling omitted fields', async () => {
  const { commands } = fixture();
  vi.mocked(updatePartType)
    .mockRejectedValueOnce(new Error('Lost response'))
    .mockResolvedValue(reply());
  await commands.submit(
    { kind: 'type-update', name: 'CNC Plasma', changes: { color: '#abcdef' } },
    '1',
    context,
  );
  const retained = commands.getSnapshot().pending[0];
  await commands.retry(retained.id);
  const calls = vi.mocked(updatePartType).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[0][0]).toEqual(calls[1][0]);
  expect(calls[0][0]?.body.changes).toEqual({ color: '#abcdef' });
  expect(commands.getSnapshot().pending).toHaveLength(0);
});

it('uses separate create and delete operations and reports source references', async () => {
  const { commands } = fixture();
  vi.mocked(createPartType).mockResolvedValue(reply());
  const rejected = reply('invalid_change');
  rejected.data.reason = 'source_part_type_in_use';
  vi.mocked(deletePartType).mockResolvedValue(rejected);
  await commands.submit(
    { kind: 'type-create', value: { name: 'LASER', color: '#abcdef' } },
    '1',
    context,
  );
  expect(vi.mocked(createPartType).mock.lastCall?.[0]?.body.value).toEqual({
    name: 'LASER',
    color: '#abcdef',
  });
  await commands.submit({ kind: 'type-delete', name: 'LASER' }, '2', context);
  expect(commands.getSnapshot().message).toContain('PCMRP source parts');
  expect(commands.getSnapshot().pending).toHaveLength(0);
});

it.each([
  {},
  { is_builtin: false },
  { description: null },
  { color: 'red' },
  { sort_order: 1.5 },
  { new_name: ' ' },
  { is_work_order: 1 },
  { sourcing: 'supplier minimum' },
  { show_in_mrp: 'false' },
  { show_in_shortages: null },
  { shortage_destination: 'not-a-screen' },
])('rejects unsupported Part Type patch %j', (changes) => {
  expect(
    validIntent({
      expected_context: context,
      expected_revision: '1',
      edit: { kind: 'type-update', name: 'FAB', changes },
    }),
  ).toBe(false);
});

it('allows two quick selections but stops at any intervening policy or source change', () => {
  const view = { context, policy_revision: '1', cursor: '30' };
  const first = {
    id: 'first',
    revision: '2',
    cursor: '31',
    intent: {
      expected_revision: '1',
      expected_context: context,
      edit: { kind: 'classification' as const, part_number: 'ONE', ticket_type: 'FAB' },
    },
  };
  const second = {
    id: 'second',
    revision: '3',
    cursor: '32',
    intent: {
      expected_revision: '2',
      expected_context: context,
      edit: {
        kind: 'classify-selection' as const,
        part_numbers: ['TWO', 'THREE'],
        ticket_type: 'FAB',
      },
    },
  };
  const state = { lastApplied: second, recentAssignments: [first, second] };
  expect(assignmentRevision(view, state)).toBe('3');
  expect(assignmentRevision({ ...view, policy_revision: '2', cursor: '31' }, state)).toBe('3');
  expect(assignmentRevision(view, { ...state, recentAssignments: [second] })).toBeNull();
  expect(assignmentRevision({ ...view, cursor: '29' }, state)).toBeNull();
  expect(assignmentRevision({ ...view, context: { ...context, actor_sid: 'other' } }, state)).toBe(
    '1',
  );
  expect(
    assignmentRevision(view, {
      ...state,
      recentAssignments: [{ ...first, intent: { ...first.intent, edit } }, second],
    }),
  ).toBeNull();
  expect(assignmentRevision(view, state, '4')).toBe('4');
});
