import { catalogSearchDelay } from './catalogSearchDelay';
import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { InventoryLookup } from './InventoryPicker';
import type { LookupOwner } from './inventoryLookup';
import type { PartDetailResult } from './generated/types.gen';
import { changeBomWorkspace, readBomWorkspace } from './engineeringWorkspaceClient';
import { sourceKind } from './engineeringBomLines';
import { EngineeringPartTypeSelect } from './EngineeringPartTypeSelect';
import './duplicateBom.css';

function inventoryProblem(result?: PartDetailResult) {
  if (!result) return '';
  if (!result.current) return 'No inventory item has this part number.';
  if (result.has_bom || result.has_bom_draft)
    return 'This item already has a BOM or a preliminary BOM.';
  if (result.draft?.status === 'submitted' || result.draft?.status === 'approved')
    return 'An active part ECN must finish before you can start this BOM.';
  if (result.has_bom !== false || result.has_bom_draft !== false)
    return 'This service cannot confirm whether this item already has a BOM.';
  return '';
}

export default function NewBomDialog({
  authority,
  owner,
  canAssignType,
  onOpen,
  onUseExisting,
  onClose,
}: {
  authority: Parameters<typeof changeBomWorkspace>[0];
  owner: LookupOwner;
  canAssignType: boolean;
  onOpen: (part: string) => void;
  onUseExisting?: (part: string) => void;
  onClose: () => void;
}) {
  const [number, setNumber] = useState('');
  const [existing, setExisting] = useState(false);
  const [existingNumber, setExistingNumber] = useState('');
  const [browse, setBrowse] = useState(false);
  const [found, setFound] = useState<PartDetailResult>();
  const [lookupFailure, setLookupFailure] = useState<{ target: string; message: string }>();
  const [existingType, setExistingType] = useState<{ number: string; value: string }>();
  const [description, setDescription] = useState('');
  const [unit, setUnit] = useState('EA');
  const [partType, setPartType] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const target = (existing ? existingNumber : number).trim().toUpperCase();
  useEffect(() => {
    if (!existing || !target) return;
    const task = new AbortController();
    const timer = setTimeout(() => {
      void readBomWorkspace(authority, { action: 'part_detail', part_number: target }, task.signal)
        .then((result) => {
          if (task.signal.aborted) return;
          if (result.part_number !== target)
            throw new Error('The inventory selection changed. Search again.');
          setFound(result);
        })
        .catch((e: unknown) => {
          if (!task.signal.aborted)
            setLookupFailure({
              target,
              message: e instanceof Error ? e.message : 'Could not load this part.',
            });
        });
    }, catalogSearchDelay(target));
    return () => {
      clearTimeout(timer);
      task.abort();
    };
  }, [authority, existing, target]);
  const match = existing && found?.part_number === target ? found : undefined;
  const current = match?.current;
  const existingProblem = inventoryProblem(match);
  const selectedType = existing
    ? canAssignType && existingType?.number === target
      ? existingType.value
      : (current?.part_type ?? '')
    : canAssignType
      ? partType
      : '';
  const ready =
    !!target && (existing ? !!current && !existingProblem : !!description.trim() && !!unit.trim());
  function selectNumber(value: string) {
    setExistingNumber(value);
    setFound(undefined);
    setExistingType(undefined);
    setLookupFailure(undefined);
    setError('');
  }
  async function create() {
    if (!ready || pending.current) return;
    const task = new AbortController();
    pending.current = task;
    setBusy(true);
    setError('');
    try {
      const saved = await changeBomWorkspace(
        authority,
        {
          action: 'create_bom',
          new_part_number: target,
          description: current ? current.description : description.trim(),
          unit: current ? (current.unit ?? '') : unit.trim().toUpperCase(),
          part_type: selectedType,
          ...(match ? { existing_source_fingerprint: match.source_fingerprint } : {}),
        },
        task.signal,
      );
      if (
        saved.status !== 'preliminary' ||
        saved.parents.length !== 1 ||
        saved.parents[0] !== target
      )
        throw new Error(
          'The service could not confirm this new BOM. Check the Engineering revision register.',
        );
      if (!task.signal.aborted) onOpen(target);
    } catch (e) {
      if (!task.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not create this BOM.');
    } finally {
      pending.current = null;
      if (!task.signal.aborted) setBusy(false);
    }
  }
  return (
    <LookupDialog
      title="New BOM"
      closeLabel="Close new BOM"
      onClose={() => {
        if (!pending.current) onClose();
      }}
    >
      <form
        className="duplicate-bom-form"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <fieldset className="bom-number-mode" disabled={busy}>
          <legend>Assembly part number</legend>
          <label>
            <input
              type="radio"
              name="bom-number-mode"
              checked={!existing}
              onChange={() => {
                setExisting(false);
                setError('');
              }}
            />
            New number
          </label>
          <label>
            <input
              type="radio"
              name="bom-number-mode"
              checked={existing}
              onChange={() => {
                setExisting(true);
                selectNumber('');
              }}
            />
            Existing inventory item
          </label>
        </fieldset>
        {existing ? (
          <div className="lookup-entry">
            <label htmlFor="existing-bom-number">Existing part number</label>
            <div className="lookup-controls">
              <input
                id="existing-bom-number"
                maxLength={31}
                value={existingNumber}
                disabled={busy}
                onChange={(e) => selectNumber(e.target.value)}
              />
              <button type="button" disabled={busy} onClick={() => setBrowse(true)}>
                <Search size={15} />
                Search inventory
              </button>
            </div>
            {browse && (
              <InventoryLookup
                owner={owner}
                onAccessLost={authority.onAccessLost}
                initial={existingNumber}
                onPick={(r) => {
                  setBrowse(false);
                  selectNumber(r.partno);
                }}
                onClose={() => setBrowse(false)}
              />
            )}
          </div>
        ) : (
          <label>
            New assembly part number
            <input
              value={number}
              maxLength={31}
              required
              disabled={busy}
              onChange={(e) => setNumber(e.target.value)}
            />
          </label>
        )}
        <label>
          Assembly description
          <input
            value={existing ? (current?.description ?? '') : description}
            maxLength={90}
            required={!existing}
            readOnly={existing}
            disabled={busy}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label>
          Stock unit
          <input
            value={existing ? (current?.unit ?? '') : unit}
            maxLength={6}
            required={!existing}
            readOnly={existing}
            disabled={busy}
            onChange={(e) => setUnit(e.target.value)}
          />
        </label>
        <EngineeringPartTypeSelect
          value={selectedType}
          disabled={busy || !canAssignType || (existing && (!current || !!existingProblem))}
          allowAutomatic={!existing || !current?.part_type}
          onChange={existing ? (value) => setExistingType({ number: target, value }) : setPartType}
        />
        {existing && target && !match && (
          <p role="status">
            {lookupFailure?.target === target
              ? lookupFailure.message
              : 'Checking inventory and BOMs…'}
          </p>
        )}
        {existingProblem && (
          <p role="alert">
            {existingProblem}{' '}
            {(match?.has_bom || match?.has_bom_draft) && (
              <button
                type="button"
                onClick={() =>
                  match.has_bom && onUseExisting ? onUseExisting(target) : onOpen(target)
                }
              >
                {!onUseExisting
                  ? 'Open existing BOM'
                  : match.has_bom
                    ? 'Use existing BOM'
                    : 'Use preliminary BOM'}
              </button>
            )}
          </p>
        )}
        {current && !existingProblem && (
          <p>
            Current pc/MRP class · <strong>{sourceKind(current.part_kind)}</strong>.
            {current.part_kind === 'P' &&
              ' Releasing this BOM changes the item to Assembly and makes its components eligible for material planning.'}
          </p>
        )}
        <p>
          {onUseExisting
            ? 'The new number returns to this line. Add components to the new BOM and submit it for ECN approval before submitting the parent.'
            : 'Add components in the editor, then submit the BOM for ECN approval.'}
        </p>
        {error && (
          <p role="alert" className="bom-error">
            {error}
          </p>
        )}
        <footer>
          <button type="button" className="settings-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="workspace-primary" disabled={busy || !ready}>
            {busy ? 'Creating…' : 'Create preliminary BOM'}
          </button>
        </footer>
      </form>
    </LookupDialog>
  );
}
