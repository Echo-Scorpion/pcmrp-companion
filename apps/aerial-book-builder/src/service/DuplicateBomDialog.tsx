import { revisionName } from './bomRevisionLabel';
import { useEffect, useId, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { openBom, type EngineeringBom } from './engineeringBomClient';
import { BomNumberInUse, changeBomWorkspace } from './engineeringWorkspaceClient';
import { copyDescriptionIssue, copyNumberIssue } from './assemblyCopyIdentity';
import { BomPartPicker } from './BomPartPicker';
import { DirectCopyPreview, type CopyStart, type MarkedBranch } from './DirectCopyPreview';
import type { LookupOwner } from './inventoryLookup';
import './duplicateBom.css';

type Props = {
  authority: Parameters<typeof openBom>[0];
  owner?: LookupOwner;
  partNumber: string;
  onClose: () => void;
  onOpen: (newPart: string) => void;
  editDescription?: boolean;
  onSeparate?: (start: CopyStart) => void;
};

export default function DuplicateBomDialog({
  authority,
  owner,
  partNumber: initialPart,
  onClose,
  onOpen,
  editDescription = false,
  onSeparate,
}: Props) {
  const [partNumber, setPartNumber] = useState(initialPart);
  const [source, setSource] = useState<EngineeringBom>();
  const [number, setNumber] = useState('');
  const [taken, setTaken] = useState('');
  const numberId = useId();
  const descriptionId = useId();
  const [description, setDescription] = useState('');
  const [marked, setMarked] = useState<MarkedBranch[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!partNumber) return;
    const controller = new AbortController();
    void openBom(authority, partNumber, controller.signal)
      .then((bom) => {
        if (controller.signal.aborted) return;
        setSource(bom);
        setDescription(bom.description);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : 'Could not open the source BOM.');
      });
    return () => {
      controller.abort();
      saving.current?.abort();
    };
  }, [authority, partNumber]);
  useEffect(() => {
    if (source && !busy) input.current?.focus();
  }, [source, busy]);

  function chooseSource(part: string) {
    if (busy || part === partNumber) return;
    setError('');
    setDescription('');
    setMarked([]);
    setSource(undefined);
    setPartNumber(part);
  }

  const target = editDescription ? partNumber : number.trim().toUpperCase();
  const lines = source?.draft?.lines ?? source?.source_lines ?? [];
  const count = lines.length;
  const numberIssue = editDescription
    ? undefined
    : target && taken === target
      ? 'This number is already in use. Choose another.'
      : copyNumberIssue(
          target,
          target === partNumber || lines.some((line) => line.part_number === target),
        );
  const descriptionIssue = source && copyDescriptionIssue(description);
  const canSubmit =
    !!source &&
    !marked.length &&
    !busy &&
    !descriptionIssue &&
    !numberIssue &&
    (editDescription ? description.trim() !== source.description : !!count);
  async function submit() {
    if (!source || !canSubmit || saving.current) return;
    const action = new AbortController();
    saving.current = action;
    setBusy(true);
    setError('');
    const fields = {
      parent_part_number: partNumber,
      source_revision: source.source_revision,
      source_fingerprint: source.source_fingerprint,
      expected_revision: source.draft?.revision ?? 0,
      description: description.trim(),
    };
    try {
      const receipt = await changeBomWorkspace(
        authority,
        editDescription
          ? { action: 'describe_design', ...fields }
          : { action: 'duplicate', new_part_number: target, ...fields },
        action.signal,
      );
      if (
        receipt.parents.length !== 1 ||
        receipt.parents[0] !== target ||
        receipt.status !== 'preliminary'
      )
        throw new Error(
          'The service could not confirm the saved BOM. Reopen the catalog to check it.',
        );
      if (!action.signal.aborted) onOpen(target);
    } catch (cause) {
      if (!action.signal.aborted && !editDescription && cause instanceof BomNumberInUse)
        setTaken(target);
      else if (!action.signal.aborted)
        setError(cause instanceof Error ? cause.message : 'Could not save this design.');
    } finally {
      saving.current = null;
      if (!action.signal.aborted) setBusy(false);
    }
  }
  return (
    <LookupDialog
      closeLabel="Close dialog"
      title={editDescription ? 'Edit assembly description' : 'Duplicate BOM'}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="duplicate-bom-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {owner && (
          <BomPartPicker
            label="BOM to duplicate"
            owner={owner}
            disabled={busy}
            onAccessLost={authority.onAccessLost}
            onPick={(row) => chooseSource(row.partno)}
            onExactNumber={chooseSource}
          />
        )}
        {partNumber && (
          <div className="duplicate-bom-source">
            <Copy aria-hidden size={18} />
            <div>
              <strong>{partNumber}</strong>
              {source && (
                <>
                  <span>{source.description}</span>
                  <small>
                    {source.draft
                      ? revisionName(source.draft.revision_label)
                      : 'pc/MRP source · Revision ' + (source.source_revision || 'unrecorded')}{' '}
                    · {count} direct {count === 1 ? 'component' : 'components'}
                  </small>
                </>
              )}
            </div>
          </div>
        )}
        {owner && source && !count && (
          <p role="alert">This BOM has no components. Choose another assembly.</p>
        )}
        {!editDescription && (
          <div>
            <label htmlFor={numberId}>New assembly part number</label>
            <input
              id={numberId}
              ref={input}
              required
              maxLength={31}
              value={number}
              onChange={(e) => {
                setError('');
                setNumber(e.target.value);
              }}
              aria-invalid={!!number && !!numberIssue}
              aria-describedby={numberId + '-hint'}
              disabled={busy}
              autoComplete="off"
            />
            <small id={numberId + '-hint'} role="status">
              {(number && numberIssue) ||
                'Choose an unused number for the new assembly. The original stays unchanged.'}
            </small>
          </div>
        )}
        <div>
          <label htmlFor={descriptionId}>Assembly description</label>
          <input
            id={descriptionId}
            ref={editDescription ? input : undefined}
            required
            maxLength={90}
            value={description}
            onChange={(e) => {
              setError('');
              setDescription(e.target.value);
            }}
            aria-invalid={!!descriptionIssue}
            aria-describedby={descriptionIssue ? descriptionId + '-issue' : undefined}
            disabled={!source || busy}
          />
          {descriptionIssue && (
            <small id={descriptionId + '-issue'} role="status">
              {descriptionIssue}
            </small>
          )}
        </div>
        {!editDescription && source && (
          <DirectCopyPreview
            mode="duplicate"
            lines={lines}
            target={target}
            disabled={busy}
            marked={marked}
            onMark={setMarked}
            onContinue={
              onSeparate && !source.draft
                ? () =>
                    onSeparate({
                      source: partNumber,
                      revision: source.source_revision,
                      number: target,
                      description: description.trim(),
                      marked,
                    })
                : undefined
            }
          />
        )}
        {error && (
          <p role="alert" className="bom-error">
            {error}
          </p>
        )}
        <footer>
          <button type="button" className="settings-button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="workspace-primary" disabled={!canSubmit}>
            {busy ? 'Saving…' : editDescription ? 'Save description' : 'Create duplicate'}
          </button>
        </footer>
      </form>
    </LookupDialog>
  );
}
