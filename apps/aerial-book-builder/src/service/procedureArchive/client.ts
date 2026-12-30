import { sopLifecycle, sopSetArchived } from '../generated/sdk.gen';
import type {
  SopLifecycleQuery,
  SopLifecycle,
  SopSetArchived,
  SopLifecycleItem,
} from '../generated/types.gen';
import { leanRead, leanWrite } from '../leanClient';
import { UiFailure } from '../interfaceLanguage/issue';
import type { UiKey } from '../interfaceLanguage';

export const instructions = {
  review: 'Finish reviewing the newer revision.',
  run: 'Finish the open run.',
  hold: 'Resolve the open hold.',
  task: 'Finish or cancel the scheduled check.',
  parent: 'Update the instructions that use this procedure.',
  card: 'Remove the link from active or pending Kanban cards.',
  copy: 'Withdraw the controlled paper copy.',
  post: 'Withdraw the visitor link.',
  course: 'Review linked courses and unfinished assignments.',
  matrix: 'Update the linked skills matrix.',
  target: 'Update the active training goal.',
  links: 'Restore the linked instructions first.',
  source: 'Check the approved source document.',
} as const satisfies Record<SopLifecycleItem['blockers'][number], UiKey>;

function validRow(row: SopLifecycleItem) {
  return (
    row &&
    typeof row.procedure_id === 'string' &&
    /^[A-Z0-9][A-Z0-9._-]{0,30}$/.test(row.procedure_id) &&
    typeof row.revision === 'string' &&
    /^[1-9]\d{0,18}$/.test(row.revision) &&
    typeof row.version === 'string' &&
    /^(0|[1-9]\d{0,18})$/.test(row.version) &&
    row.archived === (BigInt(row.version) % 2n === 1n) &&
    typeof row.title === 'string' &&
    row.title.trim() &&
    typeof row.station === 'string' &&
    row.station.trim() &&
    (row.version === '0'
      ? row.reason === null && row.decided_at === null && row.decided_by === null
      : typeof row.decided_at === 'string' &&
        Number.isFinite(Date.parse(row.decided_at)) &&
        typeof row.reason === 'string' &&
        row.reason.trim() &&
        typeof row.decided_by === 'string' &&
        row.decided_by.trim()) &&
    Array.isArray(row.blockers) &&
    new Set(row.blockers).size === row.blockers.length &&
    row.blockers.every((x) => typeof x === 'string' && Object.hasOwn(instructions, x))
  );
}

export function matches(data: SopLifecycle, query: Omit<SopLifecycleQuery, 'expected_context'>) {
  if (!Array.isArray(data?.items) || data.items.length > 30 || !data.items.every(validRow))
    return false;
  if (query.procedure_id)
    return (
      data.next_offset === null &&
      data.items.length === 1 &&
      data.items[0].procedure_id === query.procedure_id
    );
  return (
    data.items.every((item) => item.archived) &&
    new Set(data.items.map((item) => item.procedure_id)).size === data.items.length &&
    (data.next_offset === null ||
      (data.items.length === 30 && data.next_offset === (query.offset ?? 0) + 30))
  );
}

const read = leanRead<SopLifecycleQuery, SopLifecycle>(sopLifecycle);
export const archiveView: typeof read = async (owner, query, signal) => {
  const result = await read(owner, query, signal);
  if (!matches(result, query))
    throw new UiFailure('Procedure archive status is unavailable. Refresh before continuing.');
  return result;
};

export const changeArchive = leanWrite<SopSetArchived>(
  'sop-set-archived',
  sopSetArchived,
  (receipt, body) =>
    receipt.outcome === 'recorded' &&
    receipt.reference === body.procedure_id &&
    receipt.revision === (BigInt(body.expected_version) + 1n).toString(),
);
