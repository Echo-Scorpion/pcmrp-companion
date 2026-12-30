import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { useUiText } from './interfaceLanguage';

export function BookSelectionGuide({
  sales,
  find,
  enter,
  disabled,
}: {
  sales: boolean;
  find: () => void;
  enter: () => void;
  disabled: boolean;
}) {
  const t = useUiText();
  return (
    <div className="book-selection-guide">
      <p>
        {sales
          ? t('Check an order to preview all its units. Search by customer, part or order number.')
          : t(
              'Search for an aerial by number or description. Check the units you need, then choose Done.',
            )}
      </p>
      <div className="book-guide-actions">
        <button className="book-btn" type="button" disabled={disabled} onClick={find}>
          <Search size={15} aria-hidden="true" />
          {sales ? t('Find an order') : t('Find an aerial')}
        </button>
        <button
          className="book-btn book-btn-quiet"
          type="button"
          disabled={disabled}
          onClick={enter}
        >
          {t('Paste numbers')}
        </button>
      </div>
      <p>
        {t(
          'Shift-click to select a range. Review the parts and warnings before you build a PDF or print.',
        )}
      </p>
    </div>
  );
}

type Props = {
  numbers: string[];
  sales: boolean;
  disabled: boolean;
  clearDisabled: boolean;
  clear: () => void;
  remove: (numbers: string[]) => void;
};

// The picker can be filtered or on a different page. Keep the full selection
// in its original order and leave the active search alone when removing a unit.
export function BookSelectedNumbers({
  numbers,
  sales,
  disabled,
  clearDisabled,
  clear,
  remove,
}: Props) {
  const t = useUiText();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const nextFocus = useRef<number | null>(null);
  const term = query.trim().toUpperCase();
  const visible = open ? numbers.filter((number) => number.toUpperCase().includes(term)) : [];
  useLayoutEffect(() => {
    if (nextFocus.current === null) return;
    const buttons = list.current?.querySelectorAll('button');
    const next = buttons?.[Math.min(buttons.length - 1, nextFocus.current)];
    nextFocus.current = null;
    (next ?? filter.current)?.focus();
  }, [numbers]);
  return (
    <div className="book-selected-numbers">
      <div className="book-selected-count">
        <button
          className="book-text-btn"
          type="button"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronDown size={15} aria-hidden="true" />
          ) : (
            <ChevronRight size={15} aria-hidden="true" />
          )}
          {t('{count} selected').replace('{count}', String(numbers.length))}
        </button>
        <button className="book-text-btn" type="button" disabled={clearDisabled} onClick={clear}>
          {t('Clear selection')}
        </button>
      </div>
      <div id={id} hidden={!open}>
        <label className="book-field">
          {sales ? t('Find a selected order') : t('Find a selected aerial')}
          <input
            type="search"
            className="book-input"
            ref={filter}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {!visible.length && open && <p role="status">{t('No match in this selection.')}</p>}
        <ol ref={list} aria-label={sales ? t('Orders in this Book') : t('Aerials in this Book')}>
          {visible.map((number, index) => (
            <li key={number}>
              <span>{number}</span>
              <button
                className="book-text-btn"
                type="button"
                disabled={disabled}
                aria-label={t('Remove {number} from this Book').replace('{number}', () => number)}
                onClick={() => {
                  nextFocus.current = index;
                  remove(numbers.filter((id) => id !== number));
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
