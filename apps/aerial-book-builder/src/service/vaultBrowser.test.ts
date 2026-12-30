import { describe, expect, it, vi } from 'vitest';
import { searchable, VaultBrowserSession } from './vaultSession';

const session = '1'.repeat(32);
const ready = { session, status: 'ready' };
const directCommand = {
  action: 'connect_direct',
  attempt: expect.stringMatching(/^[a-f0-9]{32}$/),
};
const folder = {
  ...ready,
  detailVersion: 1,
  identity: { vault: 'Training', user: 'Alex', server: 'Practice' },
  path: [{ id: '1', name: '$' }],
  folders: [],
  files: [],
};
const item = {
  id: '9007199254740993',
  master: '21',
  name: 'CAB.ipt',
  folderId: '8',
  folder: '$/Parts',
  version: 1,
  size: 12,
  checkedOut: false,
};
const list = { ...ready, files: [item] };
const selected = { ...folder, ...list };
const fileSubject = {
  kind: 'file',
  id: item.id,
  master: item.master,
  version: item.version,
  name: item.name,
};
const assembly = { kind: 'item', id: '22', master: '20', version: 5, name: 'TEST-20' };
const child = { ...assembly, id: '24', master: '23', name: 'TEST-23' };
const link = { subject: assembly, relation: 'Primary' };
const component = { subject: child, relation: 'BOM component', position: '1', quantity: '0' };
const material = {
  id: '1',
  name: 'Material',
  type: 'text',
  status: 'value',
  system: false,
  value: 'Steel',
};
function detail(
  subject: typeof fileSubject,
  section: string,
  fields: Record<string, unknown> = {},
) {
  return {
    ...ready,
    detail: { subject, section, coverage: 'complete', properties: [], links: [], ...fields },
  };
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const result = new Promise((done) => {
    resolve = done;
  });
  return { result, resolve };
}
const mockTransport = () => vi.fn<(body: Record<string, string>) => Promise<unknown>>();

describe('Vault item search', () => {
  it('opens the exact item without a file and keeps both page tokens in their scope', async () => {
    const standalone = { ...assembly, id: '9223372036854775807', title: 'Blue valve' };
    const fileCursor = 'a'.repeat(32);
    const itemCursor = 'b'.repeat(32);
    const propertyCursor = 'c'.repeat(32);
    const read = vi
      .fn()
      .mockResolvedValueOnce(folder)
      .mockResolvedValueOnce({ ...list, more: fileCursor })
      .mockResolvedValueOnce({ ...ready, items: [standalone], more: itemCursor })
      .mockResolvedValueOnce(detail(standalone, 'properties', { more: propertyCursor }))
      .mockResolvedValueOnce(detail(standalone, 'properties', { properties: [material] }))
      .mockResolvedValueOnce({
        ...ready,
        items: [{ ...standalone, id: '23', version: 4 }, child],
      })
      .mockResolvedValueOnce(list);
    const s = new VaultBrowserSession(read);
    await s.connect('connect_direct');
    await s.search(' *CAB* ', true);
    await s.switchMode('items');
    expect(s.get()).toMatchObject({ mode: 'items', query: '', files: [], items: [], more: false });
    await s.more();
    await s.search('* & *', true);
    expect(s.get().notice).toMatch(/one to eight/);
    await s.search(' *valve* & *blue* ', true);
    const row = s.get().items[0];
    await s.select(row);
    expect(s.get().inspection?.target).toMatchObject({
      kind: 'item',
      section: 'properties',
      id: standalone.id,
    });
    await s.more();
    await s.moreDetails();
    expect(s.get().inspection?.detail?.properties).toEqual([material]);
    s.closeDetail();
    expect(s.get().query).toBe(' *valve* & *blue* ');
    await s.more();
    expect(s.get().items).toEqual([standalone, child]);
    await s.switchMode('files');
    await s.select(row);
    expect(s.get()).toMatchObject({ mode: 'files', query: ' *CAB* ', files: [item], items: [] });
    expect(s.get().inspection).toBeUndefined();
    const inspect = {
      action: 'item_detail',
      session,
      id: standalone.id,
      section: 'properties',
    };
    expect(read.mock.calls.map(([packet]) => packet)).toEqual([
      directCommand,
      { action: 'search', session, text: '*CAB*' },
      { action: 'item_search', session, text: '*valve* & *blue*' },
      inspect,
      { ...inspect, cursor: propertyCursor },
      { action: 'more', session, cursor: itemCursor },
      { action: 'search', session, text: '*CAB*' },
    ]);
  });

  it('debounces terms and clears Items without sending a blank search or folder read', async () => {
    vi.useFakeTimers();
    try {
      const read = vi
        .fn()
        .mockResolvedValueOnce(folder)
        .mockResolvedValueOnce({ ...ready, items: [assembly] })
        .mockResolvedValueOnce(folder);
      const s = new VaultBrowserSession(read);
      await s.connect();
      await s.switchMode('items');
      s.search('earlier');
      s.search('TEST');
      await vi.advanceTimersByTimeAsync(260);
      expect(s.get().items).toEqual([assembly]);
      const stale = s.get().items[0];
      s.search('pending');
      await s.select(stale);
      expect(s.get().inspection).toBeUndefined();
      await s.search('  ', true);
      await vi.advanceTimersByTimeAsync(300);
      expect(s.get()).toMatchObject({ mode: 'items', query: '', items: [], busy: false });
      await s.switchMode('files');
      expect(read.mock.calls.map(([packet]) => packet)).toEqual([
        { action: 'connect' },
        { action: 'item_search', session, text: 'TEST' },
        { action: 'folder', session, id: '1' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops stale item results and a late service warning after switching to Files', async () => {
    const first = deferred();
    const page = deferred();
    const read = vi
      .fn()
      .mockResolvedValueOnce(folder)
      .mockReturnValueOnce(first.result)
      .mockResolvedValueOnce({ ...ready, items: [child], more: 'a'.repeat(32) })
      .mockReturnValueOnce(page.result)
      .mockResolvedValueOnce({ ...ready, path: folder.path, folders: [], files: [item] });
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.switchMode('items');
    const old = s.search('assembly', true);
    await Promise.resolve();
    const current = s.search('child', true);
    first.resolve({ ...ready, items: [assembly] });
    await Promise.all([old, current]);
    expect(s.get().items).toEqual([child]);
    const more = s.more();
    await Promise.resolve();
    const files = s.switchMode('files');
    expect(s.get().items).toEqual([]);
    page.resolve({ status: 'items_unavailable' });
    await Promise.all([more, files]);
    expect(s.get()).toMatchObject({
      status: 'ready',
      mode: 'files',
      files: [item],
      items: [],
      itemsUnavailable: false,
    });
  });

  it.each(['item_search', 'more'])('keeps Files available after limited %s', async (action) => {
    const read = vi.fn().mockResolvedValueOnce(folder);
    if (action === 'more')
      read.mockResolvedValueOnce({ ...ready, items: [assembly], more: 'a'.repeat(32) });
    read
      .mockResolvedValueOnce({ status: 'items_unavailable', items: [child], message: 'fault' })
      .mockResolvedValueOnce(selected);
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.switchMode('items');
    await s.search('limited', true);
    if (action === 'more') await s.more();
    expect(s.get()).toMatchObject({
      status: 'ready',
      identity: folder.identity,
      itemsUnavailable: true,
      items: [],
      more: false,
      busy: false,
    });
    expect(JSON.stringify(s.get())).not.toContain('fault');
    await s.more();
    await s.switchMode('files');
    expect(s.get().files).toEqual([item]);
    expect(s.get().itemsUnavailable).toBe(false);
    expect(read).toHaveBeenLastCalledWith({ action: 'folder', session, id: '1' });
  });

  it('loses the item trail and remembered file query when Back encounters a denial', async () => {
    const next = {
      ...folder,
      session: 'd'.repeat(32),
      identity: { ...folder.identity, user: 'Lee' },
    };
    const read = vi
      .fn()
      .mockResolvedValueOnce(folder)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce({ ...ready, items: [assembly] })
      .mockResolvedValueOnce(detail(assembly, 'properties'))
      .mockResolvedValueOnce(detail(assembly, 'uses', { links: [component] }))
      .mockResolvedValueOnce(detail(child, 'uses'))
      .mockResolvedValueOnce({ status: 'restricted' })
      .mockResolvedValueOnce({ status: 'closed' }) // Release the old session.
      .mockResolvedValueOnce(next)
      .mockResolvedValueOnce(next);
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.search('CAB', true);
    await s.switchMode('items');
    await s.search('TEST', true);
    await s.select(s.get().items[0]);
    await s.section('uses');
    await s.follow(s.get().inspection!.detail!.links[0]);
    await s.back();
    expect(s.get().status).toBe('restricted');
    expect(s.get().inspection).toBeUndefined();
    expect(JSON.stringify(s.get())).not.toMatch(/TEST|CAB|Alex/);
    await s.connect();
    await s.switchMode('items');
    await s.switchMode('files');
    expect(read).toHaveBeenLastCalledWith({ action: 'folder', session: next.session, id: '1' });
    expect(s.get().query).toBe('');
  });

  it.each([
    { status: 'changed' },
    { status: 'restricted' },
    { status: 'closed' },
    { status: 'unavailable' },
    { status: 'items_unavailable', session: 'e'.repeat(32) },
    { ...ready, session: 'e'.repeat(32), items: [child] },
    { ...ready, items: [fileSubject] },
    { ...ready, items: [{ ...child, id: '01' }] },
    { ...ready, items: [child], more: 'bad cursor' },
    { ...ready, items: [child], files: [item] },
    list,
  ])('invalidates the account on denied or malformed item pages (case %#)', async (reply) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce({ ...ready, items: [assembly], more: 'b'.repeat(32) })
      .mockResolvedValueOnce(reply);
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.switchMode('items');
    await s.search('TEST', true);
    await s.more();
    expect(s.get().status).not.toBe('ready');
    expect(s.get().identity).toBeUndefined();
    expect(s.get()).toMatchObject({ query: '', items: [], files: [], path: [], more: false });
  });
});

describe('Vault read-only browsing', () => {
  it('shares a quiet focus check with the heartbeat without touching visible results', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list })
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ ...ready, session: 'f'.repeat(32) });
    const s = new VaultBrowserSession(read);
    await s.connect();
    const current = s.get();
    const changed = vi.fn();
    const stop = s.subscribe(changed);
    await Promise.all([s.check(), s.check(), s.check()]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith({ action: 'check', session: ready.session });
    expect(s.get()).toBe(current);
    expect(changed).not.toHaveBeenCalled();
    stop();
    await s.check();
    expect(s.get()).toMatchObject({ status: 'changed', files: [], items: [] });
    expect(s.get().identity).toBeUndefined();
  });

  it.each(['sign_in', 'not_ready', 'unverified', 'confirmation', 'declined', 'setup_required'])(
    'explains %s without keeping prior results',
    async (status) => {
      let answer: unknown = { ...folder, ...list };
      const s = new VaultBrowserSession(async () => answer);
      await s.connect();
      expect(s.get().files).toHaveLength(1);
      answer = { status, identity: folder.identity, files: [item] };
      await s.connect();
      expect(s.get().status).toBe(status);
      expect(s.get().files).toEqual([]);
      expect(s.get().identity).toBeUndefined();
    },
  );
  it('keeps a new login hidden if the window already lost focus', async () => {
    const s = new VaultBrowserSession(async () => ({ ...folder, ...list }));
    s.hide();
    await s.connect();
    expect(s.get().masked).toBe(true);
    await s.resume();
    expect(s.get().masked).toBe(false);
  });
  it('hides approval received while Vault still has focus until the login is checked', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list })
      .mockResolvedValueOnce({ status: 'closed' });
    const s = new VaultBrowserSession(read);
    const connecting = s.connect();
    s.hide();
    await connecting;
    expect(s.get().masked).toBe(true);
    await s.resume();
    expect(s.get().status).toBe('closed');
    expect(s.get().identity).toBeUndefined();
    expect(s.get().files).toEqual([]);
  });
  it('checks a late consent reply when focus returns before the connection completes', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list })
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(selected);
    const s = new VaultBrowserSession(read);
    const connecting = s.connect();
    s.hide();
    const returning = s.resume();
    await connecting;
    expect(s.get().masked).toBe(true);
    await returning;
    expect(s.get().masked).toBe(false);
    expect(s.get().files).toEqual([item]);
  });
  it('never reveals files from a check started before a second focus loss', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list })
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ status: 'changed' });
    const s = new VaultBrowserSession(read);
    await s.connect();
    s.hide();
    const exposed: string[] = [];
    const unsubscribe = s.subscribe(() => {
      const view = s.get();
      if (!view.masked && view.identity) exposed.push(view.identity.user);
    });
    const first = s.resume();
    await Promise.resolve();
    s.hide();
    await Promise.all([first, s.resume()]);
    unsubscribe();
    expect(exposed).toEqual([]);
    expect(s.get().status).toBe('changed');
    expect(s.get().files).toEqual([]);
  });
  it('ignores a late page request while validating the returning login', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list, more: 'c'.repeat(32) })
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce({ ...selected, more: 'd'.repeat(32) });
    const s = new VaultBrowserSession(read);
    await s.connect();
    s.hide();
    await Promise.all([s.resume(), s.more()]);
    expect(s.get().masked).toBe(false);
    expect(s.get().files).toEqual([item]);
    expect(s.get().more).toBe(true);
  });
  it('checks the login on return before revealing results from another page', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list })
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce({ status: 'changed' });
    const s = new VaultBrowserSession(read);
    await s.connect();
    s.hide();
    const returning = s.resume();
    expect(s.get().masked).toBe(true);
    await returning;
    expect(s.get().masked).toBe(false);
    expect(s.get().files).toEqual([item]);
    s.hide();
    await s.resume();
    expect(s.get().status).toBe('changed');
    expect(s.get().files).toEqual([]);
  });
  it('keeps the current rows stable during typing but only opens confirmed matches', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list })
      .mockResolvedValueOnce({ ...ready, files: [] });
    const s = new VaultBrowserSession(read);
    await s.connect();
    const searching = s.search('washer', true);
    expect(s.get().files).toEqual([item]);
    await s.select(item);
    expect(s.get().selected).toBeUndefined();
    await searching;
    expect(s.get().files).toEqual([]);
  });
  it('opens on demand and keeps iteration IDs as strings', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(folder)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(list);
    const s = new VaultBrowserSession(read);
    expect(read).not.toHaveBeenCalled();
    await s.connect();
    await s.search(' *VALVE* & *CAB* ', true);
    await s.select(s.get().files[0]);
    expect(read.mock.calls.map((c) => c[0])).toEqual([
      { action: 'connect' },
      { action: 'search', text: '*VALVE* & *CAB*', session },
      { action: 'versions', id: '21', iteration: item.id, session },
    ]);
    expect(s.get().versions?.[0].id).toBe(item.id);
  });
  it('does not mix a stale search with a newer reply', async () => {
    let answer: (result: unknown) => void = () => {};
    const read = vi
      .fn()
      .mockResolvedValueOnce(folder)
      .mockReturnValueOnce(
        new Promise((r) => {
          answer = r;
        }),
      )
      .mockResolvedValueOnce({ ...ready, files: [] });
    const s = new VaultBrowserSession(read);
    await s.connect();
    const old = s.search('valve', true);
    await Promise.resolve();
    const current = s.search('motor', true);
    answer(list);
    await Promise.all([old, current]);
    expect(s.get().files).toEqual([]);
    expect(s.get().query).toBe('motor');
  });
  it('deduplicates a page and clears the last login on revocation', async () => {
    const cursor = 'c'.repeat(32);
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list, more: cursor })
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce({ status: 'changed' });
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.more();
    expect(s.get().files).toHaveLength(1);
    await s.check();
    expect(s.get().status).toBe('changed');
    expect(s.get().identity).toBeUndefined();
    expect(s.get().files).toEqual([]);
  });
  it('refuses a malformed response or replies for another master', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, ...list })
      .mockResolvedValueOnce({ ...ready, files: [{ ...item, master: '22' }] });
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.select(s.get().files[0]);
    expect(s.get().status).toBe('changed');
    expect(s.get().selected).toBeUndefined();
    const next = new VaultBrowserSession(async () => ({ ...folder, files: [{ ...item, id: 42 }] }));
    await next.connect();
    expect(next.get().status).toBe('unavailable');
  });
  it('invalidates pending work when the employee disconnects', async () => {
    const read = vi.fn().mockResolvedValueOnce(folder).mockResolvedValueOnce(list);
    const s = new VaultBrowserSession(read);
    await s.connect();
    const old = s.search('valve', true);
    await s.disconnect();
    await old;
    expect(s.get().status).toBe('idle');
    expect(read.mock.calls.at(-1)?.[0]).toEqual({ action: 'disconnect', session });
    expect(JSON.stringify(s.get())).not.toContain('CAB');
  });
  it.each([
    '*',
    '  ',
    '*&*',
    'one & two & three & four & five & six & seven & eight & nine',
    'x'.repeat(121),
  ])('blocks %s', (value) => {
    expect(searchable(value)).toBe(false);
  });
});

describe('Vault direct sign-in and detail navigation', () => {
  it('sends nothing if a pending sign-in is cancelled before dispatch', async () => {
    const read = mockTransport();
    const s = new VaultBrowserSession(read);
    const queued = s.connect('connect_direct');
    await s.disconnect();
    await queued;
    expect(read).not.toHaveBeenCalled();
    expect(s.get().status).toBe('idle');
  });

  it('cancels A outside the queue and keeps B connected after a late approval for A', async () => {
    const first = deferred();
    const cancel = deferred();
    const replacement = { ...folder, session: 'b'.repeat(32) };
    const read = mockTransport()
      .mockReturnValueOnce(first.result)
      .mockReturnValueOnce(cancel.result)
      .mockResolvedValueOnce(replacement)
      .mockResolvedValueOnce({ status: 'closed' });
    const s = new VaultBrowserSession(read);
    const pending = s.connect('connect_direct');
    await Promise.resolve();
    const a = read.mock.calls[0][0].attempt;
    await s.disconnect();
    expect(read).toHaveBeenLastCalledWith({ action: 'cancel_direct', attempt: a });
    await s.connect('connect_direct');
    expect(read).toHaveBeenLastCalledWith(directCommand);
    expect(read.mock.calls[2][0].attempt).not.toBe(a);
    first.resolve(selected);
    await pending;
    cancel.resolve({ status: 'closed' });
    await Promise.resolve();
    expect(read).toHaveBeenLastCalledWith({ action: 'disconnect', session });
    expect(s.get()).toMatchObject({ status: 'ready', files: [], identity: replacement.identity });
  });

  it('keeps the second attempt cancellable when the first sign-in finishes late', async () => {
    const first = deferred();
    const second = deferred();
    const read = mockTransport()
      .mockReturnValueOnce(first.result)
      .mockResolvedValueOnce({ status: 'closed' })
      .mockReturnValueOnce(second.result)
      .mockResolvedValue({ status: 'closed' });
    const s = new VaultBrowserSession(read);
    const a = s.connect('connect_direct');
    await Promise.resolve();
    const b = s.connect('connect_direct');
    await Promise.resolve();
    const [start, cancel, next] = read.mock.calls.map(([packet]) => packet);
    expect(cancel).toEqual({ action: 'cancel_direct', attempt: start.attempt });
    expect(next).toEqual(directCommand);
    expect(next.attempt).not.toBe(start.attempt);
    first.resolve({ status: 'declined' });
    await a;
    expect(s.get().status).toBe('connecting');
    await s.disconnect();
    expect(read).toHaveBeenLastCalledWith({ action: 'cancel_direct', attempt: next.attempt });
    second.resolve({ status: 'declined' });
    await b;
    expect(s.get().status).toBe('idle');
  });

  it('does not send native cancellation for late consent from the open add-in', async () => {
    const approval = deferred();
    const read = mockTransport().mockReturnValueOnce(approval.result);
    const s = new VaultBrowserSession(read);
    const pending = s.connect();
    await Promise.resolve();
    s.leave();
    expect(read.mock.calls).toEqual([[{ action: 'connect' }]]);
    approval.resolve(selected);
    await pending;
    expect(read).toHaveBeenLastCalledWith({ action: 'disconnect', session });
    expect(s.get().identity).toBeUndefined();
  });

  it('only opens Autodesk on request and never falls back to the other connector', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ status: 'setup_required' })
      .mockResolvedValueOnce(folder);
    const s = new VaultBrowserSession(read);
    expect(read).not.toHaveBeenCalled();
    await s.connect('connect_direct');
    expect(s.get().status).toBe('setup_required');
    expect(read.mock.calls).toEqual([[directCommand]]);
    await s.connect();
    expect(read).toHaveBeenLastCalledWith({ action: 'connect' });
    expect(s.get().status).toBe('ready');
  });

  it('disconnects an approval that arrives after leaving the sign-in page', async () => {
    const approval = deferred();
    const read = mockTransport().mockReturnValueOnce(approval.result);
    const s = new VaultBrowserSession(read);
    const pending = s.connect('connect_direct');
    await Promise.resolve();
    s.hide();
    expect(s.get().status).toBe('connecting');
    expect(read.mock.calls).toEqual([[directCommand]]);
    const { attempt } = read.mock.calls[0][0];
    s.leave();
    s.leave(); // A second visibility event must not cancel the dialog twice.
    expect(read).toHaveBeenLastCalledWith({ action: 'cancel_direct', attempt });
    approval.resolve(selected);
    await pending;
    await s.resume();
    expect(read.mock.calls).toEqual([
      [directCommand],
      [{ action: 'cancel_direct', attempt }],
      [{ action: 'disconnect', session }],
    ]);
    expect(s.get().status).toBe('idle');
    expect(s.get().identity).toBeUndefined();
    expect(s.get().files).toEqual([]);
  });

  it('keeps legacy folders, search and history without dispatching new commands', async () => {
    const { detailVersion: _version, ...legacy } = selected;
    const read = mockTransport()
      .mockResolvedValueOnce(legacy)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(legacy);
    const s = new VaultBrowserSession(read);
    await s.connect();
    expect(s.get().detailsEnabled).toBe(false);
    await s.switchMode('items');
    expect(s.get().mode).toBe('files');
    await s.search('CAB', true);
    await s.select(item);
    expect(s.get().versions).toEqual([item]);
    await s.section('properties');
    await s.openVersion(item);
    expect(s.get().inspection?.target.section).toBe('versions');
    s.closeDetail();
    await s.folder('1');
    expect(read.mock.calls.map(([packet]) => packet)).toEqual([
      { action: 'connect' },
      { action: 'search', session, text: 'CAB' },
      { action: 'versions', session, id: item.master },
      { action: 'folder', session, id: '1' },
    ]);
  });

  it('supports limited history containing the selected older iteration', async () => {
    const newer = Array.from({ length: 249 }, (_, index) => ({
      ...item,
      version: 251 - index,
      id: String(500 - index),
    }));
    const read = mockTransport()
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce({ ...ready, files: [...newer, item], historyLimited: true });
    const s = new VaultBrowserSession(read);
    await s.connect('connect_direct');
    await s.select(item);
    expect(read).toHaveBeenLastCalledWith({
      action: 'versions',
      session,
      id: item.master,
      iteration: item.id,
    });
    expect(s.get().inspection?.historyLimited).toBe(true);
    expect(s.get().versions?.at(-1)?.id).toBe(item.id);
    expect(s.get().status).toBe('ready');
  });

  it('reads an earlier file by iteration, then rechecks history on Back', async () => {
    const current = { ...item, id: '30', version: 2 };
    const history = { ...ready, files: [current, item] };
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, files: [current] })
      .mockResolvedValueOnce(history)
      .mockResolvedValueOnce(detail(fileSubject, 'properties', { properties: [material] }))
      .mockResolvedValueOnce(history);
    const s = new VaultBrowserSession(read);
    await s.connect('connect_direct');
    await s.select(current);
    await s.openVersion(item);
    expect(read).toHaveBeenLastCalledWith({
      action: 'file_detail',
      session,
      id: item.id,
      section: 'properties',
    });
    expect(s.get().inspection?.detail?.properties).toEqual([material]);
    const returning = s.back();
    expect(s.get().inspection?.detail).toBeUndefined();
    expect(s.get().versions).toBeUndefined();
    await returning;
    expect(read).toHaveBeenLastCalledWith({
      action: 'versions',
      session,
      id: current.master,
      iteration: current.id,
    });
    expect(s.get().versions).toEqual(history.files);
    expect(s.get().inspection?.target.id).toBe(current.id);
  });

  it('keeps links from an earlier version on the saved BOM, and rechecks the original view on Back', async () => {
    const read = mockTransport()
      .mockResolvedValueOnce({ ...folder, detailVersion: 2, bomViews: true })
      .mockResolvedValueOnce({ ...ready, items: [assembly] })
      .mockResolvedValueOnce(detail(assembly, 'properties'))
      .mockResolvedValueOnce(detail(assembly, 'uses', { view: 'earlier', links: [component] }))
      .mockResolvedValueOnce(detail(child, 'uses', { view: 'saved' }))
      .mockResolvedValueOnce(detail(assembly, 'uses', { view: 'earlier', links: [component] }));
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.switchMode('items');
    await s.search('assembly', true);
    await s.select(s.get().items[0]);
    await s.section('uses');
    await s.follow(s.get().inspection!.detail!.links[0]);
    expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ id: child.id, view: 'saved' }));
    await s.back();
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: assembly.id, view: 'current' }),
    );
    expect(s.get().inspection?.detail?.view).toBe('earlier');
  });

  it('clears the inspection if a newer revision appears between pages', async () => {
    const cursor = '2'.repeat(32);
    const read = mockTransport()
      .mockResolvedValueOnce({ ...folder, detailVersion: 2, bomViews: true })
      .mockResolvedValueOnce({ ...ready, items: [assembly] })
      .mockResolvedValueOnce(detail(assembly, 'properties'))
      .mockResolvedValueOnce(
        detail(assembly, 'uses', { view: 'current', links: [component], more: cursor }),
      )
      .mockResolvedValueOnce(detail(assembly, 'uses', { view: 'earlier', links: [component] }));
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.switchMode('items');
    await s.search('assembly', true);
    await s.select(s.get().items[0]);
    await s.section('uses');
    await s.moreDetails();
    expect(read.mock.calls.map(([query]) => query)).toContainEqual({
      action: 'item_detail',
      session,
      id: assembly.id,
      section: 'uses',
      view: 'current',
      cursor,
    });
    expect(s.get().status).toBe('unavailable');
    expect(s.get().inspection).toBeUndefined();
  });

  it('round-trips a current placement and re-reads the requested snapshot', async () => {
    const current = { ...component, position: '3', quantity: '1', unit: 'EA', included: true };
    const parent = { ...current, relation: 'Parent item', subject: assembly };
    const read = mockTransport()
      .mockResolvedValueOnce({ ...folder, detailVersion: 2, bomViews: true })
      .mockResolvedValueOnce({ ...ready, items: [child] })
      .mockResolvedValueOnce(detail(child, 'properties'))
      .mockResolvedValueOnce(detail(child, 'parents', { view: 'current', links: [parent] }))
      .mockResolvedValueOnce(detail(assembly, 'parents', { view: 'current' }))
      .mockResolvedValueOnce(detail(assembly, 'uses', { view: 'current', links: [current] }))
      .mockResolvedValueOnce(detail(assembly, 'uses', { view: 'saved' }))
      .mockResolvedValueOnce(detail(assembly, 'uses', { view: 'current', links: [current] }))
      .mockResolvedValueOnce(detail(child, 'parents', { view: 'current', links: [parent] }));
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.switchMode('items');
    await s.search('part', true);
    await s.select(s.get().items[0]);
    await s.section('parents');
    expect(s.get().inspection?.detail?.links).toEqual([parent]);
    await s.follow(s.get().inspection!.detail!.links[0]);
    await s.section('uses');
    const expected = { action: 'item_detail', session, section: 'uses', id: assembly.id };
    expect(read).toHaveBeenLastCalledWith({ ...expected, view: 'current' });
    expect(s.get().inspection?.detail?.links).toEqual([current]);
    const reading = s.bomView('saved');
    expect(s.get().inspection?.detail).toBeUndefined();
    await reading;
    expect(read).toHaveBeenLastCalledWith({ ...expected, view: 'saved' });
    expect(s.get().inspection?.detail).toMatchObject({ view: 'saved', links: [] });
    await s.bomView('current');
    expect(s.get().inspection?.detail).toMatchObject({ view: 'current', links: [current] });
    await s.back();
    expect(s.get().inspection?.detail?.links).toEqual([parent]);
  });

  it('shows unassigned components with no navigation and keeps linked Items usable', async () => {
    const unassigned = {
      componentName: 'Cab decal',
      relation: 'Unassigned component',
      included: false,
      quantity: '4',
    };
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...folder, detailVersion: 2 })
      .mockResolvedValueOnce({ ...ready, items: [assembly] })
      .mockResolvedValueOnce(detail(assembly, 'properties'))
      .mockResolvedValueOnce(detail(assembly, 'uses', { links: [unassigned, component] }))
      .mockResolvedValueOnce(detail(child, 'uses'));
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.switchMode('items');
    await s.search('assembly', true);
    await s.select(s.get().items[0]);
    await s.section('uses');
    const page = s.get().inspection!.detail!;
    expect(page.links).toEqual([unassigned, component]);
    await s.follow(page.links[0]);
    expect(read).toHaveBeenCalledTimes(4);
    expect(s.get().inspection?.detail).toBe(page);
    await s.follow(page.links[1]);
    expect(read).toHaveBeenLastCalledWith({
      action: 'item_detail',
      session,
      id: child.id,
      section: 'uses',
    });
  });

  it('keeps search and detail cursors independent through BOM navigation', async () => {
    const files = 'd'.repeat(32);
    const links = 'e'.repeat(32);
    const second = { ...item, id: '6', master: '7', name: 'OTHER.ipt' };
    const read = vi
      .fn()
      .mockResolvedValueOnce(folder)
      .mockResolvedValueOnce({ ...list, more: files })
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(detail(fileSubject, 'items', { links: [link] }))
      .mockResolvedValueOnce(detail(assembly, 'properties'))
      .mockResolvedValueOnce(
        detail(assembly, 'uses', { links: [component], more: links, coverage: 'partial' }),
      )
      .mockResolvedValueOnce(detail(assembly, 'uses', { links: [{ ...component, position: '2' }] }))
      .mockResolvedValueOnce(detail(child, 'uses'))
      .mockResolvedValueOnce(detail(assembly, 'uses', { links: [] }))
      .mockResolvedValueOnce({ ...ready, files: [second] });
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.search(' *CAB* ', true);
    await s.select(item);
    await s.section('files'); // Only items may request this section.
    await s.section('items');
    await s.follow(s.get().inspection!.detail!.links[0]);
    expect(read).toHaveBeenLastCalledWith({
      action: 'item_detail',
      session,
      id: '22',
      section: 'properties',
    });
    await s.section('uses');
    await s.more(); // A queued list observer cannot consume the search cursor.
    await Promise.all([s.moreDetails(), s.moreDetails()]);
    expect(read).toHaveBeenLastCalledWith({
      action: 'item_detail',
      session,
      id: '22',
      section: 'uses',
      cursor: links,
    });
    const page = s.get().inspection!.detail!;
    expect(page.links.map((row) => row.position)).toEqual(['1', '2']);
    expect(page.coverage).toBe('partial');
    expect(page.more).toBeUndefined();
    await s.follow(page.links[1]);
    const uses = { action: 'item_detail', session, section: 'uses' };
    expect(read).toHaveBeenLastCalledWith({ ...uses, id: '24' });
    await s.back();
    expect(read).toHaveBeenLastCalledWith({ ...uses, id: '22' });
    expect(s.get().inspection?.detail?.links).toEqual([]);
    await s.follow(page.links[0]);
    expect(read).toHaveBeenLastCalledWith({ ...uses, id: '22' });
    s.closeDetail();
    expect(s.get()).toMatchObject({
      query: ' *CAB* ',
      path: folder.path,
      files: [item],
      more: true,
    });
    await s.more();
    expect(read).toHaveBeenLastCalledWith({ action: 'more', session, cursor: files });
    expect(s.get().files).toEqual([item, second]);
    expect(s.get().more).toBe(false);
  });

  it.each(['withheld', 'unavailable'])('drops prior fields on %s', async (coverage) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(
        detail(fileSubject, 'properties', { properties: [material], more: 'e'.repeat(32) }),
      )
      .mockResolvedValueOnce(detail(fileSubject, 'properties', { coverage }));
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.select(item);
    await s.section('properties');
    await s.moreDetails();
    expect(s.get().status).toBe('ready');
    expect(s.get().inspection?.detail).toMatchObject({ coverage, properties: [], links: [] });
    expect(JSON.stringify(s.get())).not.toContain(material.value);
  });

  it('retries an unavailable section but keeps appended properties on reselect', async () => {
    const cursor = 'a'.repeat(32);
    const finish = { ...material, id: '2', name: 'Finish', value: 'Matte' };
    const read = vi
      .fn()
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(detail(fileSubject, 'properties', { coverage: 'unavailable' }))
      .mockResolvedValueOnce(
        detail(fileSubject, 'properties', { properties: [material], more: cursor }),
      )
      .mockResolvedValueOnce(detail(fileSubject, 'properties', { properties: [finish] }));
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.select(item);
    await s.section('properties');
    expect(s.get().inspection?.detail?.coverage).toBe('unavailable');
    await s.section('properties');
    await s.moreDetails();
    await s.section('properties');
    expect(read).toHaveBeenCalledTimes(5);
    expect(read).toHaveBeenLastCalledWith({
      action: 'file_detail',
      session,
      section: 'properties',
      id: item.id,
      cursor,
    });
    expect(s.get().inspection?.detail?.properties).toEqual([material, finish]);
  });

  it('ignores late properties when changing sections or leaving for a new search', async () => {
    const old = deferred();
    const next = deferred();
    const read = vi
      .fn()
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce(list)
      .mockReturnValueOnce(old.result)
      .mockResolvedValueOnce(detail(fileSubject, 'parents'))
      .mockReturnValueOnce(next.result)
      .mockResolvedValueOnce({ ...ready, files: [] });
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.select(item);
    const seen: string[] = [];
    const stop = s.subscribe(() => {
      const current = s.get().inspection?.detail;
      if (current) seen.push(current.section);
    });
    const properties = s.section('properties');
    await Promise.resolve();
    const parents = s.section('parents');
    old.resolve(detail(fileSubject, 'properties', { properties: [material] }));
    await Promise.all([properties, parents]);
    expect(s.get().inspection?.detail?.section).toBe('parents');
    const items = s.section('items');
    await Promise.resolve();
    const search = s.search('fresh', true);
    next.resolve(detail(fileSubject, 'items', { links: [link] }));
    await Promise.all([items, search]);
    stop();
    expect(seen).toEqual(['parents']);
    expect(s.get().query).toBe('fresh');
    expect(s.get().inspection).toBeUndefined();
    expect(s.get().files).toEqual([]);
  });

  it.each(['restricted', 'closed', 'changed', 'sign_in'])(
    'honors a late %s denial even after closing the panel',
    async (status) => {
      const old = deferred();
      const read = vi
        .fn()
        .mockResolvedValueOnce(selected)
        .mockResolvedValueOnce(list)
        .mockReturnValueOnce(old.result);
      const s = new VaultBrowserSession(read);
      await s.connect();
      await s.select(item);
      const request = s.section('properties');
      await Promise.resolve();
      s.closeDetail();
      old.resolve({ status, detail: { properties: [material] } });
      await request;
      expect(s.get()).toMatchObject({ status, files: [], folders: [], path: [] });
      expect(s.get().inspection).toBeUndefined();
      expect(s.get().identity).toBeUndefined();
      expect(JSON.stringify(s.get())).not.toContain(item.name);
    },
  );

  it('does not reveal an inaccessible iteration after a successful login check', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(detail(fileSubject, 'properties', { properties: [material] }))
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce({ status: 'restricted' });
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.select(item);
    await s.section('properties');
    s.hide();
    const seen: string[] = [];
    const stop = s.subscribe(() => {
      if (!s.get().masked && s.get().identity) seen.push(JSON.stringify(s.get()));
    });
    await Promise.all([s.resume(), s.section('parents'), s.moreDetails()]);
    stop();
    expect(seen).toEqual([]);
    expect(s.get().status).toBe('restricted');
    expect(s.get().selected).toBeUndefined();
    expect(s.get().inspection).toBeUndefined();
    expect(JSON.stringify(s.get())).not.toContain(material.value);
  });

  it.each([
    { ...ready, files: [] },
    { ...ready, files: [{ ...item, id: '90' }] },
    { ...ready, files: [{ ...item, version: 2 }] },
    { ...ready, files: [item], historyLimited: 'true' },
    { ...ready, files: Array.from({ length: 251 }, () => item), historyLimited: true },
  ])('clears invalid history or a missing selected iteration (case %#)', async (history) => {
    const read = vi.fn().mockResolvedValueOnce(selected).mockResolvedValueOnce(history);
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.select(item);
    expect(s.get().status).toBe('changed');
    expect(s.get().files).toEqual([]);
    expect(s.get().inspection).toBeUndefined();
  });

  it.each([
    { ...detail(fileSubject, 'properties'), session: 'c'.repeat(32) },
    detail({ ...fileSubject, id: '99' }, 'properties'),
    detail(fileSubject, 'uses'),
    { ...ready, detail: {} },
  ])('clears the view on a mismatched detail reply (case %#)', async (answer) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(selected)
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce(answer);
    const s = new VaultBrowserSession(read);
    await s.connect();
    await s.select(item);
    await s.section('properties');
    expect(s.get().status).not.toBe('ready');
    expect(s.get().identity).toBeUndefined();
    expect(s.get().files).toEqual([]);
    expect(s.get().inspection).toBeUndefined();
  });
});
