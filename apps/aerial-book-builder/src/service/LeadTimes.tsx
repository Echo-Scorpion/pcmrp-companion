import { useSessionWork } from './sessionWork';
import {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
} from 'react';
import { ArrowLeft, Clock3, RefreshCw, Search } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { sameContext } from '../lib/remoteProtocol';
import { UserAccessContext, hasPermission } from './userAccess';
import type { InventorySession } from './inventorySession';
import type { LeadBasis, LeadDecision, LeadGroup, LeadReview } from './generated/types.gen';
import { useBuyerFilter } from './purchaseBoard';
import { displayDate } from './purchaseProjection';
import {
  LeadAttemptLabel,
  LeadGroups,
  LeadRows,
  LeadSummary,
  ReviewHistory,
  ReviewsToCheck,
  SourceHistory,
} from './LeadEvidence';
import { RecoveryHelp } from './guides/PageHelp';
import {
  leadPageSize,
  leadReviewFor,
  leadVisit,
  LeadAccessLost,
  LeadConflict,
  loadLeads,
  sameBasis,
  saveLeadReview,
  updateLeadReviews,
  type LeadAttempt,
  type LeadReader,
  type LeadResult,
  type LeadReviewChange,
  type LeadScope,
  type LeadSelection,
  type LeadVisit,
} from './leadTimeClient';
import './purchaseOrders.css';
import './leadTimes.css';

type Props = {
  active: boolean;
  session: InventorySession;
  initialSearch?: string;
  initialKind?: LeadScope;
};

const areas: Record<LeadScope, string> = {
  buy: 'Purchased parts',
  make: 'Builds',
  history: 'pc/MRP history',
};

function Method({ scope }: { scope: LeadScope }) {
  if (scope === 'history')
    return (
      <p className="lead-intro">
        Reference only. These PO dates can show time to the last receipt. The snapshot cannot
        establish first availability, inspection clearance or a blanket release date. These lines
        never add another sample.
      </p>
    );
  return (
    <div className="lead-intro">
      <p>
        {scope === 'buy'
          ? 'From verified PO issue or individual blanket release to full usable stock, in calendar days.'
          : 'From release to completion in plant calendar days. Required dates and job times use Central time (CT). Only approved completions count.'}
      </p>
      <details>
        <summary>How Lead Times calculates an estimate</summary>
        {scope === 'buy' ? (
          <>
            <p>
              Each issued line counts once, grouped by supplier, part, ship-to destination, stock
              unit and lot size. Split receipts stay together. A hold becomes usable only on
              acceptance. Corrections reduce the original count. A return stays closed on the PO and
              leaves a shortage of usable stock.
            </p>
            <p>
              Time from opening includes the draft and approval period. The suggestion starts at
              issue and includes any delay between full arrival and final clearance.
            </p>
            <p>
              Arrival scores compare full physical receipt with the first promise and the promise in
              effect at receipt. Rescheduling another line cannot change a completed delivery. A
              split uses its last promised date. A missing promise is unscored. An open line is
              overdue after its current promise or, if missing, its requested date.
            </p>
          </>
        ) : (
          <>
            <p>
              Jobs are grouped by part, revision, unit and released lot size. A build is on time
              when it finishes by the end of its required date. The first individual unit is
              unknown.
            </p>
            <p>
              Elapsed time includes waiting. Active time counts overlapping work once. Employee
              labor adds each person's time. Two people working together for an hour produce one
              active hour and two labor hours. Open jobs show totals at the last update. Missing
              times stay unavailable.
            </p>
          </>
        )}
        <p>
          The oldest completion date gets weight 1. Each newer date adds 1. Ties share a weight.
          Multiply each time by its weight, divide the sum by total weight and round up to a whole
          day. A same-day completion counts as zero.
        </p>
        <p>
          With five or more completed samples, the estimate limits extreme times to the median plus
          or minus three median absolute deviations, with a minimum margin of two days. Bounds round
          outward and stop at zero. Compare the raw weighted result with the limited result before
          publishing.
        </p>
        <p>
          Search finds groups. Reviewing one shows its full history, including open and excluded
          lines. Only a Lead Times supervisor can publish or withdraw a value for scenarios.
          Inventory, MRP and printing keep their existing lead times.
        </p>
      </details>
    </div>
  );
}

type ReviewState = {
  attempt?: LeadAttempt;
  remember: (decision: Pick<LeadAttempt, 'group' | 'reason' | 'action' | 'conflict'>) => void;
};
type ReviewProps = {
  active: boolean;
  reader: LeadReader;
  group: LeadGroup;
  review: ReviewState;
  supervise: boolean;
  saved: (decision: LeadDecision) => void;
  denied: (message: string) => void;
};

export function LeadReviewPanel({
  active,
  reader,
  group: current,
  review,
  supervise,
  saved,
  denied,
}: ReviewProps) {
  const [draft, setDraft] = useState('');
  const reasonHint = useId();
  const [sending, setSending] = useState(false);
  const attempt = supervise ? review.attempt : undefined;
  const confirm = useSessionWork('lead-times', supervise && !attempt && draft ? 'draft' : null);
  const group = attempt?.group ?? current;
  const reason = attempt?.reason ?? draft;
  const retry = attempt?.action;
  const conflict = attempt?.conflict;
  const interrupt = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (active) return () => interrupt.current?.();
  }, [active]);
  const { latest, basis, estimate } = group;
  const historyChanged =
    current.evidence !== group.evidence || current.latest?.revision !== latest?.revision;
  const published = latest?.action === 'publish';
  const here = published && sameBasis(latest.basis, basis);
  const publish =
    estimate.days != null &&
    estimate.days <= 3650 &&
    (!published || latest.evidence !== group.evidence);
  const locked = !active || !supervise || sending || !reason.trim() || !!conflict;

  async function save(action: LeadReview['action']) {
    if (interrupt.current || locked || (retry && retry !== action)) return;
    const pending = new AbortController();
    // Record before dispatch so even navigation during the request preserves
    // the original command. Only a deliberate retry may submit it again.
    review.remember({ group, action, reason });
    interrupt.current = () => {
      pending.abort();
      interrupt.current = null;
      setSending(false);
    };
    setSending(true);
    try {
      const receipt = await saveLeadReview(reader, group, action, reason, pending.signal);
      if (!pending.signal.aborted) {
        confirm?.('lead-times');
        saved(receipt);
      }
    } catch (error) {
      if (pending.signal.aborted) return;
      if (error instanceof LeadAccessLost) denied(error.message);
      else if (error instanceof LeadConflict)
        review.remember({ group, action, reason, conflict: error.message });
    } finally {
      if (!pending.signal.aborted) {
        interrupt.current = null;
        setSending(false);
      }
    }
  }

  return (
    <section className="lead-review" aria-label="Scenario review">
      <h3>Scenario review</h3>
      <p>
        {attempt ? (
          <LeadAttemptLabel attempt={attempt} />
        ) : published ? (
          'Published by ' +
          latest.reviewer +
          ' on ' +
          displayDate(latest.changed_at) +
          '. ' +
          latest.reason
        ) : (
          'No published scenario value.'
        )}
      </p>
      {historyChanged && !conflict && (
        <p className="po-caution">
          The history changed after this request. Check the latest evidence before retrying.
        </p>
      )}
      <p>
        One scenario value applies across{' '}
        {basis.kind === 'buy'
          ? 'all lots and destinations for this supplier and part'
          : 'all revisions and lots for this part'}
        . Inventory and MRP remain unchanged.
      </p>
      {!supervise ? (
        <small>A Lead Times supervisor can publish or withdraw a value.</small>
      ) : publish || here ? (
        <>
          {!retry && published && publish && (
            <p className="po-caution">
              Publishing will replace the {latest.days}-day scenario value for this{' '}
              {basis.kind === 'buy' ? 'supplier and part' : 'part'}.
            </p>
          )}
          <p id={reasonHint}>
            {retry
              ? 'The original reason stays with this request.'
              : 'Enter a reason to enable the decision. It will appear in the review history.'}
          </p>
          <div className="lead-controls">
            <label>
              Review reason
              <input
                type="text"
                maxLength={256}
                required
                aria-describedby={reasonHint}
                value={reason}
                readOnly={sending || !!retry || !!conflict}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            {publish && !conflict && retry !== 'withdraw' && (
              <button
                type="button"
                className="settings-button"
                disabled={locked}
                onClick={() => void save('publish')}
              >
                {retry === 'publish' && !sending
                  ? 'Retry publication'
                  : 'Publish ' +
                    estimate.days +
                    (estimate.days === 1 ? ' day' : ' days') +
                    ' for scenarios'}
              </button>
            )}
            {here && !conflict && retry !== 'publish' && (
              <button
                type="button"
                className="settings-button"
                disabled={locked}
                onClick={() => void save('withdraw')}
              >
                {retry === 'withdraw' && !sending ? 'Retry withdrawal' : 'Withdraw scenario value'}
              </button>
            )}
          </div>
          {sending && <p role="status">Saving the review…</p>}
          {conflict && <p role="alert">{conflict}</p>}
          {retry && !sending && !conflict && (
            <p role="alert">
              The review is unconfirmed. Refresh to check the history or retry the same decision
              with the original evidence and reason.
            </p>
          )}
        </>
      ) : (
        <small>
          {estimate.days != null && estimate.days > 3650
            ? 'The estimate exceeds the 3,650-day scenario limit.'
            : 'A completed sample is required to publish.'}
        </small>
      )}
    </section>
  );
}

type ResultsProps = {
  active: boolean;
  reader: LeadReader;
  selection: LeadSelection;
  review: ReviewState;
  supervise: boolean;
  open: (basis: LeadBasis) => void;
  move: (offset: number) => void;
  saved: (decision: LeadDecision) => void;
};

function Results({
  active,
  reader,
  selection,
  review,
  supervise,
  open,
  move,
  saved,
}: ResultsProps) {
  const { scope, basis, search, offset } = selection;
  const [loaded, setLoaded] = useState<{ data: LeadResult; generation: string; policy: string }>();
  const [problem, setProblem] = useState('');
  useLayoutEffect(() => {
    if (!active || loaded || problem) return;
    const request = new AbortController();
    void loadLeads(reader, { scope, basis, search, offset }, request.signal).then(
      (data) => {
        if (!request.signal.aborted)
          setLoaded({ data, generation: reader.generation, policy: reader.policy });
      },
      (error) => {
        if (!request.signal.aborted)
          setProblem(
            error instanceof LeadAccessLost || error instanceof LeadConflict
              ? error.message
              : 'Could not load lead times. Check the service and try Refresh.',
          );
      },
    );
    return () => request.abort();
  }, [active, loaded, problem, reader, scope, basis, search, offset]);
  if (problem) return <p role="alert">{problem}</p>;
  if (!loaded) return <p role="status">Reading history…</p>;
  const { data } = loaded;
  const inventoryChanged =
    reader.generation !== loaded.generation || reader.policy !== loaded.policy;
  const report = 'report' in data ? data.report : null;
  const history = 'history' in data ? data.history : null;
  const group = basis && report?.groups[0];
  const reviewed = group ?? review.attempt?.group;
  if (basis && !reviewed)
    return <p role="status">This group is no longer available. Return to the list and refresh.</p>;
  const total = group
    ? group.estimate.samples + group.estimate.excluded
    : (report?.total ?? history?.total ?? 0);
  const count = group
    ? report!.observations.length
    : (report?.groups.length ?? history?.lines.length ?? 0);
  const asOf = history?.as_of ?? report?.as_of;
  const label = basis ? 'observation' : history ? 'source line' : 'group';
  return (
    <>
      {group && 'configured' in data && (
        <LeadSummary group={group} configured={inventoryChanged ? null : data.configured} />
      )}
      {group && inventoryChanged && (
        <p role="status" className="po-caution">
          Inventory changed since this review opened. Refresh to compare the current lead time.
          {!review.attempt && ' Refresh clears the review form.'}
        </p>
      )}
      {history && <SourceHistory history={history} />}
      {history && <RecoveryHelp topic="trouble-lead-times" />}
      {report && !basis && <LeadGroups report={report} filtered={!!search} open={open} />}
      {report && group && count > 0 && <LeadRows report={report} />}
      {basis && !group && (
        <p role="status">
          The group no longer appears in the current history. Check the original review below.
        </p>
      )}
      {(total > 0 || offset > 0) && (
        <div className="po-row lead-pages">
          <small role="status">
            {count === 1 && total === 1
              ? '1 ' + label
              : (count ? offset + 1 + '–' + (offset + count) + ' of ' + total : 'No further') +
                ' ' +
                label +
                's'}
            {asOf && ' · As of ' + displayDate(asOf)}
          </small>
          {(offset > 0 || total > leadPageSize) && (
            <div className="po-actions">
              <button
                type="button"
                className="settings-button"
                disabled={!offset}
                onClick={() => move(Math.max(0, offset - leadPageSize))}
              >
                Previous
              </button>
              <button
                type="button"
                className="settings-button"
                disabled={!count || offset + count >= total}
                onClick={() => move(offset + leadPageSize)}
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}
      {reviewed && report && (
        <>
          <LeadReviewPanel
            active={active}
            reader={reader}
            group={reviewed}
            review={review}
            supervise={supervise}
            saved={saved}
            denied={setProblem}
          />
          <ReviewHistory reviews={report.reviews} />
        </>
      )}
    </>
  );
}

type SessionProps = {
  active: boolean;
  reader: LeadReader;
  supervise: boolean;
  canReadJobs: boolean;
  visit: LeadVisit;
};

// The employee and grants own outstanding commands. A linked part owns just
// the current view, so replacing that view cannot destroy another group's retry.
function ReviewSession({ reader, ...props }: SessionProps) {
  const [reviews, update] = useReducer(updateLeadReviews, []);
  useSessionWork('lead-times', 'pending', reviews.filter((review) => !review.conflict).length);
  const sessionReader = useMemo(
    () => ({
      ...reader,
      onAccessLost: () => {
        update({ type: 'denied' });
        reader.onAccessLost();
      },
    }),
    [reader],
  );
  return (
    <Workspace
      key={JSON.stringify(props.visit)}
      {...props}
      reader={sessionReader}
      reviews={reviews}
      update={update}
    />
  );
}

function Workspace({
  active,
  reader,
  supervise,
  canReadJobs,
  visit,
  reviews,
  update,
}: SessionProps & { reviews: LeadAttempt[]; update: Dispatch<LeadReviewChange> }) {
  const restored = leadReviewFor(reviews, visit);
  const [scope, setScope] = useState<LeadScope>(restored?.group.basis.kind ?? visit.initialKind);
  const [search, setSearch] = useState(restored?.search ?? visit.initialSearch);
  const [basis, select] = useState<LeadBasis | undefined>(restored?.group.basis);
  const [page, setPage] = useState(restored?.page ?? 0);
  const [detailPage, setDetailPage] = useState(restored?.detailPage ?? 0);
  const [epoch, setEpoch] = useState(0);
  const [notice, setNotice] = useState('');
  const backButton = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const moveFocus = useRef(false);
  useLayoutEffect(() => {
    if (active && moveFocus.current) (basis ? backButton : searchBox).current?.focus();
    moveFocus.current = false;
  }, [active, basis]);
  const filter = useBuyerFilter(search);
  const selection = { scope, basis, offset: basis ? detailPage : page, search: filter };
  const unavailable = scope === 'make' && !canReadJobs;
  const attempt = basis ? leadReviewFor(reviews, visit, basis) : undefined;
  const review: ReviewState = {
    attempt,
    remember: (decision) =>
      update({
        type: 'remember',
        attempt: { visit, search, page, detailPage, ...attempt, ...decision },
      }),
  };
  function refresh(decision?: LeadDecision) {
    // A read alone cannot settle a lost reply. A rejected review, on the
    // other hand, may be replaced after explicitly refreshing its evidence.
    if (decision) update({ type: 'remove', basis: decision.basis });
    else if (attempt?.conflict) update({ type: 'remove', basis: attempt.group.basis });
    setNotice(
      !decision
        ? ''
        : decision.action === 'publish'
          ? 'Scenario value published. Inventory and MRP are unchanged.'
          : 'Scenario value withdrawn. Inventory and MRP are unchanged.',
    );
    setEpoch((value) => value + 1);
  }
  function open(group?: LeadBasis, focus = true) {
    moveFocus.current = focus;
    setNotice('');
    setDetailPage(0);
    select(group);
  }
  function resume(item: LeadAttempt) {
    moveFocus.current = true;
    setNotice('');
    setScope(item.group.basis.kind);
    setSearch(item.search);
    setPage(item.page);
    setDetailPage(item.detailPage);
    select(item.group.basis);
  }
  return (
    <section className="po-workspace lead-times" aria-label="Lead Times" hidden={!active}>
      <PageHeader
        icon={Clock3}
        title="Lead Times"
        actions={
          <button type="button" className="settings-button" onClick={() => refresh()}>
            <RefreshCw aria-hidden="true" size={15} /> Refresh
          </button>
        }
      />
      <nav className="po-tabs" aria-label="Lead time sources">
        {(Object.keys(areas) as LeadScope[]).map((key) => (
          <button
            type="button"
            aria-current={scope === key ? 'page' : undefined}
            key={key}
            onClick={() => {
              open(undefined, false);
              setPage(0);
              setSearch('');
              setScope(key);
            }}
          >
            {areas[key]}
          </button>
        ))}
      </nav>
      <div className="po-scroll lead-body">
        <div className="po-panel">
          <ReviewsToCheck reviews={reviews.filter((item) => item !== attempt)} open={resume} />
          {basis ? (
            <button
              ref={backButton}
              type="button"
              className="po-link lead-back"
              onClick={() => open()}
            >
              <ArrowLeft aria-hidden="true" size={15} /> Back to {areas[scope].toLowerCase()}
            </button>
          ) : (
            !unavailable && (
              <div className="lead-search">
                <label className="po-search">
                  <Search size={16} aria-hidden="true" />
                  <input
                    type="search"
                    ref={searchBox}
                    aria-label="Search lead times"
                    value={search}
                    maxLength={256}
                    placeholder={
                      scope === 'make' ? 'Part, revision or job' : 'Part, supplier or PO'
                    }
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setPage(0);
                    }}
                  />
                </label>
                {search && (
                  <button
                    className="po-link"
                    type="button"
                    aria-label="Clear lead time search"
                    onClick={() => {
                      setSearch('');
                      setPage(0);
                      searchBox.current?.focus();
                    }}
                  >
                    Clear search
                  </button>
                )}
              </div>
            )
          )}
          <Method scope={scope} />
          {notice && (
            <p role="status" className="lead-notice">
              {notice}
            </p>
          )}
          {unavailable ? (
            <p role="status">
              Build history requires supervisor access to My Work. Purchasing history remains
              available.
            </p>
          ) : filter !== search.trim() ? (
            <p role="status">Finding matches…</p>
          ) : (
            <Results
              key={JSON.stringify([
                selection,
                epoch,
                basis ? null : [reader.generation, reader.policy],
              ])}
              active={active}
              reader={reader}
              selection={selection}
              review={review}
              supervise={supervise}
              open={open}
              move={basis ? setDetailPage : setPage}
              saved={refresh}
            />
          )}
        </div>
      </div>
    </section>
  );
}

export default function LeadTimes({
  active,
  session,
  initialSearch = '',
  initialKind = 'buy',
}: Props) {
  const source = useSyncExternalStore(session.subscribe, session.getSource, session.getSource);
  const access = useContext(UserAccessContext);
  const instance = source?.context.instance_id;
  const actor = source?.context.actor_sid;
  const generation = source?.generation_id;
  const policy = source?.policy_revision;
  const reader = useMemo(
    () =>
      instance && actor && generation && policy
        ? {
            context: { instance_id: instance, actor_sid: actor },
            generation,
            policy,
            onAccessLost: session.refreshAccess,
          }
        : null,
    [instance, actor, generation, policy, session],
  );
  const signedIn =
    source &&
    reader &&
    access &&
    sameContext(source.context, access.context) &&
    source.role === access.role;
  const systems = access?.systems;
  const supervise = systems?.supervised.includes('lead-times') ?? false;
  const canReadJobs =
    !!systems?.enabled.includes('dispatch') && systems.supervised.includes('dispatch');
  const destination =
    signedIn &&
    systems?.enabled.includes('lead-times') &&
    hasPermission(source, access, 'purchasing')
      ? {
          authority: JSON.stringify([instance, actor, access.role, supervise, canReadJobs]),
          initialKind,
          initialSearch,
        }
      : null;
  const [previous, setPrevious] = useState<LeadVisit | null>(() => (active ? destination : null));
  const visit = leadVisit(previous, destination, active);
  if (visit !== previous) setPrevious(visit);
  if (!reader || !visit)
    return active ? (
      <p role="status" className="p-6 text-steel">
        {signedIn
          ? 'Lead Times and Purchasing access are required.'
          : 'Connect and sign in to review lead times.'}
      </p>
    ) : null;
  return (
    <ReviewSession
      key={visit.authority}
      active={active}
      reader={reader}
      supervise={supervise}
      canReadJobs={canReadJobs}
      visit={visit}
    />
  );
}
