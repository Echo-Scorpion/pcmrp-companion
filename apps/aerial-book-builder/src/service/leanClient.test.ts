import { beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { localeCodes } from '../localization/locales';
import { sidecarCall } from '../hooks/useSidecar';
import { latestTraining, lean, type LeanOwner } from './leanClient';
import { LeanCommands, LeanRejection, type Recovery } from './leanCommands';
import { uiText, UiLanguageContext } from './interfaceLanguage';
import { issueText } from './interfaceLanguage/issue';
import { LeanRecovery } from './LeanRecovery';
import { operationFields } from './procedureWork';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const confirmed = vi.fn();
const owner: LeanOwner = {
  commands: new LeanCommands(confirmed),
  context,
  supervise: true,
  purchasing: true,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const ok = { contract: 'companion-v1', context };
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});

beforeEach(() => {
  owner.commands.clear();
  call.mockReset();
  vi.clearAllMocks();
});

it('keeps the training slip identifier literal and distinct from station access in every language', () => {
  const code = 'C7504752DD33';
  for (const language of localeCodes) {
    const t = uiText(language);
    for (const subject of [code, 'STATION']) {
      for (const fingerprint of [null, 'private-fingerprint']) {
        const recovery: Recovery = {
          status: 'unconfirmed',
          command: {
            kind: 'skills-pass',
            id: 'request',
            scope: 'skills',
            send: vi.fn(),
            body: JSON.stringify({ subject, fingerprint }),
          },
        };
        const view = createElement(LeanRecovery, { owner, recovery });
        const html = renderToStaticMarkup(
          createElement(UiLanguageContext.Provider, { value: language }, view),
        );
        const heading = html.match(/<h3>.*?<\/h3>/)?.[0] ?? '';
        const name = subject === 'STATION' ? t('Training station') : t('Training slip');
        const expected = t(fingerprint ? 'Issue' : 'Revoke') + ' · ' + name;
        expect(heading).toBe(
          renderToStaticMarkup(
            createElement(
              'h3',
              null,
              expected,
              subject === 'STATION' ? null : ' ',
              subject === 'STATION' ? null : createElement('bdi', { dir: 'ltr' }, 'TR/' + code),
            ),
          ),
        );
        expect(html).not.toContain('private-fingerprint');
      }
    }
  }
});

it('localizes the recovery action independently of the saved Kanban card ID', () => {
  const recovery: Recovery = {
    status: 'unconfirmed',
    command: {
      kind: 'refill',
      id: 'request',
      scope: 'kanban',
      send: vi.fn(),
      body: JSON.stringify({ card_id: 'Save', version: '3', action: 'update_supply' }),
    },
  };
  const view = createElement(LeanRecovery, { owner, recovery });
  const en = renderToStaticMarkup(view);
  const es = renderToStaticMarkup(createElement(UiLanguageContext.Provider, { value: 'es' }, view));
  expect(en).toContain('Save · Version 3 · update supply');
  expect(es).toContain('Save · Versión 3 · actualizar suministro');
});

it('keeps reply codes local and preserves ordinary data that happens to match an error label', async () => {
  for (const [code, expected] of [
    ['sop_stage', 'Los revisores asignados deben firmar en orden.'],
    ['task_duplicate', 'Este empleado ya tiene esta comprobación'],
    ['skills_locked', 'No quedan intentos.'],
    ['kanban_pending', 'Esta tarjeta ya espera revisión.'],
    ['stale_lean', 'Alguien cambió este registro.'],
    ['constructor', 'Este registro cambió.'],
    ['unknown_earlier_code', 'Este registro cambió.'],
  ]) {
    call.mockResolvedValueOnce(reply({ error: code }, 409));
    const rejection = await lean
      .cards(owner, { card_ids: ['BIN-A'] }, signal)
      .catch((e: unknown) => e);
    if (!(rejection instanceof LeanRejection) || !rejection.localized)
      throw Error('Missing translated rejection');
    expect(issueText(rejection.localized, uiText('es'))).toContain(expected);
    expect(issueText(rejection.message, uiText('es'))).toBe(rejection.message);
    expect(issueText(rejection.localized, uiText('en'))).toBe(rejection.message);
  }
});

it('recovers sharing and stopping a live matrix in either language without printing a link', () => {
  const address = 'https://example.invalid/private-only';
  for (const days of [7, null]) {
    const command: Recovery['command'] = {
      kind: 'skills-board',
      id: 'req',
      scope: 'skills',
      send: vi.fn(),
      body: JSON.stringify({ matrix_id: 'BAY-4', days, confirmed: true, link: address }),
    };
    const receipt = {
      contract: 'companion-v1' as const,
      context,
      revision: '2',
      outcome: 'saved' as const,
      reference: address,
    };
    const states: Recovery[] = [
      { status: 'unconfirmed', command },
      { status: 'verified', command, receipt },
      { status: 'rejected', command, message: address },
    ];
    for (const recovery of states) {
      const view = createElement(LeanRecovery, { owner, recovery });
      const en = renderToStaticMarkup(view);
      const es = renderToStaticMarkup(
        createElement(UiLanguageContext.Provider, { value: 'es' }, view),
      );
      expect(en).toContain(days ? 'Share live matrix · BAY-4' : 'Stop sharing live matrix · BAY-4');
      expect(es).toContain(
        days
          ? 'Compartir la matriz en vivo · BAY-4'
          : 'Dejar de compartir la matriz en vivo · BAY-4',
      );
      if (recovery.status === 'verified')
        expect(es).toContain(
          days ? 'Matriz en vivo compartida' : 'Se dejó de compartir la matriz en vivo',
        );
      expect(en + es).not.toContain(address);
    }
  }
});

it.each(['open', 'close'] as const)(
  'keeps a lost phone %s unverified if a code expires before replay',
  async (action) => {
    const pair_id = 'C' + 'B'.repeat(24);
    const scope = {
      procedure_id: 'TEST',
      expected_revision: '0',
      expected_status: null,
      language: 'en',
      folder: null,
      step: 1,
      spaces: 3,
      max_bytes: 100,
      draft_sha256: 'd'.repeat(64),
    };
    const body = {
      pair_id,
      scope,
      action,
      ...(action === 'open' && { ticket_sha256: 'b'.repeat(64) }),
    };
    call.mockResolvedValueOnce(
      reply({
        ...ok,
        outcome: 'saved',
        reference: pair_id,
        revision: action === 'open' ? '2' : '1',
      }),
    );
    await expect(lean.sopPair(owner, body, signal)).rejects.toThrow(/receipt/);
    const first = call.mock.calls[0][1]!;
    expect(first.path).toBe('/lean/sop-pair');
    call.mockResolvedValueOnce(reply({ error: 'sop_pair' }, 409));
    await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/phone link/);
    expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
    expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
    const recovery = owner.commands.snapshot()!;
    const view = createElement(LeanRecovery, { owner, recovery });
    const en = renderToStaticMarkup(view);
    const es = renderToStaticMarkup(
      createElement(UiLanguageContext.Provider, { value: 'es' }, view),
    );
    expect(en).toContain('A new code replaces it.');
    expect(es).toContain('Un código nuevo lo reemplaza.');
    expect(en + es).not.toContain(scope.draft_sha256);
    expect(en + es).not.toContain('b'.repeat(64));
    expect(en + es).not.toContain('Save declined');
    const revision = action === 'open' ? '1' : '2';
    call.mockResolvedValueOnce(reply({ ...ok, outcome: 'saved', reference: pair_id, revision }));
    await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject({
      reference: pair_id,
      revision,
    });
    expect(owner.commands.snapshot()?.status).toBe('verified');
  },
);

it('accepts only the reviewed company mark revision and its own receipt on retry', async () => {
  const change = {
    expected_revision: '2',
    brand: { name: 'Practice Works' },
    note: 'Practice only',
  };
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'sop_configured', reference: 'Feedback', revision: '3' }),
  );
  await expect(lean.sopSetBrand(owner, change, signal)).rejects.toThrow();
  const sent = call.mock.calls[0][1]!;
  expect(sent.path).toBe('/lean/sop-set-brand');
  expect(sent.commandId).toBeTruthy();
  expect(JSON.parse(String(sent.body))).toEqual({ ...change, expected_context: context });
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'sop_configured', reference: 'Brand', revision: '3' }),
  );
  expect((await owner.commands.retry(owner, signal)).reference).toBe('Brand');
  expect(call.mock.calls[1][1]).toMatchObject({ body: sent.body, commandId: sent.commandId });
});

it('previews access without a write, then binds the command and retry to the reviewed policy', async () => {
  const proposed = {
    reader_print: false,
    groups: [{ name: 'Weld', tags: ['Floor'], members: [] }],
  };
  const reviewed = 'b'.repeat(64);
  const change = { expected_revision: '2', reason: 'Hold at station', proposed, reviewed };
  call.mockResolvedValueOnce(reply({ ...ok, preview: { digest: reviewed }, revision: '2' }));
  const preview = await lean.sopAccess(owner, { proposed }, signal);
  expect(preview.preview?.digest).toBe(reviewed);
  expect(call.mock.calls[0][1]).toMatchObject({ path: '/lean/sop-access', commandId: '' });
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(lean.sopSetAccess(owner, change, signal)).rejects.toThrow(/confirmed/);
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'sop_configured', reference: 'Procedures', revision: '3' }),
  );
  expect((await owner.commands.retry(owner, signal)).outcome).toBe('sop_configured');
  const sent = call.mock.calls[1][1]!;
  expect(sent.path).toBe('/lean/sop-set-access');
  expect(sent.commandId).toBeTruthy();
  expect(JSON.parse(String(sent.body))).toEqual({ ...change, expected_context: context });
  expect(call.mock.calls[2][1]).toMatchObject({ body: sent.body, commandId: sent.commandId });
});

it('reads one site team using only the signed preview path and no command ID', async () => {
  const proposed = { members: ['reader-2'], tags: ['Local'] };
  call.mockResolvedValueOnce(reply({ ...ok, site: 'North', revision: '6' }));
  const result = await lean.sopSiteTeam(owner, { site: 'North', proposed }, signal);
  expect(result.site).toBe('North');
  const request = call.mock.calls[0][1]!;
  expect(request).toMatchObject({ path: '/lean/sop-site-team', commandId: '' });
  expect(JSON.parse(String(request.body))).toEqual({
    expected_context: context,
    site: 'North',
    proposed,
  });
});

it.each(['lean_missing', 'sop_site'])(
  'does not treat a site permission failure before a receipt read as a declined save (%s)',
  async (error) => {
    const proposed = { members: ['reader-2'], tags: ['Private tag'] };
    const change = {
      site: 'Private site',
      proposed,
      reviewed: 'e'.repeat(64),
      expected_revision: '6',
      confirmed: true as const,
      reason: 'Private reason',
    };
    call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
    await expect(lean.sopSetSiteTeam(owner, change, signal)).rejects.toThrow(/confirmed/);
    const sent = call.mock.calls[0][1]!;
    expect(sent.path).toBe('/lean/sop-set-site-team');
    call.mockResolvedValueOnce(reply({ error }, 409));
    await expect(owner.commands.retry(owner, signal)).rejects.toThrow();
    const recovery = owner.commands.snapshot()!;
    expect(recovery.status).toBe('unconfirmed');
    const html = renderToStaticMarkup(createElement(LeanRecovery, { owner, recovery }));
    expect(html).not.toMatch(/reader-2|Private/);
    expect(call.mock.calls[1][1]).toMatchObject({ body: sent.body, commandId: sent.commandId });
    call.mockResolvedValueOnce(
      reply({ ...ok, outcome: 'sop_configured', reference: 'Site team', revision: '7' }),
    );
    expect((await owner.commands.retry(owner, signal)).reference).toBe('Site team');
    expect(call.mock.calls[2][1]).toMatchObject({ body: sent.body, commandId: sent.commandId });
  },
);

it('sends a passive scan through the existing service and never sends an automatic purchase', async () => {
  call.mockResolvedValueOnce(reply({ ...ok, items: [], history: [], next_offset: null }));
  expect((await lean.cards(owner, { card_ids: ['BIN-A'] }, signal)).items).toEqual([]);
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({ path: '/lean/cards', commandId: '' }),
  );
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    expected_context: context,
    card_ids: ['BIN-A'],
  });
  expect(call).toHaveBeenCalledTimes(1);
});

it('reads the service day again on returning to an assessment, including older services', async () => {
  const query = { employee_id: 'E-1', skill_id: 'GAUGE', offset: 0 };
  const file = { ...ok, events: [], next_offset: null };
  call.mockResolvedValueOnce(reply({ ...file, today: '2026-12-24' }));
  expect((await latestTraining(owner, query, signal)).today).toBe('2026-12-24');
  call.mockResolvedValueOnce(reply({ ...file, today: '2026-12-25' }));
  expect((await latestTraining(owner, query, signal)).today).toBe('2026-12-25');
  call.mockResolvedValueOnce(reply(file));
  call.mockResolvedValueOnce(reply({ ...ok, items: [], next_offset: null, today: '2026-12-26' }));
  expect((await latestTraining(owner, query, signal)).today).toBe('2026-12-26');
  expect(call.mock.calls.map(([, params]) => params?.path)).toEqual([
    '/lean/skill-history',
    '/lean/skill-history',
    '/lean/skill-history',
    '/lean/skills',
  ]);
});

it('retains the same pull identity for an explicit retry of an uncertain result', async () => {
  const command = {
    action: 'request' as const,
    card_id: 'BIN-A',
    version: '3',
    expected_event: '0',
  };
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(lean.refill(owner, command, signal)).rejects.toThrow(/confirmed/);
  expect(call).toHaveBeenCalledTimes(1);
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'existing', reference: 'BIN-A/3/1', revision: '1' }),
  );
  expect(confirmed).not.toHaveBeenCalled();
  expect((await owner.commands.retry(owner, signal)).outcome).toBe('existing');
  expect(confirmed).toHaveBeenCalledTimes(1);
  const first = call.mock.calls[0][1];
  expect(first?.commandId).toMatch(/^[a-f0-9-]{36}$/);
  expect(call.mock.calls[1][1]).toEqual(first);
  expect(first?.path).toBe('/lean/refill');
});

it('locks a lost pass across Back and replays the same pinned answers even after a newer approval', async () => {
  const work = {
    action: 'run' as const,
    procedure_id: 'INS-10',
    revision: '2',
    expected_current: '3',
    language: 'en',
    ...operationFields({ job: 'J55', operation: 'Finish ', operationId: 1 }),
    serial: 'S-1',
    answers: [
      { step: 1, value: 'pass' },
      { step: 2, value: '13.5' },
    ],
    note: 'Left edge',
  };
  const receipt = reply({ ...ok, outcome: 'recorded', reference: 'R55', revision: '2' });
  const original = { ...owner, scope: 'pinned' };
  const settled = vi.fn();
  const controller = new AbortController();
  let acknowledge!: (receipt: ReturnType<typeof reply>) => void;
  call.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const first = lean.record(original, work, controller.signal, settled).catch((e: unknown) => e);
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  controller.abort();
  const recovery = owner.commands.snapshot()!;
  expect(Object.isFrozen(recovery.command)).toBe(true);
  expect(recovery).toMatchObject({
    status: 'unconfirmed',
    command: { scope: 'pinned', id: call.mock.calls[0][1]?.commandId },
  });
  const back = { ...owner, scope: 'other-link' };
  work.answers[1].value = '14';
  work.expected_current = '4';
  const html = renderToStaticMarkup(createElement(LeanRecovery, { owner: back, recovery }));
  for (const text of [
    'Revision 2',
    'submission was 3',
    'J55',
    'Operation 1',
    'S-1',
    'pass',
    '13.5',
    'Left edge',
    'Verify original save',
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(/<input|<textarea|<select|Record checks/);
  await expect(lean.record(back, work, signal)).rejects.toThrow(/original save/);
  expect(call).toHaveBeenCalledTimes(1);
  call.mockResolvedValueOnce(receipt);
  const retry = owner.commands.retry(back, signal);
  await expect(owner.commands.retry(back, signal)).rejects.toThrow(/in progress/);
  await expect(retry).resolves.toMatchObject({ reference: 'R55' });
  expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
  expect(JSON.parse(String(call.mock.calls[1][1]?.body))).toMatchObject({
    revision: '2',
    expected_current: '3',
    operation_id: 1,
    answers: [
      { step: 1, value: 'pass' },
      { step: 2, value: '13.5' },
    ],
  });
  acknowledge(receipt);
  expect(await first).toMatchObject({ name: 'AbortError' });
  expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reference: 'R55' }));
  expect(owner.commands.snapshot()).toMatchObject({
    status: 'verified',
    receipt: { reference: 'R55' },
  });
  expect(call).toHaveBeenCalledTimes(2);
});

it('keeps the original assessment across repeated uncertainty and releases a rejected draft for review', async () => {
  const values = {
    employee_id: 'E-10',
    skill_id: 'GAUGE',
    expected_version: '3',
    assessment: {
      assessed_on: '2026-12-24',
      kind: 'observed' as const,
      level: 2,
      evidence: 'Read 13.5',
    },
  };
  const discard = vi.fn();
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(lean.assess(owner, values, signal, discard)).rejects.toThrow(/confirmed/);
  values.assessment.assessed_on = '2026-12-25';
  await expect(lean.assess(owner, values, signal)).rejects.toThrow(/original save/);
  call.mockResolvedValueOnce(reply({ ...ok }));
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/receipt/);
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  call.mockResolvedValueOnce(reply({ error: 'stale_lean' }, 409));
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/changed/);
  expect(owner.commands.snapshot()?.status).toBe('rejected');
  expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
  expect(call.mock.calls[2]).toEqual(call.mock.calls[0]);
  expect(discard).not.toHaveBeenCalled();
  owner.commands.clear();
  call.mockResolvedValueOnce(reply({ error: 'lean_skill_date' }, 409));
  await expect(lean.assess(owner, values, signal)).rejects.toThrow(/assessment date/);
  expect(owner.commands.snapshot()).toBeNull();
});

it('never replays after an identity change or locks a write aborted before dispatch', async () => {
  const body = { cards: [{ key: 'BIN-10', version: '2' }] };
  const before = new AbortController();
  const unsent = lean.labels(owner, body, before.signal);
  before.abort();
  await expect(unsent).rejects.toMatchObject({ name: 'AbortError' });
  expect(call).not.toHaveBeenCalled();
  expect(owner.commands.snapshot()).toBeNull();
  call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503));
  await expect(lean.labels(owner, body, signal)).rejects.toThrow(/confirmed/);
  const other = { ...owner, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1010' } };
  await expect(owner.commands.retry(other, signal)).rejects.toThrow(/access/);
  expect(owner.lost).toHaveBeenCalledOnce();
  expect(owner.commands.snapshot()).toBeNull();
  expect(call).toHaveBeenCalledTimes(1);
});

it('treats a broken acknowledgment or a pre-receipt routing check as unverified', async () => {
  const body = {
    procedure_id: 'INS-10',
    revision: '3',
    expected_current: '3',
    action: 'read' as const,
    language: 'en',
    ...operationFields({ job: 'WO-1234567890ABCDEF', operation: 'Finish', operationId: 1 }),
  };
  call.mockResolvedValueOnce(reply({}));
  await expect(lean.record(owner, body, signal)).rejects.toThrow(/confirmed/);
  expect(owner.lost).not.toHaveBeenCalled();
  call.mockResolvedValueOnce(reply({ error: 'lean_operation' }, 409));
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/assignment/);
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  call.mockResolvedValueOnce(reply({ error: 'sop_assignee' }, 409));
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(
    /supervisor who can review this job/,
  );
  expect(owner.commands.snapshot()?.status).toBe('unconfirmed');
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'recorded', reference: 'R-1', revision: '3' }),
  );
  await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject({ reference: 'R-1' });
  expect(call.mock.calls[3]).toEqual(call.mock.calls[0]);
});

it('sends the full operation name and numeric ID on both hold lookup and recording', async () => {
  const operation = 'Finish ' + 'x'.repeat(249);
  const work = {
    procedure_id: 'INS-10',
    revision: '3',
    ...operationFields({ job: 'J55', operation, operationId: 2 }),
  };
  call.mockResolvedValue(reply({ ...ok, outcome: 'recorded', reference: 'R55', revision: '3' }));
  await lean.procedure(owner, work, signal);
  await lean.record(
    owner,
    { ...work, action: 'read', expected_current: '4', language: 'en' },
    signal,
  );
  expect(call.mock.calls.map(([, params]) => params?.path)).toEqual([
    '/lean/procedure',
    '/lean/record-procedure',
  ]);
  for (const [, params] of call.mock.calls) {
    expect(JSON.parse(String(params?.body))).toMatchObject({
      procedure_id: 'INS-10',
      revision: '3',
      job: 'J55',
      operation,
      operation_id: 2,
    });
  }
});

it('explains a linked revision pause returned after the operator entered work', async () => {
  call.mockResolvedValueOnce(reply({ error: 'sop_link' }, 409));
  await expect(
    lean.record(
      owner,
      {
        procedure_id: 'SETUP',
        revision: '1',
        expected_current: '1',
        language: 'en',
        operation: 'Inspect',
        job: 'J55',
        action: 'run',
        answers: [{ step: 1, value: 'pass' }],
      },
      signal,
    ),
  ).rejects.toThrow(/Work paused.*retain your answers/);
  expect(owner.lost).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
});

it('drops another employee’s result and reports revoked authority', async () => {
  call.mockResolvedValueOnce(
    reply({ ...ok, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1010' } }),
  );
  await expect(lean.skills(owner, {}, signal)).rejects.toThrow(/access/i);
  call.mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await expect(lean.procedures(owner, {}, signal)).rejects.toThrow(/access/i);
  expect(owner.lost).toHaveBeenCalledTimes(2);
  await expect(lean.cards({ ...owner, valid: () => false }, {}, signal)).rejects.toThrow(/access/i);
  expect(call).toHaveBeenCalledTimes(2);
});

it('sends a later supply correction against the current refill event without another pull', async () => {
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'reordered', reference: 'BIN-A/3/1', revision: '3' }),
  );
  const change = {
    card_id: 'BIN-A',
    version: '3',
    expected_event: '2',
    action: 'update_supply' as const,
    reference: 'PO 74 line 4',
    expected_date: '2027-01-13',
  };
  const receipt = await lean.refill(owner, change, signal);
  expect(receipt.reference).toBe('BIN-A/3/1');
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]?.path).toBe('/lean/refill');
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    ...change,
    expected_context: context,
  });
});

it('uses exactly the declared routes, context and command headers for every page', async () => {
  const id = 'SOP-1';
  const record = { procedure_id: id, revision: '2' };
  const skill = { employee_id: 'E-01', skill_id: 'S1' };
  const card = {
    card_id: 'BIN-1',
    part_number: 'P-1',
    stock_unit: 'EA',
    area: 'Stores',
    bin: 'A1',
    source_kind: 'move' as const,
    source: 'Paint',
    trigger: '20',
    refill: '40',
  };
  call.mockResolvedValue(reply({ ...ok, outcome: 'saved', revision: '2', reference: id }));
  await lean.cards(owner, { show: 'open' }, signal);
  await lean.procedures(owner, { operation: 'Inspect' }, signal);
  await lean.procedure(owner, record, signal);
  await lean.log(owner, { procedure_id: id, open_only: true }, signal);
  await lean.skills(owner, { station: 'Bay 3' }, signal);
  await lean.history(owner, skill, signal);
  await lean.saveCards(owner, { rows: [{ expected_version: '0', card }] }, signal);
  await lean.labels(owner, { cards: [{ key: 'BIN-1', version: '1' }] }, signal);
  await lean.refill(
    owner,
    { card_id: 'BIN-1', version: '1', expected_event: '1', action: 'refill' },
    signal,
  );
  call.mockResolvedValueOnce(reply({ ...ok, outcome: 'draft', revision: '2', reference: id }));
  await lean.saveProcedure(
    owner,
    {
      expected_revision: '1',
      expected_status: 'approved',
      content: {
        procedure_id: id,
        title: 'Identify part',
        station: 'Bay 3',
        language: 'en',
        revision_note: 'Change',
        steps: [{ title: 'Position', instruction: 'Read the label', expected: 'Part matches' }],
        requires_reverification: false,
      },
    },
    signal,
  );
  await lean.review(
    owner,
    { ...record, decision: 'approve', reviewed_languages: ['en'], note: 'Read' },
    signal,
  );
  call.mockResolvedValueOnce(
    reply({ ...ok, outcome: 'recorded', revision: record.revision, reference: 'R1' }),
  );
  await lean.record(
    owner,
    { ...record, action: 'feedback', expected_current: '2', language: 'en', note: 'Review' },
    signal,
  );
  await lean.resolve(owner, { ...record, record_id: 'R1', resolution: 'Reviewed' }, signal);
  await lean.target(
    owner,
    {
      expected_version: '0',
      target: {
        ...skill,
        skill: 'Inspect',
        employee: 'Test',
        level: 2,
        station: 'Bay 3',
        shift: 'Day',
      },
    },
    signal,
  );
  await lean.assess(
    owner,
    {
      ...skill,
      expected_version: '1',
      assessment: { assessed_on: '2026-01-01', level: 2, kind: 'observed', evidence: 'Confirmed' },
    },
    signal,
  );
  const endpoints = [
    'cards',
    'procedures',
    'procedure',
    'procedure-log',
    'skills',
    'skill-history',
    'save-cards',
    'confirm-labels',
    'refill',
    'save-procedure',
    'review-procedure',
    'record-procedure',
    'resolve-record',
    'save-target',
    'assess',
  ];
  expect(call.mock.calls).toHaveLength(endpoints.length);
  const keys = new Set();
  for (const [index, [method, params]] of call.mock.calls.entries()) {
    expect(method).toBe('service.http');
    expect(params?.path).toBe('/lean/' + endpoints[index]);
    expect(JSON.parse(String(params?.body)).expected_context).toEqual(context);
    if (index < 6) expect(params?.commandId).toBe('');
    else {
      expect(params?.commandId).toMatch(/^[a-f0-9-]{36}$/);
      keys.add(params?.commandId);
    }
  }
  expect(keys.size).toBe(9);
});
