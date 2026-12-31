import { useContext, useId, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { LookupDialog } from '../LookupDialog';
import { InventoryLookup } from '../InventoryPicker';
import { lean, type LeanOwner } from '../leanClient';
import { useLeanData, useLeanTask } from '../leanHooks';
import { leanCode } from '../leanValues';
import { UserAccessContext } from '../userAccess';
import { useUiText } from '../interfaceLanguage';
import type { ProcedureSuggestion, ProcedureContent } from '../generated/types.gen';
import { stationChoices, uniqueOperation, type Choice } from './choices';
import './authoring.css';

export function FindButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="sop-find-button"
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={onClick}
    >
      <Search size={16} aria-hidden />
    </button>
  );
}

export function ChoiceSearch({
  label,
  initial,
  search,
  children,
}: {
  label: string;
  initial: string;
  search: (term: string) => void;
  children?: ReactNode;
}) {
  const [text, set] = useState(initial);
  const t = useUiText();
  return (
    <>
      <div className="lookup-searchbar sop-choice-search">
        <label>
          {label}
          <input
            maxLength={96}
            type="search"
            value={text}
            onChange={(e) => set(e.target.value)}
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                search(text.trim());
              }
            }}
          />
        </label>
        <button type="button" onClick={() => search(text.trim())}>
          <Search size={16} aria-hidden />
          {t('Search')}
        </button>
        {text && (
          <button
            type="button"
            onClick={() => {
              set('');
              search('');
            }}
          >
            {t('Clear')}
          </button>
        )}
      </div>
      {children}
    </>
  );
}

export function ChoicePages({
  offset,
  next,
  change,
}: {
  offset: number;
  next?: number | null;
  change: (n: number) => void;
}) {
  const t = useUiText();
  if (!offset && next == null) return null;
  return (
    <footer className="sop-choice-pages">
      <button type="button" disabled={!offset} onClick={() => change(Math.max(0, offset - 30))}>
        {t('Previous')}
      </button>
      <span>
        {t('Page')} {1 + Math.floor(offset / 30)}
      </span>
      <button type="button" disabled={next == null} onClick={() => next != null && change(next)}>
        {t('Next')}
      </button>
    </footer>
  );
}

type Field = 'operation' | 'station' | 'folder';
type Props = {
  owner: LeanOwner;
  field: Field;
  value: string;
  site?: string;
  part?: string | null;
  onPick: (choice: Choice) => void;
  children: ReactNode;
};

function Choices({ field, owner, value, site, part, onPick }: Omit<Props, 'children'>) {
  const t = useUiText();
  const settings = useContext(UserAccessContext)?.company_catalog?.workstations;
  const [query, set] = useState({ search: value.trim().slice(0, 96), offset: 0 });
  const result = useLeanData(owner, lean.procedures, {
    ...query,
    show: 'approved',
    suggest: field,
    site,
    part_number: field === 'operation' && part?.trim() ? leanCode(part) : undefined,
  });
  const rows = result.data?.suggestions ?? [];
  const choices: Choice[] =
    field === 'station'
      ? stationChoices(query.offset ? [] : (settings?.choices ?? []), rows, query.search)
      : rows;
  const prompt = {
    operation: t('Operation name'),
    station: t('Workstation name'),
    folder: t('Folder name'),
  };
  return (
    <ChoiceSearch
      label={prompt[field]}
      initial={query.search}
      search={(search) => set({ search, offset: 0 })}
    >
      {field === 'operation' && (
        <p>
          {part?.trim()
            ? t('From approved procedures and recent released jobs you can view for this part.')
            : t('Choose a part to include matching operations from released jobs.')}
        </p>
      )}
      {field === 'folder' && (
        <p>{t('Choose a folder from an approved procedure or enter a new path in the editor.')}</p>
      )}
      {field === 'station' && (
        <p>
          {t(
            'Choose a workstation from Settings or approved procedures. You can also type a custom name.',
          )}
        </p>
      )}
      {result.error ? (
        <p role="alert">
          {result.error}{' '}
          <button type="button" onClick={result.reload}>
            {t('Retry')}
          </button>
        </p>
      ) : !result.data ? (
        <p role="status">{t('Searching…')}</p>
      ) : (
        !choices.length && <p role="status">{t('No matches')}</p>
      )}
      <div className="sop-choice-list">
        {choices.map((row, i) => (
          <button
            key={i}
            type="button"
            onClick={() => {
              if (owner.valid()) onPick(row);
              else owner.lost();
            }}
          >
            <strong>{row.value}</strong>
            <span>
              {row.source === 'settings'
                ? t('Settings')
                : [
                    row.part_number,
                    row.station,
                    row.source === 'routing' ? t('Released routing') : t('Approved procedure'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
            </span>
          </button>
        ))}
      </div>
      <ChoicePages
        offset={query.offset}
        next={result.data?.next_offset}
        change={(offset) => set({ ...query, offset })}
      />
    </ChoiceSearch>
  );
}

export function FindChoice({ children, onPick, ...props }: Props) {
  const [open, toggle] = useState(false);
  const t = useUiText();
  const title = {
    station: t('Find a workstation'),
    operation: t('Find an operation'),
    folder: t('Find a folder'),
  }[props.field];
  return (
    <div className="sop-find-field">
      {children}
      <FindButton label={title} onClick={() => toggle(true)} />
      {open && (
        <LookupDialog title={title} onClose={() => toggle(false)}>
          <Choices
            {...props}
            onPick={(row) => {
              onPick(row);
              toggle(false);
            }}
          />
        </LookupDialog>
      )}
    </div>
  );
}

type PickPartProps = {
  owner: LeanOwner;
  site?: string;
  draft: ProcedureContent;
  change: (fields: Partial<ProcedureContent>) => void;
  fill: (part: string, row: ProcedureSuggestion) => void;
};

export function PartField({ owner, site, draft, change, fill }: PickPartProps) {
  const t = useUiText();
  const user = useContext(UserAccessContext);
  const [show, toggle] = useState(false);
  const [message, tell] = useState('');
  const task = useLeanTask();
  const hint = useId();
  function pick(part: string) {
    toggle(false);
    if (!owner.valid()) return owner.lost();
    if (part.length > 48) {
      tell(t('This part number exceeds the procedure limit of 48 characters.'));
      return;
    }
    change({ part_number: part });
    tell('');
    if (draft.operation?.trim()) return;
    void task.run(
      (signal) =>
        lean.procedures(
          owner,
          { show: 'approved', suggest: 'operation', part_number: part, site },
          signal,
        ),
      (response) => {
        const rows = response.suggestions ?? [];
        const match = uniqueOperation(rows, response.next_offset);
        if (match) fill(part, match);
        else if (rows.length)
          tell(t('Several operations match. Use Find an operation to choose one.'));
      },
    );
  }
  return (
    <div className="sop-find-field">
      <label>
        {t('Part number (optional)')}
        <input
          maxLength={48}
          value={draft.part_number ?? ''}
          aria-describedby={hint}
          disabled={task.busy}
          onChange={(e) => {
            tell('');
            task.clearError();
            change({ part_number: e.target.value.toUpperCase() || null });
          }}
        />
      </label>
      {user && (
        <FindButton
          label={t('Search inventory')}
          disabled={task.busy}
          onClick={() => toggle(true)}
        />
      )}
      <small id={hint} role="status">
        {task.busy ? t('Checking operations…') : task.error || message}
      </small>
      {show && user && (
        <InventoryLookup
          owner={{ context: owner.context, role: user.role }}
          onAccessLost={owner.lost}
          initial={draft.part_number ?? ''}
          onClose={() => toggle(false)}
          onPick={(row) => pick(row.partno)}
        />
      )}
    </div>
  );
}
