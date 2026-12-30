import { useSessionWork, useWorkConfirmation } from './sessionWork';
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ClipboardList, ListPlus, RefreshCw, ScanLine } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { UserAccessContext } from './userAccess';
import type { InventorySession } from './inventorySession';
import { DispatchSession, dispatchScope } from './dispatchSession';
import { DispatchDraft, DispatchDraftContext, useDispatchField } from './dispatchDraft';
import { WorkspaceVisitContext } from './workspaceVisit';
import { DispatchReleasePanel, type PacketSeed } from './DispatchReleasePanel';
import { DispatchJobPanel } from './DispatchJobPanel';
import { statusText, when } from './dispatchFormat';
import type { DispatchQueue, DispatchQueueQuery, ServiceContext } from './generated/types.gen';
import './employeeWork.css';

type Props = {
  active: boolean;
  session: InventorySession;
  initialJobId?: string;
  initialOperation?: number;
  initialPacket?: PacketSeed;
};

export default function EmployeeWork({
  active,
  session,
  initialJobId,
  initialOperation,
  initialPacket,
}: Props) {
  const access = useContext(UserAccessContext);
  const shared = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const scope =
    shared.online && !shared.blocked
      ? dispatchScope(access, shared.access ?? null, session.getSource(), session.getActorSid())
      : null;
  if (!access || !scope) {
    if (!active) return null;
    return (
      <p className="p-5 text-steel" role="status">
        Sign in with an enabled My Work account and reconnect to see your queue.
      </p>
    );
  }
  return (
    <Workspace
      key={[scope, initialPacket?.job_id, initialPacket?.part_number].join('/')}
      active={active}
      context={access.context}
      supervisor={access.systems?.supervised.includes('dispatch') === true}
      inventory={session}
      initialJobId={initialJobId}
      initialOperation={initialOperation}
      initialPacket={initialPacket}
    />
  );
}

function recoveryStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function Workspace({
  active,
  context,
  supervisor,
  inventory,
  initialJobId,
  initialOperation,
  initialPacket,
}: {
  active: boolean;
  context: ServiceContext;
  supervisor: boolean;
  inventory: InventorySession;
  initialJobId?: string;
  initialOperation?: number;
  initialPacket?: PacketSeed;
}) {
  const confirm = useWorkConfirmation();
  const [page] = useState(
    () =>
      new DispatchSession(
        context,
        supervisor,
        recoveryStorage(),
        () => {
          void inventory.refreshAccess();
        },
        () => confirm?.('dispatch'),
      ),
  );
  const state = useSyncExternalStore(page.subscribe, page.getSnapshot, page.getSnapshot);
  const visit = useContext(WorkspaceVisitContext)?.company;
  const link =
    initialJobId && visit?.target.page === 'dispatch' && visit.target.initialJobId === initialJobId
      ? visit
      : undefined;
  const [filters] = useState(() => new DispatchDraft('queue'));
  const [startPacket] = useState(initialPacket);
  const [seed, setSeed] = useState(startPacket);
  const { job, queue, query, busy, pending, sources, review, sourceQuery } = state;
  useSessionWork('dispatch', pending ? 'pending' : null);
  useSessionWork('dispatch', 'draft', page.unsavedJobs + (review && !pending ? 1 : 0));
  const employee =
    job?.employee ??
    queue?.employee ??
    sources?.employees.find((person) => person.sid === context.actor_sid);
  const heading = useRef<HTMLDivElement>(null);
  const screen = state.lost
    ? 'lost'
    : job
      ? 'job'
      : review
        ? 'routing'
        : sources
          ? 'selection'
          : 'queue';
  const previousScreen = useRef('');
  const returnToRow = useRef('');
  useLayoutEffect(() => {
    if (!active) return;
    if (screen === 'queue' && previousScreen.current.startsWith('job/'))
      returnToRow.current = previousScreen.current.slice('job/'.length);
    else if (screen !== 'queue') returnToRow.current = '';
    heading.current?.focus({ preventScroll: true });
    const next = screen + '/' + (job?.job_id ?? '');
    if (previousScreen.current !== next) heading.current?.scrollTo(0, 0);
    previousScreen.current = next;
  }, [active, screen, job?.job_id]);
  useLayoutEffect(() => {
    if (!active || busy || pending || !queue || screen !== 'queue' || !returnToRow.current) return;
    const rows = heading.current?.querySelectorAll<HTMLButtonElement>('[data-dispatch-job]');
    const target = Array.from(rows ?? []).find(
      (row) => row.dataset.dispatchJob === returnToRow.current,
    );
    returnToRow.current = '';
    target?.focus();
  }, [active, busy, pending, queue, screen]);
  useLayoutEffect(() => {
    if (!active) return page.stop();
    void page.activate({ initialJobId, link, packet: startPacket });
    return page.stop;
  }, [active, page, initialJobId, link, startPacket]);
  useEffect(() => {
    if (!active || screen !== 'queue' || pending) return;
    const refresh = () => {
      const current = page.getSnapshot();
      if (
        document.visibilityState === 'visible' &&
        !document.activeElement?.matches(
          'input,select,textarea,button:focus-visible,summary:focus-visible',
        ) &&
        !current.job &&
        !current.sources &&
        !current.busy &&
        !current.pending
      )
        void page.list();
    };
    const timer = window.setInterval(refresh, 45000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [active, page, screen, pending]);
  if (state.lost)
    return (
      active && (
        <p role="alert" className="p-5 text-steel">
          Your My Work access changed. Check your account and reopen My Work.
        </p>
      )
    );
  const disabled = !active || busy || !!pending;
  const back = () => {
    setSeed(undefined);
    void page.list();
  };
  return (
    <div className={active ? 'dispatch-work' : 'hidden'} hidden={!active} inert={!active}>
      <PageHeader
        icon={ClipboardList}
        title="My Work"
        badge={
          employee && (
            <span className="dispatch-user">
              {employee.name}
              {supervisor ? ' · Supervisor' : ''}
            </span>
          )
        }
        actions={
          <>
            {(job || sources) && (
              <button type="button" className="workspace-button" disabled={disabled} onClick={back}>
                Back to queue
              </button>
            )}
            {!sources && (
              <button
                type="button"
                className="workspace-button"
                disabled={disabled}
                onClick={() => (job ? void page.lookup(job.job_id) : void page.list())}
              >
                <RefreshCw size={15} aria-hidden /> Refresh
              </button>
            )}
            {supervisor && !sources && !job && (
              <button
                type="button"
                className="workspace-primary"
                disabled={disabled}
                onClick={() => void page.sources()}
              >
                <ListPlus size={17} aria-hidden /> New release
              </button>
            )}
          </>
        }
      />
      {state.error && (
        <div className="dispatch-message" role="alert">
          {state.error}
        </div>
      )}
      {state.notice && (
        <div className="dispatch-message" role="status">
          {state.notice}
        </div>
      )}
      {active && pending && !busy && (
        <section className="dispatch-message" aria-label="Unconfirmed save">
          <p>A previous save needs a receipt check. No action will repeat automatically.</p>
          <div className="dispatch-actions">
            <button className="workspace-primary" onClick={() => void page.recover()}>
              Check receipt
            </button>
            {state.canRetry && (
              <button className="workspace-button" onClick={() => void page.retry()}>
                Retry same save
              </button>
            )}
            {state.checkedMissing && (
              <button className="workspace-button" onClick={() => void page.returnAfterCheck()}>
                Return to queue without retrying
              </button>
            )}
          </div>
        </section>
      )}
      <div
        className="dispatch-body"
        aria-label="My Work content"
        role="region"
        aria-busy={busy}
        ref={heading}
        tabIndex={-1}
      >
        <fieldset className="dispatch-controls" disabled={disabled}>
          {active && job && state.draft ? (
            <DispatchDraftContext.Provider value={state.draft}>
              <DispatchJobPanel
                key={job.job_id + '/' + job.version}
                active={active}
                page={page}
                job={job}
                stale={state.stale}
                preferred={
                  (initialJobId === job.job_id ? initialOperation : undefined) ??
                  queue?.items.find((item) => item.job_id === job.job_id)?.operation_id
                }
              />
            </DispatchDraftContext.Provider>
          ) : sources ? (
            <DispatchReleasePanel
              page={page}
              sources={sources}
              query={sourceQuery}
              review={review}
              packet={seed}
            />
          ) : active && queue && !pending ? (
            <DispatchDraftContext.Provider value={filters}>
              <DispatchQueuePanel page={page} queue={queue} query={query} />
            </DispatchDraftContext.Provider>
          ) : busy ? (
            <p role="status">Checking My Work…</p>
          ) : (
            !pending && (
              <button type="button" className="workspace-button" onClick={() => void page.list()}>
                Load my queue
              </button>
            )
          )}
        </fieldset>
      </div>
    </div>
  );
}

export function DispatchQueuePanel({
  page,
  queue,
  query,
}: {
  page: DispatchSession;
  queue: DispatchQueue;
  query: DispatchQueueQuery;
}) {
  const [id, setId] = useDispatchField('traveler', '');
  const [search, setSearch] = useDispatchField('search', query.query ?? '');
  const [center, setCenter] = useDispatchField('center', query.work_center ?? '');
  const offset = query.offset ?? 0;
  const queueId = useId();
  const blocked = queue.items.filter((item) => item.operation_status === 'blocked').length;
  const waiting = queue.items.filter((item) => item.operation_status === 'waiting').length;
  const editedFilters = search !== (query.query ?? '') || center !== (query.work_center ?? '');
  const filter = (fields: DispatchQueueQuery) =>
    void page.list({ ...query, query: search, work_center: center, offset: 0, ...fields });
  return (
    <div className="dispatch-stack">
      <div className="dispatch-bar">
        <form
          className="dispatch-actions"
          onSubmit={(event) => {
            event.preventDefault();
            if (id.trim()) {
              setId('');
              void page.lookup(id);
            }
          }}
        >
          <label>
            Traveler ID
            <input
              autoComplete="off"
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="Scan or type WO-…"
              spellCheck={false}
              maxLength={40}
            />
          </label>
          <button type="submit" className="workspace-button" disabled={!id.trim()}>
            <ScanLine size={17} aria-hidden /> Open job
          </button>
        </form>
        {queue.running_job ? (
          <button
            className="workspace-primary"
            onClick={() => void page.lookup(queue.running_job!, undefined, 'working')}
          >
            Return to active clock · {queue.running_job}
          </button>
        ) : (
          <p className="dispatch-muted">No active clock · Updated {when(queue.as_of)}</p>
        )}
      </div>
      <section className="dispatch-panel">
        <div className="dispatch-bar">
          <h2>{query.scope === 'team' ? 'Station queue' : 'My queue'}</h2>
          {queue.supervisor && (
            <div className="dispatch-actions" role="group" aria-label="Queue scope">
              <button
                type="button"
                className="workspace-button"
                aria-pressed={query.scope !== 'team'}
                onClick={() => filter({ scope: 'mine' })}
              >
                Assigned to me
              </button>
              <button
                type="button"
                className="workspace-button"
                aria-pressed={query.scope === 'team'}
                onClick={() => filter({ scope: 'team' })}
              >
                All workers
              </button>
            </div>
          )}
        </div>
        <p className="dispatch-muted">
          {query.scope === 'team'
            ? 'Open a job to check the crew, review a blocker or change an assignment.'
            : 'Open a job number to check its instructions and start your clock. Scanning a traveler only opens the job.'}
        </p>
        <form
          className="dispatch-actions"
          onSubmit={(event) => {
            event.preventDefault();
            filter({});
          }}
        >
          <label className="dispatch-grow">
            Job, order, part or serial
            <input
              type="search"
              maxLength={128}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <label>
            Work center
            <input
              type="search"
              maxLength={128}
              value={center}
              onChange={(e) => setCenter(e.target.value)}
            />
          </label>
          <label>
            Show
            <select
              value={query.state ?? 'open'}
              onChange={(e) => filter({ state: e.target.value as DispatchQueueQuery['state'] })}
            >
              <option value="open">Open</option>
              <option value="approved">Approved</option>
              <option value="all">All jobs</option>
            </select>
          </label>
          <button type="submit" className="workspace-button">
            Search
          </button>
          <button
            type="button"
            className="workspace-button"
            onClick={() => {
              setSearch('');
              setCenter('');
              void page.list({ scope: query.scope });
            }}
          >
            Clear
          </button>
        </form>
        {editedFilters && (
          <p className="dispatch-warning" role="status">
            Choose Search to apply the filters. The list still shows the previous results.
          </p>
        )}
        {queue.items.length === 0 ? (
          <p role="status" className="dispatch-muted">
            {offset > 0
              ? 'No more jobs on this page. Use Previous 50 to return to the queue.'
              : query.query || query.work_center
                ? 'No jobs match these filters.'
                : query.state === 'approved'
                  ? 'No approved jobs in this queue.'
                  : query.scope === 'team'
                    ? 'No work has been released to this queue.'
                    : 'No open assignments. A supervisor can release work to your queue.'}
          </p>
        ) : (
          <>
            <p role="status" className="dispatch-muted">
              Showing {offset + 1}–{offset + queue.items.length}
              {queue.more ? ' · More jobs available' : ''}
              {blocked > 0 && (
                <>
                  {' '}
                  · {blocked} blocked {blocked === 1 ? 'step' : 'steps'} on this page
                </>
              )}
              {waiting > 0 && <> · {waiting} waiting for earlier steps</>}
            </p>
            <div
              className="dispatch-table-scroll dispatch-queue"
              tabIndex={0}
              role="region"
              aria-label="Jobs"
            >
              <table className="dispatch-table">
                <caption>Active clock first, then earliest required date and release time</caption>
                <thead>
                  <tr>
                    <th scope="col">Job and demand</th>
                    <th scope="col">Assembly</th>
                    <th scope="col">Required</th>
                    <th scope="col">Operation</th>
                    <th scope="col">Work center</th>
                    <th scope="col">Good units left</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.items.map((row) => (
                    <tr key={row.job_id} data-running={row.running}>
                      <td>
                        <button
                          type="button"
                          className="dispatch-link"
                          data-dispatch-job={row.job_id}
                          aria-describedby={queueId + row.job_id}
                          onClick={() => void page.lookup(row.job_id, undefined, row.operation_id)}
                        >
                          {row.job_id}
                        </button>
                        <small>{row.reference}</small>
                      </td>
                      <td>
                        <strong>{row.part_number}</strong>
                        <small>
                          Rev {row.revision || 'unspecified'} · {row.quantity} {row.unit}
                        </small>
                      </td>
                      <td>
                        <time dateTime={row.required_on}>{row.required_on}</time>
                      </td>
                      <td id={queueId + row.job_id}>
                        {row.operation_id}. {row.operation}
                        <small>{statusText(row.operation_status)}</small>
                      </td>
                      <td>{row.work_center}</td>
                      <td>
                        {row.remaining} {row.unit}
                      </td>
                      <td>
                        <strong data-status={row.status}>
                          {row.running ? 'Clock running' : statusText(row.status)}
                        </strong>
                        {row.blocker && <small>{row.blocker}</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {(offset > 0 || queue.more) && (
          <div className="dispatch-actions">
            <button
              type="button"
              className="workspace-button"
              disabled={!offset}
              onClick={() => void page.list({ ...query, offset: offset - 50 })}
            >
              Previous 50
            </button>
            <button
              type="button"
              className="workspace-button"
              disabled={!queue.more}
              onClick={() => void page.list({ ...query, offset: offset + 50 })}
            >
              Next 50
            </button>
          </div>
        )}
      </section>
      <details className="dispatch-guide">
        <summary>How to use My Work</summary>
        <p>
          Check your name on a shared station. Switch accounts using My account. Open a job and
          review its instructions, materials and dependencies before starting.
        </p>
        <p>
          Record only new quantities. Pause before leaving your station. A block stops everyone on
          that operation. Signing out leaves your clock running until you or a supervisor stop it.
        </p>
        <p>
          Finish each operation and have a supervisor approve the job. Inventory issues and receipts
          remain separate. A printout or a scan never releases work.
        </p>
      </details>
    </div>
  );
}
