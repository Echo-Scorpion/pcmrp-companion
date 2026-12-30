import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  calculateServiceWorkOrderBom,
  generateServiceWorkOrders,
  prepareServiceWorkOrders,
  readLibraryStatus,
  readServiceWorkOrders,
  readWorkOrderComponents,
  searchServiceAssemblies,
} from './client';
import { ServiceIndividualSession } from './individualSession';
import { packetFixture } from './workOrderPacketTestFixtures';
import { MemoryStorage } from '../pilot/testFixtures';
import {
  assemblyPage,
  bomJob,
  context,
  generatedIndividual,
  manualNode,
  preparedIndividual,
  success,
} from './individualTestFixtures';

vi.mock('./client', () => ({
  calculateServiceWorkOrderBom: vi.fn(),
  generateServiceWorkOrders: vi.fn(),
  prepareServiceWorkOrders: vi.fn(),
  readLibraryStatus: vi.fn(),
  readServiceWorkOrders: vi.fn(),
  readWorkOrderComponents: vi.fn(),
  searchServiceAssemblies: vi.fn(),
}));
const catalog = vi.mocked(searchServiceAssemblies),
  library = vi.mocked(readLibraryStatus),
  prepare = vi.mocked(prepareServiceWorkOrders),
  generate = vi.mocked(generateServiceWorkOrders),
  read = vi.mocked(readServiceWorkOrders),
  components = vi.mocked(readWorkOrderComponents),
  bom = vi.mocked(calculateServiceWorkOrderBom);
const stops: (() => void)[] = [];
const noLibrary = () => ({
  contract: 'companion-v1' as const,
  context,
  configured: false,
  resource_id: null,
  generation_id: null,
  observed_at: null,
});
const queued = () => ({
  ...preparedIndividual(),
  state: 'queued' as const,
  state_revision: '1',
  reviewed: null,
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  catalog.mockResolvedValue(success(assemblyPage()));
  library.mockResolvedValue(success(noLibrary()));
  read.mockResolvedValue(success(preparedIndividual()));
  components.mockResolvedValue(success(componentPage()));
  prepare.mockResolvedValue(success(queued()));
  generate.mockResolvedValue(success(generatedIndividual()));
  bom.mockResolvedValue(success(bomJob()));
});
function componentPage() {
  const catalog = assemblyPage();
  const child = {
    part_number: 'CHILD',
    description: 'Bracket',
    part_assy: 'A',
    ticket_type: 'WELD',
    qty_per: 1.5,
    qty_required: 1.5,
    on_hand: -2,
  };
  return {
    ...catalog,
    result: {
      part_number: 'UTLN-TEST',
      business_date: catalog.result.business_date,
      total: 1,
      rows: [child],
    },
  };
}
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
});
async function start(storage = new MemoryStorage()) {
  const session = new ServiceIndividualSession(context.instance_id, storage);
  stops.push(session.start());
  await session.refreshCatalog();
  return { session, storage };
}

it('verifies a generated sheet without selecting, retaining or sending a new document request', async () => {
  const { session, storage } = await start();
  session.add('UTLN-TEST', 3);
  await vi.advanceTimersByTimeAsync(1);
  const before = session.getSnapshot();
  const original = generatedIndividual();
  const packet_status = packetFixture(original, 1, Date.now());
  const lookup = { job_id: original.job_id, packet_number: 1 };
  const count = storage.length;
  read.mockResolvedValueOnce(success({ ...original, packet_status }));
  const signal = new AbortController().signal;
  expect(await session.inspectPacket(lookup, signal)).toEqual(packet_status);
  expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: lookup, signal }));
  expect(session.getSnapshot()).toEqual(before);
  expect(storage.length).toBe(count);
  expect(prepare).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  const stop = new AbortController();
  stop.abort();
  await expect(session.inspectPacket(lookup, stop.signal)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});

it('shows a newly completed preparation promptly without polling an empty workspace', async () => {
  const { session } = await start();
  await vi.advanceTimersByTimeAsync(50);
  expect(vi.getTimerCount()).toBe(0);
  session.add('UTLN-TEST', 3);
  expect(await session.prepare()).toBe(true);
  expect(session.getSnapshot().selected?.state).toBe('queued');
  await vi.advanceTimersByTimeAsync(220);
  expect(session.getSnapshot().selected?.state).toBe('completed');
  expect(read).toHaveBeenCalledTimes(1);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(1);
});

it('leaves a long Work Order on the regular cadence and cancels the next read on close', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  read.mockResolvedValue(success(queued()));
  await session.prepare();
  await vi.advanceTimersByTimeAsync(240);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600);
  expect(read).toHaveBeenCalledTimes(1);
  stops.pop()!();
  await vi.advanceTimersByTimeAsync(5000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(prepare).toHaveBeenCalledTimes(1);
});

it('starts an empty live draft and ignores legacy submitted/history labels', async () => {
  const storage = new MemoryStorage();
  storage.setItem(
    'legacy-work-orders',
    JSON.stringify([{ part_number: 'OLD', qty: 99, status: 'submitted' }]),
  );
  const { session } = await start(storage);
  expect(session.getSnapshot().draft).toEqual([]);
  expect(session.getSnapshot().basis?.business_date).toBe(assemblyPage().result.business_date);
  expect(prepare).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it('uses the original assembly request when an older service rejects shelf-target support', async () => {
  catalog.mockResolvedValueOnce({
    ...success(assemblyPage()),
    response: new Response('', { status: 400 }),
  });
  const { session } = await start();
  expect(session.getSnapshot().catalog).toHaveLength(1);
  expect(
    catalog.mock.calls.slice(0, 2).map(([request]) => request.body.include_stock_targets),
  ).toEqual([true, undefined]);
  await session.refreshCatalog();
  expect(catalog.mock.lastCall?.[0].body.include_stock_targets).toBeUndefined();
});

it('retains manual quantities before dispatch and confirms only the captured preparation', async () => {
  const { session, storage } = await start();
  session.add('UTLN-TEST', 3);
  prepare.mockImplementationOnce(async (options) => {
    expect(Array.from({ length: storage.length }, (_, i) => storage.key(i))).toContainEqual(
      expect.stringContaining(':individual-command:'),
    );
    expect(options.body.items).toEqual([{ part_number: 'UTLN-TEST', qty: 3 }]);
    return success(queued());
  });
  expect(await session.prepare()).toBe(true);
  expect(session.getSnapshot().pending).toHaveLength(0);
  await session.refreshSelected();
  expect(session.getSnapshot().selected?.reviewed?.packets[0].qty).toBe(3);
  expect(await session.generate(false)).toBe(true);
  expect(generate.mock.calls[0][0].body).toEqual({
    expected_context: context,
    preparation_id: '2'.repeat(32),
    accepted_warning_ids: [],
  });
});

it('keeps a lost acknowledgement for explicit recovery with the same command identity', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  prepare.mockRejectedValueOnce(new Error('Connection lost after admission'));
  expect(await session.prepare()).toBe(false);
  const retained = session.getSnapshot().pending[0];
  expect(retained).toBeTruthy();
  await vi.advanceTimersByTimeAsync(5000);
  expect(prepare).toHaveBeenCalledTimes(1);
  await session.refreshCatalog();
  expect(await session.recover(retained.id)).toBe(true);
  expect(prepare.mock.calls[1][0].headers?.['X-PCMRP-Command-Id']).toBe(
    prepare.mock.calls[0][0].headers?.['X-PCMRP-Command-Id'],
  );
  expect(session.getSnapshot().pending).toHaveLength(0);
});

it('does not forget the original intent if saving the acknowledged job fails', async () => {
  class FailingStorage extends MemoryStorage {
    override setItem(key: string, value: string) {
      if (key.includes(':individual-job:')) throw new Error('Full');
      super.setItem(key, value);
    }
  }
  const { session } = await start(new FailingStorage());
  session.add('UTLN-TEST', 3);
  expect(await session.prepare()).toBe(false);
  expect(session.getSnapshot().storageError).toBe(true);
  expect(session.getSnapshot().pending).toHaveLength(1);
  await session.prepare();
  expect(prepare).toHaveBeenCalledTimes(1);
});

it('keeps Forget disabled while a status read owns the completed history entry', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  prepare.mockResolvedValueOnce(success(preparedIndividual()));
  await session.prepare();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  read.mockImplementationOnce(async () => {
    await held;
    return success(preparedIndividual());
  });
  const pending = session.refreshSelected();
  expect(session.getSnapshot().reading).toBe(true);
  expect(session.forget('2'.repeat(32))).toBe(false);
  release();
  await pending;
  expect(session.forget('2'.repeat(32))).toBe(true);
  expect(session.getSnapshot().references).toEqual([]);
});

it('does not restore history forgotten by another window while its status response is delayed', async () => {
  const { session, storage } = await start();
  session.add('UTLN-TEST', 3);
  prepare.mockResolvedValueOnce(success(preparedIndividual()));
  await session.prepare();
  const key = Array.from({ length: storage.length }, (_, index) => storage.key(index)).find((key) =>
    key?.includes(':individual-job:'),
  )!;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  read.mockImplementationOnce(async () => {
    await held;
    return success(preparedIndividual());
  });
  const pending = session.refreshSelected();
  storage.removeItem(key);
  release();
  expect(await pending).toBe(false);
  expect(storage.getItem(key)).toBeNull();
  expect(session.getSnapshot().references).toEqual([]);
  expect(session.getSnapshot().selected).toBeNull();
});

it('discards a pending status response after a concurrent catalog refresh changes the caller', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  prepare.mockResolvedValueOnce(success(preparedIndividual()));
  await session.prepare();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  read.mockImplementationOnce(async () => {
    await held;
    return success(preparedIndividual());
  });
  const pending = session.refreshSelected();
  catalog.mockResolvedValueOnce(
    success({ ...assemblyPage(), context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } }),
  );
  await session.refreshCatalog();
  expect(session.getSnapshot().blocked).toBe(true);
  release();
  expect(await pending).toBe(false);
  expect(session.getSnapshot().online).toBe(false);
  expect(session.getSnapshot().reading).toBe(false);
  expect(session.getSnapshot().references).toEqual([]);
  expect(session.getSnapshot().selected).toBeNull();
});

it('a durable Forget wins even when another window removes the entry between reload and write', async () => {
  class InterleavedStorage extends MemoryStorage {
    beforeWrite: (() => void) | null = null;
    override setItem(key: string, value: string) {
      const hook = key.includes(':individual-job:') ? this.beforeWrite : null;
      this.beforeWrite = null;
      hook?.();
      super.setItem(key, value);
    }
  }
  const storage = new InterleavedStorage();
  const { session } = await start(storage);
  session.add('UTLN-TEST', 3);
  prepare.mockResolvedValueOnce(success(preparedIndividual()));
  await session.prepare();
  const other = (await start(storage)).session;
  const key = Array.from({ length: storage.length }, (_, index) => storage.key(index)).find((key) =>
    key?.includes(':individual-job:'),
  )!;
  const prior = storage.getItem(key)!;
  storage.beforeWrite = () => {
    expect(other.forget('2'.repeat(32))).toBe(true);
  };
  expect(await session.refreshSelected()).toBe(false);
  expect(session.getSnapshot().references).toEqual([]);
  // A later stale writer also cannot republish a forgotten entry after restart.
  storage.setItem(key, prior);
  const reopened = (await start(storage)).session;
  expect(reopened.getSnapshot().references).toEqual([]);
  expect(reopened.getSnapshot().selected).toBeNull();
});

function fillForgotten(storage: MemoryStorage, count: number) {
  for (let index = 1; index <= count; index++) {
    const id = index.toString(16).padStart(32, '0');
    storage.setItem(
      `pcmrp-service:v1:${context.instance_id}:individual-forgotten:${id}`,
      JSON.stringify({ version: 1, context, job_id: id }),
    );
  }
}

it('reserves recovery index headroom before admitting new work near the marker limit', async () => {
  const storage = new MemoryStorage();
  fillForgotten(storage, 1000);
  const { session } = await start(storage);
  session.add('UTLN-TEST', 3);
  expect(await session.prepare()).toBe(false);
  expect(storage.length).toBe(1000);
  expect(session.getSnapshot().storageError).toBe(false);
  expect(session.getSnapshot().pending).toEqual([]);
  expect(prepare).not.toHaveBeenCalled();
  expect((await start(storage)).session.getSnapshot().storageError).toBe(false);
});

it('recovers an admitted request using reserved index headroom while new work is paused', async () => {
  const storage = new MemoryStorage();
  fillForgotten(storage, 966);
  const { session } = await start(storage);
  session.add('UTLN-TEST', 3);
  prepare.mockRejectedValueOnce(new Error('Lost acknowledgement'));
  expect(await session.prepare()).toBe(false);
  const id = session.getSnapshot().pending[0].id;
  fillForgotten(storage, 997);
  expect(storage.length).toBe(999);
  await session.refreshCatalog();
  expect(session.getSnapshot().indexFull).toBe(true);
  prepare.mockResolvedValueOnce(success(preparedIndividual()));
  expect(await session.recover(id)).toBe(true);
  expect(storage.length).toBe(999);
  expect(session.getSnapshot().pending).toEqual([]);
  expect(session.getSnapshot().references).toHaveLength(1);
  expect(session.forget('2'.repeat(32))).toBe(true);
  expect(storage.length).toBe(999);
  expect((await start(storage)).session.getSnapshot().storageError).toBe(false);
});

it('does not create a transient unreadable marker when the recovery index is already full', async () => {
  const { session, storage } = await start();
  session.add('UTLN-TEST', 3);
  prepare.mockResolvedValueOnce(success(preparedIndividual()));
  await session.prepare();
  fillForgotten(storage, 998);
  expect(storage.length).toBe(1000);
  expect(session.forget('2'.repeat(32))).toBe(false);
  expect(storage.length).toBe(1000);
  expect(session.getSnapshot().references).toHaveLength(1);
  expect(session.getSnapshot().storageError).toBe(false);
});

it('rolls back only its unsent intent when another window fills the index during retention', async () => {
  class InterleavedStorage extends MemoryStorage {
    fill = false;
    override setItem(key: string, value: string) {
      if (this.fill && key.includes(':individual-command:')) {
        this.fill = false;
        fillForgotten(this, 999);
      }
      super.setItem(key, value);
    }
  }
  const storage = new InterleavedStorage();
  fillForgotten(storage, 966);
  const { session } = await start(storage);
  session.add('UTLN-TEST', 3);
  storage.fill = true;
  expect(await session.prepare()).toBe(false);
  expect(storage.length).toBe(1000);
  expect(prepare).not.toHaveBeenCalled();
  expect(session.getSnapshot().pending).toEqual([]);
  expect(session.getSnapshot().storageError).toBe(false);
  expect((await start(storage)).session.getSnapshot().storageError).toBe(false);
});

it('rejects a different caller’s response and preserves the saved request', async () => {
  const { session, storage } = await start();
  session.add('UTLN-TEST', 3);
  prepare.mockResolvedValueOnce(
    success({ ...queued(), context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } }),
  );
  expect(await session.prepare()).toBe(false);
  expect(session.getSnapshot().blocked).toBe(true);
  expect(
    Array.from({ length: storage.length }, (_, i) => storage.key(i)).some((key) =>
      key?.includes(':individual-command:'),
    ),
  ).toBe(true);
});

it('invalidates cached unit BOMs when the admitted source or policy changes', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  expect(await session.calculateBom('UTLN-TEST')).toBe(true);
  expect(session.getSnapshot().boms['UTLN-TEST'].root.qty_required).toBe(1);
  catalog.mockResolvedValueOnce(success({ ...assemblyPage(), policy_revision: '2' }));
  await session.refreshCatalog();
  expect(session.getSnapshot().boms).toEqual({});
  expect(session.getSnapshot().draft[0].qty).toBe(3);
});

it('reuses the exact captured component quantities without submitting a second BOM', async () => {
  const { session, storage } = await start();
  const job = preparedIndividual();
  job.reviewed!.packets[0].root.children = [
    { ...manualNode(), part_number: 'CHILD', qty_required: 2.5, qty_per: 2.5, level: 1 },
  ];
  prepare.mockResolvedValueOnce(success(job));
  read.mockResolvedValue(success(job));
  session.add('UTLN-TEST', 3);
  expect(await session.preview()).toBe(true);
  expect(session.getSnapshot().boms['UTLN-TEST'].root.children[0].qty_required).toBe(2.5);
  session.quantity('UTLN-TEST', 5);
  expect(session.getSnapshot().selected).toBeNull();
  expect(session.getSnapshot().boms['UTLN-TEST'].root.children[0].qty_required).toBe(2.5);
  session.quantity('UTLN-TEST', 3);
  expect(await session.preview()).toBe(true);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(bom).not.toHaveBeenCalled();
  const reopened = await start(storage);
  expect(reopened.session.getSnapshot().draft).toMatchObject([
    { part_number: 'UTLN-TEST', qty: 3 },
  ]);
  expect(await reopened.session.preview()).toBe(true);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(reopened.session.getSnapshot().boms['UTLN-TEST'].root.children[0].qty_required).toBe(2.5);
  reopened.session.clear();
  expect((await start(storage)).session.getSnapshot().draft).toEqual([]);
});

it('keeps older Work Orders in history and calculates a fresh draft on an unchanged source after upgrade', async () => {
  const { session, storage } = await start();
  const old = preparedIndividual();
  old.reviewed!.packets[0].root.children = [{ ...manualNode(), qty_per: -1, qty_required: -1 }];
  prepare.mockResolvedValueOnce(success(old));
  session.add('UTLN-TEST', 3);
  expect(await session.prepare()).toBe(true);
  const suffix = `${context.instance_id}:individual-job:${old.job_id}`;
  const current = `pcmrp-service:v2:${suffix}`;
  storage.setItem(`pcmrp-service:v1:${suffix}`, storage.getItem(current)!);
  storage.removeItem(current);

  const { session: upgraded } = await start(storage);
  read.mockResolvedValueOnce(success(old));
  expect(await upgraded.select(old.job_id)).toBe(true);
  expect(upgraded.getSnapshot().selected?.reviewed?.packets[0].root.children[0].qty_required).toBe(
    -1,
  );
  expect(upgraded.getSnapshot().boms).toEqual({});

  const fresh = preparedIndividual();
  fresh.job_id = fresh.reviewed!.preparation_id = '6'.repeat(32);
  fresh.reviewed!.packets[0].root.children = [{ ...manualNode(), qty_per: -1, qty_required: 0 }];
  prepare.mockResolvedValueOnce(success(fresh));
  expect(await upgraded.preview()).toBe(true);
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(upgraded.getSnapshot().selectedId).toBe(fresh.job_id);
  expect(upgraded.getSnapshot().boms['UTLN-TEST'].root.children[0].qty_required).toBe(0);
  expect(upgraded.getSnapshot().references).toHaveLength(2);
});

it('loads a completely cold selection on Add and shares the in-flight direct read with expansion', async () => {
  const page = assemblyPage();
  page.result.items.push({ ...page.result.items[0], partno: 'CHILD' });
  page.result.total = 2;
  catalog.mockResolvedValue(success(page));
  const { session } = await start();
  const result = componentPage();
  result.result.rows.push({ ...result.result.rows[0], qty_required: 0 });
  result.result.total = 2;
  components.mockResolvedValueOnce(success(result));
  expect(session.add('UTLN-TEST', 3)).toBe(true);
  expect(await session.loadComponents('UTLN-TEST')).toBe(true);
  expect(await session.loadComponents('UTLN-TEST')).toBe(true);
  expect(components).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().components['UTLN-TEST']?.rows).toEqual(result.result.rows);
  expect(session.addComponent('UTLN-TEST', 1)).toBe(false);
  expect(session.addComponent('UTLN-TEST', 0)).toBe(true);
  expect(session.getSnapshot().draft[1]).toMatchObject({ part_number: 'CHILD', qty: 5 });
  expect(bom).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});

it('refuses to combine cold component pages across snapshots and invalidates cache on a policy change', async () => {
  const { session } = await start();
  const first = componentPage();
  const last = componentPage();
  first.result.total = last.result.total = 101;
  first.result.rows = Array(100).fill(first.result.rows[0]);
  last.generation_id = 'b'.repeat(64);
  components.mockResolvedValueOnce(success(first)).mockResolvedValueOnce(success(last));
  expect(await session.loadComponents('UTLN-TEST', true)).toBe(false);
  expect(session.getSnapshot().components).toEqual({});
  await session.refreshCatalog();
  expect(await session.loadComponents('UTLN-TEST')).toBe(true);
  expect(session.getSnapshot().components['UTLN-TEST']?.rows).toHaveLength(1);
  catalog.mockResolvedValueOnce(success({ ...assemblyPage(), policy_revision: '3' }));
  await session.refreshCatalog();
  expect(session.getSnapshot().components).toEqual({});
  expect(await session.loadComponents('UTLN-TEST')).toBe(false);
  expect(session.getSnapshot().components).toEqual({});
});

it('discards an earlier preview when the source or classification changes mid-request', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  prepare.mockImplementationOnce(async () => {
    await gate;
    return success(preparedIndividual());
  });
  const pending = session.preview();
  catalog.mockResolvedValueOnce(success({ ...assemblyPage(), policy_revision: '2' }));
  await session.refreshCatalog();
  finish();
  await pending;
  expect(session.getSnapshot().boms).toEqual({});
  expect(session.getSnapshot().selected).toBeNull();
  expect(session.getSnapshot().references).toHaveLength(1);
});

it('reconnects without showing component rows from before a source refresh', async () => {
  const { session } = await start();
  const outage = { ...success(componentPage()), response: new Response('', { status: 503 }) };
  components.mockResolvedValueOnce(outage);
  expect(await session.loadComponents('UTLN-TEST', true)).toBe(false);
  expect(session.getSnapshot().components).toEqual({});
  const next = componentPage();
  next.generation_id = 'd'.repeat(64);
  next.result.rows[0].on_hand = 21;
  catalog.mockResolvedValueOnce(success({ ...assemblyPage(), generation_id: next.generation_id }));
  await session.refreshCatalog();
  components.mockResolvedValueOnce(success(next));
  expect(await session.loadComponents('UTLN-TEST', true)).toBe(true);
  expect(session.getSnapshot().components['UTLN-TEST'].rows[0].on_hand).toBe(21);
  expect(prepare).not.toHaveBeenCalled();
  expect(bom).not.toHaveBeenCalled();
});

it('can display a verified packet BOM when the older service has no fast component route', async () => {
  components.mockRejectedValue(new Error('Read route unavailable'));
  const job = preparedIndividual();
  job.reviewed!.packets[0].root.children = [
    { ...manualNode(), part_number: 'CHILD', level: 1, qty_required: 2 },
  ];
  prepare.mockResolvedValueOnce(success(job));
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  await session.loadComponents('UTLN-TEST', true);
  expect(session.getSnapshot().components).toEqual({});
  expect(await session.preview()).toBe(true);
  expect(session.getSnapshot().boms['UTLN-TEST'].root.children[0]).toMatchObject({
    part_number: 'CHILD',
    qty_required: 2,
  });
  expect(bom).not.toHaveBeenCalled();
});

it.each([false, true])(
  'pauses unused assembly pages and rechecks the source before resuming (changed=%s)',
  async (changed) => {
    const page = (offset: number) => {
      const result = assemblyPage();
      result.result.total = 1001;
      result.result.items = Array.from({ length: offset === 1000 ? 1 : 500 }, (_, i) => ({
        ...result.result.items[0],
        partno: 'PART-' + String(offset + i),
      }));
      return result;
    };
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let current = false;
    catalog.mockImplementation(async ({ body }) => {
      if (current && changed) return success({ ...assemblyPage(), generation_id: 'b'.repeat(64) });
      if (body.offset === 500) await pending;
      return success(page(body.offset ?? 0));
    });
    const session = new ServiceIndividualSession(context.instance_id, new MemoryStorage());
    stops.push(session.start());
    const opening = session.refreshCatalog();
    await vi.waitFor(() => expect(catalog).toHaveBeenCalledTimes(2));
    session.setCatalogVisible(false);
    finish();
    expect(await opening).toBe(false);
    expect(catalog.mock.calls.map(([req]) => req.body.offset)).toEqual([0, 500]);
    expect(session.getSnapshot()).toMatchObject({ online: true, loaded: 1000, catalogTotal: 1001 });

    current = true;
    session.setCatalogVisible(true);
    await vi.waitFor(() => expect(session.getSnapshot().loading).toBe(false));
    expect(catalog.mock.calls.map(([req]) => req.body.offset)).toEqual(
      changed ? [0, 500, 0] : [0, 500, 0, 1000],
    );
    expect(session.getSnapshot().catalog).toHaveLength(changed ? 1 : 1001);
    expect(session.getSnapshot().catalog.at(-1)?.partno).toBe(changed ? 'UTLN-TEST' : 'PART-1000');
  },
);

it('loads bounded pages and refuses to combine different admitted source selections', async () => {
  const first = assemblyPage();
  first.result.total = 501;
  first.result.items = Array.from({ length: 500 }, (_, index) => ({
    ...first.result.items[0],
    partno: `ASM-${String(index).padStart(4, '0')}`,
  }));
  const last = assemblyPage();
  last.result.total = 501;
  last.result.items[0].partno = 'ASM-0500';
  catalog.mockResolvedValueOnce(success(first)).mockResolvedValueOnce(success(last));
  const { session } = await start();
  expect(session.getSnapshot().catalog).toHaveLength(501);
  expect(catalog.mock.calls.map((row) => row[0].body.offset)).toEqual([0, 500]);
  catalog
    .mockResolvedValueOnce(success(first))
    .mockResolvedValueOnce(success({ ...last, generation_id: 'b'.repeat(64) }));
  expect(await session.refreshCatalog()).toBe(false);
  expect(session.getSnapshot().online).toBe(false);
  expect(session.getSnapshot().catalog[500].partno).toBe('ASM-0500');
});

it('makes the first verified page and late matching assemblies usable before the last page arrives', async () => {
  const first = assemblyPage();
  first.result.total = 502;
  first.result.items = Array.from({ length: 500 }, (_, index) => ({
    ...first.result.items[0],
    partno: `A${index.toString().padStart(3, '0')}`,
  }));
  const last = assemblyPage();
  last.result.total = 502;
  last.result.items = ['LATE', 'RARE'].map((partno) => ({
    ...first.result.items[0],
    partno,
    parttype: 'DECALS',
    descript: partno,
  }));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  catalog.mockImplementation(async ({ body }) => {
    if (body.query || body.type_filter) {
      return success({
        ...last,
        result: { ...last.result, total: 1, items: [last.result.items[1]] },
      });
    }
    if (body.offset === 0) return success(first);
    await pending;
    return success(last);
  });
  const storage = new MemoryStorage();
  storage.setItem(
    `pcmrp-service:v1:${context.instance_id}:individual-draft:${context.actor_sid}`,
    JSON.stringify([{ part_number: 'LATE', qty: 2 }]),
  );
  const session = new ServiceIndividualSession(context.instance_id, storage);
  stops.push(session.start());
  await vi.advanceTimersByTimeAsync(0);
  expect(session.getSnapshot()).toMatchObject({ online: true, loading: true, loaded: 500 });
  expect(session.getSnapshot().catalog).toHaveLength(500);
  expect(session.add('A000', 1)).toBe(true);
  const signal = new AbortController().signal;
  catalog.mockResolvedValueOnce({ ...success(last), response: new Response('', { status: 422 }) });
  await session.prioritizeAssemblies('', 'DECALS', signal);
  catalog.mockResolvedValueOnce(success({ ...last, policy_revision: '9' }));
  await session.prioritizeAssemblies('RARE', 'DECALS', signal);
  expect(session.getSnapshot().catalog).toHaveLength(500);
  expect(session.getSnapshot().online).toBe(true);
  await session.prioritizeAssemblies('RARE', 'DECALS', signal);
  expect(catalog.mock.lastCall?.[0].body).toMatchObject({ query: 'RARE', type_filter: 'DECALS' });
  expect(session.add('RARE', 5)).toBe(true);
  finish();
  expect(await session.refreshCatalog()).toBe(true);
  expect(session.getSnapshot().catalog.map((row) => row.partno)).toEqual(
    [...first.result.items, ...last.result.items].map((row) => row.partno),
  );
  expect(
    session
      .getSnapshot()
      .draft.map(({ part_number, qty, description }) => [part_number, qty, description]),
  ).toEqual([
    ['LATE', 2, 'LATE'],
    ['A000', 1, first.result.items[0].descript],
    ['RARE', 5, 'RARE'],
  ]);
});

it('keeps a request after its window closes and does not automatically resend it on reopening', async () => {
  let release: () => void = () => {};
  const interrupted = new Promise<void>((done) => {
    release = done;
  });
  prepare.mockImplementationOnce(async () => {
    await interrupted;
    return success(queued());
  });
  const { session, storage } = await start();
  session.add('UTLN-TEST', 3);
  const pending = session.prepare();
  await Promise.resolve();
  stops[0]();
  release();
  await pending;
  const reopened = await start(storage);
  expect(reopened.session.getSnapshot().pending).toHaveLength(1);
  expect(reopened.session.getSnapshot().draft).toMatchObject([
    { part_number: 'UTLN-TEST', qty: 3 },
  ]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(prepare).toHaveBeenCalledTimes(1);
});

it('requires explicit retained warnings and preserves earlier manual quantities after draft edits', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  await session.prepare();
  const prepared = preparedIndividual();
  prepared.reviewed!.source.is_stale = true;
  prepared.reviewed!.warning_ids = [prepared.job_id + ':source'];
  read.mockResolvedValue(success(prepared));
  await session.refreshSelected();
  expect(await session.generate(false)).toBe(false);
  expect(generate).not.toHaveBeenCalled();
  session.quantity('UTLN-TEST', 5);
  expect(await session.generate(true)).toBe(false);
  await session.select(prepared.job_id);
  expect(await session.generate(true)).toBe(true);
  expect(generate.mock.calls[0][0].body).toEqual({
    expected_context: context,
    preparation_id: prepared.job_id,
    accepted_warning_ids: prepared.reviewed!.warning_ids,
  });
});

it('does not expose or poll the previous person’s retained jobs in a new session', async () => {
  const first = await start();
  first.session.add('UTLN-TEST', 3);
  await first.session.prepare();
  stops[0]();
  read.mockClear();
  const next = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
  catalog.mockResolvedValue(success({ ...assemblyPage(), context: next }));
  library.mockResolvedValue(success({ ...noLibrary(), context: next }));
  const second = await start(first.storage);
  expect(second.session.getSnapshot().references).toEqual([]);
  expect(second.session.getSnapshot().pending).toEqual([]);
  expect(second.session.getSnapshot().draft).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  expect(first.storage.length).toBe(2);
});

it('preserves a newer durable status when a later response regresses its revision', async () => {
  const { session } = await start();
  session.add('UTLN-TEST', 3);
  await session.prepare();
  await session.refreshSelected();
  read.mockResolvedValueOnce(success(queued()));
  expect(await session.refreshSelected()).toBe(false);
  expect(session.getSnapshot().references[0].state_revision).toBe('3');
  expect(session.getSnapshot().selected?.state).toBe('completed');
  expect(generate).not.toHaveBeenCalled();
});

it('keeps the last durable selection and preview on every failed Work Order draft edit', async () => {
  for (const failure of ['throw', 'ignore']) {
    for (const edit of ['add', 'replace', 'remove', 'clear']) {
      const { session, storage } = await start();
      expect(session.add('UTLN-TEST', 3)).toBe(true);
      prepare.mockResolvedValueOnce(success(preparedIndividual()));
      expect(await session.prepare()).toBe(true);
      const before = session.getSnapshot();
      const saved = new Map(storage.values);
      const lose = () => {
        if (failure === 'throw') throw new Error('Device is full');
      };
      vi.spyOn(storage, 'setItem').mockImplementationOnce(lose);
      vi.spyOn(storage, 'removeItem').mockImplementationOnce(lose);
      const changed =
        edit === 'add'
          ? session.add('UTLN-TEST', 2)
          : edit === 'replace'
            ? session.quantity('UTLN-TEST', 1)
            : edit === 'remove'
              ? session.remove('UTLN-TEST')
              : session.clear();
      expect(changed, [failure, edit].join(' ')).toBe(false);
      expect(storage.values).toEqual(saved);
      expect(session.getSnapshot()).toMatchObject({
        draft: before.draft,
        selectedId: before.selectedId,
        selected: before.selected,
        storageError: true,
      });
      expect(await session.generate(true)).toBe(false);
      stops.pop()!();
    }
  }
  expect(generate).not.toHaveBeenCalled();
});

it('preserves assembly order and exact draft quantities after every short edit sequence and restart', async () => {
  const page = assemblyPage();
  page.result.items.push({ ...page.result.items[0], partno: 'CHILD' });
  page.result.total++;
  catalog.mockResolvedValue(success(page));
  const { session, storage } = await start();
  const key = 'pcmrp-service:v1:' + context.instance_id + ':individual-draft:' + context.actor_sid;
  const operations = ['add', 'child', 'set', 'remove', 'clear'] as const;
  for (const first of operations)
    for (const second of operations)
      for (const third of operations) {
        expect(session.clear()).toBe(true);
        const model = new Map<string, number>();
        for (const action of [first, second, third]) {
          if (action === 'clear') {
            expect(session.clear()).toBe(true);
            model.clear();
          } else if (action === 'remove') {
            expect(session.remove('UTLN-TEST')).toBe(true);
            model.delete('UTLN-TEST');
          } else if (action === 'set' && model.has('UTLN-TEST')) {
            expect(session.quantity('UTLN-TEST', 7)).toBe(true);
            model.set('UTLN-TEST', 7);
          } else {
            const part = action === 'child' ? 'CHILD' : 'UTLN-TEST';
            const increment = action === 'set' ? 7 : 2;
            expect(session.add(' ' + part.toLowerCase() + ' ', increment)).toBe(true);
            model.set(part, (model.get(part) ?? 0) + increment);
          }
          const expected = Array.from(model, ([part_number, qty]) => ({ part_number, qty }));
          expect(
            session.getSnapshot().draft.map(({ part_number, qty }) => ({ part_number, qty })),
          ).toEqual(expected);
          expect(JSON.parse(storage.getItem(key) ?? '[]')).toEqual(expected);
          expect(session.getSnapshot().selected).toBeNull();
        }
        const restarted = await start(storage);
        expect(restarted.session.getSnapshot().draft).toEqual(session.getSnapshot().draft);
        stops.pop()!();
      }
  expect(prepare).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it('refreshes Work Order labels without marking unseen assemblies missing before the last page', async () => {
  const part = 'UTLN-TEST';
  for (const position of [0, 500, -1]) {
    catalog.mockResolvedValue(success(assemblyPage()));
    const { session, storage } = await start();
    expect(session.add(part, 4)).toBe(true);
    const saved = new Map(storage.values);
    const first = assemblyPage();
    first.generation_id = 'f'.repeat(64);
    first.result.total = 501;
    const rows = Array.from({ length: 501 }, (_, index) => ({
      ...first.result.items[0],
      partno: index === position ? part : 'ASM-' + index,
      descript: 'Fresh ' + index,
    }));
    first.result.items = rows.slice(0, 500);
    const last = { ...first, result: { ...first.result, items: rows.slice(500) } };
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    catalog.mockResolvedValueOnce(success(first)).mockImplementationOnce(async () => {
      await pending;
      return success(last);
    });
    const reading = session.refreshCatalog();
    await vi.advanceTimersByTimeAsync(0);
    const interim = session.getSnapshot();
    expect(interim).toMatchObject({ loading: true, loaded: 500 });
    expect(interim.draft).toEqual([
      {
        part_number: part,
        qty: 4,
        description: position === 0 ? 'Fresh 0' : 'Loading assembly details…',
      },
    ]);
    finish();
    expect(await reading).toBe(true);
    expect(session.getSnapshot().draft).toEqual([
      {
        part_number: part,
        qty: 4,
        description: position === -1 ? 'No longer in the assembly catalog' : 'Fresh ' + position,
      },
    ]);
    expect(storage.values).toEqual(saved);
    stops.pop()!();
  }
  expect(prepare).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it('copies saved quantities into a fresh draft only after verifying the whole current assembly list', async () => {
  const primary = 'UTLN-TEST';
  for (const missing of [null, primary, 'CHILD']) {
    for (const changed of [1, 5, 99]) {
      const page = assemblyPage();
      page.result.items.push({ ...page.result.items[0], partno: 'CHILD' });
      page.result.total = 2;
      catalog.mockResolvedValue(success(page));
      const { session, storage } = await start();
      const saved = preparedIndividual();
      const [row] = saved.reviewed!.packets;
      saved.reviewed!.packets.unshift({
        ...row,
        part_number: 'CHILD',
        qty: 2,
        root: { ...row.root, part_number: 'CHILD', qty_required: 2 },
      });
      session.add('CHILD', 2);
      session.add(primary, 3);
      prepare.mockResolvedValueOnce(success(saved));
      expect(await session.prepare()).toBe(true);
      const reference = structuredClone(session.getSnapshot().references[0]);
      session.remove('CHILD');
      session.quantity(primary, changed);
      const updated = structuredClone(page);
      updated.generation_id = '5'.repeat(64);
      updated.result.items = updated.result.items
        .filter((item) => item.partno !== missing)
        .map((item) => ({ ...item, descript: 'Current ' + item.partno }));
      updated.result.total = updated.result.items.length;
      catalog.mockResolvedValue(success(updated));
      await session.refreshCatalog();
      read.mockResolvedValueOnce(success(saved));
      expect(await session.select(saved.job_id)).toBe(true);
      const before = structuredClone(session.getSnapshot().draft);
      const keys = new Map(storage.values);
      expect(session.useSavedQuantities('6'.repeat(32))).toBe(false);
      expect(session.useSavedQuantities(saved.job_id)).toBe(!missing);
      const next = session.getSnapshot();
      expect(next.references).toEqual([reference]);
      expect(next.boms).toEqual({});
      if (missing) {
        expect(next.message).toContain(missing);
        expect(next.draft).toEqual(before);
        expect(storage.values).toEqual(keys);
        expect(next.selectedId).toBe(saved.job_id);
      } else {
        expect(next.draft).toEqual([
          { part_number: 'CHILD', qty: 2, description: 'Current CHILD' },
          { part_number: primary, qty: 3, description: 'Current ' + primary },
        ]);
        expect(next.selected).toBeNull();
        expect(next.selectedId).toBeNull();
      }
      stops.pop()!();
      const reopened = await start(storage);
      expect(reopened.session.getSnapshot().draft).toEqual(next.draft);
      stops.pop()!();
    }
  }
  expect(prepare).toHaveBeenCalledTimes(9);
  expect(generate).not.toHaveBeenCalled();
});
