import { useUiText, type UiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Columns3, RotateCcw } from 'lucide-react';
import { ExcelRows } from './ExcelRows';
import {
  matchingRows,
  type ExcelChoices,
  type SheetChoice,
  type selectWorkbook,
} from './excelSelection';
import type { ExcelSheet } from './excelWorkbook';

type Selection = ReturnType<typeof selectWorkbook>;
const count = (n: number, t: UiText) => n.toLocaleString() + ' ' + (n === 1 ? t('row') : t('rows'));

function SheetEditor({
  sheet,
  output,
  choice,
  change,
  totals,
}: {
  totals: ReactNode;
  sheet: ExcelSheet;
  output?: ExcelSheet;
  choice: SheetChoice;
  change: (next: SheetChoice) => void;
}) {
  const t = useUiText();
  const [previewPicked, setPreviewPicked] = useState(false);
  const [columnSearch, setColumnSearch] = useState('');
  const rowInput = useRef<HTMLInputElement>(null);
  const columnInput = useRef<HTMLInputElement>(null);
  const { picked, columns, field = -1, search = '', filter = 'all', branch } = choice;
  const picking = !!picked && !previewPicked;
  const matches = useMemo(
    () => (picking ? matchingRows(sheet, { field, search, filter, branch }) : []),
    [sheet, field, search, filter, branch, picking],
  );
  const all = sheet.columns.map((_, i) => i);
  const included = columns ?? all;
  const findColumn = columnSearch.trim().toLowerCase();
  const order = choice.columnOrder?.length === all.length ? choice.columnOrder : all;
  const shown = order.filter((i) => sheet.columns[i].toLowerCase().includes(findColumn));
  function moveColumn(column: number, index: number) {
    const next = included.filter((i) => i !== column);
    next.splice(index, 0, column);
    let position = 0;
    change({
      ...choice,
      columns: next,
      columnOrder: order.map((i) => (included.includes(i) ? next[position++] : i)),
    });
  }
  if (!output) return <p>{t('This sheet is off. Check its name to include it.')}</p>;
  return (
    <section
      className="excel-sheet-editor"
      aria-label={formatUi(t('{sheet} choices'), { sheet: sheet.name })}
    >
      <div className="excel-sheet-title">
        <h3>{sheet.name}</h3>
        <span>{count(output.rows.length, t)}</span>
        {totals}
        <button
          type="button"
          className="excel-link"
          onClick={() => {
            change({});
            setPreviewPicked(false);
            setColumnSearch('');
          }}
        >
          <RotateCcw size={14} aria-hidden />
          {t('Reset sheet')}
        </button>
      </div>
      <div className="excel-fields">
        <label>
          {t('Rows')}
          <select
            value={picked ? 'pick' : 'matches'}
            onChange={(e) => {
              setPreviewPicked(false);
              change({ ...choice, picked: e.target.value === 'pick' ? new Set() : undefined });
            }}
          >
            <option value="matches">{t('All matches')}</option>
            <option value="pick">{t('Pick rows')}</option>
          </select>
        </label>
        {(!picked || picking) && (
          <>
            {sheet.name === 'BOM tree' && (
              <label>
                {t('Show')}
                <select
                  value={filter}
                  onChange={(e) =>
                    change({
                      ...choice,
                      filter: e.target.value as SheetChoice['filter'],
                      branch:
                        choice.branch ??
                        String(sheet.rows[0]?.[sheet.columns.indexOf('Path')] ?? '').split(
                          ' · ',
                          1,
                        )[0],
                    })
                  }
                >
                  <option value="all">{t('All lines')}</option>
                  <option value="branch">{t('One branch')}</option>
                  <option value="negative">{t('Negative totals')}</option>
                  <option value="review">{t('Needs review')}</option>
                </select>
              </label>
            )}
            {filter === 'branch' && (
              <label>
                {t('Path number')}
                <input
                  type="text"
                  value={choice.branch ?? ''}
                  placeholder="2.1"
                  onChange={(e) => change({ ...choice, branch: e.target.value })}
                />
              </label>
            )}
            <label>
              {t('Look in')}
              <select
                value={field}
                onChange={(e) => change({ ...choice, field: Number(e.target.value) })}
              >
                <option value={-1}>{t('Any column')}</option>
                {sheet.columns.map((column, i) => (
                  <option key={i} value={i}>
                    {column}
                  </option>
                ))}
              </select>
            </label>
            <label className="excel-filter">
              <span>
                {picking ? t('Find rows to pick') : t('Keep rows containing')}
                <kbd aria-hidden="true">Ctrl+F</kbd>
              </span>
              <input
                ref={rowInput}
                type="search"
                aria-keyshortcuts="Control+f"
                data-excel-find
                value={search}
                placeholder={
                  sheet.name === 'BOM tree'
                    ? t('Part, path or reference')
                    : t('Type a word or number')
                }
                onChange={(e) => change({ ...choice, search: e.target.value })}
              />
            </label>
            {(search || filter !== 'all' || field !== -1) && (
              <button
                className="excel-link"
                type="button"
                onClick={() => {
                  change({ ...choice, search: '', field: -1, filter: 'all', branch: undefined });
                  rowInput.current?.focus();
                }}
              >
                {t('Clear filters')}
              </button>
            )}
          </>
        )}
      </div>
      {filter === 'branch' && (!picked || picking) && (
        <p>{t('Use the number in Path. For example, 2.1 includes line 2.1 and its children.')}</p>
      )}
      {picked && (
        <div className="excel-picking">
          {picking && (
            <>
              <button
                type="button"
                className="excel-link"
                disabled={!matches.length}
                onClick={() => change({ ...choice, picked: new Set([...picked, ...matches]) })}
              >
                {formatUi(t('Pick all {count} matches'), {
                  count: matches.length.toLocaleString(),
                })}
              </button>
              <button
                type="button"
                className="excel-link"
                disabled={!picked.size}
                onClick={() => change({ ...choice, picked: new Set() })}
              >
                {t('Clear picks')}
              </button>
            </>
          )}
          <button
            type="button"
            className="excel-link"
            disabled={!picked.size}
            onClick={() => setPreviewPicked(!previewPicked)}
          >
            {picking
              ? t('Preview picked rows') + ' (' + picked.size.toLocaleString() + ')'
              : t('Change picks')}
          </button>
          {picking && <p>{t('Picks stay checked when you search again.')}</p>}
        </div>
      )}
      <details className="excel-columns">
        <summary>
          <Columns3 size={15} aria-hidden /> {t('Choose columns')} ({included.length} {t('of')}{' '}
          {all.length})
        </summary>
        <div className="excel-column-tools">
          <label>
            {t('Search')}
            <input
              ref={columnInput}
              type="search"
              aria-label={t('Search') + ' · ' + t('Choose columns')}
              value={columnSearch}
              onChange={(event) => setColumnSearch(event.currentTarget.value)}
            />
          </label>
          {columnSearch && (
            <>
              <button
                className="excel-link"
                type="button"
                onClick={() => {
                  setColumnSearch('');
                  columnInput.current?.focus();
                }}
              >
                {t('Clear')}
              </button>
              <span role="status">
                {shown.length ? shown.length + ' ' + t('of') + ' ' + all.length : t('No matches')}
              </span>
            </>
          )}
          <button
            type="button"
            className="excel-link"
            onClick={() => change({ ...choice, columns: order })}
          >
            {t('All columns')}
          </button>
          <button
            type="button"
            className="excel-link"
            onClick={() => change({ ...choice, columns: [] })}
          >
            {t('Clear columns')}
          </button>
        </div>
        <p>{t('Choose a position for each checked column. Column 1 is the leftmost in Excel.')}</p>
        <div className="excel-columns-grid">
          {shown.map((i) => (
            <div key={i} className="excel-column-choice">
              <label className="excel-check">
                <input
                  type="checkbox"
                  checked={included.includes(i)}
                  onChange={(e) =>
                    change({
                      ...choice,
                      columns: order.filter((n) =>
                        n === i ? e.target.checked : included.includes(n),
                      ),
                    })
                  }
                />
                {sheet.columns[i]}
              </label>
              {included.includes(i) && (
                <select
                  aria-label={formatUi(t('Position of {column}'), { column: sheet.columns[i] })}
                  value={included.indexOf(i) + 1}
                  disabled={included.length === 1}
                  onChange={(event) => moveColumn(i, Number(event.target.value) - 1)}
                >
                  {included.map((_, index) => (
                    <option key={index} value={index + 1}>
                      {index + 1}
                    </option>
                  ))}
                </select>
              )}
            </div>
          ))}
        </div>
      </details>
      <ExcelRows
        key={JSON.stringify([field, search, filter, choice.branch, picking])}
        sheet={picking ? sheet : output}
        indexes={picking ? matches : undefined}
        picked={picking ? picked : undefined}
        columns={picking ? columns : undefined}
        onPick={(index) => {
          const next = new Set(picked);
          if (!next.delete(index)) next.add(index);
          change({ ...choice, picked: next });
        }}
      />
    </section>
  );
}

function ContextDetails({ sheet }: { sheet: ExcelSheet }) {
  const t = useUiText();
  return (
    <details className="excel-context">
      <summary>
        {sheet.name} · {t('Included with this workbook')}
      </summary>
      <dl>
        {sheet.rows.map(([name, value, extra], i) => (
          <div key={i}>
            <dt>{name}</dt>
            <dd>
              {value}
              {extra != null && ' · ' + extra}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function ExcelSelectionPanel({
  selection,
  choices,
  change,
  addTotals,
  onTotals,
}: {
  selection: Selection;
  choices: ExcelChoices;
  change: (choices: ExcelChoices) => void;
  addTotals: boolean;
  onTotals: (include: boolean) => void;
}) {
  const t = useUiText();
  const { tables, sheets, sheet: totals, summary, context, skipped } = selection;
  const [active, setActive] = useState(0);
  const current = tables[active];
  if (!current)
    return (
      <p>{t('There are no tables to export. Close this preview and check the latest results.')}</p>
    );
  const output = sheets.find((sheet) => sheet.name === current.name);
  const groups = summary.sheets.find((sheet) => sheet.name === current.name)?.groups;
  const warnings = context.flatMap((sheet) => sheet.rows.filter(([key]) => key === 'Warning'));
  const tree = totals.name === 'Part totals';
  return (
    <>
      {(tables.length > 1 || !output) && (
        <fieldset className="excel-sheets">
          <legend>{t('Sheets to include')}</legend>
          <div>
            {tables.map((sheet, i) => {
              const choice = Object.hasOwn(choices, sheet.name) ? choices[sheet.name] : {};
              return (
                <div key={sheet.name} data-active={active === i}>
                  <input
                    type="checkbox"
                    checked={choice.include !== false}
                    aria-label={t('Include') + ' ' + sheet.name}
                    onChange={(e) => {
                      change({
                        ...choices,
                        [sheet.name]: { ...choice, include: e.target.checked },
                      });
                      if (e.target.checked) setActive(i);
                      else if (active === i) {
                        const next = tables.findIndex(
                          (table, index) => index !== i && choices[table.name]?.include !== false,
                        );
                        if (next >= 0) setActive(next);
                      }
                    }}
                  />
                  <button type="button" aria-pressed={active === i} onClick={() => setActive(i)}>
                    {sheet.name} (
                    {(sheets.find((s) => s.name === sheet.name)?.rows.length ?? 0).toLocaleString()}
                    )
                  </button>
                </div>
              );
            })}
          </div>
          <p>
            {t(
              'Choose a sheet name to edit it. Filters apply to that sheet only. Saved balances and report totals keep their original scope.',
            )}
          </p>
        </fieldset>
      )}
      {(skipped > 0 || !!warnings.length) && (
        <details className="excel-warnings">
          <summary>
            {skipped
              ? formatUi(t('Check {rows} in Review. Part totals omit these rows.'), {
                  rows: count(skipped, t),
                })
              : warnings.length === 1
                ? t('Check 1 warning before using these quantities')
                : formatUi(t('Check {count} warnings before using these quantities'), {
                    count: warnings.length,
                  })}
          </summary>
          {Array.from(selection.reasons, ([reason, affected]) => (
            <p key={reason}>
              {count(affected, t)} · {reason}
            </p>
          ))}
          {warnings.map((row, i) => (
            <p key={i}>{row[1]}</p>
          ))}
        </details>
      )}
      <SheetEditor
        key={current.name}
        sheet={current}
        output={output}
        choice={Object.hasOwn(choices, current.name) ? choices[current.name] : {}}
        change={(choice) => change({ ...choices, [current.name]: choice })}
        totals={
          (tree || !!totals.rows.length || addTotals) && (
            <label className="excel-check">
              <input
                type="checkbox"
                checked={addTotals}
                disabled={!addTotals && !totals.rows.length}
                onChange={(e) => onTotals(e.target.checked)}
              />
              {tree ? t('Add totals by part and unit') : t('Add quantity totals by type and unit')}
            </label>
          )
        }
      />
      {!!totals.rows.length && (
        <div className="excel-summary">
          <details>
            <summary>
              {tree ? t('Preview part totals') : t('Preview quantity totals')} (
              {totals.rows.length.toLocaleString()})
            </summary>
            <p>
              {tree
                ? t(
                    'Signed totals use the selected occurrences only. They do not account for stock or orders.',
                  )
                : t(
                    'Blank quantities and unknown units are excluded. Stock units and purchase units stay separate.',
                  )}
            </p>
            <ExcelRows sheet={totals} />
          </details>
        </div>
      )}
      {!!groups?.length && (
        <details className="excel-breakdown">
          <summary>{t('Row counts by type and unit')}</summary>
          <ExcelRows
            sheet={{
              name: current.name + ' ' + t('row counts'),
              columns: [t('Type'), t('Unit'), t('Rows')],
              rows: groups.map((group) => [group.type, group.unit || '—', group.count]),
            }}
          />
        </details>
      )}
      {context.map((sheet) => (
        <ContextDetails key={sheet.name} sheet={sheet} />
      ))}
    </>
  );
}
