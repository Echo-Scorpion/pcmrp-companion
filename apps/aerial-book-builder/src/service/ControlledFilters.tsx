import { useState, type FormEvent } from 'react';
import { ListRestart, Search } from 'lucide-react';
import { ControlledDialog } from './ControlledDialog';
import {
  categoryProblem,
  groupedQuery,
  statusGroups,
  responseStages,
  type LibraryGroup,
  type LibraryQuery,
  type LibrarySummary,
} from './controlledLibrary';

export function ControlledFilters({
  query,
  forms,
  summary,
  close,
  apply,
}: {
  query: LibraryQuery;
  forms: boolean;
  summary?: LibrarySummary | null;
  close: () => void;
  apply: (query: LibraryQuery) => void;
}) {
  const [filter, setFilter] = useState(query);
  const [unfiled, setUnfiled] = useState(query.folder === '');
  const [error, setError] = useState('');
  const linked = query.view === 'links';
  function change(patch: Partial<LibraryQuery>) {
    setError('');
    setFilter({ ...filter, ...patch });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const { after, before } = filter;
    const folder = unfiled ? '' : filter.folder?.trim() || undefined;
    const tag = filter.tag?.trim() || undefined;
    const problem = categoryProblem({ folder, tags: tag ? [tag] : [] });
    if (problem) return setError(problem);
    if (after && before && after > before)
      return setError('Choose a start date on or before the end date.');
    apply({ ...filter, folder, tag, offset: 0 });
  }
  return (
    <ControlledDialog title="Filter records" close={close}>
      <form className="cd-stack" onSubmit={submit}>
        <div className="cd-grid">
          <label>
            {linked ? 'Work status' : 'Revision status'}
            <select
              value={filter.state ?? filter.status ?? 'all'}
              onChange={(e) => setFilter(groupedQuery(filter, e.target.value as LibraryGroup))}
            >
              {statusGroups(filter, forms).map((group) => (
                <option value={group.key} key={group.key}>
                  {group.label}
                </option>
              ))}
            </select>
          </label>
          {query.view === 'catalog' && (
            <label className="cd-check">
              <input
                type="checkbox"
                checked={!!filter.all_revisions}
                onChange={(e) =>
                  change({
                    all_revisions: e.target.checked,
                    state: filter.state === 'superseded' ? undefined : filter.state,
                  })
                }
              />
              Include older revisions
            </label>
          )}
          {linked && forms && (
            <label>
              Response stage
              <select
                value={filter.stage ?? ''}
                onChange={(e) =>
                  change({ stage: (e.target.value || undefined) as LibraryQuery['stage'] })
                }
              >
                <option value="">Any stage</option>
                {Object.entries(responseStages).map(([value, name]) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!forms && (
            <label>
              File source
              <select
                value={filter.source ?? ''}
                onChange={(e) =>
                  change({ source: (e.target.value || undefined) as LibraryQuery['source'] })
                }
              >
                <option value="">All sources</option>
                {['Engineering', 'SharePoint', 'Vault', 'Supplier', 'Other'].map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Folder
            <input
              list="cd-filter-folders"
              value={unfiled ? '' : (filter.folder ?? '')}
              maxLength={60}
              placeholder="All folders"
              disabled={unfiled}
              onChange={(e) => change({ folder: e.target.value })}
            />
            <datalist id="cd-filter-folders">
              {summary?.folders.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <label>
            Tag
            <input
              list="cd-filter-tags"
              value={filter.tag ?? ''}
              maxLength={36}
              placeholder="All tags"
              onChange={(e) => change({ tag: e.target.value })}
            />
            <datalist id="cd-filter-tags">
              {summary?.tags.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <label className="cd-check cd-span">
            <input
              type="checkbox"
              checked={unfiled}
              onChange={(e) => setUnfiled(e.target.checked)}
            />
            Only records without a folder
          </label>
          <p className="cd-muted cd-span">
            Choose a suggestion or type an exact folder or tag name.
            {(summary?.more_folders || summary?.more_tags) && ' The first 100 names are shown.'}
          </p>
          <label>
            From date
            <input
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={filter.after ?? ''}
              onChange={(e) => change({ after: e.target.value || undefined })}
            />
          </label>
          <label>
            Through date
            <input
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={filter.before ?? ''}
              onChange={(e) => change({ before: e.target.value || undefined })}
            />
          </label>
        </div>
        <p className="cd-muted">
          Dates use{' '}
          {linked ? (forms ? 'the most recent issue or response' : 'the pin') : 'the approval'} time
          in UTC. Both dates are included.
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="cd-actions">
          <button className="workspace-primary" type="submit">
            <Search size={16} />
            Apply filters
          </button>
          <button
            type="button"
            className="workspace-button"
            onClick={() => apply({ view: query.view, code: query.code, revision: query.revision })}
          >
            <ListRestart size={16} />
            Reset filters
          </button>
        </div>
      </form>
    </ControlledDialog>
  );
}
