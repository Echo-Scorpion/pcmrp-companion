import { uiText } from '../interfaceLanguage';
import { expect, it } from 'vitest';
import { policyKey } from './rules';
import { approvalError, routingProblem, recommend } from './approval';
const match = { independent: true, rules: ['Gauges'], required: ['A', 'B'], unavailable: [] };
const people = [
  { sid: 'A', name: 'A' },
  { sid: 'B', name: 'B' },
];
const group = { name: 'Gauges', tags: ['Tooling'], required: ['A'] };
it('preserves manual reviewers and existing two-signature requirements when proposing a route', () => {
  expect(recommend(match, [], 1)).toEqual({ signoffs: 2, approvers: ['A', 'B'] });
  expect(recommend({ ...match, required: ['B'] }, ['A'], 1)).toEqual({
    signoffs: 2,
    approvers: ['A', 'B'],
  });
  expect(recommend({ ...match, required: ['B'] }, [], 2)).toEqual({
    signoffs: 2,
    approvers: ['B', ''],
  });
  expect(recommend(match, ['C'], 1)).toBeNull();
  expect(recommend({ ...match, required: [] }, [], 2)).toEqual({ signoffs: 2, approvers: [] });
});
it('does not silently remove an independent reviewer or allow an author to sign for them', () => {
  expect(routingProblem(match, ['B'], 'A')).toMatch(/required/i);
  expect(routingProblem(match, ['A', 'B'], 'A')).toMatch(/author/i);
  expect(routingProblem(match, ['B', 'A'], 'C')).toBe('');
  expect(routingProblem(match, ['B', 'A'], 'C', ['C'])).toMatch(/author/i);
  expect(routingProblem({ ...match, unavailable: ['B'] }, ['B', 'A'], 'C')).toMatch(/unavailable/i);
  expect(routingProblem({ ...match, required: ['A', 'B', 'C'] }, [], 'D')).toMatch(/two/i);
  expect(routingProblem(undefined, [], 'C')).toBe('');
});
it('keeps approval routing out of reading access and requires valid reviewers', () => {
  expect(policyKey({ routes: [group] })).not.toBe(policyKey({}));
  expect(policyKey({ routes: [group] })).toBe(
    policyKey({ routes: [{ ...group, independent: true }] }),
  );
  expect(policyKey({ routes: [group] })).not.toBe(
    policyKey({ routes: [{ ...group, independent: false }] }),
  );
  expect(approvalError([group], people)).toBe('');
  expect(approvalError([group], [])).toMatch(/unavailable/i);
  expect(approvalError([{ ...group, required: [], independent: false }], people)).toMatch(
    /independent/i,
  );
  expect(approvalError([{ ...group, required: ['A', 'B', 'C'] }], people)).toMatch(/two/i);
  expect(approvalError([group, { ...group, name: ' GAUGES ' }], people)).toMatch(/different/i);
});
it('translates only reviewer prompts and preserves literal group labels and eligibility', () => {
  const groupName = 'Choose $& {group}';
  const route = { ...match, required: [], pools: [{ name: groupName, members: ['B', 'C'] }] };
  expect(routingProblem(route, ['A'], 'D')).toBe('Include a reviewer from ' + groupName + '.');
  expect(routingProblem(route, ['A'], 'D', [], false, uiText('es'))).toBe(
    'Incluya a un revisor de ' + groupName + '.',
  );
  expect(routingProblem(route, ['B'], 'D', [], false, uiText('es'))).toBe('');
  expect(
    approvalError([{ name: groupName, tags: [], required: ['A'] }], people, uiText('es')),
  ).toBe('El grupo ' + groupName + ' necesita una carpeta o una etiqueta.');
});
