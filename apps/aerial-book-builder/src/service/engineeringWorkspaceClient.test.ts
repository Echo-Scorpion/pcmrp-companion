import { beforeEach, expect, it, vi } from 'vitest';
import { changeEngineeringWorkspace, readEngineeringWorkspace } from './client';
import {
  BomCatalogUnavailable,
  changeBomWorkspace,
  readBomWorkspace,
} from './engineeringWorkspaceClient';

vi.mock('./client', () => ({
  changeEngineeringWorkspace: vi.fn(),
  readEngineeringWorkspace: vi.fn(),
}));

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const request = new Request('https://fixture.invalid/engineering/bom/workspace');
const signal = new AbortController().signal;

beforeEach(() => vi.resetAllMocks());

it('keeps unsupported date and trace requests read-only and asks for individual review on older helpers', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  const read = vi.mocked(readEngineeringWorkspace);
  read.mockResolvedValue({
    request,
    response: new Response(null, { status: 400 }),
    error: { error: 'invalid' },
    data: undefined,
  });
  const identity = { parent_part_number: 'FRAME', source_revision: 'B' };
  for (const query of [
    { ...identity, action: 'build_date', as_of: '2026-12-25' },
    {
      ...identity,
      action: 'component_blockers',
      expected_revision: 3,
      source_fingerprint: 'a'.repeat(64),
    },
  ] as const) {
    await expect(readBomWorkspace(authority, query, signal)).rejects.toThrow(/individually/);
  }
  expect(read).toHaveBeenCalledTimes(2);
  expect(authority.onAccessLost).not.toHaveBeenCalled();
  expect(changeEngineeringWorkspace).not.toHaveBeenCalled();
});

it('identifies ambiguous native group membership and requires a fresh review', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  const send = vi.mocked(changeEngineeringWorkspace);
  send.mockResolvedValue({
    request,
    response: new Response(null, { status: 409 }),
    error: { error: 'bom_native_group_ambiguous' },
    data: undefined,
  });
  for (const action of ['approve', 'release'] as const) {
    const command = {
      action,
      parent_part_number: 'A1',
      source_revision: 'B',
      expected_revision: 4,
      source_fingerprint: '9'.repeat(64),
      reason: 'Checked group',
      serial_scope: '',
      effective_date: '2026-12-07',
    };
    await expect(changeBomWorkspace(authority, command, signal)).rejects.toMatchObject({
      kind: 'stale',
      message: expect.stringContaining('which group the new component belongs to before approval'),
    });
  }
  expect(authority.onAccessLost).not.toHaveBeenCalled();
});

it('keeps the direct release identity through uncertain native results until the approved parent is confirmed', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  const command = {
    action: 'release',
    parent_part_number: 'A1',
    source_revision: 'B',
    expected_revision: 4,
    source_fingerprint: '9'.repeat(64),
    reason: 'Release approved revision 4',
    serial_scope: '',
    effective_date: '2026-12-07',
  } as const;
  const send = vi.mocked(changeEngineeringWorkspace);
  const response = (
    status: string,
    parent = 'A1',
    revision = 4,
    operation_id = '12345678-aaaa-4abc-8123-123456789abc',
  ) => ({
    request,
    response: new Response(),
    error: undefined,
    data: {
      contract: 'companion-v1' as const,
      context,
      result: { action: 'release', status, parents: [parent], revision, operation_id },
    },
  });
  send
    .mockRejectedValueOnce(new Error('lost response'))
    .mockResolvedValueOnce(response('not_confirmed'))
    .mockResolvedValueOnce(response('retryable'))
    .mockResolvedValueOnce(response('readback_mismatch'))
    .mockResolvedValueOnce(response('verified', 'OTHER'))
    .mockResolvedValueOnce(response('verified', 'A1', 5))
    .mockResolvedValueOnce(response('verified', 'A1', 4, '99999999-aaaa-4abc-8123-123456789abc'))
    .mockResolvedValue(response('verified'));
  await expect(changeBomWorkspace(authority, command, signal)).rejects.toThrow('lost response');
  for (let n = 0; n < 3; n++) await changeBomWorkspace(authority, command, signal);
  for (let n = 0; n < 3; n++)
    await expect(changeBomWorkspace(authority, command, signal)).rejects.toThrow(
      'different release operation or revision',
    );
  await changeBomWorkspace(authority, command, signal);
  const keys = send.mock.calls.map(([value]) => value.headers['X-PCMRP-Command-Id']);
  expect(new Set(keys).size).toBe(1);
  await changeBomWorkspace(authority, command, signal);
  expect(send.mock.lastCall?.[0].headers['X-PCMRP-Command-Id']).not.toBe(keys[0]);
});

it('replays an uncertain write with its original command id and distinguishes a later intentional change', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  const command = {
    action: 'request_part',
    part_number: 'NEW',
    reason: 'Serial-specific variant',
  } as const;
  const send = vi.mocked(changeEngineeringWorkspace);
  send.mockRejectedValueOnce(new Error('disconnected'));
  send.mockResolvedValue({
    request,
    response: new Response(),
    error: undefined,
    data: {
      contract: 'companion-v1',
      context,
      result: { action: 'request_part', status: 'requested', parents: ['NEW'] },
    },
  });
  await expect(changeBomWorkspace(authority, command, signal)).rejects.toThrow('disconnected');
  await changeBomWorkspace(authority, command, signal);
  await changeBomWorkspace(authority, command, signal);
  const keys = send.mock.calls.map(([options]) => options.headers['X-PCMRP-Command-Id']);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[1]);
});

it('keeps read access when a privileged release-file request is denied', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  vi.mocked(readEngineeringWorkspace).mockResolvedValue({
    request,
    response: new Response(null, { status: 403 }),
    data: undefined,
    error: { error: 'forbidden' },
  });
  await expect(
    readBomWorkspace(
      authority,
      {
        action: 'release_file',
        parent_part_number: 'X',
        source_revision: 'A',
        source_fingerprint: '0'.repeat(64),
        expected_revision: 1,
      },
      signal,
    ),
  ).rejects.toThrow('permission');
  expect(authority.onAccessLost).not.toHaveBeenCalled();
  await expect(readBomWorkspace(authority, { action: 'discover' }, signal)).rejects.toThrow(
    'Reconnect',
  );
  expect(authority.onAccessLost).toHaveBeenCalledOnce();
});

it('identifies the older shared discover response without changing other operations', async () => {
  const authority = { context, onAccessLost: vi.fn() };
  vi.mocked(readEngineeringWorkspace).mockResolvedValue({
    request,
    response: new Response(null, { status: 400 }),
    error: { error: 'invalid' },
    data: undefined,
  });
  await expect(readBomWorkspace(authority, { action: 'discover' }, signal)).rejects.toBeInstanceOf(
    BomCatalogUnavailable,
  );
  await expect(
    readBomWorkspace(
      authority,
      { action: 'history', parent_part_number: 'A1', source_revision: '' },
      signal,
    ),
  ).rejects.not.toBeInstanceOf(BomCatalogUnavailable);
});
