import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import {
  confirmProcedureAccess,
  permitsConnection,
  reviewConnections,
  revokeConnection,
  runConnection,
  validLocator,
} from './agentClient';
import type { AgentAnswer, AgentReview, UserAccessResponse } from './generated/types.gen';
import type { InventorySessionState } from './inventorySession';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const another = { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' };
const connection_id = '22222222-2222-4222-8222-222222222222';
const request_id = '33333333-3333-4333-8333-333333333333';
const locator = '3141-123456abcdef';
const contract = 'companion-v1' as const;
const access: UserAccessResponse = {
  context,
  contract,
  role: 'Operator',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
  },
  systems: { revision: '4', enabled: ['agent-api'], supervised: [] },
};
const review: AgentReview = {
  contract,
  context,
  access_revision: '3',
  revision: '0',
  system_revision: '2',
  connections: [],
  more_connections: false,
  recent: [],
};
const answer: AgentAnswer = {
  quantity_basis: 'inventory units',
  source: {
    generation_id: 'a'.repeat(64),
    policy_revision: '5',
    business_date: '2026-10-08',
    last_load: null,
    is_stale: true,
    offline: false,
  },
  records: {
    tool: 'find_inventory',
    screen: 'Inventory',
    items: [
      {
        part_number: 'COMP-WIRE',
        description: 'Cable',
        part_type: 'Stock',
        stock_unit: 'FT',
        on_hand: 2.5,
      },
      {
        part_number: 'COMP-OTHER',
        description: null,
        part_type: 'Stock',
        stock_unit: null,
        on_hand: 1,
      },
    ],
    total: 2,
    truncated: false,
  },
};
const query = { tool: 'find_inventory', query: 'COMP' };
const receipt = {
  contract,
  context,
  connection_id,
  revision: '1',
  expires_at: '2030-01-01T00:00:00Z',
};

function reply(data: unknown, status = 200) {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    bodyBase64: btoa(JSON.stringify(data)),
  };
}

function scenario(requested: Record<string, unknown> = query) {
  const state: InventorySessionState = {
    access,
    online: true,
    blocked: false,
    windowStart: 0,
    view: null,
    query: {},
    loading: false,
    loadingMore: false,
    lastRead: 'connected',
    message: '',
  };
  const source = {
    context,
    role: access.role,
    policy_revision: answer.source.policy_revision,
    generation_id: answer.source.generation_id,
    freshness: { last_load: null, is_stale: true, offline: false },
  };
  const controller = new AbortController();
  const listing = vi.fn(() => reply(review));
  const read = vi.fn(() => reply({ contract, context, request_id, answer }));
  const approval = vi.fn(() => reply(receipt));
  const stopReply = vi.fn(() => reply({ ...receipt, revision: '2', expires_at: null }));
  const local: Record<string, unknown>[] = [];
  const requests: Record<string, unknown>[] = [];
  vi.mocked(sidecarCall).mockImplementation(async (method, params = {}) => {
    if (method === 'service.http') {
      requests.push(params);
      switch (params.path) {
        case '/agent-tools/connections':
          return listing();
        case '/agent-tools/connect':
          return approval();
        case '/agent-tools/read':
          return read();
        case '/agent-tools/revoke':
          return stopReply();
      }
    }
    if (method !== 'service.agent') throw new Error('Unexpected route');
    local.push(params);
    switch (params.action) {
      case 'available':
        return true;
      case 'open':
      case 'close':
        return;
      case 'next': {
        if (local.filter((item) => item.action === 'next').length > 1)
          throw new Error('Unexpected repeat');
        return { request_id, query: requested };
      }
      case 'reply':
        return;
    }
    throw new Error('Unexpected operation');
  });
  const options: Parameters<typeof runConnection>[0] = {
    session: { getSnapshot: () => state, getSource: () => source },
    access,
    review,
    locator,
    scopes: ['find_inventory'],
    signal: controller.signal,
    onReady: vi.fn(),
    onAnswer: vi.fn(() => controller.abort()),
  };
  return {
    state,
    source,
    local,
    requests,
    controller,
    read,
    approval,
    listing,
    stopReply,
    options,
  };
}

it('allows only one bounded local process code', () => {
  expect(validLocator(locator)).toBe(true);
  for (const value of [
    '0-123456abcdef',
    '01-123456abcdef',
    '4294967296-123456abcdef',
    './path',
    'host:1337',
    '123-012345abcdef/',
  ]) {
    expect(validLocator(value)).toBe(false);
  }
});

it.each(['lost', 'unavailable', 'another employee', 'another target', 'invalid receipt'] as const)(
  'retries only the original revocation when its result is %s',
  async (cause) => {
    const { stopReply, requests } = scenario();
    const confirmed = { ...receipt, revision: '2', expires_at: null };
    stopReply.mockImplementationOnce(() => {
      if (cause === 'lost') throw new Error('IPC closed after commit');
      if (cause === 'unavailable') return reply({ error: 'unavailable' }, 503);
      if (cause === 'another employee') return reply({ ...confirmed, context: another });
      if (cause === 'another target') return reply({ ...confirmed, connection_id: request_id });
      return reply(receipt);
    });
    await expect(revokeConnection(context, connection_id)).rejects.toThrow();
    expect(stopReply).toHaveBeenCalledTimes(1);
    // A supervisor's other target and another employee must each get an independent ID.
    stopReply.mockReturnValueOnce(reply({ ...confirmed, connection_id: request_id }));
    expect(await revokeConnection(context, request_id)).toBe(true);
    stopReply.mockReturnValueOnce(reply({ ...confirmed, context: another }));
    expect(await revokeConnection(another, connection_id)).toBe(true);
    expect(
      await revokeConnection(
        { actor_sid: context.actor_sid, instance_id: context.instance_id },
        connection_id,
      ),
    ).toBe(true);
    expect(requests[0]).toEqual(requests[3]);
    expect(JSON.parse(String(requests[0].body))).toEqual({
      expected_context: context,
      connection_id,
    });
    expect(new Set(requests.map((item) => item.commandId)).size).toBe(3);
    expect(await revokeConnection(context, connection_id)).toBe(true);
    expect(requests[4].commandId).not.toBe(requests[0].commandId);
  },
);

it('returns an explicit refusal without automatically changing or resending the target', async () => {
  const { stopReply, requests } = scenario();
  stopReply.mockReturnValueOnce(reply({ error: 'forbidden' }, 403));
  expect(await revokeConnection(context, connection_id)).toBe(false);
  expect(requests).toHaveLength(1);
  expect(JSON.parse(String(requests[0].body))).toEqual({
    expected_context: context,
    connection_id,
  });
});

it('keeps the approved tool selection while disconnecting and exposes the exact uncertain stop for retry', async () => {
  const { approval, stopReply, options, requests, local } = scenario();
  const onUnconfirmedStop = vi.fn();
  approval.mockImplementationOnce(() => {
    options.scopes.push('part_details');
    return reply(receipt);
  });
  stopReply.mockImplementationOnce(() => {
    throw new Error('Lost reply');
  });
  await expect(runConnection({ ...options, onUnconfirmedStop })).rejects.toThrow(
    'Revocation unconfirmed',
  );
  expect(local.find((call) => call.action === 'open')?.scopes).toEqual(['find_inventory']);
  expect(onUnconfirmedStop).toHaveBeenCalledTimes(1);
  const target = onUnconfirmedStop.mock.calls[0][0];
  expect(target).toMatchObject({
    connection_id,
    scopes: ['find_inventory'],
    expires_at: receipt.expires_at,
  });
  expect(stopReply).toHaveBeenCalledTimes(1);
  expect(await revokeConnection(context, target.connection_id)).toBe(true);
  expect(requests[2]).toEqual(requests[3]);
  expect(local.filter((call) => call.action === 'close')).toHaveLength(1);
  expect(local.filter((call) => call.action === 'reply')).toHaveLength(1);
});

it('binds an uncertain approval to the original process, exact scopes and preconditions', async () => {
  const { approval, options, requests, local } = scenario();
  for (const attempt of [
    options,
    { ...options, scopes: [...options.scopes, 'part_details' as const] },
    { ...options, locator: '3142-123456abcdef' },
    { ...options, review: { ...review, revision: '1' } },
  ]) {
    approval.mockImplementationOnce(() => {
      throw new Error('Lost reply');
    });
    await expect(runConnection(attempt)).rejects.toThrow();
  }
  expect(local).toHaveLength(0);
  expect(new Set(requests.map((item) => item.commandId)).size).toBe(4);
  await runConnection(options);
  expect(requests[4]).toEqual(requests[0]);
  expect(JSON.stringify(requests)).not.toContain(locator);
  expect(local.filter((call) => call.action === 'open')).toHaveLength(1);
});

it.each([
  { ...answer, quantity_basis: undefined },
  { ...answer, quantity_basis: 'boxes' },
  { ...answer, source: { observed_at: '2026-12-25T11:00:00Z' } },
])('does not forward inventory when the answer lacks a valid unit or source', async (invalid) => {
  const run = scenario();
  run.read.mockImplementationOnce(() => reply({ contract, context, request_id, answer: invalid }));
  await expect(runConnection(run.options)).rejects.toThrow();
  expect(run.options.onAnswer).not.toHaveBeenCalled();
  expect(
    run.local.some(
      (call) => call.action === 'reply' && (call.reply as { answer?: unknown } | undefined)?.answer,
    ),
  ).toBe(false);
});

it('reports a scoped, live Skills check independently of inventory planning dates', async () => {
  const run = scenario({ tool: 'skills_coverage', skill_id: 'GAP' });
  const systems = {
    revision: '4',
    enabled: ['agent-api', 'skills'],
    supervised: ['skills'],
  } as NonNullable<UserAccessResponse['systems']>;
  run.options.access = { ...access, systems };
  run.state.access = run.options.access;
  run.options.scopes = ['skills_coverage'];
  const shop = {
    source: { observed_at: '2026-12-25T11:00:00Z' },
    records: {
      tool: 'skills_coverage',
      screen: 'Skills',
      skill_id: 'GAP',
      targets: 8,
      current: 5,
      gaps: 3,
    },
  };
  run.read.mockImplementationOnce(() => reply({ contract, context, request_id, answer: shop }));
  await runConnection(run.options);
  expect(run.options.onAnswer).toHaveBeenCalledWith(shop);
  expect(run.local.find((v) => v.action === 'reply')?.reply).toEqual({
    request_id,
    answer: shop,
    error: null,
  });
  expect(JSON.stringify(run.local)).not.toContain(context.actor_sid);
});
it('refuses more than four approved operations or a shop scope missing its current role', async () => {
  const { options, local } = scenario();
  for (const scopes of [
    [
      'find_inventory',
      'part_details',
      'explain_demand',
      'work_order_components',
      'find_procedures',
    ],
    ['skills_coverage'],
    ['kanban_card'],
    ['procedure_steps'],
  ] as const) {
    await expect(runConnection({ ...options, scopes: [...scopes] })).rejects.toThrow();
  }
  expect(local).toEqual([]);
});

it('uses the generated enrolled client and sends only the answer on the local pipe', async () => {
  const { options, local, requests } = scenario();
  expect(await reviewConnections(context, false, options.signal)).toEqual(review);
  await runConnection(options);
  expect(requests.map((item) => item.path)).toEqual([
    '/agent-tools/connections',
    '/agent-tools/connect',
    '/agent-tools/read',
    '/agent-tools/revoke',
  ]);
  expect(requests.every((item) => item.method === 'POST' && item.contract === contract)).toBe(true);
  expect(requests.map((item) => Boolean(item.commandId))).toEqual([false, true, false, true]);
  expect(JSON.parse(String(requests[1].body))).toEqual({
    expected_context: context,
    expected_revision: '0',
    expected_system_revision: '2',
    expected_access_revision: '3',
    scopes: ['find_inventory'],
  });
  expect(JSON.parse(String(requests[2].body))).toEqual({
    expected_context: context,
    connection_id,
    request_id,
    query,
  });
  expect(JSON.stringify(requests)).not.toContain(locator);
  expect(local.map((item) => item.action)).toEqual(['available', 'open', 'next', 'reply', 'close']);
  expect(local[3].reply).toEqual({ request_id, answer, error: null });
  expect(JSON.stringify(local)).not.toContain(context.actor_sid);
  expect(options.onAnswer).toHaveBeenCalledWith(answer);
});

it('requires current pilot access even for administrators, with no stale context fallback', async () => {
  const { options, state } = scenario();
  expect(permitsConnection(options.session, access)).toBe(true);
  expect(permitsConnection(options.session, null)).toBe(false);
  expect(permitsConnection(options.session, { ...access, context: another })).toBe(false);
  state.access = {
    ...access,
    role: 'Administrator',
    systems: { enabled: [], supervised: [], revision: '5' },
  };
  expect(permitsConnection(options.session, state.access)).toBe(false);
  await expect(runConnection(options)).rejects.toThrow();
  expect(sidecarCall).not.toHaveBeenCalled();
});

it('uses only the last ID to reach approval 21 and never changes the review scope', async () => {
  const { options, listing, requests } = scenario();
  const rows = Array.from({ length: 21 }, (_, index) => ({
    employee: 'Employee ' + (index + 1),
    connection_id: crypto.randomUUID(),
    expires_at: receipt.expires_at,
    scopes: ['find_inventory'],
  }));
  listing.mockReturnValueOnce(
    reply({ ...review, connections: rows.slice(0, 20), more_connections: true }),
  );
  listing.mockReturnValueOnce(reply({ ...review, connections: rows.slice(20) }));
  const first = await reviewConnections(context, true, options.signal);
  expect(first.more_connections).toBe(true);
  const anchor = first.connections[19].connection_id;
  const next = await reviewConnections(context, true, options.signal, anchor);
  expect(next.connections).toEqual([rows[20]]);
  expect(next.more_connections).toBe(false);
  expect(requests.map((item) => JSON.parse(String(item.body)))).toEqual([
    { expected_context: context, team: true },
    { expected_context: context, team: true, after_connection_id: rows[19].connection_id },
  ]);
  await expect(reviewConnections(context, false, options.signal, anchor)).rejects.toThrow();
  await expect(reviewConnections(context, true, options.signal, 'invalid')).rejects.toThrow();
  expect(listing).toHaveBeenCalledTimes(2);
  listing.mockReturnValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(reviewConnections(context, true, options.signal, anchor)).rejects.toThrow();
  expect(listing).toHaveBeenCalledTimes(3);
});

it('rejects an unexpected repeated page or a team response to a personal review', async () => {
  const { options, listing } = scenario();
  const target = {
    employee: 'Operator',
    connection_id,
    scopes: ['find_inventory'],
    expires_at: receipt.expires_at,
  };
  listing.mockReturnValueOnce(reply({ ...review, connections: [target] }));
  await expect(reviewConnections(context, true, options.signal, connection_id)).rejects.toThrow();
  listing.mockReturnValueOnce(
    reply({ ...review, connections: [target, { ...target, connection_id: request_id }] }),
  );
  await expect(reviewConnections(context, false, options.signal)).rejects.toThrow();
  listing.mockReturnValueOnce(reply({ ...review, connections: [target], more_connections: true }));
  await expect(reviewConnections(context, true, options.signal)).rejects.toThrow();
});

it.each(['lost', 'changed', 'wrong-reply', 'stopped'] as const)(
  'withholds an in-flight answer on %s and revokes the exact grant',
  async (cause) => {
    const { options, state, read, controller, requests, local } = scenario();
    read.mockImplementationOnce(() => {
      if (cause === 'lost') state.access = null;
      if (cause === 'stopped') controller.abort();
      return reply({
        contract,
        context: cause === 'changed' ? another : context,
        request_id: cause === 'wrong-reply' ? connection_id : request_id,
        answer,
      });
    });
    if (cause === 'stopped') await runConnection(options);
    else await expect(runConnection(options)).rejects.toThrow();
    expect(local.some((item) => item.action === 'reply')).toBe(false);
    expect(options.onAnswer).not.toHaveBeenCalled();
    expect(requests.at(-1)?.path).toBe('/agent-tools/revoke');
    expect(JSON.parse(String(requests.at(-1)?.body))).toEqual({
      expected_context: context,
      connection_id,
    });
  },
);

it('closes and revokes a grant returned after the page was left, without opening the pipe', async () => {
  const { options, controller, approval, local, requests } = scenario();
  approval.mockImplementationOnce(() => {
    controller.abort();
    return reply(receipt);
  });
  await runConnection(options);
  expect(local.map((item) => item.action)).toEqual(['close']);
  expect(requests.map((item) => item.path)).toEqual([
    '/agent-tools/connect',
    '/agent-tools/revoke',
  ]);
});

it('does not replay a denied read or disclose the service error envelope', async () => {
  const { options, read, local } = scenario();
  read.mockReturnValueOnce(reply({ error: 'forbidden', detail: 'private' }, 403));
  await expect(runConnection(options)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
  expect(local.find((item) => item.action === 'reply')?.reply).toEqual({
    request_id,
    answer: null,
    error: 'denied',
  });
  expect(JSON.stringify(local)).not.toContain('private');
});

it('withholds records from a different source selection', async () => {
  const { options, source, local } = scenario();
  source.generation_id = 'b'.repeat(64);
  await expect(runConnection(options)).rejects.toThrow();
  expect(local.find((item) => item.action === 'reply')?.reply).toEqual({
    request_id,
    answer: null,
    error: 'changed',
  });
  expect(options.onAnswer).not.toHaveBeenCalled();
});

it('needs both the submitted and the current supervision grant for a Skills read', async () => {
  for (const submitted of [true, false])
    for (const current of [true, false])
      for (const keep of [true, false]) {
        const run = scenario({ tool: 'skills_coverage', skill_id: 'CLAMP' });
        const grant = (allowed: boolean): UserAccessResponse => ({
          ...access,
          systems: {
            revision: '4',
            enabled: ['agent-api', 'skills'],
            supervised: allowed ? ['skills'] : [],
          },
        });
        run.options.access = grant(submitted);
        run.state.access = grant(current);
        run.options.scopes = ['skills_coverage'];
        run.read.mockImplementationOnce(() => {
          run.state.access = grant(keep);
          return reply({
            contract,
            context,
            request_id,
            answer: {
              source: { observed_at: '2026-12-26T11:01:00.123456+00:00' },
              records: {
                tool: 'skills_coverage',
                screen: 'Skills',
                skill_id: 'CLAMP',
                targets: 2,
                current: 1,
                gaps: 1,
              },
            },
          });
        });
        if (submitted && current && keep) await runConnection(run.options);
        else await expect(runConnection(run.options)).rejects.toThrow('Access changed');
        expect(run.approval).toHaveBeenCalledTimes(Number(submitted && current));
        expect(run.read).toHaveBeenCalledTimes(Number(submitted && current));
        expect(run.stopReply).toHaveBeenCalledTimes(Number(submitted && current));
        expect(run.options.onAnswer).toHaveBeenCalledTimes(Number(submitted && current && keep));
        expect(run.local.some((item) => item.action === 'reply')).toBe(
          submitted && current && keep,
        );
      }
});

it('accepts exactly one appropriate source for each inventory or live shop reply', async () => {
  const observed_at = '2026-12-25T11:00:00Z';
  const skills = { tool: 'skills_coverage', skill_id: 'GAP' } as const;
  const permitted: UserAccessResponse = {
    ...access,
    systems: { revision: '4', enabled: ['agent-api', 'skills'], supervised: ['skills'] },
  };
  for (const shop of [false, true]) {
    for (const snapshot of [false, true]) {
      for (const observation of [
        undefined,
        observed_at,
        '2026-12-25',
        '2026-12-25T11:00:00',
        '2026-02-30T11:00:00Z',
        'not a date',
      ]) {
        for (const basis of [undefined, 'inventory units']) {
          const run = scenario(shop ? skills : query);
          run.options.access = permitted;
          run.state.access = permitted;
          run.options.scopes = [shop ? 'skills_coverage' : 'find_inventory'];
          const result = {
            source: {
              ...(snapshot ? answer.source : {}),
              ...(observation === undefined ? {} : { observed_at: observation }),
            },
            ...(basis ? { quantity_basis: basis } : {}),
            records: shop
              ? { ...skills, screen: 'Skills', targets: 3, current: 2, gaps: 1 }
              : answer.records,
          };
          run.read.mockReturnValueOnce(reply({ contract, context, request_id, answer: result }));
          const accepted = shop
            ? !snapshot && observation === observed_at && basis === undefined
            : snapshot && observation === undefined && basis === 'inventory units';
          if (accepted) {
            await runConnection(run.options);
            expect(run.options.onAnswer).toHaveBeenCalledWith(result);
            expect(run.local.find((row) => row.action === 'reply')?.reply).toEqual({
              request_id,
              answer: result,
              error: null,
            });
          } else {
            await expect(runConnection(run.options)).rejects.toThrow('Unexpected answer source');
            expect(run.options.onAnswer).not.toHaveBeenCalled();
            expect(run.local.some((row) => row.action === 'reply')).toBe(false);
          }
          expect(run.stopReply).toHaveBeenCalledOnce();
          expect(run.local.filter((row) => row.action === 'close')).toHaveLength(1);
        }
      }
    }
  }
});

it('keeps each outstanding revocation stable across every three-outcome retry trace', async () => {
  const { stopReply, requests } = scenario();
  const used = new Set<unknown>();
  const outcomes = ['unconfirmed', 'confirmed', 'refused'] as const;
  for (const first of outcomes)
    for (const second of outcomes)
      for (const third of outcomes) {
        const pending = new Map<string, unknown>();
        const act = async (
          employee: typeof context,
          target: string,
          outcome: (typeof outcomes)[number],
        ) => {
          const key = JSON.stringify({ expected_context: employee, connection_id: target });
          const before = requests.length;
          if (outcome === 'unconfirmed') {
            stopReply.mockReturnValueOnce(reply({ error: 'unavailable' }, 503));
            await expect(revokeConnection(employee, target)).rejects.toThrow();
          } else {
            stopReply.mockReturnValueOnce(
              outcome === 'confirmed'
                ? reply({
                    ...receipt,
                    context: employee,
                    revision: '2',
                    connection_id: target,
                    expires_at: null,
                  })
                : reply({ error: 'forbidden' }, 403),
            );
            expect(await revokeConnection(employee, target)).toBe(outcome === 'confirmed');
          }
          expect(requests).toHaveLength(before + 1);
          const command = requests[before];
          expect(command.path).toBe('/agent-tools/revoke');
          expect(JSON.parse(String(command.body))).toEqual(JSON.parse(key));
          expect(command.commandId).toBeTruthy();
          if (pending.has(key)) expect(command).toEqual(pending.get(key));
          else expect(used.has(command.commandId)).toBe(false);
          used.add(command.commandId);
          if (outcome === 'unconfirmed') pending.set(key, command);
          else pending.delete(key);
        };
        await act(context, connection_id, first);
        await act(another, connection_id, 'unconfirmed');
        await act(context, connection_id, second);
        await act(context, request_id, 'confirmed');
        await act(context, connection_id, third);
        await act(another, connection_id, 'confirmed');
        await act(context, connection_id, 'confirmed');
        expect(pending.size).toBe(0);
      }
});

it('preserves exact page boundaries through every team size from zero through sixty one', async () => {
  const { listing, requests, options } = scenario();
  const rows = Array.from({ length: 61 }, (_, n) => ({
    employee: 'Employee ' + n,
    connection_id: 'abcdef12-0000-4000-8000-' + String(n + 1).padStart(12, '0'),
    scopes: ['find_inventory'],
    expires_at: receipt.expires_at,
  }));
  for (let count = 0; count <= rows.length; count++) {
    const seen: string[] = [];
    let anchor: string | undefined;
    for (let start = 0; start < Math.max(1, count); start += 20) {
      const page = rows.slice(start, Math.min(start + 20, count));
      listing.mockReturnValueOnce(
        reply({ ...review, connections: page, more_connections: start + 20 < count }),
      );
      const actual = await reviewConnections(context, true, options.signal, anchor);
      expect(JSON.parse(String(requests.at(-1)?.body))).toEqual({
        expected_context: context,
        team: true,
        ...(start ? { after_connection_id: rows[start - 1].connection_id } : {}),
      });
      expect(actual.more_connections).toBe(start + 20 < count);
      seen.push(...actual.connections.map((c) => c.employee));
      expect(seen).toEqual(rows.slice(0, Math.min(start + 20, count)).map((c) => c.employee));
      anchor = actual.connections.at(-1)?.connection_id;
    }
    expect(seen).toHaveLength(count);
  }
  for (const team of [true, false])
    for (const count of [0, 1, 2, 19, 20, 21])
      for (const more of [false, true]) {
        listing.mockReturnValueOnce(
          reply({ ...review, connections: rows.slice(0, count), more_connections: more }),
        );
        const request = reviewConnections(context, team, options.signal);
        if ((team && count <= 20 && (!more || count === 20)) || (!team && count <= 1 && !more)) {
          expect((await request).connections).toHaveLength(count);
        } else await expect(request).rejects.toThrow('Review unavailable');
      }
});

function procedureConsent() {
  const run = scenario();
  const employee: UserAccessResponse = {
    ...access,
    instruction_visibility: 'scope-one',
    systems: { revision: '4', enabled: ['agent-api', 'procedures'], supervised: [] },
  };
  run.options.access = employee;
  run.state.access = employee;
  run.options.scopes = ['procedure_steps', 'find_procedures'];
  const approved = { ...receipt, expires_at: new Date(Date.now() + 300_000).toISOString() };
  const grant: AgentReview['connections'][number] = {
    employee: 'Jamie',
    connection_id,
    expires_at: approved.expires_at,
    scopes: ['find_procedures', 'procedure_steps'],
  };
  const current = { ...review, revision: '1', connections: [grant] };
  return { ...run, employee, approved, grant, current };
}

it('checks only the current personal approval before opening an answer', async () => {
  const { options, approved, grant, current, listing, requests } = procedureConsent();
  listing.mockReturnValueOnce(reply(current));
  await expect(confirmProcedureAccess(options, approved, 'procedure_steps')).resolves.toBe(true);
  expect(requests).toHaveLength(1);
  expect(requests[0].path).toBe('/agent-tools/connections');
  expect(JSON.parse(String(requests[0].body))).toEqual({ expected_context: context, team: false });
  for (const change of [
    { revision: '2' },
    { access_revision: '4' },
    { system_revision: '3' },
    { connections: [] },
    { connections: [{ ...grant, connection_id: request_id }] },
    { connections: [{ ...grant, expires_at: new Date(Date.now() + 10_000).toISOString() }] },
    { connections: [{ ...grant, scopes: ['procedure_steps'] }] },
    { connections: [{ ...grant, scopes: ['procedure_steps', 'procedure_steps'] }] },
  ]) {
    listing.mockReturnValueOnce(reply({ ...current, ...change }));
    await expect(confirmProcedureAccess(options, approved, 'procedure_steps')).resolves.toBe(false);
  }
});

it('rejects expired, unrelated and unapproved links without contacting the service', async () => {
  const { options, approved } = procedureConsent();
  const expired = { ...approved, expires_at: new Date(Date.now() - 1_000).toISOString() };
  await expect(confirmProcedureAccess(options, expired, 'find_procedures')).resolves.toBe(false);
  await expect(
    confirmProcedureAccess(options, { ...approved, context: another }, 'find_procedures'),
  ).resolves.toBe(false);
  options.scopes = ['procedure_steps'];
  await expect(confirmProcedureAccess(options, approved, 'find_procedures')).resolves.toBe(false);
  expect(sidecarCall).not.toHaveBeenCalled();
});

it.each(['visibility', 'employee', 'scope', 'offline', 'cancellation'] as const)(
  'ignores a valid personal approval when %s changes before the reply',
  async (cause) => {
    const { options, employee, approved, current, listing, state, controller } = procedureConsent();
    listing.mockImplementationOnce(() => {
      if (cause === 'visibility')
        state.access = { ...employee, instruction_visibility: 'scope-two' };
      if (cause === 'employee') state.access = { ...employee, context: another };
      if (cause === 'scope') state.access = access;
      if (cause === 'offline') state.online = false;
      if (cause === 'cancellation') controller.abort();
      return reply(current);
    });
    await expect(confirmProcedureAccess(options, approved, 'find_procedures')).rejects.toThrow();
    expect(listing).toHaveBeenCalledTimes(1);
  },
);

it('invalidates the link before starting revocation when the native pipe fails', async () => {
  const { options, stopReply } = scenario();
  const order: string[] = [];
  // Leaving the signal live makes the second native next call fail in the fixture.
  options.onAnswer = () => {
    order.push('answer');
  };
  options.onUnavailable = () => {
    order.push('clear');
  };
  stopReply.mockImplementationOnce(() => {
    order.push('revoke');
    return reply({ ...receipt, revision: '2', expires_at: null });
  });
  await expect(runConnection(options)).rejects.toThrow();
  expect(order).toEqual(['answer', 'clear', 'revoke']);
});
