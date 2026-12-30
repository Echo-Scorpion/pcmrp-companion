import { expect, it } from 'vitest';
import { handoffFrom, handoffProblem, sendHandoff, stage } from './handoff';
import { routingProblem } from './approval';

const saved = {
  contributors: [{ name: 'Robin', sid: 'r' }],
  ordered: true,
  unavailable: [],
  note: 'Check Spanish warning',
};

it('keeps a shared draft when revising but starts a new conversation after approval', () => {
  const next = handoffFrom(saved, 'draft');
  expect(sendHandoff(next, 2, true)).toEqual({
    contributors: ['r'],
    ordered: true,
    note: saved.note,
  });
  expect(sendHandoff(handoffFrom(saved, 'approved'), 2, true)).toEqual({ ordered: true });
  expect(sendHandoff(handoffFrom(saved, 'approved'), 1, true)).toEqual({});
  expect(sendHandoff(handoffFrom(undefined), 2, false)).toBeUndefined();
});

it('catches removed supervisors, duplicates and blanks before a save', () => {
  const next = handoffFrom(saved, 'draft');
  const people = new Map([['r', 'Robin']]);
  expect(handoffProblem(next, people)).toBeFalsy();
  expect(handoffProblem(next, new Map())).toMatch(/available/);
  expect(handoffProblem({ ...next, contributors: ['', 'r'] }, people)).toBeTruthy();
  expect(handoffProblem({ ...next, contributors: ['r', 'r'] }, people)).toBeTruthy();
});

it('holds the second reviewer until their turn and keeps the original author independent', () => {
  const people = [
    { sid: 'r', name: 'Robin' },
    { sid: 'j', name: 'Jordan' },
  ];
  expect(stage(saved, people, 0, 'j')).toEqual({ turn: false, next: 'Robin' });
  expect(stage(saved, people, 1, 'j')).toEqual({ turn: true, next: 'Jordan' });
  expect(stage(undefined, people, 0, 'j').turn).toBe(true);
  expect(
    routingProblem(
      { independent: true, required: [], rules: ['Gauge'], authors: ['r'], unavailable: [] },
      ['r'],
      'j',
    ),
  ).toMatch(/author/);
});
