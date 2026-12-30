import { useEffect, useState } from 'react';
import type { BookUnits, BookWorkResponse } from './generated/types.gen';
import { preparationId } from './bookInspection';
import {
  notesKey,
  readNotes,
  reviewUnit,
  sectionName,
  updateNotes,
  type Notes,
} from './bookPreferences';

type Review = ReturnType<typeof reviewUnit>;
type Edit = (action: (notes: Notes) => Notes) => void;

function Explain({ row, save, disabled }: { row: Review; save: Edit; disabled: boolean }) {
  const [reason, setReason] = useState(row.saved ?? '');
  const write = (text: string) =>
    save((current) => {
      const rest = current.exceptions.filter((item) => item.unit !== row.key);
      return { ...current, exceptions: text ? [...rest, { unit: row.key, reason: text }] : rest };
    });
  return (
    <div className="book-unit-note">
      <label className="book-field">
        Exception for {row.unit.part_number}
        <input
          className="book-input"
          maxLength={300}
          placeholder="Why is this Book different?"
          value={reason}
          disabled={disabled}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <button
        className="book-btn"
        disabled={disabled || !reason.trim() || reason.trim() === row.saved}
        type="button"
        onClick={() => write(reason.trim())}
      >
        Save exception
      </button>
      {row.saved && (
        <button
          className="book-text-btn"
          disabled={disabled}
          type="button"
          onClick={() => write('')}
        >
          Remove note
        </button>
      )}
    </div>
  );
}

function Settings({ row, save, disabled }: { row: Review; save: Edit; disabled: boolean }) {
  const { unit, selected, usual, reference } = row;
  const change = (reset: boolean) =>
    save((current) => {
      const rest = current.usual.filter((item) => item.family !== selected.family);
      return { ...current, usual: reset ? rest : [...rest, selected] };
    });
  return (
    <div className="book-unit-settings">
      <p>
        Packet {unit.packet} {unit.sales_order && ' · Order ' + unit.sales_order} ·{' '}
        {reference
          ? 'My usual set for ' + unit.family + ' · ' + reference.preparation.slice(0, 10)
          : 'Book defaults for ' + (unit.family || unit.unit_type)}
      </p>
      <div className="book-unit-choices">
        {(
          [
            ['Usual', usual],
            ['This Book', selected],
          ] as const
        ).map(([label, choice]) => (
          <div key={label}>
            <strong>{label}</strong>
            <p>{choice.sections.map(sectionName).join(', ') || 'No sections selected'}</p>
            <p>Work Orders · {choice.work.join(', ') || 'None'}</p>
            {choice.sections.includes('shipout') && (
              <p>
                Shipout ·{' '}
                {choice.ship === null
                  ? 'By description'
                  : choice.ship.join(', ') || 'No types selected'}
              </p>
            )}
          </div>
        ))}
      </div>
      {!!row.changes.length && (
        <Explain
          key={JSON.stringify([row.key, row.saved])}
          row={row}
          save={save}
          disabled={disabled}
        />
      )}
      <div className="book-inspect-actions">
        {unit.family && reference?.preparation !== selected.preparation && (
          <button
            disabled={disabled}
            className="book-text-btn"
            type="button"
            onClick={() => change(false)}
          >
            Use as my usual set
          </button>
        )}
        {reference && (
          <button
            disabled={disabled}
            className="book-text-btn"
            type="button"
            onClick={() => change(true)}
          >
            Use Book defaults
          </button>
        )}
      </div>
    </div>
  );
}

export default function BookSectionsReview({
  book,
  details,
}: {
  book: BookWorkResponse;
  details: BookUnits;
}) {
  const key = notesKey(book.context, 'sections');
  const [notes, setNotes] = useState(() => readNotes(key));
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(50);
  const [onlyChanges, setOnlyChanges] = useState(false);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (!event.key || event.key === key) setNotes(readNotes(key));
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [key]);
  const save: Edit = (action) => {
    setFailed(false);
    setBusy(true);
    void updateNotes(key, action)
      .then(setNotes, () => setFailed(true))
      .finally(() => setBusy(false));
  };
  const id = preparationId(book);
  const rows = details.units.map((unit) => reviewUnit(unit, details, id, notes));
  const departures = rows.filter((row) => row.changes.length);
  const visible = onlyChanges ? departures : rows;
  return (
    <>
      <p className="book-inspect-summary">
        <strong>
          {departures.length} {departures.length === 1 ? 'departure' : 'departures'}
        </strong>{' '}
        · {rows.length - departures.length} match
      </p>
      <p>
        Compare each model with Book defaults or your usual set. References and exceptions stay on
        this device for your sign-in. They never change a Book or create a shipment.
      </p>
      {(!notes || failed) && (
        <p role="status">
          {!notes
            ? 'Local notes unavailable. Showing Book defaults.'
            : 'Could not save this local change. Your Book is unchanged.'}
        </p>
      )}
      <label className="book-unit-filter">
        <input
          type="checkbox"
          checked={onlyChanges}
          onChange={(event) => {
            setOnlyChanges(event.target.checked);
            setLimit(50);
          }}
        />
        Departures only
      </label>
      <div
        className="book-check-list"
        role="region"
        aria-label="Models and exceptions"
        tabIndex={0}
      >
        {!visible.length && <p>No departures in this review.</p>}
        {visible.slice(0, limit).map((row) => (
          <details
            className="book-unit"
            key={JSON.stringify([row.unit.packet, row.unit.part_number])}
          >
            <summary>
              <strong>{row.unit.part_number}</strong> ·{' '}
              <span data-issue={!!row.changes.length}>{row.changes.join(' · ') || 'Matches'}</span>
              {row.saved && ' · Exception saved'}
            </summary>
            <Settings row={row} disabled={busy || !notes} save={save} />
          </details>
        ))}
        {limit < visible.length && (
          <button type="button" className="book-text-btn" onClick={() => setLimit(limit + 50)}>
            Show more units ({limit} of {visible.length})
          </button>
        )}
      </div>
    </>
  );
}
