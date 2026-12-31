import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Files, Search, X } from 'lucide-react';
import { ControlledAccess } from '../ControlledAccess';
import type { ControlledClient } from '../controlledClient';
import type { LibraryItem } from '../controlledLibrary';
import type { InventorySession } from '../inventorySession';
import { useControlledLoad, useControlledTask } from '../useControlledTask';
import { fileSize, fileTypes, type FileType } from './formats';
import { available, copySelections, portraitCopies } from './pick';

type Props = {
  session: InventorySession;
  allowed: FileType[];
  multiple: boolean;
  portraitTargets?: { id: string; name: string }[];
  close: () => void;
  deliver: (files: File[]) => void;
};
type Query = { search: string; offset: number };
type BrowseProps = Omit<Props, 'session' | 'close'> & { client: ControlledClient };
function Results({
  client,
  allowed,
  query,
  change,
  selected,
  toggle,
  multiple,
}: BrowseProps & {
  query: Query;
  change: (q: Query) => void;
  selected: LibraryItem[];
  toggle: (item: LibraryItem) => void;
}) {
  const { data, error, retry } = useControlledLoad((signal) =>
    client.list(
      {
        ...query,
        view: 'catalog',
        state: 'current',
        include_summary: true,
        media_types: allowed,
      },
      signal,
    ),
  );
  if (error)
    return (
      <p role="alert">
        {error}{' '}
        <button type="button" onClick={retry}>
          Retry
        </button>
      </p>
    );
  if (!data) return <p role="status">Searching Documents…</p>;
  const rows = data.items.filter((row) => available(row, allowed));
  return (
    <>
      <div className="cd-picker-list" role="group" aria-label="Current approvals">
        {rows.length === 0 && <p>No current approvals match these file types and search terms.</p>}
        {rows.map((item) => {
          const { code, label, title, revision } = item.publication;
          const file = item.card!.file!;
          const folder = item.card?.organization?.folder;
          const marked = selected.some(
            ({ publication: p }) => p.code === code && p.revision === revision,
          );
          return (
            <label key={code}>
              <input
                type={multiple ? 'checkbox' : 'radio'}
                name="approved-attachment"
                checked={marked}
                onChange={() => toggle(item)}
              />
              <span>
                <strong>{title}</strong>
                <small>
                  {code} · Rev {label}
                  {folder ? ' · ' + folder : ''}
                </small>
              </span>
              <span>
                {fileTypes[file.media_type][0].toUpperCase()}
                <small>{fileSize(file.byte_length)}</small>
              </span>
            </label>
          );
        })}
      </div>
      {(query.offset > 0 || data.next_offset !== null) && (
        <div className="cd-picker-bar">
          <button
            type="button"
            className="workspace-button"
            disabled={query.offset === 0}
            onClick={() => change({ ...query, offset: Math.max(0, query.offset - 30) })}
          >
            Previous
          </button>
          <span>Page {1 + query.offset / 30}</span>
          <button
            type="button"
            className="workspace-button"
            disabled={data.next_offset === null}
            onClick={() => change({ ...query, offset: data.next_offset! })}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}

function Browse(props: BrowseProps) {
  const { client, multiple, allowed, deliver, portraitTargets } = props;
  const [text, type] = useState('');
  const [query, change] = useState({ search: '', offset: 0 });
  const [selected, select] = useState<LibraryItem[]>([]);
  const [matches, match] = useState(() => new Map<string, string>());
  const ids = selected.map(({ publication }) => matches.get(publication.code) ?? '');
  const unmatched =
    portraitTargets &&
    (ids.some((id) => !portraitTargets.some((target) => target.id === id)) ||
      new Set(ids).size !== ids.length);
  const [progress, report] = useState('');
  const { busy, run, error, setError } = useControlledTask();
  function find() {
    change({ search: text.trim(), offset: 0 });
    select([]);
    match(new Map());
    setError('');
  }
  function toggle(item: LibraryItem) {
    setError('');
    match((before) => {
      const next = new Map(before);
      next.delete(item.publication.code);
      return next;
    });
    select((before) => {
      const others = before.filter((r) => r.publication.code !== item.publication.code);
      if (!multiple) return [item];
      return before.some(
        (r) =>
          r.publication.code === item.publication.code &&
          r.publication.revision === item.publication.revision,
      )
        ? others
        : [...others, item];
    });
  }
  return (
    <>
      <p>
        Choose {multiple ? 'approved files' : 'an approved file'} to copy. Check who can see the
        copy at its destination. Changes to the original will not update it.
      </p>
      <fieldset disabled={busy}>
        <div className="cd-picker-search">
          <input
            type="search"
            maxLength={120}
            autoComplete="off"
            aria-label="Search approved documents"
            placeholder="Number, title, folder or tag"
            value={text}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                find();
              }
            }}
          />
          <button type="button" className="workspace-button" onClick={find}>
            <Search size={15} />
            Search
          </button>
        </div>
        <Results
          key={JSON.stringify(query)}
          {...props}
          query={query}
          change={change}
          selected={selected}
          toggle={toggle}
        />
        {portraitTargets &&
          selected.map(({ publication: { code, title } }, index) => (
            <label className="cd-photo-match" key={code}>
              Employee for {code} · {title}
              <select
                value={ids[index]}
                onChange={(event) => match(new Map(matches).set(code, event.target.value))}
              >
                <option value="">Choose an employee</option>
                {portraitTargets.map(({ id, name }) => (
                  <option key={id} value={id} disabled={ids.includes(id) && ids[index] !== id}>
                    {id} · {name}
                  </option>
                ))}
              </select>
            </label>
          ))}
      </fieldset>
      {busy && <p role="status">{progress}</p>}
      {!!error && <p role="alert">{error}</p>}
      <div className="cd-picker-bar">
        <span>{selected.length} selected</span>
        <button
          type="button"
          className="workspace-primary"
          disabled={busy || !selected.length || unmatched}
          onClick={() =>
            void run(async (signal) => {
              const copies = await copySelections(client, selected, allowed, signal, report);
              signal.throwIfAborted();
              deliver(portraitTargets ? portraitCopies(copies, ids) : copies);
            })
          }
        >
          {multiple ? 'Use selected files' : 'Use selected file'}
        </button>
      </div>
    </>
  );
}

export default function DocumentPicker({ session, close, ...props }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const header = useId();
  useLayoutEffect(() => {
    const target = dialog.current!;
    target.showModal();
    target.querySelector<HTMLInputElement>('input[type=search]')?.focus();
    return () => target.close();
  }, []);
  return createPortal(
    <dialog
      className="cd-document-picker"
      ref={dialog}
      aria-labelledby={header}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header>
        <h2 id={header}>
          <Files size={20} aria-hidden />
          Choose from Documents
        </h2>
        <button type="button" className="workspace-button" onClick={close}>
          <X size={15} />
          Cancel
        </button>
      </header>
      <ControlledAccess active session={session} system="documents">
        {({ client }) => <Browse {...props} client={client} />}
      </ControlledAccess>
    </dialog>,
    document.body,
  );
}
