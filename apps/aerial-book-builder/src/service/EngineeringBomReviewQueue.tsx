import { DeclineEcn } from './DeclineEcn';
import { useCurrentShortcut } from './workspaceShortcuts';
import { WorkspaceVisitContext } from './workspaceVisit';
import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useSessionWork } from './sessionWork';
import { ArrowUpRight, ClipboardList, RefreshCw, Search } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { sidecarCall } from '../hooks/useSidecar';
import type { BomSearchOwner } from './bomPartSearch';
import {
  BomCatalogUnavailable,
  readBomWorkspace,
  WorkspaceAccessChanged,
} from './engineeringWorkspaceClient';
import { BomDirectRelease } from './BomDirectRelease';
import { EngineeringReleaseFile } from './EngineeringReleaseFile';
import { BomProposalComparison } from './BomProposalComparison';
import { revisionName } from './bomRevisionLabel';
import { UserAccessContext, hasPermission } from './userAccess';
import { PartEcnReview } from './PartEcnReview';
import { EcnCorrections, ReturnBomEcn } from './EcnCorrections';
import { EcnPlanningCapture } from './EcnPlanningCapture';
import { EcnWaiting, EcnDependencies } from './EcnWaiting';
import { AssemblyCopyEcn } from './AssemblyCopyReview';
import type {
  EcnQueueItem,
  ReadEcnQueue,
  EcnQueuePage,
  ReviewQueueDetail,
  ReviewQueueEntry,
} from './generated/types.gen';
import { EcnBatchReview } from './EcnBatchReview';
import {
  maxApprovals,
  canSelectEcn,
  ecnKind,
  selectionProblem,
  type BatchAuthority,
} from './ecnBatch';
import './bomReviewQueue.css';

type Stage = NonNullable<ReadEcnQueue['stage']>;
type Kind = 'all' | EcnQueueItem['kind'];
type Focus = { part: string; id: number; sourceRevision?: string; proposalId?: string };
type Props = {
  owner: BomSearchOwner;
  active?: boolean;
  focus?: Focus;
  partFocus?: { part?: string; proposalId?: string };
  onOpenPart: (part: string, warnings?: string[]) => void;
  onOpen: (part: string) => void;
  onAccessLost: () => void;
  onChanged: () => void;
};
const pageSize = 80;
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : 'The proposed changes could not be loaded.';
const when = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const identity = (r: EcnQueueItem) =>
  JSON.stringify(
    r.status === 'preliminary'
      ? [r.status, r.part_number, r.source_revision, r.revision]
      : r.kind === 'copy'
        ? [r.kind, r.proposal_id, r.copy_submission_id]
        : [r.kind, r.proposal_id],
  );
function bomRow(entry: ReviewQueueEntry): EcnQueueItem {
  return {
    ...entry,
    kind: 'bom',
    part_number: entry.parent_part_number,
    proposal_id: entry.submission_id,
  };
}

type QueueFilters = Required<Pick<ReadEcnQueue, 'stage' | 'kind' | 'order' | 'query'>>;
async function queueSlice(
  authority: BatchAuthority,
  filters: QueueFilters,
  offset: number,
  limit: number,
  signal: AbortSignal,
): Promise<{ data: EcnQueuePage; isLegacy: boolean }> {
  const { stage, kind, query, order } = filters;
  const original = { action: 'ecn_queue' as const, stage, kind, query, offset, limit };
  try {
    if (stage !== 'verified' && stage !== 'declined') {
      try {
        return {
          data: await readBomWorkspace(
            authority,
            { ...original, order, include_dependencies: stage === 'submitted' },
            signal,
          ),
          isLegacy: false,
        };
      } catch (e) {
        if (!(e instanceof BomCatalogUnavailable)) throw e;
      }
    }
    return { data: await readBomWorkspace(authority, original, signal), isLegacy: false };
  } catch (e) {
    if (!(e instanceof BomCatalogUnavailable)) throw e;
    if (stage === 'verified' || stage === 'declined' || kind === 'part' || kind === 'copy')
      return {
        data: {
          action: 'ecn_queue',
          rows: [],
          total: 0,
          submitted_count: 0,
          approved_count: 0,
          verified_count: 0,
        },
        isLegacy: true,
      };
    const old = await readBomWorkspace(
      authority,
      { action: 'review_queue', stage, query, offset, limit },
      signal,
    );
    return {
      data: { ...old, action: 'ecn_queue', rows: old.rows.map(bomRow), verified_count: 0 },
      isLegacy: true,
    };
  }
}

// Never stitch a later page to a prefix from a different snapshot.
async function loadQueue(
  authority: BatchAuthority,
  filters: QueueFilters,
  count: number,
  signal: AbortSignal,
  previous?: EcnQueuePage,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const prefix =
      attempt === 0 && previous?.activity && previous.rows.length < count ? previous : undefined;
    const items = [...(prefix?.rows ?? [])];
    let marker = prefix?.activity;
    while (items.length < count) {
      const page = await queueSlice(
        authority,
        filters,
        items.length,
        Math.min(count - items.length, 200),
        signal,
      );
      const { data } = page;
      if (items.length && marker !== data.activity) break;
      marker = data.activity;
      items.push(...data.rows);
      if (!data.rows.length || items.length >= data.total || items.length >= count) {
        const entries = new Map(items.map((r) => [identity(r), r]));
        return { ...page, data: { ...data, rows: [...entries.values()] } };
      }
    }
  }
  throw new Error('The queue changed while loading. Refresh to review the latest proposals.');
}

function PracticeHandoff() {
  const [available, setAvailable] = useState(false),
    [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void sidecarCall<{ available: boolean }>('service.engineering.practice-available', {})
      .then((r) => {
        if (live) setAvailable(r.available);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return (
    <section className="brq-empty">
      <h2>Open ECNs in UTEM-Practice</h2>
      <p>
        This service does not have the review queue. Open Companion – UTEM-Practice on your laptop.
      </p>
      {available && (
        <button
          className="workspace-primary"
          disabled={opening}
          onClick={async () => {
            setOpening(true);
            setError('');
            try {
              await sidecarCall('service.engineering.open-practice', {});
            } catch {
              setError('Open the UTEM-Practice desktop shortcut.');
            } finally {
              setOpening(false);
            }
          }}
        >
          Open UTEM-Practice
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export default function EngineeringBomReviewQueue(props: Props) {
  return (
    <ReviewWorkspace
      key={JSON.stringify([
        props.owner.context,
        props.focus?.part,
        props.focus?.sourceRevision,
        props.focus?.id,
        props.partFocus?.part,
        props.partFocus?.proposalId,
      ])}
      {...props}
    />
  );
}

function ReviewWorkspace({
  owner,
  active = true,
  focus,
  partFocus,
  onOpen,
  onOpenPart,
  onAccessLost,
  onChanged,
}: Props) {
  const authority = useMemo(
    () => ({ context: owner.context, onAccessLost }),
    [owner.context, onAccessLost],
  );
  const access = useContext(UserAccessContext);
  const allowed = hasPermission(owner, access, 'release_boms');
  const [stage, setStage] = useState<Stage>('submitted'),
    [query, setQuery] = useState(focus?.part ?? partFocus?.part ?? '');
  const [kind, setKind] = useState<Kind>('all');
  const jump = useContext(WorkspaceVisitContext)?.ecnStage;
  const [usedJump, setUsedJump] = useState<number>();
  useCurrentShortcut(active, {
    page: 'ecns',
    queue: allowed
      ? stage === 'submitted'
        ? 'ecn_review'
        : stage === 'approved'
          ? 'ecn_send'
          : undefined
      : undefined,
  });
  const [order, setOrder] = useState<NonNullable<ReadEcnQueue['order']>>('actionable');
  const [legacy, setLegacy] = useState(false);
  const [selected, setSelected] = useState<string | undefined>(
      partFocus?.proposalId ? JSON.stringify(['part', partFocus.proposalId]) : undefined,
    ),
    [offset, setOffset] = useState(0),
    [epoch, setEpoch] = useState(0);
  const [list, setList] = useState<{ key: string; data: EcnQueuePage } | null>(null);
  const [detail, setDetail] = useState<{
    key: string;
    data: ReviewQueueDetail;
    activity?: EcnQueuePage['activity'];
  } | null>(null);
  const [failure, setFailure] = useState<{
    key: string;
    message: string;
    unsupported: boolean;
  } | null>(null);
  const [detailFailure, setDetailFailure] = useState<{ key: string; message: string } | null>(null);
  const [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  useSessionWork('ecns', busy ? 'pending' : null);
  const listKey = JSON.stringify([stage, kind, query.trim(), epoch, order]);
  const page = list?.key === listKey ? list.data : undefined;
  const rows = page?.rows;
  const [link, setLink] = useState(focus);
  const [linked, setLinked] = useState<EcnQueueItem>();
  const [linkError, setLinkError] = useState('');
  useEffect(() => {
    if (!active || !partFocus?.part || !partFocus.proposalId) return;
    const controller = new AbortController();
    void readBomWorkspace(
      authority,
      { action: 'part_detail', part_number: partFocus.part, proposal_id: partFocus.proposalId },
      controller.signal,
    )
      .then(({ draft }) => {
        if (
          !controller.signal.aborted &&
          draft &&
          draft.proposal_id === partFocus.proposalId &&
          draft.part_number === partFocus.part &&
          (draft.status === 'submitted' ||
            draft.status === 'approved' ||
            draft.status === 'verified' ||
            draft.status === 'declined')
        )
          setStage(draft.status);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setLinkError(errorText(e));
      });
    return () => controller.abort();
  }, [active, authority, partFocus?.part, partFocus?.proposalId]);
  useEffect(() => {
    if (!active || !link || link.sourceRevision === undefined) return;
    const controller = new AbortController();
    const target = {
      parent_part_number: link.part,
      revision: link.id,
      source_revision: link.sourceRevision,
    };
    void readBomWorkspace(
      authority,
      {
        action: 'review_detail',
        ...target,
      },
      controller.signal,
    )
      .then(({ entry }) => {
        if (!controller.signal.aborted) {
          if (link.proposalId && link.proposalId !== entry.submission_id) {
            throw new Error('The blocking proposal changed. Refresh the parent ECN.');
          }
          setLinked(bomRow(entry));
          setStage(entry.status);
          setLinkError('');
        }
      })
      .catch(async (e) => {
        if (controller.signal.aborted || e instanceof WorkspaceAccessChanged) return;
        // Closed decisions are history. Resolve only the linked revision and submission.
        try {
          const released = await readBomWorkspace(
            authority,
            { action: 'ecn_queue', kind: 'bom', stage: 'verified', bom_target: target },
            controller.signal,
          );
          const history =
            !released.rows.length && released.supports_decline
              ? await readBomWorkspace(
                  authority,
                  { action: 'ecn_queue', kind: 'bom', stage: 'declined', bom_target: target },
                  controller.signal,
                )
              : released;
          const item = history.rows.find(
            (row) =>
              row.kind === 'bom' &&
              (row.status === 'verified' || row.status === 'declined') &&
              (!link.proposalId || row.proposal_id === link.proposalId) &&
              row.part_number === link.part &&
              row.revision === link.id &&
              row.source_revision === link.sourceRevision,
          );
          if (!item) throw e;
          if (!controller.signal.aborted) {
            setLinked(item);
            setStage(item.status === 'declined' ? 'declined' : 'verified');
            setLinkError('');
          }
        } catch (failure) {
          if (!controller.signal.aborted) setLinkError(errorText(failure));
        }
      });
    return () => controller.abort();
  }, [active, authority, link, epoch]);
  const chosen =
    rows?.find((r) => identity(r) === selected) ??
    (link
      ? (rows?.find(
          (r) =>
            r.kind === 'bom' &&
            (!link.proposalId || r.proposal_id === link.proposalId) &&
            r.part_number === link.part &&
            r.revision === link.id &&
            (link.sourceRevision === undefined || link.sourceRevision === r.source_revision),
        ) ?? (linked?.status === stage ? linked : undefined))
      : selected
        ? undefined
        : rows?.[0]);
  const detailKey = chosen
    ? JSON.stringify([listKey, identity(chosen), chosen.status, chosen.proposal_id])
    : '';
  const proposal = detail?.key === detailKey ? detail.data : undefined;
  // A decline on an earlier revision changes the required review without changing
  // this proposal's identity. Keep the selected row and any unfinished review notes.
  const reviewActivity =
    chosen?.kind === 'bom' && chosen.status === 'submitted' ? page?.activity : undefined;
  const waitingForReview = !!proposal && detail?.activity !== reviewActivity;
  const listError = failure?.key === listKey ? failure : undefined;
  const detailError = detailFailure?.key === detailKey ? detailFailure.message : '';
  const listEnd = useRef<HTMLDivElement>(null);
  const listScroll = useRef<HTMLDivElement>(null);
  const parent =
      chosen?.kind === 'bom' && (chosen.status === 'submitted' || chosen.status === 'approved')
        ? chosen.part_number
        : undefined,
    series = chosen?.source_revision,
    version = chosen?.revision;
  const [selection, setSelection] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const [reviewing, setReviewing] = useState<EcnQueueItem[]>();
  const [stale, setStale] = useState('');
  const selectable =
    allowed && !legacy && stage === 'submitted' && !!page?.supports_batch && !listError;
  const candidates = selectable ? (rows ?? []).filter(canSelectEcn) : [];
  const checkedIds = selection.key === listKey ? selection.ids : [];
  const selectedRows = candidates.filter((r) => checkedIds.includes(identity(r)));
  const problem = selectionProblem(selectedRows);
  function check(items: EcnQueueItem[]) {
    setSelection({ key: listKey, ids: items.map(identity) });
  }
  const currentPage = useEffectEvent(() => page);
  const acceptPage = useEffectEvent(
    (data: EcnQueuePage, oldPage: EcnQueuePage | undefined, isLegacy: boolean) => {
      if (oldPage && oldPage !== page) return;
      // Only a confirmed page or an unchanged activity marker can release the hold.
      // Reselecting a stage or typing whitespace can leave the same page on screen.
      setStale('');
      setFailure(null);
      setLegacy(isLegacy);
      if (stage === 'submitted' && oldPage) {
        const fresh = new Set(data.rows.filter(canSelectEcn).map(identity));
        const keep = selectedRows.filter((r) => fresh.has(identity(r)));
        const gone =
          chosen?.status === 'submitted' &&
          !data.rows.some((r) => identity(r) === identity(chosen)) &&
          (oldPage.rows.includes(chosen) || data.rows.length === data.total);
        if (gone || keep.length < selectedRows.length || (!data.supports_batch && reviewing)) {
          check(keep);
          setReviewing(undefined);
          if (gone) {
            setLink(undefined);
            setLinked(undefined);
            setSelected(identity(chosen));
          }
          setNotice(
            (gone ? chosen.part_number : 'A selected ECN') +
              ' is no longer awaiting approval in this list. Review the remaining proposals.',
          );
        }
      }
      setList({ key: listKey, data });
    },
  );
  const filters = useMemo(
    () => ({ stage, kind, query: query.trim(), order }),
    [stage, kind, query, order],
  );
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        const old = currentPage();
        void loadQueue(authority, filters, offset + pageSize, controller.signal, old)
          .then(({ data, isLegacy }) => {
            if (!controller.signal.aborted) acceptPage(data, old, isLegacy);
          })
          .catch((e) => {
            if (!controller.signal.aborted)
              setFailure({
                key: listKey,
                message: errorText(e),
                unsupported: e instanceof BomCatalogUnavailable,
              });
          });
      },
      offset || !filters.query ? 0 : 100,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [active, authority, filters, listKey, offset]);
  useEffect(() => {
    if (
      !active ||
      busy ||
      stage !== 'submitted' ||
      !page ||
      listError ||
      (offset >= page.rows.length && offset > 0 && page.total > page.rows.length)
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined,
      running = false;
    async function checkQueue() {
      if (signal.aborted || running || document.hidden || !page) return;
      running = true;
      window.clearTimeout(timer);
      try {
        if (page.activity) {
          const marker = await readBomWorkspace(authority, { action: 'ecn_activity' }, signal);
          if (signal.aborted) return;
          if (marker.activity === page.activity) {
            setStale('');
            return;
          }
          // The saved proposals may have changed even before the replacement page arrives.
          setStale('The queue changed. Rechecking the latest ECNs…');
        }
        const { data, isLegacy } = await loadQueue(
          authority,
          filters,
          Math.max(pageSize, page.rows.length),
          signal,
        );
        if (!signal.aborted) acceptPage(data, page, isLegacy);
      } catch (e) {
        if (!signal.aborted && !(e instanceof WorkspaceAccessChanged)) {
          setStale('Live updates paused. Refresh the queue before approving changes.');
          setReviewing(undefined);
        }
      } finally {
        running = false;
        if (!signal.aborted) schedule();
      }
    }
    function schedule() {
      timer = window.setTimeout(() => void checkQueue(), page?.activity ? 2000 : 10000);
    }
    function resume() {
      if (!document.hidden) void checkQueue();
    }
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    schedule();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
    };
  }, [active, busy, stage, page, authority, filters, listError, offset]);
  useEffect(() => {
    if (!active || !listEnd.current || !page || page.rows.length >= page.total || listError || busy)
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setOffset(page.rows.length);
      },
      { root: listScroll.current },
    );
    observer.observe(listEnd.current);
    return () => observer.disconnect();
  }, [active, page, listError, busy]);
  useEffect(() => {
    if (!active || !parent || series === undefined || version === undefined) return;
    const controller = new AbortController();
    void readBomWorkspace(
      authority,
      {
        action: 'review_detail',
        parent_part_number: parent,
        source_revision: series,
        revision: version,
      },
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          if (
            data.entry.submission_id !== chosen?.proposal_id ||
            data.entry.parent_part_number !== parent ||
            data.entry.source_revision !== series ||
            data.entry.revision !== version ||
            data.entry.status !== stage
          )
            throw new Error(
              'This ECN has changed. Refresh the queue to review its current status.',
            );
          setDetail({ key: detailKey, data, activity: reviewActivity });
          setDetailFailure(null);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setDetailFailure({ key: detailKey, message: errorText(e) });
      });
    return () => controller.abort();
  }, [
    active,
    authority,
    detailKey,
    parent,
    series,
    version,
    chosen?.proposal_id,
    stage,
    reviewActivity,
  ]);
  useEffect(() => {
    const delivery = proposal?.routine_delivery;
    const entry = proposal?.entry;
    if (
      !active ||
      busy ||
      !entry?.release_due ||
      (delivery !== 'waiting' && delivery !== 'checking')
    )
      return;
    const controller = new AbortController();
    let timer: number;
    async function check() {
      if (!entry) return;
      try {
        const verified = await readBomWorkspace(
          authority,
          {
            action: 'ecn_queue',
            stage: 'verified',
            kind: 'bom',
            query: entry.parent_part_number,
            offset: 0,
            limit: pageSize,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (
          verified.rows.some(
            (row) =>
              row.status === 'verified' &&
              row.kind === 'bom' &&
              row.proposal_id === entry.submission_id &&
              row.part_number === entry.parent_part_number &&
              row.revision === entry.revision &&
              row.source_revision === entry.source_revision,
          )
        ) {
          setNotice(entry.parent_part_number + ' released and verified in pc/MRP.');
          setLink(undefined);
          setSelected(undefined);
          setOffset(0);
          setEpoch((n) => n + 1);
          return;
        }
        const current = await readBomWorkspace(
          authority,
          {
            action: 'review_detail',
            parent_part_number: entry.parent_part_number,
            source_revision: entry.source_revision,
            revision: entry.revision,
          },
          controller.signal,
        );
        if (
          !controller.signal.aborted &&
          current.entry.submission_id === entry.submission_id &&
          current.routine_delivery !== delivery
        ) {
          setDetail({ key: detailKey, data: current });
          return;
        }
      } catch {
        // Keep the last confirmed state while the service is unreachable.
      }
      if (!controller.signal.aborted) timer = window.setTimeout(check, 15000);
    }
    timer = window.setTimeout(check, 15000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [active, busy, authority, proposal, detailKey]);
  function refresh() {
    setReviewing(undefined);
    check([]);
    setOffset(0);
    setEpoch((n) => n + 1);
  }
  function selectStage(next: Stage) {
    check([]);
    setLink(undefined);
    setStage(next);
    setOffset(0);
    setSelected(undefined);
    setNotice('');
  }
  if (active && jump && jump.request !== usedJump) {
    setUsedJump(jump.request);
    setKind('all');
    setQuery('');
    selectStage(jump.stage);
  }
  function actionFinished(message: string) {
    setLink(undefined);
    setSelected(undefined);
    setNotice(message);
    refresh();
  }
  return (
    <section className="brq-page" aria-label="Engineering change notices">
      <PageHeader
        title="Engineering change notices (ECNs)"
        icon={ClipboardList}
        actions={
          <button className="settings-button" disabled={busy} onClick={refresh}>
            <RefreshCw aria-hidden size={15} /> Refresh queue
          </button>
        }
      />
      {notice && (
        <p role="status" className="brq-notice">
          {notice}
        </p>
      )}
      {listError?.unsupported ? (
        <PracticeHandoff />
      ) : (
        <>
          <div className="brq-filters">
            <div className="brq-stages" role="group" aria-label="Review status">
              {(
                [
                  ['submitted', 'Awaiting approval', page?.submitted_count],
                  [
                    'approved',
                    kind === 'copy' ? 'Approved in Companion' : 'Awaiting pc/MRP',
                    page?.approved_count,
                  ],
                  ['verified', 'Released', page?.verified_count],
                  ...(list?.data.supports_decline || stage === 'declined'
                    ? [['declined', 'Declined', page?.declined_count] as const]
                    : []),
                ] as const
              ).map(([name, label, count]) => (
                <button
                  key={name}
                  aria-pressed={stage === name}
                  disabled={busy}
                  onClick={() => selectStage(name)}
                >
                  {label} {count !== undefined && <span>{count}</span>}
                </button>
              ))}
            </div>
            <label className="brq-kind">
              Record type{' '}
              <select
                aria-label="ECN record type"
                value={kind}
                disabled={busy}
                onChange={(event) => {
                  setKind(event.target.value as Kind);
                  selectStage(stage);
                }}
              >
                <option value="all">All records</option>
                <option value="bom">BOMs</option>
                <option value="part">Parts</option>
                <option value="copy">Assembly copies</option>
              </select>
            </label>
            {stage !== 'verified' && stage !== 'declined' && !legacy && (
              <label className="brq-kind">
                Order
                <select
                  aria-label="ECN queue order"
                  disabled={busy}
                  value={order}
                  onChange={(e) => {
                    setOrder(e.target.value as NonNullable<ReadEcnQueue['order']>);
                    selectStage(stage);
                  }}
                >
                  <option value="actionable">Actionable first</option>
                  <option value="oldest">Longest wait</option>
                  <option value="newest">Shortest wait</option>
                </select>
              </label>
            )}
            <label className="brq-search">
              <Search size={15} aria-hidden />
              <input
                type="search"
                aria-label="Search proposed changes"
                placeholder="Find a proposal"
                value={query}
                disabled={busy}
                onChange={(e) => {
                  setLink(undefined);
                  setQuery(e.target.value);
                  check([]);
                  setOffset(0);
                  setSelected(undefined);
                }}
              />
            </label>
          </div>
          {stale && (
            <p className="brq-notice" role="alert">
              {stale}
            </p>
          )}
          {selectable && (
            <div className="brq-batch">
              <button
                className="settings-button"
                disabled={busy || !!stale || !candidates.length || candidates.length > maxApprovals}
                onClick={() => check(candidates)}
              >
                Select loaded
              </button>
              <button
                className="settings-button"
                disabled={busy || !selectedRows.length}
                onClick={() => check([])}
              >
                Clear selection
              </button>
              <span>
                {problem ||
                  (candidates.length > maxApprovals
                    ? 'Select up to 200 individual ECNs.'
                    : candidates.length + ' available to select')}
              </span>
              <button
                className="workspace-primary"
                disabled={busy || !!stale || !!problem || !selectedRows.length}
                onClick={() => setReviewing(selectedRows)}
              >
                Review selected ({selectedRows.length})
              </button>
            </div>
          )}
          {selectable && reviewing && (
            <EcnBatchReview
              activity={page?.activity ?? ''}
              refreshing={!!stale}
              rows={reviewing}
              authority={authority}
              assignTypes={hasPermission(owner, access, 'assign_part_types')}
              onBusy={setBusy}
              onClose={() => setReviewing(undefined)}
              onFinish={(message) => {
                actionFinished(message);
                onChanged();
              }}
            />
          )}
          {!!page?.waiting_count && (
            <p className="brq-notice">
              {page.waiting_count} waiting on components · Preliminary BOMs are listed separately
              from the approval count.
            </p>
          )}
          {legacy && (
            <p className="brq-notice">
              The shared service supports BOM approvals. Update it to see part ECNs and release
              history.
            </p>
          )}
          {listError && (
            <p role="alert">
              {listError.message}{' '}
              <button className="settings-button" onClick={refresh}>
                Retry
              </button>
            </p>
          )}
          <div className="brq-columns">
            <div className="brq-list" aria-label="Proposals" ref={listScroll}>
              {rows?.map((row) => (
                <div className="brq-choice" key={identity(row)}>
                  {selectable && canSelectEcn(row) && (
                    <label>
                      <input
                        type="checkbox"
                        aria-label={
                          'Select ' +
                          ecnKind(row) +
                          ' ' +
                          row.part_number +
                          ' ' +
                          revisionName(row.revision_label)
                        }
                        checked={checkedIds.includes(identity(row))}
                        disabled={
                          busy ||
                          !!stale ||
                          (!checkedIds.includes(identity(row)) &&
                            selectedRows.length >= maxApprovals)
                        }
                        onChange={(e) =>
                          check(
                            e.target.checked
                              ? [...selectedRows, row]
                              : selectedRows.filter((r) => r !== row),
                          )
                        }
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    className="brq-item"
                    disabled={busy}
                    aria-pressed={chosen === row}
                    onClick={() => {
                      setLink(undefined);
                      setSelected(identity(row));
                      setNotice('');
                    }}
                  >
                    <span className="brq-row-top">
                      <strong>{row.part_number}</strong>
                      <span>
                        {row.kind === 'bom'
                          ? 'BOM'
                          : row.kind === 'copy'
                            ? 'Assembly copy'
                            : 'Part'}{' '}
                        · {revisionName(row.revision_label)}
                      </span>
                    </span>
                    <span>{row.description}</span>
                    {row.kind === 'copy' && (
                      <small>
                        {row.serial_scope ? 'Serial ' + row.serial_scope : 'Reusable design'}
                        {row.status === 'verified' && ' · Released to pc/MRP practice'}
                        {row.status === 'approved' && ' · Approved in Companion'}
                      </small>
                    )}
                    {row.status === 'preliminary' ? (
                      <small>
                        Waiting on {row.dependencies?.map((d) => d.part_number).join(', ')}
                      </small>
                    ) : (
                      <small>
                        {row.submitted_by} · {when(row.submitted_at)}
                      </small>
                    )}
                    <EcnWaiting row={row} observedAt={page?.observed_at} />
                    {row.status === 'declined' && row.declined_at && (
                      <small>
                        Declined by {row.declined_by} · {when(row.declined_at)}
                      </small>
                    )}
                    {row.status === 'verified' && (
                      <small>
                        {row.planning_capture
                          ? 'First plan · ' + row.planning_capture.planning_as_of
                          : 'Awaiting matching planning capture'}
                      </small>
                    )}
                  </button>
                </div>
              ))}
              <div ref={listEnd} />
              {!rows?.length && !listError && (
                <p className="brq-empty" role="status">
                  {!page
                    ? 'Loading proposed changes…'
                    : query.trim()
                      ? 'No matching proposals.'
                      : stage === 'submitted'
                        ? 'No changes awaiting approval.'
                        : stage === 'approved'
                          ? kind === 'copy'
                            ? 'No approved assembly copies.'
                            : 'No approved changes awaiting pc/MRP.'
                          : stage === 'declined'
                            ? 'No declined ECNs.'
                            : 'No released ECNs.'}
                </p>
              )}
            </div>
            {linkError && !chosen && (
              <p role="alert">The linked proposal is no longer available for review. {linkError}</p>
            )}
            {chosen && (
              <article
                className="brq-detail"
                aria-label="Selected proposal"
                inert={!!stale || !!listError}
              >
                <div className="brq-reading" key={'reading:' + detailKey}>
                  <header className="brq-part">
                    <div>
                      <h2>{chosen.part_number}</h2>
                      <p>{chosen.description}</p>
                    </div>
                    {chosen.kind !== 'copy' && chosen.status !== 'declined' && (
                      <button
                        className="settings-button"
                        disabled={busy}
                        onClick={() =>
                          (chosen.kind === 'part' ? onOpenPart : onOpen)(chosen.part_number)
                        }
                      >
                        {chosen.kind === 'bom' ? 'Open BOM' : 'Open part'}{' '}
                        <ArrowUpRight size={14} aria-hidden />
                      </button>
                    )}
                  </header>
                  <EcnPlanningCapture row={chosen} />
                  {detailError && (
                    <p role="alert">
                      {detailError} <button onClick={refresh}>Refresh proposal</button>
                    </p>
                  )}
                  {chosen.status === 'preliminary' && (
                    <EcnDependencies
                      row={chosen}
                      disabled={busy}
                      onOpen={(item) => {
                        if (
                          item.proposal_id &&
                          item.requirement !== 'changed' &&
                          (item.status === 'submitted' ||
                            item.status === 'approved' ||
                            item.status === 'verified')
                        ) {
                          selectStage(item.status);
                          setQuery(item.part_number);
                          setKind(item.kind);
                          setSelected(JSON.stringify([item.kind, item.proposal_id]));
                          if (
                            item.kind === 'bom' &&
                            item.bom_target?.parent_part_number === item.part_number
                          ) {
                            setLinked(undefined);
                            setLinkError('');
                            setLink({
                              part: item.part_number,
                              sourceRevision: item.bom_target.source_revision,
                              id: item.bom_target.revision,
                              proposalId: item.proposal_id,
                            });
                          }
                        } else if (item.kind === 'bom') onOpen(item.part_number);
                        else onOpenPart(item.part_number);
                      }}
                    />
                  )}
                  {chosen.status === 'declined' && (
                    <>
                      <dl className="brq-metadata">
                        <div>
                          <dt>Revision</dt>
                          <dd>{revisionName(chosen.revision_label)}</dd>
                        </div>
                        <div>
                          <dt>Submitted by</dt>
                          <dd>{chosen.submitted_by}</dd>
                        </div>
                        <div>
                          <dt>Submitted</dt>
                          <dd>{when(chosen.submitted_at)}</dd>
                        </div>
                        <div>
                          <dt>Declined by</dt>
                          <dd>{chosen.declined_by}</dd>
                        </div>
                        {chosen.declined_at && (
                          <div>
                            <dt>Declined</dt>
                            <dd>{when(chosen.declined_at)}</dd>
                          </div>
                        )}
                        {chosen.serial_scope && (
                          <div>
                            <dt>Serial scope</dt>
                            <dd>{chosen.serial_scope}</dd>
                          </div>
                        )}
                      </dl>
                      <h3>Reason for declining</h3>
                      <p className="brq-reason">{chosen.decline_reason}</p>
                      <h3>Reason for change</h3>
                      <p className="brq-reason">{chosen.reason}</p>
                    </>
                  )}
                  {chosen.kind === 'copy' && chosen.status !== 'declined' && (
                    <AssemblyCopyEcn
                      key={'AssemblyCopyEcn:' + detailKey}
                      authority={authority}
                      row={chosen}
                      allowed={allowed}
                      supportsDecline={!!page?.supports_decline}
                      canAssignType={hasPermission(owner, access, 'assign_part_types')}
                      onBusyChange={setBusy}
                      onChanged={onChanged}
                      onFinish={(message, destination) => {
                        actionFinished(message);
                        if (destination) {
                          setKind('copy');
                          setStage(destination);
                          setQuery(chosen.part_number);
                          setSelected(identity(chosen));
                        }
                      }}
                    />
                  )}
                  {chosen.kind === 'part' && chosen.status !== 'declined' && (
                    <PartEcnReview
                      key={'PartEcnReview:' + detailKey}
                      authority={authority}
                      row={chosen}
                      allowed={allowed}
                      supportsDecline={!!page?.supports_decline}
                      onBusyChange={setBusy}
                      onChanged={onChanged}
                      onFinish={actionFinished}
                      onReturned={(number, warnings) => {
                        actionFinished(
                          [number + ' returned to preliminary.', ...warnings].join(' '),
                        );
                        onOpenPart(number, warnings);
                      }}
                    />
                  )}
                  {chosen.kind === 'bom' && chosen.status === 'verified' && (
                    <>
                      <dl className="brq-metadata">
                        <div>
                          <dt>Revision</dt>
                          <dd>{revisionName(chosen.revision_label)}</dd>
                        </div>
                        <div>
                          <dt>Submitted by</dt>
                          <dd>{chosen.submitted_by}</dd>
                        </div>
                        {chosen.verified_at && (
                          <div>
                            <dt>Verified in pc/MRP</dt>
                            <dd>{when(chosen.verified_at)}</dd>
                          </div>
                        )}
                      </dl>
                      <h3>Reason for change</h3>
                      <p className="brq-reason">{chosen.reason}</p>
                      <EcnCorrections rows={chosen.corrections} />
                    </>
                  )}
                  {parent && (!proposal || waitingForReview) && !detailError && (
                    <p role="status">Reading saved proposal…</p>
                  )}
                  {proposal && (
                    <>
                      <dl className="brq-metadata">
                        <div>
                          <dt>Revision</dt>
                          <dd>{revisionName(proposal.entry.revision_label)}</dd>
                        </div>
                        <div>
                          <dt>Submitted by</dt>
                          <dd>{proposal.entry.submitted_by}</dd>
                        </div>
                        <div>
                          <dt>Submitted</dt>
                          <dd>{when(proposal.entry.submitted_at)}</dd>
                        </div>
                        <div>
                          <dt>Effective date</dt>
                          <dd>{proposal.entry.effective_date}</dd>
                        </div>
                        {proposal.entry.serial_scope && (
                          <div>
                            <dt>Serial scope</dt>
                            <dd>{proposal.entry.serial_scope}</dd>
                          </div>
                        )}
                      </dl>
                      <h3>Reason for change</h3>
                      <p className="brq-reason">{proposal.entry.reason}</p>
                      <BomProposalComparison detail={proposal} />
                      <EcnCorrections
                        key={'review-' + detailKey}
                        rows={proposal.corrections}
                        resolve={
                          allowed && proposal.entry.status === 'submitted'
                            ? {
                                authority,
                                kind: 'bom',
                                part_number: proposal.entry.parent_part_number,
                                source_revision: proposal.entry.source_revision,
                                expected_revision: proposal.entry.revision,
                                proposal_id: proposal.entry.submission_id,
                                busy,
                                onBusyChange: setBusy,
                                onResolved: () => {
                                  onChanged();
                                  refresh();
                                },
                              }
                            : undefined
                        }
                      />
                      {!allowed && (
                        <p className="brq-permission">
                          Approval and release require BOM release permission.
                        </p>
                      )}
                    </>
                  )}
                </div>
                {proposal && allowed && (
                  <div className="brq-decision" inert={waitingForReview || !!detailError}>
                    {proposal.corrections?.some((r) => r.open) ? (
                      <p>Resolve every open correction before approval.</p>
                    ) : (
                      <BomDirectRelease
                        key={detailKey}
                        authority={authority}
                        detail={proposal}
                        onChanged={onChanged}
                        onFinish={actionFinished}
                        onReload={refresh}
                        onOpenBom={() => onOpen(proposal.entry.parent_part_number)}
                        onBusyChange={setBusy}
                      />
                    )}
                    {chosen && page?.supports_decline && proposal.entry.status === 'submitted' && (
                      <DeclineEcn
                        key={'decline-' + detailKey}
                        authority={authority}
                        row={chosen}
                        disabled={busy}
                        onBusyChange={setBusy}
                        onFinish={actionFinished}
                        onChanged={onChanged}
                        target={{
                          action: 'decline_bom',
                          parent_part_number: proposal.entry.parent_part_number,
                          source_revision: proposal.entry.source_revision,
                          expected_revision: proposal.entry.revision,
                          submission_id: proposal.entry.submission_id,
                          source_fingerprint: proposal.entry.source_fingerprint,
                        }}
                      />
                    )}
                    <ReturnBomEcn
                      key={'return-' + detailKey}
                      detail={proposal}
                      authority={authority}
                      busy={busy}
                      onBusyChange={setBusy}
                      onReturned={() => {
                        const parent = proposal.entry.parent_part_number;
                        actionFinished(
                          parent +
                            ' returned to Preliminary. See Revision history for the requested corrections.',
                        );
                        onChanged();
                        onOpen(parent);
                      }}
                    />
                    {proposal.entry.status === 'approved' && (
                      <details>
                        <summary>Approved component file</summary>
                        <EngineeringReleaseFile
                          authority={authority}
                          approval={proposal.entry}
                          lineCount={proposal.line_count}
                        />
                      </details>
                    )}
                  </div>
                )}
              </article>
            )}
          </div>
        </>
      )}
    </section>
  );
}
