import { record } from '../lib/remoteProtocol';
import type {
  OperatorBackup,
  OperatorExercise,
  OperatorReadinessResponse,
  ServiceContext,
} from './generated/types.gen';
import { evidenceEnvelope } from './reviewEvidence';

export const packages: Record<OperatorBackup['kind'], string> = {
  base: 'Database base backup',
  application: 'Application snapshot',
  wal: 'Transaction log',
};
export const coverage: Record<OperatorExercise['coverage'][number], string> = {
  database: 'Database',
  documents: 'Retained documents',
  publications: 'Source publications',
  purchasing: 'Purchasing history',
  inventory: 'Inventory history',
  independent_source: 'Independent source',
};

function stamp(value: unknown, latest = Infinity) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(value) &&
    Date.parse(value) <= latest &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}
function exercise(raw: unknown, source: boolean, latest: number) {
  return (
    record(raw) &&
    Object.keys(raw).sort().join() === 'completed_at,coverage,scope' &&
    stamp(raw.completed_at, latest) &&
    (raw.scope === 'isolated' || raw.scope === 'operational') &&
    Array.isArray(raw.coverage) &&
    raw.coverage.length > 0 &&
    raw.coverage.length <= 5 &&
    new Set(raw.coverage).size === raw.coverage.length &&
    raw.coverage.every(
      (layer) =>
        typeof layer === 'string' &&
        Object.hasOwn(coverage, layer) &&
        (layer === 'independent_source') === source,
    )
  );
}
function invalid(): never {
  throw new Error('Recovery evidence could not be verified.');
}

export function readiness(value: unknown, context: ServiceContext) {
  if (
    !evidenceEnvelope(
      value,
      context,
      'backup,context,contract,recorded_at,restore,source_backup_at,source_restore',
    ) ||
    (value.recorded_at !== null && !stamp(value.recorded_at))
  )
    invalid();
  const latest = typeof value.recorded_at === 'string' ? Date.parse(value.recorded_at) : -Infinity;
  const backup = value.backup;
  if (
    backup !== null &&
    (!record(backup) ||
      Object.keys(backup).sort().join() !== 'captured_at,kind,uploaded_at' ||
      typeof backup.kind !== 'string' ||
      !Object.hasOwn(packages, backup.kind) ||
      !stamp(backup.uploaded_at, latest) ||
      !stamp(backup.captured_at, Date.parse(String(backup.uploaded_at))))
  )
    invalid();
  if (
    (value.restore !== null && !exercise(value.restore, false, latest)) ||
    (value.source_restore !== null && !exercise(value.source_restore, true, latest)) ||
    (value.source_backup_at !== null && !stamp(value.source_backup_at, latest))
  )
    invalid();
  return value as OperatorReadinessResponse;
}
