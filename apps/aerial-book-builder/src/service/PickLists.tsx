import { useSessionWork, useWorkConfirmation } from './sessionWork';
import { OpenPickedWork } from './CompanyWorkLinks';
import { RecoveryHelp } from './guides/PageHelp';
import {
  pickingScope,
  pickWorkAccess,
  pickWorkLink,
  resumePick,
  useVisiblePickRequest,
  type PickWorkAccess,
} from './pickingVisit';
import { useContext, useEffect, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ArrowLeft, ClipboardList, Printer, RefreshCw } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { sameContext } from '../lib/remoteProtocol';
import { UserAccessContext } from './userAccess';
import { WorkspaceVisitContext } from './workspaceVisit';
import type { InventorySession } from './inventorySession';
import type {
  PickCommand,
  PickProgress,
  PickSheetResponse,
  PickTicket,
  UserAccessResponse,
} from './generated/types.gen';
import {
  loadSheet,
  postPick,
  recheckPickWork,
  UnconfirmedPick,
  type Picker,
  type Selection,
} from './pickingClient';
import {
  areas,
  filterPicks,
  jobKey,
  movementLabels,
  pickTarget,
  rowKey,
  type PickFilter,
} from './pickingRows';
import { PickOrders } from './PickOrders';
import { PickActions, PickJournal } from './PickActions';
import { PickDocument } from './PickDocument';
import './pickLists.css';

type Props = {
  active: boolean;
  session: InventorySession;
  jobId?: string;
  workOrders?: PickTicket[];
  onHelp?: () => void;
};

export default function PickLists(props: Props) {
  const { active, session } = props;
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const access = useContext(UserAccessContext);
  // An inventory search can clear its rows temporarily. The authenticated
  // source remains available until the session loses authority or disconnects.
  const source = state.online && !state.blocked ? session.getSource() : null;
  const scope =
    source && access && source.role === access.role && sameContext(source.context, access.context)
      ? pickingScope(access, source.generation_id)
      : null;
  if (!source || !access || !scope) {
    if (!active) return null;
    return (
      <p className="p-6" role="alert">
        Pick Lists is unavailable. Check your connection and current access.
      </p>
    );
  }
  return <PickWorkspace key={scope} {...props} access={access} generation={source.generation_id} />;
}

function PickWorkspace(props: Props & { access: UserAccessResponse; generation: string }) {
  const { access, generation, session, active } = props;
  const [denied, setDenied] = useState(false);
  const [owner] = useState<Picker>(() => ({
    context: access.context,
    generation,
    onAccessLost: () => {
      setDenied(true);
      void session.refreshAccess();
    },
  }));
  if (denied) {
    if (!active) return null;
    return (
      <p className="p-6" role="alert">
        Your sign-in or access changed. Check your current permissions.
      </p>
    );
  }
  return <PickContents {...props} owner={owner} />;
}

function PickContents({
  owner,
  active,
  access,
  jobId,
  workOrders,
  onHelp,
}: Props & { owner: Picker; access: UserAccessResponse }) {
  const workAccess = pickWorkAccess(access.systems);
  const destination = {
    link: useContext(WorkspaceVisitContext)?.company,
    jobId: workAccess ? jobId : undefined,
    workOrders,
  };
  const [visit, setVisit] = useState(() => resumePick(null, active, destination));
  const [pending, setPending] = useState<PickCommand>();
  useSessionWork('picking', pending ? 'pending' : null);
  const [displayedJob, setDisplayedJob] = useState<string>();
  const orders = useRef<HTMLElement>(null);
  const sheetPane = useRef<HTMLElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (active) (visit?.selection ? sheetPane : orders).current?.focus();
  }, [active, visit?.selection]);
  const next = resumePick(visit, active, destination, pending, displayedJob);
  if (next !== visit) {
    setVisit(next);
    return null;
  }
  if (!visit) return null;
  const { selection, deferred } = visit;
  function choose(selected: Selection | null) {
    if (!active || pending) return;
    moveFocus.current = true;
    setDisplayedJob(undefined);
    setVisit((current) => current && { ...current, selection: selected });
  }
  return (
    <div className={active ? 'pick-workspace' : 'hidden'} hidden={!active}>
      <PageHeader
        icon={ClipboardList}
        title="Pick Lists"
        subtitle="Rehearsal · pc/MRP stock stays unchanged"
        actions={
          onHelp && (
            <button className="workspace-button" type="button" onClick={onHelp}>
              Pick Lists help
            </button>
          )
        }
      />
      <div className="pick-content">
        {deferred && (
          <div role="status">
            {pending ? (
              'Confirm the movement for ' +
              pending.job_id +
              ' before opening ' +
              (deferred.jobId ?? 'another Work Order') +
              '.'
            ) : (
              <button
                type="button"
                className="workspace-button"
                onClick={() => setVisit(resumePick(null, true, deferred))}
              >
                Open {deferred.jobId ?? 'requested Work Orders'}
              </button>
            )}
          </div>
        )}
        <div hidden={!!selection}>
          <PickOrders
            key={JSON.stringify(visit.workOrders)}
            focusRef={orders}
            active={active && !selection}
            owner={owner}
            access={access}
            workOrders={visit.workOrders}
            onOpen={choose}
          />
        </div>
        {selection && (
          <SheetPane
            key={JSON.stringify(selection)}
            focusRef={sheetPane}
            active={active}
            owner={owner}
            selection={selection}
            workAccess={workAccess}
            onBack={() => choose(null)}
            pending={pending}
            onPending={setPending}
            onDisplay={setDisplayedJob}
          />
        )}
        <details className="pick-help">
          <summary>How picking works</summary>
          <ol>
            <li>
              Choose released jobs or add printed Work Orders. Paper sheets are instructions only.
              The source bin is a part location, shared across areas.
            </li>
            <li>
              Visit each area and bin in order. Follow Take for each job and line. Short shows
              demand left after sharing the free stock. Never count a split line twice.
            </li>
            <li>
              Choose the part, confirm the amount and gather it. Stage it at the job, then issue it
              into work in progress. Use a unique ticket per movement to catch repeated scans.
            </li>
            <li>
              Lot and serial are worker-entered labels. The source has no verified lot balances.
              Record one unit per serial. Put back held material or return unused material against
              its issue.
            </li>
            <li>
              Record a partial receipt for finished assemblies. A supervisor handles scrap,
              estimated charges, final receipt and corrections. Reverse the newest affected entry
              first, then record the corrected amount.
            </li>
          </ol>
        </details>
      </div>
    </div>
  );
}

// Only this shortcut unmounts on a detour. Each return starts with no
// permission and checks every selected release in a single read.
function PickWorkShortcut({
  owner,
  jobIds,
  job,
  loaded,
  current,
  returning,
}: {
  owner: Picker;
  jobIds: string[];
  job?: PickProgress;
  loaded: PickWorkAccess;
  current: PickWorkAccess;
  returning: boolean;
}) {
  const [review, setReview] = useState<ReadonlyMap<string, string> | null | 'failed'>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!returning) return;
    const ctl = new AbortController();
    recheckPickWork(owner, jobIds, ctl.signal).then(
      (allowed) => {
        if (!ctl.signal.aborted) setReview(allowed);
      },
      () => {
        if (!ctl.signal.aborted) setReview('failed');
      },
    );
    return () => ctl.abort();
  }, [owner, jobIds, returning, attempt]);

  if (!job) return null;
  if (review === 'failed')
    return (
      <button
        type="button"
        className="workspace-button"
        onClick={() => {
          setReview(null);
          setAttempt((n) => n + 1);
        }}
      >
        Retry My Work access check
      </button>
    );
  if (returning && !review) return <span role="status">Checking My Work access…</span>;
  const link = pickWorkLink(job, loaded, current, returning ? review : undefined);
  return <OpenPickedWork {...link} disabled={false} />;
}

function SheetPane({
  focusRef,
  owner,
  active,
  selection,
  workAccess,
  onBack,
  pending,
  onPending,
  onDisplay,
}: {
  focusRef: Ref<HTMLElement>;
  owner: Picker;
  active: boolean;
  selection: Selection;
  workAccess: PickWorkAccess;
  onBack: () => void;
  pending?: PickCommand;
  onPending: (command: PickCommand | undefined) => void;
  onDisplay: (jobId: string | undefined) => void;
}) {
  const [loaded, setLoaded] = useState<{ sheet: PickSheetResponse; workAccess: PickWorkAccess }>();
  const sheet = loaded?.sheet;
  const [requested, setRequested] = useState({ selection, workAccess });
  const read = useVisiblePickRequest(active, requested);
  // A request started before leaving may also finish while hidden. It still
  // supplies the sheet, but cannot authorize a link in the next visit.
  const [hiddenRead, setHiddenRead] = useState<typeof read>();
  if (!active && hiddenRead !== read) setHiddenRead(read);
  const [paging, setPaging] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<PickFilter>({ area: 'all', search: '', outstanding: false });
  const [focus, setFocus] = useState('');
  const selectedLine = useRef<HTMLSelectElement>(null);
  const movement = useRef<HTMLSelectElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const returnToLine = useRef<string | null>(null);
  function focusMovement() {
    (movement.current ?? selectedLine.current)?.focus();
  }
  const [printing, setPrinting] = useState(false);
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!read) return;
    const ctl = new AbortController();
    loadSheet(owner, read.selection, ctl.signal).then(
      (data) => {
        if (ctl.signal.aborted) return;
        setPaging(false);
        setLoaded({ sheet: data, workAccess: read.workAccess });
      },
      (reason) => {
        if (ctl.signal.aborted) return;
        setPaging(false);
        setError(
          reason instanceof Error ? reason.message : 'Could not load the sheet. Try Refresh.',
        );
      },
    );
    return () => ctl.abort();
  }, [owner, read]);
  useEffect(() => () => attempt.current?.abort(), []);

  function refresh() {
    setPaging(false);
    setLoaded(undefined);
    setError('');
    setRequested({ selection, workAccess });
  }
  const confirm = useWorkConfirmation();
  async function record(command: PickCommand) {
    if (!active || attempt.current || (pending && pending !== command)) return;
    const ctl = new AbortController();
    attempt.current = ctl;
    onPending(command);
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const revision = await postPick(owner, command, ctl.signal);
      if (ctl.signal.aborted) return;
      onPending(undefined);
      confirm?.('picking');
      returnToLine.current = selectedKey;
      setMessage('Recorded #' + revision + ' for ' + command.job_id + '.');
      refresh();
    } catch (reason) {
      if (ctl.signal.aborted) return;
      onPending(reason instanceof UnconfirmedPick ? command : undefined);
      setError(
        reason instanceof Error
          ? reason.message
          : 'Check the journal before recording anything else.',
      );
    } finally {
      if (!ctl.signal.aborted) setSaving(false);
      if (attempt.current === ctl) attempt.current = null;
    }
  }
  const route = sheet && filterPicks(sheet, filter);
  const manual = !!selection.work_orders?.length;
  const {
    row,
    job,
    jobsWithoutLines = [],
  } = sheet && route
    ? pickTarget(sheet, route, focus)
    : { row: undefined, job: undefined, jobsWithoutLines: [] };
  const displayed = job?.job_id;
  const selectedKey = row ? rowKey(row) : job ? jobKey(job) : '';
  useEffect(() => {
    if (!active || error) {
      returnToLine.current = null;
      return;
    }
    if (!sheet || saving || returnToLine.current === null) return;
    // A completed line may disappear from Still to gather. Ask the worker to
    // review the next line before moving into a different job's controls.
    const same = returnToLine.current === selectedKey;
    returnToLine.current = null;
    const target = (same && movement.current) || selectedLine.current || search.current;
    target?.focus();
  }, [active, error, saving, selectedKey, sheet]);
  useEffect(() => onDisplay(displayed), [displayed, onDisplay]);
  const busy = !active || saving || paging || !!error;
  const locked = !active || !!pending || saving;
  function print() {
    if (!sheet || busy || locked || !route?.rows.length) return;
    try {
      flushSync(() => setPrinting(true));
      window.print();
    } catch {
      setError('The print dialog could not open. Refresh and try again.');
    } finally {
      setPrinting(false);
    }
  }
  return (
    <section ref={focusRef} tabIndex={-1} className="pick-run" aria-label="Pick sheet">
      <div className="pick-toolbar">
        <button className="workspace-button" type="button" disabled={locked} onClick={onBack}>
          <ArrowLeft size={15} />
          Change orders
        </button>
        {!busy && !pending && !manual && loaded && workAccess && selection.job_ids && (
          <PickWorkShortcut
            key={workAccess}
            owner={owner}
            jobIds={selection.job_ids}
            job={job}
            loaded={loaded.workAccess}
            current={workAccess}
            returning={read === hiddenRead}
          />
        )}
        <button
          className="workspace-button"
          type="button"
          disabled={!active || saving || paging}
          onClick={() => {
            setMessage('');
            refresh();
          }}
        >
          <RefreshCw size={15} />
          Refresh sheet
        </button>
        <button
          className="workspace-button pick-primary"
          type="button"
          disabled={busy || locked || !route?.rows.length}
          onClick={print}
        >
          <Printer size={15} />
          Print pick sheet
        </button>
      </div>
      {message && (
        <p role="status" className="pick-saved">
          {message}
        </p>
      )}
      {(error || (pending && !saving)) && (
        <div role="alert">
          {error}{' '}
          {pending && !saving && (
            <>
              <strong>
                {movementLabels[pending.move.action]} for {pending.job_id} is unconfirmed.
              </strong>{' '}
              Check the journal or retry this exact entry before changing orders.{' '}
              <button
                type="button"
                className="workspace-button"
                disabled={!active || paging || (!sheet && !error)}
                onClick={() => void record(pending)}
              >
                Retry same entry
              </button>
            </>
          )}
          {!manual && <RecoveryHelp topic="trouble-picking" />}
        </div>
      )}
      {!sheet && !error && <p role="status">Reading demand and stock…</p>}
      {sheet && route && (
        <>
          <div className="pick-toolbar pick-filters">
            <label>
              Area
              <select
                disabled={locked}
                value={filter.area}
                onChange={(e) =>
                  setFilter({ ...filter, area: e.target.value as PickFilter['area'] })
                }
              >
                <option value="all">All areas</option>
                <option value="STORES">Stores</option>
                <option value="AREA2">Paint</option>
              </select>
            </label>
            <label>
              Find a line
              <input
                ref={search}
                type="search"
                disabled={locked}
                value={filter.search}
                maxLength={256}
                placeholder="Scan part, order or bin"
                onChange={(e) => setFilter({ ...filter, search: e.target.value })}
              />
            </label>
            <label className="pick-check">
              <input
                type="checkbox"
                disabled={locked}
                checked={filter.outstanding}
                onChange={(e) => setFilter({ ...filter, outstanding: e.target.checked })}
              />
              Still to gather
            </label>
            <button
              type="button"
              className="workspace-button"
              disabled={locked}
              onClick={() => setFilter({ area: 'all', search: '', outstanding: false })}
            >
              Clear filters
            </button>
            {!manual && job && sheet.can_record && (
              <button
                type="button"
                className="workspace-button"
                disabled={busy || locked}
                onClick={focusMovement}
              >
                Go to movement
              </button>
            )}
          </div>
          <PickDocument
            sheet={sheet}
            route={route}
            forPrint={false}
            selected={!manual && row ? rowKey(row) : undefined}
            disabled={busy || locked}
            onSelect={
              manual
                ? undefined
                : (line) => {
                    // Focus the new line's controls, even on a sheet with many keyboard stops.
                    flushSync(() => setFocus(rowKey(line)));
                    focusMovement();
                  }
            }
          />
          {printing &&
            active &&
            createPortal(
              <div className="pick-print" aria-hidden="true">
                <PickDocument sheet={sheet} route={route} forPrint />
              </div>,
              document.body,
            )}
          {!manual && (
            <>
              {(route.rows.length > 0 || jobsWithoutLines.length > 0) && (
                <label className="pick-current">
                  Selected line
                  <select
                    ref={selectedLine}
                    value={selectedKey}
                    disabled={locked || busy}
                    onChange={(e) => setFocus(e.target.value)}
                  >
                    {!job && (
                      <option disabled value="">
                        Choose a job
                      </option>
                    )}
                    {route.rows.map((line) => (
                      <option key={rowKey(line)} value={rowKey(line)}>
                        {line.job_id} · {line.line_id} · {line.part_number} · {areas[line.area]}{' '}
                        {line.bin}
                      </option>
                    ))}
                    {jobsWithoutLines.map((target) => (
                      <option key={jobKey(target)} value={jobKey(target)}>
                        {target.job_id} · {target.part_number} · No components
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {job && (
                <PickActions
                  key={JSON.stringify([row ? rowKey(row) : jobKey(job), sheet.plan.journal])}
                  sheet={sheet}
                  job={job}
                  row={row}
                  disabled={busy || locked}
                  pending={!!pending}
                  movementRef={movement}
                  onCommit={(command) => void record(command)}
                />
              )}
              {saving && <p role="status">Recording movement…</p>}
              {paging && <p role="status">Reading journal entries…</p>}
              {!error && !pending && sheet.plan.history.length > 0 && (
                <RecoveryHelp topic="trouble-picking" />
              )}
              <PickJournal
                events={sheet.plan.history}
                journal={sheet.plan.journal}
                canSupervise={sheet.can_supervise}
                disabled={busy}
                onNavigate={(request) => {
                  if (busy) return;
                  setMessage('');
                  setPaging(true);
                  setRequested({
                    selection: { ...selection, journal: { ...request, revision: sheet.revision } },
                    workAccess,
                  });
                }}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}
