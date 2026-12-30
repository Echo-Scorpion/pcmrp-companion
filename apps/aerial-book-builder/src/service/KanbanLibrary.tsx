import { useUiText } from './interfaceLanguage';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { StationScan } from './stationScan';
import {
  LayoutGrid,
  List,
  ListPlus,
  PencilLine,
  Printer,
  RefreshCw,
  ArrowRight,
  Search,
} from 'lucide-react';
import type { LeanVersion } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import { useLeanDraft } from './leanDrafts';
import { useLeanData, useLeanTask } from './leanHooks';
import { LeanImage, LeanLoading, LeanPager, LeanProblem } from './LeanShared';
import ExcelExport from './ExcelExport';
import {
  kanban,
  type CardQuery,
  type ReleasedCard,
  type KanbanAccess,
  type KanbanTarget,
} from './kanbanClient';
import {
  catalogGroup,
  labelStatus,
  parseCardScan,
  printNames,
  refillNames,
  sourceNames,
  verifySelection,
} from './kanbanCards';
import { exportCards } from './kanbanExcel';
import { refillProgress } from './kanbanProgress';
import { editLimit, matchingCards, printLimit } from './kanbanBatch';

type Filter = Pick<
  CardQuery,
  'show' | 'search' | 'label_status' | 'signal' | 'tag' | 'source_kind' | 'group_by' | 'offset'
>;
type Props = {
  owner: LeanOwner;
  part?: string;
  clearPart: () => void;
  filterKey: string;
  access: (value: KanbanAccess | null) => void;
  notice: string;
  open: (id: string, version?: string, target?: KanbanTarget) => void;
  selection: LeanVersion[];
  choose: (items: LeanVersion[]) => void;
  print: (items: LeanVersion[]) => void;
  bulk: () => void;
};
function selected(row: ReleasedCard) {
  return { key: row.card.card_id, version: row.version };
}
const groups = {
  area: 'Destination area',
  source: 'Source',
  tag: 'First tag',
  state: 'Refill state',
} as const;
const signals = {
  ...refillNames,
  ready: 'Ready for a pull',
  partial: 'Partly refilled',
  late: 'Past expected date',
} as const;
function Scanner({ open }: Pick<Props, 'open'>) {
  const t = useUiText();
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();
  const [scan, setScan, clear] = useLeanDraft(['scan'], '');
  const [error, setError] = useState('');
  return (
    <form
      className="kb-scan"
      onSubmit={(e) => {
        e.preventDefault();
        const value = parseCardScan(scan);
        if (value) {
          clear();
          open(value.cardId, value.cardVersion, 'target' in value ? value.target : undefined);
        } else {
          setError(t('Scan a Kanban code or type the card ID printed below the part.'));
          input.current?.focus();
          input.current?.select();
        }
      }}
    >
      <label>
        <span>{t('Scan code or enter card ID')}</span>
        <input
          ref={input}
          aria-invalid={!!error}
          aria-describedby={error ? hint : undefined}
          maxLength={70}
          autoComplete="off"
          spellCheck={false}
          value={scan}
          placeholder={t('KB/BIN-24/2 or BIN-24')}
          onChange={(e) => {
            setScan(e.target.value);
            setError('');
          }}
        />
      </label>
      <div className="lean-actions">
        <StationScan
          target="kanban"
          onCode={(value) => {
            setScan(value);
            setError('');
          }}
        />
        <button type="submit" disabled={!scan.trim()}>
          <ArrowRight size={16} /> {t('Open card')}
        </button>
      </div>
      {error && (
        <p className="lean-problem" id={hint} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function KanbanLibrary({
  owner,
  part,
  clearPart,
  filterKey,
  access,
  notice,
  open,
  selection,
  choose,
  print,
  bulk,
}: Props) {
  const t = useUiText();
  const [filters, setFilters] = useLeanDraft<Filter>(['filters', filterKey], {
    show: filterKey === 'initial' ? 'active' : 'reprint',
  });
  const [layout, setLayout] = useLeanDraft<'rows' | 'tiles'>(['kanban-layout'], 'rows');
  const [message, setMessage] = useState('');
  const [advanced, setAdvanced] = useLeanDraft(['kanban-filters'], false);
  const task = useLeanTask();
  const { show, search, offset = 0, tag, source_kind, signal, group_by, label_status } = filters;
  const query = {
    ...filters,
    part_number: part,
    search: search?.trim(),
    tag: tag?.trim() || undefined,
  };
  const view = useLeanData(owner, kanban.cards, query);
  // A placement or cancellation can remove the last match on a later page.
  // An empty OFFSET result has no row carrying the true count.
  const pastEnd = offset > 0 && view.data?.items.length === 0;
  const data = pastEnd ? undefined : view.data;
  useEffect(() => {
    if (pastEnd)
      setFilters((current) => (current.offset === offset ? { ...current, offset: 0 } : current));
  }, [offset, pastEnd, setFilters]);
  const rights = data?.access;
  const limit = owner.supervise && rights?.policy ? editLimit : printLimit;
  const printBlocked = selection.length > printLimit;
  const snapshot = JSON.stringify([query, selection, rights?.revision]);
  const current = useRef(snapshot);
  useLayoutEffect(() => {
    current.current = snapshot;
  }, [snapshot]);
  useEffect(() => {
    if (data) access(data.access ?? null);
  }, [access, data]);
  const rows = data?.items ?? [];
  const printable = rows.filter((row) => !row.card.retired);
  const keys = new Map(selection.map((item) => [item.key, item.version]));
  const pageKeys = new Set(printable.map((row) => row.card.card_id));
  const other = selection.filter((item) => !pageKeys.has(item.key));
  const all =
    printable.length > 0 && printable.every((row) => keys.get(row.card.card_id) === row.version);
  const filtered = !!(
    part ||
    tag ||
    source_kind ||
    signal ||
    label_status ||
    search ||
    group_by ||
    show !== 'active'
  );
  function filter(next: Filter) {
    setMessage('');
    setFilters({ ...filters, ...next, offset: 0 });
  }
  function reset() {
    setFilters({ show: 'active' });
    clearPart();
    setMessage('');
  }
  function queue() {
    if (printBlocked) return;
    void task.run(
      async (abort) => {
        const fresh = await kanban.cards(
          owner,
          { show: 'all', card_ids: selection.map((item) => item.key) },
          abort,
        );
        const items = verifySelection(selection, fresh.items);
        return kanban.print(
          owner,
          {
            cards: selection,
            action: 'queue',
            expected_prints: items.map((item) => item.print_id ?? '0'),
          },
          abort,
        );
      },
      () => {
        choose([]);
        clearPart();
        setFilters({ show: 'active', label_status: 'queued' });
        setMessage(
          t('Added to the shared print queue. Select the rows you want, then preview them.'),
        );
        view.reload();
      },
    );
  }
  function selectMatching() {
    if (!rights?.policy || !owner.supervise || task.busy) return;
    setMessage('');
    void task.run(
      (signal) => matchingCards(owner, query, rights.revision, signal),
      (items) => {
        if (current.current !== snapshot) {
          setMessage(t('Your filters or selection changed. Select the matching cards again.'));
          return;
        }
        choose(items);
      },
    );
  }
  return (
    <div className="lean-body lean-stack kb-library">
      {(message || notice) && (
        <p className="lean-confirm" role="status">
          {message || notice}
        </p>
      )}
      <div className="lean-panel kb-find">
        <Scanner open={open} />
        <label>
          <span>
            <Search size={15} /> {t('Find cards')}
          </span>
          <input
            type="search"
            value={search ?? ''}
            maxLength={96}
            placeholder={t('Part, bin, tag, source or barcode')}
            onChange={(event) => filter({ search: event.target.value })}
          />
        </label>
        <label>
          {t('Show')}
          <select
            value={show ?? 'active'}
            onChange={(e) =>
              filter({
                show: e.target.value as Filter['show'],
                label_status: undefined,
                signal: undefined,
              })
            }
          >
            <option value="active">{t('Active cards')}</option>
            <option value="open">{t('Open refills')}</option>
            <option value="reprint">{t('Labels due')}</option>
            <option value="retired">{t('Retired cards')}</option>
            <option value="all">{t('All cards')}</option>
          </select>
        </label>
        <button
          type="button"
          aria-expanded={advanced}
          aria-pressed={advanced}
          onClick={() => setAdvanced(!advanced)}
        >
          {t('Filters')} {advanced ? '−' : '+'}
        </button>
        {advanced && (
          <div className="lean-toolbar lean-span">
            <label>
              {t('Supply action')}
              <select
                value={source_kind ?? ''}
                onChange={(e) =>
                  filter({ source_kind: (e.target.value as Filter['source_kind']) || undefined })
                }
              >
                <option value="">{t('All actions')}</option>
                {Object.entries(sourceNames).map(([key, name]) => (
                  <option value={key} key={key}>
                    {t(name)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Refill state')}
              <select
                value={signal ?? ''}
                onChange={(e) =>
                  filter({
                    signal: (e.target.value as Filter['signal']) || undefined,
                    show: 'active',
                  })
                }
              >
                <option value="">{t('Any state')}</option>
                <option value="ready">{t('Ready for a pull')}</option>
                <option value="partial">{t('Partly refilled')}</option>
                {Object.entries(refillNames).map(([key, name]) => (
                  <option value={key} key={key}>
                    {t(name)}
                  </option>
                ))}
                {owner.purchasing && owner.supervise && (
                  <option value="late">{t('Past expected date')}</option>
                )}
              </select>
            </label>
            <label>
              {t('Print status')}
              <select
                value={label_status ?? ''}
                onChange={(e) =>
                  filter({
                    label_status: (e.target.value as Filter['label_status']) || undefined,
                    show: 'active',
                  })
                }
              >
                <option value="">{t('Any status')}</option>
                {Object.entries(printNames).map(([key, name]) => (
                  <option value={key} key={key}>
                    {t(name)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Exact tag')}
              <input
                type="search"
                value={tag ?? ''}
                list={rights?.restricted_tags?.length ? 'kb-restricted-tags' : undefined}
                maxLength={28}
                placeholder={t('Assembly')}
                onChange={(e) => filter({ tag: e.target.value })}
              />
            </label>
            {!!rights?.restricted_tags?.length && (
              <datalist id="kb-restricted-tags">
                {rights.restricted_tags.map((label) => (
                  <option value={label} key={label} />
                ))}
              </datalist>
            )}
            <label>
              {t('Group by')}
              <select
                value={group_by ?? ''}
                onChange={(e) =>
                  filter({ group_by: (e.target.value as Filter['group_by']) || undefined })
                }
              >
                <option value="">{t('Card ID')}</option>
                <option value="area">{t('Destination area')}</option>
                <option value="source">{t('Source')}</option>
                <option value="tag">{t('First tag')}</option>
                <option value="state">{t('Refill state')}</option>
              </select>
            </label>
          </div>
        )}
      </div>
      <div className="lean-line kb-list-controls">
        <div className="lean-actions">
          <button
            type="button"
            aria-pressed={show === 'active' && !label_status && !signal}
            onClick={() => filter({ show: 'active', label_status: undefined, signal: undefined })}
          >
            {t('Cards')}
          </button>
          <button
            type="button"
            aria-pressed={show === 'open'}
            onClick={() => filter({ show: 'open', label_status: undefined, signal: undefined })}
          >
            {t('Open refills')}
          </button>
          <button
            type="button"
            aria-pressed={show === 'reprint'}
            onClick={() => filter({ show: 'reprint', label_status: undefined, signal: undefined })}
          >
            {t('Labels due')}
          </button>
          {rights && (
            <button
              type="button"
              aria-pressed={label_status === 'queued'}
              onClick={() => filter({ show: 'active', label_status: 'queued', signal: undefined })}
            >
              {t('Print queue')}
            </button>
          )}
          {part && (
            <button
              type="button"
              onClick={() => {
                clearPart();
                filter({});
              }}
            >
              {t('Clear part ·')} {part}
            </button>
          )}
          {filtered && (
            <button type="button" className="lean-link" onClick={reset}>
              {t('Clear filters')}
            </button>
          )}
        </div>
        <div className="lean-actions">
          <button
            type="button"
            aria-label={t('List view')}
            aria-pressed={layout === 'rows'}
            onClick={() => setLayout('rows')}
          >
            <List size={17} />
          </button>
          <button
            type="button"
            aria-label={t('Photo view')}
            aria-pressed={layout === 'tiles'}
            onClick={() => setLayout('tiles')}
          >
            <LayoutGrid size={16} />
          </button>
          <button type="button" onClick={view.reload}>
            <RefreshCw size={15} />
            {t('Refresh')}
          </button>
        </div>
      </div>
      {!advanced &&
        (tag ||
          source_kind ||
          signal ||
          group_by ||
          (label_status && label_status !== 'queued')) && (
          <small>
            {t('Filters ·')}{' '}
            {[
              tag,
              source_kind && t(sourceNames[source_kind]),
              signal && t(signals[signal]),
              group_by && t('Grouped by') + ' ' + t(groups[group_by]),
              label_status && t(printNames[label_status]),
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        )}
      <div className="lean-line kb-selection">
        <label className="lean-check">
          <input
            type="checkbox"
            aria-label={t('Select this page')}
            ref={(box) => {
              if (box)
                box.indeterminate = !all && printable.some((row) => keys.has(row.card.card_id));
            }}
            disabled={!printable.length || other.length + printable.length > limit}
            checked={all}
            onChange={() => choose(all ? other : [...other, ...printable.map(selected)])}
          />
          {t('Select this page')}
        </label>
        {data && (
          <small aria-live="polite">
            {(data.total ?? rows.length).toLocaleString()} {t('matching')}
          </small>
        )}
        <div className="lean-actions">
          {owner.supervise &&
            rights?.policy &&
            show !== 'retired' &&
            !!data?.total &&
            data.total > rows.length && (
              <button
                type="button"
                disabled={task.busy || data.total > editLimit}
                title={
                  data.total > editLimit
                    ? t('Narrow the list to 100 matching cards or fewer.')
                    : t('Replace the current selection with all matching active cards.')
                }
                onClick={selectMatching}
              >
                {t('Select all matching cards')}
              </button>
            )}
          {selection.length > 0 && (
            <button type="button" className="lean-link" onClick={() => choose([])}>
              {t('Clear selection')}
            </button>
          )}
          {rights && owner.supervise && selection.length > 0 && (
            <>
              <button type="button" disabled={task.busy} onClick={bulk}>
                <PencilLine size={15} />
                {t('Edit selected')}
              </button>
              <button type="button" disabled={task.busy || printBlocked} onClick={queue}>
                <ListPlus size={16} />
                {t('Add to print queue')}
              </button>
            </>
          )}
          <ExcelExport
            title={
              selection.length
                ? t('Export selected cards and status')
                : t('Export all matching cards and status')
            }
            source={JSON.stringify([query, selection, rights?.revision])}
            disabled={!data || (!rows.length && !selection.length)}
            workbook={(signal, progress) => exportCards(owner, query, selection, signal, progress)}
          />
          <button
            type="button"
            className={selection.length ? 'lean-primary' : ''}
            disabled={!selection.length || printBlocked}
            onClick={() => print(selection)}
          >
            <Printer size={16} />
            {t('Preview selected (')}
            {selection.length})
          </button>
        </div>
      </div>
      {selection.length > 0 && (
        <small role="status">
          {selection.length} {t('of')} {limit} {t('selected')}
          {other.length ? ' · ' + other.length + ' ' + t('outside this page') : ''}.{' '}
          {printBlocked
            ? t('Edit or export all selected cards. Choose up to 50 to print or queue at once.')
            : t('Printing, edits and Excel use all selected IDs.')}
        </small>
      )}
      <LeanProblem message={task.error} />
      {!data ? (
        <LeanLoading {...view} />
      ) : !rows.length ? (
        <div className="lean-panel lean-stack tight">
          <h3>
            {label_status === 'queued'
              ? t('The print queue is empty')
              : show === 'open'
                ? t('No open refills')
                : show === 'reprint'
                  ? t('No labels due')
                  : t('No matching cards')}
          </h3>
          <p>
            {filtered
              ? t('Check the filters or clear them to see the active list.')
              : owner.supervise
                ? t('Choose New card to label one bin, or Import cards for a batch.')
                : t('Ask a Kanban supervisor to add the first card.')}
          </p>
        </div>
      ) : (
        <div className="kb-catalog" data-layout={layout}>
          {rows.map((row, index) => {
            const { card, refill } = row;
            const balance = refillProgress(card, refill);
            const checked = keys.has(card.card_id);
            const { title, key: groupKey } = catalogGroup(row, group_by, t);
            const stale = checked && keys.get(card.card_id) !== row.version;
            return (
              <div className="kb-member" key={card.card_id}>
                {title &&
                  (!index || groupKey !== catalogGroup(rows[index - 1], group_by, t).key) && (
                    <h3 className="kb-group">{title}</h3>
                  )}
                <article className="kb-result" data-selected={checked} data-kind={card.source_kind}>
                  <input
                    type="checkbox"
                    aria-label={t('Select') + ' ' + card.card_id}
                    disabled={!checked && (card.retired || selection.length >= limit)}
                    checked={checked}
                    onChange={() =>
                      choose(
                        checked
                          ? selection.filter((item) => item.key !== card.card_id)
                          : [...selection, selected(row)],
                      )
                    }
                  />
                  <div className="kb-thumb">
                    {card.photo ? (
                      <LeanImage photo={card.photo} />
                    ) : (
                      <b>{t(sourceNames[card.source_kind])}</b>
                    )}
                  </div>
                  <div className="kb-result-title">
                    <button className="lean-link" type="button" onClick={() => open(card.card_id)}>
                      {card.card_id}
                    </button>{' '}
                    <small>V{row.version}</small>
                    <b>{card.part_number}</b>
                    {card.description && <small>{card.description}</small>}
                    {card.used_for && (
                      <small>
                        {t('Purpose')} · {card.used_for}
                      </small>
                    )}
                    {card.design?.tags?.length ? (
                      <div className="kb-tags">
                        {card.design.tags.map((tag) => (
                          <button type="button" key={tag} onClick={() => filter({ tag })}>
                            {tag}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {stale && (
                      <small className="lean-alert">{t('Version changed. Select again.')}</small>
                    )}
                  </div>
                  <div className="kb-where">
                    <b>
                      {card.area} · {[card.bin, card.second_bin].filter(Boolean).join(' + ')}
                    </b>
                    <small>
                      {t(sourceNames[card.source_kind])} · {card.source}
                    </small>
                    {card.lead_days != null && (
                      <small>
                        {card.lead_days} {t('days')}
                      </small>
                    )}
                  </div>
                  <div className="kb-how">
                    {balance?.partial ? (
                      <>
                        <small>
                          {balance.placed} {t('of')} {balance.requested} {balance.unit}{' '}
                          {t('placed')}
                        </small>
                        <b>
                          {balance.remaining} {balance.unit} {t('still needed')}
                        </b>
                      </>
                    ) : (
                      <>
                        <small>
                          {t('At')} {card.trigger} {card.stock_unit}
                        </small>
                        <b>
                          {t('Refill')} {card.refill} {card.stock_unit}
                        </b>
                      </>
                    )}
                  </div>
                  <div className="kb-state" data-signal={refill?.state}>
                    <b>
                      {card.retired
                        ? t('Retired')
                        : refill
                          ? t(refillNames[refill.state])
                          : t('Ready')}
                    </b>
                    {refill?.state === 'reordered' && refill.expected_date && (
                      <small className={row.late ? 'lean-alert' : ''}>
                        {row.late ? t('Late ·') : t('Expected')} {refill.expected_date}
                      </small>
                    )}
                    {row.pending && <small>{t('Review pending')}</small>}
                  </div>
                  {!card.retired && (
                    <div className="kb-label">
                      <button
                        type="button"
                        className="lean-link"
                        onClick={() => print([selected(row)])}
                      >
                        {row.needs_label ? t(printNames[labelStatus(row)]) : t('Reprint')}
                      </button>
                      {labelStatus(row) === 'printed' && <small>{t('Place at bin')}</small>}
                    </div>
                  )}
                </article>
              </div>
            );
          })}
        </div>
      )}
      {data && (
        <LeanPager
          size={20}
          offset={offset}
          next={data.next_offset}
          onPage={(offset) => setFilters({ ...filters, offset })}
        />
      )}
    </div>
  );
}
