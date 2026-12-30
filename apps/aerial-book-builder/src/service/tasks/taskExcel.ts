import { UiFailure } from '../interfaceLanguage/issue';
import { ExcelExportProblem, type ExcelCell, type ExcelWorkbook } from '../excelWorkbook';
import type { LeanOwner } from '../leanClient';
import { taskKey, tasks, type TaskItem, type TaskQuery } from './taskClient';
import { cadence, stateLabel, views } from './taskDisplay';

const changed = 'The task list changed. Refresh and export the latest checks.';
const limit = 'Too many checks for one workbook. Choose a shorter date range.';

function dateCells(item: TaskItem): ExcelCell[] {
  return [
    item.task_id,
    item.due_on,
    item.procedure_id,
    item.revision,
    item.title,
    item.station,
    item.worker.name,
    item.worker.sid,
    item.job,
    item.operation_id,
    item.operation,
    item.serial,
    item.instruction,
    cadence(item.schedule),
    item.schedule.first_on,
    item.schedule.through,
    item.schedule.zone,
    item.due_at,
    stateLabel(item),
    item.missed ? 'Yes' : 'No',
    item.failed_count,
    item.operation_held ? 'Yes' : 'No',
    item.finished_at,
    item.assigned_by.name,
    item.assigned_at,
    item.original_worker.name,
  ];
}

export function taskWorkbook(view: TaskQuery['view'], items: TaskItem[]): ExcelWorkbook {
  const dates: ExcelCell[][] = [];
  const activity: ExcelCell[][] = [];
  const checks: ExcelCell[][] = [];
  for (const item of items) {
    const row = dateCells(item);
    const id = row.slice(0, 4);
    dates.push(row);
    let start: string | null = null;
    for (const e of [...item.history].reverse()) {
      if (e.action === 'started') start = e.at;
      const elapsed =
        start && e.record_id ? Math.round((Date.parse(e.at) - Date.parse(start)) / 1000) : null;
      activity.push([
        ...id,
        e.event,
        e.at,
        e.action,
        e.actor.name,
        e.actor.sid,
        e.worker.name,
        e.record_id,
        e.language,
        e.serial,
        elapsed,
        e.note,
        e.photo_label,
        e.resolution,
        e.resolved_by?.name ?? null,
        e.resolved_at,
        e.stopped ? 'Stopped early' : null,
        e.quick_complete ? 'Quick completion' : null,
      ]);
      if (e.action !== 'started') start = null;
      for (const answer of e.answers) {
        checks.push([
          ...id,
          e.record_id,
          e.at,
          e.serial,
          answer.step,
          answer.title,
          answer.value,
          answer.unit,
          e.failed.includes(answer.step) ? 'Failed' : 'Passed',
          answer.comment ?? null,
          answer.evidence?.alt ?? null,
        ]);
      }
    }
  }
  const identity = ['Task ID', 'Due date', 'Procedure ID', 'Revision'];
  return {
    name: 'Track tasks - ' + views[view],
    sheets: [
      {
        name: 'Tasks',
        columns: [
          ...identity,
          'Procedure',
          'Station',
          'Employee',
          'Employee ID',
          'Job or audit',
          'Step number',
          'Operation',
          'Assigned serial or batch',
          'Card note',
          'Frequency',
          'First date',
          'Repeat through',
          'Time zone',
          'Deadline with offset',
          'Status',
          'Missed deadline',
          'Failed checks',
          'Operation on hold',
          'Completed at',
          'Assigned by',
          'Assigned at',
          'Original employee',
        ],
        rows: dates,
      },
      {
        name: 'Activity',
        columns: [
          ...identity,
          'Event',
          'Recorded at',
          'Action',
          'Recorded by',
          'Actor ID',
          'Employee',
          'Run ID',
          'Language',
          'Serial or batch',
          'Elapsed seconds',
          'Note',
          'Photo description',
          'Resolution',
          'Resolved by',
          'Resolved at',
          'Stopped early',
          'Confirmation',
        ],
        rows: activity,
      },
      {
        name: 'Checks',
        columns: [
          ...identity,
          'Run ID',
          'Recorded at',
          'Serial or batch',
          'Step',
          'Check',
          'Result',
          'Unit',
          'Outcome',
          'Step comment',
          'Step photo description',
        ],
        rows: checks,
      },
    ],
  };
}

function sameCheck(item: TaskItem, next: TaskItem) {
  // Reconcile exactly what the user will export, including names that
  // can change without an event or a corresponding change in row count.
  const original = dateCells(item);
  return (
    next.event === item.event &&
    next.status === item.status &&
    next.current === item.current &&
    next.worker_enabled === item.worker_enabled &&
    next.reminder === item.reminder &&
    dateCells(next).every((value, index) => value === original[index])
  );
}

async function evidence(owner: LeanOwner, item: TaskItem, signal: AbortSignal) {
  const history: TaskItem['history'] = [];
  let offset: number | null = 0;
  while (offset !== null && item.event !== '0') {
    const detail = await tasks.detail(
      owner,
      { ...taskKey(item), offset, include_photos: false },
      signal,
    );
    const next = detail.item;
    if (!sameCheck(item, next) || (detail.next_offset !== null && detail.next_offset <= offset))
      throw new ExcelExportProblem(new UiFailure(changed));
    history.push(...next.history);
    offset = detail.next_offset;
  }
  if (
    history.length !== Number(item.event) ||
    history.some((entry, index) => entry.event !== String(history.length - index))
  )
    throw new ExcelExportProblem(new UiFailure(changed));
  return { ...item, history };
}

export async function exportTasks(
  owner: LeanOwner,
  query: TaskQuery,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
) {
  const records: TaskItem[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  let offset: number | null = 0;
  let cells = 0;
  let bytes = 0;
  while (offset !== null) {
    const page = await tasks.board(owner, { ...query, offset }, signal);
    total ??= page.counts[query.view];
    if (total > 30000) throw new ExcelExportProblem(new UiFailure(limit));
    if (
      page.counts[query.view] !== total ||
      (page.next_offset !== null && page.next_offset <= offset)
    )
      throw new ExcelExportProblem(new UiFailure(changed));
    for (const item of page.items) {
      const id = item.task_id + '/' + item.due_on;
      if (seen.has(id)) throw new ExcelExportProblem(new UiFailure(changed));
      seen.add(id);
      const record = await evidence(owner, item, signal);
      cells += 26 + record.history.reduce((n, e) => n + 21 + e.answers.length * 14, 0);
      bytes += new TextEncoder().encode(JSON.stringify(record)).length;
      if (cells > 999900 || bytes > 24 * 1024 * 1024)
        throw new ExcelExportProblem(new UiFailure(limit));
      records.push(record);
      progress(records.length, total);
    }
    offset = page.next_offset;
  }
  // A handoff or a resolved hold can change an earlier page without changing
  // the total. Re-read the small board rows before passing the book to desktop.
  let checked = 0;
  while (checked < records.length) {
    const page = await tasks.board(owner, { ...query, offset: checked }, signal);
    if (
      page.counts[query.view] !== total ||
      !page.items.length ||
      page.items.some((row, i) => !records[checked + i] || !sameCheck(records[checked + i], row))
    )
      throw new ExcelExportProblem(new UiFailure(changed));
    checked += page.items.length;
  }
  signal.throwIfAborted();
  if (!records.length || total !== records.length || !owner.valid())
    throw new ExcelExportProblem(new UiFailure(changed));
  return taskWorkbook(query.view, records);
}
