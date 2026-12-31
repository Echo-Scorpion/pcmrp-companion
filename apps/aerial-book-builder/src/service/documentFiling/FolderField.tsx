import { useEffect, useState } from 'react';
import { ChevronRight, Folder, FolderOpen, FolderPlus, Home, Search, X } from 'lucide-react';
import type { ControlledClient } from '../controlledClient';
import type { LibrarySummary } from '../controlledLibrary';
import { childFolder, folderChoices, separator } from './filing';
import './filing.css';

type Props = {
  label?: string;
  value: string;
  change: (name: string) => void;
  library?: LibrarySummary | null;
  client?: ControlledClient;
};

function BrowseFolders({ value, change, library, client, close }: Props & { close: () => void }) {
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [parent, setParent] = useState(value.split(separator).slice(0, -1).join(separator));
  const [result, show] = useState<{
    query: string;
    data?: LibrarySummary | null;
    error?: boolean;
  }>();
  const remote = library?.more_folders && library.folder_browse && client;
  const search = query.trim();
  useEffect(() => {
    if (!remote || !search) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void remote
        .list({ view: 'catalog', include_summary: true, folder_search: search }, controller.signal)
        .then(
          (page) => {
            if (!controller.signal.aborted) show({ query: search, data: page.summary });
          },
          () => {
            if (!controller.signal.aborted) show({ query: search, error: true });
          },
        );
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [remote, search]);
  const reply = remote && search && result?.query === search ? result : undefined;
  const known = [
    ...new Set([
      ...(library?.folders ?? []),
      ...(reply?.data?.folders ?? []),
      ...(value ? [value] : []),
    ]),
  ];
  const paths = folderChoices(known, parent, search);
  const next = childFolder(parent, name, known);
  function open(path: string) {
    setParent(path);
    setQuery('');
    setName('');
  }
  const parts = parent ? parent.split(separator) : [];
  return (
    <section
      className="cd-folder-picker"
      role="group"
      aria-label="Choose folder"
      data-browse-only
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          if (e.target.type !== 'search' && next) change(next);
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="cd-folder-path">
        <button type="button" aria-label="All folders" onClick={() => open('')}>
          <Home size={15} />
          All folders
        </button>
        {parts.map((part, i) => (
          <button type="button" key={i} onClick={() => open(parts.slice(0, i + 1).join(separator))}>
            <ChevronRight size={14} />
            {part}
          </button>
        ))}
        <button type="button" onClick={close} aria-label="Close folders">
          <X size={16} />
        </button>
      </div>
      <label className="cd-folder-search">
        <Search size={16} />
        <input
          type="search"
          maxLength={60}
          aria-label="Search folders"
          placeholder="Search folders"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="cd-folder-items">
        {paths.map((path) => {
          return (
            <div key={path}>
              <button
                type="button"
                aria-label={path}
                aria-pressed={path === value}
                onClick={() => change(path)}
              >
                <Folder size={17} />
                {search ? path : path.split(separator).at(-1)}
              </button>
              {
                <button
                  type="button"
                  aria-label={'Open ' + path}
                  title={'Open ' + path}
                  onClick={() => open(path)}
                >
                  <ChevronRight size={18} />
                </button>
              }
            </div>
          );
        })}
        {!paths.length && (
          <p>
            {remote && search && !reply
              ? 'Searching…'
              : search
                ? 'No matching folders.'
                : 'No folders here yet.'}
          </p>
        )}
      </div>
      {reply?.error && (
        <p role="alert">Could not search all folders. Try again or enter a folder directly.</p>
      )}
      {(reply?.data ?? library)?.more_folders && (
        <small>Showing the first 100 matches. Narrow the search to find another folder.</small>
      )}
      <div className="cd-folder-create">
        <label>
          New folder name
          <input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button
          type="button"
          className="workspace-button"
          disabled={!next}
          onClick={() => next && change(next)}
        >
          <FolderPlus size={16} />
          Create folder
        </button>
      </div>
      <small>
        {name.trim() && !next
          ? 'Enter a unique name. Use up to 60 characters including parents, without paths, links or commas.'
          : 'New folders become available to others when this revision is approved.'}
      </small>
    </section>
  );
}

export function FolderField({ label = 'Folder', ...props }: Props) {
  const [open, toggle] = useState(false);
  return (
    <div className={'cd-folder-field' + (open ? ' cd-span' : '')}>
      <div>
        <label>
          {label}
          <input
            value={props.value}
            maxLength={60}
            placeholder="Unfiled"
            onChange={(e) => props.change(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="workspace-button"
          aria-label="Browse folders"
          aria-expanded={open}
          title="Browse folders"
          onClick={() => toggle(!open)}
        >
          <FolderOpen size={17} />
          <span>Browse</span>
        </button>
      </div>
      {open && (
        <BrowseFolders
          {...props}
          change={(name) => {
            props.change(name);
            toggle(false);
          }}
          close={() => toggle(false)}
        />
      )}
    </div>
  );
}
