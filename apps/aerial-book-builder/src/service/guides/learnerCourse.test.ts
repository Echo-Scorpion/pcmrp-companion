import { expect, it } from 'vitest';
import { example, learnerCase, sid } from '../../../tests/e2e/guideLearnerFixture';
import type { UserAccessResponse } from '../generated/types.gen';
import type { SkillsDetail } from '../skillsClient';
import { guideAccessFor } from './guideAccess';
import { catalogFor } from './guideCatalog';
import { findGuides } from './guideSearch';
import { recording } from './recordings';

const person: UserAccessResponse = {
  contract: 'companion-v1',
  context: { actor_sid: sid, instance_id: 'practice' },
  role: 'Operator',
  permissions: {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    purchasing: false,
  },
  systems: { revision: '1', enabled: ['skills'], supervised: [] },
};

it('helps a learner open a typed slip and recover a locked quiz in the Handbook', () => {
  const desk = catalogFor(guideAccessFor(person), person);
  for (const query of ['lost training slip', 'no attempts left', 'quiz locked']) {
    expect(findGuides(desk.manualIndex, query, 'skills')[0]?.id, query).toBe(
      'handbook-skills-slip',
    );
  }
  const article = desk.chapters.get('handbook-skills-slip')!;
  const detail = (name: string) => article.steps.find(([title]) => title === name)?.[1] ?? '';
  const open = detail('Open the assignment');
  expect(open).toMatch(/Scan or type a training code.*Open slip.*Scan code.*Use code.*Open slip/);
  expect(open).toContain('12 characters after TR/');
  expect(open).toContain('Start course');
  const next = detail('Check the next step');
  expect(next).toMatch(/No attempts left.*Needs coaching.*View result.*trainer/);
  expect(next).toMatch(/trainer allows a retry.*Refresh.*Continue course.*Trainer check/);
  expect(article.related).toContain('course-learner');
  expect(desk.byId.has('course-training')).toBe(false);
  expect(desk.chapters.has('handbook-skills-group')).toBe(false);
  expect(next).not.toContain('**Allow one more try**');
});

it('finds the supervisor steps for granting a quiz retry after coaching', () => {
  const coach: UserAccessResponse = {
    ...person,
    systems: { revision: '2', enabled: ['skills'], supervised: ['skills'] },
  };
  const desk = catalogFor(guideAccessFor(coach), coach);
  for (const query of ['allow one more try', 'unlock quiz', 'grant retry']) {
    expect(findGuides(desk.manualIndex, query, 'skills')[0]?.id, query).toBe(
      'handbook-skills-group',
    );
  }
  const article = desk.chapters.get('handbook-skills-group')!;
  const action = article.steps.find(([title]) => title === 'Help someone who has no attempts left');
  expect(action?.[1]).toMatch(
    /Assignments.*Needs coaching.*Check work.*What you saw or what to practice/,
  );
  expect(action?.[1]).toMatch(/Supervisor signature.*confirmation.*Allow one more try.*Saved/);
  expect(article.related).toContain('course-training');
});

it('uses the live Help grants for personal search, video, links and recovery after a role change', () => {
  const desk = catalogFor(guideAccessFor(person), person);
  const chapter = desk.chapters.get('handbook-skills-slip');
  expect(chapter?.related).toContain('course-learner');
  expect(findGuides(desk.manualIndex, 'sign my training slip')[0]?.id).toBe('handbook-skills-slip');
  expect(findGuides(desk.index, 'Fix a short slip code')[0]?.id).toBe('course-learner');
  expect(recording('course-learner')!.duration).toBeGreaterThanOrEqual(360);
  const hidden = [
    'overview-skills',
    'setup-skills',
    'use-skills',
    'course-training',
    'handbook-skills-group',
    'handbook-station-board',
    'course-procedure-training',
  ];
  const ids = [
    ...desk.byId.keys(),
    ...desk.paths.flatMap((path) => path.lessons.map(({ id }) => id)),
    ...desk.recoveryIndex.map(({ guide }) => guide.id),
    ...desk.index.map(({ guide }) => guide.id),
    ...desk.courses.map(({ id }) => id),
  ];
  expect(ids.filter((id) => hidden.includes(id))).toEqual([]);
  const revoked = { ...person, systems: { revision: '2', enabled: [], supervised: [] } };
  const changed = catalogFor(guideAccessFor(revoked), revoked);
  expect(changed.pages).not.toContain('skills');
  expect(changed.byId.has('course-learner')).toBe(false);
  expect(changed.chapters.has('handbook-skills-slip')).toBe(false);
});

it('grades the actual personal submissions, keeps both attempts and waits for a separate trainer', () => {
  const { handle, coach, approve } = learnerCase();
  const request = (action: string, body: object, command?: string) =>
    handle(
      '/lean/skills-' + action,
      JSON.stringify({ expected_context: person.context, code: example.code.slice(3), ...body }),
      command,
    );
  const read = () => request('assignment', { review: false }).data as SkillsDetail;
  const submit = (skill_id: string, answers: number[], expected_version: string) =>
    request(
      'submit',
      {
        skill_id,
        answers,
        expected_version,
        note: null,
        photo: null,
        confirmed: true,
        signature: { name: example.name, ink: [] },
      },
      'submission-' + expected_version,
    );
  expect(request('assignment', { review: true }).status).toBe(403);
  expect(request('assignment', { review: false, code: '0042A1B2C302' }).status).toBe(403);
  expect(request('check', { action: 'approve' }, 'command').status).toBe(403);
  expect(read().course.sections[1].items[0].questions.every((q) => q.correct === undefined)).toBe(
    true,
  );
  expect(submit('TRAY', [], '1').status).toBe(200);
  expect(submit('PAIR', [0, 0], '2').status).toBe(200);
  expect(read().assignment).toMatchObject({ done: 1, locked: 1 });
  expect(submit('PAIR', [1, 0], '3').status).toBe(409);
  coach();
  expect(read().results[1]).toMatchObject({ feedback: example.coaching, remaining: 1 });
  expect(submit('PAIR', [1, 0], '4').status).toBe(200);
  expect(read().assignment).toMatchObject({ done: 1, waiting: 1 });
  approve();
  const saved = read();
  expect(saved.assignment).toMatchObject({ done: 2, waiting: 0 });
  expect(saved.results[1]).toMatchObject({ attempts: 2, expires_on: '2027-05-05' });
  expect(saved.events.filter((event) => event.score !== null).map((event) => event.score)).toEqual([
    2, 1,
  ]);
  expect(saved.events.every((event) => !event.signature && !event.recorded_by)).toBe(true);
});
