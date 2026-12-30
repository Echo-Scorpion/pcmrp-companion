import { hasPermission, UserAccessContext } from './userAccess';
import { revisionName } from './bomRevisionLabel';
import { useContext, useEffect, useState } from 'react';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import type {
  ActiveBomApproval,
  BomAuditEvent,
  EcnCorrection,
  ComparisonPage,
  ResolvedLines,
} from './generated/types.gen';
import { resolveChoices } from './bomMergeChoices';
import { ErrorLine, ReviewFields } from './BomWorkflowFields';
import BomProductionReview from './BomProductionReview';
import { ApprovedRouting, RoutingComparison } from './BomRoutingReview';
import { EngineeringReleaseFile } from './EngineeringReleaseFile';
import { EcnCorrections } from './EcnCorrections';
import { officialSlots, isNativeCommentSlots, sameCommentSlots } from './nativeBomComments';
import {
  localDate,
  revisionKey,
  statusName,
  submitBomCommand,
  useBomOperation,
  type WorkflowProps,
} from './bomWorkflowShared';

function conflictValue(raw: string) {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value || 'Empty' : raw;
  } catch {
    return raw;
  }
}

function fieldValue(row: ComparisonPage['rows'][number], side: 'before' | 'after') {
  const line = row[side];
  if (!line) return '—';
  const parts = [
    line.part_number,
    'Qty ' + line.quantity,
    line.item_number && 'Item ' + line.item_number,
    line.reference,
    line.effective_from && 'From ' + line.effective_from,
    line.effective_to && 'Through ' + line.effective_to,
  ];
  return parts.filter(Boolean).join(' · ');
}

function eventTitle(row: BomAuditEvent) {
  switch (row.action) {
    case 'save':
      return 'Saved Preliminary';
    case 'submit':
      return 'Submitted for review';
    case 'return_bom':
      return 'Returned for correction';
    case 'resolve_correction':
      return 'Correction resolved';
    case 'approve':
      return 'Approved revision';
    case 'routing_comments':
      return 'Edited pc/MRP BOM comments';
    case 'release_queued':
      return 'Release queued';
    case 'duplicate':
      return 'Duplicated BOM';
    case 'describe_design':
      return 'Edited assembly description';
    default:
      return statusName(row.release_outcome || row.status);
  }
}

function changedBy(row: BomAuditEvent) {
  const name = row.actor_name?.trim();
  return name &&
    name !== row.actor_sid &&
    !/^S-1-\d|^[\da-f]{8}-[\da-f-]{27}$|^[\da-f]{32,}$/i.test(name)
    ? name
    : 'Account name unavailable';
}

export function BomRevisionHistory(props: WorkflowProps) {
  const { bom, authority } = props;
  const canManage = hasPermission(props.owner, useContext(UserAccessContext), 'release_boms');
  const [managementReason, setManagementReason] = useState('');
  const [managementDate, setManagementDate] = useState(localDate);
  const [epoch, setEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [latest, setLatest] = useState<BomAuditEvent | undefined>();
  const [corrections, setCorrections] = useState<EcnCorrection[]>();
  const [approval, setApproval] = useState<ActiveBomApproval | null>(null);
  const [page, setPage] = useState(0),
    [events, setEvents] = useState<BomAuditEvent[]>([]),
    [total, setTotal] = useState(0),
    [loadError, setLoadError] = useState('');
  const [before, setBefore] = useState('0'),
    [after, setAfter] = useState(String(bom.draft?.revision ?? 0));
  const [compare, setCompare] = useState<ComparisonPage | null>(null),
    [merge, setMerge] = useState<ResolvedLines | null>(null),
    [choices, setChoices] = useState<Record<number, 'mine' | 'theirs'>>({});
  const { run, busy, error } = useBomOperation();
  const parent = bom.parent_part_number,
    source = bom.source_revision;
  useEffect(() => {
    const task = new AbortController();
    setLoading(true);
    void readBomWorkspace(
      authority,
      {
        action: 'history',
        parent_part_number: parent,
        source_revision: source,
        offset: page * 20,
        limit: 20,
      },
      task.signal,
    )
      .then((reply) => {
        if (!task.signal.aborted && reply.action === 'history') {
          setEvents(reply.rows);
          setCorrections(reply.corrections);
          setApproval(reply.active_approval ?? null);
          setLoading(false);
          if (page === 0) setLatest(reply.rows.find((r) => r.revision === bom.draft?.revision));
          setTotal(reply.total);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (!task.signal.aborted) {
          setLoadError(String(e.message ?? e));
          setLoading(false);
        }
      });
    return () => task.abort();
  }, [authority, parent, source, page, bom, epoch]);
  const labels = new Map<number, string>();
  for (const e of events) {
    if (e.revision > 0 && !labels.has(e.revision))
      labels.set(
        e.revision,
        e.revision_label
          ? revisionName(e.revision_label)
          : 'Saved ' + new Date(e.saved_at).toLocaleString(),
      );
  }
  if (bom.draft)
    labels.set(
      bom.draft.revision,
      bom.draft.revision_label
        ? revisionName(bom.draft.revision_label)
        : 'Saved ' + new Date(bom.draft.saved_at).toLocaleString(),
    );
  const revisions = [...labels.keys()].sort((a, b) => b - a).concat(0);
  const option = (n: number) => (
    <option key={n} value={n}>
      {n === 0 ? 'Current pc/MRP' : labels.get(n)}
    </option>
  );
  const mayRetire = latest && ['verified', 'approved', 'preliminary'].includes(latest.status);
  const mayRecall = latest?.status === 'retired';
  function changeRetirement() {
    if (!latest || !managementReason.trim() || !managementDate) return;
    void run(
      (signal) =>
        submitBomCommand(
          authority,
          {
            action: mayRecall ? 'recall_bom' : 'retire_bom',
            ...revisionKey(bom),
            effective_date: managementDate,
            serial_scope: latest.serial_scope ?? '',
            reason: managementReason.trim(),
          },
          signal,
        ),
      () => {
        setManagementReason('');
        setPage(0);
        setEpoch((n) => n + 1);
      },
    );
  }
  function compareRevs() {
    void run(
      (signal) =>
        readBomWorkspace(
          authority,
          {
            action: 'compare',
            parent_part_number: parent,
            source_revision: source,
            before_revision: Number(before),
            after_revision: Number(after),
          },
          signal,
        ),
      (value) => {
        if (value.action === 'compare') setCompare(value);
      },
    );
  }
  function prepareMerge() {
    if (!props.lines || !bom.draft) return;
    const routingSource = bom.source_routing;
    const official = officialSlots(routingSource);
    const saved = bom.draft.routing_edit;
    const base = saved?.slots ?? official;
    const fingerprint = saved?.expected_fingerprint ?? routingSource?.fingerprint;
    const slots = props.nativeComments;
    const proposal =
      slots &&
      isNativeCommentSlots(slots) &&
      fingerprint &&
      base &&
      (saved || !sameCommentSlots(slots, base))
        ? { expected_fingerprint: fingerprint, slots }
        : undefined;
    void run(
      (signal) =>
        readBomWorkspace(
          authority,
          {
            action: 'merge',
            parent_part_number: parent,
            source_revision: source,
            base_revision: bom.draft!.revision,
            lines: props.lines!,
            header_comment: props.headerComment,
            ...(base && isNativeCommentSlots(base) && { base_routing: base }),
            ...(proposal && { routing_edit: proposal }),
          },
          signal,
        ),
      (value) => {
        if (value.action === 'merge') {
          setMerge(value);
          setChoices({});
        }
      },
    );
  }
  function applyMerge() {
    if (!merge) return;
    const resolved = resolveChoices(merge, choices, [
      ...bom.source_lines,
      ...(bom.draft?.lines ?? []),
    ]);
    props.onMerge(
      resolved.rows,
      resolved.comment,
      merge.source_fingerprint,
      merge.expected_revision,
      resolved.nativeComments,
    );
    setMerge(null);
  }
  return (
    <section className="bom-workflow-panel">
      <h3>Revision history</h3>
      <EcnCorrections rows={corrections} />
      <ErrorLine error={loadError || error} />
      {loading && <p role="status">Loading revision history…</p>}
      {!!events.length && (
        <div className="bom-audit-scroll">
          <table aria-label="BOM revision history" className="bom-audit">
            <thead>
              <tr>
                <th>Revision</th>
                <th>Change</th>
                <th>Changed by</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {events.map((row, i) => (
                <tr key={[row.revision, row.saved_at, row.action, i].join('/')}>
                  <td>
                    <strong className="bom-audit-revision">{row.revision_label ?? '—'}</strong>
                  </td>
                  <td>
                    <strong>{eventTitle(row)}</strong>
                    {row.change_summary && <p>{row.change_summary}</p>}
                    {row.reason && <p className="bom-audit-description">{row.reason}</p>}
                    {!!row.change_details?.length && (
                      <details>
                        <summary>Change details ({row.change_details.length})</summary>
                        <ul>
                          {row.change_details.map((detail, n) => (
                            <li key={n}>{detail}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {(row.effective_date || row.serial_scope) && (
                      <small>
                        {[
                          row.effective_date && 'Effective ' + row.effective_date,
                          row.serial_scope && 'Serial ' + row.serial_scope,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                    {row.operation_id && (
                      <details>
                        <summary>Release operation</summary>
                        <code>{row.operation_id}</code>
                      </details>
                    )}
                    {row.lineage && (
                      <p>
                        Copied {row.lineage.from_part}{' '}
                        {row.lineage.from_revision
                          ? revisionName(row.lineage.from_revision_label)
                          : 'pc/MRP revision ' +
                            (row.lineage.from_source_revision || 'current')}{' '}
                        to {row.lineage.variant}.
                      </p>
                    )}
                    {row.origin_parent && <p>Requested from {row.origin_parent}.</p>}
                    {row.copy_origin && (
                      <p>
                        Copied {row.copy_origin.selected_line_ids.length} occurrences from{' '}
                        {row.copy_origin.source_part_number} · pc/MRP revision{' '}
                        {row.copy_origin.source_revision || 'current'}
                        {row.copy_origin.preliminary_revision
                          ? ' · ' + revisionName(row.copied_revision_label)
                          : ''}{' '}
                        · {row.copy_origin.mode}.
                      </p>
                    )}
                    {!!row.changed_slots?.length && (
                      <p>pc/MRP BOM comments {row.changed_slots.join(', ')}</p>
                    )}
                  </td>
                  <td>{changedBy(row)}</td>
                  <td>
                    <time dateTime={row.saved_at}>
                      {new Date(row.saved_at).toLocaleDateString()}
                      <small>
                        {new Date(row.saved_at).toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </small>
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!loading && !events.length && !loadError && <p>No saved revisions on this page.</p>}
      {approval && (
        <details aria-label="Approved revision" className="bom-revision-management">
          <summary>
            {approval.status === 'verified' ? 'Verified' : 'Approved'} revision
            {approval.revision_label ? ' ' + approval.revision_label : ''} · {approval.line_count}{' '}
            components
          </summary>
          <p>
            Effective {approval.effective_date}
            {approval.serial_scope && ' · Serial ' + approval.serial_scope}
          </p>
          {approval.routing_edit && (
            <ApprovedRouting
              slots={approval.routing_edit.slots}
              verified={approval.status === 'verified'}
            />
          )}
          {canManage && approval.status === 'approved' && (
            <details>
              <summary>Approved component file</summary>
              <EngineeringReleaseFile
                approval={{ ...approval, parent_part_number: parent }}
                authority={authority}
                lineCount={approval.line_count}
              />
            </details>
          )}
        </details>
      )}
      {total > 20 && (
        <div className="bom-workflow-buttons">
          <button disabled={!page} onClick={() => setPage(page - 1)}>
            Previous revisions
          </button>
          <button disabled={(page + 1) * 20 >= total} onClick={() => setPage(page + 1)}>
            Next revisions
          </button>
        </div>
      )}
      <div className="bom-workflow-fields">
        <label>
          Compare from
          <select
            value={before}
            onChange={(e) => {
              setCompare(null);
              setBefore(e.target.value);
            }}
          >
            {revisions.map(option)}
          </select>
        </label>
        <label>
          Compare to
          <select
            value={after}
            onChange={(e) => {
              setCompare(null);
              setAfter(e.target.value);
            }}
          >
            {revisions.map(option)}
          </select>
        </label>
        <button disabled={busy || before === after} onClick={compareRevs}>
          Compare revisions
        </button>
      </div>
      <BomProductionReview authority={authority} bom={bom} revision={Number(after)} />
      {compare && (
        <>
          <p>
            {compare.rows.length} changed occurrence{compare.rows.length === 1 ? '' : 's'}
          </p>
          {compare.before_comment !== compare.after_comment && (
            <p>
              <b>Companion revision note</b> {compare.before_comment || '—'} →{' '}
              {compare.after_comment || '—'}
            </p>
          )}
          {compare.before_routing?.length === 20 && compare.after_routing?.length === 20 ? (
            <RoutingComparison before={compare.before_routing} after={compare.after_routing} />
          ) : (
            <p>pc/MRP BOM comments are unavailable for one or both revisions.</p>
          )}
          {!!compare.rows.length && (
            <table>
              <thead>
                <tr>
                  <th>Change</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {compare.rows.map((r) => (
                  <tr key={r.line_id}>
                    <td>
                      {r.change} · {r.fields.join(', ')}
                    </td>
                    <td>{fieldValue(r, 'before')}</td>
                    <td>{fieldValue(r, 'after')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {canManage && (mayRetire || mayRecall) && (
        <details className="bom-revision-management">
          <summary>{mayRecall ? 'Recall' : 'Retire'} the current revision</summary>
          <ReviewFields
            reason={managementReason}
            date={managementDate}
            onReason={setManagementReason}
            onDate={setManagementDate}
          />
          <button
            disabled={props.dirty || busy || !managementDate || !managementReason.trim()}
            onClick={changeRetirement}
          >
            {mayRecall ? 'Recall BOM revision' : 'Retire BOM revision'}
          </button>
        </details>
      )}
      {bom.draft?.routing_edit && bom.source_routing?.state !== 'available' && (
        <p>Recovering saved pc/MRP BOM comments requires one identifiable source header.</p>
      )}
      {bom.draft && (
        <div className="bom-workflow-buttons">
          <button
            disabled={
              !props.editable ||
              busy ||
              !props.lines ||
              (!!bom.draft.routing_edit && bom.source_routing?.state !== 'available')
            }
            onClick={prepareMerge}
          >
            Recover edits against latest BOM
          </button>
        </div>
      )}
      {merge && (
        <div>
          <h4>Review recovered work</h4>
          {merge.conflicts.length ? (
            <table>
              <thead>
                <tr>
                  <th>Occurrence / field</th>
                  <th>Your edit</th>
                  <th>Current value</th>
                </tr>
              </thead>
              <tbody>
                {merge.conflicts.map((c, i) => (
                  <tr key={i}>
                    <td>
                      {c.line_id === 'routing'
                        ? 'pc/MRP BOM comment ' + c.field.slice(7)
                        : c.field === 'header_comment'
                          ? 'Companion revision note'
                          : (c.line_id || 'BOM') + ' · ' + c.field}
                    </td>
                    {(['mine', 'theirs'] as const).map((side) => (
                      <td key={side}>
                        <label>
                          <input
                            type="radio"
                            name={'resolve-' + i}
                            checked={choices[i] === side}
                            onChange={() => setChoices({ ...choices, [i]: side })}
                          />
                          <span style={{ whiteSpace: 'pre-wrap' }}>{conflictValue(c[side])}</span>
                        </label>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>All edits can be combined.</p>
          )}
          <button
            disabled={!props.editable || merge.conflicts.some((_, i) => !choices[i])}
            onClick={applyMerge}
          >
            Use recovered draft
          </button>
        </div>
      )}
    </section>
  );
}
