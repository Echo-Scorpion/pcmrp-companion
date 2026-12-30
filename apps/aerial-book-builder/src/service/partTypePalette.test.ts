import { beforeEach, expect, it, vi } from 'vitest';
import { readServicePolicy } from './client';
import type { PolicyResponse } from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import { PartTypeRegistry } from './partTypePalette';

vi.mock('./client', () => ({ readServicePolicy: vi.fn() }));
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const call = vi.mocked(readServicePolicy);
function policy(revision = '7', role: PolicyResponse['role'] = 'Operator') {
  const data = {
    contract: 'companion-v1',
    context,
    role,
    policy_revision: revision,
    values: {
      part_types: [
        {
          name: 'Cut',
          color: '#112233',
          description: null,
          sort_order: 0,
          is_work_order: true,
          is_builtin: null,
          show_in_production_orders: true,
          show_in_shipout: false,
          default_lead_time_days: 2,
        },
      ],
      overrides: [{ part_number: 'COMP', ticket_type: 'Cut' }],
      lead_overrides: [{ part_number: 'COMP', lead_days: 4 }],
    },
  } as PolicyResponse;
  return {
    data,
    error: undefined,
    response: new Response(''),
    request: new Request('https://fixture.invalid'),
  };
}
function fixture() {
  const state = {
    blocked: false,
    online: true,
    view: { context, role: 'Operator', policy_revision: '7' },
  } as ReturnType<InventorySession['getSnapshot']>;
  const session = { getSnapshot: () => state, denyAccess: vi.fn() } as unknown as InventorySession;
  return { state, session, registry: new PartTypeRegistry(session) };
}

beforeEach(() => {
  call.mockReset().mockResolvedValue(policy());
});

it('builds Books with the same verified destinations without fetching all part overrides', async () => {
  const { state, registry } = fixture();
  const cut = policy().data.values.part_types[0];
  state.view!.type_registry = {
    part_types: [cut, { ...cut, name: 'Weld' }],
    quote_destinations: ['Cut'],
    bom_destinations: ['Weld'],
  };
  registry.observe(context, '7');
  expect(
    (await registry.readTypes(context, '7')).types.map((type) => type.shortage_destination),
  ).toEqual(['quotes', 'bom-editor']);
  expect(call).not.toHaveBeenCalled();
  state.blocked = true;
  await expect(registry.readTypes(context, '7')).rejects.toThrow();
  state.blocked = false;
  state.view!.role = 'Administrator';
  call.mockResolvedValueOnce(policy('7', 'Administrator'));
  await registry.readTypes(context, '7');
  expect(call).toHaveBeenCalledTimes(1);
});

it('uses the full definitions on a malformed bundle and retries a failed read from a valid page', async () => {
  const { state, registry } = fixture();
  state.view!.type_registry = {
    part_types: policy().data.values.part_types,
    quote_destinations: [],
    bom_destinations: [null as unknown as string],
  };
  call.mockRejectedValueOnce(new Error('offline'));
  registry.observe(context, '7');
  await expect(registry.read(context, '7')).rejects.toThrow('offline');
  state.view!.type_registry!.bom_destinations = ['Cut'];
  registry.observe(context, '7');
  expect(registry.getSnapshot()?.types?.[0].shortage_destination).toBe('bom-editor');
  expect(call).toHaveBeenCalledTimes(1);
});

it('uses bundled types for observers and obtains full settings only for an editor', async () => {
  const { state, registry } = fixture();
  const payload = policy();
  state.view!.type_registry = {
    part_types: payload.data.values.part_types,
    quote_destinations: [],
    bom_destinations: [],
  };
  registry.observe(context, '7');
  expect(registry.getSnapshot()?.types).toEqual(payload.data.values.part_types);
  expect(registry.currentPolicy(context, 'Operator', '7')).toBeNull();
  expect(call).not.toHaveBeenCalled();
  const editing = registry.read(context, '7');
  expect(registry.getSnapshot()?.types).toEqual(payload.data.values.part_types);
  expect((await editing).policy).toEqual(payload.data);
  expect(call).toHaveBeenCalledTimes(1);
});

it('never uses an earlier summary for another revision', async () => {
  const { state, registry } = fixture();
  state.view!.type_registry = {
    part_types: policy().data.values.part_types,
    quote_destinations: [],
    bom_destinations: [],
  };
  call.mockResolvedValueOnce(policy('8'));
  registry.observe(context, '8');
  expect((await registry.read(context, '8')).revision).toBe('8');
  expect(call).toHaveBeenCalledTimes(1);
});

it('shares a single verified policy with badges and editors, including an overlapping editor', async () => {
  const { registry } = fixture();
  registry.observe(context, '7');
  const editor = await registry.read(context, '7');
  expect(editor.policy.values.lead_overrides[0].lead_days).toBe(4);
  expect(registry.currentPolicy(context, 'Operator', '7')).toBe(editor.policy);
  expect((await registry.read(context, '7')).policy).toBe(editor.policy);
  expect(call).toHaveBeenCalledTimes(1);
  expect(registry.currentPolicy(context, 'Operator', '8')).toBeNull();
  expect(registry.currentPolicy(context, 'Administrator', '7')).toBeNull();
  expect(
    registry.currentPolicy({ ...context, actor_sid: context.actor_sid + '0' }, 'Operator', '7'),
  ).toBeNull();
  registry.clear();
  expect(registry.currentPolicy(context, 'Operator', '7')).toBeNull();
});

it('drops an old reply after a newer revision, a blocked sign-in or a role change', async () => {
  const { state, registry } = fixture();
  let resolve!: (value: ReturnType<typeof policy>) => void;
  call.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const delayed = registry.read(context, '7');
  call.mockResolvedValueOnce(policy('8'));
  await registry.read(context, '8');
  resolve(policy());
  expect((await delayed).policy.policy_revision).toBe('8');
  state.view!.role = 'Administrator';
  expect(registry.currentPolicy(context, 'Operator', '7')).toBeNull();
  call.mockResolvedValueOnce(policy('8', 'Administrator'));
  expect((await registry.read(context, '8')).policy.role).toBe('Administrator');
  state.blocked = true;
  expect(registry.currentPolicy(context, 'Administrator', '8')).toBeNull();
  await expect(registry.read(context, '8')).rejects.toThrow();
});

function receipt() {
  return {
    id: 'command',
    cursor: '44',
    revision: '8',
    intent: {
      expected_context: context,
      expected_revision: '7',
      edit: {
        kind: 'classify-selection' as const,
        part_numbers: ['COMP', 'new-part'],
        ticket_type: 'Cut',
      },
    },
  };
}

async function primedEditor() {
  const current = fixture();
  Object.assign(current.state.view!, { generation_id: 'source', cursor: '43' });
  const previous = policy();
  Object.assign(previous.data, { generation_id: 'source', cursor: '43' });
  call.mockResolvedValueOnce(previous);
  await current.registry.read(context, '7');
  return current;
}

it('advances just the editor after a contiguous assignment receipt, including bulk changes and clears', async () => {
  const { registry } = await primedEditor();
  const previous = registry.currentPolicy(context, 'Operator', '7')!;
  registry.confirmAssignment(receipt());
  registry.observe(context, '8');
  const edited = registry.currentEditor(context, 'Operator', '8');
  expect(edited?.values.overrides).toEqual([
    { part_number: 'COMP', ticket_type: 'Cut' },
    { part_number: 'NEW-PART', ticket_type: 'Cut' },
  ]);
  expect(edited?.values.lead_overrides).toEqual(previous.values.lead_overrides);
  expect(previous.values.overrides).toHaveLength(1);
  expect(registry.currentPolicy(context, 'Operator', '8')).toBeNull();
  expect(registry.currentEditor(context, 'Operator', '9')).toBeNull();
  expect(registry.currentEditor(context, 'Administrator', '8')).toBeNull();
  registry.confirmAssignment({
    id: 'clear',
    revision: '9',
    cursor: '45',
    intent: {
      expected_context: context,
      expected_revision: '8',
      edit: { kind: 'classification', part_number: 'COMP', ticket_type: null },
    },
  });
  expect(registry.currentEditor(context, 'Operator', '9')?.values.overrides).toEqual([
    { part_number: 'NEW-PART', ticket_type: 'Cut' },
  ]);
  expect(call).toHaveBeenCalledTimes(1);
});

it('never projects across another event, missing revision, different service, role, catalog or settings mutation', async () => {
  const { state, registry } = await primedEditor();
  const c = receipt();
  registry.confirmAssignment({ ...c, cursor: '45' });
  registry.confirmAssignment({ ...c, revision: '9' });
  registry.confirmAssignment({
    ...c,
    intent: { ...c.intent, expected_context: { ...context, actor_sid: 'other' } },
  });
  registry.confirmAssignment({
    ...c,
    intent: { ...c.intent, edit: { kind: 'part-lead', part_number: 'COMP', days: 1 } },
  });
  state.view!.generation_id = 'other';
  registry.confirmAssignment(c);
  state.view!.generation_id = 'source';
  state.view!.role = 'Administrator';
  registry.confirmAssignment(c);
  state.view!.role = 'Operator';
  expect(registry.currentEditor(context, 'Operator', '8')).toBeNull();
  expect(registry.currentPolicy(context, 'Operator', '7')).not.toBeNull();
});

it.each([
  { is_work_order: undefined },
  { show_in_shipout: 'false' },
  { sort_order: 1.25 },
  { shortage_destination: 'unknown' },
  { show_in_mrp: null },
])('falls back to full Settings for an invalid definition %j', async (patch) => {
  const { state, registry } = fixture();
  const source = policy().data.values.part_types;
  state.view!.type_registry = {
    part_types: [Object.assign({}, source[0], patch) as (typeof source)[number]],
    quote_destinations: [],
    bom_destinations: [],
  };
  registry.observe(context, '7');
  expect((await registry.readTypes(context, '7')).types).toEqual(source);
  expect(call).toHaveBeenCalledTimes(1);
});

it('keeps the current palette pinned if an editor reads a newer Settings revision', async () => {
  const { state, registry } = fixture();
  const view = state.view!;
  const initial = policy().data.values.part_types;
  view.type_registry = { part_types: initial, quote_destinations: [], bom_destinations: [] };
  registry.observe(context, '7');
  const newer = policy('8');
  newer.data.values.part_types[0].color = '#00ff00';
  call.mockResolvedValueOnce(newer);
  await registry.read(context, '7');
  expect(registry.paletteFor(view)).toEqual(initial);
  expect(registry.paletteFor({ ...view, role: 'Administrator' })).toBeUndefined();
  expect(
    registry.paletteFor({ ...view, context: { ...context, actor_sid: 'other' } }),
  ).toBeUndefined();
  expect(registry.paletteFor({ ...view, policy_revision: '8' })).toEqual(
    newer.data.values.part_types,
  );
  registry.clear();
  expect(registry.paletteFor(view)).toBeUndefined();
});
