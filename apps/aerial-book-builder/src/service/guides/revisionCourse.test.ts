import { expect, it } from 'vitest';
import {
  blueCopy,
  redCopy,
  revisionPractice,
  withdrawalNote,
} from '../../../tests/e2e/guideRevisionFixture';
import { recording } from './recordings';
import { revisionCourse } from './revisionCourse';

const current = { procedure_id: 'INS-10', revision: '3' };
const withdrawal = {
  ...current,
  revision: '2',
  copy_id: blueCopy,
  expected_version: '2',
  action: 'withdrawn',
  note: withdrawalNote,
};
function practice() {
  const fixture = revisionPractice();
  return {
    ...fixture,
    read: (path: string, data: object) =>
      fixture.handle('/lean/' + path, JSON.stringify(data)).data,
    withdraw: (overrides = {}) =>
      fixture.handle(
        '/lean/sop-placement',
        JSON.stringify({ ...withdrawal, ...overrides }),
        'test',
      ),
  };
}

it('shows a complete eight to twelve minute job, with the physical check before recording a withdrawal', () => {
  const clip = recording('course-revision-followup')!;
  expect(clip.duration).toBeGreaterThanOrEqual(480);
  expect(clip.duration).toBeLessThanOrEqual(720);
  const transcript = clip.chapters.map((cue) => cue.text).join(' ');
  expect(transcript).toMatch(/Cancel.*both pages.*Record withdrawal/);
});

it('names Print preview in both replacement instructions before tracking another copy', () => {
  const instructions = revisionCourse.guide.steps.find(
    ([title]) => title === 'Prepare a replacement without issuing it',
  )?.[1];
  expect(instructions).toContain('**Print preview** and **Track a paper copy**');
  const clip = recording('course-revision-followup')!;
  const transcript = clip.chapters.map((cue) => cue.text).join(' ');
  expect(transcript).toMatch(/Open Print preview.*Track a paper copy/);
});

it('keeps the linked revision distinct from current, and counts skill targets separately from people', () => {
  const { read, writes } = practice();
  expect(read('procedures', { search: 'INS-01' })).toMatchObject({ items: [] });
  expect(read('procedure', { procedure_id: 'ASSEMBLY-2', revision: '5' })).toMatchObject({
    content: { steps: [{ link: { procedure_id: 'INS-10', revision: '2' } }] },
    links_changed: [current],
  });
  expect(read('procedure', { ...current, revision: '2' })).toMatchObject({
    selected: { revision: '2' },
    current,
    content: { steps: [{}, { instruction: 'Measure the clip gap.' }] },
  });
  expect(read('sop-impact', current)).toMatchObject({
    training: [
      { target: { employee_id: 'E-1' }, gaps: ['reverify'] },
      { target: { employee_id: 'E-1' }, gaps: [] },
    ],
    tasks: [
      { missed: true, was_started: false },
      { missed: false, was_started: true },
    ],
    copies: [
      { copy_id: blueCopy, status: 'placed' },
      { copy_id: redCopy, status: 'issued' },
    ],
  });
  expect(writes).toEqual([]);
});

it('only removes the matched set from active work after the simulated visit and leaves a trace', () => {
  const { read, withdraw, confirmTakenDown, writes } = practice();
  expect(withdraw().status).toBe(409);
  confirmTakenDown();
  for (const change of [
    { copy_id: redCopy },
    { revision: '3' },
    { expected_version: '1' },
    { action: 'placed' },
    { note: '' },
  ]) {
    expect(withdraw(change).status).toBe(409);
  }
  expect(writes).toEqual([]);
  expect(withdraw().status).toBe(200);
  expect(withdraw().status).toBe(409);
  expect(read('sop-impact', current)).toMatchObject({
    copies: [{ copy_id: redCopy, status: 'issued' }],
  });
  expect(read('sop-copies', { search: blueCopy })).toMatchObject({ items: [] });
  expect(read('sop-copies', { search: blueCopy, include_withdrawn: true })).toMatchObject({
    items: [
      {
        copy_id: blueCopy,
        status: 'withdrawn',
        events: [
          { action: 'issued' },
          { action: 'placed' },
          { action: 'withdrawn', note: withdrawalNote },
        ],
      },
    ],
  });
  expect(writes).toEqual([blueCopy]);
});
