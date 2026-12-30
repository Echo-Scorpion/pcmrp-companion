import type { SopInsightRecord, SopInsightTask, SopInsights } from '../generated/types.gen';

export const day = '2026-12-02';
const signer = { sid: 'S-1-5-21-9-8-7-1001', name: 'Sample signer' };
const common = {
  procedure_id: 'GAUGE',
  revision: '1',
  title: 'Inspect first piece',
  station: 'Bay 4',
  job: 'AUDIT-A',
  operation: 'Measure',
  operation_id: null,
  serial: '00072',
};

export function record(changes: Partial<SopInsightRecord> = {}): SopInsightRecord {
  return {
    ...common,
    record_id: 'R01',
    task_id: null,
    due_on: null,
    action: 'run',
    actor: signer,
    operator_name: null,
    recorded_at: day + 'T16:01:04Z',
    failed: [],
    critical_failed: [],
    stopped: false,
    resolved_at: null,
    assignee: null,
    assignment_version: '0',
    ...changes,
  };
}

export function task(changes: Partial<SopInsightTask> = {}): SopInsightTask {
  return {
    ...common,
    task_id: 'T0000000000000001',
    due_on: day,
    due_at: day + 'T16:00:00Z',
    zone: 'UTC',
    worker: signer,
    event: '0',
    action: null,
    missed: true,
    was_started: false,
    failed_count: 0,
    resolved: false,
    finished_at: null,
    ...changes,
  };
}

export function snapshot(changes: Partial<SopInsights> = {}): SopInsights {
  return {
    contract: 'companion-v1',
    context: { actor_sid: signer.sid, instance_id: '11111111-1111-4111-8111-111111111111' },
    now: day + 'T20:00:00Z',
    start_date: '2026-11-03',
    end_date: day,
    records: [record()],
    dates: [task()],
    ...changes,
  };
}
