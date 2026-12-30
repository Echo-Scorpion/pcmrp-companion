import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SkillsTrainingItem } from '../generated/types.gen';
import { TrainingItemTable } from './TrainingItems';
import { itemHistory } from '../skillsMaterials/reference';

const standalone: SkillsTrainingItem = {
  skill_id: 'LIFT',
  skill: 'Lift permit',
  active_targets: 1,
  procedure_id: null,
  procedure_revision: null,
  course_id: null,
  title: null,
  revision: null,
  level: null,
  check: null,
  trainer_check: null,
  renew_days: null,
};
const linked: SkillsTrainingItem = {
  ...standalone,
  skill_id: 'LIFT2',
  procedure_id: 'INS-10',
  procedure_revision: '3',
  course_id: 'BAY-9',
  title: 'Very first shift',
  revision: '4',
  active_targets: 0,
  level: 3,
  check: 'quiz',
  trainer_check: true,
  renew_days: 30,
};

it('distinguishes a standalone skill from an unassigned course with the same name', () => {
  const html = renderToStaticMarkup(
    createElement(TrainingItemTable, { rows: [standalone, linked], go: () => {} }),
  );
  for (const label of [
    'Lift permit',
    'No course',
    'INS-10',
    'Rev 3',
    'Very first shift',
    'Level 3',
    'Quiz + trainer',
    '30 days',
    'No active targets',
  ]) {
    expect(html).toContain(label);
  }
  expect(html.match(/Assign course/g)).toHaveLength(1);
  expect(html.match(/Review coverage/g)).toHaveLength(2);
  expect(itemHistory(standalone)).toEqual({ skill_id: 'LIFT' });
  expect(itemHistory(linked)).toEqual({ skill_id: 'LIFT2', procedure_id: 'INS-10' });
});

it('keeps sign-offs and renewals explicit even for a trainer-only course', () => {
  const html = renderToStaticMarkup(
    createElement(TrainingItemTable, {
      rows: [{ ...linked, check: 'trainer', renew_days: null }],
      go: () => {},
    }),
  );
  expect(html).toContain('Trainer check');
  expect(html).not.toContain('+ trainer');
  expect(html).toContain('No expiry');
});

it('routes unassigned approved subjects to their one matrix or the chooser without offering a false relink', () => {
  const column = { ...standalone, skill_id: 'LIFT-2', procedure_id: 'LIFT-2', active_targets: 0 };
  const html = renderToStaticMarkup(
    createElement(TrainingItemTable, {
      rows: [
        { ...column, matrix_id: 'BAY-4' },
        { ...column, skill_id: 'SAW', procedure_id: 'SAW' },
      ],
      go: () => {},
      edit: () => {},
    }),
  );
  expect(html).toContain('BAY-4');
  expect(html).toContain('Set targets in matrix');
  expect(html).toContain('Named matrices');
  expect(html).not.toContain('Change material');
  expect(html).not.toContain('Assign course');
  expect(html.match(/Review coverage/g)).toHaveLength(2);
});
