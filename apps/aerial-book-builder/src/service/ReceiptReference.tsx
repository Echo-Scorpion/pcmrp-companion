import { useCallback, useState } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { getPurchaseOrder } from './client';
import type { ServiceContext } from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import { reviewHeaders, useReviewEvidence } from './reviewEvidence';
import {
  receiptMatch,
  removeReference,
  type ReceiptProof,
  type SavedReceipt,
} from './savedReceipt';
import { hasPermission } from './userAccess';

type Props = { saved: SavedReceipt; session: InventorySession; open: (revision: string) => void };
function Result({ saved, session, open }: Props) {
  const current = useCallback(() => {
    const source = session.getSource();
    const access = session.getSnapshot().access;
    return (
      !!source &&
      !!access &&
      access.role === source.role &&
      sameContext(access.context, saved.context) &&
      sameContext(source.context, saved.context) &&
      hasPermission(source, access, 'receive_purchases')
    );
  }, [session, saved]);
  const request = useCallback(
    async (_context: ServiceContext, signal: AbortSignal) => {
      if (!current()) throw new Error('Receiving access changed');
      return getPurchaseOrder({
        headers: reviewHeaders,
        body: { order_id: saved.order, receipt_command_id: saved.command },
        signal,
      });
    },
    [current, saved],
  );
  const validate = useCallback(
    (value: unknown) => (current() ? receiptMatch(saved, value) : null),
    [current, saved],
  );
  const { data, failed } = useReviewEvidence(session, saved.context, request, validate);
  const [removed, setRemoved] = useState<boolean>();
  if (failed || data === null)
    return (
      <p role="alert">
        No matching receipt confirmed. Check the original order with Receiving before entering
        anything again.
      </p>
    );
  if (!data) return <p role="status">Checking the original receipt…</p>;
  function clear() {
    if (!current()) return;
    try {
      setRemoved(removeReference(window.localStorage, saved));
    } catch {
      setRemoved(false);
    }
  }
  return (
    <ReceiptResult
      proof={data}
      open={(revision) => {
        if (current()) open(revision);
      }}
      clear={clear}
      removed={removed}
    />
  );
}

export function ReceiptResult({
  proof,
  open,
  clear,
  removed,
}: {
  proof: ReceiptProof;
  open: Props['open'];
  clear: () => void;
  removed: boolean | undefined;
}) {
  return (
    <>
      <p role="status">
        {'rejected' in proof ? (
          <>
            Nothing was posted for this request. Review the rejection in revision {proof.revision}{' '}
            and check any later receipts before continuing.
          </>
        ) : (
          <>
            Receiver {proof.receiver} matches the original command. Compare the recorded stock
            movement in revision {proof.revision}.
          </>
        )}
      </p>
      <button className="settings-button" type="button" onClick={() => open(proof.revision)}>
        View revision {proof.revision}
      </button>
      {removed ? (
        <p role="status">Device reminder removed.</p>
      ) : (
        <button className="settings-button" type="button" onClick={clear}>
          {'rejected' in proof ? 'Acknowledge rejection' : 'Remove verified reminder'}
        </button>
      )}
      {removed === false && <p role="alert">Refresh this list to check the saved reminder.</p>}
    </>
  );
}

export function ReceiptReference(props: Props) {
  const [attempt, setAttempt] = useState(0);
  return (
    <>
      <button className="settings-button" type="button" onClick={() => setAttempt((n) => n + 1)}>
        Check receipt
      </button>
      {attempt > 0 && <Result key={attempt} {...props} />}
    </>
  );
}
