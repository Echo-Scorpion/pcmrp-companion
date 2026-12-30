import { pause } from '../pilot/lifecycle';
import type { BomHistoryPage, ReviewQueueEntry } from './generated/types.gen';

type Receipt = { operationId: string; status: string };

export function releaseReceiptFromHistory(
  entry: ReviewQueueEntry,
  rows: BomHistoryPage['rows'],
  expectedOperation?: string,
): Receipt | undefined {
  // History is newest first. A recalled revision can be submitted again with the same number.
  const revision = rows.filter(
    (row) => row.source_revision === entry.source_revision && row.revision === entry.revision,
  );
  const submission = revision.findIndex(
    (row) =>
      row.action === 'submit' && row.status === 'submitted' && row.saved_at === entry.submitted_at,
  );
  if (submission < 0) return;
  const lifecycle = revision.slice(0, submission).reverse();
  let approved = false;
  let receipt: Receipt | undefined;
  for (const event of lifecycle) {
    if (['retire_bom', 'recall_bom', 'submit'].includes(event.action)) break;
    if (event.action === 'approve') {
      if (
        approved ||
        event.status !== 'approved' ||
        event.effective_date !== entry.effective_date ||
        (event.serial_scope ?? '') !== entry.serial_scope
      )
        return;
      approved = true;
    } else if (approved && event.action === 'release_queued') {
      const id = event.operation_id;
      if (
        receipt ||
        !id ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
        id === '00000000-0000-0000-0000-000000000000' ||
        (expectedOperation && id !== expectedOperation)
      )
        return;
      receipt = { operationId: id, status: 'queued' };
    } else if (
      receipt &&
      (event.action === 'release_result' || (event.action === 'verify' && event.operation_id))
    ) {
      if (event.operation_id !== receipt.operationId) return;
      if (event.action === 'verify' && event.status === 'verified') receipt.status = 'verified';
      else if (event.action === 'release_result' && event.release_outcome)
        receipt.status = event.release_outcome;
    }
  }
  return receipt;
}

export async function waitForBomRelease(
  entry: ReviewQueueEntry,
  read: (signal: AbortSignal, offset: number) => Promise<BomHistoryPage | undefined>,
  signal: AbortSignal,
  expectedOperation?: string,
) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(24_000)]);
  let receipt: Receipt | undefined;
  for (const delay of [0, 600, 1500, 3000, 5000, 7000]) {
    await pause(stop, delay);
    signal.throwIfAborted();
    if (stop.aborted) break;
    try {
      const rows: BomHistoryPage['rows'] = [];
      // A busy assembly may have newer drafts. Fetch older history only as needed to find this submission.
      for (let page = 0; page < 4; page++) {
        const history = await read(stop, rows.length);
        stop.throwIfAborted();
        if (!history?.rows.length) break;
        rows.push(...history.rows);
        if (
          rows.length >= history.total ||
          history.rows.some(
            (row) =>
              row.action === 'submit' &&
              row.revision === entry.revision &&
              row.source_revision === entry.source_revision &&
              row.saved_at === entry.submitted_at,
          )
        )
          break;
      }
      const observed = releaseReceiptFromHistory(
        entry,
        rows,
        expectedOperation ?? receipt?.operationId,
      );
      if (observed) {
        receipt = observed;
        // A manual retry retains the operation ID and may still be replacing an older failed outcome.
        if (receipt.status === 'verified') break;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (stop.aborted) break;
      throw error;
    }
  }
  return receipt;
}
