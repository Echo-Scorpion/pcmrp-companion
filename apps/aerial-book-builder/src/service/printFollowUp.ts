import { canonicalUuid, isContext, record, sameContext } from '../lib/remoteProtocol';
import { documentIdentity } from './documentOriginal';
import type { ServiceContext } from './generated/types.gen';
import type { PrintGroupHead } from './individualPrintProtocol';
import type { PrintReceipt } from './reportPrintProtocol';

// A pointer to an observed interruption, never a receipt or a source of print
// parameters. The original print owner re-authenticates device and job on open.
export type PrintReference = { device: string; id: string; revision?: number };

export function printLabel(workflow: string, ref: PrintReference) {
  const kind = workflow === 'reports' ? 'Submission ' : 'Group ';
  return kind + ref.id.slice(-8) + ' · Device ' + ref.device.slice(-8);
}

type PrintFlag = {
  context: ServiceContext;
  workflow: 'reports' | 'books' | 'work-orders';
  jobId: string;
  device: string;
  id: string;
  revision: number;
  state: 'paused' | 'uncertain';
};
const prefix = (context: ServiceContext) =>
  'pcmrp-service:v1:' + context.instance_id + ':' + context.actor_sid + ':print-follow-up:';
const key = (flag: PrintFlag) =>
  prefix(flag.context) + [flag.workflow, flag.jobId, flag.device, flag.id].join(':');
const incomplete = new Set<string>();
const MAX_FLAGS = 24;

function read(raw: string, name: string, context: ServiceContext): PrintFlag {
  if (raw.length > 1024) throw new Error('Invalid print reference');
  const flag: unknown = JSON.parse(raw);
  if (
    !record(flag) ||
    Object.keys(flag).sort().join() !== 'context,device,id,jobId,revision,state,workflow' ||
    !isContext(flag.context) ||
    !sameContext(flag.context, context) ||
    typeof flag.jobId !== 'string' ||
    !documentIdentity.test(flag.jobId) ||
    !canonicalUuid(flag.device) ||
    !canonicalUuid(flag.id) ||
    typeof flag.revision !== 'number' ||
    !Number.isSafeInteger(flag.revision) ||
    flag.revision < 1 ||
    !['books', 'reports', 'work-orders'].some((value) => value === flag.workflow) ||
    (flag.state !== 'paused' && flag.state !== 'uncertain') ||
    key(flag as PrintFlag) !== name
  )
    throw new Error('Invalid print reference');
  return flag as PrintFlag;
}

export function printFollowUp(storage: Storage, context: ServiceContext) {
  if (storage.length > 1000) throw new Error('Recovery index exceeded');
  const flags: PrintFlag[] = [];
  const root = prefix(context);
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (!name?.startsWith(root)) continue;
    if (flags.length >= MAX_FLAGS) return { flags, incomplete: true };
    flags.push(read(storage.getItem(name) ?? '', name, context));
  }
  return { flags, incomplete: incomplete.has(root) };
}

function observe(storage: Storage, flag: PrintFlag, resolved: boolean) {
  const name = key(flag);
  try {
    const previous = storage.getItem(name);
    if (previous !== null && read(previous, name, flag.context).revision > flag.revision) return;
    if (resolved) {
      if (previous !== null) storage.removeItem(name);
      return;
    }
    // Never consume the last recovery slots needed for an actual command.
    if (
      previous === null &&
      (storage.length >= 960 || printFollowUp(storage, flag.context).flags.length >= MAX_FLAGS)
    ) {
      incomplete.add(prefix(flag.context));
      return;
    }
    const text = JSON.stringify(flag);
    if (previous !== text) storage.setItem(name, text);
    if (storage.getItem(name) !== text) incomplete.add(prefix(flag.context));
  } catch {
    // Failure to index something must not turn a Windows receipt into a failed submission.
    incomplete.add(prefix(flag.context));
  }
}

export function observePrintGroup(
  storage: Storage,
  context: ServiceContext,
  workflow: 'books' | 'work-orders',
  jobId: string,
  device: string,
  group: Pick<
    PrintGroupHead,
    'group_id' | 'revision' | 'admitted' | 'packet_count' | 'attempted' | 'uncertain'
  > & { submitted?: number },
) {
  const paused = !group.admitted || group.attempted < group.packet_count;
  observe(
    storage,
    {
      context,
      workflow,
      jobId,
      device,
      id: group.group_id,
      revision: group.revision,
      state: group.uncertain ? 'uncertain' : 'paused',
    },
    !paused && group.uncertain === 0,
  );
}

export function observePrintReceipt(storage: Storage, receipt: PrintReceipt) {
  const { selection, submission_id: id } = receipt.request;
  observe(
    storage,
    {
      context: selection.context,
      workflow: 'reports',
      jobId: selection.job_id,
      device: receipt.device_id,
      id,
      revision: receipt.revision,
      state: 'uncertain',
    },
    receipt.state !== 'uncertain',
  );
}
