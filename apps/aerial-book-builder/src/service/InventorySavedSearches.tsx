import { useContext, useState } from 'react';
import { Bookmark } from 'lucide-react';
import type { InventoryQuery, ServiceContext } from './generated/types.gen';
import { inventorySearches, type SavedSearch } from './inventorySearches';
import { PartTypePaletteContext } from './partTypePalette';

type Props = {
  context: ServiceContext;
  query: InventoryQuery;
  onRun: (criteria: InventoryQuery) => void;
  onEdit: (criteria: InventoryQuery) => void;
};

function read(context: ServiceContext) {
  try {
    return inventorySearches(window.localStorage, context).list();
  } catch {
    return null;
  }
}

export function InventorySavedSearches(props: Props) {
  return <SearchList key={JSON.stringify(props.context)} {...props} />;
}

function SearchList({ context, query, onRun, onEdit }: Props) {
  const [entries, setEntries] = useState(() => read(context));
  const [name, setName] = useState('');
  const [selection, setSelection] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const types = useContext(PartTypePaletteContext);
  const selected = entries?.find((entry) => entry.name === selection);
  const typeColumn = selected?.criteria.column_filters?.parttype;
  const names = new Set([
    selected?.criteria.type_filter,
    ...(typeColumn?.type === 'set' ? typeColumn.values : []),
  ]);
  const missing = [...names].filter(
    (v) => v && !types?.some((type) => type.name.toUpperCase() === String(v).toUpperCase()),
  );

  function change(action: 'save' | 'remove') {
    try {
      const searches = inventorySearches(window.localStorage, context);
      const rows = action === 'save' ? searches.save(name, query) : searches.remove(selection);
      setEntries(rows);
      setSelection(action === 'save' ? name.trim() : '');
      if (action === 'save') setName('');
      setConfirm(false);
      setError('');
    } catch (problem) {
      setError(
        problem instanceof Error &&
          !(problem instanceof DOMException || problem instanceof SyntaxError)
          ? problem.message
          : 'Device storage is unavailable. Your filters are still here.',
      );
    }
  }
  function apply(entry: SavedSearch, edit: boolean) {
    setError('');
    setConfirm(false);
    if (edit) onEdit(entry.criteria);
    else onRun(entry.criteria);
  }
  return (
    <details className="inventory-saved-searches">
      <summary>My saved searches</summary>
      {entries === null ? (
        <p role="alert">Saved searches are unavailable on this device. You can still search.</p>
      ) : (
        <>
          <p>
            Only filters and sorting are saved for you on this device. Run a search to see current
            results.
          </p>
          {entries.length > 0 && (
            <div className="lookup-searchbar">
              <label>
                Saved search
                <select
                  value={selection}
                  onChange={(e) => {
                    setSelection(e.target.value);
                    setConfirm(false);
                    setError('');
                  }}
                >
                  <option value="">Choose a search</option>
                  {entries.map((row) => (
                    <option key={row.name} value={row.name}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!selected}
                onClick={() => selected && apply(selected, false)}
              >
                Run search
              </button>
              <button
                type="button"
                disabled={!selected}
                onClick={() => selected && apply(selected, true)}
              >
                Load filters
              </button>
              {confirm ? (
                <>
                  <button type="button" onClick={() => change('remove')}>
                    Confirm removal
                  </button>
                  <button type="button" onClick={() => setConfirm(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" disabled={!selected} onClick={() => setConfirm(true)}>
                  Remove
                </button>
              )}
            </div>
          )}
          {missing.length > 0 && (
            <p role="status" className="text-warning">
              Check the saved part type {missing.join(', ')}. It may have been renamed. This search
              keeps the exact filter.
            </p>
          )}
          <div className="lookup-searchbar">
            <label>
              Search name
              <input
                value={name}
                maxLength={64}
                placeholder="Zero stock at bench"
                onChange={(e) => {
                  setName(e.target.value);
                  setError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    change('save');
                  }
                }}
              />
            </label>
            <button type="button" disabled={!name.trim()} onClick={() => change('save')}>
              <Bookmark size={15} aria-hidden /> Save search
            </button>
          </div>
          {error && (
            <p role="alert" className="text-warning">
              {error}
            </p>
          )}
        </>
      )}
    </details>
  );
}
