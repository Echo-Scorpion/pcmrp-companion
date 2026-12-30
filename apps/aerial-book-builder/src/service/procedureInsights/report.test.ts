import { expect, it } from 'vitest';
import { groupRows, matches, selectRows, tally, validateReport, type Entry } from './report';
import { day, record, snapshot, task } from './testData';

it('groups an overnight submission by UTC day and the task by its station deadline day', () => {
  const check = task({ due_on: '2026-12-01', due_at: day + 'T04:00:00Z', zone: 'America/Chicago' });
  const run = record({
    task_id: check.task_id,
    due_on: check.due_on,
    recorded_at: '2026-12-01T23:10:00-06:00',
  });
  expect(groupRows([check, run], 'day')).toMatchObject([
    { name: day, counts: { runs: 1, checks: 0 } },
    { name: '2026-12-01', counts: { runs: 0, checks: 1 } },
  ]);
});

it('shows the oldest action still waiting first and keeps signed run history newest first', () => {
  const filters = { search: '', sid: '' };
  const latest = record({ failed: [2] });
  const earlier = record({ record_id: 'PRIOR', recorded_at: '2026-11-20T16:00:00Z', failed: [2] });
  const rows = [latest, earlier];
  expect(selectRows(rows, filters, { metric: 'holds' })).toEqual([earlier, latest]);
  expect(selectRows(rows, filters, { metric: 'runs' })).toEqual(rows);
  const recent = task();
  const previous = task({ due_on: '2026-12-01', due_at: '2026-12-01T16:00:00Z' });
  expect(selectRows([recent, previous], filters, { metric: 'overdue' })).toEqual([
    previous,
    recent,
  ]);
});

it('counts critical failures once per signed attempt, keeping a resolved hold and successful retry separate', () => {
  const failed = record({
    failed: [1, 2],
    critical_failed: [1, 2],
    resolved_at: day + 'T16:02:10Z',
  });
  const retry = record({ record_id: 'RETRY' });
  const open = record({ record_id: 'OPEN', failed: [1] });
  const read = record({ record_id: 'READ', action: 'read' });
  const feedback = record({ record_id: 'NOTE', action: 'feedback' });
  const rows = [failed, retry, open, read, feedback];
  expect(tally(rows)).toMatchObject({
    runs: 3,
    successful: 1,
    failed: 2,
    critical: 1,
    holds: 1,
    resolved: 1,
    reads: 1,
    feedback: 1,
    unanswered: 1,
  });
  expect(rows.filter((entry) => matches(entry, 'resolved'))).toEqual([failed]);
  expect(rows.filter((entry) => matches(entry, 'holds'))).toEqual([open]);
});

it('uses each scheduled date exactly once, even if an unrelated run matches its job and date', () => {
  const late = task({
    action: 'done',
    finished_at: day + 'T17:00:00Z',
    failed_count: 1,
    event: '4',
    was_started: true,
  });
  const missed = task({ due_on: '2026-12-03' });
  const rows: Entry[] = [
    record(),
    late,
    missed,
    task({ task_id: 'T0000000000000002', action: 'cancelled', missed: false, event: '1' }),
    task({ task_id: 'T0000000000000003', missed: false }),
  ];
  expect(tally(rows)).toMatchObject({
    runs: 1,
    checks: 4,
    late: 1,
    missed: 2,
    overdue: 1,
    unstarted: 1,
    cancelled: 1,
    pending: 1,
    onTime: 0,
  });
  expect(rows.filter((row) => matches(row, 'unstarted'))).toEqual([missed]);
});

it('separates identities with the same name, typed operator names, original revisions and stations', () => {
  const a = record({ operator_name: 'Shift One' });
  const b = record({ record_id: 'B', actor: { name: a.actor.name, sid: 'S-1-5-21-9-8-7-1002' } });
  const c = record({ record_id: 'C', station: 'Inspection', revision: '2', title: 'Updated' });
  const rows = [a, b, c];
  expect(groupRows(rows, 'account')).toHaveLength(2);
  expect(groupRows(rows, 'operator')).toHaveLength(3);
  expect(groupRows(rows, 'station')).toHaveLength(2);
  expect(groupRows(rows, 'instruction')).toHaveLength(2);
  expect(selectRows(rows, { search: 'shift one', sid: a.actor.sid })).toEqual([a]);
  expect(selectRows(rows, { search: '', sid: b.actor.sid })).toEqual([b]);
  expect(selectRows(rows, { search: 'updated', sid: '' })).toEqual([c]);
  expect(
    selectRows(rows, { search: '', sid: '' }, { by: 'account', key: a.actor.sid, metric: 'runs' }),
  ).toEqual([a, c]);
});

it('rejects duplicate or out-of-scope activity, broken task links, malformed results and missing dates', () => {
  expect(validateReport(snapshot(), {})).toEqual(snapshot());
  for (const data of [
    snapshot({ records: [record(), record()] }),
    snapshot({ dates: [task(), task()] }),
    snapshot({ records: [record({ due_on: day })] }),
    snapshot({ records: [record({ failed: [], critical_failed: [2] })] }),
    snapshot({ records: [record({ action: 'read', failed: [2] })] }),
    snapshot({ records: [record({ recorded_at: '2027-02-01T01:00:00Z' })] }),
    snapshot({ dates: [task({ due_on: '2025-01-01' })] }),
    snapshot({ dates: [task({ action: 'done', finished_at: null })] }),
    snapshot({ dates: [task({ action: 'cancelled', missed: true })] }),
    snapshot({ end_date: '2026-12-01' }),
  ])
    expect(() => validateReport(data, {})).toThrow(/incomplete/i);
  expect(() => validateReport(snapshot(), { procedure_id: 'OTHER' })).toThrow(/incomplete/i);
  expect(() => validateReport(snapshot(), { start_date: day, end_date: '2026-12-05' })).toThrow(
    /incomplete/i,
  );
});
