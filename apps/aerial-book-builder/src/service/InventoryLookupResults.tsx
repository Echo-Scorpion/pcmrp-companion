import { quantityAttributes } from '../lib/quantityAttributes';
import { catalogTypingMs } from './catalogSearchDelay';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import PartTypeBadge from './PartTypeBadge';
import { lookupInventory, type LookupOwner } from './inventoryLookup';
import type { InventoryQuery, InventoryResponse, InventoryRow } from './generated/types.gen';
import { sameSelection } from './inventorySession';
import ExcelExport from './ExcelExport';
import { inventoryScopes, partsWorkbook } from './inventoryExcel';

const pageSize = 100;
const rowHeight = 42;
const headerHeight = 34;
const quantity = new Intl.NumberFormat(undefined, { maximumFractionDigits: 20 });
export function InventoryLookupResults({
  owner,
  deny,
  query,
  onPick,
  selected,
  excluded,
  allowExport,
}: {
  owner: LookupOwner;
  deny: () => void;
  query: InventoryQuery;
  onPick: (row: InventoryRow) => void;
  selected?: ReadonlyMap<string, InventoryRow>;
  excluded?: string;
  allowExport?: boolean;
}) {
  // The parent keys this list by the complete query and signed-in identity.
  // Keep this read stable when the surrounding editor receives a status update.
  const [selection] = useState(() => ({ owner, query }));
  const [rows, setRows] = useState<InventoryRow[]>([]);
  const [total, setTotal] = useState<number>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [first, setFirst] = useState(0);
  const [active, setActive] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const baseline = useRef<InventoryResponse | null>(null);
  const id = useId();
  const load = useCallback(
    async (offset: number) => {
      if (request.current) return;
      const task = new AbortController();
      request.current = task;
      setBusy(true);
      setError('');
      try {
        const data = await lookupInventory(
          {
            ...selection.query,
            limit: pageSize,
            offset,
            sort_field: selection.query.sort_field ?? 'partno',
            sort_dir: selection.query.sort_dir ?? 'asc',
            include_purchase_sizing: true,
          },
          selection.owner,
          deny,
          task.signal,
        );
        if (
          offset &&
          baseline.current &&
          (!sameSelection(baseline.current, data) ||
            baseline.current.result.total !== data.result.total)
        ) {
          throw new Error('Inventory changed while you were browsing. Refresh the results.');
        }
        if (!data.result.items.length && data.result.total > offset)
          throw new Error('The next inventory rows could not be loaded.');
        if (!offset) baseline.current = data;
        setTotal(data.result.total);
        setRows((previous) => (offset ? [...previous, ...data.result.items] : data.result.items));
      } catch (e) {
        if (!task.signal.aborted)
          setError(e instanceof Error ? e.message : 'Could not load inventory.');
      } finally {
        if (request.current === task) {
          request.current = null;
          if (!task.signal.aborted) setBusy(false);
        }
      }
    },
    [selection, deny],
  );
  useEffect(() => {
    const typing =
      selection.query.search?.trim() || Object.keys(selection.query.column_filters ?? {}).length;
    const timer = setTimeout(() => void load(0), typing ? catalogTypingMs : 0);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [load, selection]);
  function move(index: number) {
    setActive(index);
    const container = scroll.current;
    if (!container) return;
    if (index * rowHeight < container.scrollTop) container.scrollTop = index * rowHeight;
    else if (headerHeight + (index + 1) * rowHeight > container.scrollTop + container.clientHeight)
      container.scrollTop = headerHeight + (index + 1) * rowHeight - container.clientHeight;
    if (index >= rows.length - 6 && total !== undefined && rows.length < total && !error)
      void load(rows.length);
  }
  return (
    <>
      <div className="lookup-status flex items-center justify-between gap-2">
        <span role="status">
          {error
            ? ''
            : total === undefined
              ? 'Searching…'
              : total === 0
                ? 'No matching parts.'
                : `${total.toLocaleString()} matching ${total === 1 ? 'part' : 'parts'}`}
        </span>
        {allowExport && (
          <ExcelExport
            title="Save all matching inventory parts"
            source={selection}
            disabled={total === undefined || !!error}
            quickDisabled={!total}
            alternatives={inventoryScopes(
              selection.query,
              selected ? [...selected.keys()] : [],
              (scope) => (signal, progress) =>
                partsWorkbook(baseline.current, selection.query, deny, signal, progress, scope),
            )}
            workbook={(signal, progress) =>
              partsWorkbook(baseline.current, selection.query, deny, signal, progress)
            }
          />
        )}
      </div>
      {error && (
        <div role="alert">
          {error}{' '}
          <button
            type="button"
            onClick={() => {
              if (scroll.current) scroll.current.scrollTop = 0;
              setFirst(0);
              setActive(0);
              setRows([]);
              setTotal(undefined);
              void load(0);
            }}
          >
            Refresh results
          </button>
        </div>
      )}
      <div
        className="lookup-scroll"
        data-multiple={Boolean(selected)}
        ref={scroll}
        role="listbox"
        aria-label="Inventory search results"
        aria-multiselectable={selected ? true : undefined}
        tabIndex={0}
        aria-busy={busy}
        aria-activedescendant={
          rows[active] && active >= first && active < first + 32 ? id + '-' + active : undefined
        }
        onScroll={(e) => {
          const el = e.currentTarget;
          setFirst(Math.max(0, Math.floor(el.scrollTop / rowHeight) - 3));
          if (
            !error &&
            total !== undefined &&
            rows.length < total &&
            el.scrollTop + el.clientHeight > el.scrollHeight - rowHeight * 6
          )
            void load(rows.length);
        }}
        onKeyDown={(e) => {
          if (!rows.length) return;
          if (e.key === 'Enter' || (e.key === ' ' && selected)) {
            e.preventDefault();
            if (rows[active] && rows[active].partno !== excluded && !error) onPick(rows[active]);
            return;
          }
          if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(e.key))
            return;
          e.preventDefault();
          const page = Math.max(
            1,
            Math.floor(((scroll.current?.clientHeight ?? rowHeight) - headerHeight) / rowHeight),
          );
          const next =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? rows.length - 1
                : active +
                  ({ ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page }[e.key] ?? 0);
          move(Math.max(0, Math.min(next, rows.length - 1)));
        }}
      >
        <div className="lookup-columns" aria-hidden="true" style={{ height: headerHeight }}>
          {selected && <span />}
          <span>Part number</span>
          <span>Description</span>
          <span>Part type</span>
          <span>On hand</span>
        </div>
        <div className="lookup-rows" style={{ height: rows.length * rowHeight }}>
          {rows.slice(first, first + 32).map((row, i) => {
            const index = first + i;
            return (
              <div
                key={row.partno}
                role="option"
                id={id + '-' + index}
                aria-selected={selected ? selected.has(row.partno) : active === index}
                aria-disabled={row.partno === excluded || !!error}
                aria-posinset={index + 1}
                aria-setsize={total}
                className="lookup-row"
                data-stripe={index % 2}
                data-active={active === index}
                style={{ height: rowHeight, top: index * rowHeight }}
                onClick={() => {
                  if (row.partno !== excluded && !error) {
                    setActive(index);
                    onPick(row);
                  }
                }}
              >
                {selected && (
                  <span className="lookup-selection-box" aria-hidden="true">
                    {selected.has(row.partno) && <Check size={13} strokeWidth={3} />}
                  </span>
                )}
                <strong title={row.partno}>{row.partno}</strong>
                <span title={row.descript ?? ''}>{row.descript}</span>
                <span title={row.parttype}>
                  <PartTypeBadge typeName={row.parttype} />
                </span>
                <span className="lookup-quantity" {...quantityAttributes(row.onhand)}>
                  {row.onhand == null ? '—' : quantity.format(row.onhand)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
