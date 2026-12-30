import Big from 'big.js';
import { record } from '../lib/remoteProtocol';
import { documentIdentity } from './documentOriginal';
import { validIndividualPart } from './individualIdentity';
import { exact, readIndividualJob, sameIndividualBasis } from './individualProtocol';
import type {
  IndividualWorkResponse,
  JobRelease,
  PacketInspection,
  ServiceContext,
} from './generated/types.gen';

export type PacketLookup = { job_id: string; packet_number: number };
export function packetReference(id: string, number: number) {
  if (!documentIdentity.test(id) || !Number.isInteger(number) || number < 1 || number > 500)
    throw new Error('Invalid Work Order reference.');
  return 'WO-' + id.toUpperCase().match(/.{8}/g)!.join('-') + '-' + String(number).padStart(3, '0');
}

export function parsePacketReference(text: string): PacketLookup | null {
  const code = text
    .trim()
    .toLowerCase()
    .match(/^wo[ -]?([a-f0-9]{8}(?:[ -]?[a-f0-9]{8}){3})[ -]?(\d{3})$/);
  if (!code) return null;
  const id = code[1].replaceAll(/[ -]/g, '');
  const number = Number(code[2]);
  return documentIdentity.test(id) && number >= 1 && number <= 500
    ? { job_id: id, packet_number: number }
    : null;
}

const quantity = (value: unknown): value is string =>
  typeof value === 'string' && /^(0|[1-9]\d{0,17})(\.\d{1,9})?$/.test(value);
const total = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{1,23}(\.\d{1,9})?$/.test(value);
const label = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  !!value.trim() &&
  [...value].every((char) => char.charCodeAt(0) >= 32);
const instant = (value: unknown): number =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ? Date.parse(value)
    : NaN;

function releaseMatches(value: unknown, part: string, revision: string): value is JobRelease {
  if (
    !record(value) ||
    !exact(
      value,
      'job_id,release_id,routing_revision,part_number,revision,state,target,operations',
    ) ||
    !label(value.job_id) ||
    !label(value.release_id) ||
    !label(value.routing_revision) ||
    value.part_number !== part ||
    !label(revision) ||
    value.revision !== revision ||
    ![
      'released',
      'in_progress',
      'on_hold',
      'completed',
      'closed',
      'cancelled',
      'awaiting_approval',
      'correction_review',
      'approved',
      'paused',
      'blocked',
    ].includes(String(value.state)) ||
    !quantity(value.target) ||
    !new Big(value.target).gt(0) ||
    !Array.isArray(value.operations) ||
    !value.operations.length ||
    value.operations.length > 500
  )
    return false;
  const seen = new Set<string>();
  for (const step of value.operations) {
    if (
      !record(step) ||
      !exact(step, 'operation_id,name,work_center,state') ||
      !label(step.operation_id) ||
      seen.has(step.operation_id) ||
      !label(step.name) ||
      !label(step.work_center) ||
      ![
        'waiting',
        'ready',
        'in_progress',
        'on_hold',
        'complete',
        'skipped',
        'paused',
        'blocked',
      ].includes(String(step.state))
    )
      return false;
    seen.add(step.operation_id);
  }
  return true;
}

function progressMatches(value: unknown, release: JobRelease, now: number) {
  if (value === null) return true;
  if (
    release.state === 'correction_review' ||
    !record(value) ||
    !exact(
      value,
      'observed_at,operation_id,confirmed_at,good,scrap,in_process,replacement_quantity,replacement_decision,remaining_good,over_target',
    ) ||
    !release.operations.some((step) => step.operation_id === value.operation_id) ||
    !(
      instant(value.confirmed_at) <= instant(value.observed_at) && instant(value.observed_at) <= now
    ) ||
    !quantity(value.good) ||
    !quantity(value.scrap) ||
    !quantity(value.in_process) ||
    !quantity(value.replacement_quantity) ||
    !['pending', 'approved', 'declined', 'not_required'].includes(
      String(value.replacement_decision),
    ) ||
    !total(value.remaining_good) ||
    !total(value.over_target)
  )
    return false;
  const remaining = new Big(release.target).minus(value.good);
  return (
    new Big(value.remaining_good).eq(remaining.gt(0) ? remaining : 0) &&
    new Big(value.over_target).eq(remaining.lt(0) ? remaining.abs() : 0)
  );
}

function movementsMatch(line: Record<string, unknown>, asOf: number, ids: Set<string>) {
  if (
    !quantity(line.required) ||
    !total(line.issued) ||
    !total(line.returned) ||
    !total(line.scrapped) ||
    !total(line.outstanding) ||
    !total(line.excess) ||
    !Array.isArray(line.movements) ||
    line.movements.length > 10000
  )
    return false;
  const issues = new Map<string, { at: number; remaining: Big }>();
  const withdrawals: { at: number; id: string; quantity: Big }[] = [];
  let issued = new Big(0);
  let returned = new Big(0);
  let scrapped = new Big(0);
  for (const movement of line.movements) {
    if (
      !record(movement) ||
      !exact(movement, 'movement_id,kind,original_issue_id,quantity,posted_at') ||
      !label(movement.movement_id) ||
      ids.has(movement.movement_id) ||
      !quantity(movement.quantity) ||
      !(instant(movement.posted_at) <= asOf)
    )
      return false;
    const at = instant(movement.posted_at);
    const amount = new Big(movement.quantity);
    if (!amount.gt(0)) return false;
    ids.add(movement.movement_id);
    if (movement.kind === 'issue' && movement.original_issue_id === null) {
      issues.set(movement.movement_id, { at, remaining: amount });
      issued = issued.plus(amount);
    } else if (
      (movement.kind === 'return' || movement.kind === 'scrap') &&
      label(movement.original_issue_id)
    ) {
      withdrawals.push({ at, id: movement.original_issue_id, quantity: amount });
      if (movement.kind === 'return') returned = returned.plus(amount);
      else scrapped = scrapped.plus(amount);
    } else return false;
  }
  for (const back of withdrawals) {
    const issue = issues.get(back.id);
    if (!issue || issue.at > back.at || issue.remaining.lt(back.quantity)) return false;
    issue.remaining = issue.remaining.minus(back.quantity);
  }
  const balance = new Big(line.required).minus(issued).plus(returned).plus(scrapped);
  return (
    issued.eq(line.issued) &&
    returned.eq(line.returned) &&
    scrapped.eq(line.scrapped) &&
    new Big(line.outstanding).eq(balance.gt(0) ? balance : 0) &&
    new Big(line.excess).eq(balance.lt(0) ? balance.abs() : 0)
  );
}

function materialsMatch(value: unknown, components: PacketInspection['components'], now: number) {
  if (value === null) return true;
  const count = components.length;
  if (
    !record(value) ||
    !exact(value, 'observed_at,lines') ||
    !(instant(value.observed_at) <= now) ||
    !Array.isArray(value.lines) ||
    !value.lines.length ||
    value.lines.length > count
  )
    return false;
  const seen = new Set<number>();
  const ids = new Set<string>();
  for (const line of value.lines) {
    if (
      !record(line) ||
      !exact(
        line,
        'component_number,uom,required,issued,returned,scrapped,outstanding,excess,movements',
      ) ||
      typeof line.component_number !== 'number' ||
      !Number.isInteger(line.component_number) ||
      line.component_number < 1 ||
      line.component_number > count ||
      !label(line.uom) ||
      seen.has(line.component_number) ||
      !movementsMatch(line, instant(value.observed_at), ids) ||
      ids.size > 10000
    )
      return false;
    const printed = components[line.component_number - 1].uom.trim().toUpperCase();
    if (printed && printed !== line.uom.trim().toUpperCase()) return false;
    seen.add(line.component_number);
  }
  return true;
}

export function readPacketInspection(
  value: unknown,
  context: ServiceContext,
  lookup: PacketLookup,
  now = Date.now(),
  selected?: IndividualWorkResponse | null,
): PacketInspection {
  const error = new Error('The Work Order packet or current job evidence could not be verified.');
  if (!record(value)) throw error;
  const { packet_status: status, ...receipt } = value;
  const job = readIndividualJob(receipt, context);
  const row = job.pdf?.packets[lookup.packet_number - 1];
  if (
    !job.pdf ||
    !row ||
    job.job_id !== lookup.job_id ||
    !record(status) ||
    !exact(
      status,
      'reference,packet,components,state,observed_at,valid_until,release,progress,materials',
    ) ||
    status.reference !== packetReference(job.job_id, lookup.packet_number)
  )
    throw error;
  if (selected?.job_id === job.job_id && selected.pdf) {
    const previous = selected.pdf.packets[lookup.packet_number - 1];
    if (
      !previous ||
      !sameIndividualBasis(job, selected) ||
      selected.state_revision !== job.state_revision ||
      selected.pdf.preparation_id !== job.pdf.preparation_id ||
      selected.pdf.artifact.sha256 !== job.pdf.artifact.sha256 ||
      previous.part_number !== row.part_number ||
      previous.qty !== row.qty ||
      previous.artifact.artifact_id !== row.artifact.artifact_id ||
      previous.artifact.sha256 !== row.artifact.sha256
    )
      throw error;
  }
  const packet = status.packet;
  if (
    !record(packet) ||
    !exact(
      packet,
      'instance_id,document_job_id,preparation_id,packet_number,artifact_sha256,part_number,revision,quantity',
    ) ||
    packet.instance_id !== context.instance_id ||
    packet.document_job_id !== job.job_id ||
    packet.preparation_id !== job.pdf.preparation_id ||
    packet.packet_number !== lookup.packet_number ||
    packet.artifact_sha256 !== row.artifact.sha256 ||
    packet.part_number !== row.part_number ||
    packet.quantity !== row.qty ||
    typeof packet.revision !== 'string' ||
    !Array.isArray(status.components) ||
    status.components.length > 10000
  )
    throw error;
  for (const [index, component] of status.components.entries()) {
    if (
      !record(component) ||
      !exact(
        component,
        'component_number,item_number,part_number,description,uom,packet_required',
      ) ||
      component.component_number !== index + 1 ||
      !validIndividualPart(component.part_number) ||
      typeof component.description !== 'string' ||
      typeof component.item_number !== 'string' ||
      typeof component.uom !== 'string' ||
      typeof component.packet_required !== 'string' ||
      !/^-?\d+(\.\d+)?$/.test(component.packet_required)
    )
      throw error;
  }
  const { state, release, progress, materials, observed_at, valid_until } = status;
  if (state === 'verified' || state === 'preparation_only') {
    if (!(instant(observed_at) <= now && now < instant(valid_until))) throw error;
  } else if (
    (state !== 'unconnected' && state !== 'unverified') ||
    observed_at !== null ||
    valid_until !== null
  )
    throw error;
  if (state === 'verified') {
    if (
      !releaseMatches(release, row.part_number, packet.revision) ||
      !progressMatches(progress, release, now) ||
      !materialsMatch(materials, status.components, now)
    )
      throw error;
  } else if (release !== null || progress !== null || materials !== null) throw error;
  return status as unknown as PacketInspection;
}
