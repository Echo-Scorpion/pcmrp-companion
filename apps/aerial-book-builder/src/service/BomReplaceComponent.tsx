import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { BomPartPicker } from './BomPartPicker';
import CreateBomComponent from './CreateBomComponent';
import type { ComponentRequest, PartMasterFields } from './generated/types.gen';
import { openBom } from './engineeringBomClient';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import {
  lineQuantity,
  replacementLine,
  type EditableLine,
  type VisibleLine,
} from './engineeringBomLines';
import type { PickedPart, BomSearchOwner } from './bomPartSearch';

type Candidate = PickedPart & {
  request?: ComponentRequest;
  proposed?: PartMasterFields;
  verified?: boolean;
  submitted?: boolean;
};

export function BomReplaceComponent({
  entry,
  owner,
  authority,
  onChange,
  onClose,
  inputRef,
  requestedPartNumber,
}: {
  inputRef?: Ref<HTMLInputElement>;
  requestedPartNumber?: string;
  entry: Pick<VisibleLine, 'line' | 'path'>;
  owner: BomSearchOwner;
  authority: Parameters<typeof openBom>[0];
  onChange: (line: EditableLine) => void;
  onClose: () => void;
}) {
  const { line, path } = entry;
  const lookup = useRef<HTMLInputElement>(null);
  useImperativeHandle(inputRef, () => lookup.current!, []);
  const usageError = useId();
  const [picked, setPicked] = useState<Candidate | null>(null);
  const candidate = requestedPartNumber?.trim().toUpperCase() || picked?.partno;
  const cyclic = !!candidate && path.slice(0, -1).includes(candidate);
  const [quantity, setQuantity] = useState('');
  const [failure, setFailure] = useState('');
  const [details, setDetails] = useState<{
    part: PickedPart;
    sourceUnit: string;
    unit: string;
    partKind: string;
    hasChildren: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!candidate || cyclic) return;
    const task = new AbortController();
    void Promise.all([
      // A part ECN has no pc/MRP master until approval. Use only the values
      // confirmed by its save receipt, then recheck the ECN on the server.
      picked?.proposed && picked.partno === candidate
        ? Promise.resolve({
            parent_part_number: candidate,
            description: picked.proposed.description,
            unit: picked.proposed.unit,
            part_category: picked.proposed.part_type,
            part_kind: picked.proposed.part_kind,
            source_lines: [],
            draft: null,
          })
        : openBom(authority, candidate, task.signal),
      line.unit
        ? Promise.resolve(line.unit)
        : openBom(authority, line.part_number, task.signal).then((bom) => bom.unit ?? ''),
    ])
      .then(([result, sourceUnit]) => {
        if (task.signal.aborted) return;
        setDetails({
          part: {
            partno: result.parent_part_number,
            descript: result.description || picked?.descript || '',
            parttype: result.part_category ?? picked?.parttype ?? '',
          },
          sourceUnit: sourceUnit.trim(),
          unit: (result.unit ?? picked?.purchase_sizing?.stock_unit ?? '').trim(),
          partKind: result.part_kind ?? '',
          hasChildren: !!(result.source_lines.length || result.draft?.lines.length),
        });
      })
      .catch((e) => {
        if (!task.signal.aborted)
          setFailure(e instanceof Error ? e.message : 'Could not look up the replacement part.');
      });
    return () => task.abort();
  }, [authority, candidate, cyclic, picked, line.part_number, line.unit, retry]);

  function choose(part: Candidate | null) {
    setQuantity('');
    setDetails(null);
    setFailure('');
    setPicked(part ? { ...part } : null);
  }
  async function resumeDraft(partno: string, signal: AbortSignal) {
    const result = await readBomWorkspace(
      authority,
      { action: 'part_detail', part_number: partno },
      signal,
    );
    if (signal.aborted || result.part_number !== partno || result.current) return false;
    const draft = result.draft;
    if (
      draft &&
      draft.part_number === partno &&
      !draft.before &&
      draft.mode !== 'edit' &&
      draft.status !== 'returned'
    ) {
      choose({
        partno,
        descript: draft.proposed.description,
        parttype: draft.proposed.part_type ?? '',
        proposed: draft.proposed,
        request: { kind: 'part', proposal_id: draft.proposal_id },
        verified: draft.status === 'verified',
      });
      return true;
    }
    if (!result.has_bom_draft) return false;
    choose({ partno, descript: '', parttype: '', request: { kind: 'bom' } });
    return true;
  }
  const savedUnit = line.savedStockUnit ?? details?.sourceUnit;
  const missingUnitPart =
    details && candidate && Boolean(savedUnit) !== Boolean(details.unit)
      ? details.unit
        ? line.part_number
        : candidate
      : null;
  function apply() {
    if (
      !details ||
      details.part.partno !== candidate ||
      cyclic ||
      missingUnitPart ||
      lineQuantity(quantity) === null
    )
      return;
    onChange({
      ...replacementLine(line, details.part, quantity, details.unit, details.sourceUnit),
      part_kind: details.partKind,
      has_children: details.hasChildren,
      ...(picked?.request && {
        component_request: picked.request,
        component_requirement: picked.verified ? ('capture' as const) : ('approval' as const),
      }),
    });
    onClose();
  }
  return (
    <div
      className="bom-replace"
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {!requestedPartNumber && (
        <div
          className="bom-replace-choice"
          onChangeCapture={(event) => {
            if (picked && event.target === lookup.current) choose(null);
          }}
        >
          <p className="bom-replace-hint">
            Use an existing number to change this line. New parts and BOMs are saved separately.
          </p>
          <BomPartPicker
            label="Replacement part"
            inputRef={lookup}
            owner={owner}
            onAccessLost={authority.onAccessLost}
            onPick={choose}
            onMissingNumber={resumeDraft}
          />
          <CreateBomComponent
            owner={owner}
            authority={authority}
            original={line.has_children ? line.part_number : undefined}
            onPick={(partno, request, proposed, submitted) =>
              choose({
                partno,
                request,
                proposed,
                submitted,
                descript: proposed?.description ?? '',
                parttype: proposed?.part_type ?? '',
              })
            }
          />
        </div>
      )}
      {cyclic && <p role="alert">Choose a component outside this parent path.</p>}
      {failure && (
        <p role="alert">
          {failure}{' '}
          {candidate && (
            <button
              className="bom-link"
              onClick={() => {
                setFailure('');
                setRetry((n) => n + 1);
              }}
            >
              Retry lookup
            </button>
          )}
        </p>
      )}
      {candidate && !cyclic && !details && !failure && <p role="status">Looking up {candidate}…</p>}
      {details && details.part.partno === candidate && !cyclic && (
        <>
          <div className="bom-replace-candidate">
            <p>
              {line.part_number} · {line.quantity} {details.sourceUnit} per parent →{' '}
              <strong>{candidate}</strong>
            </p>
            {details.part.descript && (
              <p className="bom-replacement-description">{details.part.descript}</p>
            )}
            {picked?.request && (
              <p role="status">
                {picked.submitted ? 'Sent to ECNs.' : 'Saved separately in Engineering.'} Apply to
                change this BOM line. Cancel keeps {candidate}.
              </p>
            )}
          </div>
          {missingUnitPart ? (
            <p role="alert">
              {missingUnitPart} has no stock unit. Set its stock unit in Engineering → Parts before
              replacing this component.
            </p>
          ) : (
            <>
              <label>
                Usage per parent ({details.unit || 'unit unspecified'})
                <input
                  autoFocus
                  required
                  value={quantity}
                  aria-invalid={quantity !== '' && lineQuantity(quantity) === null}
                  aria-describedby={
                    quantity !== '' && lineQuantity(quantity) === null ? usageError : undefined
                  }
                  inputMode="decimal"
                  onChange={(e) => setQuantity(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      apply();
                    }
                  }}
                />
              </label>
              {quantity !== '' && lineQuantity(quantity) === null && (
                <p id={usageError} role="alert">
                  Enter a number that fits the quantity field. Very small amounts can round to zero.
                </p>
              )}
              {details.unit &&
                details.unit.toUpperCase() === details.sourceUnit.toUpperCase() &&
                lineQuantity(line.quantity) !== null && (
                  <button
                    type="button"
                    className="bom-link bom-use-quantity"
                    title="Copy the current usage to the replacement"
                    onClick={() => setQuantity(line.quantity)}
                  >
                    Use {line.quantity} {details.unit}
                  </button>
                )}
              <button
                type="button"
                className="workspace-primary"
                disabled={lineQuantity(quantity) === null}
                onClick={apply}
              >
                Apply replacement
              </button>
            </>
          )}
        </>
      )}
      <button type="button" className="bom-link" onClick={onClose}>
        Cancel replacement
      </button>
    </div>
  );
}
