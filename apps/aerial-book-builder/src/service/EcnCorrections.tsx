import { useEffect, useRef, useState } from 'react';
import { changeBomWorkspace } from './engineeringWorkspaceClient';
import type {
  CorrectionOccurrence,
  CorrectionPoint,
  CorrectionRequest,
  EcnCorrection,
  ResolveCorrection,
  ReviewQueueDetail,
} from './generated/types.gen';
import './ecnCorrections.css';

type Authority = Parameters<typeof changeBomWorkspace>[0];
type Field = CorrectionRequest['field'];
const labels: Record<Field, string> = {
  unit: 'Stock unit',
  description: 'Description',
  part_kind: 'pc/MRP class',
  location: 'Location',
  part_type: 'Part type',
  part_number: 'Component',
  item_number: 'Item number',
  quantity: 'Quantity',
  reference: 'Reference',
  effective_from: 'Effective from',
  effective_to: 'Effective through',
  header_comment: 'BOM comment',
};
const partFields: Field[] = ['description', 'unit', 'part_kind', 'part_type', 'location'];
const lineFields: Field[] = [
  'quantity',
  'unit',
  'part_number',
  'item_number',
  'reference',
  'effective_from',
  'effective_to',
];

export function CorrectionRequests({
  requests,
  onChange,
  disabled,
  occurrences,
}: {
  requests: CorrectionRequest[];
  onChange: (requests: CorrectionRequest[]) => void;
  disabled: boolean;
  occurrences?: CorrectionOccurrence[];
}) {
  function update(index: number, patch: Partial<CorrectionRequest>) {
    onChange(requests.map((r, i) => (index === i ? { ...r, ...patch } : r)));
  }
  return (
    <>
      {requests.map((item, i) => (
        <fieldset className="ecn-question" key={i} disabled={disabled}>
          <legend>Correction {i + 1}</legend>
          {occurrences && (
            <label>
              Occurrence
              <select
                value={item.line_id ?? ''}
                onChange={(e) =>
                  update(i, {
                    line_id: e.target.value || null,
                    field: e.target.value ? 'quantity' : 'header_comment',
                  })
                }
              >
                <option value="">BOM comment</option>
                {occurrences.map((row) => (
                  <option value={row.line_id} key={row.line_id}>
                    Position {row.position} · {row.part_number} · item{' '}
                    {row.item_number || 'unassigned'} · qty {row.quantity}
                    {row.reference && ' · ' + row.reference}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(!occurrences || item.line_id) && (
            <label>
              Field to correct
              <select
                value={item.field}
                onChange={(e) => update(i, { field: e.target.value as Field })}
              >
                {(occurrences ? lineFields : partFields).map((field) => (
                  <option key={field} value={field}>
                    {labels[field]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Correction requested
            <textarea
              required
              maxLength={2000}
              rows={2}
              value={item.note}
              onChange={(e) => update(i, { note: e.target.value })}
            />
          </label>
          <button
            type="button"
            className="settings-button"
            onClick={() => onChange(requests.filter((_, index) => index !== i))}
          >
            Remove correction
          </button>
        </fieldset>
      ))}
      <button
        className="settings-button"
        type="button"
        disabled={disabled || requests.length >= (occurrences ? 50 : 5)}
        onClick={() =>
          onChange([
            ...requests,
            { field: occurrences ? 'header_comment' : 'description', note: '' },
          ])
        }
      >
        {occurrences ? 'Add another correction' : 'Add field correction'}
      </button>
    </>
  );
}

function point(value: CorrectionPoint | null) {
  if (!value) return 'Occurrence deleted';
  const parts = [value.part_number];
  if (value.position) parts.push('position ' + value.position);
  if (value.item_number) parts.push('item ' + value.item_number);
  parts.push(value.value || 'Blank');
  return parts.join(' · ');
}
type ResolveTarget = Omit<ResolveCorrection, 'action' | 'correction_id' | 'reason'> & {
  authority: Authority;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onResolved: () => void;
};

export function EcnCorrections({
  rows,
  resolve,
}: {
  rows?: EcnCorrection[];
  resolve?: ResolveTarget;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  if (!rows?.length) return null;
  async function finish(id: string) {
    if (!resolve || resolve.busy || pending.current || !notes[id]?.trim()) return;
    const { authority, onBusyChange, onResolved, busy, ...target } = resolve;
    if (busy) return;
    const task = new AbortController();
    pending.current = task;
    setError('');
    onBusyChange(true);
    try {
      const receipt = await changeBomWorkspace(
        authority,
        { action: 'resolve_correction', ...target, correction_id: id, reason: notes[id].trim() },
        task.signal,
      );
      if (
        receipt.proposal_id !== target.proposal_id ||
        receipt.revision !== target.expected_revision ||
        receipt.status !== 'submitted' ||
        receipt.parents.length !== 1 ||
        receipt.parents[0] !== target.part_number
      )
        throw new Error('The decision did not match the open ECN. Refresh and review it again.');
      if (!task.signal.aborted) onResolved();
    } catch (e) {
      if (!task.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not confirm this decision.');
    } finally {
      pending.current = null;
      if (!task.signal.aborted) onBusyChange(false);
    }
  }
  return (
    <section className="ecn-corrections" aria-label="Correction history">
      <h3>Corrections · {rows.filter((r) => r.open).length} open</h3>
      {rows.map((row) => (
        <div key={row.id}>
          <strong>
            {labels[row.field]} · {row.open ? 'Open' : 'Resolved'}
          </strong>
          <p>{row.note}</p>
          <small>
            {row.requested_by} · {new Date(row.requested_at).toLocaleString()} ·{' '}
            {row.original_parent} {row.source_revision} · save {row.revision}
          </small>
          <p>Original · {point(row.original)}</p>
          <p>
            Current · {point(row.current)} · {row.change}
          </p>
          {row.decisions.map((decision, i) => (
            <p key={i}>
              Reviewed by {decision.actor} · {new Date(decision.at).toLocaleString()} ·{' '}
              {point(decision.point)} · {decision.reason}
            </p>
          ))}
          {row.open && resolve && (
            <div className="ecn-resolution">
              <label>
                Resolution for {labels[row.field]}
                {row.original.position ? ' at original position ' + row.original.position : ''}
                <textarea
                  rows={2}
                  maxLength={2000}
                  disabled={resolve.busy}
                  value={notes[row.id] ?? ''}
                  onChange={(e) => setNotes({ ...notes, [row.id]: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="settings-button"
                disabled={resolve.busy || !notes[row.id]?.trim()}
                onClick={() => void finish(row.id)}
              >
                Resolve correction
              </button>
            </div>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function ReturnBomEcn({
  detail,
  authority,
  busy,
  onBusyChange,
  onReturned,
}: {
  detail: ReviewQueueDetail;
  authority: Authority;
  busy: boolean;
  onBusyChange: (value: boolean) => void;
  onReturned: () => void;
}) {
  const [reason, setReason] = useState('');
  const [requests, setRequests] = useState<CorrectionRequest[]>([
    { field: 'header_comment', note: '' },
  ]);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const { entry, occurrences } = detail;
  if (entry.status !== 'submitted' || !occurrences) return null;
  const ready =
    !!reason.trim() && requests.length > 0 && requests.every((item) => item.note.trim());
  return (
    <details className="brq-return">
      <summary>Return for correction</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ready || pending.current || busy) return;
          const task = new AbortController();
          pending.current = task;
          onBusyChange(true);
          setError('');
          try {
            const receipt = await changeBomWorkspace(
              authority,
              {
                action: 'return_bom',
                parent_part_number: entry.parent_part_number,
                source_revision: entry.source_revision,
                expected_revision: entry.revision,
                source_fingerprint: entry.source_fingerprint,
                submission_id: entry.submission_id,
                reason: reason.trim(),
                corrections: requests,
              },
              task.signal,
            );
            if (
              receipt.status !== 'preliminary' ||
              receipt.proposal_id !== entry.submission_id ||
              receipt.revision !== entry.revision ||
              receipt.parents.length !== 1 ||
              receipt.parents[0] !== entry.parent_part_number
            )
              throw new Error('The return did not match this BOM. Refresh to check its status.');
            if (!task.signal.aborted) onReturned();
          } catch (e) {
            if (!task.signal.aborted)
              setError(e instanceof Error ? e.message : 'Could not return this BOM.');
          } finally {
            pending.current = null;
            if (!task.signal.aborted) onBusyChange(false);
          }
        }}
      >
        <label>
          Reason for returning
          <textarea
            required
            value={reason}
            disabled={busy}
            maxLength={2000}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <CorrectionRequests
          requests={requests}
          onChange={setRequests}
          disabled={busy}
          occurrences={occurrences}
        />
        <button className="settings-button" disabled={!ready || busy}>
          Return to preliminary
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}
