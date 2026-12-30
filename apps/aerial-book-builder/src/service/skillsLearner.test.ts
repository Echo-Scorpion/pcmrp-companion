import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SkillCoverage } from './generated/types.gen';
import { UiLanguageContext } from './interfaceLanguage';
import type { SkillsAssignment, SkillsItem, SkillsResult } from './skillsClient';
import { SkillsLessonItems } from './SkillsLessonItems';
import { lessonPlan, targetLessons, type LessonPlan } from './skillsLearner';
import { assignmentGroups, inFocus } from './skillsProgress/grouping';
import { blankCourse, blankItem } from './skillsTools';

const ids = ['CARD', 'GAP', 'PRINT'];
const states: SkillsResult['state'][] = ['open', 'done', 'waiting', 'locked'];
const access = { procedures: true, documents: true };
const items: SkillsItem[] = ids.map((skill_id, index) => ({
  ...blankItem(),
  skill_id,
  skill: ['Find card', 'Read gap', 'Check drawing'][index],
  material: 'Read the sample.',
  level: index + 1,
  check: 'quiz',
  questions: [{ prompt: 'Where?', choices: ['Inside', 'Outside'] }],
  ...(index === 1 ? { procedure_id: 'READ', procedure_revision: '3' } : {}),
  ...(index === 2 ? { manual: { code: 'DOC', revision: '4', sha256: 'a'.repeat(64) } } : {}),
}));
const course = {
  ...blankCourse(),
  title: 'At the bench',
  course_id: 'BAY',
  show_failures: false,
  sections: [
    { title: 'Start', items: items.slice(0, 1) },
    { title: 'Practice', items: items.slice(1) },
  ],
};

function detail(statuses: SkillsResult['state'][]): Parameters<typeof lessonPlan>[0] {
  const assignment: SkillsAssignment = {
    employee_id: '001',
    employee: 'Casey',
    station: 'Line',
    shift: 'Day',
    code: 'A'.repeat(12),
    course_id: 'BAY',
    title: course.title,
    version: '4',
    revision: '1',
    assigned_at: '2026-05-01T10:00:00Z',
    updated_at: '2026-05-02T10:00:00Z',
    due_on: null,
    planned_on: null,
    cancelled: false,
    archived: false,
    skill_ids: ids,
    total: ids.length,
    done: statuses.filter((state) => state === 'done').length,
    waiting: statuses.filter((state) => state === 'waiting').length,
    locked: statuses.filter((state) => state === 'locked').length,
  };
  const results = statuses.map(
    (state, i): SkillsResult => ({
      skill_id: ids[i],
      state,
      attempts: 1,
      remaining: state === 'locked' ? 0 : 1,
      score: state === 'done' || state === 'waiting' ? 1 : null,
      feedback: null,
      completed_on: state === 'done' ? '2026-05-02' : null,
      expires_on: null,
    }),
  );
  return { assignment, course, results, blocked: {} };
}

const gap: SkillCoverage = {
  target: {
    employee_id: '001',
    employee: 'Casey',
    station: 'Line',
    shift: 'Day',
    skill_id: 'GAP',
    skill: 'Read gap',
    level: 2,
  },
  gaps: ['unassessed'],
  version: '1',
  level: null,
  assessed_on: null,
  expires_on: null,
  current_revision: null,
  assessed_revision: null,
  reverify_since: null,
};

it('opens the requested target even when another item is first and two courses contain the skill', () => {
  const first = detail(['open', 'done', 'open']);
  const second = detail(['open', 'open', 'open']);
  second.assignment = { ...second.assignment, code: 'B'.repeat(12), revision: '2' };
  const other = { ...first.assignment, code: 'C'.repeat(12), employee_id: '0010' };
  const history = { ...other, employee_id: '001', cancelled: true };
  const finished = detail(['done', 'done', 'done']).assignment;
  const unrelated = { ...first.assignment, skill_ids: ['CARD', 'GAP-2', 'PRINT'] };
  for (const ordered of [
    [first, second],
    [second, first],
  ]) {
    const rows = [
      other,
      ordered[0].assignment,
      history,
      unrelated,
      { ...other, employee_id: '001', archived: true },
      finished,
      ordered[1].assignment,
    ];
    const links = targetLessons(rows, gap);
    expect(links.map((link) => link.row)).toEqual(ordered.map((item) => item.assignment));
    links.forEach(({ route }, index) => {
      expect(route).toMatchObject({
        view: 'lesson',
        code: ordered[index].assignment.code,
        review: false,
      });
      const plan = lessonPlan(ordered[index], access, route.review, route.initialSkill);
      expect(plan?.selected.item.skill_id).toBe('GAP');
      expect(plan?.selected.result).toEqual(ordered[index].results[1]);
    });
    expect(targetLessons(rows, { ...gap, gaps: [] })).toEqual([]);
    expect(targetLessons(rows, { ...gap, target: { ...gap.target, archived: true } })).toEqual([]);
  }
});

it('selects work in teaching order and offers only accessible follow-ups for every three-item state', () => {
  for (const card of states)
    for (const gauge of states)
      for (const drawing of states) {
        const status = [card, gauge, drawing];
        for (let available = 0; available < 8; available++) {
          const rights = { procedures: !!(available & 2), documents: !!(available & 4) };
          const data = detail(status);
          if (!(available & 1)) data.blocked.CARD = 'Instruction changed';
          // Reordering results must not reorder the issued sections.
          data.results.reverse();
          const open = ids.filter((_, i) => available & (1 << i) && status[i] === 'open');
          const reviewable = ids.filter(
            (_, i) => available & (1 << i) && ['waiting', 'locked'].includes(status[i]),
          );
          const automatic = lessonPlan(data, rights, false, '');
          expect(
            automatic?.sections.flatMap((s) => s.entries.map((e) => e.result.skill_id)),
          ).toEqual(ids);
          if (open.length) expect(automatic?.selected.item.skill_id).toBe(open[0]);
          const supervisor = lessonPlan(data, rights, true, '');
          expect(supervisor?.next).toBeUndefined();
          if (reviewable.length) expect(supervisor?.selected.item.skill_id).toBe(reviewable[0]);
          for (const [i, id] of ids.entries()) {
            const plan = lessonPlan(data, rights, false, id);
            expect(plan?.selected.result.state).toBe(status[i]);
            expect(plan?.selected.unavailable).toBe(!(available & (1 << i)));
            expect(plan?.next?.item.skill_id).toBe(open.includes(id) ? undefined : open[0]);
          }
        }
      }
});

it('refuses missing duplicate or unrelated course results instead of opening a different skill', () => {
  for (const id of ids) {
    const data = detail(['open', 'open', 'open']);
    const rest = data.results.filter((result) => result.skill_id !== id);
    for (const results of [
      [],
      rest,
      [...rest, rest[0]],
      [...rest, { ...rest[0], skill_id: 'GAP-2' }],
      [...data.results, rest[0]],
    ]) {
      expect(lessonPlan({ ...data, results }, access, false, id)).toBeNull();
    }
    expect(lessonPlan(data, access, false, id + '-2')).toBeNull();
  }
});

function render(plan: LessonPlan, assignment: SkillsAssignment, language: 'en' | 'es') {
  return renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: language },
      createElement(SkillsLessonItems, {
        assignment,
        plan,
        openSkill: () => {},
        region: null,
        review: false,
        children: 'Work area',
      }),
    ),
  );
}

it('renders one pressed course control and a private retry instruction without disclosing the grade', () => {
  for (const score of [null, 0])
    for (const language of ['en', 'es'] as const) {
      const data = detail(['open', 'waiting', 'locked']);
      data.results[0].score = score;
      const plan = lessonPlan(data, access, false, 'CARD')!;
      const html = render(plan, data.assignment, language);
      expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
      expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
      const region = html.match(/aria-controls="([^"]+)"/)?.[1];
      expect(region).toBeTruthy();
      expect(html).toContain('id="' + region + '"');
      expect(html).toContain('role="region"');
      expect(html).toMatch(/tabindex="-1"/i);
      expect(html).toContain('aria-label="Find card"');
      expect(html).toContain(language === 'es' ? 'Elementos del curso' : 'Course items');
      expect(html).toContain(language === 'es' ? 'instrucciones' : 'Read the instructions again');
      expect(html).not.toMatch(/score|puntuaci|0 of 1|0 de 1/i);
      data.results[0].attempts = 0;
      expect(lessonPlan(data, access, false, 'CARD')?.retryHint).toBe(false);
      data.results[0].attempts = 1;
      data.results[0].score = 1;
      expect(lessonPlan(data, access, false, 'CARD')?.retryHint).toBe(false);
    }
});

it('never calls blocked or closed work ready and keeps a reachable lesson for a waiting learner', () => {
  for (const state of ['waiting', 'locked', 'done'] as const) {
    const data = detail([state, 'open', 'open']);
    data.blocked.GAP = 'Ask a trainer';
    const plan = lessonPlan(data, access, false, 'CARD')!;
    const html = render(plan, data.assignment, 'en');
    expect(html).toContain('Check course');
    expect(html).toContain('Continue course · <bdi>Check drawing</bdi>');
    for (const closed of [{ archived: true }, { cancelled: true }]) {
      const assignment = { ...data.assignment, ...closed };
      const record = lessonPlan({ ...data, assignment }, access, false, 'CARD')!;
      expect(render(record, assignment, 'en')).not.toMatch(/Ready|Continue course/);
    }
  }
});

it('conserves each active item and each history record under either progress grouping', () => {
  // Generate a signed queue from item states, then count items directly,
  // independently of the summary arithmetic used by the group view.
  const samples: { row: SkillsAssignment; status: SkillsResult['state'][] }[] = [];
  for (const card of states)
    for (const gauge of states)
      for (const drawing of states) {
        const status = [card, gauge, drawing];
        const n = samples.length;
        const row = {
          ...detail(status).assignment,
          code: n.toString(16).toUpperCase().padStart(12, '0'),
          employee_id: ['001', '0010', '01'][n % 3],
          course_id: ['BAY', 'BAY-2'][n % 2],
          revision: String(n + 1),
          assigned_at: new Date(Date.UTC(2026, 4, 1, 0, n)).toISOString(),
          cancelled: n % 5 === 0,
          archived: n % 7 === 0,
        };
        samples.push({ row, status });
      }
  for (const size of [0, 1, 2, 19, 20, 21, 63, 64]) {
    const inputs = samples.slice(0, size);
    const rows = inputs.map(({ row }) => row);
    for (const by of ['course', 'person'] as const) {
      const field = by === 'course' ? 'course_id' : 'employee_id';
      const groups = assignmentGroups(rows, by);
      expect(assignmentGroups([...rows].reverse(), by)).toEqual(groups);
      expect(groups.map((g) => g.id).sort()).toEqual(
        [...new Set(rows.map((r) => r[field]))].sort(),
      );
      for (const group of groups) {
        const all = inputs.filter(({ row }) => row[field] === group.id);
        const active = all.filter(({ row }) => !row.cancelled && !row.archived);
        const items = active.flatMap((entry) => entry.status);
        expect(rows.filter((r) => inFocus(r, { by, id: group.id }))).toEqual(
          all.map(({ row }) => row),
        );
        expect(group.history).toBe(all.length - active.length);
        expect(group.assignments).toBe(active.length);
        expect(group.completed).toBe(
          active.filter(({ status }) => status.every((s) => s === 'done')).length,
        );
        expect(group.total).toBe(items.length);
        for (const state of states)
          expect(group[state]).toBe(items.filter((s) => s === state).length);
      }
    }
  }
});
