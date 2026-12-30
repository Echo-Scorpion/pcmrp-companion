import { useEffect, useState } from 'react';
import { isContext, sameContext } from '../lib/remoteProtocol';
import { readOperatorRecovery } from './client';
import type { ServiceContext } from './generated/types.gen';
import type { InventorySession } from './inventorySession';
import { ReceiptReference } from './ReceiptReference';
import { printLabel } from './printFollowUp';
import { collectDeviceWork, operatorWork, reviewLists, type ReviewEntry } from './operatorRecovery';

const names = {
  'purchase-orders': 'Purchase Orders',
  'work-orders': 'Work Orders',
  reports: 'Reports',
  books: 'Books',
  inventory: 'Inventory',
};

export function RecoveryRows({
  entries,
  onOpen,
  session,
}: {
  entries: ReviewEntry[];
  onOpen: (entry: ReviewEntry) => void;
  session?: InventorySession;
}) {
  return (
    <ul className="operator-items">
      {entries.map((row, index) => {
        const subject =
          'orderId' in row
            ? 'Order ' + row.orderId
            : 'jobId' in row && row.jobId
              ? 'Job ' + row.jobId.slice(0, 8)
              : '';
        const reference =
          'print' in row && row.print
            ? subject + ' · ' + printLabel(row.workflow, row.print)
            : subject;
        return (
          <li key={index}>
            <div>
              <strong>
                {names[row.workflow]} {reference && '· ' + reference}
              </strong>
              <span>{row.title}</span>
              <p>{row.note}</p>
              {row.workflow === 'purchase-orders' && row.receipt && session && (
                <ReceiptReference
                  key={row.receipt.command}
                  session={session}
                  saved={row.receipt}
                  open={(revision) => onOpen({ ...row, revision })}
                />
              )}
            </div>
            <button
              type="button"
              className="settings-button"
              onClick={() => onOpen(row)}
              aria-label={['Open', names[row.workflow], reference, row.title]
                .filter(Boolean)
                .join(' ')}
            >
              Open
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function localWork(context: ServiceContext, buying: boolean, receiving: boolean) {
  try {
    return collectDeviceWork(window.localStorage, context, buying, receiving);
  } catch {
    return { entries: [], incomplete: true };
  }
}

type State = {
  local: ReturnType<typeof localWork>;
  shared?: ReturnType<typeof operatorWork>;
  problem?: boolean;
};
export default function RecoveryList({
  session,
  context,
  buying,
  receiving,
  onOpen,
}: {
  session: InventorySession;
  context: ServiceContext;
  buying: boolean;
  receiving: boolean;
  onOpen: (entry: ReviewEntry) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State | null>(null);
  const instance = context.instance_id,
    actor = context.actor_sid;
  useEffect(() => {
    const expected_context = { instance_id: instance, actor_sid: actor };
    if (!sameContext(session.getSource()?.context, expected_context)) return;
    const task = new AbortController();
    const local = localWork(expected_context, buying, receiving);
    const timeout = setTimeout(() => {
      task.abort();
      setState({ local, problem: true });
    }, 12000);
    async function load() {
      try {
        const reply = await readOperatorRecovery({
          headers: { 'X-PCMRP-Contract': 'companion-v1' },
          body: { expected_context },
          signal: task.signal,
        });
        if (task.signal.aborted || !sameContext(session.getSource()?.context, expected_context))
          return;
        if (
          [401, 403].includes(reply.response?.status ?? 0) ||
          (reply.data &&
            isContext(reply.data.context) &&
            !sameContext(reply.data.context, expected_context))
        ) {
          session.denyAccess();
          return;
        }
        if (!reply.response?.ok) throw new Error('Unavailable');
        setState({ local, shared: operatorWork(reply.data, expected_context, buying) });
      } catch {
        if (!task.signal.aborted) setState({ local, problem: true });
      } finally {
        clearTimeout(timeout);
      }
    }
    void load();
    return () => {
      clearTimeout(timeout);
      task.abort();
    };
  }, [session, instance, actor, buying, receiving, attempt]);
  const shared = state?.shared;
  const local = state?.local;
  const { shared: entries, device } = reviewLists(shared?.entries ?? [], local?.entries ?? []);
  return (
    <section aria-label="My pending work">
      <div className="operator-head">
        <p>Check the original before you try again. Opening an item does not submit it.</p>
        <button
          type="button"
          className="settings-button"
          disabled={!state}
          onClick={() => {
            setState(null);
            setAttempt((x) => x + 1);
          }}
        >
          Refresh list
        </button>
      </div>
      {!state && <p role="status">Checking your saved work…</p>}
      {state && (
        <>
          <h3>Shared service</h3>
          {state.problem && (
            <p role="alert">
              Could not check shared work. Review the original job or purchase order before making
              another change.
            </p>
          )}
          {shared && !shared.documents && <p>Document status is unavailable in this session.</p>}
          {shared && entries.length === 0 && (
            <p>No additional pending items found in the available records.</p>
          )}
          <RecoveryRows entries={entries} onOpen={onOpen} />
          {shared?.moreOrders && (
            <p>Showing up to 24 orders. Use Needs verification in Purchase Orders for more.</p>
          )}
          <h3>This device</h3>
          <p>
            Print records stay on their original device. Earlier interruptions may only appear in
            the original print history.
          </p>
          {local?.incomplete && (
            <p role="alert">
              Some saved work could not be checked. Keep the device records and review each original
              workflow.
            </p>
          )}
          {local && !local.incomplete && local.entries.length === 0 && (
            <p>No saved interruptions found here.</p>
          )}
          {local && <RecoveryRows entries={device} onOpen={onOpen} session={session} />}
        </>
      )}
    </section>
  );
}
