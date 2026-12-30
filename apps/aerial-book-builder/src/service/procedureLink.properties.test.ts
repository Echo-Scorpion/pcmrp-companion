import { describe, expect, test } from 'vitest';
import type { ProcedureLink } from './leanHooks';
import { procedureLink } from './procedureWork';

const destination = {
  procedureId: 'INS-10',
  revision: '3',
  partNumber: 'CLIP-24',
  job: 'WO-60',
  operation: 'Inspect',
  operationId: 2,
  serial: 'S11',
  occurrence: '1/3',
  copyId: 'P' + 'B'.repeat(24),
  task: { task_id: 'JOB-22', due_on: '2026-12-24' },
} satisfies Required<ProcedureLink>;

describe('Work instruction selection', () => {
  test('refreshing the shell keeps the same print selection without serializing the inventory session', () => {
    const selections: ProcedureLink[] = [{}, destination];
    for (const selected of selections) {
      for (const active of [true, false]) {
        for (const tick of [0, 1, 120]) {
          const props = {
            ...selected,
            active,
            owner: { snapshot: tick, commands: { pending: tick !== 0 } },
            session: {
              cursor: tick,
              toJSON: () => {
                throw new Error('Unrelated session entered the print selection');
              },
            },
          };
          expect(JSON.parse(JSON.stringify(procedureLink(props)))).toEqual(selected);
        }
      }
    }
  });

  test('changing a linked job, step, printed copy or assignment changes its scoped context', () => {
    const expected = JSON.parse(JSON.stringify(procedureLink(destination)));
    for (const name of Object.keys(destination) as (keyof ProcedureLink)[]) {
      const changed = { ...destination, [name]: undefined };
      const observed = JSON.parse(JSON.stringify(procedureLink(changed)));
      expect(observed).not.toEqual(expected);
      expect(observed).not.toHaveProperty(name);
      expect({ ...observed, [name]: destination[name] }).toEqual(destination);
    }
    const moved = { ...destination, task: { ...destination.task, due_on: '2027-01-03' } };
    expect(procedureLink(moved).task).toEqual(moved.task);
    expect(procedureLink(moved)).not.toEqual(expected);
  });
});
