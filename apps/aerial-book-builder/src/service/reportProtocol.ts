import { counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import { reportSelection } from './reportFiles';
import type {
  GenerateReportBody,
  PrepareReportBody,
  ReportTableBody,
  ReportWorkResponse,
  ServiceContext,
} from './generated/types.gen';

export type ReportIntent =
  | ({ kind: 'table' } & ReportTableBody)
  | ({ kind: 'prepare' } & PrepareReportBody)
  | ({ kind: 'generate' } & GenerateReportBody);
export type ReportBasis = Pick<
  ReportTableBody,
  'expected_context' | 'generation_id' | 'policy_revision' | 'business_date'
>;
export type ReportReference = {
  version: 1;
  context: ServiceContext;
  job_id: string;
  operation: ReportWorkResponse['operation'];
  generation_id: string;
  policy_revision: string;
  business_date: string;
  state: ReportWorkResponse['state'];
  state_revision: string;
  error: ReportWorkResponse['error'];
  at: string;
  table_request: ReportTableBody | null;
  preparation_id: string | null;
  scope_label: string;
  visible_count: number | null;
};
export const resultIdentity = /^(?!0{32}$)[0-9a-f]{32}$/;
const digest = /^[0-9a-f]{64}$/;
const states = ['queued', 'running', 'completed', 'failed', 'uncertain', 'cancelled'];
const commonErrors = ['worker_lost', 'deadline_exceeded', 'invalid_result', 'cleanup_unverified'];
const errors = {
  table: [...commonErrors, 'table_failed', 'table_limit', 'no_units'],
  prepare: [...commonErrors, 'preparation_failed', 'no_units', 'stale_table', 'invalid_rows'],
  generate: [
    ...commonErrors,
    'generation_failed',
    'preparation_unavailable',
    'warnings_changed',
    'source_now_stale',
    'artifact_limit',
  ],
};
function exact(value: Record<string, unknown>, keys: string) {
  return Object.keys(value).sort().join() === keys.split(',').sort().join();
}
function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Array.from(value).length <= 256 &&
    !!value.trim() &&
    Array.from(value).every((char) => char.charCodeAt(0) >= 32)
  );
}
function strings(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every(text);
}
export function businessDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-'))
    return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function basis(value: Record<string, unknown>) {
  return (
    isContext(value.expected_context) &&
    typeof value.generation_id === 'string' &&
    digest.test(value.generation_id) &&
    counter(value.policy_revision) &&
    businessDate(value.business_date)
  );
}
function scope(value: Record<string, unknown>) {
  const aerials = value.aerials === undefined ? [] : value.aerials,
    sales = value.sales_order === undefined ? [] : value.sales_order,
    units = value.unit_types === undefined ? [] : value.unit_types;
  return (
    strings(aerials, 500) &&
    strings(sales, 500) &&
    aerials.length + sales.length > 0 &&
    Array.isArray(units) &&
    units.length <= 4 &&
    units.every((unit) => ['aerial', 'kit', 'part_order', 'decal'].includes(unit))
  );
}
export function validReportIntent(value: unknown): value is ReportIntent {
  if (!record(value) || !isContext(value.expected_context)) return false;
  const base = ['kind', 'expected_context'];
  if (value.kind === 'generate') {
    const warnings = value.accepted_warning_ids === undefined ? [] : value.accepted_warning_ids;
    return (
      Object.keys(value).every((key) =>
        [...base, 'preparation_id', 'accepted_warning_ids'].includes(key),
      ) &&
      typeof value.preparation_id === 'string' &&
      resultIdentity.test(value.preparation_id) &&
      Array.isArray(warnings) &&
      warnings.length <= 1 &&
      warnings.every((warning) => warning === `${value.preparation_id}:source`)
    );
  }
  const allowed = [
    ...base,
    'generation_id',
    'policy_revision',
    'business_date',
    'aerials',
    'sales_order',
    'unit_types',
  ];
  if (!basis(value) || !scope(value)) return false;
  if (value.kind === 'table') return Object.keys(value).every((key) => allowed.includes(key));
  return (
    value.kind === 'prepare' &&
    Object.keys(value).every((key) =>
      [
        ...allowed,
        'table_id',
        'visible_parts',
        'filter_needs_only',
        'filter_types',
        'filter_search',
      ].includes(key),
    ) &&
    typeof value.table_id === 'string' &&
    digest.test(value.table_id) &&
    strings(value.visible_parts, 10000) &&
    (value.filter_search === undefined ||
      (typeof value.filter_search === 'string' && value.filter_search.length <= 4096)) &&
    (value.filter_needs_only === undefined || typeof value.filter_needs_only === 'boolean') &&
    (value.filter_types === undefined || strings(value.filter_types, 500))
  );
}
function freshness(value: unknown) {
  return (
    record(value) &&
    exact(value, 'last_load,is_stale,offline') &&
    (value.last_load === null ||
      (typeof value.last_load === 'string' && value.last_load.length <= 64)) &&
    typeof value.is_stale === 'boolean' &&
    typeof value.offline === 'boolean'
  );
}
function reviewed(value: unknown, jobId: string) {
  if (
    !record(value) ||
    !exact(value, 'preparation_id,source,warning_ids,missing_drawings,drawing_problems') ||
    value.preparation_id !== jobId ||
    !freshness(value.source) ||
    !Array.isArray(value.warning_ids) ||
    !Array.isArray(value.missing_drawings) ||
    value.missing_drawings.length ||
    !Array.isArray(value.drawing_problems) ||
    value.drawing_problems.length
  )
    return false;
  const source = value.source as { is_stale: boolean; offline: boolean };
  return (
    JSON.stringify(value.warning_ids) ===
    JSON.stringify(source.is_stale || source.offline ? [`${jobId}:source`] : [])
  );
}
function table(value: unknown, date: string) {
  if (
    !record(value) ||
    !exact(value, 'table_id,aerial_parts,items,planning') ||
    typeof value.table_id !== 'string' ||
    !digest.test(value.table_id) ||
    !strings(value.aerial_parts, 10000) ||
    !value.aerial_parts.length ||
    !Array.isArray(value.items) ||
    value.items.length > 10000 ||
    !record(value.planning)
  )
    return false;
  const plan = value.planning;
  if (
    !exact(
      plan,
      'mode,authoritative_path,writes_permitted,snapshot_id,as_of_date,policy_version,freshness',
    ) ||
    plan.mode !== 'canonical' ||
    plan.authoritative_path !== 'canonical' ||
    plan.writes_permitted !== false ||
    !text(plan.snapshot_id) ||
    !text(plan.policy_version) ||
    plan.as_of_date !== date ||
    !freshness(plan.freshness)
  )
    return false;
  return validRows(value.items);
}
function validRows(items: unknown) {
  const parts = new Set<string>();
  return (
    Array.isArray(items) &&
    items.length <= 10000 &&
    items.every((row) => {
      if (
        !record(row) ||
        !exact(
          row,
          'part_number,description,ticket_type,qty_required,on_hand,net_needed,lead_days,lead_source',
        ) ||
        !text(row.part_number) ||
        parts.has(row.part_number) ||
        typeof row.description !== 'string' ||
        row.description.length > 4096 ||
        !text(row.ticket_type) ||
        ![row.qty_required, row.on_hand, row.net_needed, row.lead_days].every(
          (n) => typeof n === 'number' && Number.isFinite(n),
        ) ||
        (row.lead_days as number) < 0 ||
        typeof row.lead_source !== 'string' ||
        !['override', 'pcmrp', 'type_default', 'global_default'].includes(row.lead_source)
      )
        return false;
      parts.add(row.part_number);
      return true;
    })
  );
}
export function readReportSnapshot(reply: ReportWorkResponse, reference: ReportReference) {
  const { snapshot, ...receipt } = reply;
  const job = readReportJob(receipt, reference.context);
  if (
    !record(snapshot) ||
    !exact(
      snapshot,
      'table_id,scope,root_parts,filter_types,filter_needs_only,filter_search,items',
    ) ||
    job.job_id !== reference.job_id ||
    job.state !== 'completed' ||
    job.state_revision !== reference.state_revision ||
    job.operation !== reference.operation ||
    job.generation_id !== reference.generation_id ||
    job.policy_revision !== reference.policy_revision ||
    job.business_date !== reference.business_date ||
    (job.pdf && job.pdf.preparation_id !== reference.preparation_id) ||
    !record(snapshot.scope) ||
    !exact(snapshot.scope, 'sales_order,aerials,unit_types') ||
    !scope(snapshot.scope) ||
    !strings(snapshot.root_parts, 10000) ||
    !snapshot.root_parts.length ||
    !strings(snapshot.filter_types, 500) ||
    typeof snapshot.filter_needs_only !== 'boolean' ||
    (snapshot.filter_search !== null &&
      (typeof snapshot.filter_search !== 'string' || snapshot.filter_search.length > 4096)) ||
    !digest.test(snapshot.table_id) ||
    (job.table
      ? snapshot.table_id !== job.table.table_id ||
        snapshot.items !== null ||
        JSON.stringify(snapshot.root_parts) !== JSON.stringify(job.table.aerial_parts) ||
        snapshot.filter_types.length !== 0 ||
        snapshot.filter_needs_only ||
        snapshot.filter_search !== ''
      : !validRows(snapshot.items))
  ) {
    throw new Error('The saved Report rows and filters could not be verified.');
  }
  return { ...snapshot, items: job.table?.items ?? snapshot.items! };
}
export function readReportJob(value: unknown, context: ServiceContext): ReportWorkResponse {
  if (
    !record(value) ||
    !exact(
      value,
      'contract,context,job_id,operation,generation_id,policy_revision,business_date,state,state_revision,error,table,reviewed,pdf',
    ) ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, context) ||
    typeof value.job_id !== 'string' ||
    !resultIdentity.test(value.job_id) ||
    typeof value.operation !== 'string' ||
    !['table', 'prepare', 'generate'].includes(value.operation) ||
    !basis({ ...value, expected_context: value.context }) ||
    typeof value.state !== 'string' ||
    !states.includes(value.state) ||
    !counter(value.state_revision)
  ) {
    throw new Error('The service returned an invalid Report identity or status.');
  }
  const job = value as unknown as ReportWorkResponse;
  const hasError = job.state === 'failed' || job.state === 'uncertain';
  if (hasError ? !errors[job.operation].includes(job.error ?? '') : job.error !== null)
    throw new Error('Invalid Report failure receipt.');
  const complete = job.state === 'completed';
  if (job.operation !== 'table' || !complete) {
    if (job.table !== null) throw new Error('Unexpected Report table.');
  } else if (!table(job.table, job.business_date))
    throw new Error('Invalid canonical Report table.');
  if (job.operation !== 'prepare' || !complete) {
    if (job.reviewed !== null) throw new Error('Unexpected Report review.');
  } else if (!reviewed(job.reviewed, job.job_id))
    throw new Error('Invalid retained Report review.');
  if (job.operation !== 'generate' || !complete) {
    if (job.pdf !== null) throw new Error('Unexpected Report PDF.');
  } else {
    if (
      !job.pdf ||
      !exact(job.pdf, 'preparation_id,source,artifact') ||
      !resultIdentity.test(job.pdf.preparation_id) ||
      !freshness(job.pdf.source)
    )
      throw new Error('Invalid Report PDF receipt.');
    if (
      !record(job.pdf.artifact) ||
      !exact(job.pdf.artifact, 'version,artifact_id,sha256,byte_length,page_count,page_sizes')
    )
      throw new Error('Invalid Report original descriptor.');
    reportSelection(job);
  }
  return job;
}
export function preparationJob(value: unknown, context: ServiceContext) {
  if (!record(value) || !('preparation_id' in value))
    throw new Error('Invalid preparation receipt.');
  const { preparation_id, ...rest } = value;
  return readReportJob(
    { ...rest, job_id: preparation_id, operation: 'prepare', table: null, pdf: null },
    context,
  );
}
export function validReportReference(value: unknown): value is ReportReference {
  if (
    !record(value) ||
    !exact(
      value,
      'version,context,job_id,operation,generation_id,policy_revision,business_date,state,state_revision,error,at,table_request,preparation_id,scope_label,visible_count',
    ) ||
    value.version !== 1 ||
    !isContext(value.context) ||
    typeof value.job_id !== 'string' ||
    !resultIdentity.test(value.job_id) ||
    typeof value.operation !== 'string' ||
    !['table', 'prepare', 'generate'].includes(value.operation) ||
    typeof value.state !== 'string' ||
    !states.includes(value.state) ||
    !counter(value.state_revision) ||
    !basis({ ...value, expected_context: value.context }) ||
    typeof value.at !== 'string' ||
    !Number.isFinite(Date.parse(value.at))
  )
    return false;
  const reference = value as unknown as ReportReference;
  if (
    typeof reference.scope_label !== 'string' ||
    !reference.scope_label.trim() ||
    Array.from(reference.scope_label).length > 1024 ||
    Array.from(reference.scope_label).some((char) => char.charCodeAt(0) < 32) ||
    (reference.visible_count !== null &&
      (!Number.isInteger(reference.visible_count) ||
        reference.visible_count < 0 ||
        reference.visible_count > 10000))
  )
    return false;
  if (
    ['failed', 'uncertain'].includes(reference.state)
      ? !errors[reference.operation].includes(reference.error ?? '')
      : reference.error !== null
  )
    return false;
  if (reference.operation === 'table') {
    return (
      reference.preparation_id === null &&
      validReportIntent({ ...reference.table_request, kind: 'table' }) &&
      sameContext(reference.table_request?.expected_context, reference.context) &&
      reference.table_request?.generation_id === reference.generation_id &&
      reference.table_request.policy_revision === reference.policy_revision &&
      reference.table_request.business_date === reference.business_date
    );
  }
  return (
    reference.table_request === null &&
    (reference.operation === 'generate'
      ? typeof reference.preparation_id === 'string' &&
        resultIdentity.test(reference.preparation_id)
      : reference.preparation_id === null)
  );
}

export function readReportBasis(value: unknown, instanceId: string): ReportBasis {
  if (
    !record(value) ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    value.context.instance_id !== instanceId ||
    typeof value.role !== 'string' ||
    !['Administrator', 'Operator'].includes(value.role) ||
    !record(value.result) ||
    !record(value.result.planning)
  )
    throw new Error('The Report source is unavailable.');
  const planning = value.result.planning;
  const selected = {
    expected_context: value.context,
    generation_id: value.generation_id,
    policy_revision: value.policy_revision,
    business_date: planning.as_of_date,
  };
  if (
    !basis(selected) ||
    planning.mode !== 'canonical' ||
    planning.authoritative_path !== 'canonical' ||
    planning.writes_permitted !== false
  )
    throw new Error('The canonical Report source is unavailable.');
  return structuredClone(selected) as ReportBasis;
}

export function reportScopeLabel(scope: Pick<ReportTableBody, 'aerials' | 'sales_order'>) {
  const sales = scope.sales_order ?? [],
    parts = sales.length ? sales : (scope.aerials ?? []);
  return `${sales.length ? 'Sales Orders' : 'Root parts'}: ${parts.slice(0, 2).join(', ')}${parts.length > 2 ? ` (+${parts.length - 2})` : ''}`;
}
