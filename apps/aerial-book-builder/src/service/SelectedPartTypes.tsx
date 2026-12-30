import { PartNumberLink } from './PartNumberLink';
import { PolicyPreviewPanel } from './PolicyPreviewPanel';
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PartTypePaletteContext } from './partTypePalette';
import type { InventoryResponse } from './generated/types.gen';
import {
  assignmentRevision,
  maxClassificationParts,
  type BookPolicyOrigin,
  type PolicyCommands,
} from './policyCommands';

// Registry names must contain a non-whitespace character. An empty value clears an override.
const noSelection = ' ';

type Props = {
  parts: string[];
  view: InventoryResponse;
  policyRevision?: string;
  commands: PolicyCommands;
  onClear: () => void;
  onApplied?: () => void;
  onRetained?: (id: string) => void;
  book?: BookPolicyOrigin;
};

export function SelectedPartTypes(props: Props) {
  if (!props.parts.length) return null;
  // Any membership change requires the operator to choose the target against the new set.
  const identity = JSON.stringify([
    props.view.context,
    props.view.generation_id,
    props.book?.preparation_id,
    props.parts,
  ]);
  return <Assignment key={identity} {...props} />;
}

function Assignment({
  parts,
  view,
  commands,
  onClear,
  onApplied,
  onRetained,
  book,
  policyRevision: displayedRevision,
}: Props) {
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const types = useContext(PartTypePaletteContext);
  const state = useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const policyRevision = assignmentRevision(view, state, displayedRevision);
  const [choice, setChoice] = useState<{ value: string; revision: string } | null>(null);
  const stale = !!choice && choice.revision !== policyRevision;
  const value = stale ? noSelection : (choice?.value ?? noSelection);
  const permitted =
    !!types &&
    value !== noSelection &&
    parts.length <= maxClassificationParts &&
    !state.pending.length &&
    !state.busy &&
    !state.storageError &&
    ((value === '' && view.role === 'Administrator') || types.some((type) => type.name === value));
  return (
    <form
      aria-label="Assign selected part types"
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-y border-surface-3 bg-surface-2 px-4 py-2 text-sm"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!permitted || !choice) return;
        const result = await commands.submit(
          { kind: 'classify-selection', part_numbers: parts, ticket_type: value || null },
          choice.revision,
          view.context,
          { book, onRetained },
        );
        if (result === 'applied' && active.current) {
          setChoice((current) => (current === choice ? null : current));
          onApplied?.();
        }
      }}
    >
      <details className="relative">
        <summary className="cursor-pointer font-semibold">
          {parts.length} {parts.length === 1 ? 'part' : 'parts'} selected
        </summary>
        <ul
          aria-label="Selected part numbers"
          tabIndex={0}
          className="absolute z-20 mt-1 max-h-40 min-w-40 overflow-y-auto rounded border border-surface-3 bg-rivet px-3 py-2 font-mono shadow-lg"
        >
          {parts.map((part) => (
            <li key={part}>
              <PartNumberLink partNumber={part} />
            </li>
          ))}
        </ul>
      </details>
      <label>
        Part type for selected parts
        <select
          className="ml-2 rounded border border-surface-3 bg-rivet p-1 text-lift"
          value={value}
          disabled={
            !types || !policyRevision || state.busy || parts.length > maxClassificationParts
          }
          onChange={(event) => {
            if (policyRevision) setChoice({ value: event.target.value, revision: policyRevision });
          }}
        >
          <option value={noSelection} disabled>
            Choose part type
          </option>
          {view.role === 'Administrator' && <option value="">Use PCMRP classification</option>}
          {types?.map((type) => (
            <option key={type.name} value={type.name}>
              {type.name}
            </option>
          ))}
        </select>
      </label>
      <button
        className="rounded bg-sky px-3 py-1 font-semibold text-graphite disabled:opacity-40"
        disabled={!permitted}
      >
        Apply to {parts.length} {parts.length === 1 ? 'part' : 'parts'}
      </button>
      <button type="button" className="text-sky" onClick={onClear}>
        Clear checkboxes
      </button>
      {permitted && choice && (
        <PolicyPreviewPanel
          view={view}
          edit={{ kind: 'classify-selection', part_numbers: parts, ticket_type: value || null }}
          revision={choice.revision}
        />
      )}
      {!policyRevision ? (
        <span role="status">Updating part types…</span>
      ) : (
        stale && <span role="status">Shared policy changed. Choose the part type again.</span>
      )}
      {parts.length > maxClassificationParts && (
        <span>Select up to {maxClassificationParts} parts per change.</span>
      )}
    </form>
  );
}
