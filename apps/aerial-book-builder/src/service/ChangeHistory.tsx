import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Search, X } from 'lucide-react';
import { compareDesktopVersions } from '../lib/desktopVersion';
import { compileSearch } from '../lib/search';
import { releases } from './changeHistory.json';
import './changeHistory.css';

const dateFormat = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const history = releases.map((release) => ({
  ...release,
  displayDate: dateFormat.format(new Date(release.date)),
}));

export function ChangeHistory({ version, onDismiss }: { version: string; onDismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  // A pending update never supplies the running version or the notes.
  const available = useMemo(
    () => history.filter((item) => compareDesktopVersions(item.version, version) <= 0),
    [version],
  );
  const shown = useMemo(() => {
    const match = compileSearch(query);
    return available.flatMap((item) => {
      if (selected && selected !== item.version) return [];
      const changes = item.changes.filter(({ area, text }) =>
        match(
          'v' + item.version,
          item.version,
          item.title,
          item.edition,
          item.date,
          item.displayDate,
          area,
          text,
        ),
      );
      return changes.length ? [{ ...item, changes }] : [];
    });
  }, [available, query, selected]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    field.current?.focus({ preventScroll: true });
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [query, selected]);
  function dismiss() {
    dialog.current?.close();
    onDismiss();
  }
  function clear() {
    setQuery('');
    setSelected('');
    field.current?.focus();
  }
  return createPortal(
    <dialog
      className="change-history"
      aria-label="What's new"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      <header>
        <div>
          <h2>What's new</h2>
          <p>Companion v{version} · Some features depend on your access and company settings.</p>
        </div>
        <button
          type="button"
          className="changes-dismiss"
          aria-label="Close changelog"
          title="Close (Esc)"
          onClick={dismiss}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <div className="changes-tools">
        <label>
          <Search aria-hidden="true" size={17} />
          <input
            ref={field}
            type="search"
            aria-label="Search changes"
            placeholder="Search by screen, change or version"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <select
          value={selected}
          aria-label="Filter by version"
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">All versions</option>
          {available.map((item) => (
            <option key={item.version} value={item.version}>
              v{item.version}
              {item.version === version ? ' (running)' : ''}
            </option>
          ))}
        </select>
      </div>
      <div
        className="changes-list"
        ref={list}
        tabIndex={0}
        role="region"
        aria-label="Version history"
      >
        {available[0]?.version !== version && (
          <p className="changes-unlisted">
            No notes are included for v{version}. Earlier entries are listed when available.
          </p>
        )}
        {!shown.length && available.length > 0 && (
          <div className="changes-empty">
            <h3>No matching changes</h3>
            <p>Try a screen name or clear the version filter.</p>
            <button type="button" onClick={clear}>
              Clear filters
            </button>
          </div>
        )}
        {shown.map((item) => (
          <article key={item.version} aria-label={'Version ' + item.version}>
            <div className="changes-edition">
              <strong>v{item.version}</strong>
              <time dateTime={item.date}>{item.displayDate}</time>
              {item.edition && <small>{item.edition}</small>}
              {item.version === version && (
                <span>
                  <Check size={15} aria-hidden="true" />
                  Running version
                </span>
              )}
            </div>
            <div className="changes-copy">
              <h3>{item.title}</h3>
              <ul>
                {item.changes.map(({ area, text }) => (
                  <li key={area + '/' + text}>
                    <strong>{area}</strong> {text}
                  </li>
                ))}
              </ul>
            </div>
          </article>
        ))}
      </div>
      <footer>
        <span role="status">
          {shown.length} {shown.length === 1 ? 'version' : 'versions'}
          {query || selected ? ' found' : ' · Includes trial builds'}
        </span>
        {(query || selected) && shown.length > 0 && (
          <button type="button" onClick={clear}>
            Clear filters
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  );
}
