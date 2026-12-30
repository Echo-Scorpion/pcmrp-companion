import { record } from '../lib/remoteProtocol';
import { documentIdentity } from './documentOriginal';
import { validIndividualPart } from './individualIdentity';
import { exact, readIndividualJob, sameIndividualBasis } from './individualProtocol';
import type {
  BookOverlap,
  BookOverlapBuild,
  BookOverlapLine,
  IndividualWorkResponse,
  ServiceContext,
} from './generated/types.gen';

export function recentBookIds(storage: Pick<Storage, 'getItem'>, context: ServiceContext) {
  // Match ProductionBooks' device index. Identifiers suggest candidates, never prove an overlap.
  try {
    const raw = storage.getItem(
      `pcmrp-service:v1:${context.instance_id}:${context.actor_sid}:recent-books`,
    );
    if (!raw || raw.length > 2048) return [];
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids)
      ? [
          ...new Set(
            ids.filter((id): id is string => typeof id === 'string' && documentIdentity.test(id)),
          ),
        ].slice(0, 32)
      : [];
  } catch {
    return [];
  }
}

export function readBookOverlap(
  value: unknown,
  selected: IndividualWorkResponse,
  bookId: string,
): BookOverlap {
  const error = new Error('Could not confirm both saved packets.');
  if (!record(value)) throw error;
  const { overlap, ...receipt } = value;
  const original = readIndividualJob(receipt, selected.context);
  if (
    !original.reviewed ||
    !selected.reviewed ||
    selected.job_id !== original.job_id ||
    !sameIndividualBasis(original, selected) ||
    original.state_revision !== selected.state_revision ||
    !record(overlap) ||
    !exact(overlap, 'job_id,preparation_id,generated,business_date,builds') ||
    overlap.job_id !== bookId ||
    !documentIdentity.test(bookId) ||
    typeof overlap.preparation_id !== 'string' ||
    !documentIdentity.test(overlap.preparation_id) ||
    overlap.generated !== (overlap.job_id !== overlap.preparation_id) ||
    typeof overlap.business_date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(overlap.business_date) ||
    !Array.isArray(overlap.builds) ||
    overlap.builds.length > 10000
  )
    throw error;
  const current = new Map(selected.reviewed.packets.map((packet) => [packet.part_number, packet]));
  if (
    original.reviewed.packets.length !== current.size ||
    original.reviewed.packets.some(({ part_number, qty, root }) => {
      const packet = current.get(part_number);
      return !packet || packet.qty !== qty || packet.root.rev_level !== root.rev_level;
    })
  )
    throw error;
  for (const [index, build] of overlap.builds.entries()) {
    if (
      !record(build) ||
      !exact(build, 'packet_number,sales_order,unit_parts,lines') ||
      build.packet_number !== index + 1 ||
      typeof build.sales_order !== 'string' ||
      !Array.isArray(build.unit_parts) ||
      !build.unit_parts.length ||
      !build.unit_parts.every(validIndividualPart) ||
      !Array.isArray(build.lines)
    )
      throw error;
    const seen = new Set<string>();
    for (const line of build.lines) {
      if (
        !record(line) ||
        !exact(line, 'part_number,revision,match,quantity,occurrences') ||
        typeof line.part_number !== 'string' ||
        typeof line.revision !== 'string' ||
        typeof line.quantity !== 'string' ||
        !/^-?\d+(?:\.\d+)?$/.test(line.quantity) ||
        typeof line.occurrences !== 'number' ||
        !Number.isSafeInteger(line.occurrences) ||
        line.occurrences < 1
      )
        throw error;
      const part = current.get(line.part_number);
      const key = JSON.stringify([line.part_number, line.revision]);
      if (!part || seen.has(key)) throw error;
      seen.add(key);
      const revision = part.root.rev_level.trim();
      const expected =
        !revision || !line.revision.trim()
          ? 'unknown_revision'
          : revision === line.revision
            ? 'same_revision'
            : 'different_revision';
      if (line.match !== expected) throw error;
    }
  }
  return overlap as unknown as BookOverlap;
}

export function overlapWarning(build: BookOverlapBuild, line: BookOverlapLine, confirmed: boolean) {
  if (line.match === 'different_revision') return 'Different revision';
  if (line.match === 'unknown_revision') return 'Revision unavailable · compare manually';
  if (!(Number(line.quantity) > 0)) return 'No positive Book quantity';
  if (!build.sales_order.trim()) return 'Order unavailable · compare builds manually';
  return confirmed
    ? 'Same build and revision · check for duplicate work'
    : 'Confirm the build · matching revision';
}
