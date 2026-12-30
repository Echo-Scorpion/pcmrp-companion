import { catalogSearchDelay } from './catalogSearchDelay';
import { prepareRowRange, selectedRowCheckbox } from '../lib/rowSelection';
import { PartNumberLink } from './PartNumberLink';
import { useEffect, useState } from 'react';
import { LookupDialog } from './LookupDialog';
import type { ServiceContext } from './generated/types.gen';
import { searchBookRoots, type BookRootMatches } from './BookAerialPicker.search';
import { usePickerSelection } from './usePickerSelection';

export default function BookAerialPicker({
  context,
  visible,
  selected,
  onSelect,
}: {
  context: ServiceContext;
  visible: boolean;
  selected: string[];
  onSelect: (values: string[], generation: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [browse, setBrowse] = useState(false);
  const [result, setResult] = useState<{ query: string; page?: BookRootMatches } | null>(null);
  const term = query.trim();
  const toggleSelection = usePickerSelection(selected, onSelect);
  useEffect(() => {
    if (!visible || !term) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const page = await searchBookRoots(term, context, controller.signal);
        if (!controller.signal.aborted) setResult({ query: term, page });
      } catch {
        if (!controller.signal.aborted) setResult({ query: term });
      }
    }, catalogSearchDelay(term));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, context, attempt, visible]);
  const current = result?.query === term ? result : null;
  const page = current?.page;
  function toggle(number: string, shift = false) {
    if (page)
      toggleSelection(
        page,
        page.generation,
        page.items.map((part) => part.partno),
        number,
        shift,
      );
  }
  return (
    <fieldset className="open-order-picker space-y-2">
      <legend>Aerials</legend>
      <button type="button" className="lookup-trigger" onClick={() => setBrowse(true)}>
        Search aerials
      </button>
      {browse && (
        <LookupDialog
          title="Find aerials for this Book"
          active={visible}
          onClose={() => setBrowse(false)}
        >
          <label className="order-search">
            Find by aerial part number or description
            <input
              type="search"
              value={query}
              maxLength={256}
              placeholder="Search aerials"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing && page) {
                  const item =
                    page.items.find((row) => row.partno.toUpperCase() === term.toUpperCase()) ??
                    (!page.hasMore && page.items.length === 1 ? page.items[0] : undefined);
                  if (item) {
                    e.preventDefault();
                    toggle(item.partno, e.shiftKey);
                  }
                }
              }}
            />
          </label>
          {!term && (
            <p>
              Enter a number or description. Press Enter on an exact match or Shift-click to select
              a range.
            </p>
          )}
          {term &&
            (!current ? (
              <p role="status">Finding aerials…</p>
            ) : !page ? (
              <p role="alert">
                Aerials could not be loaded.{' '}
                <button
                  type="button"
                  className="book-text-btn"
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Retry search
                </button>
              </p>
            ) : (
              <>
                {!page.items.length && !page.hasMore && <p role="status">No matching aerials.</p>}
                {!!page.items.length && (
                  <p className="book-lookup-help" role="status">
                    {page.items.length} {page.items.length === 1 ? 'match' : 'matches'} shown ·
                    Shift-click for a range
                  </p>
                )}
                <div className="order-results">
                  {page.items.map((part) => (
                    <div
                      key={part.partno}
                      className="order-identity order-choice"
                      data-selected={selected.includes(part.partno)}
                      onMouseDown={prepareRowRange}
                      onClick={(event) => {
                        if (selectedRowCheckbox(event)) toggle(part.partno, event.shiftKey);
                      }}
                    >
                      <input
                        type="checkbox"
                        data-row-checkbox
                        aria-label={`Select aerial ${part.partno}`}
                        checked={selected.includes(part.partno)}
                        onChange={({ nativeEvent }) =>
                          toggle(
                            part.partno,
                            nativeEvent instanceof MouseEvent && nativeEvent.shiftKey,
                          )
                        }
                      />
                      <PartNumberLink className="order-number" partNumber={part.partno} />
                      <span className="order-customer">{part.descript}</span>
                    </div>
                  ))}
                </div>
                {page.hasMore && <p>Type more to narrow the list.</p>}
              </>
            ))}
          <footer>
            <span>{selected.length} selected</span>
            <button type="button" onClick={() => setBrowse(false)}>
              Done
            </button>
          </footer>
        </LookupDialog>
      )}
    </fieldset>
  );
}
