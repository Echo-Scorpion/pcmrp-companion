import { useEffect, useRef, useState } from 'react';
import type { BomSearchOwner } from './bomPartSearch';
import type { EngineeringBom, BomLineInput } from './engineeringBomClient';
import type { EditableLine } from './engineeringBomLines';
import type { ServiceContext } from './generated/types.gen';
export { revisionName } from './bomRevisionLabel';
export { changeBomWorkspace as submitBomCommand } from './engineeringWorkspaceClient';

export type Authority = { context: ServiceContext; onAccessLost: () => void };
export interface WorkflowProps {
  authority: Authority;
  owner: BomSearchOwner;
  bom: EngineeringBom;
  lines?: BomLineInput[];
  dirty: boolean;
  editable: boolean;
  headerComment: string;
  nativeComments?: string[];
  selected: { line: EditableLine; path: string[]; parentPart: string } | null;
  onOpen: (part: string) => void;
  onRefresh: () => void;
  onOpenProposals?: (parent: string, revision: number, sourceRevision: string) => void;
  onStageLines: (rows: EditableLine[]) => void;
  onStageComment: (text: string) => void;
  onMerge: (
    rows: EditableLine[],
    comment: string,
    fingerprint: string,
    revision: number,
    nativeComments?: string[],
  ) => void;
}
export const localDate = () => {
  const date = new Date();
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
};
export function useBomOperation() {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => () => active.current?.abort(), []);
  async function run<T>(work: (signal: AbortSignal) => Promise<T>, accept: (value: T) => void) {
    if (active.current) return;
    const task = new AbortController();
    active.current = task;
    setError('');
    setBusy(true);
    try {
      const value = await work(task.signal);
      if (!task.signal.aborted) accept(value);
    } catch (e) {
      if (!task.signal.aborted)
        setError(e instanceof Error ? e.message : 'The request could not be confirmed.');
    } finally {
      if (active.current === task) {
        active.current = null;
        if (!task.signal.aborted) setBusy(false);
      }
    }
  }
  return { busy, error, run };
}

export function revisionKey(bom: EngineeringBom) {
  return {
    parent_part_number: bom.parent_part_number,
    source_revision: bom.source_revision,
    source_fingerprint: bom.source_fingerprint,
    expected_revision: bom.draft?.revision ?? 0,
  };
}

export function statusName(value: string) {
  const labels: Record<string, string> = {
    source: 'Official pc/MRP',
    preliminary: 'Preliminary',
    submitted: 'Awaiting approval',
    approved: 'Approved · awaiting pc/MRP',
    verified: 'Verified in pc/MRP',
    declined: 'Declined',
    retired: 'Retired',
    requested: 'Requested',
    applied: 'Applied to Preliminary',
    staged: 'Staged',
    reversed: 'Reversed',
    retryable: 'Release can be retried',
    conflict: 'Release blocked by a pc/MRP conflict',
    not_confirmed: 'Release awaiting confirmation',
    readback_mismatch: 'The refreshed pc/MRP BOM differs from the approved revision.',
  };
  return labels[value] ?? value.replaceAll('_', ' ');
}

export function readbackDifference(code: string) {
  if (code === 'duplicate_part')
    return 'pc/MRP prohibits adding another occurrence of this part on the same BOM.';
  if (code === 'duplicate_item')
    return 'pc/MRP requires a unique item number for the new occurrence.';
  const slot = /^routing\.COMMENT([1-9]|1[0-9]|20)$/.exec(code);
  if (slot) return 'pc/MRP BOM comment ' + slot[1] + ' differs from the approved revision.';
  if (code === 'routing.ambiguous')
    return 'Multiple pc/MRP BOM headers match this parent and revision.';
  if (code === 'routing.unavailable')
    return 'The latest source did not provide the pc/MRP BOM header table.';
  if (code === 'routing.record')
    return 'The approved pc/MRP BOM header is missing from the latest source.';
  return code;
}
