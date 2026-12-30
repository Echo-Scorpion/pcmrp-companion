import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { SkillCoverage } from './generated/types.gen';
import { UiLanguageContext, uiText } from './interfaceLanguage';
import { LeanDraftContext } from './leanDrafts';
import { LeanCommands } from './leanCommands';
import type { LeanOwner } from './leanClient';
import { SkillsLesson } from './SkillsLesson';
import { SkillsMine } from './SkillsQueue';
import { readLesson, type SkillsDetail } from './skillsClient';
import { targetLessons, type LessonRoute } from './skillsLearner';
import { blankCourse, blankItem, trainingCode } from './skillsTools';

const read = vi.hoisted(() => vi.fn());
vi.mock('./leanHooks', async () => ({
  ...(await vi.importActual<typeof import('./leanHooks')>('./leanHooks')),
  useLeanData: read,
}));

const owner: LeanOwner = {
  commands: new LeanCommands(vi.fn()),
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1002',
  },
  supervise: false,
  purchasing: false,
  procedures: false,
  valid: () => true,
  lost: vi.fn(),
};
const person = { employee: 'Casey', employee_id: '001', station: 'Bench', shift: 'Day' };
const skill = { skill_id: 'CLIP', skill: 'Fit a clip', level: 3 };
const today = '2026-12-28';
const slip = 'TR/ABC123456789';
const code = trainingCode(slip)!;
const fromSlip: LessonRoute = { view: 'lesson', review: false, code };
const drawing = { skill_id: 'DRAW', skill: 'Check drawing', material: 'Read the revision number.' };
type Language = 'en' | 'es';
const words = {
  en: {
    waiting: 'Waiting for a trainer. Show your work to a Skills supervisor.',
    more: 'You can work on another item while you wait.',
    today: 'Arrange a renewal today.',
  },
  es: {
    waiting: 'En espera de un instructor. Muestre su trabajo a un supervisor de Competencias.',
    more: 'Mientras espera puede avanzar en otro elemento.',
    today: 'Programe una renovación hoy.',
  },
};

const gap: SkillCoverage = {
  target: { ...person, ...skill },
  level: null,
  version: '1',
  assessed_on: null,
  expires_on: null,
  current_revision: null,
  assessed_revision: null,
  reverify_since: null,
  gaps: ['unassessed'],
};

function render(language: Language, screen: ReactElement, data: unknown) {
  read.mockClear();
  read.mockImplementation((_owner, _reader, _body, enabled = true) => ({
    data: enabled ? data : undefined,
    reload: vi.fn(),
  }));
  return renderToStaticMarkup(
    createElement(UiLanguageContext.Provider, { value: language }, screen),
  );
}

function lesson(other: 'none' | 'blocked' | 'open'): SkillsDetail {
  const items = [{ ...blankItem(), ...skill, material: 'Show the trainer how the clip seats.' }];
  if (other !== 'none') items.push({ ...blankItem(), ...drawing });
  const course = {
    ...blankCourse(),
    course_id: 'CLIPS',
    title: 'Clip fitting',
    sections: [{ title: 'Getting started', items }],
  };
  return {
    today,
    course,
    assignment: {
      ...person,
      code,
      title: course.title,
      course_id: course.course_id,
      revision: '1',
      version: '2',
      assigned_at: '2026-12-27T09:00:00Z',
      updated_at: '2026-12-28T09:00:00Z',
      due_on: today,
      planned_on: null,
      total: items.length,
      skill_ids: items.map((item) => item.skill_id),
      waiting: 1,
      locked: 0,
      done: 0,
      archived: false,
      cancelled: false,
    },
    results: items.map(({ skill_id }) => ({
      skill_id,
      state: skill_id === skill.skill_id ? 'waiting' : 'open',
      attempts: skill_id === skill.skill_id ? 1 : 0,
      remaining: skill_id === skill.skill_id ? 0 : 1,
      score: null,
      feedback: null,
      completed_on: null,
      expires_on: null,
    })),
    events: [],
    earlier_submissions: [],
    next_offset: null,
    qr: [],
    blocked: other === 'blocked' ? { DRAW: 'Procedure unavailable' } : {},
    own: true,
  };
}

it.each(['en', 'es'] as const)(
  'offers another activity only when the learner can continue the course (%s)',
  (language) => {
    const t = uiText(language);
    const { waiting, more } = words[language];
    const resume = t('Continue course');
    function show(data: SkillsDetail, route: LessonRoute = fromSlip, selected = skill.skill) {
      const screen = createElement(SkillsLesson, { owner, go: vi.fn(), route });
      const html = render(language, screen, data);
      expect(read).toHaveBeenCalledWith(
        owner,
        readLesson,
        expect.objectContaining({ code, review: false }),
      );
      expect(html).toContain(slip);
      expect(html).toContain(`0 ${t('of')} ${data.assignment.total} ${t('items complete')}`);
      expect(html).toContain(`aria-label="${selected}"`);
      return html;
    }

    for (const state of ['none', 'blocked'] as const) {
      const html = show(lesson(state));
      expect(html).toContain(waiting);
      expect(html).not.toContain(more);
      expect(html).not.toContain(resume);
      if (state === 'blocked') expect(html).toContain(t('Check course'));
    }

    // A slip opens the first available exercise. The target link revisits the waiting one.
    const data = lesson('open');
    const direct = show(data, fromSlip, drawing.skill);
    expect(direct).not.toContain(waiting);
    const [{ route }] = targetLessons([data.assignment], gap);
    const active = show(data, route);
    expect(active).toContain(`${waiting} ${more}`);
    expect(active).toContain(`${resume} · <bdi>${drawing.skill}</bdi>`);

    // A cancellation while viewing the same activity must remove both actions.
    const closed = show({ ...data, assignment: { ...data.assignment, cancelled: true } }, route);
    expect(closed).toContain(t('Cancelled'));
    expect(closed).not.toContain(waiting);
    expect(closed).not.toContain(more);
    expect(closed).not.toContain(resume);
  },
);

it.each(['en', 'es'] as const)(
  'distinguishes renewal today from future, expired and unavailable qualifications (%s)',
  (language) => {
    const t = uiText(language);
    const sameDay = words[language].today;
    const future = t('Arrange a renewal before');
    function show(expires_on: string, gaps: SkillCoverage['gaps'] = []) {
      const target: SkillCoverage = {
        ...gap,
        level: skill.level,
        version: '2',
        assessed_on: '2026-11-28',
        expires_on,
        gaps,
      };
      const html = render(language, createElement(SkillsMine, { owner, go: vi.fn() }), {
        today,
        linked: true,
        targets: [target],
        assignments: [],
      });
      expect(html).toContain(skill.skill);
      expect(html).toContain(`${t('· Expires')} ${expires_on}`);
      return html;
    }

    const lastDay = show(today);
    expect(lastDay).toContain(t('Meets target'));
    expect(lastDay).toContain(sameDay);
    expect(lastDay).not.toContain(future);

    const upcoming = show('2026-12-29');
    expect(upcoming).toContain(`${future} 2026-12-29.`);
    expect(upcoming).not.toContain(sameDay);

    const expired = show('2026-12-27', ['expired']);
    expect(expired).toContain(t('Ask your supervisor for a renewal.'));
    const blocked = show(today, ['unavailable']);
    expect(blocked).toContain(t('Ask your supervisor to check the procedure link and access.'));
    for (const html of [expired, blocked]) {
      expect(html).not.toContain(sameDay);
      expect(html).not.toContain(future);
    }
  },
);

it('keeps a supervisor draft only for the reviewed assignment when the session moves across New Year', () => {
  const values = new Map<string, unknown>();
  const book = { scope: 'skills-review', values };
  const screen = createElement(
    LeanDraftContext.Provider,
    { value: book },
    createElement(SkillsLesson, {
      owner: { ...owner, supervise: true },
      route: { view: 'lesson', code, review: true },
      go: vi.fn(),
    }),
  );
  function show(version: string, planned: string) {
    const data = lesson('none');
    data.own = false;
    data.assignment = {
      ...data.assignment,
      version,
      planned_on: planned,
      due_on: '2027-01-04',
      waiting: 0,
    };
    data.results[0] = { ...data.results[0], state: 'open', attempts: 0, remaining: 1 };
    return render('en', screen, data);
  }

  // Observe the real lookup instead of encoding either the old key or the fix.
  // An open item has no trainer decision, leaving only the assignment form.
  const lookups = vi.spyOn(values, 'has');
  const initial = show('2', '2026-12-31');
  const slot = lookups.mock.calls.find(([key]) => key.includes('"skills-check"'))?.[0];
  lookups.mockRestore();
  if (!slot) throw new Error('The supervisor form did not open its draft.');
  expect(initial).toContain('value="2026-12-31"');
  values.set(slot, {
    action: 'reschedule',
    version: '2',
    planned: '2026-12-31',
    due: '2027-01-06',
    note: 'Extend the deadline only',
    signature: { name: 'Alex Example', ink: [] },
  });
  const same = show('2', '2026-12-31');
  expect(same).toContain('value="2027-01-06"');
  expect(same).toContain('value="Alex Example"');

  const moved = show('3', '2027-01-01');
  expect(moved).toContain('Session 2027-01-01');
  expect(moved).toContain('value="2027-01-01"');
  expect(moved).toContain('value="2027-01-04"');
  expect(moved).not.toContain('value="2026-12-31"');
  expect(moved).not.toContain('value="2027-01-06"');
  expect(moved).not.toContain('Alex Example');
  expect(moved).not.toContain('Extend the deadline only');
});
