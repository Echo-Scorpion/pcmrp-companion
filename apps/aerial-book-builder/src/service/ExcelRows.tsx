import { useUiText } from './interfaceLanguage';
import { formatUi } from './interfaceLanguage/issue';
import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ExcelSheet } from './excelWorkbook';
import { previewPage, previewPageInput } from './excelPreview';

export function ExcelRows({
  sheet,
  indexes,
  columns,
  picked,
  onPick,
}: {
  sheet: ExcelSheet;
  indexes?: readonly number[];
  columns?: readonly number[];
  picked?: ReadonlySet<number>;
  onPick?: (index: number) => void;
}) {
  const t = useUiText();
  const [at, setAt] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  const region = useRef<HTMLDivElement>(null);
  const { count, page, last, first, visible } = previewPage(sheet.rows.length, indexes, at);
  function move(next: number) {
    setDraft(null);
    setAt(next);
    // Keep the same columns in view when moving to a different page.
    if (region.current && next !== page) region.current.scrollTop = 0;
  }
  const fields = columns ?? sheet.columns.map((_, i) => i);
  if (!count) return <p>{t('No rows match. Change the search or the row filter.')}</p>;
  if (!fields.length) return <p>{t('Choose columns to see your preview.')}</p>;
  return (
    <>
      <div
        ref={region}
        className="excel-table-scroll"
        tabIndex={0}
        role="region"
        aria-label={formatUi(t('{sheet} preview rows'), { sheet: sheet.name })}
        aria-keyshortcuts={last ? 'Home End PageUp PageDown' : undefined}
        onKeyDown={(e) => {
          if (!last || e.target !== e.currentTarget || e.altKey || e.metaKey || e.ctrlKey) return;
          const targets = {
            Home: 0,
            End: last,
            PageUp: Math.max(0, page - 1),
            PageDown: Math.min(last, page + 1),
          };
          if (!Object.hasOwn(targets, e.key)) return;
          e.preventDefault();
          move(targets[e.key as keyof typeof targets]);
        }}
      >
        <table aria-label={formatUi(t('{sheet} preview'), { sheet: sheet.name })}>
          <thead>
            <tr>
              {picked && (
                <th className="excel-pick" scope="col">
                  {t('Pick')}
                </th>
              )}
              {fields.map((field) => (
                <th key={field} scope="col">
                  {sheet.columns[field]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((index) => {
              const row = sheet.rows[index];
              return (
                <tr key={index} data-checked={picked?.has(index) || undefined}>
                  {picked && (
                    <td className="excel-pick">
                      <input
                        type="checkbox"
                        checked={picked.has(index)}
                        aria-label={
                          t('Pick row') + ' ' + (index + 1) + ' · ' + (row[fields[0]] ?? '')
                        }
                        onChange={() => onPick?.(index)}
                      />
                    </td>
                  )}
                  {fields.map((field) => (
                    <td
                      key={field}
                      data-number={typeof row[field] === 'number' || undefined}
                      data-negative={
                        (typeof row[field] === 'number' && row[field] < 0) ||
                        (['Usage per parent', 'Extended', 'Extended total'].includes(
                          sheet.columns[field],
                        ) &&
                          typeof row[field] === 'string' &&
                          row[field].startsWith('-')) ||
                        undefined
                      }
                      data-tree={sheet.columns[field] === 'Tree' || undefined}
                    >
                      {row[field]}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {last > 0 && (
        <div className="excel-pages">
          <span aria-live="polite" aria-atomic="true">
            {(first + 1).toLocaleString()}–{(first + visible.length).toLocaleString()} {t('of')}{' '}
            {count.toLocaleString()}
          </span>
          <button
            type="button"
            disabled={!page}
            aria-label={t('Previous preview rows')}
            onClick={() => move(page - 1)}
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
          <label>
            {t('Page')}
            <input
              type="number"
              min={1}
              max={last + 1}
              value={draft ?? page + 1}
              aria-invalid={draft !== null || undefined}
              onChange={(e) => {
                const target = previewPageInput(e.currentTarget.value, last);
                if (target === null) setDraft(e.currentTarget.value);
                else move(target);
              }}
              onBlur={() => setDraft(null)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (draft !== null) {
                  e.currentTarget.reportValidity();
                  return;
                }
                region.current?.focus();
              }}
              required
            />
            {t('of')} {(last + 1).toLocaleString()}
          </label>
          <button
            type="button"
            disabled={page === last}
            aria-label={t('Next preview rows')}
            onClick={() => move(page + 1)}
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>
      )}
    </>
  );
}
