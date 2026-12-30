import { describe, expect, it, vi } from 'vitest';
import { VaultBrowserSession } from './vaultSession';

const identity = { user: 'Tester', vault: 'Training', server: 'Demo' };
const first = 'a'.repeat(32);
const second = 'b'.repeat(32);
const ready = { status: 'ready', session: second };
const login = {
  ...ready,
  detailVersion: 2,
  identity,
  path: [{ id: '1', name: '$' }],
  folders: [],
  files: [],
};
const initial = { ...login, session: first };
const query = ' *restricted term* & *part* ';

function fixture(...replies: unknown[]) {
  const read = vi.fn(async (_packet: Record<string, string>) => replies.shift());
  const session = new VaultBrowserSession(read);
  const requests = () => read.mock.calls.map(([packet]) => packet);
  return { session, requests };
}

describe('Vault interrupted searches', () => {
  it.each(['files', 'items'] as const)(
    'repeats %s only after fresh consent and an explicit check',
    async (mode) => {
      const isItem = mode === 'items';
      const action = isItem ? 'item_search' : 'search';
      const { session, requests } = fixture(initial, { status: 'timeout' }, {}, login, ready, {
        ...ready,
        [mode]: [],
      });
      await session.connect();
      await session.switchMode(mode);
      await session.search(query, true);
      expect(session.get().status).toBe('timeout');
      expect(JSON.stringify(session.get())).not.toMatch(/Tester|restricted term|Training/);
      await session.repeatLookup();
      await session.connect('connect_direct');
      expect(session.get()).toMatchObject({
        status: 'ready',
        query: '',
        repeatMode: mode,
        mode: 'files',
      });
      expect(JSON.stringify(session.get())).not.toContain('restricted term');
      expect(requests().map((packet) => packet.action)).toEqual([
        'connect',
        action,
        'disconnect',
        'connect_direct',
      ]);
      await Promise.all([session.repeatLookup(), session.repeatLookup()]);
      expect(requests().slice(4)).toEqual([
        { action: 'check', session: second },
        { action, session: second, text: query.trim() },
      ]);
      expect(session.get()).toMatchObject({ query, mode });
      expect(session.get().repeatMode).toBeUndefined();
    },
  );

  it.each(['server', 'vault', 'user'])('discards the search when the %s changes', async (field) => {
    const { session, requests } = fixture(
      initial,
      { status: 'closed' },
      {},
      { ...login, identity: { ...identity, [field]: 'Another' } },
      {},
      login,
    );
    await session.connect();
    await session.search(query, true);
    await session.connect();
    expect(session.get().repeatMode).toBeUndefined();
    await session.connect();
    await session.repeatLookup();
    expect(requests().filter((packet) => packet.action === 'search')).toHaveLength(1);
  });

  it.each(['restricted', 'changed', 'unverified', 'declined', 'sign_in', 'unknown'])(
    'does not retain terms after %s',
    async (status) => {
      const { session } = fixture(initial, { status }, {}, login);
      await session.connect();
      await session.search(query, true);
      await session.connect();
      expect(session.get().repeatMode).toBeUndefined();
    },
  );

  it('drops a pending item search if the replacement add-in only supports files', async () => {
    const { session } = fixture(
      initial,
      { status: 'unavailable' },
      {},
      { ...login, detailVersion: undefined },
    );
    await session.connect();
    await session.switchMode('items');
    await session.search(query, true);
    await session.connect();
    await session.repeatLookup();
    expect(session.get().repeatMode).toBeUndefined();
    expect(session.get().mode).toBe('files');
  });

  it('clears terms on disconnect even after losing the connection', async () => {
    const { session } = fixture(initial, { status: 'closed' }, {}, login);
    await session.connect();
    await session.search(query, true);
    await session.disconnect();
    await session.connect();
    expect(session.get().repeatMode).toBeUndefined();
  });

  it('never repeats a term on a failed preflight or shows private replies', async () => {
    const { session, requests } = fixture(
      initial,
      { status: 'ready', session: first, files: [], more: 'e'.repeat(32) },
      { status: 'closed' },
      {},
      login,
      { status: 'restricted' },
    );
    await session.connect();
    await session.search(query, true);
    await session.more();
    await session.connect();
    expect(session.get().repeatMode).toBe('files');
    expect(session.get().more).toBe(false);
    await session.repeatLookup();
    expect(session.get().status).toBe('restricted');
    expect(requests().filter((packet) => packet.action === 'search')).toHaveLength(1);
    expect(JSON.stringify(session.get())).not.toMatch(/Tester|restricted term|Training/);
  });

  it('does not replace a newer search while checking a repeat', async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const { session, requests } = fixture(initial, { status: 'closed' }, {}, login, pending, {
      ...ready,
      files: [],
    });
    await session.connect();
    await session.search(query, true);
    await session.connect();
    const replay = session.repeatLookup();
    await Promise.resolve();
    const newer = session.search('different', true);
    finish(ready);
    await Promise.all([replay, newer]);
    expect(requests().at(-1)).toEqual({ action: 'search', session: second, text: 'different' });
    expect(session.get().query).toBe('different');
  });

  it('discards unsent typing and an offer dismissed after a transport failure', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(login);
    const session = new VaultBrowserSession(read);
    await session.connect();
    await session.search(query, true);
    await session.connect();
    expect(session.get().repeatMode).toBe('files');
    session.dismissLookup();
    await session.repeatLookup();
    expect(read).toHaveBeenCalledTimes(4);
    session.search('draft');
    await session.disconnect();
    expect(session.get().query).toBe('');
  });
});
