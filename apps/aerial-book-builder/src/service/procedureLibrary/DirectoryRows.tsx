import { useUiText } from '../interfaceLanguage';
import { useRef, type DragEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, GripVertical, ListChecks } from 'lucide-react';
import type { ProcedureSummary as Row } from '../generated/types.gen';
import { languageName } from '../procedureWork';
import { formatUi } from '../interfaceLanguage/issue';
import { selectionKey } from './catalog';
import { canonicalPath, shownPath, type TeamOrder } from './order';

type Props = {
  rows: Row[];
  layout?: TeamOrder;
  checked: Set<string>;
  supervisor: boolean;
  onOpen: (row: Row) => void;
  onSelect: (row: Row, checked: boolean, range: boolean) => void;
  onDrag: (event: DragEvent, row?: Row) => void;
};

export default function DirectoryRows({
  rows,
  layout,
  checked,
  supervisor,
  onOpen,
  onSelect,
  onDrag,
}: Props) {
  const t = useUiText();
  const view = useRef<HTMLDivElement>(null);
  // Measure each row as labels wrap. Keep the virtualizer local to this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => view.current,
    getItemKey: (i) => selectionKey(rows[i]),
    estimateSize: () => 86,
    overscan: 8,
  });
  if (!rows.length)
    return (
      <p className="pl-empty">
        {t('No approved instructions match. Try a different folder or clear the filters.')}
      </p>
    );
  return (
    <div
      className="pl-rows"
      ref={view}
      aria-label={t('Approved instructions')}
      role="list"
      tabIndex={0}
    >
      <div className="pl-scroll" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map(({ key, index, start }) => {
          const row = rows[index];
          const selected = checked.has(selectionKey(row));
          const title = row.procedure_id + ' · ' + row.title;
          const original = canonicalPath(row.folder);
          const display = shownPath(layout, original);
          const flags = [
            row.part_number,
            row.operation,
            row.step_count ? row.step_count + (row.step_count === 1 ? ' step' : ' steps') : null,
          ].filter(Boolean);
          return (
            <article
              key={key}
              role="listitem"
              aria-posinset={index + 1}
              aria-setsize={rows.length}
              ref={virtual.measureElement}
              data-index={index}
              style={{ transform: 'translateY(' + start + 'px)' }}
              className={'pl-item' + (selected ? ' pl-selected' : '')}
              draggable={supervisor}
              onDragStart={(e) => onDrag(e, row)}
              onDragEnd={(e) => onDrag(e)}
            >
              {supervisor && (
                <label
                  className="pl-pick"
                  title={t('Choose this instruction or drag it onto a folder')}
                >
                  <GripVertical size={14} aria-hidden />
                  <input
                    type="checkbox"
                    aria-label={t('Select') + ' ' + title}
                    checked={selected}
                    onChange={(event) =>
                      onSelect(
                        row,
                        event.target.checked,
                        (event.nativeEvent as MouseEvent).shiftKey,
                      )
                    }
                  />
                </label>
              )}
              <button
                className="pl-open"
                type="button"
                onClick={() => onOpen(row)}
                aria-label={formatUi(t('Open {title} · Revision {revision}'), {
                  title,
                  revision: row.revision,
                })}
              >
                <div className="pl-summary">
                  <div className="pl-id">
                    <strong>{row.procedure_id}</strong> {t('· Revision')} {row.revision}
                  </div>
                  <span className="pl-name">{row.title}</span>
                  <small>{[row.station, ...flags].join(' · ')}</small>
                  <small className="pl-revision">
                    {t('Revision note')} · {row.revision_note}
                  </small>
                  <div className="pl-tags">
                    {row.tags?.map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                    {!!row.open_issues && (
                      <span className="pl-problem">
                        {row.open_issues} {t('open')}{' '}
                        {row.open_issues === 1 ? t('issue') : t('issues')}
                      </span>
                    )}
                  </div>
                </div>
                <div className="pl-details">
                  <span>{display || t('Unfiled')}</span>
                  {display !== original && (
                    <small>
                      {t('Saved folder')} · {original}
                    </small>
                  )}
                  <small>
                    <time dateTime={row.changed_at}>
                      {new Date(row.changed_at).toLocaleDateString()}
                    </time>{' '}
                    · {t('Approvals')} {row.approvals}/{row.signoffs}
                  </small>
                  <small>{row.languages.map(languageName).join(' · ')}</small>
                  {row.review_on && (
                    <small>
                      <ListChecks size={14} aria-hidden /> {t('Review by')} {row.review_on}
                    </small>
                  )}
                </div>
                <ChevronRight size={16} aria-hidden />
              </button>
            </article>
          );
        })}
      </div>
    </div>
  );
}
