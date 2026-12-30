import { beforeEach, expect, it, vi } from 'vitest';
import { changeEngineeringWorkspace, readEngineeringWorkspace } from './client';
import { awaitingCopyResult, changeBomWorkspace } from './engineeringWorkspaceClient';
import type {
  BomCommandReceipt,
  CopyDelivery,
  CopyDetail,
  DeliverCopy,
  EcnQueueItem,
} from './generated/types.gen';
import {
  applyCopyDecision,
  confirmPracticeReceipt,
  matchesCopyRow,
  practiceCommand,
} from './assemblyCopyPractice';

vi.mock('./client', () => ({
  changeEngineeringWorkspace: vi.fn(),
  readEngineeringWorkspace: vi.fn(),
}));

beforeEach(() => vi.resetAllMocks());
const authority = {
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  onAccessLost: vi.fn(),
};
const signal = new AbortController().signal;
const request = new Request('https://fixture.invalid/engineering/bom/command');

const command: DeliverCopy = {
  action: 'release_copy',
  expected_revision: 2,
  expected_attempt: 0,
  content_hash: 'a'.repeat(64),
  proposal_id: 'eeeeeeee-7777-4777-8777-777777777777',
  submission_id: 'eeeeeeee-8888-4888-8888-888888888888',
  target_id: 'eeeeeeee-9999-4999-8999-999999999999',
};
const parents = ['LEFT', 'RIGHT', 'ROOT'];
const receipt: BomCommandReceipt = {
  action: command.action,
  proposal_id: command.proposal_id,
  revision: command.expected_revision,
  parents,
  operation_id: 'eeeeeeee-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  status: 'verified',
};
const root = {
  part_number: 'ORIGINAL',
  description: 'Original panel',
  revision: 'A',
  model: 'M9',
  part_type: 'FAB',
  unit: 'EA',
  parents: [],
  comments: [],
  lines: [
    {
      part_number: 'LABEL',
      description: 'Label',
      unit: 'EA',
      quantity: 1,
      item_number: '1',
      line_id: 'line-1',
      reference: '',
      effective_from: null,
      effective_to: null,
      has_children: false,
    },
  ],
};
const approved: CopyDetail = {
  action: 'copy_detail',
  practice_target: command.target_id,
  source_changed: false,
  conflicts: [],
  proposal: {
    proposal_id: command.proposal_id,
    revision: command.expected_revision,
    submission_id: command.submission_id,
    content_hash: command.content_hash,
    status: 'approved',
    mode: 'design',
    serial_number: null,
    serial_link: null,
    source_part_number: root.part_number,
    source_revision: root.revision,
    root_part_number: 'ROOT',
    description: 'Panel',
    branch_count: 1,
    saved_at: '2026-12-01T14:00:00Z',
    saved_by: 'Designer',
    source: {
      action: 'copy_source',
      source_fingerprint: 'b'.repeat(64),
      serial_eligible: false,
      occurrence_count: 1,
      assemblies: [root],
    },
    changes: [],
    branches: [
      {
        source_part_number: root.part_number,
        new_part_number: 'ROOT',
        occurrence_path: [],
        description: 'Panel',
        unit: 'EA',
        lines: root.lines,
      },
    ],
  },
};
const attempt: CopyDelivery = {
  operation_id: 'eeeeeeee-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  target_id: command.target_id,
  status: 'rolled_back',
  attempt: 2,
  recorded_at: '2026-12-02T14:00:00Z',
  recorded_by: 'Reviewer',
};
const previous = (changes: Partial<CopyDelivery> = {}): CopyDetail => ({
  ...approved,
  proposal: { ...approved.proposal, delivery: { ...attempt, ...changes } },
});

it('offers only the permitted practice action across approval, outcome, target and source states', () => {
  // Rows give the action for a current design and for one with a conflict or source drift.
  const policy = [
    [undefined, 'release_copy', undefined],
    ['rolled_back', 'release_copy', undefined],
    ['not_confirmed', 'verify_copy', 'verify_copy'],
    ['readback_mismatch', 'verify_copy', 'verify_copy'],
    ['verified', undefined, undefined],
    ['conflict', undefined, undefined],
  ] as const;
  const other = 'eeeeeeee-9999-4999-8999-000000000000';
  for (const [status, ready, blocked] of policy) {
    const original = status ? previous({ status }) : approved;
    for (const target of [command.target_id, other, undefined, 'invalid']) {
      for (const approval of ['submitted', 'approved'] as const) {
        for (const source_changed of [false, true]) {
          for (const conflicts of [[], ['LEFT']]) {
            const detail: CopyDetail = {
              ...original,
              proposal: { ...original.proposal, status: approval },
              practice_target: target,
              source_changed,
              conflicts,
            };
            const eligible =
              approval === 'approved' &&
              (target === command.target_id || (target === other && !status));
            const action = source_changed || conflicts.length ? blocked : ready;
            const before = structuredClone(detail);
            expect(practiceCommand(detail)).toEqual(
              eligible && action
                ? {
                    ...command,
                    action,
                    target_id: target,
                    expected_attempt: status ? attempt.attempt : 0,
                  }
                : undefined,
            );
            expect(detail).toEqual(before);
          }
        }
      }
    }
  }
});

it('pairs a Released row only with the verified practice attempt on the same approved submission', () => {
  const copy = previous({ status: 'verified' }).proposal;
  const released: EcnQueueItem = {
    kind: 'copy',
    proposal_id: command.proposal_id,
    copy_submission_id: command.submission_id,
    source_revision: copy.source_revision,
    revision: command.expected_revision,
    revision_label: '2',
    part_number: copy.root_part_number,
    description: copy.description,
    status: 'verified',
    submitted_by: 'Designer',
    submitted_at: copy.saved_at,
    verified_at: attempt.recorded_at,
    reason: 'New drawing',
  };
  expect(matchesCopyRow(released, copy)).toBe(true);
  expect(matchesCopyRow(released, approved.proposal)).toBe(false);
  expect(matchesCopyRow(released, previous().proposal)).toBe(false);
  expect(matchesCopyRow(released, { ...copy, status: 'submitted' })).toBe(false);
  expect(
    matchesCopyRow(released, previous({ status: 'verified', operation_id: '' }).proposal),
  ).toBe(false);
  const waiting = { ...released, status: 'approved', verified_at: null } as const;
  expect(matchesCopyRow(waiting, copy)).toBe(false);
  expect(matchesCopyRow(waiting, approved.proposal)).toBe(true);
  expect(matchesCopyRow(waiting, previous({ status: 'not_confirmed' }).proposal)).toBe(true);
  for (const difference of [
    { part_number: 'OTHER' },
    { serial_scope: 'DIFFERENT' },
    { copy_submission_id: command.proposal_id },
    { proposal_id: command.submission_id },
    { source_revision: 'OLD' },
    { revision: 3 },
    { verified_at: null },
  ])
    expect(matchesCopyRow({ ...released, ...difference }, copy)).toBe(false);
});

it('reads the approved submission without sending if the approval reply was lost', async () => {
  const submitted: CopyDetail = {
    ...approved,
    proposal: { ...approved.proposal, status: 'submitted' },
  };
  const send = vi.mocked(changeEngineeringWorkspace);
  const read = vi.mocked(readEngineeringWorkspace);
  send.mockRejectedValueOnce(new Error('lost response'));
  read.mockResolvedValueOnce({
    request,
    response: new Response(),
    error: undefined,
    data: { contract: 'companion-v1', context: authority.context, result: approved },
  });
  const result = await applyCopyDecision(
    authority,
    submitted,
    'approve_and_send',
    'Reviewed',
    signal,
  );
  expect(result).toMatchObject({ detail: approved, warning: expect.stringContaining('uncertain') });
  expect(send.mock.calls.map(([options]) => options.body.command.action)).toEqual(['approve_copy']);
  expect(read.mock.calls[0][0].body.query).toEqual({
    action: 'copy_detail',
    proposal_id: command.proposal_id,
  });
});

it('blocks duplicate signed sends even after a lost reply or reopening a stale copy', async () => {
  const send = vi.mocked(changeEngineeringWorkspace);
  send.mockRejectedValueOnce(new Error('lost response')).mockResolvedValue({
    request,
    response: new Response(),
    error: undefined,
    data: { contract: 'companion-v1', context: authority.context, result: receipt },
  });
  await expect(changeBomWorkspace(authority, command, signal)).rejects.toThrow('lost response');
  await expect(changeBomWorkspace(authority, command, signal)).rejects.toThrow(/practice result/);
  expect(awaitingCopyResult(authority, approved.proposal)).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({
    headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': expect.any(String) },
    body: { expected_context: authority.context, command },
  });
  const rolledBack = previous({ attempt: 1 });
  expect(awaitingCopyResult(authority, rolledBack.proposal)).toBe(false);
  const next = practiceCommand(rolledBack)!;
  await changeBomWorkspace(authority, next, signal);
  await expect(changeBomWorkspace(authority, next, signal)).rejects.toThrow(/practice result/);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].headers['X-PCMRP-Command-Id']).not.toBe(
    send.mock.calls[0][0].headers['X-PCMRP-Command-Id'],
  );
});

it('checks the server before an explicit retry, reuses the exact request and never changes destination', async () => {
  const user = {
    ...authority,
    context: { ...authority.context, actor_sid: 'S-1-5-21-1-2-3-1102' },
  };
  const send = vi.mocked(changeEngineeringWorkspace);
  const read = vi.mocked(readEngineeringWorkspace);
  const detail = {
    ...approved,
    proposal: { ...approved.proposal, submission_id: '11111111-0000-4000-8000-000000000056' },
  };
  const original = practiceCommand(detail)!;
  const supply = (result: CopyDetail) =>
    read.mockResolvedValueOnce({
      request,
      response: new Response(),
      error: undefined,
      data: { contract: 'companion-v1', context: user.context, result },
    });
  send.mockRejectedValueOnce(new Error('lost before acceptance'));
  await expect(changeBomWorkspace(user, original, signal)).rejects.toThrow(
    'lost before acceptance',
  );
  expect(awaitingCopyResult(authority, detail.proposal)).toBe(false);
  supply({ ...detail, practice_target: command.proposal_id });
  await applyCopyDecision(user, detail, 'retry_copy', '', signal);
  expect(send).toHaveBeenCalledTimes(1);
  supply(detail);
  const rechecked = await applyCopyDecision(user, detail, 'refresh', '', signal);
  expect(rechecked).toMatchObject({ retryAvailable: true });
  expect(send).toHaveBeenCalledTimes(1);
  supply({
    ...detail,
    proposal: { ...detail.proposal, delivery: { ...attempt, attempt: 1, status: 'not_confirmed' } },
  });
  const alreadySent = await applyCopyDecision(user, detail, 'retry_copy', '', signal);
  expect(alreadySent).toMatchObject({
    detail: { proposal: { delivery: { status: 'not_confirmed' } } },
  });
  expect(send).toHaveBeenCalledTimes(1);
  supply(detail);
  const verified = {
    ...detail,
    proposal: {
      ...detail.proposal,
      delivery: { ...attempt, attempt: 1, status: 'verified' as const },
    },
  };
  supply(verified);
  send.mockResolvedValueOnce({
    request,
    response: new Response(),
    error: undefined,
    data: {
      contract: 'companion-v1',
      context: user.context,
      result: { ...receipt, parents: ['ROOT'] },
    },
  });
  expect(await applyCopyDecision(user, detail, 'retry_copy', '', signal)).toMatchObject({
    detail: verified,
  });
  expect(send).toHaveBeenCalledTimes(2);
  const [one, two] = send.mock.calls;
  expect(two[0].body).toEqual(one[0].body);
  expect(two[0].headers['X-PCMRP-Command-Id']).toBe(one[0].headers['X-PCMRP-Command-Id']);
});

it('offers a first send or a new attempt only for a current approved copy at the same practice target', () => {
  expect(practiceCommand(approved)).toEqual(command);
  expect(practiceCommand(previous())).toEqual({ ...command, expected_attempt: 2 });
  for (const detail of [approved, previous()]) {
    expect(practiceCommand({ ...detail, source_changed: true })).toBeUndefined();
    expect(practiceCommand({ ...detail, conflicts: ['ROOT'] })).toBeUndefined();
    expect(practiceCommand({ ...detail, practice_target: undefined })).toBeUndefined();
    expect(practiceCommand({ ...detail, practice_target: 'practice' })).toBeUndefined();
    expect(
      practiceCommand({ ...detail, proposal: { ...detail.proposal, status: 'submitted' } }),
    ).toBeUndefined();
    expect(
      practiceCommand({ ...detail, proposal: { ...detail.proposal, submission_id: null } }),
    ).toBeUndefined();
  }
  for (const detail of [
    previous({ target_id: command.proposal_id }),
    previous({ operation_id: 'missing' }),
    previous({ attempt: 0 }),
    previous({ status: 'verified' }),
    previous({ status: 'conflict' }),
  ])
    expect(practiceCommand(detail)).toBeUndefined();
});

it('offers only verification of an unresolved attempt even when the source or numbers have changed', () => {
  for (const status of ['not_confirmed', 'readback_mismatch'] as const) {
    const detail = { ...previous({ status }), source_changed: true, conflicts: ['ROOT'] };
    expect(practiceCommand(detail)).toEqual({
      ...command,
      action: 'verify_copy',
      expected_attempt: 2,
    });
    expect(practiceCommand({ ...detail, practice_target: command.submission_id })).toBeUndefined();
    expect(practiceCommand({ ...detail, practice_target: null })).toBeUndefined();
  }
});

it('requires the signed practice reply to identify this command and every new BOM in plan order', () => {
  for (const status of [
    'not_confirmed',
    'verified',
    'conflict',
    'readback_mismatch',
    'rolled_back',
  ]) {
    expect(() => confirmPracticeReceipt({ ...receipt, status }, command, parents)).not.toThrow();
  }
  for (const difference of [
    { action: 'verify_copy' },
    { proposal_id: command.submission_id },
    { revision: 1 },
    { parents: ['RIGHT', 'LEFT', 'ROOT'] },
    { parents: ['LEFT', 'LEFT', 'ROOT'] },
    { parents: ['LEFT', 'ROOT'] },
    { operation_id: null },
    { operation_id: 'invalid' },
    { status: 'approved' },
  ]) {
    expect(() => confirmPracticeReceipt({ ...receipt, ...difference }, command, parents)).toThrow(
      /practice reply/,
    );
  }
});
