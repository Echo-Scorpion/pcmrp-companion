import { expect, it } from 'vitest';
import { VaultBrowserSession } from './vaultSession';

type Packet = Record<string, string>;
const ticket = 'a'.repeat(32);
const other = 'b'.repeat(32);
const ready = { status: 'ready', session: ticket };
const identity = { user: 'Operator', server: 'Demo', vault: 'Training' };
const file = {
  id: '9223372036854775807',
  master: '9007199254740993',
  folderId: '1',
  name: 'Pin.ipt',
  folder: '$',
  checkedOut: false,
  version: 2,
  size: 0,
};
const root = { ...ready, path: [{ id: '1', name: '$' }], folders: [], files: [file] };
const login = { ...root, identity, detailVersion: 2, bomViews: true };
const item = { kind: 'item', id: '5', master: '4', name: 'Pin', version: 1 } as const;

function gate() {
  let finish!: (value: unknown) => void;
  let fail!: (reason: Error) => void;
  const pending = new Promise<unknown>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { pending, finish, fail };
}

function observe(reply: (request: Packet) => unknown) {
  const requests: Packet[] = [];
  const browser = new VaultBrowserSession(async (request) => {
    requests.push(request);
    return reply(request);
  });
  const snapshots: ReturnType<typeof browser.get>[] = [];
  browser.subscribe(() => snapshots.push(browser.get()));
  return { browser, requests, snapshots };
}

it('cancels exactly the dispatched Autodesk attempt and discards every late consent outcome', async () => {
  for (const action of ['connect', 'connect_direct'] as const) {
    for (const dispatched of [false, true]) {
      for (const exit of ['disconnect', 'leave', 'replace']) {
        for (const late of ['ready', 'declined', 'failure']) {
          const consent = gate();
          let replacing = false;
          const { browser, requests, snapshots } = observe((request) => {
            if (request.action.startsWith('connect')) {
              return replacing
                ? { ...login, session: other, identity: { ...identity, user: 'Next' } }
                : consent.pending;
            }
            return { status: 'closed' };
          });
          const first = browser.connect(action);
          if (dispatched) await Promise.resolve();
          expect(requests.map((r) => r.action)).toEqual(dispatched ? [action] : []);
          browser.hide(); // Autodesk itself can take focus without cancelling consent.
          expect(browser.get()).toMatchObject({ status: 'connecting', masked: true });
          if (exit === 'leave') browser.leave();
          if (exit === 'disconnect') void browser.disconnect();
          replacing = true;
          const second = exit === 'replace' ? browser.connect('connect_direct') : undefined;
          const mustCancel = dispatched && action === 'connect_direct';
          if (mustCancel) {
            expect(requests[0].attempt).toMatch(/^[0-9a-f]{32}$/);
            expect(requests[1]).toEqual({ action: 'cancel_direct', attempt: requests[0].attempt });
          }
          if (mustCancel && second) await second; // The old dialog cannot block the new one.
          if (dispatched && late === 'failure') consent.fail(new Error('expired consent'));
          else consent.finish(late === 'ready' ? login : { status: 'declined' });
          await Promise.all([first, second]);
          expect(requests.filter((r) => r.action === 'cancel_direct')).toHaveLength(
            Number(mustCancel),
          );
          expect(requests.filter((r) => r.action === 'disconnect')).toEqual(
            dispatched && late === 'ready' ? [{ action: 'disconnect', session: ticket }] : [],
          );
          expect(snapshots.some((s) => s.identity?.user === identity.user)).toBe(false);
          expect(browser.get().status).toBe(second ? 'ready' : 'idle');
          expect(browser.get().identity?.user).toBe(second ? 'Next' : undefined);
          if (second) expect(browser.get().masked).toBe(true);
        }
      }
    }
  }
});

it('exposes no pre-focus Vault rows across the consent and visibility orderings', async () => {
  for (const mode of ['connect', 'connect_direct'] as const) {
    for (const timing of ['queued', 'awaiting', 'approved']) {
      for (const outcome of ['allowed', 'changed', 'denied', 'hidden again']) {
        const consent = gate();
        const verified = gate();
        const checking = gate();
        let checks = 0;
        const { browser, requests, snapshots } = observe((packet) => {
          if (packet.action === mode) return consent.pending;
          if (packet.action === 'check') {
            checking.finish(true);
            return ++checks === 1 ? verified.pending : ready;
          }
          if (outcome === 'denied') return { status: 'restricted' };
          return { ...root, files: [{ ...file, name: 'Authorized.ipt' }] };
        });
        const connecting = browser.connect(mode);
        if (timing !== 'queued') await Promise.resolve();
        browser.hide();
        if (timing === 'approved') {
          consent.finish(login);
          await connecting;
        }
        const returning = browser.resume();
        if (timing !== 'approved') consent.finish(login);
        await checking.pending;
        expect(browser.get().masked).toBe(true);
        if (outcome === 'hidden again') browser.hide();
        verified.finish(outcome === 'changed' ? { ...ready, session: other } : ready);
        await Promise.all([connecting, returning]);
        if (outcome === 'hidden again') {
          expect(browser.get().masked).toBe(true);
          expect(requests.some((p) => p.action === 'folder')).toBe(false);
          await browser.resume();
        }
        const visible = snapshots.filter((s) => s.status === 'ready' && !s.masked);
        if (outcome === 'changed' || outcome === 'denied') {
          expect(visible).toEqual([]);
          expect(browser.get().identity).toBeUndefined();
        } else {
          expect(visible.map((s) => s.files.map((f) => f.name))).toEqual([['Authorized.ipt']]);
        }
        expect(checks).toBe(outcome === 'hidden again' ? 2 : 1);
      }
    }
  }
});

it('keeps connection failures distinct and never retries another Vault login mode', async () => {
  const failures = [
    'closed',
    'declined',
    'setup_required',
    'confirmation',
    'sign_in',
    'not_ready',
    'restricted',
    'unverified',
    'changed',
    'large',
    'timeout',
    'unavailable',
  ];
  for (const mode of ['connect', 'connect_direct'] as const) {
    for (const status of [...failures, 'other']) {
      const { browser, requests } = observe(() => ({ status, message: 'Private error' }));
      await browser.connect(mode);
      await browser.check();
      await browser.resume();
      expect(browser.get().status).toBe(status === 'other' ? 'unavailable' : status);
      expect(requests.map((r) => r.action)).toEqual([mode]);
      expect(JSON.stringify(browser.get())).not.toContain('Private error');
    }
  }
});

it('never keeps a closed Vault inspector signed in after its late read loses authorization', async () => {
  for (const result of [
    'ready',
    'changed',
    'restricted',
    'closed',
    'other ticket',
    'failure',
    'null',
  ]) {
    const awaiting = gate();
    const { browser, requests, snapshots } = observe((packet) =>
      packet.action === 'connect' ? login : packet.action === 'versions' ? awaiting.pending : {},
    );
    await browser.connect();
    const opening = browser.select(browser.get().files[0]);
    await Promise.resolve();
    expect(requests.at(-1)).toEqual({
      action: 'versions',
      id: file.master,
      iteration: file.id,
      session: ticket,
    });
    browser.closeDetail();
    expect(browser.get().inspection).toBeUndefined();
    const mark = snapshots.length;
    if (result === 'failure') awaiting.fail(new Error('Private path'));
    else if (result === 'null') awaiting.finish(null);
    else if (result === 'other ticket')
      awaiting.finish({ ...ready, session: other, files: [file] });
    else awaiting.finish({ ...ready, status: result, files: [file] });
    await opening;
    expect(snapshots.slice(mark).every((s) => !s.inspection && !s.versions)).toBe(true);
    if (result === 'ready') expect(browser.get().files).toEqual([file]);
    else {
      expect(browser.get().status, result).not.toBe('ready');
      expect(browser.get().identity).toBeUndefined();
      expect(browser.get().files).toEqual([]);
      expect(browser.get().path).toEqual([]);
    }
  }
});

it('coalesces visible Vault focus checks without replacing the current inspection', async () => {
  for (const count of [1, 2, 7]) {
    for (const status of ['ready', 'changed', 'restricted']) {
      const pending = gate();
      const { browser, requests } = observe((packet) => {
        if (packet.action === 'connect') return login;
        if (packet.action === 'check') return pending.pending;
        return { ...ready, files: [file] };
      });
      await browser.connect();
      await browser.select(file);
      const before = browser.get();
      const checks = Array.from({ length: count }, () => browser.check());
      await Promise.resolve();
      expect(requests.slice(2)).toEqual([{ action: 'check', session: ticket }]);
      expect(browser.get()).toBe(before);
      pending.finish({ ...ready, status });
      await Promise.all(checks);
      if (status === 'ready') expect(browser.get()).toBe(before);
      else expect(browser.get()).toMatchObject({ status, files: [], query: '', path: [] });
    }
  }
});

it('offers only a submitted Vault search to the same account with a compatible reader', async () => {
  const text = 'Pin & Latch';
  for (const mode of ['files', 'items'] as const) {
    for (const detailVersion of [undefined, 1, 2]) {
      for (let changes = 0; changes < 8; changes++) {
        const next = { ...identity };
        (['server', 'user', 'vault'] as const).forEach((field, i) => {
          if (changes & (1 << i)) next[field] += '2';
        });
        for (const status of [
          'timeout',
          'closed',
          'unavailable',
          'changed',
          'restricted',
          'sign_in',
          'declined',
        ]) {
          let reconnecting = false;
          const { browser, requests, snapshots } = observe((packet) => {
            if (packet.action === 'connect') {
              return reconnecting
                ? { ...login, session: other, detailVersion, identity: next }
                : login;
            }
            if (packet.action === 'disconnect') return { status: 'closed' };
            if (!reconnecting) return { status };
            if (packet.action === 'check') return { ...ready, session: other };
            return { ...ready, session: other, [mode]: [] };
          });
          await browser.connect();
          await browser.switchMode(mode);
          await browser.search(text, true);
          expect(browser.get()).toMatchObject({ status, query: '', files: [], items: [] });
          reconnecting = true;
          const mark = snapshots.length;
          await browser.connect();
          const compatible = mode === 'files' || detailVersion !== undefined;
          const canRepeat =
            !changes && compatible && ['timeout', 'closed', 'unavailable'].includes(status);
          expect(browser.get().repeatMode).toBe(canRepeat ? mode : undefined);
          expect(JSON.stringify(snapshots.slice(mark))).not.toContain(text);
          const sent = requests.length;
          await Promise.all([browser.repeatLookup(), browser.repeatLookup()]);
          expect(requests.slice(sent)).toEqual(
            canRepeat
              ? [
                  { action: 'check', session: other },
                  { action: mode === 'items' ? 'item_search' : 'search', session: other, text },
                ]
              : [],
          );
        }
      }
    }
  }
});

it('clears a Vault search to a fresh folder and gates version reads by reader capability', async () => {
  for (const detailVersion of [undefined, 0, 1, 2, 3]) {
    for (const pageCount of [1, 2, 3]) {
      const { browser, requests } = observe((packet) => {
        if (packet.action === 'connect') return { ...login, detailVersion };
        if (packet.action === 'folder') return root;
        if (packet.action === 'versions') return { ...ready, files: [file] };
        const page = packet.action === 'search' ? 1 : Number(packet.cursor[0]) + 1;
        return {
          ...ready,
          files: [{ ...file, id: String(page), name: 'Search result' }],
          more: page < pageCount ? String(page).repeat(32) : undefined,
        };
      });
      await browser.connect();
      await browser.search('part', true);
      for (let page = 1; page < pageCount; page++) await browser.more();
      expect(browser.get().files).toHaveLength(pageCount);
      const stale = browser.get().files[0];
      const mark = requests.length;
      await browser.search('', true);
      await browser.select(stale);
      expect(requests.slice(mark)).toEqual([{ action: 'folder', session: ticket, id: '1' }]);
      expect(browser.get()).toMatchObject({
        status: 'ready',
        files: [file],
        query: '',
        more: false,
      });
      await browser.select(file);
      const modern = detailVersion === 1 || detailVersion === 2;
      expect(requests.at(-1)).toEqual({
        action: 'versions',
        session: ticket,
        id: file.master,
        ...(modern && { iteration: file.id }),
      });
      if (!modern) {
        await browser.section('uses');
        await browser.switchMode('items');
        await browser.openVersion(file);
        expect(requests.slice(mark).map((p) => p.action)).toEqual(['folder', 'versions']);
      }
    }
  }
});

it('keeps the newest visible Vault Item per master independent of search order and page breaks', async () => {
  // The two masters have the same display name and would collide if cast to Number.
  for (const order of [
    [1, 2, 3],
    [1, 3, 2],
    [2, 1, 3],
    [2, 3, 1],
    [3, 1, 2],
    [3, 2, 1],
  ]) {
    for (let at = 0; at <= order.length; at++) {
      const rows = order.map((version) => ({
        ...item,
        id: String(100 + version),
        master: '9007199254740992',
        version,
      }));
      rows.splice(at, 0, { ...item, id: '204', master: '9007199254740993', version: 4 });
      for (let mask = 0; mask < 8; mask++) {
        const ends = [1, 2, 3].filter((n) => mask & (1 << (n - 1))).concat(rows.length);
        const { browser, requests } = observe((packet) => {
          if (packet.action === 'connect') return login;
          if (packet.action === 'item_detail') {
            return {
              ...ready,
              detail: {
                subject: rows.find((row) => row.id === packet.id),
                section: 'properties',
                coverage: 'complete',
                properties: [],
                links: [],
              },
            };
          }
          const start = packet.action === 'item_search' ? 0 : Number(packet.cursor[0]);
          const end = ends.find((value) => value > start)!;
          return {
            ...ready,
            items: rows.slice(start, end),
            more: end < rows.length ? String(end).repeat(32) : undefined,
          };
        });
        await browser.connect();
        await browser.switchMode('items');
        for (const [page, end] of ends.entries()) {
          if (page === 0) await browser.search(item.name, true);
          else await browser.more();
          const prefix = rows.slice(0, end);
          // A visible iteration is one for which the prefix has no newer sibling.
          const expected = prefix.filter(
            (row) => !prefix.some((r) => r.master === row.master && r.version > row.version),
          );
          const { items, more } = browser.get();
          expect(items).toHaveLength(expected.length);
          expect(new Set(items)).toEqual(new Set(expected));
          expect(more).toBe(end < rows.length);
        }
        const before = requests.length;
        await browser.select(rows.find((row) => row.version === 1)!);
        expect(requests).toHaveLength(before);
        await browser.select(browser.get().items.find((row) => row.version === 3)!);
        expect(requests.slice(before)).toEqual([
          { action: 'item_detail', session: ticket, id: '103', section: 'properties' },
        ]);
        expect(browser.get().inspection?.detail?.subject.id).toBe('103');
      }
    }
  }
});

it('shows bounded Vault file history only when it still contains the exact selected iteration', async () => {
  for (const count of [1, 249, 250, 251]) {
    for (const at of new Set([0, count - 1])) {
      for (const change of ['none', 'iteration', 'version', 'master']) {
        const files = Array.from({ length: count }, (_, index) => ({
          ...file,
          id: String(200 + index),
          version: index + 3,
        }));
        files[at] = {
          ...file,
          id: change === 'iteration' ? '199' : file.id,
          version: change === 'version' ? 1 : file.version,
        };
        // A different file elsewhere on the page invalidates even a matching selection.
        if (change === 'master') files[count - 1 - at].master = '9007199254740992';
        const { browser, snapshots } = observe((packet) => {
          if (packet.action === 'connect') return login;
          if (packet.action === 'versions')
            return { ...ready, files, historyLimited: count >= 250 };
          return { status: 'closed' };
        });
        await browser.connect();
        await browser.select(browser.get().files[0]);
        if (change === 'none' && count <= 250) {
          expect(browser.get().versions).toEqual(files);
          expect(browser.get().inspection?.historyLimited).toBe(count === 250);
        } else {
          expect(snapshots.every((s) => s.versions === undefined)).toBe(true);
          expect(browser.get()).toMatchObject({ status: 'changed', path: [], files: [] });
          expect(browser.get().inspection).toBeUndefined();
        }
      }
    }
  }
});

it('rejects a nonadvancing Vault cursor before another automatic or manual page read', async () => {
  const cursor = '1'.repeat(32);
  for (const kind of ['folder', 'files', 'items', 'properties']) {
    const { browser, requests } = observe((packet) => {
      if (packet.action === 'connect')
        return kind === 'folder' ? { ...login, more: cursor } : login;
      if (packet.action === 'item_detail')
        return {
          ...ready,
          detail: {
            subject: item,
            section: 'properties',
            coverage: 'complete',
            links: [],
            properties: [],
            more: cursor,
          },
        };
      if (kind === 'items' || kind === 'properties')
        return { ...ready, items: [item], more: cursor };
      return { ...ready, files: [], more: cursor };
    });
    await browser.connect();
    if (kind === 'items' || kind === 'properties') await browser.switchMode('items');
    if (kind !== 'folder') await browser.search('pin', true);
    if (kind === 'properties') await browser.select(item);
    const more = kind === 'properties' ? browser.moreDetails : browser.more;
    await more();
    expect(browser.get().status, kind).not.toBe('ready');
    expect(browser.get()).toMatchObject({ more: false, files: [], items: [], query: '' });
    await more();
    expect(requests.filter((r) => r.cursor === cursor)).toHaveLength(1);
  }
});

it('rejects repeated history IDs even when one of the two versions matches the selection', async () => {
  for (const position of ['first', 'last']) {
    for (const target of [file, { ...file, id: '123', version: 1 }]) {
      for (const change of [{ version: target.version + 1 }, { name: 'stale.ipt' }, {}]) {
        const files = target === file ? [file] : [target, file];
        const duplicate = { ...target, ...change };
        if (position === 'first') files.unshift(duplicate);
        else files.push(duplicate);
        const { browser, snapshots } = observe((request) =>
          request.action === 'connect' ? login : { ...ready, files },
        );
        await browser.connect();
        await browser.select(browser.get().files[0]);
        expect(snapshots.every((s) => !s.versions)).toBe(true);
        expect(browser.get()).toMatchObject({ status: 'changed', path: [], files: [] });
      }
    }
  }
});

it('stops a Vault page cycle before any cursor can trigger two reads of the same stream', async () => {
  for (const kind of ['folder', 'files', 'items', 'properties']) {
    for (const length of [2, 3, 7]) {
      const cursors = Array.from({ length }, (_, index) => String(index + 1).repeat(32));
      const { browser, requests } = observe((packet) => {
        const more = cursors[(cursors.indexOf(packet.cursor) + 1) % length];
        if (packet.action === 'connect') return kind === 'folder' ? { ...login, more } : login;
        if (packet.action === 'item_detail')
          return {
            ...ready,
            detail: {
              subject: item,
              section: 'properties',
              coverage: 'complete',
              links: [],
              properties: [],
              more,
            },
          };
        if (kind === 'items' || kind === 'properties') return { ...ready, items: [item], more };
        return { ...ready, files: [], more };
      });
      await browser.connect();
      if (kind === 'items' || kind === 'properties') await browser.switchMode('items');
      if (kind !== 'folder') await browser.search('pin', true);
      if (kind === 'properties') await browser.select(item);
      const more = kind === 'properties' ? browser.moreDetails : browser.more;
      for (let index = 0; index < length; index++) {
        expect(browser.get().status, kind).toBe('ready');
        await more();
      }
      expect(browser.get().status, kind).not.toBe('ready');
      await more();
      expect(requests.flatMap((r) => (r.cursor ? [r.cursor] : []))).toEqual(cursors);
    }
  }
});
