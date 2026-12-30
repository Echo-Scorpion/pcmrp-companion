import { expect, it, vi } from 'vitest';
import { openWitness, witnessTicket, distinctMarks } from './requests';
import type { SkillsWitnessPhoneView } from '../service/generated/types.gen';

const ticket = 'A'.repeat(32);
const context = { actor_sid: 'test supervisor', instance_id: 'test instance' };
const envelope = { contract: 'companion-v1' as const, context };
const view: SkillsWitnessPhoneView = {
  ...envelope,
  code: '7040',
  employee_id: 'E-18',
  employee: 'Alex',
  skill_id: 'GAUGE',
  skill: 'Inspect clip',
  level: 3,
  trainer: 'Robin',
  state: 'waiting',
  remaining_seconds: 600,
  assessed_on: '2026-12-20',
  expires_on: '2027-12-20',
};
const receipt = {
  ...envelope,
  outcome: 'saved',
  revision: '1',
  reference: 'C22A48051594C1949DEED7040',
};
const signal = new AbortController().signal;
const marks = {
  trainer: [
    [
      [1, 2],
      [51, 7],
    ] as [number, number][],
  ],
  operator: [
    [
      [12, 74],
      [4, 82],
    ] as [number, number][],
  ],
};

function staff() {
  const state: { view: object; receipt: object; status: number } = { view, receipt, status: 200 };
  const calls: { action: string; id: string | null; body: unknown }[] = [];
  const send: typeof fetch = async (url, init) => {
    const action = String(url).replace(/^\/capture\/api\//, '');
    const id = new Headers(init?.headers).get('X-PCMRP-Command-Id');
    expect(init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'same-origin',
      mode: 'same-origin',
    });
    calls.push({ action, id, body: JSON.parse(String(init?.body)) });
    return Response.json(
      action === 'session' ? envelope : action === 'witness' ? state.view : state.receipt,
      { status: action === 'session' ? 200 : state.status },
    );
  };
  return { send, calls, state };
}

it('strips exactly one witness fragment, never accepting another capture mode or extra input', async () => {
  expect(witnessTicket('#witness=' + ticket)).toBe(ticket);
  const { send, calls } = staff();
  for (const invalid of [
    '',
    ticket.toLowerCase(),
    ticket + '0',
    ticket.slice(1),
    ticket + '\n',
    ticket + '&x=1',
    ticket + '.0.0',
  ]) {
    expect(witnessTicket('#witness=' + invalid)).toBeNull();
    await expect(openWitness(invalid, signal, send)).rejects.toMatchObject({ locked: true });
  }
  for (const prefix of ['?witness=', '#pair=', '#WITNESS=', ''])
    expect(witnessTicket(prefix + ticket)).toBeNull();
  expect(calls).toHaveLength(0);
});

it('submits both drawings with the displayed names, no grade or unrelated record, exactly once', async () => {
  const { send, calls } = staff();
  const session = await openWitness(ticket, signal, send);
  expect(session.view).toEqual({
    employee: 'Alex',
    employee_id: 'E-18',
    skill: 'Inspect clip',
    skill_id: 'GAUGE',
    trainer: 'Robin',
    level: 3,
    assessed_on: '2026-12-20',
    expires_on: '2027-12-20',
    code: '7040',
  });
  for (const invalid of [
    { ...marks, operator: [] },
    { ...marks, trainer: [] },
    { ...marks, operator: marks.trainer },
    {
      ...marks,
      operator: [
        [
          [1, 1],
          [1, 1],
        ] as [number, number][],
      ],
    },
  ]) {
    expect(distinctMarks(invalid)).toBe(false);
    await expect(session.sign(invalid, signal)).rejects.toThrow();
  }
  await session.sign(marks, signal);
  await expect(session.sign(marks, signal)).rejects.toMatchObject({ locked: true });
  expect(calls).toEqual([
    { action: 'session', body: {}, id: null },
    { action: 'witness', body: { ticket, expected_context: context }, id: null },
    {
      action: 'sign',
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      body: {
        ticket,
        expected_context: context,
        confirmed: true,
        signatures: {
          operator: { name: 'Alex', ink: marks.operator },
          trainer: { name: 'Robin', ink: marks.trainer },
        },
      },
    },
  ]);
});

it('a resumed screen rejects changes in every reviewed field and all out-of-range dates or levels', async () => {
  for (const patch of [
    { employee: 'Bill' },
    { employee_id: 'E-20' },
    { skill: 'New skill' },
    { skill_id: 'CARD' },
    { trainer: 'Bill' },
    { assessed_on: '2026-11-09' },
    { expires_on: null },
    { level: 2 },
    { code: '0000' },
    { state: 'open' },
    { context: { ...context, actor_sid: 'Other' } },
    { context: { ...context, instance_id: 'new' } },
  ]) {
    const { send, state } = staff();
    const session = await openWitness(ticket, signal, send);
    state.view = { ...view, ...patch };
    await expect(session.refresh(signal)).rejects.toMatchObject({ locked: true });
    expect(session.ready).toBe(false);
    await expect(session.sign(marks, signal)).rejects.toMatchObject({ locked: true });
  }
  for (const patch of [
    { employee: '' },
    { trainer: ' ' },
    { skill: '  ' },
    { skill_id: '??' },
    { employee_id: 'E-18/E-19' },
    { level: 5 },
    { level: -1 },
    { level: 1.2 },
    { assessed_on: '2026-02-31' },
    { assessed_on: '1899-12-31' },
    { expires_on: '2025-05-10' },
    { remaining_seconds: 0 },
    { remaining_seconds: 901 },
    { remaining_seconds: 2.5 },
    { code: '0000' },
    { state: 'open' },
  ]) {
    const { send, state } = staff();
    state.view = { ...view, ...patch };
    await expect(openWitness(ticket, signal, send)).rejects.toMatchObject({ locked: true });
  }
});

it('reuses one exact packet across lost replies and checks receipt scope, outcome and revision', async () => {
  const { send, state, calls } = staff();
  const session = await openWitness(ticket, signal, send);
  for (const patch of [
    { reference: 'CF' + receipt.reference.slice(2) },
    { outcome: 'assessed' },
    { revision: '2' },
  ]) {
    state.receipt = { ...receipt, ...patch };
    await expect(session.sign(marks, signal)).rejects.toMatchObject({ locked: false });
  }
  await expect(
    session.sign(
      {
        ...marks,
        operator: [
          [
            [3, 4],
            [15, 20],
          ],
        ],
      },
      signal,
    ),
  ).rejects.toThrow();
  state.receipt = receipt;
  await session.sign(marks, signal);
  expect(calls.filter((c) => c.action === 'sign')).toEqual(Array(4).fill(calls[2]));
});

it('the phone cannot extend its own lifetime or sign after access loss', async () => {
  vi.useFakeTimers();
  try {
    const { send, state, calls } = staff();
    state.view = { ...view, remaining_seconds: 3 };
    const session = await openWitness(ticket, signal, send);
    state.view = view;
    vi.advanceTimersByTime(2000);
    await session.refresh(signal);
    vi.advanceTimersByTime(1000);
    await expect(session.sign(marks, signal)).rejects.toMatchObject({ locked: true });
    expect(calls.some((c) => c.action === 'sign')).toBe(false);
    for (const status of [401, 403, 404, 409, 410]) {
      const revoked = staff();
      const current = await openWitness(ticket, signal, revoked.send);
      revoked.state.status = status;
      await expect(current.refresh(signal)).rejects.toMatchObject({ locked: true });
      await expect(current.sign(marks, signal)).rejects.toMatchObject({ locked: true });
      expect(revoked.calls.some((c) => c.action === 'sign')).toBe(false);
    }
  } finally {
    vi.useRealTimers();
  }
});
