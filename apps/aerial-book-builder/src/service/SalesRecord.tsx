import { RecoveryHelp } from './guides/PageHelp';
import { HistoryActor } from './HistoryActor';
import { useState } from 'react';
import { ArrowLeft, Copy, Pencil } from 'lucide-react';
import type { SalesDetail } from './generated/types.gen';
import { salesDetail, type SalesSession } from './salesClient';
import {
  actionText,
  historyText,
  label,
  validateDocument,
  useSalesRead,
  type Propose,
} from './salesState';
import { SalesDocumentView, SalesPrintButton } from './SalesPaper';
import { SalesNotice } from './SalesRegister';

export default function SalesRecord({
  active,
  seller,
  orderId,
  back,
  edit,
  propose,
}: {
  active: boolean;
  seller: SalesSession;
  orderId: string;
  back: () => void;
  edit: (record: SalesDetail) => void;
  propose: Propose;
}) {
  const [revision, setRevision] = useState<string>();
  const [offset, setOffset] = useState(0);
  const { data, error, retry } = useSalesRead(active, seller, salesDetail, {
    order_id: orderId,
    revision,
    history_offset: offset,
  });
  const previous = (
    <button type="button" className="settings-button" onClick={back}>
      <ArrowLeft size={15} /> Back to list
    </button>
  );
  if (!data)
    return (
      <section className="sales-section">
        <div className="sales-tools">{previous}</div>
        <SalesNotice error={error} retry={retry} />
        {error && (revision || offset > 0) && (
          <div className="sales-tools">
            <button
              type="button"
              className="settings-button"
              onClick={() => {
                setRevision(undefined);
                setOffset(0);
              }}
            >
              Open latest revision
            </button>
          </div>
        )}
      </section>
    );
  const { order, origin } = data;
  const historic = order.revision !== data.latest_revision;
  const draft = order.status === 'draft';
  const open = order.status === 'open';
  const held = order.status === 'held';
  const supervisor = seller.supervisor && !historic;
  const mayEdit = !historic && (draft || (seller.supervisor && (open || held)));
  const invalid = draft && validateDocument(data.document, true, data);
  function action(name: 'confirm' | 'cancel' | 'resume' | 'hold') {
    return (
      <button
        type="button"
        className={
          name === 'confirm' || name === 'resume' ? 'workspace-primary' : 'settings-button'
        }
        disabled={name === 'confirm' && !!invalid}
        onClick={() => propose({ action: name, order, generation: data?.generation_id ?? null })}
      >
        {actionText[name]}
      </button>
    );
  }
  async function print(signal: AbortSignal, scheduleOnly: boolean) {
    const current = await salesDetail(seller, { order_id: orderId }, signal);
    if (current.order.revision !== order.revision)
      throw new Error('A newer revision exists. Refresh before printing.');
    return <SalesDocumentView record={current} paper scheduleOnly={scheduleOnly} />;
  }
  return (
    <section className="sales-section">
      <div className="sales-tools">
        {previous}
        <h2>{order.order_number}</h2>
        <span>Rev {order.revision}</span>
        <strong data-status={order.status}>{label[order.status]}</strong>
        {historic ? (
          <button
            type="button"
            className="workspace-primary sales-push"
            onClick={() => {
              setRevision(undefined);
              setOffset(0);
            }}
          >
            Open latest revision
          </button>
        ) : (
          <>
            {mayEdit && (
              <button
                type="button"
                className="settings-button sales-push"
                onClick={() => edit(data)}
              >
                <Pencil size={15} /> {draft ? 'Edit draft' : 'Amend order'}
              </button>
            )}
            {supervisor && draft && action('confirm')}
            {supervisor && open && action('hold')}
            {supervisor && held && action('resume')}
            {supervisor && (draft || open || held) && action('cancel')}
          </>
        )}
      </div>
      <div className="sales-scroll">
        {historic && (
          <p className="sales-warning">
            Historical revision · Read only. The current revision is {data.latest_revision}.
          </p>
        )}
        {draft && (
          <p className="sales-description">
            {invalid || 'Ready for a supervisor to confirm.'} Drafts create no demand.
          </p>
        )}
        {held && (
          <p className="sales-warning">
            All remaining quantities are on hold. No quantities enter Companion planning.
          </p>
        )}
        {!seller.supervisor && !historic && (
          <p className="sales-description">
            A Sales supervisor confirms orders and changes commitments.
          </p>
        )}
        {origin && (
          <p className="sales-description">
            Copied from {origin.source === 'pcmrp' ? 'pc/MRP' : 'Companion'} {origin.order_number}
            {origin.revision && ' · Rev ' + origin.revision}
            {origin.customer_po && ' · Original PO ' + origin.customer_po}
            {' · '}
            {Object.keys(origin.line_sources).length} copied lines{' '}
            <RecoveryHelp topic="trouble-sales" />
          </p>
        )}
        {!historic && (
          <div className="sales-actions">
            <button
              className="settings-button"
              type="button"
              onClick={() =>
                propose({
                  action: 'duplicate',
                  generation: null,
                  template: {
                    source: 'companion',
                    order_number: order.order_number,
                    revision: order.revision,
                  },
                })
              }
            >
              <Copy size={15} /> Duplicate to draft
            </button>
            {(open || order.status === 'fulfilled') && (
              <>
                <SalesPrintButton
                  title="Print acknowledgment"
                  load={(signal) => print(signal, false)}
                />
                <SalesPrintButton title="Print schedule" load={(signal) => print(signal, true)} />
              </>
            )}
          </div>
        )}
        <SalesDocumentView record={data} propose={open && supervisor ? propose : undefined} />
        <h3>Revision history</h3>
        <div className="sales-table-wrap" role="region" tabIndex={0} aria-label="Revision history">
          <table className="workspace-data sales-table">
            <thead>
              <tr>
                <th scope="col">Revision</th>
                <th scope="col">Change</th>
                <th scope="col">By</th>
                <th scope="col">Recorded</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {data.history.map((event) => (
                <tr key={event.revision}>
                  <th scope="row">
                    <button
                      type="button"
                      className="workspace-part-number"
                      aria-current={event.revision === order.revision ? 'true' : undefined}
                      onClick={() =>
                        setRevision(
                          event.revision === data.latest_revision ? undefined : event.revision,
                        )
                      }
                    >
                      Rev {event.revision}
                    </button>
                  </th>
                  <td>
                    {historyText[event.action]}
                    {event.fulfillment && (
                      <small>
                        {event.fulfillment.quantity} on {event.fulfillment.fulfilled_on}
                      </small>
                    )}
                  </td>
                  <td>
                    <HistoryActor id={event.actor_sid} name={event.actor_name} />
                  </td>
                  <td>{new Date(event.recorded_at).toLocaleString()}</td>
                  <td className="sales-notes">{event.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(offset > 0 || data.history.at(-1)?.revision !== '1') && (
          <div className="sales-actions">
            <button
              type="button"
              className="settings-button"
              disabled={!offset}
              onClick={() => setOffset(offset - 50)}
            >
              Newer revisions
            </button>
            <button
              type="button"
              className="settings-button"
              disabled={data.history.at(-1)?.revision === '1'}
              onClick={() => setOffset(offset + 50)}
            >
              Older revisions
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
