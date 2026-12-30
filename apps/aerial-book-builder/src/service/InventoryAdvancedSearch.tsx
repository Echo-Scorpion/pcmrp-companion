import { invalidStockRange } from './inventoryLookup';
import { useId, useState } from 'react';
import type { InventoryQuery, ServiceContext } from './generated/types.gen';
import { InventorySavedSearches } from './InventorySavedSearches';
import { InventorySearchFields } from './InventorySearchFields';
import { LookupDialog } from './LookupDialog';

export default function InventoryAdvancedSearch({
  initial,
  context,
  onApply,
  onClose,
}: {
  initial: InventoryQuery;
  context?: ServiceContext;
  onApply: (q: InventoryQuery) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const hint = useId();
  const invalid = invalidStockRange(draft);
  return (
    <LookupDialog title="Advanced inventory search" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) onApply(draft);
        }}
      >
        <label>
          Part number or description
          <input
            type="search"
            autoFocus
            maxLength={256}
            value={draft.search ?? ''}
            aria-describedby={hint}
            placeholder="For example, *UPR* & *CIS*"
            onChange={(e) => setDraft({ ...draft, search: e.target.value })}
          />
        </label>
        <p id={hint} className="mt-1 text-sm text-steel">
          Try <strong>bracket</strong> for one word. Use <strong>*UPR* &amp; *CIS*</strong> to find
          parts that contain both UPR and CIS.
        </p>
        <InventorySearchFields query={draft} onChange={setDraft} />
        {context && (
          <InventorySavedSearches
            context={context}
            query={draft}
            onRun={onApply}
            onEdit={setDraft}
          />
        )}
        {invalid && <p role="alert">Enter a minimum less than or equal to the maximum.</p>}
        <button type="submit" disabled={invalid} className="workspace-primary">
          Show matching parts
        </button>
      </form>
    </LookupDialog>
  );
}
