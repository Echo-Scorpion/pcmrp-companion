import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Plus, Printer, X } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { problemText } from './purchaseBoard';
import { purchaseDetail, type BuyerIdentity } from './purchaseClient';
import { ReceiverBoxLabel, ReceiverLabelSheet } from './ReceiverLabelSheet';
import {
  confirmLabels,
  planBoxes,
  type Destination,
  type LabelSource,
  type ReceiverBox,
} from './receiverLabels';
import { labelSet } from './receiverLabelLookup';
import './receiverLabels.css';

type Group = Destination & { included: boolean; quantities: string[] };

function BoxEditor({
  group,
  plan,
  unit,
  optional,
  update,
}: {
  group: Group;
  plan: ReturnType<typeof planBoxes>;
  unit: string;
  optional: boolean;
  update: (change: Partial<Pick<Group, 'included' | 'quantities'>>) => void;
}) {
  const { quantities, included, quantity, area } = group;
  const name = area === 'Stores' ? 'Stores' : 'Inspection hold';
  const { problem, remaining } = plan;
  const heading = (
    <strong>
      {name} · {quantity} {unit}
    </strong>
  );
  return (
    <div className="label-destination">
      {optional ? (
        <label className="po-check">
          <input
            type="checkbox"
            checked={included}
            onChange={(e) => update({ included: e.target.checked })}
          />
          {heading}
        </label>
      ) : (
        heading
      )}
      {included && (
        <>
          {quantities.map((value, index) => (
            <div className="label-box-input" key={index}>
              <span>Box {index + 1}</span>
              <input
                aria-label={name + ' box ' + (index + 1) + ' quantity in ' + unit}
                inputMode="decimal"
                maxLength={19}
                value={value}
                onFocus={(e) => e.target.select()}
                onChange={(e) =>
                  update({
                    quantities: quantities.map((q, i) => (i === index ? e.target.value : q)),
                  })
                }
              />
              <span>{unit}</span>
              {quantities.length > 1 && (
                <button
                  type="button"
                  aria-label={'Remove ' + name + ' box ' + (index + 1)}
                  onClick={() => update({ quantities: quantities.filter((_, i) => i !== index) })}
                >
                  <X size={14} aria-hidden />
                </button>
              )}
            </div>
          ))}
          {problem && (
            <p className="po-caution" role="status">
              {problem}
            </p>
          )}
          <button
            type="button"
            aria-label={'Add ' + name + ' box'}
            onClick={() => update({ quantities: [...quantities, remaining ?? ''] })}
          >
            <Plus size={14} aria-hidden />
            {remaining ? 'Add remaining ' + remaining + ' ' + unit + ' as a box' : 'Add box'}
          </button>
        </>
      )}
    </div>
  );
}

type Props = {
  buyer: BuyerIdentity;
  source: LabelSource;
  previous: boolean;
  onClose: () => void;
  onOpened: () => void;
  saved?: ReceiverBox[];
  recount?: boolean;
  pending?: boolean;
  problem?: string;
  onSave?: (boxes: ReceiverBox[], recounted: boolean) => Promise<boolean>;
};

export function ReceiverLabelPreview({
  buyer,
  source,
  previous,
  onClose,
  onOpened,
  saved,
  recount,
  pending,
  problem,
  onSave,
}: Props) {
  const [groups, setGroups] = useState<Group[]>(() =>
    source.destinations.map((d) => ({
      ...d,
      included: true,
      quantities: [recount ? '' : d.quantity],
    })),
  );
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const rows = groups.map((group) => ({ group, plan: planBoxes(group, group.quantities) }));
  const plans = rows.filter(({ group }) => group.included).map(({ plan }) => plan);
  const boxes =
    saved ?? (plans.some((plan) => plan.problem) ? [] : plans.flatMap((plan) => plan.boxes));
  const allowed =
    boxes.length > 0 &&
    (!onSave || boxes.length <= 250) &&
    (!(previous || recount) || reviewed) &&
    !busy &&
    !pending;

  async function print() {
    if (!allowed || request.current) return;
    if (onSave) {
      await onSave(boxes, !!recount && reviewed);
      return;
    }
    const ctl = new AbortController();
    request.current = ctl;
    setBusy(true);
    setError('');
    try {
      // Read the current PO. A historical revision would always match the preview.
      const latest = await purchaseDetail(buyer, source.orderId, ctl.signal);
      ctl.signal.throwIfAborted();
      confirmLabels(source, latest.order);
      if (!saved && latest.supports_receipt_reviews)
        throw new Error('Refresh this PO and save the label set before printing.');
      if (
        saved &&
        (!latest.supports_receipt_reviews ||
          JSON.stringify(labelSet(latest.order, source.receiver)?.boxes) !== JSON.stringify(saved))
      )
        throw new Error('These labels changed. Refresh and recount before printing.');
      flushSync(() => setPrinting(true));
      ctl.signal.throwIfAborted();
      window.print();
      onOpened();
    } catch (reason) {
      if (!ctl.signal.aborted) setError(problemText(reason));
    } finally {
      request.current = null;
      if (!ctl.signal.aborted) {
        setPrinting(false);
        setBusy(false);
      }
    }
  }

  return (
    <LookupDialog
      title={'Receiving labels · ' + source.receiver}
      closeLabel="Close receiving labels"
      onClose={onClose}
    >
      <div className="po-modal po-wide receiver-label-preview">
        <p>
          Match the boxes to packing slip <strong>{source.slip}</strong>.{' '}
          {saved
            ? 'Check the saved counts before printing.'
            : 'Enter the actual stock quantity in each box.'}{' '}
          Check current inventory separately.
        </p>
        {onSave && (
          <small>
            Save the set in Companion first. Use Print saved labels for the numbered copies.
          </small>
        )}
        <div className="label-preview-grid">
          {saved ? (
            <div className="label-boxes">
              <strong>Saved box references</strong>
              {saved.map((box) => (
                <p key={box.reference}>
                  {box.reference} · {box.area} · {box.quantity} {source.unit}
                </p>
              ))}
            </div>
          ) : (
            <fieldset disabled={busy || pending} className="label-boxes">
              <legend>Boxes by destination</legend>
              {rows.map(({ group, plan }) => (
                <BoxEditor
                  key={group.area}
                  group={group}
                  plan={plan}
                  unit={source.unit}
                  optional={groups.length > 1}
                  update={(change) => {
                    if (recount) setReviewed(false);
                    setGroups((before) =>
                      before.map((g) => (g.area === group.area ? { ...g, ...change } : g)),
                    );
                  }}
                />
              ))}
            </fieldset>
          )}
          <div className="label-proof" role="region" aria-label="Label preview" tabIndex={0}>
            {boxes.length ? (
              boxes.map((box) => (
                <ReceiverBoxLabel key={box.area + box.position} source={source} box={box} />
              ))
            ) : (
              <p>
                {plans.length
                  ? 'Match each destination total to preview labels.'
                  : 'Choose a destination to preview its labels.'}
              </p>
            )}
          </div>
        </div>
        {(previous || recount) && (
          <label className="po-check">
            <input
              type="checkbox"
              checked={reviewed}
              disabled={busy || pending}
              onChange={(e) => setReviewed(e.target.checked)}
            />
            {recount
              ? 'I recounted the boxes and checked the current destinations. Replace the old set.'
              : 'The print dialog opened earlier. I checked for existing labels and still need this set.'}
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        {problem && <p role="alert">{problem}</p>}
        {onSave && boxes.length > 250 && <p role="alert">Save up to 250 boxes per set.</p>}
        <div className="po-row">
          <div>
            <strong role="status">
              {busy
                ? 'Checking Receiver…'
                : boxes.length + (boxes.length === 1 ? ' label' : ' labels')}
            </strong>
            <small>Portrait paper · Choose a printer or Save as PDF in the print dialog.</small>
          </div>
          <div className="po-actions">
            <button type="button" disabled={busy || pending} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="workspace-primary"
              disabled={!allowed}
              onClick={() => void print()}
            >
              {!onSave && <Printer aria-hidden size={15} />}
              {onSave ? 'Save label set' : 'Print labels'}
            </button>
          </div>
        </div>
      </div>
      {printing &&
        createPortal(<ReceiverLabelSheet boxes={boxes} source={source} />, document.body)}
    </LookupDialog>
  );
}
