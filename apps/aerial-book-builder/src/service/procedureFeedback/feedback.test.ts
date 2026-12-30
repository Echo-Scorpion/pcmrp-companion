import { expect, it } from 'vitest';
import { LeanDraftCounts } from '../leanDrafts';
import { stationCode } from '../stationScan/codes';
import { feedbackCode, feedbackLink, standalone } from './code';

it('accepts the whole approved paper code at the Procedures desk only', () => {
  const source = { procedure_id: 'X'.repeat(31), revision: '9223372036854775807' };
  const raw = feedbackCode(source);
  expect(raw).toBe('FEEDBACK/' + source.procedure_id + '/' + source.revision);
  expect(feedbackLink(raw.toLowerCase() + '\r\n')).toEqual(source);
  expect(stationCode('procedures', raw)).toBe(raw);
  for (const target of ['work', 'tasks', 'kanban', 'training'] as const)
    expect(stationCode(target, raw)).toBeNull();
  expect(stationCode('work', 'SOP/X')).toBe('SOP/X');
  expect(stationCode('procedures', 'REV/X/2')).toBe('REV/X/2');
});

it('never converts an ordinary, ambiguous or overflowing reference into feedback', () => {
  for (const raw of [
    'REV/X/2',
    'SOP/X',
    'FEEDBACK/X',
    'FEEDBACK/X/0',
    'FEEDBACK/X/02',
    'FEEDBACK/../1',
    'FEEDBACK/X/9223372036854775808',
    'FEEDBACK/X/2/1',
    'FEEDBACK/X/2?job=12',
    'https://FEEDBACK/X/2',
    'FEEDBACK/' + 'A'.repeat(32) + '/1',
  ])
    expect(feedbackLink(raw)).toBeUndefined();
  expect(stationCode('procedures', 'FEEDBACK/X/2 ')).toBeNull();
  expect(standalone({})).toBe(true);
  for (const work of [
    { job: 'J4' },
    { revision: '1' },
    { serial: 'S' },
    { operation: 'Saw' },
    { operationId: 1 },
    { occurrence: 'P' },
    { procedureId: 'X' },
    { partNumber: 'P' },
  ])
    expect(standalone(work)).toBe(false);
});

it('counts an unsent paper note separately from any work in progress', () => {
  const drafts = new LeanDraftCounts();
  const slot = ['sop-feedback', 'INS-10', '1'];
  drafts.changed('scope', slot, 'More photos');
  drafts.changed('scope', slot, 'Show the reference edge');
  expect(drafts.snapshot()).toBe(1);
  drafts.changed('scope', slot, '');
  expect(drafts.snapshot()).toBe(0);
});
