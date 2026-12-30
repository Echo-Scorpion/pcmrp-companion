import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SkillCoverage } from './generated/types.gen';
import { SkillGrid, TrainingEvidence } from './SkillGrid';
import {
  assessmentProblem,
  datedAssessment,
  matrixRows,
  skillReasons,
  targetProblem,
} from './skillCoverage';

const inspected: SkillCoverage = {
  version: '2',
  level: 2,
  assessed_on: '2025-10-01',
  expires_on: '2026-12-23',
  assessed_revision: '2',
  current_revision: '4',
  reverify_since: '3',
  gaps: ['below_target', 'expired', 'reverify'],
  target: {
    employee_id: 'E-1',
    employee: 'Casey',
    skill_id: 'INS',
    skill: 'Inspection',
    level: 3,
    station: 'Bay A',
    shift: 'Day',
    procedure_id: 'SOP-A',
  },
};

it('groups by stable employee identity and shift, highlights coverage gaps without inventing other qualifications', () => {
  const other: SkillCoverage = {
    ...inspected,
    target: {
      ...inspected.target,
      employee_id: 'E-2',
      skill_id: 'FINAL',
      shift: 'Night',
      skill: 'Final check',
    },
  };
  expect(matrixRows([inspected, other]).employees).toHaveLength(2);
  const html = renderToStaticMarkup(
    createElement(SkillGrid, { rows: [inspected, other], open: () => {} }),
  );
  for (const text of [
    'E-1',
    'E-2',
    'Bay A',
    'Inspection',
    'Final check',
    'Expired',
    'Re-verify',
    'Below target',
  ])
    expect(html).toContain(text);
  expect(skillReasons({ ...inspected, gaps: [], level: 3 })).toEqual(['Meets target']);
  expect(skillReasons({ ...inspected, gaps: ['unavailable'] })).toEqual(['Procedure unavailable']);
});

it('tracks a practical appointment separately from the deadline and preserves an existing past date for review', () => {
  const target = { ...inspected.target, planned_on: '2026-12-24', due_on: '2026-12-27' };
  expect(targetProblem(target, '2026-12-25')).toMatch(/today/);
  expect(targetProblem(target, '2026-12-25', '2026-12-24')).toBeNull();
  expect(targetProblem({ ...target, planned_on: '2026-12-28' }, '2026-12-25')).toMatch(
    /target date/,
  );
  expect(targetProblem({ ...target, planned_on: '2026-12-27' }, '2026-12-25')).toBeNull();
  const html = renderToStaticMarkup(
    createElement(SkillGrid, {
      rows: [{ ...inspected, planned_on: target.planned_on, target }],
      open: () => {},
    }),
  );
  expect(html).toContain('Planned · 2026-12-24');
});

it('advances an untouched date overnight and keeps manually supplied dates and evidence', () => {
  const draft = {
    level: 3,
    kind: 'observed' as const,
    evidence: 'Pass on fixture B',
    expires_on: '2027-01-10',
    procedure_id: 'SOP-A',
    procedure_revision: '4',
    trainer: 'Sample trainer',
  };
  const yesterday = datedAssessment(draft, '2026-12-24');
  const today = datedAssessment(draft, '2026-12-25');
  expect(today).toEqual({ ...draft, assessed_on: '2026-12-25' });
  expect(assessmentProblem(inspected, today, '2026-12-25')).toBeNull();
  expect(datedAssessment(yesterday, '2026-12-25')).toEqual(yesterday);
  expect(datedAssessment({ ...draft, assessed_on: '' }, '2026-12-25').assessed_on).toBe('');
});

it('requires an exact applicable SOP and preserves original evidence after changes', () => {
  const evidence = {
    assessed_on: '2025-10-01',
    expires_on: '2026-12-23',
    evidence: 'Rig B with trainer',
    trainer: 'Sample trainer',
    level: 2,
    kind: 'observed' as const,
    procedure_id: 'SOP-A',
    procedure_revision: '2',
  };
  expect(assessmentProblem(inspected, evidence, '2026-12-24')).toMatch(/current revision/);
  expect(
    assessmentProblem(inspected, { ...evidence, procedure_revision: '4' }, '2026-12-24'),
  ).toBeNull();
  expect(
    assessmentProblem(inspected, { ...evidence, assessed_on: '2026-12-25' }, '2026-12-24'),
  ).toMatch(/today/);
  const html = renderToStaticMarkup(
    createElement(TrainingEvidence, {
      events: [
        {
          version: '2',
          recorded_at: '2025-10-01T00:00:00Z',
          recorded_by: 'Assessor',
          target: inspected.target,
          assessment: evidence,
        },
      ],
    }),
  );
  for (const label of [
    'Rig B with trainer',
    'Sample trainer',
    'Assessor',
    'SOP-A',
    'Revision 2',
    '2026-12-23',
  ])
    expect(html).toContain(label);
  expect(html).not.toContain('Revision 4');
});

it('never uses the last name as a shared heading for an ambiguous skill ID', () => {
  const first: SkillCoverage = { ...inspected, gaps: [] };
  const second: SkillCoverage = {
    ...first,
    target: { ...first.target, employee_id: 'E-2', skill: 'Welding' },
  };
  for (const rows of [
    [first, second],
    [second, first],
  ]) {
    const html = renderToStaticMarkup(createElement(SkillGrid, { rows, open: () => {} }));
    const [head, body] = html.split('</thead>');
    expect(head).toContain('Check skill name');
    expect(head).not.toContain('Welding');
    expect(head).not.toContain('Inspection');
    expect(body).toContain('Welding');
    expect(body).toContain('Inspection');
    expect(body).not.toContain('Meets target');
  }
  expect(
    matrixRows([first, { ...second, target: { ...second.target, skill: 'INSPECTION' } }]).skills,
  ).toEqual([['INS', 'Inspection']]);
  const filtered = renderToStaticMarkup(
    createElement(SkillGrid, { rows: [{ ...first, gaps: ['name_conflict'] }], open: () => {} }),
  );
  expect(filtered).toContain('Check skill name');
  expect(filtered).toContain('Inspection');
});

it('requires a fresh assessment on or after the last mandatory approval day, including after a typo fix', () => {
  const row = { ...inspected, reverify_on: '2026-12-23' };
  const evidence = {
    assessed_on: '2026-12-22',
    kind: 'observed' as const,
    level: 3,
    evidence: 'Observed independently',
    procedure_id: 'SOP-A',
    procedure_revision: '4',
  };
  expect(assessmentProblem(row, evidence, '2026-12-24')).toContain('2026-12-23');
  expect(
    assessmentProblem(row, { ...evidence, assessed_on: '2026-12-23' }, '2026-12-24'),
  ).toBeNull();
});
