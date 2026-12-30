import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import { documentDigest, documentIdentity, validDocumentOriginal } from './documentOriginal';
import { validIndividualPart as part } from './individualIdentity';
import { sameManualSelection, type DirectComponent } from './individualRows';
import type {
  AssemblyResponse,
  CalculateIndividualBomBody,
  GenerateIndividualBody,
  IndividualWorkResponse,
  PrepareIndividualBody,
  ServiceContext,
} from './generated/types.gen';

export type IndividualBasis = Pick<
  CalculateIndividualBomBody,
  'expected_context' | 'generation_id' | 'policy_revision' | 'business_date'
>;
export type IndividualIntent =
  | ({ kind: 'bom' } & CalculateIndividualBomBody)
  | ({ kind: 'prepare' } & PrepareIndividualBody)
  | ({ kind: 'generate' } & GenerateIndividualBody);

export type IndividualReference = Pick<
  IndividualWorkResponse,
  | 'context'
  | 'job_id'
  | 'operation'
  | 'generation_id'
  | 'policy_revision'
  | 'business_date'
  | 'state'
  | 'state_revision'
  | 'error'
> & {
  version: 1;
  intent: IndividualIntent;
  at: string;
};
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
export function exact(value: Record<string, unknown>, keys: string) {
  return Object.keys(value).sort().join() === keys.split(',').sort().join();
}
const text = (value: unknown): value is string => typeof value === 'string';
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
const digest = (value: unknown): value is string =>
  typeof value === 'string' && documentDigest.test(value);
const identity = (value: unknown): value is string =>
  typeof value === 'string' && documentIdentity.test(value);
function day(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    Number(value.slice(0, 4)) < 1
  )
    return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function freshness(value: unknown) {
  return (
    record(value) &&
    exact(value, 'last_load,is_stale,offline') &&
    (value.last_load === null || text(value.last_load)) &&
    typeof value.is_stale === 'boolean' &&
    typeof value.offline === 'boolean'
  );
}
function planning(value: unknown, date: string) {
  return (
    record(value) &&
    exact(value, 'snapshot_id,as_of_date,policy_version,source_time') &&
    text(value.snapshot_id) &&
    !!value.snapshot_id &&
    text(value.policy_version) &&
    !!value.policy_version &&
    value.as_of_date === date &&
    (value.source_time === null || text(value.source_time))
  );
}
export function validIndividualBasis(
  value: unknown,
): value is IndividualBasis & Record<string, unknown> {
  return (
    record(value) &&
    isContext(value.expected_context) &&
    digest(value.generation_id) &&
    counter(value.policy_revision) &&
    day(value.business_date)
  );
}
function manualItems(value: unknown) {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 500 &&
    new Set(value.map((row) => (record(row) ? row.part_number : null))).size === value.length &&
    value.every(
      (row) =>
        record(row) && exact(row, 'part_number,qty') && part(row.part_number) && positive(row.qty),
    )
  );
}
function library(value: unknown) {
  return (
    value === null ||
    (record(value) &&
      exact(value, 'resource_id,generation_id') &&
      canonicalUuid(value.resource_id) &&
      digest(value.generation_id))
  );
}
function warnings(value: unknown, id: string) {
  return (
    Array.isArray(value) &&
    value.length <= 2 &&
    new Set(value).size === value.length &&
    value.every((item) => item === id + ':source' || item === id + ':drawings')
  );
}
function validSeparateRequest(value: unknown) {
  return (
    record(value) &&
    exact(value, 'book_job_id,packet_number,reason') &&
    identity(value.book_job_id) &&
    positive(value.packet_number) &&
    value.packet_number <= 10000 &&
    text(value.reason) &&
    value.reason.length <= 256 &&
    !!value.reason.trim() &&
    [...value.reason].every((letter) => letter.charCodeAt(0) >= 32)
  );
}
export function validIndividualIntent(value: unknown): value is IndividualIntent {
  if (!record(value) || !isContext(value.expected_context)) return false;
  if (value.kind === 'generate')
    return (
      exact(
        value,
        'kind,expected_context,preparation_id,accepted_warning_ids' +
          ('separate_request' in value ? ',separate_request' : ''),
      ) &&
      (!('separate_request' in value) || validSeparateRequest(value.separate_request)) &&
      identity(value.preparation_id) &&
      warnings(value.accepted_warning_ids, value.preparation_id)
    );
  if (!validIndividualBasis(value)) return false;
  if (value.kind === 'bom')
    return (
      exact(
        value,
        'kind,expected_context,generation_id,policy_revision,business_date,part_number',
      ) && part(value.part_number)
    );
  return (
    value.kind === 'prepare' &&
    exact(
      value,
      'kind,expected_context,generation_id,policy_revision,business_date,library,items',
    ) &&
    library(value.library) &&
    manualItems(value.items)
  );
}
function node(value: unknown) {
  const stack: unknown[] = [value],
    visited = new Set<object>();
  while (stack.length) {
    const row = stack.pop();
    if (
      !record(row) ||
      visited.has(row) ||
      !exact(
        row,
        'part_number,description,model_no,rev_level,level,qty_per,qty_required,on_hand,effective_available,part_assy,locate,uom,item_number,refdesmemo,ticket_type,children,is_override,override_notes,force_work_order,comment',
      ) ||
      !part(row.part_number) ||
      !Number.isInteger(row.level) ||
      !Array.isArray(row.children)
    )
      return false;
    if (
      ![
        'description',
        'model_no',
        'rev_level',
        'part_assy',
        'locate',
        'uom',
        'item_number',
        'refdesmemo',
        'ticket_type',
        'override_notes',
        'comment',
      ].every((key) => text(row[key])) ||
      !['qty_per', 'qty_required', 'on_hand', 'effective_available'].every((key) =>
        finite(row[key]),
      ) ||
      typeof row.is_override !== 'boolean' ||
      typeof row.force_work_order !== 'boolean'
    )
      return false;
    visited.add(row);
    for (const child of row.children) {
      if (!record(child)) return false;
      stack.push(child);
    }
  }
  return true;
}
function skipped(value: unknown) {
  return (
    Array.isArray(value) &&
    value.length <= 500 &&
    value.every(
      (row) =>
        record(row) &&
        exact(row, 'part_number,reason') &&
        part(row.part_number) &&
        row.reason === 'Part not found',
    ) &&
    new Set(value.map((row) => row.part_number)).size === value.length
  );
}
function reviewed(value: unknown, id: string, date: string) {
  if (
    !record(value) ||
    !exact(
      value,
      'preparation_id,source,warning_ids,missing_drawings,drawing_problems,planning,packets,skipped',
    ) ||
    value.preparation_id !== id ||
    !freshness(value.source) ||
    !planning(value.planning, date) ||
    !warnings(value.warning_ids, id) ||
    !skipped(value.skipped) ||
    !Array.isArray(value.packets) ||
    value.packets.length > 500 ||
    !Array.isArray(value.missing_drawings) ||
    value.missing_drawings.length > 500 ||
    !value.missing_drawings.every(part) ||
    !Array.isArray(value.drawing_problems) ||
    value.drawing_problems.length > 20000
  )
    return false;
  if (
    !value.drawing_problems.every(
      (row) =>
        record(row) &&
        exact(row, 'part_number,filename,reason') &&
        part(row.part_number) &&
        text(row.filename) &&
        typeof row.reason === 'string' &&
        !/[\\/]/.test(row.filename) &&
        [
          'root_unavailable',
          'no_association',
          'custom_file_missing',
          'file_missing',
          'unreadable_file',
        ].includes(row.reason),
    )
  )
    return false;
  const names = new Set<string>();
  return (
    value.packets.every((row) => {
      if (
        !record(row) ||
        !exact(row, 'part_number,qty,root,drawing_exclusion,drawings') ||
        !part(row.part_number) ||
        names.has(row.part_number) ||
        !positive(row.qty) ||
        !node(row.root) ||
        !record(row.root) ||
        row.root.part_number !== row.part_number ||
        row.root.qty_per !== 1 ||
        row.root.qty_required !== row.qty ||
        (row.drawing_exclusion !== null &&
          row.drawing_exclusion !== 'explicit_exclusion' &&
          row.drawing_exclusion !== 'purchased_raw_material') ||
        !Array.isArray(row.drawings) ||
        row.drawings.length > 20000 ||
        (row.drawing_exclusion !== null && row.drawings.length > 0)
      )
        return false;
      names.add(row.part_number);
      return row.drawings.every(
        (drawing) =>
          record(drawing) &&
          exact(drawing, 'sha256,byte_length,page_count') &&
          digest(drawing.sha256) &&
          positive(drawing.byte_length) &&
          drawing.byte_length <= 64 * 1024 * 1024 &&
          positive(drawing.page_count) &&
          drawing.page_count <= 2000,
      );
    }) && !(value.skipped as { part_number: string }[]).some((row) => names.has(row.part_number))
  );
}
export function readAssemblyPage(value: unknown, instanceId: string): AssemblyResponse {
  if (
    !record(value) ||
    !exact(value, 'contract,context,role,generation_id,policy_revision,cursor,freshness,result') ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    value.context.instance_id !== instanceId ||
    typeof value.role !== 'string' ||
    !['Administrator', 'Operator'].includes(value.role) ||
    !digest(value.generation_id) ||
    !counter(value.policy_revision) ||
    !counter(value.cursor, true) ||
    !freshness(value.freshness) ||
    !record(value.result) ||
    !exact(value.result, 'items,total,business_date') ||
    !day(value.result.business_date) ||
    !Array.isArray(value.result.items) ||
    value.result.items.length > 500 ||
    typeof value.result.total !== 'number' ||
    !Number.isSafeInteger(value.result.total) ||
    value.result.total < value.result.items.length ||
    !value.result.items.every(
      (row) =>
        record(row) &&
        exact(
          row,
          'partno,descript,part_assy,parttype,onhand,area2qty' +
            ('stock_targets' in row ? ',stock_targets' : ''),
        ) &&
        (!('stock_targets' in row) || validTargets(row.stock_targets)) &&
        part(row.partno) &&
        (row.descript === null || text(row.descript)) &&
        row.part_assy === 'A' &&
        text(row.parttype) &&
        (row.onhand === null || finite(row.onhand)) &&
        (row.area2qty === null || finite(row.area2qty)),
    )
  )
    throw new Error('The assembly source is unavailable or changed.');
  return value as unknown as AssemblyResponse;
}
function validTargets(value: unknown) {
  return (
    value == null ||
    (record(value) &&
      exact(value, 'minimum,maximum,shortage_to_minimum,replenishment_quantity') &&
      finite(value.minimum) &&
      value.minimum >= 0 &&
      (value.maximum === null || (finite(value.maximum) && value.maximum > 0)) &&
      finite(value.shortage_to_minimum) &&
      value.shortage_to_minimum >= 0 &&
      finite(value.replenishment_quantity) &&
      value.replenishment_quantity >= 0)
  );
}
export function readWorkOrderComponentPage(
  value: unknown,
  basis: IndividualBasis,
  parent: string,
  offset: number,
) {
  if (
    !record(value) ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, basis.expected_context) ||
    typeof value.role !== 'string' ||
    !['Operator', 'Administrator'].includes(value.role) ||
    !counter(value.cursor, true) ||
    !freshness(value.freshness) ||
    value.generation_id !== basis.generation_id ||
    value.policy_revision !== basis.policy_revision ||
    !record(value.result) ||
    value.result.business_date !== basis.business_date ||
    value.result.part_number !== parent ||
    !Number.isSafeInteger(value.result.total) ||
    typeof value.result.total !== 'number' ||
    value.result.total < offset ||
    value.result.total > 1_000_000 ||
    !Array.isArray(value.result.rows) ||
    value.result.rows.length !== Math.min(100, value.result.total - offset) ||
    !value.result.rows.every(
      (row) =>
        record(row) &&
        part(row.part_number) &&
        text(row.description) &&
        text(row.part_assy) &&
        text(row.ticket_type) &&
        finite(row.qty_per) &&
        finite(row.qty_required) &&
        finite(row.on_hand),
    )
  ) {
    throw new Error('The Work Order components differ from the current assembly selection.');
  }
  return { rows: value.result.rows as DirectComponent[], total: value.result.total };
}
export function readIndividualJob(value: unknown, context: ServiceContext): IndividualWorkResponse {
  if (
    !record(value) ||
    !exact(
      value,
      'contract,context,job_id,operation,generation_id,policy_revision,business_date,state,state_revision,error,bom,reviewed,pdf' +
        ('separate_request' in value ? ',separate_request' : ''),
    ) ||
    ('separate_request' in value &&
      (!validSeparateRequest(value.separate_request) ||
        value.operation !== 'generate' ||
        value.state !== 'completed')) ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, context) ||
    !identity(value.job_id) ||
    typeof value.operation !== 'string' ||
    !['table', 'prepare', 'generate'].includes(value.operation) ||
    !validIndividualBasis({ ...value, expected_context: value.context }) ||
    typeof value.state !== 'string' ||
    !states.includes(value.state) ||
    !counter(value.state_revision)
  )
    throw new Error('The service returned an invalid Work Order identity or status.');
  const job = value as unknown as IndividualWorkResponse;
  if (
    job.state === 'failed' || job.state === 'uncertain'
      ? !errors[job.operation].includes(job.error ?? '')
      : job.error !== null
  )
    throw new Error('Invalid Work Order failure receipt.');
  const complete = job.state === 'completed';
  if (job.operation === 'table' && complete) {
    const bom = job.bom;
    if (
      !record(bom) ||
      !exact(bom, 'bom_id,unit_quantity,root,planning,source') ||
      bom.bom_id !== job.job_id ||
      bom.unit_quantity !== 1 ||
      !node(bom.root) ||
      bom.root.qty_required !== 1 ||
      bom.root.qty_per !== 1 ||
      !planning(bom.planning, job.business_date) ||
      !freshness(bom.source) ||
      bom.planning.source_time !== bom.source.last_load
    )
      throw new Error('Invalid unit BOM review.');
  } else if (job.bom !== null) throw new Error('Unexpected Work Order BOM.');
  if (job.operation === 'prepare' && complete) {
    if (!reviewed(job.reviewed, job.job_id, job.business_date))
      throw new Error('Invalid retained Work Order review.');
  } else if (job.reviewed !== null) throw new Error('Unexpected Work Order review.');
  if (job.operation === 'generate' && complete) {
    const pdf = job.pdf;
    if (
      !record(pdf) ||
      !exact(pdf, 'preparation_id,source,artifact,packets,skipped') ||
      !identity(pdf.preparation_id) ||
      !freshness(pdf.source) ||
      !validDocumentOriginal(pdf.artifact) ||
      !Array.isArray(pdf.packets) ||
      pdf.packets.length < 1 ||
      pdf.packets.length > 500 ||
      !skipped(pdf.skipped)
    )
      throw new Error('Invalid Work Order PDF receipt.');
    const parts = new Set<string>(),
      originals = new Set([pdf.artifact.artifact_id]);
    let pages = 0;
    for (const row of pdf.packets) {
      if (
        !record(row) ||
        !exact(row, 'part_number,qty,artifact,has_drawing') ||
        !part(row.part_number) ||
        parts.has(row.part_number) ||
        !positive(row.qty) ||
        typeof row.has_drawing !== 'boolean' ||
        !validDocumentOriginal(row.artifact) ||
        originals.has(row.artifact.artifact_id)
      )
        throw new Error('Invalid ordered Work Order packet.');
      parts.add(row.part_number);
      originals.add(row.artifact.artifact_id);
      pages += row.artifact.page_count;
    }
    if (pages !== pdf.artifact.page_count || pdf.skipped.some((row) => parts.has(row.part_number)))
      throw new Error('Work Order packet membership differs.');
  } else if (job.pdf !== null) throw new Error('Unexpected Work Order original.');
  return job;
}

export function sameIndividualBasis(
  left: Pick<IndividualWorkResponse, 'generation_id' | 'policy_revision' | 'business_date'>,
  right: Pick<IndividualBasis, 'generation_id' | 'policy_revision' | 'business_date'>,
) {
  return (
    left.generation_id === right.generation_id &&
    left.policy_revision === right.policy_revision &&
    left.business_date === right.business_date
  );
}

export function matchesIndividualIntent(job: IndividualWorkResponse, intent: IndividualIntent) {
  if (
    !sameContext(job.context, intent.expected_context) ||
    job.operation !== (intent.kind === 'bom' ? 'table' : intent.kind)
  )
    return false;
  if (intent.kind !== 'generate' && !sameIndividualBasis(job, intent)) return false;
  if (intent.kind === 'bom' && job.bom && job.bom.root.part_number !== intent.part_number)
    return false;
  if (intent.kind === 'generate' && job.pdf) {
    const saved = job.separate_request;
    const expected = intent.separate_request;
    return (
      job.pdf.preparation_id === intent.preparation_id &&
      saved?.book_job_id === expected?.book_job_id &&
      saved?.packet_number === expected?.packet_number &&
      saved?.reason === expected?.reason
    );
  }
  if (intent.kind === 'prepare' && job.reviewed) {
    const missing = new Set(job.reviewed.skipped.map((row) => row.part_number));
    const packets = intent.items.filter((row) => !missing.has(row.part_number));
    const skippedParts = intent.items.filter((row) => missing.has(row.part_number));
    return (
      sameManualSelection(job.reviewed.packets, packets) &&
      JSON.stringify(job.reviewed.skipped.map((row) => row.part_number)) ===
        JSON.stringify(skippedParts.map((row) => row.part_number))
    );
  }
  return true;
}

export function validIndividualReference(value: unknown): value is IndividualReference {
  if (
    !record(value) ||
    !exact(
      value,
      'version,context,job_id,operation,generation_id,policy_revision,business_date,state,state_revision,error,intent,at',
    ) ||
    value.version !== 1 ||
    !isContext(value.context) ||
    !identity(value.job_id) ||
    !validIndividualIntent(value.intent) ||
    !sameContext(value.context, value.intent.expected_context) ||
    !validIndividualBasis({ ...value, expected_context: value.context }) ||
    typeof value.state !== 'string' ||
    !states.includes(value.state) ||
    !counter(value.state_revision) ||
    !text(value.at) ||
    !Number.isFinite(Date.parse(value.at)) ||
    new Date(value.at).toISOString() !== value.at
  )
    return false;
  const intent = value.intent,
    operation = intent.kind === 'bom' ? 'table' : intent.kind;
  if (
    value.operation !== operation ||
    (intent.kind !== 'generate' &&
      !sameIndividualBasis(value as unknown as IndividualWorkResponse, intent))
  )
    return false;
  return value.state === 'failed' || value.state === 'uncertain'
    ? typeof value.error === 'string' && errors[operation].includes(value.error)
    : value.error === null;
}

export function individualReference(
  job: IndividualWorkResponse,
  intent: IndividualIntent,
): IndividualReference {
  return {
    version: 1,
    context: job.context,
    job_id: job.job_id,
    operation: job.operation,
    generation_id: job.generation_id,
    policy_revision: job.policy_revision,
    business_date: job.business_date,
    state: job.state,
    state_revision: job.state_revision,
    error: job.error,
    intent: structuredClone(intent),
    at: new Date().toISOString(),
  };
}
