import { describe, expect, it, vi } from 'vitest';
import { VaultBrowserSession } from './vaultSession';

const session = '1'.repeat(32);
const ready = { status: 'ready', session };
const file = {
  id: '10',
  master: '11',
  folderId: '1',
  folder: '$/Former folder',
  name: 'Former file.ipt',
  version: 3,
  size: 15,
  checkedOut: false,
};
const folder = {
  ...ready,
  path: [{ id: '1', name: 'Former folder' }],
  folders: [{ id: '2', name: 'Former child' }],
  files: [file],
};
const login = {
  ...folder,
  detailVersion: 1,
  identity: { vault: 'Training', server: 'Example', user: 'Reader' },
};
const fresh = {
  ...ready,
  path: [{ id: '1', name: 'Current folder' }],
  folders: [{ id: '3', name: 'Current child' }],
  files: [],
};
const item = { kind: 'item', id: '21', master: '22', name: 'Former item', version: 2 };
const currentItem = { ...item, name: 'Current item' };
const previousCursor = 'a'.repeat(32);
const nextCursor = 'b'.repeat(32);
const folderRead = { action: 'folder', session, id: '1' };
const check = { action: 'check', session };
const versions = { action: 'versions', session, id: file.master, iteration: file.id };

function properties(subject: typeof item, value: string, more?: string) {
  return {
    ...ready,
    detail: {
      subject,
      section: 'properties',
      coverage: 'complete',
      properties: [{ id: '1', name: 'Label', type: 'text', system: false, status: 'value', value }],
      links: [],
      more,
    },
  };
}

function fixture(...responses: unknown[]) {
  const read = vi.fn(async (_packet: Record<string, string>) => responses.shift());
  const browser = new VaultBrowserSession(read);
  const packets = () => read.mock.calls.map(([packet]) => packet);
  const revealed: string[] = [];
  const track = () =>
    browser.subscribe(() => {
      const view = browser.get();
      if (view.status === 'ready' && !view.masked) revealed.push(JSON.stringify(view));
    });
  return { browser, packets, track, revealed };
}

describe('Vault focus revalidation', () => {
  it('keeps pending Autodesk consent masked through a fresh folder read', async () => {
    let approve!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      approve = resolve;
    });
    const { browser, packets, track, revealed } = fixture(pending, ready, fresh);
    track();
    const connecting = browser.connect('connect_direct');
    browser.hide();
    const returning = browser.resume();
    await Promise.resolve();
    expect(packets()).toEqual([
      { action: 'connect_direct', attempt: expect.stringMatching(/^[a-f0-9]{32}$/) },
    ]);
    approve(login);
    await Promise.all([connecting, returning]);
    expect(packets().slice(1)).toEqual([check, folderRead]);
    expect(browser.get().folders).toEqual(fresh.folders);
    expect(revealed).toHaveLength(1);
    expect(revealed.join()).not.toContain('Former');
  });

  it('rechecks folder pages, selected row and history with a fresh continuation', async () => {
    const updated = { ...file, name: 'Current file.ipt', folder: '$/Current folder' };
    const { browser, packets, track, revealed } = fixture(
      { ...login, files: [], more: previousCursor },
      { ...ready, files: [file] },
      { ...ready, files: [file], historyLimited: true },
      ready,
      { ...fresh, more: nextCursor },
      { ...ready, files: [updated] },
      { ...ready, files: [updated] },
    );
    await browser.connect();
    await browser.more();
    await browser.select(file);
    browser.hide();
    track();
    await browser.resume();
    expect(packets().slice(3)).toEqual([
      check,
      folderRead,
      { action: 'more', session, cursor: nextCursor },
      versions,
    ]);
    expect(browser.get().selected).toBe(updated);
    expect(browser.get().versions).toEqual([updated]);
    expect(browser.get().inspection?.historyLimited).toBe(false);
    expect(revealed).toHaveLength(1);
    expect(revealed.join()).not.toContain('Former');
  });

  it('does not reveal a refreshed folder if focus is lost during the read', async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise((done) => {
      resolve = done;
    });
    const { browser, packets, track, revealed } = fixture(login, ready, pending, ready, fresh);
    await browser.connect();
    browser.hide();
    track();
    const first = browser.resume();
    await vi.waitFor(() => expect(packets().at(-1)).toEqual(folderRead));
    browser.hide();
    const second = browser.resume();
    resolve(folder);
    await Promise.all([first, second]);
    expect(packets().slice(1)).toEqual([check, folderRead, check, folderRead]);
    expect(revealed).toHaveLength(1);
    expect(revealed.join()).not.toContain('Former');
    expect(browser.get().path).toEqual(fresh.path);
  });

  it.each([{ status: 'restricted' }, { ...fresh, path: [{ id: '2', name: 'Different folder' }] }])(
    'clears the session when the original folder cannot be verified (case %#)',
    async (reply) => {
      const { browser, track, revealed } = fixture(login, ready, reply);
      await browser.connect();
      browser.hide();
      track();
      await browser.resume();
      expect(revealed).toHaveLength(0);
      expect(browser.get().identity).toBeUndefined();
      expect(browser.get()).toMatchObject({ files: [], folders: [], path: [], query: '' });
    },
  );

  it('refreshes file search breadcrumbs and drops a selection missing from the new search', async () => {
    const { browser, packets, track, revealed } = fixture(
      login,
      { ...ready, files: [file] },
      { ...ready, files: [file] },
      ready,
      { ...fresh, files: [file], more: previousCursor },
      { ...ready, files: [] },
    );
    await browser.connect();
    await browser.search(' *part* ', true);
    await browser.select(file);
    browser.hide();
    track();
    await browser.resume();
    expect(packets().slice(3)).toEqual([
      check,
      folderRead,
      { action: 'search', text: '*part*', session },
    ]);
    expect(browser.get()).toMatchObject({
      masked: false,
      path: fresh.path,
      query: ' *part* ',
      folders: [],
      files: [],
      more: false,
    });
    expect(browser.get().selected).toBeUndefined();
    expect(browser.get().inspection).toBeUndefined();
    expect(browser.get().versions).toBeUndefined();
    expect(revealed.join()).not.toContain('Former');
  });

  it('rebuilds visible item and property pages independently and discards old labels', async () => {
    const before = 'c'.repeat(32);
    const after = 'd'.repeat(32);
    const { browser, packets, track, revealed } = fixture(
      login,
      { ...ready, items: [], more: previousCursor },
      { ...ready, items: [item] },
      properties(item, 'Former first', before),
      properties(item, 'Former second'),
      ready,
      fresh,
      { ...ready, items: [], more: nextCursor },
      { ...ready, items: [currentItem] },
      properties(currentItem, 'First', after),
      properties(currentItem, 'Second'),
    );
    await browser.connect();
    await browser.switchMode('items');
    await browser.search('match', true);
    await browser.more();
    await browser.select(browser.get().items[0]);
    await browser.moreDetails();
    const target = browser.get().inspection!.target;
    const sameSnapshot = browser.get();
    browser.rememberPosition(target, { top: 225 });
    browser.rememberPosition(target, { filter: 'Label' });
    expect(browser.get()).toBe(sameSnapshot);
    browser.hide();
    browser.rememberPosition(target, { top: 0, filter: '' });
    track();
    await browser.resume();
    expect(browser.get().inspection?.restored).toEqual({ top: 225, filter: 'Label' });
    const inspect = { action: 'item_detail', session, id: item.id, section: 'properties' };
    expect(packets().slice(5)).toEqual([
      check,
      folderRead,
      { action: 'item_search', text: 'match', session },
      { action: 'more', session, cursor: nextCursor },
      inspect,
      { ...inspect, cursor: after },
    ]);
    expect(browser.get().inspection?.detail?.properties.map((row) => row.value)).toEqual([
      'First',
      'Second',
    ]);
    expect(browser.get().items).toEqual([currentItem]);
    expect(browser.get().folders).toEqual([]);
    expect(revealed).toHaveLength(1);
    expect(revealed.join()).not.toContain('Former');
  });

  it.each(['unavailable', 'withheld'])(
    'discards position and filter on %s detail',
    async (coverage) => {
      const { browser, track, revealed } = fixture(
        login,
        { ...ready, items: [item] },
        properties(item, 'Former value'),
        ready,
        fresh,
        { ...ready, items: [currentItem] },
        {
          ...ready,
          detail: {
            subject: currentItem,
            section: 'properties',
            properties: [],
            links: [],
            coverage,
          },
        },
      );
      await browser.connect();
      await browser.switchMode('items');
      await browser.search('match', true);
      await browser.select(browser.get().items[0]);
      browser.rememberPosition(browser.get().inspection!.target, {
        top: 396,
        filter: 'Former filter',
      });
      browser.hide();
      track();
      await browser.resume();
      expect(browser.get().inspection?.detail?.coverage).toBe(coverage);
      expect(browser.get().inspection?.restored).toBeUndefined();
      expect(revealed.join()).not.toContain('Former');
    },
  );

  it('rejects a queued scroll from a closed inspector even after reopening the same version', async () => {
    const history = { ...ready, files: [file] };
    const { browser } = fixture(login, history, history, ready, folder, history);
    await browser.connect();
    await browser.select(file);
    const old = browser.get().inspection!.target;
    browser.rememberPosition(old, { top: 315 });
    browser.closeDetail();
    await browser.select(file);
    browser.rememberPosition(old, { top: 745 });
    browser.hide();
    await browser.resume();
    expect(browser.get().inspection?.restored).toBeUndefined();
  });

  it('removes the filter if the session changes on return', async () => {
    const { browser, track, revealed } = fixture(
      login,
      { ...ready, items: [item] },
      properties(item, 'Former value'),
      { ...ready, session: '9'.repeat(32) },
    );
    await browser.connect();
    await browser.switchMode('items');
    await browser.search('match', true);
    await browser.select(browser.get().items[0]);
    browser.rememberPosition(browser.get().inspection!.target, {
      top: 210,
      filter: 'Former filter',
    });
    browser.hide();
    track();
    await browser.resume();
    expect(browser.get().status).toBe('changed');
    expect(browser.get().inspection).toBeUndefined();
    expect(revealed).toHaveLength(0);
  });

  it('keeps item service denials distinct and removes old selection and properties', async () => {
    const { browser, packets, track, revealed } = fixture(
      login,
      { ...ready, items: [item] },
      properties(item, 'Former value'),
      ready,
      fresh,
      { status: 'items_unavailable' },
      ready,
      fresh,
    );
    await browser.connect();
    await browser.switchMode('items');
    await browser.search('match', true);
    await browser.select(browser.get().items[0]);
    browser.hide();
    track();
    await browser.resume();
    expect(browser.get()).toMatchObject({ status: 'ready', items: [], itemsUnavailable: true });
    expect(browser.get().inspection).toBeUndefined();
    expect(browser.get().selected).toBeUndefined();
    browser.hide();
    await browser.resume();
    expect(packets().slice(6)).toEqual([check, folderRead]);
    expect(revealed.join()).not.toContain('Former');
  });

  it.each([
    ['files', '* & *'],
    ['items', ''],
    ['items', '*'],
  ] as const)(
    'keeps suppressed %s queries out of the channel on return (%s)',
    async (mode, text) => {
      const { browser, packets } = fixture(login, ready, {
        ...fresh,
        files: [file],
        more: nextCursor,
      });
      await browser.connect();
      await browser.switchMode(mode);
      await browser.search(text, true);
      browser.hide();
      await browser.resume();
      expect(packets().slice(1)).toEqual([check, folderRead]);
      expect(browser.get()).toMatchObject({
        mode,
        files: [],
        folders: [],
        items: [],
        more: false,
        masked: false,
        busy: false,
      });
      if (text) expect(browser.get().notice).toMatch(/one to eight/);
    },
  );

  it('defers a pending typed search until after the login check and runs it only once', async () => {
    vi.useFakeTimers();
    try {
      const { browser, packets } = fixture(login, ready, fresh, { ...ready, files: [] });
      await browser.connect();
      browser.search('pending');
      browser.hide();
      await vi.advanceTimersByTimeAsync(300);
      expect(packets()).toHaveLength(1);
      await browser.resume();
      await vi.advanceTimersByTimeAsync(300);
      expect(packets().slice(1)).toEqual([
        check,
        folderRead,
        { action: 'search', session, text: 'pending' },
      ]);
      expect(browser.get().busy).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds automatic replay of deep pages and continues from fresh cursors on demand', async () => {
    const second = '2'.repeat(32);
    const third = '3'.repeat(32);
    const { browser, packets } = fixture(
      login,
      { ...ready, items: [item], more: previousCursor },
      { ...ready, items: [], more: second },
      { ...ready, items: [] },
      properties(item, 'old one', previousCursor),
      properties(item, 'old two', second),
      properties(item, 'old three'),
      ready,
      fresh,
      { ...ready, items: [currentItem], more: nextCursor },
      { ...ready, items: [], more: third },
      properties(currentItem, 'one', nextCursor),
      properties(currentItem, 'two', third),
      properties(currentItem, 'three'),
      { ...ready, items: [] },
    );
    await browser.connect();
    await browser.switchMode('items');
    await browser.search('match', true);
    await browser.more();
    await browser.more();
    await browser.select(browser.get().items[0]);
    await browser.moreDetails();
    await browser.moreDetails();
    browser.hide();
    await browser.resume();
    expect(
      packets()
        .slice(7)
        .map((request) => request.action),
    ).toEqual(['check', 'folder', 'item_search', 'more', 'item_detail', 'item_detail']);
    expect(browser.get().masked).toBe(false);
    expect(browser.get().inspection?.detail?.more).toBe(third);
    await browser.moreDetails();
    expect(browser.get().inspection?.detail?.properties.map((row) => row.value)).toEqual([
      'one',
      'two',
      'three',
    ]);
    browser.closeDetail();
    await browser.more();
    expect(packets().at(-1)).toEqual({ action: 'more', session, cursor: third });
  });

  it('does not refetch lists or details on a heartbeat', async () => {
    const { browser, packets } = fixture(login, { ...ready, files: [file] }, ready);
    await browser.connect();
    await browser.select(file);
    await browser.check();
    expect(packets()).toEqual([{ action: 'connect' }, versions, check]);
  });
});
