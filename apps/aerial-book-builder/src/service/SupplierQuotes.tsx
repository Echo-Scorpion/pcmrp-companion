import { useContext } from 'react';
import { WorkspaceVisitContext } from './workspaceVisit';
import { catalogSearchDelay } from './catalogSearchDelay';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FileText, Plus, RefreshCw } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import type { InventorySession } from './inventorySession';
import type { InventoryResponse } from './generated/types.gen';
import { listQuotes, readQuote, type QuoteList, type QuoteRequest } from './supplierQuoteClient';
import type { SupplierQuoteSeed } from './supplierQuoteSeed';
import { QuoteRequestBuilder } from './QuoteRequestBuilder';
import { QuoteRequestDetail } from './QuoteRequestDetail';
import { today } from './purchaseProjection';
import { SavedQuoteReadiness } from './QuoteReadiness';
import './supplierQuotes.css';

function QuoteWorkspace({
  owner,
  deny,
  active,
  prepare,
  seed,
}: {
  owner: Pick<InventoryResponse, 'context' | 'role'>;
  deny: () => void;
  active: boolean;
  prepare: boolean;
  seed?: SupplierQuoteSeed;
}) {
  const authority = useMemo(() => ({ context: owner.context, onAccessLost: deny }), [owner, deny]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [list, setList] = useState<QuoteList | null>(null);
  const [before, setBefore] = useState<string>();
  const [reload, setReload] = useState(0);
  const queryKey = JSON.stringify([filter, before, reload]);
  const [lastQuery, setLastQuery] = useState('');
  const listBusy = lastQuery !== queryKey;
  const [listError, setListError] = useState('');
  const [id, setId] = useState<string | null>(null);
  const [request, setRequest] = useState<QuoteRequest | null>(null);
  const [error, setError] = useState('');
  const [detailEpoch, setDetailEpoch] = useState(0);
  const detailRead = useRef<AbortController | null>(null);
  const [draftEpoch, setDraftEpoch] = useState(0);
  const [draftSeed, setDraftSeed] = useState<SupplierQuoteSeed>();
  const currentDraft = useRef({ active, id, draftEpoch, draftSeed });
  useLayoutEffect(() => {
    currentDraft.current = { active, id, draftEpoch, draftSeed };
  }, [active, id, draftEpoch, draftSeed]);
  const [usedSeed, setUsedSeed] = useState(-1);
  const jump = useContext(WorkspaceVisitContext)?.quoteRequest;
  if (active && jump && jump.request !== usedSeed) {
    setUsedSeed(jump.request);
    setId(jump.id);
    setRequest(null);
    setError('');
    setDetailEpoch((n) => n + 1);
  }
  if (active && seed && usedSeed !== seed.request) {
    setUsedSeed(seed.request);
    if (prepare) setDraftSeed(seed);
    else setSearch(seed.part);
    setId(null);
    setRequest(null);
    setError('');
  }
  useEffect(() => {
    const value = search.trim();
    if (value === filter) return;
    const timer = setTimeout(() => {
      setList(null);
      setBefore(undefined);
      setFilter(value);
    }, catalogSearchDelay(value));
    return () => clearTimeout(timer);
  }, [filter, search]);
  useEffect(() => {
    if (!active) return;
    const task = new AbortController();
    void listQuotes(authority, filter, before, task.signal)
      .then((next) => {
        if (task.signal.aborted) return;
        setListError('');
        setList((old) => {
          if (!before || !old) return next;
          const previous = new Set(old.requests.map((row) => row.request_id));
          return {
            ...next,
            requests: [
              ...old.requests,
              ...next.requests.filter((row) => !previous.has(row.request_id)),
            ],
          };
        });
      })
      .catch((e) => {
        if (!task.signal.aborted)
          setListError(e instanceof Error ? e.message : 'Could not open the request list.');
      })
      .finally(() => {
        if (!task.signal.aborted) setLastQuery(queryKey);
      });
    return () => task.abort();
  }, [authority, filter, before, active, queryKey]);
  useEffect(() => {
    if (!active || !id) return;
    const task = new AbortController();
    detailRead.current = task;
    void readQuote(authority, id, task.signal, true)
      .then((next) => {
        if (task.signal.aborted) return;
        setRequest(next);
        setError('');
      })
      .catch((e) => {
        if (!task.signal.aborted) {
          setRequest(null);
          setError(e instanceof Error ? e.message : 'Could not open this request.');
        }
      });
    return () => task.abort();
  }, [authority, id, active, detailEpoch]);
  const [createdIds, setCreatedIds] = useState<string[]>([]);
  function openRequest(next: string) {
    detailRead.current?.abort();
    setRequest(null);
    setError('');
    setId(next);
  }
  function created(ids: string[]) {
    setBefore(undefined);
    setReload((n) => n + 1);
    const current = currentDraft.current;
    if (current.draftEpoch !== draftEpoch || current.draftSeed !== draftSeed) return;
    setDraftSeed(undefined);
    setDraftEpoch((n) => n + 1);
    if (!current.active || current.id !== null) return;
    setFilter('');
    setSearch('');
    setCreatedIds(ids);
    openRequest(ids[0]);
  }
  function saved(data: QuoteRequest) {
    setBefore(undefined);
    setReload((n) => n + 1);
    detailRead.current?.abort();
    setId(data.request_id);
    // Reply writes return one vendor document. Preserve its comparison while
    // asking for the current prices from the other RFQs in this batch.
    const comparisons = request?.request_id === data.request_id ? request.comparisons : undefined;
    setRequest(comparisons?.length ? { ...data, comparisons } : data);
    if (comparisons?.length) setDetailEpoch((n) => n + 1);
    setError('');
  }
  function refresh() {
    setBefore(undefined);
    setReload((n) => n + 1);
    setDetailEpoch((n) => n + 1);
    setRequest(null);
  }
  return (
    <>
      <PageHeader
        icon={FileText}
        title="Supplier quotes"
        actions={
          <>
            <button className="settings-button" type="button" onClick={refresh}>
              <RefreshCw size={15} /> Refresh
            </button>
            {prepare && (
              <button
                className="workspace-primary"
                type="button"
                onClick={() => {
                  setCreatedIds([]);
                  setDraftSeed(undefined);
                  setDraftEpoch((epoch) => epoch + 1);
                  setId(null);
                  setRequest(null);
                  setError('');
                }}
              >
                <Plus size={16} /> New request
              </button>
            )}
          </>
        }
      />
      <div className="quote-workspace">
        <aside className="quote-requests" aria-label="Saved quote requests">
          <h2>Requests</h2>
          <label>
            Search saved requests
            <input
              value={search}
              placeholder="Part, description, supplier or RFQ 103"
              onChange={(e) => setSearch(e.target.value)}
              maxLength={256}
            />
          </label>
          {listError && (
            <p role="alert">
              {listError}{' '}
              <button className="quote-link" onClick={() => setReload((n) => n + 1)}>
                Retry
              </button>
            </p>
          )}
          {listBusy && <p role="status">Loading requests…</p>}
          {!listBusy && !listError && !list?.requests.length && (
            <p>No {filter ? 'matching ' : ''}requests yet.</p>
          )}
          <ul>
            {list?.requests.map((row) => (
              <li key={row.request_id}>
                <button
                  type="button"
                  aria-current={id === row.request_id ? 'true' : undefined}
                  onClick={() => {
                    if (id !== row.request_id) {
                      setRequest(null);
                      setError('');
                      setId(row.request_id);
                    }
                  }}
                >
                  <strong>RFQ {row.request_id}</strong>
                  <small>{new Date(row.created_at).toLocaleDateString()}</small>
                  <span>{row.supplier_names.join(', ')}</span>
                  <span>{row.part_numbers.join(', ')}</span>
                  <small>
                    {row.reply_count} of {row.part_numbers.length * row.supplier_names.length}{' '}
                    replies
                  </small>
                  {row.follow_up && (
                    <small className="quote-due">
                      {row.follow_up_count
                        ? `${row.follow_up_count} to follow up`
                        : 'Responses complete'}
                      {!!row.follow_up_count && row.follow_up.response_due < today() && (
                        <strong className="quote-warning"> · Overdue</strong>
                      )}
                      {' · '}
                      {row.follow_up.response_due} · {row.follow_up.owner}
                    </small>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {list?.next_before_id && (
            <button
              type="button"
              className="settings-button"
              disabled={listBusy}
              onClick={() => setBefore(list.next_before_id!)}
            >
              Older requests
            </button>
          )}
        </aside>
        <div className="quote-content">
          {id && createdIds.includes(id) && createdIds.length > 1 && (
            <nav className="quote-batch" aria-label="New supplier quote requests">
              <strong>{createdIds.length} requests created</strong>
              {createdIds.map((requestId) => (
                <button
                  key={requestId}
                  type="button"
                  className="settings-button"
                  aria-current={id === requestId ? 'page' : undefined}
                  onClick={() => openRequest(requestId)}
                >
                  RFQ {requestId}
                </button>
              ))}
            </nav>
          )}
          {prepare ? (
            <div hidden={id !== null}>
              <QuoteRequestBuilder
                key={draftEpoch}
                seed={draftSeed}
                active={active && id === null}
                owner={owner}
                deny={deny}
                onSaved={created}
              />
            </div>
          ) : (
            !id && <p role="status">Select a saved request to review supplier quotes.</p>
          )}
          {id &&
            (error ? (
              <p role="alert">
                {error}{' '}
                <button type="button" className="quote-link" onClick={refresh}>
                  Retry
                </button>
              </p>
            ) : request && request.request_id === id ? (
              <>
                <SavedQuoteReadiness
                  key={JSON.stringify([id, request.lines.map((line) => line.part_number)])}
                  parts={[...new Set(request.lines.map((line) => line.part_number))]}
                  owner={owner}
                  active={active}
                  deny={deny}
                />
                <QuoteRequestDetail
                  key={id}
                  prepare={prepare}
                  request={request}
                  authority={authority}
                  onSaved={(data) => saved(data)}
                  onOpen={openRequest}
                  printing={active}
                />
              </>
            ) : (
              <p role="status">Opening RFQ {id}…</p>
            ))}
        </div>
      </div>
    </>
  );
}

export default function SupplierQuotes({
  session,
  active,
  prepare,
  seed,
}: {
  session: InventorySession;
  active: boolean;
  prepare: boolean;
  seed?: SupplierQuoteSeed;
}) {
  const source = useSyncExternalStore(session.subscribe, session.getSource);
  const instance = source?.context.instance_id,
    actor = source?.context.actor_sid,
    role = source?.role;
  const owner = useMemo(
    () =>
      instance && actor && role
        ? { context: { instance_id: instance, actor_sid: actor }, role }
        : null,
    [instance, actor, role],
  );
  // ServiceApp remounts on identity change and removes this workspace on revocation.
  // A temporary disconnect hides shared records while preserving this buyer's pending form.
  const [lastOwner, setLastOwner] = useState(owner);
  if (owner && lastOwner !== owner) setLastOwner(owner);
  const visibleOwner = owner ?? lastOwner;
  return (
    <>
      {!owner && (
        <p className="p-6 text-steel" role="status">
          Connect to the shared Companion service to open Quotes.
        </p>
      )}
      {visibleOwner && (
        <div className={owner ? 'min-h-0 flex-1 flex flex-col' : 'hidden'}>
          <QuoteWorkspace
            key={JSON.stringify(visibleOwner)}
            prepare={prepare}
            owner={visibleOwner}
            deny={session.refreshAccess}
            active={active && !!owner}
            seed={seed}
          />
        </div>
      )}
    </>
  );
}
