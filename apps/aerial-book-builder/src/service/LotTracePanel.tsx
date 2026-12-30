import { useEffect, useId, useRef, useState } from 'react';
import type { InventoryResponse, LotTraceResponse, UsagePage } from './generated/types.gen';
import { readLotTrace } from './client';
import { gapReason, lotInputProblem, otherParents, validLotReply } from './inventoryLotTrace';
import { PartNumberLink } from './PartNumberLink';
import './inventoryReview.css';

export function LotEvidence({ reply, usage }: { reply: LotTraceResponse; usage: UsagePage }) {
  const trace = reply.trace;
  const parents = otherParents(trace, usage);
  return (
    <section aria-label="Lot evidence">
      <p>
        <strong>
          Lot {reply.lot} · {reply.part_number}
        </strong>
      </p>
      <small>
        Capture {reply.generation_id.slice(0, 12)}
        {trace ? ' · ' + trace.source_reference : ''}
      </small>
      {trace ? (
        <>
          {trace.receipts.length === 0 && (
            <p>No matching receipt for this exact lot in the retained records.</p>
          )}
          {trace.receipts.map((row, index) => (
            <p key={index}>
              Receiver {row.receiver} · PO {row.po_number} · line {row.item_number}
              <small>
                {row.receipt_id} · {row.quantity} {row.unit} · {row.state}
              </small>
            </p>
          ))}
          <h4 className="mt-3 font-semibold">
            Confirmed issues in retained records ({trace.confirmed.length})
          </h4>
          <ul>
            {trace.confirmed.map((row) => (
              <li key={row.issue_id}>
                <strong>{row.job}</strong> · <PartNumberLink partNumber={row.parent} />
                <small>
                  Issue {row.issue_id} · {row.quantity} {row.unit} · receipt {row.receipt_id}
                </small>
              </li>
            ))}
          </ul>
          {!!trace.gaps.length && (
            <details>
              <summary>Unconfirmed issue records ({trace.gaps.length})</summary>
              {trace.gaps.map((gap, index) => (
                <small key={index}>
                  {gap.issue_id} · {gapReason[gap.reason]}
                </small>
              ))}
            </details>
          )}
        </>
      ) : (
        <p>
          No verified lot evidence is available for this part and capture. Actual use is unknown.
        </p>
      )}
      <h4 className="mt-3 font-semibold">Other possible parents ({parents.length} unverified)</h4>
      {usage.total > usage.items.length && (
        <small>
          Comparing only {usage.items.length} of {usage.total} design parents.
        </small>
      )}
      <ul>
        {parents.map((row) => (
          <li key={row.part_number}>
            <PartNumberLink partNumber={row.part_number} />
          </li>
        ))}
      </ul>
      <small>
        A BOM describes a possible use. Only the listed issue records link this lot to specific
        jobs. Missing records can leave other uses unknown.
      </small>
    </section>
  );
}

export function LotTracePanel({
  part,
  view,
  usage,
  onAccessLost,
}: {
  part: string;
  view: InventoryResponse;
  usage: UsagePage;
  onAccessLost: () => void;
}) {
  const [value, setValue] = useState('');
  const [reply, setReply] = useState<LotTraceResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const hint = useId();
  const problem = lotInputProblem(value);
  const lot = problem ? '' : value;
  async function search() {
    if (busy || !lot) return;
    const abort = new AbortController();
    active.current = abort;
    setBusy(true);
    setReply(null);
    setError('');
    const body = {
      expected_context: view.context,
      generation_id: view.generation_id,
      policy_revision: view.policy_revision,
      part_number: part.trim().toUpperCase(),
      lot,
    };
    try {
      const result = await readLotTrace({
        headers: { 'X-PCMRP-Contract': 'companion-v1' },
        body,
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      const status = result.response?.status;
      if (status === 401 || status === 403 || status === 426) {
        onAccessLost();
        return;
      }
      if (status === 409) {
        setError('The capture changed. Refresh Inventory and reopen the part.');
        return;
      }
      if (status !== 200 || !result.data || !validLotReply(result.data, body)) throw new Error();
      setReply(result.data);
    } catch {
      if (!abort.signal.aborted)
        setError('Lot evidence could not be verified. Check the service and retry.');
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  return (
    <details className="inventory-review">
      <summary>Trace a receipt lot</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <label>
          Exact lot number
          <input
            type="text"
            aria-invalid={!!value && !!problem}
            aria-describedby={hint}
            onPaste={(event) => {
              // Single-line inputs strip newlines before onChange. Reject the
              // paste so the joined text can never identify a different lot.
              if (/[\r\n]/.test(event.clipboardData.getData('text'))) {
                event.preventDefault();
                setValue('');
                setReply(null);
                setError('Paste one lot number at a time, without a line break.');
              }
            }}
            autoComplete="off"
            disabled={busy}
            value={value}
            onChange={(e) => {
              setReply(null);
              setError('');
              setValue(e.target.value);
            }}
          />
        </label>
        <small id={hint} role={value && problem ? 'alert' : undefined}>
          {value && problem
            ? problem
            : 'Match the case and punctuation on the receipt. This search uses the selected capture only.'}
        </small>
        <button type="submit" disabled={!lot || busy}>
          {busy ? 'Checking lot…' : 'Search lot'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {reply && <LotEvidence reply={reply} usage={usage} />}
    </details>
  );
}
