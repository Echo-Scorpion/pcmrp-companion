import { useId } from 'react';
import { useUiText } from './interfaceLanguage';
import { FileText, FolderInput, LayoutGrid, List } from 'lucide-react';
import type { ProcedureSummary } from './generated/types.gen';
import { filterCount } from './procedureFinder/criteria';
import { Filters, type FinderProps } from './procedureFinder/Filters';
import { colour, printColours } from './instructionPaper';
import './procedureFinder/criteria.css';
import { LeanImage } from './LeanShared';
import { languageName } from './procedureWork';
import { leanDateTime } from './leanValues';

export type { SopFilters } from './procedureFinder/criteria';

export function SopFinder({
  filters,
  change,
  photos,
  choose,
  batch,
  supervise,
}: FinderProps & {
  photos: boolean;
  choose: (show: boolean) => void;
  batch: boolean;
}) {
  const t = useUiText();
  const count = filterCount(filters);
  return (
    <div className="sop-find">
      <details>
        <summary>
          {t('Sort and filter')}
          {count > 0 ? ' (' + count + ')' : ''}
        </summary>
        <Filters filters={filters} change={change} supervise={supervise} />
      </details>
      {!batch && (
        <div className="lean-actions">
          <button type="button" aria-pressed={!photos} onClick={() => choose(false)}>
            <List size={16} />
            {t('List')}
          </button>
          <button type="button" aria-pressed={photos} onClick={() => choose(true)}>
            <LayoutGrid size={16} />
            {t('Pictures')}
          </button>
        </div>
      )}
    </div>
  );
}

export function FinderPeople({ item }: { item: ProcedureSummary }) {
  const t = useUiText();
  return (
    <>
      {item.owner_name && (
        <small>
          {t('Accountable owner')} · <bdi>{item.owner_name}</bdi>
        </small>
      )}
      {item.creator && (
        <small>
          {t('Created by')} · <bdi>{item.creator}</bdi>
        </small>
      )}
      {item.writer && item.writer !== item.creator && (
        <small>
          {t('Revision writer')} · <bdi>{item.writer}</bdi>
        </small>
      )}
    </>
  );
}

export function HeaderBand({ item }: { item: ProcedureSummary }) {
  const t = useUiText();
  if (!item.header_colour) return null;
  const header = colour(item.header_colour, printColours.navy);
  return (
    <span
      className="sop-finder-band"
      title={t('Header color') + ' · ' + header}
      style={{ backgroundColor: header }}
      aria-hidden
    />
  );
}

type Move = (item: ProcedureSummary) => void;

export function FolderMove({ item, move }: { item: ProcedureSummary; move?: Move }) {
  const t = useUiText();
  if (!move || item.status !== 'approved') return null;
  return (
    <button
      type="button"
      className="lean-link"
      aria-label={t('Move to folder') + ' · ' + item.procedure_id}
      onClick={() => move(item)}
    >
      <FolderInput size={15} aria-hidden />
      {t('Move to folder')}
    </button>
  );
}

export function SopPictureList({
  items,
  open,
  move,
  supervise = false,
}: {
  items: ProcedureSummary[];
  open: (item: ProcedureSummary) => void;
  move?: Move;
  supervise?: boolean;
}) {
  const t = useUiText();
  const id = useId();
  return (
    <div className="sop-picture-list">
      {items.map((item, index) => (
        <article key={item.procedure_id}>
          <button
            type="button"
            aria-label={item.title}
            aria-describedby={`${id}-${index}`}
            onClick={() => open(item)}
          >
            <HeaderBand item={item} />
            {item.thumbnail ? (
              <LeanImage photo={item.thumbnail} />
            ) : (
              <span className="sop-finder-preview" aria-hidden>
                <FileText size={32} />
                <bdi>{item.procedure_id}</bdi>
              </span>
            )}
            <span className={item.status === 'approved' ? 'lean-good' : 'lean-alert'}>
              {item.procedure_id} {t('· Revision')} {item.revision} · {t(item.status)}
            </span>
            <strong dir="auto">{item.title}</strong>
            <span>
              {[item.station, item.part_number, item.operation].filter(Boolean).join(' · ')}
            </span>
            <small id={`${id}-${index}`}>
              {[item.folder || t('Unfiled'), ...(item.tags ?? [])].join(' · ')}
              {item.step_count != null && (
                <>
                  {' · '}
                  {item.step_count} {item.step_count === 1 ? t('step') : t('steps')}
                </>
              )}
              {item.status === 'approved' && item.requires_reverification && (
                <>
                  <br />
                  <strong className="lean-alert">{t('Training reassessment required')}</strong>
                </>
              )}
            </small>
            {item.review_on && (
              <small>
                {t('Review by')} {item.review_on}
              </small>
            )}
            {supervise && <FinderPeople item={item} />}
            {supervise && !!item.return_note && (
              <small>
                {t('Requested changes ·')} {item.return_note}
              </small>
            )}
            <small>
              {item.languages.map(languageName).join(', ')} · {leanDateTime(item.changed_at)}
            </small>
            {!!item.open_issues && (
              <span className="lean-alert">
                {t('Open issues (')}
                {item.open_issues})
              </span>
            )}
          </button>
          <FolderMove item={item} move={move} />
        </article>
      ))}
    </div>
  );
}
