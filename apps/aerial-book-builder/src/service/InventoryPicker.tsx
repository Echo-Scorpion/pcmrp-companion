import { invalidStockRange } from './inventoryLookup';
import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { ArrowRight, Search, SlidersHorizontal } from 'lucide-react';
import type { InventoryQuery, InventoryRow } from './generated/types.gen';
import { LookupDialog } from './LookupDialog';
import { exactPartQuery, lookupInventory, type LookupOwner } from './inventoryLookup';
import { InventorySearchFields } from './InventorySearchFields';
import { InventorySavedSearches } from './InventorySavedSearches';
import { InventoryLookupResults } from './InventoryLookupResults';

type Props = {
  label: string;
  owner: LookupOwner;
  onAccessLost: () => void;
  onPick: (part: InventoryRow) => void;
  onExactNumber?: (part: string) => void;
  onMissingNumber?: (part: string, signal: AbortSignal) => Promise<boolean>;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
};

export function InventoryPicker(props: Props) {
  return <PartEntry key={JSON.stringify([props.owner.context, props.owner.role])} {...props} />;
}

function PartEntry({
  label,
  owner,
  onAccessLost,
  onPick,
  disabled,
  inputRef,
  onExactNumber,
  onMissingNumber,
}: Props) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const id = useId();
  useEffect(() => () => request.current?.abort(), [disabled]);
  function choose(row: InventoryRow) {
    setOpen(false);
    setText('');
    setError('');
    onPick(row);
  }
  function browse() {
    request.current?.abort();
    setBusy(false);
    setOpen(true);
    setError('');
  }
  async function exact() {
    if (disabled || !text.trim() || busy) return;
    if (onExactNumber) {
      onExactNumber(text.trim().toUpperCase());
      setText('');
      return;
    }
    request.current?.abort();
    const task = new AbortController();
    request.current = task;
    setBusy(true);
    setError('');
    try {
      const response = await lookupInventory(
        exactPartQuery(text),
        owner,
        onAccessLost,
        task.signal,
      );
      const match = response.result.items.find(
        (row) => row.partno.toUpperCase() === text.trim().toUpperCase(),
      );
      if (task.signal.aborted) return;
      if (match) choose(match);
      else {
        const resolved = await onMissingNumber?.(text.trim().toUpperCase(), task.signal);
        if (task.signal.aborted) return;
        if (resolved) setText('');
        else setOpen(true);
      }
    } catch (e) {
      if (!task.signal.aborted)
        setError(e instanceof Error ? e.message : 'Inventory lookup failed.');
    } finally {
      if (request.current === task) setBusy(false);
    }
  }
  return (
    <div className="lookup-entry">
      <label htmlFor={id}>{label}</label>
      <div className="lookup-controls">
        <input
          id={id}
          ref={inputRef}
          placeholder="Part number"
          autoComplete="off"
          maxLength={256}
          disabled={disabled}
          value={text}
          onChange={(e) => {
            request.current?.abort();
            setBusy(false);
            setText(e.target.value);
            setError('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void exact();
            }
          }}
        />
        <button
          type="button"
          aria-label={`Use part number for ${label}`}
          title="Use part number"
          disabled={disabled || busy || !text.trim()}
          onClick={() => void exact()}
        >
          <ArrowRight size={16} />
        </button>
        <button type="button" disabled={disabled} onClick={browse}>
          <Search size={15} />
          Search inventory
        </button>
      </div>
      {error && <span role="alert">{error}</span>}
      {open && !disabled && (
        <InventoryLookup
          owner={owner}
          onAccessLost={onAccessLost}
          onPick={choose}
          initial={text}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export function InventoryLookup({
  owner,
  onAccessLost,
  onPick,
  initial = '',
  onClose,
  multiple,
}: {
  owner: LookupOwner;
  onAccessLost: () => void;
  onPick?: (row: InventoryRow) => void;
  initial?: string;
  onClose: () => void;
  multiple?: { excluded: string; onAdd: (parts: InventoryRow[]) => void };
}) {
  const [query, setQuery] = useState<InventoryQuery>({ search: initial });
  const [advanced, setAdvanced] = useState(false);
  const [searchRun, setSearchRun] = useState(0);
  const [basket, setBasket] = useState(new Map<string, InventoryRow>());
  const invalid = invalidStockRange(query);
  const fieldsId = useId();
  return (
    <LookupDialog
      title={multiple ? 'Select inventory parts' : 'Search inventory'}
      onClose={onClose}
    >
      <div className="lookup-searchbar">
        <label>
          Part number or description
          <input
            type="search"
            autoFocus
            placeholder="For example, *UPR* & *CIS*"
            maxLength={256}
            value={query.search ?? ''}
            onChange={(e) => setQuery({ ...query, search: e.target.value })}
          />
        </label>
        <button
          type="button"
          aria-expanded={advanced}
          aria-controls={fieldsId}
          onClick={() => setAdvanced(!advanced)}
        >
          <SlidersHorizontal size={15} />
          Advanced search
        </button>
      </div>
      {advanced && (
        <div id={fieldsId}>
          <InventorySearchFields query={query} onChange={setQuery} />
        </div>
      )}
      <InventorySavedSearches
        context={owner.context}
        query={query}
        onRun={(next) => {
          setQuery(next);
          setSearchRun((run) => run + 1);
        }}
        onEdit={(next) => {
          setQuery(next);
          setAdvanced(true);
        }}
      />
      {invalid ? (
        <p role="alert">Enter a minimum less than or equal to the maximum.</p>
      ) : (
        <InventoryLookupResults
          key={JSON.stringify([owner.context, owner.role, query, searchRun])}
          owner={owner}
          deny={onAccessLost}
          query={query}
          selected={multiple ? basket : undefined}
          excluded={multiple?.excluded}
          onPick={(row) => {
            if (!multiple) {
              onPick?.(row);
              return;
            }
            setBasket((prev) => {
              const next = new Map(prev);
              if (next.has(row.partno)) next.delete(row.partno);
              else next.set(row.partno, row);
              return next;
            });
          }}
        />
      )}
      {multiple && (
        <footer>
          <span>{basket.size} selected</span>
          <button
            type="button"
            className="workspace-primary"
            disabled={!basket.size}
            onClick={() => multiple.onAdd([...basket.values()])}
          >
            Add selected parts
          </button>
        </footer>
      )}
    </LookupDialog>
  );
}
