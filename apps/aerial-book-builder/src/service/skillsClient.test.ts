import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { LeanCommands } from './leanCommands';
import { lean, type LeanOwner } from './leanClient';
import { readLesson, readSkillReview, training, type SkillsSubmission } from './skillsClient';
import { blankCourse, blankItem } from './skillsTools';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1002',
};
const owner: LeanOwner = {
  commands: new LeanCommands(vi.fn()),
  context,
  supervise: true,
  purchasing: false,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const ok = { contract: 'companion-v1', context };
const code = 'ABC123456789';
const saved = { ...ok, outcome: 'recorded', reference: 'TR/' + code, revision: '2' };
const plan = {
  course_id: 'BAY',
  revision: '1',
  targets_only: false,
  employees: ['00027'],
  due_on: null,
};
const draft: SkillsSubmission = {
  code,
  skill_id: 'CARD',
  expected_version: '1',
  confirmed: true,
  answers: [1],
  photo: null,
  signature: { name: 'River', ink: [] },
  note: null,
};
function reply(data: object, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    bodyBase64: btoa(JSON.stringify(data)),
  };
}
beforeEach(() => {
  owner.commands.clear();
  call.mockReset();
  vi.clearAllMocks();
});

it('sends only explicit signed-in scopes through the established read routes', async () => {
  call.mockResolvedValue(reply(ok));
  await training.mine(owner, {}, signal);
  await training.assignment(owner, { code, review: false }, signal);
  await training.roster(owner, {}, signal);
  await training.courses(owner, { course_id: 'BAY' }, signal);
  await training.plan(owner, plan, signal);
  await training.queue(owner, { employee_id: '00027' }, signal);
  await training.report(owner, { station: 'Bay 4' }, signal);
  await training.slips(owner, { codes: [code] }, signal);
  expect(
    call.mock.calls.map(([method, req]) => {
      expect(method).toBe('service.http');
      expect(req?.commandId).toBe('');
      expect(JSON.parse(String(req?.body)).expected_context).toEqual(context);
      return req?.path;
    }),
  ).toEqual(
    ['mine', 'assignment', 'roster', 'courses', 'plan', 'queue', 'report', 'slips'].map(
      (name) => '/lean/skills-' + name,
    ),
  );
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({ expected_context: context });
});

const link = { employee_id: 'E-1', skill_id: 'JIG', procedure_id: 'INS-10', version: '3' };
const reviewed = {
  employee_id: 'E-18',
  skill_id: 'GAUGE',
  expected_version: '2',
  witness_pair_id: 'C' + 'E'.repeat(24),
  assessment: {
    kind: 'observed' as const,
    assessed_on: '2026-12-20',
    level: 2,
    evidence: 'Gauge',
    trainer: 'Sam',
  },
};

it('resolves lost individual and class saves without extending expired links or changing identity', async () => {
  const receipt = { ...ok, reference: 'E-18/GAUGE', outcome: 'assessed', revision: '3' };
  const attempts = [
    () => lean.assess(owner, reviewed, signal),
    () =>
      training.observe(
        owner,
        {
          ...reviewed,
          employee_version: '1',
          session_id: 'S' + 'F'.repeat(24),
          observed: true,
          group: { group_id: 'TEST', version: '1' },
        },
        signal,
      ),
  ];
  const missed = [
    reply({ error: 'capacity' }, 503),
    reply(ok),
    reply({ ...receipt, reference: 'E-19/GAUGE' }),
  ];
  const results = [
    [reply(receipt), 'verified'],
    [reply({ error: 'sop_pair' }, 409), 'rejected'],
    [reply({ error: 'capacity' }, 503), 'unconfirmed'],
    [reply({ ...receipt, revision: '4' }), 'unconfirmed'],
    [reply({ error: 'forbidden' }, 403), 'lost'],
    [reply({ ...receipt, context: { ...context, actor_sid: context.actor_sid + '8' } }), 'lost'],
    [
      reply({
        ...receipt,
        context: { ...context, instance_id: context.instance_id.replace(/1$/, '2') },
      }),
      'lost',
    ],
  ] as const;
  for (const send of attempts) {
    for (const first of missed) {
      for (const [again, status] of results) {
        owner.commands.clear();
        call.mockReset();
        vi.clearAllMocks();
        call.mockResolvedValueOnce(first);
        await expect(send()).rejects.toThrow(/confirmed|receipt/);
        expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
        call.mockResolvedValueOnce(again);
        const retry = owner.commands.retry(owner, signal);
        if (status === 'verified') await expect(retry).resolves.toEqual(receipt);
        else await expect(retry).rejects.toThrow();
        expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
        expect(owner.commands.snapshot()?.status).toBe(status === 'lost' ? undefined : status);
        expect(owner.lost).toHaveBeenCalledTimes(status === 'lost' ? 1 : 0);
      }
    }
  }
});

it('a final phone assessment accepts only the reviewed person, skill, version and outcome', async () => {
  const receipt = { ...ok, reference: 'E-18/GAUGE', outcome: 'assessed', revision: '3' };
  for (const outcome of ['saved', 'assessed'])
    for (const reference of ['E-19/GAUGE', 'E-18/LIFT', 'E-18/GAUGE'])
      for (const revision of ['2', '3', '03', '4']) {
        owner.commands.clear();
        call.mockResolvedValueOnce(reply({ ...receipt, outcome, reference, revision }));
        if (outcome === 'assessed' && reference === 'E-18/GAUGE' && revision === '3') {
          await expect(lean.assess(owner, reviewed, signal)).resolves.toEqual(receipt);
          expect(owner.commands.snapshot()).toBeNull();
          continue;
        }
        await expect(lean.assess(owner, reviewed, signal)).rejects.toThrow(/receipt/);
        expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
        call.mockResolvedValueOnce(reply(receipt));
        await expect(owner.commands.retry(owner, signal)).resolves.toEqual(receipt);
      }
});
const target = {
  employee: 'Ari Chen',
  employee_id: link.employee_id,
  skill_id: link.skill_id,
  procedure_id: link.procedure_id,
};
const course = { course_id: 'BAY-4' };
const expected = { ...course, employee_id: link.employee_id, revision: '1', code };
const lesson = { code, review: true, expected };

it('rereads the exact employee, skill and procedure without a saved matrix filter', async () => {
  const row = { version: link.version, target };
  call.mockResolvedValueOnce(reply({ ...ok, targets: [row] }));
  await expect(readSkillReview(owner, link, signal)).resolves.toEqual(row);
  const request = call.mock.calls[0][1];
  expect(request?.path).toBe('/lean/skills-report');
  expect(JSON.parse(String(request?.body))).toEqual({
    employee_id: 'E-1',
    skill_id: 'JIG',
    procedure_id: 'INS-10',
    expected_context: context,
  });
  for (const targets of [
    [],
    [{ ...row, target: { ...target, employee_id: 'E-10' } }],
    [{ ...row, target: { ...target, skill_id: 'GAP' } }],
    [{ ...row, target: { ...target, procedure_id: 'INS-11' } }],
    [{ ...row, target: { ...target, archived: true } }],
    [{ ...row, version: '4' }],
    [row, row],
  ]) {
    call.mockResolvedValueOnce(reply({ ...ok, targets }));
    await expect(readSkillReview(owner, link, signal)).rejects.toThrow(/skill record changed/);
  }
});

it('opens only the linked course assignment and verifies subsequent history reads', async () => {
  const assignment = { ...expected, employee: target.employee };
  const response = { ...ok, assignment, course };
  call.mockResolvedValueOnce(reply(response));
  await expect(readLesson(owner, lesson, signal)).resolves.toEqual(response);
  const request = call.mock.calls[0][1];
  expect(request?.path).toBe('/lean/skills-assignment');
  expect(JSON.parse(String(request?.body))).toEqual({
    code,
    review: true,
    expected_context: context,
  });
  for (const change of [
    { employee_id: 'E-10' },
    { revision: '2' },
    { code: 'A12345678901' },
    { course_id: 'BAY-5' },
  ]) {
    call.mockResolvedValueOnce(reply({ ...response, assignment: { ...assignment, ...change } }));
    await expect(readLesson(owner, { ...lesson, offset: 20 }, signal)).rejects.toThrow(
      /does not match/,
    );
  }
  call.mockResolvedValueOnce(reply({ ...response, course: { course_id: 'BAY-5' } }));
  await expect(readLesson(owner, lesson, signal)).rejects.toThrow(/does not match/);
});

it('keeps learner links personal and rejects supervisor follow-up after an access change', async () => {
  const learner = { ...owner, supervise: false };
  await expect(readSkillReview(learner, link, signal)).rejects.toThrow(/supervisor/);
  await expect(readLesson(learner, lesson, signal)).rejects.toThrow(/supervisor/);
  await expect(readLesson(learner, { ...lesson, review: false }, signal)).rejects.toThrow(
    /supervisor/,
  );
  expect(call).not.toHaveBeenCalled();
  const response = { ...ok, assignment: expected, course };
  call.mockResolvedValueOnce(reply(response));
  await expect(readLesson(learner, { code, review: false }, signal)).resolves.toEqual(response);
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    code,
    review: false,
    expected_context: context,
  });
  call.mockResolvedValue(reply({ error: 'forbidden' }, 403));
  await expect(readSkillReview(owner, link, signal)).rejects.toThrow(/access changed/);
  await expect(readLesson(owner, lesson, signal)).rejects.toThrow(/access changed/);
  expect(owner.lost).toHaveBeenCalledTimes(2);
});

it('attaches a unique command identity for each edit and preserves the assignment preview', async () => {
  call.mockResolvedValue(reply(saved));
  const course = {
    ...blankCourse(),
    course_id: 'BAY',
    title: 'First shift',
    description: 'Find the clip.',
    sections: [
      {
        title: 'Clip',
        items: [
          { ...blankItem(), skill_id: 'CARD', skill: 'Check card', material: 'Read the ID.' },
        ],
      },
    ],
  };
  await training.people(
    owner,
    {
      people: [
        {
          employee_id: '00027',
          employee: 'River',
          station: 'Bay 4',
          shift: 'Day',
          account_sid: null,
          archived: false,
          expected_version: '0',
        },
      ],
    },
    signal,
  );
  await training.course(owner, { course, expected_version: '0' }, signal);
  await training.assign(owner, { ...plan, preview: 'a'.repeat(64) }, signal);
  await training.submit(owner, draft, signal);
  await training.decide(
    owner,
    {
      code,
      skill_id: 'CARD',
      expected_version: '2',
      action: 'approve',
      signature: { name: 'Supervisor', ink: [] },
      note: 'Checked on press.',
    },
    signal,
  );
  const ids = new Set();
  expect(
    call.mock.calls.map(([method, req]) => {
      expect(method).toBe('service.http');
      expect(req?.commandId).toMatch(/^[a-f0-9-]{36}$/);
      ids.add(req?.commandId);
      expect(JSON.parse(String(req?.body)).expected_context).toEqual(context);
      return req?.path;
    }),
  ).toEqual(
    ['people', 'course', 'assign', 'submit', 'check'].map((name) => '/lean/skills-' + name),
  );
  expect(ids.size).toBe(5);
  expect(JSON.parse(String(call.mock.calls[2][1]?.body)).preview).toBe('a'.repeat(64));
});

it('keeps quiz answers and command ID stable if the reply is lost and retried explicitly', async () => {
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(training.submit(owner, draft, signal)).rejects.toThrow(/confirmed/);
  expect(call).toHaveBeenCalledTimes(1);
  call.mockResolvedValueOnce(reply(saved));
  await expect(owner.commands.retry(owner, signal)).resolves.toEqual(saved);
  expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
});

it('keeps an uncertain response open when linked reading permission changes before replay', async () => {
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(training.submit(owner, draft, signal)).rejects.toThrow(/confirmed/);
  call.mockResolvedValueOnce(reply({ error: 'lean_missing' }, 409));
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/access/);
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  call.mockResolvedValueOnce(reply(saved));
  await expect(owner.commands.retry(owner, signal)).resolves.toEqual(saved);
  expect(call.mock.calls[2]).toEqual(call.mock.calls[0]);
});

it('accepts only fresh, distinct replacement codes for the reviewed edition and reuses one command', async () => {
  const replacement = {
    ...plan,
    revision: '2',
    employees: ['00027', '00030'],
    preview: 'f'.repeat(64),
    replacement: {
      previous: [
        { employee_id: '00027', code, expected_version: '2' },
        { employee_id: '00030', code: '123ABC456789', expected_version: '1' },
      ],
      signature: { name: 'River', ink: [] },
      note: 'New workholding guard.',
    },
  };
  const result = { ...ok, outcome: 'saved', reference: '123456789AAA,123456789BBB', revision: '2' };
  call.mockResolvedValueOnce(reply({ ...result, reference: code + ',123456789BBB' }));
  await expect(training.assign(owner, replacement, signal)).rejects.toThrow(/receipt/);
  for (const mismatch of [
    { revision: '1' },
    { outcome: 'recorded' },
    { reference: '123456789AAA' },
    { reference: '123456789AAA,123456789AAA' },
  ]) {
    call.mockResolvedValueOnce(reply({ ...result, ...mismatch }));
    await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/receipt/);
  }
  call.mockResolvedValueOnce(reply({ error: 'skills_preview' }, 409));
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/preview/);
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  call.mockResolvedValueOnce(reply(result));
  await expect(owner.commands.retry(owner, signal)).resolves.toEqual(result);
  expect(
    call.mock.calls.every(([, req]) => req?.commandId === call.mock.calls[0][1]?.commandId),
  ).toBe(true);
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    ...replacement,
    expected_context: context,
  });
});

it('clears the authorized view on revoked access and on an unexpected account in the result', async () => {
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(training.report(owner, {}, signal)).rejects.toThrow(/access changed/);
  call.mockResolvedValueOnce(
    reply({ ...ok, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1001' } }),
  );
  await expect(training.mine(owner, {}, signal)).rejects.toThrow(/access changed/);
  expect(owner.lost).toHaveBeenCalledTimes(2);
});

it('distinguishes an older service, stale preview and exhausted attempts with concrete recovery steps', async () => {
  call.mockResolvedValueOnce(reply({ error: 'skills_install' }, 409));
  await expect(training.mine(owner, {}, signal)).rejects.toThrow(/administrator/);
  call.mockResolvedValueOnce(reply({ error: 'skills_preview' }, 409));
  await expect(
    training.assign(owner, { ...plan, preview: 'a'.repeat(64) }, signal),
  ).rejects.toThrow(/preview again/);
  call.mockResolvedValueOnce(reply({ error: 'skills_locked' }, 409));
  await expect(training.submit(owner, draft, signal)).rejects.toThrow(/trainer/);
});

it('uses a distinct supervisor command for a shift goal', async () => {
  call.mockResolvedValueOnce(reply({ ...saved, outcome: 'saved' }));
  const goal = {
    station: 'Bay 4',
    shift: 'Day',
    skill_id: 'CARD',
    minimum: 2,
    level: 3,
    expected_version: '0',
  };
  await training.goal(owner, goal, signal);
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({
      path: '/lean/skills-goal',
      commandId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    }),
  );
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    ...goal,
    expected_context: context,
  });
});

it('checks the desktop phone request and verifies exact open and close receipts on retry', async () => {
  const pair_id = 'C' + 'B'.repeat(24);
  const record = {
    expected_context: context,
    employee_id: 'E-18',
    skill_id: 'GAUGE',
    expected_version: '2',
    assessment: {
      kind: 'observed' as const,
      assessed_on: '2026-12-20',
      level: 2,
      evidence: 'Gauge',
    },
  };
  const receipt = { ...ok, outcome: 'saved', reference: pair_id, revision: '1' };
  call.mockResolvedValueOnce(reply({ ...ok, state: 'waiting', pair_id, remaining_seconds: 10 }));
  await training.witnessDesk(owner, { record, pair_id }, signal);
  expect(call.mock.calls[0][1]?.path).toBe('/lean/skills-witness-desk');
  expect(call.mock.calls[0][1]?.commandId).toBe('');
  call.mockResolvedValueOnce(reply({ ...receipt, reference: 'C' + 'A'.repeat(24) }));
  await expect(
    training.pair(
      owner,
      {
        action: 'open',
        record,
        pair_id,
        ticket_sha256: 'b'.repeat(64),
      },
      signal,
    ),
  ).rejects.toThrow(/receipt/);
  call.mockResolvedValueOnce(reply(receipt));
  await owner.commands.retry(owner, signal);
  expect(call.mock.calls[1][1]?.path).toBe('/lean/skills-pair');
  expect(call.mock.calls[1][1]?.commandId).toEqual(call.mock.calls[2][1]?.commandId);
  owner.commands.clear();
  call.mockResolvedValueOnce(reply(receipt));
  await expect(training.pair(owner, { action: 'close', pair_id }, signal)).rejects.toThrow(
    /receipt/,
  );
  call.mockResolvedValueOnce(reply({ ...receipt, revision: '2' }));
  await owner.commands.retry(owner, signal);
  expect(JSON.parse(String(call.mock.calls[4][1]?.body))).toEqual({
    expected_context: context,
    action: 'close',
    pair_id,
  });
});
