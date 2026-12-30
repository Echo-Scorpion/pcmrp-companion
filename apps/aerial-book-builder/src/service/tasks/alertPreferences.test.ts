import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import type { TaskAlertReport } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { LeanCommands } from '../leanCommands';
import { UiLanguageContext } from '../interfaceLanguage';
import { notice, readPreview, savePreference, topicNotice } from './alertPreferences';
import { AlertPreview, ReminderChoices } from './TaskAlerts';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const owner: LeanOwner = {
  context,
  supervise: false,
  procedures: true,
  purchasing: false,
  valid: () => true,
  commands: new LeanCommands(),
  lost: vi.fn(),
};
const report: TaskAlertReport = {
  context,
  contract: 'companion-v1',
  scope: 'off',
  preview: 'mine',
  revision: '0',
  checked_at: '2026-12-25T00:10:00Z',
  relay_bound: false,
  last_accepted_at: null,
  missed: 2,
  held: 0,
  first_on: '2026-12-24',
  last_on: '2026-12-24',
  message: notice,
};
const reply = (data: object) => ({
  status: 200,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify({ context, contract: 'companion-v1', ...data })),
});
const signal = new AbortController().signal;
beforeEach(() => {
  call.mockReset();
  owner.commands = new LeanCommands();
});

it('reads a private preview and keeps station dates intact without any destination or send control', async () => {
  call.mockResolvedValueOnce(reply(report));
  const data = await readPreview(owner, {}, signal);
  expect(call).toHaveBeenCalledTimes(1);
  const shown = renderToStaticMarkup(createElement(AlertPreview, { report: data }));
  expect(shown).toContain('Dec 24, 2026');
  expect(shown).toContain('an approved relay and a verified work address');
  expect(shown).toContain(notice);
  const spanish = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(AlertPreview, { report: data }),
    ),
  );
  expect(spanish).toContain('dirección de correo de trabajo verificada');
  expect(spanish).toContain('Dec 24, 2026');
  expect(spanish).toContain(notice);
  for (const html of [shown, spanish]) {
    expect(html).not.toMatch(/S-1-5|<input|<button|href=|Send now|mailto:|@/i);
  }
});

it('refuses a team preview without supervisor rights and rejects unexpected private data or dates', async () => {
  await expect(readPreview(owner, { preview: 'team' }, signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  for (const bad of [
    { preview: 'team' },
    { held: 1 },
    { message: 'Employee name' },
    { first_on: '2026-12-26' },
    { missed: -1 },
    { last_on: null },
  ]) {
    call.mockResolvedValueOnce(reply({ ...report, ...bad }));
    await expect(readPreview(owner, { preview: 'mine' }, signal)).rejects.toThrow();
  }
});

it('rechecks the same signed choice before opt-in, then requires the corresponding receipt', async () => {
  call.mockResolvedValueOnce(reply({ ...report, revision: '1', scope: 'mine' }));
  await expect(savePreference(owner, report, 'mine', signal)).rejects.toThrow(/changed/);
  expect(call).toHaveBeenCalledTimes(1);
  call
    .mockResolvedValueOnce(reply(report))
    .mockResolvedValueOnce(
      reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '1' }),
    );
  await expect(savePreference(owner, report, 'mine', signal)).resolves.toMatchObject({
    revision: '1',
  });
  expect(call).toHaveBeenCalledTimes(3);
});

it('blocks scope escalation and still permits switching off after supervisor access is removed', async () => {
  await expect(savePreference(owner, report, 'team', signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  const previous = { ...report, scope: 'team' as const, revision: '3' };
  call
    .mockResolvedValueOnce(reply(previous))
    .mockResolvedValueOnce(
      reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '4' }),
    );
  await expect(savePreference(owner, previous, 'off', signal)).resolves.toMatchObject({
    revision: '4',
  });
});

const link = 'a'.repeat(64);
function personal(): TaskAlertReport {
  return {
    ...report,
    topics: [],
    training_only: true,
    training_link: link,
    missed: 0,
    first_on: null,
    last_on: null,
    topic_message: topicNotice,
    available_topics: [
      { topic: 'training_due', count: 2 },
      { topic: 'training_expired', count: 1 },
    ],
  };
}

it('shows only the signed personal training counts and never prints the profile token', async () => {
  const learner = { ...owner, procedures: false };
  call.mockResolvedValueOnce(reply(personal()));
  const data = await readPreview(learner, { training_only: true }, signal);
  const show = createElement(ReminderChoices, {
    report: data,
    selected: ['training_due'],
    toggle: vi.fn(),
  });
  const rendered = renderToStaticMarkup(show);
  expect(rendered).toContain('Training due or expiring within 7 days');
  expect(rendered).toContain('Expired qualifications');
  expect(rendered).toContain('checked=""');
  expect(rendered).not.toMatch(/approvals|returned|review procedures|S-1-5|mailto:|a{64}/i);
  const spanish = renderToStaticMarkup(
    createElement(UiLanguageContext.Provider, { value: 'es' }, show),
  );
  expect(spanish).toContain('7 días');
  const message = renderToStaticMarkup(
    createElement(AlertPreview, { report: data, extended: true }),
  );
  expect(message).toContain(topicNotice);
  expect(message).not.toContain('missed checks');
  await expect(readPreview(learner, {}, signal)).rejects.toThrow();
  await expect(
    readPreview(learner, { training_only: true, preview: 'mine' }, signal),
  ).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);
});

it('rejects missing, duplicate, unrecognized or unauthorized reminder preview fields', async () => {
  for (const extra of [
    { training_only: false },
    { training_link: undefined },
    { training_link: 'x'.repeat(64) },
    { topic_message: 'Private name' },
    { available_topics: [{ topic: 'approvals', count: 2 }] },
    { available_topics: [{ topic: 'reports', count: 2 }] },
    { available_topics: [{ topic: 'training_due', count: -1 }] },
    {
      available_topics: [
        { topic: 'training_due', count: 1 },
        { topic: 'training_due', count: 1 },
      ],
    },
    { topics: ['training_expired', 'training_expired'] },
    { topics: ['reviews'] },
    { missed: 2, first_on: report.first_on, last_on: report.last_on },
    { scope: 'mine' },
  ]) {
    call.mockResolvedValueOnce(reply({ ...personal(), ...extra }));
    await expect(readPreview(owner, { training_only: true }, signal)).rejects.toThrow();
  }
  call.mockResolvedValueOnce(
    reply({
      ...report,
      topics: [],
      topic_message: topicNotice,
      available_topics: [{ topic: 'returns', count: 1 }],
    }),
  );
  await expect(readPreview(owner, {}, signal)).rejects.toThrow();
});

it('rechecks active training links before saving and refuses a previous choice after relinking or revocation', async () => {
  const learner = { ...owner, procedures: false };
  const original = personal();
  await expect(savePreference(learner, original, 'off', signal, ['reviews'])).rejects.toThrow();
  await expect(savePreference(learner, original, 'team', signal, [])).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  for (const change of [
    { training_link: 'b'.repeat(64) },
    { topics: ['training_expired'] },
    { relay_bound: true },
    { available_topics: [], training_link: undefined },
  ]) {
    call.mockResolvedValueOnce(reply({ ...original, ...change }));
    await expect(
      savePreference(learner, original, 'off', signal, ['training_due']),
    ).rejects.toThrow();
  }
  expect(call).toHaveBeenCalledTimes(4);
  call
    .mockResolvedValueOnce(reply(original))
    .mockResolvedValueOnce(
      reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '1' }),
    );
  await expect(
    savePreference(learner, original, 'off', signal, ['training_due']),
  ).resolves.toMatchObject({ revision: '1' });
  expect(call).toHaveBeenCalledTimes(6);
});

it('keeps feedback on revisions I wrote separate from my reviews, task alerts and training', async () => {
  const lead = { ...owner, supervise: true };
  const preview: TaskAlertReport = {
    ...report,
    topics: [],
    topic_message: topicNotice,
    available_topics: [{ topic: 'reviews', count: 0 }],
    author_feedback: { count: 2, enabled: false },
  };
  call.mockResolvedValueOnce(reply(preview));
  const data = await readPreview(lead, {}, signal);
  const panel = createElement(ReminderChoices, {
    report: data,
    selected: [],
    toggle: vi.fn(),
    openFeedback: vi.fn(),
  });
  const rendered = renderToStaticMarkup(panel);
  expect(rendered).toContain('Feedback on approved revisions I wrote · 2');
  expect(rendered).toContain('Review feedback');
  expect(rendered).not.toMatch(/checked=""|mailto:|S-1-5/);
  call.mockResolvedValueOnce(reply(preview));
  await expect(readPreview(owner, {}, signal)).rejects.toThrow();
  call.mockResolvedValueOnce(reply({ ...personal(), author_feedback: preview.author_feedback }));
  await expect(readPreview(lead, { training_only: true }, signal)).rejects.toThrow();
  call
    .mockResolvedValueOnce(reply(preview))
    .mockResolvedValueOnce(
      reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '1' }),
    );
  await savePreference(lead, data, 'off', signal, ['feedback']);
  expect(JSON.parse(String(call.mock.calls.at(-1)?.[1]?.body))).toEqual({
    expected_context: context,
    expected_revision: '0',
    scope: 'off',
    topics: [],
    author_feedback: true,
  });
});

it('preserves the older alert wire format and refuses changed or malformed author previews', async () => {
  const lead = { ...owner, supervise: true };
  const legacy: TaskAlertReport = {
    ...report,
    topics: [],
    topic_message: topicNotice,
    available_topics: [{ topic: 'reviews', count: 0 }],
  };
  const fresh = { ...legacy, author_feedback: { count: 2, enabled: false } };
  await expect(savePreference(lead, legacy, 'off', signal, ['feedback'])).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  for (const value of [
    null,
    {},
    { count: -1, enabled: false },
    { count: 2, enabled: 'yes' },
    { count: null, enabled: true },
    { count: 2, enabled: false, note: 'private' },
  ]) {
    call.mockResolvedValueOnce(reply({ ...legacy, author_feedback: value }));
    await expect(readPreview(lead, {}, signal)).rejects.toThrow();
  }
  for (const current of [
    legacy,
    { ...legacy, author_feedback: { count: 3, enabled: false } },
    { ...legacy, author_feedback: { count: 2, enabled: true } },
  ]) {
    call.mockResolvedValueOnce(reply(current));
    await expect(savePreference(lead, fresh, 'off', signal, ['feedback'])).rejects.toThrow();
  }
  expect(call.mock.calls.every(([, request]) => request?.path === '/lean/task-alerts')).toBe(true);
  const paused = {
    ...legacy,
    available_topics: [],
    author_feedback: { count: null, enabled: true },
  };
  call
    .mockResolvedValueOnce(reply(paused))
    .mockResolvedValueOnce(
      reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '1' }),
    );
  await savePreference(owner, paused, 'off', signal, []);
  expect(JSON.parse(String(call.mock.calls.at(-1)?.[1]?.body)).author_feedback).toBe(false);
});

it('does not silently drop supervisor topics if access changes during opt-in', async () => {
  const lead = { ...owner, supervise: true };
  const previous: TaskAlertReport = {
    ...report,
    topics: ['returns'],
    available_topics: [
      { topic: 'approvals', count: 1 },
      { topic: 'returns', count: 2 },
      { topic: 'reviews', count: 3 },
    ],
    topic_message: topicNotice,
  };
  call.mockResolvedValueOnce(reply({ ...previous, topics: [], available_topics: [] }));
  await expect(
    savePreference(lead, previous, 'mine', signal, ['approvals', 'returns']),
  ).rejects.toThrow(/changed/);
  expect(call).toHaveBeenCalledTimes(1);
});

it('preserves every independent topic subset across task scopes and refuses stale consent', async () => {
  const topics = ['approvals', 'returns', 'reviews', 'training_due', 'training_expired'] as const;
  for (const scope of ['mine', 'team', 'off'] as const) {
    for (let mask = 0; mask < 64; mask++) {
      const selected = topics.filter((_, index) => mask & (1 << index));
      const choices = mask & 32 ? [...selected, 'feedback' as const] : selected;
      const lead = { ...owner, supervise: true, commands: new LeanCommands() };
      const previous: TaskAlertReport = {
        ...report,
        preview: scope === 'team' ? 'team' : 'mine',
        topics: [],
        topic_message: topicNotice,
        training_link: link,
        available_topics: topics.map((topic, count) => ({ topic, count })),
        author_feedback: { count: 0, enabled: false },
      };
      call.mockReset();
      call.mockResolvedValueOnce(reply({ ...previous, revision: '1' }));
      await expect(savePreference(lead, previous, scope, signal, choices)).rejects.toThrow(
        /changed/,
      );
      expect(call).toHaveBeenCalledTimes(1);
      expect(call.mock.calls[0][1]?.path).toBe('/lean/task-alerts');
      call
        .mockResolvedValueOnce(reply(previous))
        .mockResolvedValueOnce(
          reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '1' }),
        );
      await savePreference(lead, previous, scope, signal, choices);
      expect(call).toHaveBeenCalledTimes(3);
      const command = call.mock.calls[2][1];
      expect(command?.path).toBe('/lean/task-set-alerts');
      expect(JSON.parse(String(command?.body))).toEqual({
        expected_context: context,
        expected_revision: '0',
        scope,
        topics: selected,
        ...(mask & 24 ? { training_link: link } : {}),
        ...(mask & 32 ? { author_feedback: true } : {}),
      });
    }
  }
});

const week = {
  enabled: false,
  week_of: '2026-12-21',
  matrices: 2,
  planned: 3,
  expiring: 4,
  overdue: 1,
  attention: 5,
};
function weeklyPreview(): TaskAlertReport {
  return {
    ...personal(),
    training_link: undefined,
    available_topics: [],
    weekly_summary: week,
  };
}

it('offers owners a weekly count without needing a personal link or showing any names', async () => {
  const lead = { ...owner, supervise: true, procedures: false };
  call.mockResolvedValueOnce(reply(weeklyPreview()));
  const result = await readPreview(lead, { training_only: true }, signal);
  const panel = createElement(ReminderChoices, {
    report: result,
    selected: [],
    toggle: vi.fn(),
    weekly: true,
    onWeekly: vi.fn(),
    openSchedule: vi.fn(),
  });
  const english = renderToStaticMarkup(panel);
  expect(english).toContain('Email me a weekly training summary');
  expect(english).toContain('checked=""');
  expect(english).toContain('Review training');
  expect(english).toMatch(/Planned.*3.*Expiring.*4.*Overdue.*1.*Needs attention.*5/);
  expect(english).not.toMatch(/S-1-5|mailto:|link your account|a{64}/i);
  const spanish = renderToStaticMarkup(
    createElement(UiLanguageContext.Provider, { value: 'es' }, panel),
  );
  expect(spanish).toContain('resumen semanal');
  expect(spanish).not.toContain('Email me');
});

it('preserves independent owner and learner consent for every pair of personal reminder choices', async () => {
  for (const enabled of [false, true]) {
    for (let mask = 0; mask < 4; mask++) {
      const lead = { ...owner, supervise: true, procedures: false, commands: new LeanCommands() };
      const previous = { ...personal(), weekly_summary: { ...week, enabled } };
      const topics = (['training_due', 'training_expired'] as const).filter(
        (_, i) => mask & (1 << i),
      );
      call.mockReset();
      call
        .mockResolvedValueOnce(reply(previous))
        .mockResolvedValueOnce(
          reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '1' }),
        );
      await savePreference(lead, previous, 'off', signal, topics, !enabled);
      expect(call).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(call.mock.calls[1][1]?.body))).toEqual({
        expected_context: context,
        expected_revision: '0',
        scope: 'off',
        training_only: true,
        topics,
        weekly_summary: !enabled,
        ...(mask ? { training_link: link } : {}),
      });
    }
  }
});

it('refuses summaries outside Skills, unauthorized counts, invalid dates and private fields', async () => {
  const lead = { ...owner, supervise: true, procedures: false };
  for (const change of [
    { planned: -1 },
    { expiring: 0.5 },
    { overdue: null },
    { attention: undefined },
    { enabled: 'yes' },
    { matrices: 0 },
    { matrices: Number.MAX_SAFE_INTEGER + 1 },
    { week_of: '2026-12-22' },
    { week_of: '2026-02-29' },
    { employee: 'Unexpected name' },
  ]) {
    call.mockResolvedValueOnce(
      reply({ ...weeklyPreview(), weekly_summary: { ...week, ...change } }),
    );
    await expect(readPreview(lead, { training_only: true }, signal)).rejects.toThrow();
  }
  call.mockResolvedValueOnce(reply({ ...report, weekly_summary: week }));
  await expect(readPreview(owner, {}, signal)).rejects.toThrow();
  call.mockResolvedValueOnce(reply(weeklyPreview()));
  await expect(readPreview(owner, { training_only: true }, signal)).rejects.toThrow();
  await expect(savePreference(owner, report, 'off', signal, [], true)).rejects.toThrow();
});

it('cancels a new weekly opt-in if the preview, permissions or approved destination changed', async () => {
  const lead = { ...owner, supervise: true, procedures: false };
  const previous = weeklyPreview();
  for (const change of [
    { weekly_summary: undefined },
    { weekly_summary: { ...week, enabled: true } },
    { weekly_summary: { ...week, planned: 5 } },
    { weekly_summary: { ...week, matrices: 1 } },
    { weekly_summary: { ...week, week_of: '2026-12-28' } },
    { relay_bound: true },
  ]) {
    call.mockReset();
    call.mockResolvedValueOnce(reply({ ...previous, ...change }));
    await expect(savePreference(lead, previous, 'off', signal, [], true)).rejects.toThrow();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0][1]?.path).toBe('/lean/task-alerts');
  }
});

it('lets a former owner stop a paused weekly summary without subscribing again', async () => {
  const learner = { ...owner, procedures: false };
  const paused = {
    ...weeklyPreview(),
    weekly_summary: {
      ...week,
      enabled: true,
      matrices: 0,
      planned: 0,
      expiring: 0,
      overdue: 0,
      attention: 0,
    },
  };
  const screen = renderToStaticMarkup(
    createElement(ReminderChoices, {
      report: paused,
      selected: [],
      toggle: vi.fn(),
      weekly: true,
      onWeekly: vi.fn(),
    }),
  );
  expect(screen).toContain('Weekly summaries are paused');
  expect(screen).not.toContain('Review training');
  call
    .mockResolvedValueOnce(reply(paused))
    .mockResolvedValueOnce(
      reply({ outcome: 'sop_configured', reference: 'Task alerts', revision: '1' }),
    );
  await savePreference(learner, paused, 'off', signal, [], false);
  expect(JSON.parse(String(call.mock.calls[1][1]?.body)).weekly_summary).toBe(false);
});
