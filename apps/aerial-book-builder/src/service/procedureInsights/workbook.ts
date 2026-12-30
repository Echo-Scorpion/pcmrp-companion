import { UiFailure } from '../interfaceLanguage/issue';
import type { SopInsights } from '../generated/types.gen';
import { ExcelExportProblem, type ExcelSheet, type ExcelWorkbook } from '../excelWorkbook';
import type { LeanOwner } from '../leanClient';
import { elapsed } from '../sopActivity';
import { auditDetails, readReport } from './service';
import {
  groupRows,
  isRecord,
  labels,
  metrics,
  outcome,
  selectRows,
  type By,
  type Entry,
  type Filters,
  type Scope,
  type Selection,
} from './report';

export type View = Filters & { by: By; selected?: Selection };
export const groupTitles = {
  station: 'Station',
  instruction: 'Instruction',
  account: 'Account',
  operator: 'Operator',
  day: 'Day',
} as const;

const shared = [
  'Instruction ID',
  'Revision',
  'Title',
  'Station',
  'Job',
  'Operation',
  'Operation number',
  'Serial',
];
const identity = (row: Entry) => [
  row.procedure_id,
  row.revision,
  row.title,
  row.station,
  row.job,
  row.operation,
  row.operation_id,
  row.serial,
];

function workbook(data: SopInsights, scope: Scope, view: View, rows: Entry[]): ExcelWorkbook {
  const groups = groupRows(rows, view.by);
  const sheets: ExcelSheet[] = [
    {
      name: 'Summary',
      columns: [groupTitles[view.by], 'Detail', ...metrics.map((metric) => labels[metric])],
      rows: groups.map((group) => [
        group.name,
        group.note,
        ...metrics.map((metric) => group.counts[metric]),
      ]),
    },
  ];
  const activity = rows.filter(isRecord);
  if (activity.length)
    sheets.push({
      name: 'Activity',
      columns: [
        ...shared,
        'Record ID',
        'Recorded',
        'Action',
        'Result',
        'Signed by',
        'Signer ID',
        'Entered operator',
        'Started',
        'Duration (s)',
        'Planned (s)',
        'Quantity',
        'Complied',
        'Passed steps',
        'Failed steps',
        'Critical failures',
        'Stopped',
        'Comment',
        'Resolution',
        'Hold or feedback resolved at',
        'Follow-up owner',
        'Follow-up ID',
        'Linked task',
        'Due date at station',
      ],
      rows: activity.map((row) => [
        ...identity(row),
        row.record_id,
        row.recorded_at,
        row.action,
        outcome(row),
        row.actor.name,
        row.actor.sid,
        row.operator_name,
        row.audit?.started_at ?? null,
        elapsed({ started_at: row.audit?.started_at, recorded_at: row.recorded_at }),
        row.audit?.planned_seconds ?? null,
        row.audit?.quantity ?? null,
        row.action === 'run' ? (row.failed.length || row.stopped ? 'No' : 'Yes') : null,
        row.audit?.passed.join(', ') || null,
        row.failed.join(', ') || null,
        row.critical_failed.join(', ') || null,
        row.action === 'run' ? (row.stopped ? 'Yes' : 'No') : null,
        row.audit?.comment ?? null,
        row.audit?.resolution ?? null,
        row.resolved_at,
        row.assignee?.name ?? null,
        row.assignee?.sid ?? null,
        row.task_id,
        row.due_on,
      ]),
    });
  const dates = rows.filter((row) => !isRecord(row));
  if (dates.length)
    sheets.push({
      name: 'Scheduled checks',
      columns: [
        ...shared,
        'Task ID',
        'Due date at station',
        'Deadline',
        'Time zone',
        'Assigned to',
        'Account ID',
        'Event',
        'Result',
        'Missed deadline',
        'Ever started',
        'Failed attempts',
        'Finished',
      ],
      rows: dates.map((row) => [
        ...identity(row),
        row.task_id,
        row.due_on,
        row.due_at,
        row.zone,
        row.worker.name,
        row.worker.sid,
        row.event,
        outcome(row),
        row.missed ? 'Yes' : 'No',
        row.was_started ? 'Yes' : 'No',
        row.failed_count,
        row.finished_at,
      ]),
    });
  sheets.push({
    name: 'Report filters',
    columns: ['Filter', 'Value'],
    rows: [
      ['Snapshot', data.now],
      ['First day', data.start_date],
      ['Last day', data.end_date],
      ['Dates', 'UTC for activity. Station calendar for scheduled checks.'],
      ['Station', scope.station ?? 'All'],
      ['Instruction ID', scope.procedure_id ?? 'All'],
      ['Signed or assigned account', view.sid || 'All'],
      ['Search', view.search.trim() || 'All'],
      ['Selection', view.selected ? labels[view.selected.metric] : 'All results'],
      [
        'Group',
        view.selected?.by ? [groups[0].name, groups[0].note].filter(Boolean).join(' · ') : 'All',
      ],
      [
        'Failures',
        'A failed run stays failed after resolution. Critical failures count affected runs.',
      ],
      [
        'Missed deadline',
        'Includes both late finishes and overdue checks. Cancelled dates are separate.',
      ],
    ],
  });
  return { name: 'Procedure activity ' + data.start_date + ' to ' + data.end_date, sheets };
}

export async function exportReport(
  owner: LeanOwner,
  scope: Scope,
  data: SopInsights,
  view: View,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
): Promise<ExcelWorkbook> {
  const rows = selectRows([...data.records, ...data.dates], view, view.selected);
  const activity = await auditDetails(owner, scope, data, rows.filter(isRecord), signal, progress);
  const live = await readReport(owner, scope, signal);
  const stable = (report: SopInsights) =>
    JSON.stringify([
      report.context,
      !!report.audit_ready,
      report.start_date,
      report.end_date,
      report.records,
      report.dates,
    ]);
  if (!rows.length || stable(live) !== stable(data))
    throw new ExcelExportProblem(
      new UiFailure('Activity changed. Refresh and review the results before exporting.'),
    );
  return workbook(data, scope, view, [...activity, ...rows.filter((row) => !isRecord(row))]);
}
