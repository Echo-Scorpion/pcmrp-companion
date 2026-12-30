import { UiFailure } from '../interfaceLanguage/issue';
import type {
  SopInsights,
  ProcedureLog,
  ProcedureLogEntry,
  SopInsightRecord,
} from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { taskKey, tasks, type TaskDetail } from '../tasks/taskClient';
import { isRecord, validateReport, type Entry, type Scope } from './report';

export function authorized(owner: LeanOwner) {
  return owner.supervise && owner.procedures && owner.valid();
}

function check(owner: LeanOwner, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!authorized(owner)) throw new UiFailure('Reopen Procedures with supervisor access.');
}

export async function readReport(owner: LeanOwner, scope: Scope, signal: AbortSignal) {
  check(owner, signal);
  const { paged, ...query } = scope;
  const initial =
    paged || query.full_history ? { source: 'records' as const, offset: 0 } : undefined;
  const report = await lean.sopInsights(
    owner,
    { ...query, ...(initial ? { page: initial } : {}) },
    signal,
  );
  check(owner, signal);
  if (!initial) return validateReport(report, scope);
  const joined = { ...report, records: [], dates: [], next_page: undefined } as typeof report;
  let page = report;
  let current: 'records' | 'dates' = 'records';
  for (;;) {
    if (
      page.audit_ready !== true ||
      page.start_date !== report.start_date ||
      page.end_date !== report.end_date ||
      !Array.isArray(page.records) ||
      !Array.isArray(page.dates) ||
      page.records.length + page.dates.length > 3000 ||
      (current === 'dates' && page.records.length > 0)
    )
      throw changed();
    joined.records.push(...page.records);
    joined.dates.push(...page.dates);
    // Do not exhaust the webview on an accidental multi-year selection.
    if (joined.records.length + joined.dates.length > 100_000)
      throw new UiFailure('Over 100,000 entries. Choose one station, instruction or date range.');
    const next = page.next_page;
    if (!next) break;
    if (
      (!page.records.length && !page.dates.length) ||
      (next.source !== 'records' && next.source !== 'dates') ||
      (next.source === 'records' && (current === 'dates' || page.dates.length > 0)) ||
      next.offset !== (next.source === 'records' ? joined.records.length : joined.dates.length)
    )
      throw changed();
    current = next.source;
    page = await lean.sopInsights(owner, { ...query, page: next }, signal);
    check(owner, signal);
  }
  return validateReport(joined, scope);
}

// The ordinary dashboard deliberately omits notes and item-level evidence.
// Fetch only the visible record IDs chosen for the audit. Recheck the full
// selection after all of the detail groups and before generating either file.
export async function auditDetails(
  owner: LeanOwner,
  scope: Scope,
  data: SopInsights,
  records: SopInsightRecord[],
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
) {
  check(owner, signal);
  if (!data.audit_ready) return records;
  const checked: SopInsightRecord[] = [];
  for (let i = 0; i < records.length; i += 100) {
    const batch = records.slice(i, i + 100);
    const response = await lean.sopInsights(
      owner,
      {
        start_date: data.start_date,
        end_date: data.end_date,
        procedure_id: scope.procedure_id,
        station: scope.station,
        audit_ids: batch.map((r) => r.record_id),
      },
      signal,
    );
    check(owner, signal);
    if (
      response.audit_ready !== true ||
      response.start_date !== data.start_date ||
      response.end_date !== data.end_date ||
      response.next_page ||
      !Array.isArray(response.dates) ||
      response.dates.length ||
      !Array.isArray(response.records) ||
      response.records.length !== batch.length
    )
      throw changed();
    const ids = new Map(response.records.map((r) => [r.record_id, r]));
    for (const original of batch) {
      const current = ids.get(original.record_id);
      if (!current?.audit) throw changed();
      const { audit, ...summary } = current;
      const passed = audit.passed;
      if (
        JSON.stringify(summary) !== JSON.stringify(original) ||
        !Array.isArray(passed) ||
        new Set(passed).size !== passed.length ||
        passed.some(
          (step) =>
            !Number.isInteger(step) || step < 1 || step > 40 || original.failed.includes(step),
        ) ||
        (original.action !== 'run' &&
          (passed.length || audit.started_at || audit.quantity || audit.planned_seconds)) ||
        (audit.started_at !== null &&
          (!Number.isFinite(Date.parse(audit.started_at)) ||
            Date.parse(audit.started_at) > Date.parse(original.recorded_at))) ||
        (audit.quantity !== null &&
          (!Number.isSafeInteger(audit.quantity) || audit.quantity < 1)) ||
        (audit.planned_seconds !== null &&
          (!Number.isSafeInteger(audit.planned_seconds) || audit.planned_seconds < 1)) ||
        [audit.comment, audit.resolution].some(
          (value) => value !== null && (typeof value !== 'string' || value.length > 2400),
        )
      )
        throw changed();
      checked.push(current);
    }
    progress?.(checked.length, records.length);
  }
  return checked;
}

function changed() {
  return new UiFailure('This activity changed. Return to the dashboard to refresh the results.');
}

function sameTime(left: string | null, right: string | null) {
  return left === right || (!!left && !!right && Date.parse(left) === Date.parse(right));
}

function sameRecord(entry: ProcedureLogEntry, row: SopInsightRecord) {
  return (
    entry.revision === row.revision &&
    entry.actor === row.actor.sid &&
    entry.action === row.action &&
    sameTime(entry.recorded_at, row.recorded_at) &&
    sameTime(entry.resolved_at, row.resolved_at) &&
    (entry.assignment_version ?? '0') === row.assignment_version &&
    entry.assignee?.sid === row.assignee?.sid &&
    JSON.stringify(entry.failed) === JSON.stringify(row.failed) &&
    JSON.stringify(entry.critical_failed ?? []) === JSON.stringify(row.critical_failed)
  );
}

async function readRecord(owner: LeanOwner, row: SopInsightRecord, signal: AbortSignal) {
  // The procedure log does a substring search. Recheck current job visibility and
  // accept only the original signed record, even if another note mentions its ID.
  const day = new Date(row.recorded_at).toISOString().slice(0, 10);
  const scope = { procedure_id: row.procedure_id, start_date: day, end_date: day };
  const current = await readReport(owner, { ...scope, station: row.station }, signal);
  const refreshed = current.records.find((record) => record.record_id === row.record_id);
  if (JSON.stringify(refreshed) !== JSON.stringify(row)) throw changed();
  const seen = new Set<string>();
  let offset = 0;
  while (offset < 3000) {
    const page: ProcedureLog = await lean.log(
      owner,
      { ...scope, search: row.record_id, show: row.action, offset },
      signal,
    );
    check(owner, signal);
    if (
      !Array.isArray(page.entries) ||
      page.entries.length > 20 ||
      (page.next_offset !== null &&
        (page.entries.length !== 20 || page.next_offset !== offset + 20))
    )
      throw changed();
    for (const entry of page.entries) {
      if (!entry.record_id || seen.has(entry.record_id)) throw changed();
      seen.add(entry.record_id);
    }
    const entry = page.entries.find((item) => item.record_id === row.record_id);
    if (entry) {
      if (!sameRecord(entry, row)) throw changed();
      if (!current.audit_ready || entry.action !== 'run') return { entry };
      const [proof] = await auditDetails(
        owner,
        { ...scope, station: row.station },
        current,
        [row],
        signal,
      );
      if (
        !proof.audit ||
        proof.audit.comment !== entry.note ||
        (entry.started_at && !sameTime(entry.started_at, proof.audit.started_at))
      )
        throw changed();
      return {
        entry: { ...entry, started_at: proof.audit.started_at },
        planned: proof.audit.planned_seconds,
      };
    }
    if (page.next_offset === null) break;
    offset = page.next_offset;
  }
  throw changed();
}

export async function readEvidence(
  owner: LeanOwner,
  row: Entry,
  signal: AbortSignal,
): Promise<{ entry: ProcedureLogEntry; planned?: number | null } | { detail: TaskDetail }> {
  check(owner, signal);
  if (isRecord(row)) return readRecord(owner, row, signal);
  const detail = await tasks.detail(owner, taskKey(row), signal);
  check(owner, signal);
  const { item } = detail;
  if (
    !item ||
    item.task_id !== row.task_id ||
    item.due_on !== row.due_on ||
    item.event !== row.event ||
    item.procedure_id !== row.procedure_id ||
    item.revision !== row.revision ||
    item.worker.sid !== row.worker.sid ||
    item.missed !== row.missed ||
    item.failed_count !== row.failed_count ||
    !sameTime(item.due_at, row.due_at) ||
    (item.status === 'recheck') !== row.resolved
  )
    throw changed();
  return { detail };
}

// A check can have several attempts, with the photo on the task event rather
// than in the run's answers. Preserve native history paging for earlier events.
export async function readLinkedTask(owner: LeanOwner, row: SopInsightRecord, signal: AbortSignal) {
  check(owner, signal);
  if (!row.task_id || !row.due_on || row.action !== 'run') throw changed();
  const detail = await tasks.detail(owner, { task_id: row.task_id, due_on: row.due_on }, signal);
  check(owner, signal);
  const { item } = detail;
  if (
    !item ||
    item.task_id !== row.task_id ||
    item.due_on !== row.due_on ||
    item.procedure_id !== row.procedure_id ||
    item.revision !== row.revision ||
    item.station !== row.station ||
    !Array.isArray(item.history)
  )
    throw changed();
  const attempt = item.history.find((event) => event.record_id === row.record_id);
  if (
    attempt
      ? attempt.actor.sid !== row.actor.sid ||
        attempt.action !== (row.failed.length ? 'failed' : 'done') ||
        !sameTime(attempt.resolved_at, row.resolved_at)
      : detail.next_offset !== 10 || item.history.length !== 10
  )
    throw changed();
  return detail;
}
