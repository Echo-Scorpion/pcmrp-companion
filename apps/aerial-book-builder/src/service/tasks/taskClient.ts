import { client } from '../generated/client.gen';
import { readTaskAlerts, setTaskAlerts } from '../generated/sdk.gen';
import type {
  LeanPhoto,
  LeanReceipt,
  ProcedureAnswer,
  ServiceContext,
  SopCards,
  TaskAlertChange,
  TaskAlertQuery,
  TaskAlertReport,
} from '../generated/types.gen';
import { leanRead, leanWrite } from '../leanClient';

export type TaskPerson = { sid: string; name: string };
export type TaskProcedure = {
  procedure_id: string;
  title: string;
  revision: string;
  station: string;
  operation: string | null;
  quick_allowed?: boolean | null;
};
export type TaskSchedule = {
  first_on: string;
  through: string | null;
  due_time: string;
  zone: string;
  repeat: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  every: number;
  remind_minutes: number;
};
export type Assignment = {
  procedure_id: string;
  revision: string;
  worker_sid: string;
  station: string;
  schedule: TaskSchedule;
  job: string | null;
  operation: string | null;
  operation_id: number | null;
  serial: string | null;
  instruction: string | null;
  quick_complete?: boolean;
};
export type TaskKey = { task_id: string; due_on: string };
export type TaskEvent = {
  event: string;
  action: 'started' | 'failed' | 'done' | 'moved' | 'cancelled';
  actor: TaskPerson;
  worker: TaskPerson;
  at: string;
  note: string | null;
  record_id: string | null;
  language: string | null;
  serial: string | null;
  answers: (ProcedureAnswer & { title: string; unit: string | null })[];
  failed: number[];
  stopped?: boolean;
  quick_complete?: boolean;
  photo: LeanPhoto | null;
  photo_label: string | null;
  resolution: string | null;
  resolved_at: string | null;
  resolved_by: TaskPerson | null;
};
export type TaskItem = TaskKey &
  TaskProcedure & {
    worker: TaskPerson;
    original_worker: TaskPerson;
    worker_enabled: boolean;
    assigned_by: TaskPerson;
    assigned_at: string;
    due_at: string;
    current: string;
    job: string;
    operation: string;
    operation_id: number | null;
    serial: string | null;
    instruction: string | null;
    event: string;
    status: 'planned' | 'due' | 'started' | 'held' | 'recheck' | 'done' | 'cancelled';
    missed: boolean;
    today: boolean;
    reminder: boolean;
    operation_held: boolean;
    failed_count: number;
    was_started: boolean;
    finished_at: string | null;
    quick_language?: string | null;
    schedule: TaskSchedule;
    history: TaskEvent[];
  };
export type TaskView =
  | 'work'
  | 'today'
  | 'planned'
  | 'missed'
  | 'failed'
  | 'done'
  | 'cancelled'
  | 'all';
export type TaskQuery = {
  view: TaskView;
  mine?: boolean;
  prioritize_missed?: boolean;
  task_id?: string;
  search?: string;
  station?: string;
  worker_sid?: string;
  from_on?: string;
  to_on?: string;
  offset?: number;
};
export type TaskChange = TaskKey & {
  expected_event: string;
  action: 'move' | 'cancel' | 'stop';
  worker_sid?: string;
  reason: string;
};
type Start = TaskKey & { expected_event: string; revision: string; expected_current: string };
type Submission = Start & {
  language: string;
  serial: string | null;
  answers: ProcedureAnswer[];
  note: string | null;
  photo: LeanPhoto | null;
  performed: boolean;
  stopped?: boolean;
  quick_complete?: boolean;
};

type Page = { now: string; next_offset: number | null };
export type TaskOptions = Page & { employees: TaskPerson[]; procedures: TaskProcedure[] };
export type TaskPage = Page & { counts: Record<TaskView, number>; items: TaskItem[] };
export type TaskDetail = Page & {
  item: TaskItem;
  // Older services can still open the check. A missing entitlement cannot authorize a print.
  reader_print?: boolean;
  cards?: SopCards | null;
  grid: string[];
  series_grid: string[];
};
type Context = { expected_context: ServiceContext };
type Envelope = { contract: 'companion-v1'; context: ServiceContext };

// Use the generated client's desktop transport, the same signed context and
// the same unresolved-write journal as the rest of Procedures.
function send<R>(url: string) {
  return ({
    body,
    headers,
    signal,
  }: {
    body: object;
    headers: Record<string, string>;
    signal: AbortSignal;
  }) =>
    client.post<{ 200: R }, { default: { error: string } }>({
      url,
      body,
      headers: { 'Content-Type': 'application/json', ...headers },
      signal,
    });
}

export const tasks = {
  alerts: leanRead<TaskAlertQuery, TaskAlertReport>(readTaskAlerts),
  setAlerts: leanWrite<TaskAlertChange>(
    'task-set-alerts',
    setTaskAlerts,
    (receipt, body) =>
      receipt.outcome === 'sop_configured' &&
      receipt.reference === 'Task alerts' &&
      receipt.revision === (BigInt(body.expected_revision) + 1n).toString(),
  ),
  board: leanRead<Context & TaskQuery, Envelope & TaskPage>(send('/lean/task-board')),
  options: leanRead<Context & { search?: string; offset?: number }, Envelope & TaskOptions>(
    send('/lean/task-options'),
  ),
  detail: leanRead<
    Context & TaskKey & { offset?: number; include_photos?: boolean },
    Envelope & TaskDetail
  >(send('/lean/task-detail')),
  assign: leanWrite<Context & Assignment>(
    'task-assign',
    send<LeanReceipt>('/lean/task-assign'),
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.revision === body.revision &&
      /^T[0-9A-F]{16}$/.test(receipt.reference),
  ),
  start: leanWrite<Context & Start>(
    'task-start',
    send<LeanReceipt>('/lean/task-start'),
    (receipt, body) =>
      receipt.outcome === 'saved' &&
      receipt.reference === body.task_id &&
      BigInt(receipt.revision) === BigInt(body.expected_event) + 1n,
  ),
  submit: leanWrite<Context & Submission>(
    'task-submit',
    send<LeanReceipt>('/lean/task-submit'),
    (receipt, body) =>
      (receipt.outcome === 'recorded' || (!body.quick_complete && receipt.outcome === 'held')) &&
      receipt.revision === body.revision &&
      receipt.reference.startsWith('R'),
  ),
  change: leanWrite<Context & TaskChange>(
    'task-change',
    send<LeanReceipt>('/lean/task-change'),
    (receipt, body) =>
      receipt.outcome === (body.action === 'move' ? 'saved' : 'cancelled') &&
      receipt.reference === body.task_id &&
      BigInt(receipt.revision) === BigInt(body.expected_event) + 1n,
  ),
};

export function taskKey({ task_id, due_on }: TaskKey): TaskKey {
  return { task_id, due_on };
}

export function taskRun(item: TaskItem): Start {
  return {
    ...taskKey(item),
    expected_event: item.event,
    revision: item.revision,
    expected_current: item.current,
  };
}
