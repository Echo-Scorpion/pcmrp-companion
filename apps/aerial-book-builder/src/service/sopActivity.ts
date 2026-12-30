import type {
  ProcedureLog,
  ProcedureLogEntry,
  ProcedureLogQuery,
  ProcedureResponse,
  ProcedureStep,
} from './generated/types.gen';
import { lean, type LeanOwner } from './leanClient';
import { ExcelExportProblem, type ExcelWorkbook, type ExcelCell } from './excelWorkbook';
import { displayedProcedure } from './procedureWork';
import { instructionLabels } from './instructionLabels';

export function elapsed(entry: Pick<ProcedureLogEntry, 'started_at' | 'recorded_at'>) {
  return entry.started_at
    ? Math.max(0, Math.round((Date.parse(entry.recorded_at) - Date.parse(entry.started_at)) / 1000))
    : null;
}

export function resultLabel(step: ProcedureStep, language: string, value: string) {
  const labels = instructionLabels(language);
  if (step.check?.kind === 'pass') return value === 'pass' ? labels.pass : labels.fail;
  if (step.check?.kind === 'confirm') return labels.confirm;
  if (step.check?.kind === 'choice')
    return step.choices?.[step.check.options?.indexOf(value) ?? -1] ?? value;
  return value;
}

function status(entry: ProcedureLogEntry) {
  if (entry.failed.length) return entry.resolution ? 'Resolved hold' : 'Open hold';
  if (entry.action === 'feedback') return entry.resolution ? 'Resolved feedback' : 'Open feedback';
  return entry.action === 'read' ? 'Acknowledged' : 'Recorded';
}

export type ActivityFilter = Omit<ProcedureLogQuery, 'offset' | 'expected_context'> & {
  procedure_id: string;
};
export async function activityWorkbook(
  owner: LeanOwner,
  filter: ActivityFilter,
  signal: AbortSignal,
): Promise<ExcelWorkbook> {
  const id = filter.procedure_id;
  const snapshots = new Map<number, ProcedureLog>();
  const entries = new Map<string, ProcedureLogEntry>();
  const checks: ExcelCell[][] = [];
  const revisions = new Map<string, ProcedureResponse>();
  const changed = () =>
    new ExcelExportProblem('Activity changed. Refresh and export the results again.');
  let offset: number | null = 0;
  while (offset !== null) {
    const page: ProcedureLog = await lean.log(owner, { ...filter, offset }, signal);
    if (page.next_offset !== null && page.next_offset !== offset + 20) throw changed();
    snapshots.set(offset, page);
    for (const entry of page.entries) {
      if (entries.has(entry.record_id)) throw changed();
      entries.set(entry.record_id, entry);
      if (entries.size > 1000)
        throw new ExcelExportProblem(
          'More than 1,000 records. Choose a shorter date range or filter by job.',
        );
    }
    offset = page.next_offset;
  }
  for (const row of entries.values()) {
    if (!row.answers.length) continue;
    let detail = revisions.get(row.revision);
    if (!detail) {
      detail = await lean.procedure(owner, { procedure_id: id, revision: row.revision }, signal);
      if (
        detail.selected.revision !== row.revision ||
        detail.content.procedure_id !== id ||
        detail.selected.status !== 'approved'
      )
        throw changed();
      revisions.set(row.revision, detail);
    }
    const local = displayedProcedure(detail.content, row.language);
    for (const answer of row.answers) {
      const step = local.steps[answer.step - 1];
      if (!step?.check) throw changed();
      const check = step.check;
      checks.push([
        id,
        row.revision,
        row.record_id,
        row.language,
        answer.step,
        step.title,
        step.critical ? 'Yes' : 'No',
        check.kind,
        answer.value,
        resultLabel(step, row.language, answer.value),
        check.unit ?? null,
        check.minimum ?? null,
        check.maximum ?? null,
        row.failed.includes(answer.step) ? 'Failed' : 'Passed',
        answer.comment ?? null,
        answer.evidence?.alt ?? null,
        answer.evidence?.sha256 ?? null,
      ]);
    }
  }
  // Recheck the complete selection after resolving units and labels from each original revision.
  for (const [start, page] of [...snapshots].reverse()) {
    const now = await lean.log(owner, { ...filter, offset: start }, signal);
    if (JSON.stringify(page) !== JSON.stringify(now)) throw changed();
  }
  if (!entries.size) throw changed();
  return {
    name: 'Procedures - ' + id,
    sheets: [
      {
        name: 'Activity',
        columns: [
          'Procedure',
          'Revision',
          'Record',
          'Action',
          'Status',
          'Recorded',
          'Signed by',
          'Signer ID',
          'Operator',
          'Job',
          'Operation number',
          'Operation',
          'Serial or lot',
          'Quantity',
          'Started',
          'Elapsed seconds',
          'Stopped early',
          'Language',
          'Step',
          'Failed steps',
          'Critical failures',
          'Notes',
          'Assigned to',
          'Resolution',
          'Resolved by',
          'Resolver ID',
          'Resolved',
        ],
        rows: [...entries.values()].map((row) => [
          id,
          row.revision,
          row.record_id,
          row.action,
          status(row),
          row.recorded_at,
          row.actor_name ?? null,
          row.actor,
          row.operator_name ?? (row.action === 'run' ? (row.actor_name ?? row.actor) : null),
          row.job,
          row.operation_id ?? null,
          row.operation,
          row.serial,
          row.quantity ?? null,
          row.started_at ?? null,
          elapsed(row),
          row.action === 'run' ? (row.stopped ? 'Yes' : 'No') : null,
          row.language,
          row.step,
          row.failed.join(', ') || null,
          row.critical_failed?.join(', ') || null,
          row.note,
          row.assignee?.name ?? row.assignee?.sid ?? null,
          row.resolution,
          row.resolved_by_name ?? null,
          row.resolved_by,
          row.resolved_at,
        ]),
      },
      {
        name: 'Checks',
        columns: [
          'Procedure',
          'Revision',
          'Record',
          'Language',
          'Step',
          'Title',
          'Critical',
          'Check',
          'Original value',
          'Displayed value',
          'Unit',
          'Minimum',
          'Maximum',
          'Result',
          'Comment',
          'Photo description',
          'Photo SHA-256',
        ],
        rows: checks,
      },
      {
        name: 'Selection',
        columns: ['Procedure', 'Open only', 'Activity type', 'Search', 'From UTC', 'Through UTC'],
        rows: [
          [
            id,
            filter.open_only ? 'Yes' : 'No',
            filter.show ?? 'all',
            filter.search ?? null,
            filter.start_date ?? null,
            filter.end_date ?? null,
          ],
        ],
      },
    ],
  };
}
