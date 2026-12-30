import { describe, expect, it } from 'vitest';
import { LeanDraftCounts } from './leanDrafts';
import { receiveRun, startRun } from './procedureRun';

describe('unsaved shop work in this window', () => {
  it('ignores filters and groups the fields for one card or supply follow-up once', () => {
    const edits = new LeanDraftCounts();
    for (const field of ['search', 'page', 'step', 'label-template', 'filters', 'selection'])
      edits.changed('card', [field], 'test');
    expect(edits.snapshot()).toBe(0);
    edits.changed('card', ['paired', 'BIN', 1], true);
    edits.changed('card', ['edit', 'BIN', 1], { part_number: 'TEST' });
    edits.changed('card', ['supply-date', 'PART', 2, 'req', '3'], '2026-12-03');
    edits.changed('card', ['supply-reference', 'PART', 2, 'req', '3'], 'TEST-PO');
    expect(edits.snapshot()).toBe(2);
    edits.forget('card', ['paired', 'BIN', 1]);
    expect(edits.snapshot()).toBe(2);
    edits.forget('card', ['edit', 'BIN', 1]);
    expect(edits.snapshot()).toBe(1);
    edits.clear();
    expect(edits.snapshot()).toBe(0);
  });

  it('tracks a pending accountability decision as part of the same procedure edit', () => {
    const edits = new LeanDraftCounts();
    edits.changed('sop', ['sop-owner', 'PIN', '1'], { sid: null });
    expect(edits.snapshot()).toBe(1);
    edits.changed('sop', ['edit', 'PIN', '1'], {});
    edits.changed('sop', ['sop-signers', 'PIN', '1'], ['reviewer']);
    expect(edits.snapshot()).toBe(1);
  });

  it('counts unfinished checks and skills but clears recorded work and empty notes', () => {
    const edits = new LeanDraftCounts();
    const initial = startRun({
      procedureId: 'S-1',
      revision: '2',
      job: 'JOB',
      operation: 'Test',
      serial: '',
    });
    const answered = { ...initial, answers: { 1: 'pass' } };
    const key = ['run', 'S-1', '2'];
    edits.changed('A', key, initial);
    edits.changed('B', ['resolution'], '');
    expect(edits.snapshot()).toBe(0);
    edits.changed('A', key, answered);
    edits.changed('B', key, { ...initial, notes: { 1: 'check' } });
    edits.changed('C', ['target', 'TEST'], {});
    edits.changed('C', ['assessment', 'TEST'], {});
    expect(edits.snapshot()).toBe(4);
    const accepted = receiveRun(
      answered,
      answered.scope,
      'run',
      { outcome: 'recorded', reference: 'TEST' },
      1,
    );
    edits.changed('A', key, accepted);
    edits.changed('B', key, { ...initial, notes: { 1: '' } });
    expect(edits.snapshot()).toBe(2);
  });
});
