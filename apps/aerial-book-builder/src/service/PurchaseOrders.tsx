import { useUiText } from './interfaceLanguage';
import { useCurrentShortcut } from './workspaceShortcuts';
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSessionWork } from './sessionWork';
import {
  registerUnconfirmedOrders,
  trackPostingResult,
  type BoardPostings,
} from './postedRecovery';
import {
  Archive,
  ClipboardCheck,
  FilePlus2,
  FileSearch,
  RefreshCw,
  Search,
  ShoppingCart,
  X,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { UserAccessContext, hasPermission } from './userAccess';
import {
  actOnOrder,
  checkPostingResult,
  purchaseDetail,
  saveOrder,
  submitSavedDraft,
  UnconfirmedPost,
  type BuyerIdentity,
} from './purchaseClient';
import { displayDate, money, orderLabel, statusLabel } from './purchaseProjection';
import { confirmedPurchaseWork, declinedReceipt } from './purchasePosting';
import {
  problemText,
  useBuyerFilter,
  useOrderList,
  type OrderScreen,
  type PurchaseEdit,
  type PurchaseMode,
} from './purchaseBoard';
import { LookupDialog } from './LookupDialog';
import { PostingReadiness } from './PostingReadiness';
import { PurchasePanel } from './PurchasePanel';
import { BuyerReport } from './BuyerReport';
import type { InventorySession } from './inventorySession';
import type { PurchaseDetailResponse, PurchaseListQuery } from './generated/types.gen';
import type { OrderLink, PurchaseVisit } from './purchaseNavigation';
import './purchaseOrders.css';

type Navigation = {
  active: boolean;
  prepare: boolean;
  purchaseMode: PurchaseMode;
  visit?: PurchaseVisit;
  onQuote: () => void;
};
type QueueSelection = {
  screen: OrderScreen;
  historySearch?: string;
  link?: OrderLink;
  awaitingConfirmation?: boolean;
  freightOnly?: boolean;
};
const menus: [OrderScreen, string][] = [
  ['all', 'Orders'],
  ['drafts', 'Drafts'],
  ['approval', 'Awaiting approval'],
  ['approved', 'Approved'],
  ['receiving', 'Receiving'],
  ['blankets', 'Agreements'],
  ['credit', 'Credit expected'],
  ['replacements', 'Replacements'],
  ['follow_up', 'Needs verification'],
  ['report', 'Buyer report'],
];
const selectionFor = (link?: OrderLink): QueueSelection => ({
  screen: link && 'queue' in link ? link.queue : link && 'partNumber' in link ? 'report' : 'all',
  link: link && 'queue' in link ? undefined : link,
});
function linkedId(link?: OrderLink) {
  return link && 'orderId' in link ? link.orderId : undefined;
}
function linkedRevision(link?: OrderLink) {
  return link && 'orderId' in link ? link.revision : undefined;
}
type Choice =
  | QueueSelection
  | { orderId: string }
  | ({ search: string } & Pick<QueueSelection, 'awaitingConfirmation' | 'freightOnly'>)
  | 'refresh';

function OrderBoard({
  active,
  prepare,
  purchaseMode,
  visit,
  onQuote,
  buyer,
  approve,
  receive,
}: Navigation & {
  buyer: BuyerIdentity;
  approve: boolean;
  receive: boolean;
}) {
  const t = useUiText();
  const [selection, setSelection] = useState<QueueSelection>(() => selectionFor(visit?.link));
  const { screen, link, awaitingConfirmation, freightOnly } = selection;
  useCurrentShortcut(active, {
    page: 'purchase-orders',
    queue:
      screen === 'approval' || screen === 'receiving' || screen === 'follow_up'
        ? screen
        : undefined,
  });
  const requestId = link && 'requestId' in link ? link.requestId : undefined;
  const releaseOf = link && 'releaseOf' in link ? link.releaseOf : undefined;
  const partNumber = link && 'partNumber' in link ? link.partNumber : undefined;
  const [used, setUsed] = useState(visit?.request);
  const [id, setId] = useState(linkedId(visit?.link));
  const [historyRevision, setHistoryRevision] = useState(linkedRevision(visit?.link));
  const [record, setRecord] = useState<PurchaseDetailResponse>();
  const [receiptRevision, setReceiptRevision] = useState<string>();
  const [missingPosts, setMissingPosts] = useState<BoardPostings>({});
  useEffect(
    () =>
      registerUnconfirmedOrders(
        buyer.context,
        Object.values(missingPosts).flatMap((post) =>
          post === 'verification'
            ? []
            : [{ orderId: post.order.order_id, commandId: post.commandId }],
        ),
      ),
    [buyer.context, missingPosts],
  );
  const trackedPost = id ? missingPosts[id] : undefined;
  const unconfirmed = trackedPost === 'verification' ? undefined : trackedPost;
  const [epoch, setEpoch] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [search, setSearch] = useState('');
  const [before, setBefore] = useState<string>();
  const [problem, setProblem] = useState('');
  const [pending, setPending] = useState(false);
  const confirmWork = useSessionWork(
    'purchase-orders',
    dirty && !pending && !unconfirmed ? 'draft' : null,
  );
  useSessionWork(
    'purchase-orders',
    'pending',
    Object.keys(missingPosts).length + Number(pending && !unconfirmed),
  );
  const [confirm, setConfirm] = useState<Choice>();
  const posting = useRef<AbortController | null>(null);

  const filter = useBuyerFilter(search);
  const inOrders = screen !== 'report';
  const showConfirmation = screen === 'all' || screen === 'receiving';
  const typing = search.trim() !== filter;
  const query = useMemo<PurchaseListQuery>(
    () => ({
      queue: screen === 'report' ? 'all' : screen,
      ...(showConfirmation && awaitingConfirmation && { awaiting_confirmation: true }),
      ...(screen === 'all' && freightOnly && { freight_variance_only: true }),
      request_id: requestId,
      release_of: releaseOf,
      before_id: before,
      search: filter,
    }),
    [
      screen,
      requestId,
      releaseOf,
      before,
      filter,
      showConfirmation,
      awaitingConfirmation,
      freightOnly,
    ],
  );
  const queue = useOrderList(buyer, query, active && inOrders && !typing, epoch);
  // An old result may still be in memory during the typing delay or a failed
  // lookup. It must never select an order for a different search.
  const busy = typing || queue.busy;
  const page = !queue.problem && (!busy || before) ? queue.page : undefined;
  const automatic = !id && !busy && inOrders ? page?.orders[0] : undefined;
  if (automatic) setId(automatic.order_id);

  function change(choice: Choice) {
    setDirty(false);
    setHistoryRevision(
      choice !== 'refresh' && 'screen' in choice ? linkedRevision(choice.link) : undefined,
    );
    setReceiptRevision(undefined);
    setConfirm(undefined);
    setProblem('');

    if (choice === 'refresh') {
      setBefore(undefined);
      setRecord(undefined);
      setEpoch((e) => e + 1);
      return;
    }
    if ('orderId' in choice) {
      setId(choice.orderId);
      setRecord(undefined);
      return;
    }
    if ('search' in choice) {
      const { search: text, ...filters } = choice;
      setSearch(text);
      setBefore(undefined);
      setId(undefined);
      setRecord(undefined);
      setSelection({ ...selection, ...filters });
      return;
    }
    setSearch('');
    setBefore(undefined);
    setId(linkedId(choice.link));
    setRecord(undefined);
    setSelection(choice);
    setEpoch((e) => e + 1);
  }
  function go(choice: Choice) {
    if (pending) return;
    if (dirty) setConfirm(choice);
    else change(choice);
  }
  if (active && visit && visit.request !== used && !pending) {
    setUsed(visit.request);
    go(selectionFor(visit.link));
  }
  useEffect(() => () => posting.current?.abort(), []);
  useEffect(() => {
    if (!active || !inOrders || !id || pending || record?.order.order_id === id) return;
    const ctl = new AbortController();

    void purchaseDetail(buyer, id, ctl.signal)
      .then((value) => {
        if (!ctl.signal.aborted) {
          setRecord(value);
          setProblem('');
        }
      })
      .catch((error) => {
        if (!ctl.signal.aborted) setProblem(problemText(error));
      });
    return () => ctl.abort();
  }, [id, buyer, active, inOrders, pending, record, epoch]);

  async function edit(event: PurchaseEdit | 'checkPosting') {
    if (posting.current || !record || !active) return false;
    if ((event === 'checkPosting') !== !!unconfirmed) return false;
    setHistoryRevision(undefined);
    const ctl = new AbortController();
    posting.current = ctl;
    setPending(true);
    setProblem('');
    let saved: PurchaseDetailResponse | undefined;
    let declined: string | null = null;
    try {
      if (event === 'checkPosting') {
        if (!unconfirmed) return false;
        saved = await checkPostingResult(buyer, unconfirmed, ctl.signal);
        if (unconfirmed.input.receipt)
          declined = declinedReceipt(unconfirmed.order, saved.order, unconfirmed.input.action);
      } else if ('draft' in event) {
        saved = await saveOrder(buyer, event.draft, ctl.signal);
        if (event.submit && saved.order.status === 'draft')
          saved = await submitSavedDraft(buyer, event.draft, saved.order, ctl.signal);
      } else {
        saved = await actOnOrder(buyer, record.order, event, ctl.signal);
        if (event.receipt) declined = declinedReceipt(record.order, saved.order, event.action);
      }
      const updated = saved.order;
      if (!ctl.signal.aborted) setMissingPosts((old) => trackPostingResult(old, updated));
      const confirmed = !ctl.signal.aborted && confirmedPurchaseWork(updated, declined);
      if (confirmed) confirmWork?.('purchase-orders');
      return confirmed;
    } catch (error) {
      if (!ctl.signal.aborted) {
        if (error instanceof UnconfirmedPost && event !== 'checkPosting') {
          setMissingPosts((old) => ({ ...old, [record.order.order_id]: error.attempt }));
        }
        setProblem(problemText(error));
      }
      return false;
    } finally {
      posting.current = null;
      if (!ctl.signal.aborted) {
        if (saved) {
          // Keep only this dialog mounted. The next command must use the
          // returned order revision, including after consecutive no-ops.
          if (declined) {
            setReceiptRevision(receiptRevision ?? record.order.revision);
            setProblem(declined);
          } else {
            setReceiptRevision(undefined);
            if (saved.order.receipt_rejection)
              setProblem(
                'Nothing was posted for this request. Review revision ' +
                  saved.order.receipt_rejection.revision +
                  ' and any later receipts before continuing.',
              );
          }
          if (saved.order.order_id !== id) {
            setSelection({ screen: 'all' });
            setSearch('');
            setId(saved.order.order_id);
          }
          setRecord(saved);
          setDirty(false);
          setBefore(undefined);
          setEpoch((e) => e + 1);
        }
        setPending(false);
      }
    }
  }

  return (
    <div className="po-workspace">
      <PageHeader
        title="Purchase orders"
        icon={ShoppingCart}
        actions={
          <>
            {active && inOrders && (
              <PostingReadiness buyer={buyer} approve={approve} receive={receive} />
            )}
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => go('refresh')}
            >
              <RefreshCw size={15} /> Refresh
            </button>
            <button
              type="button"
              className="workspace-primary"
              disabled={pending}
              onClick={onQuote}
            >
              <FilePlus2 size={16} /> {prepare ? 'Start from a quote' : 'View quotes'}
            </button>
          </>
        }
      />
      <nav aria-label="Purchase order views" className="po-tabs">
        {menus.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-current={key === screen ? 'page' : undefined}
            disabled={pending}
            onClick={() => go({ screen: key })}
          >
            {key === 'approval' && <ClipboardCheck size={16} />}
            {key === 'receiving' && <Archive size={16} />}
            {key === 'report' && <FileSearch size={16} />}
            {label}
          </button>
        ))}
      </nav>
      {screen === 'report' ? (
        <BuyerReport
          key={String(used)}
          buyer={buyer}
          active={active}
          epoch={epoch}
          part={partNumber}
          historySearch={selection.historySearch}
        />
      ) : (
        <div className="po-layout">
          <aside className="po-orders" aria-label="Purchase order list">
            <div className="po-list-controls">
              <label className="po-search">
                <Search size={16} />
                <input
                  type="search"
                  placeholder={
                    screen === 'replacements'
                      ? 'Debit, receiver or ref.'
                      : 'Find PO, supplier or part'
                  }
                  aria-label="Find purchase orders"
                  title={
                    screen === 'replacements'
                      ? 'Search by vendor debit, receiver number or supplier reference'
                      : undefined
                  }
                  value={search}
                  maxLength={256}
                  disabled={pending}
                  onChange={(event) => go({ search: event.target.value })}
                />
              </label>
              {screen === 'all' && (
                <div className="po-history-link">
                  <button
                    type="button"
                    className="po-link"
                    disabled={pending}
                    onClick={() => go({ screen: 'report', historySearch: search.trim() })}
                  >
                    <FileSearch size={15} aria-hidden /> Search PO history
                  </button>
                  <small>Find older and closed orders in the pc/MRP snapshot.</small>
                </div>
              )}
              {screen === 'all' && (queue.page?.supports_freight_review || freightOnly) && (
                <label className="po-check">
                  <input
                    type="checkbox"
                    checked={!!freightOnly}
                    disabled={pending}
                    onChange={(event) => go({ search, freightOnly: event.target.checked })}
                  />
                  Freight to review
                </label>
              )}
              {showConfirmation && (
                <label className="po-check">
                  <input
                    type="checkbox"
                    checked={!!awaitingConfirmation}
                    disabled={pending}
                    onChange={(event) => go({ search, awaitingConfirmation: event.target.checked })}
                  />
                  Awaiting supplier confirmation
                </label>
              )}
              {releaseOf && (
                <button type="button" className="po-pill" onClick={() => go({ screen })}>
                  Agreement #{releaseOf} <X size={14} />
                </button>
              )}
              {requestId && (
                <button type="button" className="po-pill" onClick={() => go({ screen })}>
                  RFQ {requestId} <X size={14} />
                </button>
              )}
            </div>
            {!busy && queue.problem && (
              <p className="po-message" role="alert">
                {queue.problem}
              </p>
            )}
            <ul aria-busy={busy}>
              {page?.orders.map((item) => (
                <li key={item.order_id}>
                  <button
                    className="po-summary"
                    type="button"
                    aria-current={id === item.order_id}
                    disabled={pending}
                    onClick={() => {
                      if (id !== item.order_id) go({ orderId: item.order_id });
                    }}
                  >
                    <span>
                      <strong>{orderLabel(item)}</strong>
                      <small className={'po-stage po-stage-' + item.status}>
                        {statusLabel[item.status]}
                      </small>
                    </span>
                    <b>{item.supplier_name}</b>
                    {screen === 'credit' &&
                      item.open_debits?.map((debit) => (
                        <small key={debit.debit_number}>
                          <strong>
                            {debit.part_number} · {debit.open_quantity} {debit.stock_unit} awaiting
                            reply
                          </strong>
                          <br />
                          Debit {debit.debit_number} · {debit.owner ?? 'Unassigned'}
                          {debit.due_date && ' · Due ' + displayDate(debit.due_date)}
                        </small>
                      ))}
                    {item.approval_route && (
                      <small className={item.approval_route.expired ? 'po-caution' : undefined}>
                        {item.approval_route.assigned_to_me
                          ? 'Assigned to you'
                          : 'Substitute · ' + item.approval_route.substitute}
                        {item.approval_route.expired
                          ? ' · Expired'
                          : ' · Through ' + displayDate(item.approval_route.through)}
                      </small>
                    )}
                    {screen === 'replacements' &&
                      item.open_replacements?.map((due) => (
                        <small key={due.debit_number + '-' + due.reference}>
                          <strong>
                            {due.part_number} · {due.open_quantity} {due.stock_unit} still due
                          </strong>
                          <br />
                          Debit {due.debit_number} · Receiver {due.receiver_number} ·{' '}
                          {due.reference}
                        </small>
                      ))}
                    {showConfirmation && ['open', 'partial'].includes(item.status) && (
                      <small>
                        {item.confirmation
                          ? item.confirmation.split_promises?.length
                            ? 'Split deliveries · ' + item.confirmation.reference
                            : item.confirmation.promised_date
                              ? 'Promised ' + displayDate(item.confirmation.promised_date)
                              : 'Confirmed · ' + item.confirmation.reference
                          : 'Awaiting confirmation'}
                      </small>
                    )}
                    {item.related_document && (
                      <small>
                        {item.release_of ? 'Release · ' : item.blanket ? 'Agreement · ' : ''}
                        {item.related_document}
                      </small>
                    )}
                    {screen !== 'replacements' && (
                      <small>
                        {item.parts.slice(0, 3).join(' · ')}
                        {item.parts.length > 3 ? ' + ' + (item.parts.length - 3) : ''}
                        {item.split_award &&
                          ` · Split award · ${item.split_award.stock_share} allocated`}
                      </small>
                    )}
                    <span>
                      <small>{displayDate(item.updated_at)}</small>
                      {screen === 'replacements' ? (
                        <strong>No charge</strong>
                      ) : (
                        <strong
                          title={
                            item.delivered_total != null ? 'Delivered total' : 'Merchandise total'
                          }
                        >
                          {money(item.delivered_total ?? item.total, item.currency)}
                        </strong>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {page?.next_before_id && (
              <button
                type="button"
                className="settings-button"
                disabled={busy || pending}
                onClick={() => setBefore(page.next_before_id!)}
              >
                More orders
              </button>
            )}
            {!busy && !queue.problem && !page?.orders.length && (
              <p className="po-message">
                {screen === 'replacements'
                  ? 'No outstanding replacements in this view.'
                  : 'No orders in this view.'}
              </p>
            )}
          </aside>
          <div className="po-scroll">
            {record && record.order.order_id === id ? (
              <PurchasePanel
                key={id + '-' + (receiptRevision ?? record.order.revision)}
                initialHistoryRevision={historyRevision}
                receiptReview={!!receiptRevision && !!problem}
                checkPosting={unconfirmed ? () => void edit('checkPosting') : undefined}
                postToCheck={unconfirmed?.input}
                active={active}
                buyer={buyer}
                record={record}
                purchaseMode={purchaseMode}
                prepare={prepare}
                approve={approve}
                receive={receive}
                pending={pending}
                edit={edit}
                open={(orderId) => go({ orderId })}
                releases={(releaseOf) => go({ screen: 'all', link: { releaseOf } })}
                dirty={dirty}
                onDirty={setDirty}
                problem={problem}
                resetProblem={() => setProblem('')}
              />
            ) : problem ? (
              <p className="po-message" role="alert">
                {problem}
              </p>
            ) : (
              <div className="po-empty" role="status">
                {id || busy ? (
                  <p>Opening orders…</p>
                ) : queue.problem ? (
                  <p>Refresh to try loading orders again.</p>
                ) : filter || awaitingConfirmation || freightOnly ? (
                  <>
                    <Search size={28} />
                    <h2>
                      {filter || (awaitingConfirmation && freightOnly)
                        ? 'No matching orders'
                        : freightOnly
                          ? 'No orders with freight to review'
                          : 'No orders awaiting confirmation'}
                    </h2>
                    <button
                      type="button"
                      className="settings-button"
                      onClick={() =>
                        go({ search: '', awaitingConfirmation: false, freightOnly: false })
                      }
                    >
                      Clear filters
                    </button>
                  </>
                ) : (
                  <>
                    <ShoppingCart size={28} />
                    <h2>
                      {screen === 'all' && prepare
                        ? 'Start with a supplier reply'
                        : 'Nothing here yet'}
                    </h2>
                    <p>
                      {screen === 'all' && prepare
                        ? 'Choose quoted lines to create a draft. An issued order gets its number from pc/MRP.'
                        : 'Select another view to find an order.'}
                    </p>
                    {screen === 'all' && prepare && (
                      <button className="settings-button" type="button" onClick={onQuote}>
                        Open quotes
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {confirm && (
        <LookupDialog
          title={t('Discard unsaved order edits?')}
          active={active}
          closeLabel={t('Keep these edits')}
          onClose={() => setConfirm(undefined)}
        >
          <div className="po-modal">
            <p>{t('Your last saved draft will remain available.')}</p>
            <div className="po-actions">
              <button className="settings-button" onClick={() => setConfirm(undefined)}>
                {t('Keep editing')}
              </button>
              <button className="workspace-primary" onClick={() => change(confirm)}>
                {t('Discard unsaved edits')}
              </button>
            </div>
          </div>
        </LookupDialog>
      )}
    </div>
  );
}

export default function PurchaseOrders({
  session,
  active,
  prepare,
  purchaseMode,
  visit,
  onQuote,
}: Navigation & { session: InventorySession }) {
  const source = useSyncExternalStore(session.subscribe, session.getSource);
  const access = useContext(UserAccessContext);
  const instance = source?.context.instance_id;
  const actor = source?.context.actor_sid;
  const buyer = useMemo(
    () =>
      instance && actor
        ? {
            context: { instance_id: instance, actor_sid: actor },
            onAccessLost: session.refreshAccess,
          }
        : undefined,
    [instance, actor, session],
  );
  const [last, setLast] = useState(buyer);
  if (buyer && last !== buyer) setLast(buyer);
  const owner = buyer ?? last;
  return (
    <>
      {!buyer && (
        <p role="status" className="p-6 text-steel">
          Connect to the shared service to open purchase orders.
        </p>
      )}
      {owner && (
        <div className={buyer ? 'min-h-0 flex-1 flex flex-col' : 'hidden'}>
          <OrderBoard
            key={JSON.stringify(owner.context)}
            active={active && !!buyer}
            purchaseMode={purchaseMode}
            prepare={prepare}
            buyer={owner}
            visit={visit}
            onQuote={onQuote}
            approve={hasPermission(source, access, 'approve_purchases')}
            receive={hasPermission(source, access, 'receive_purchases')}
          />
        </div>
      )}
    </>
  );
}
