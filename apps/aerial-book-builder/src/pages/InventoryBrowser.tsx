import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Package, RefreshCw, Copy, Eye, FileEdit, FileText } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Loading } from '../components/Loading';
import { useLocation, useNavigate } from 'react-router-dom';
import { sidecarCall } from '../hooks/useSidecar';
import { useToast } from '../hooks/useToast';
import { useShortcutListeners } from '../hooks/useShortcutListeners';
import { useLogger } from '../hooks/useLogger';
import { usePartTypes } from '../hooks/usePartTypes';
import { usePersistedFilters } from '../hooks/usePersistedFilters';
import { useServerQuery } from '../hooks/useServerQuery';
import { InventoryDetailPanel } from '../components/InventoryDetailPanel';
import { InventoryFilters } from '../components/InventoryFilters';
import { InventoryTable } from '../components/InventoryTable';
import { InventoryBatchActions } from '../components/InventoryBatchActions';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import { useDiffHighlight } from '../hooks/useDiffHighlight';
import { useColumnResize } from '../hooks/useColumnResize';
import { useTableKeyNav } from '../hooks/useTableKeyNav';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { observationWarning, refreshData } from '../lib/refreshData';
import {
  type InventoryPart,
  type SortField,
  type SortDir,
  type ColumnFilter,
  type QuickFilter,
  COLUMNS,
  ROW_HEIGHT,
  INV_DIFF_FIELDS,
} from './inventoryTypes';

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Convert client-side column filters into a JSON-serializable format for the server. */
function serializeColumnFilters(filters: Record<string, ColumnFilter>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [field, filter] of Object.entries(filters)) {
    if (filter instanceof Set) {
      result[field] = { type: 'set', values: Array.from(filter) };
    } else {
      result[field] = { type: 'numeric', ...filter };
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/*  Main Component                                                     */
/* ------------------------------------------------------------------ */

export function InventoryBrowser() {
  const { logAction } = useLogger('inventory-browser');
  const { addToast } = useToast();
  const { currentUser } = useCurrentUser();
  const navigate = useNavigate();
  const location = useLocation();
  const [releasedSearchKey, setReleasedSearchKey] = useState<string | null>(null);
  const { partTypes } = usePartTypes();

  // Persisted simple filters (search, type, quick, sort)
  const urlSearch =
    releasedSearchKey === location.key ? null : new URLSearchParams(location.search).get('search');
  const {
    filters: pf,
    setFilter: setPf,
    resetFilters: resetPf,
  } = usePersistedFilters('inventory-browser', {
    searchText: '',
    typeFilter: 'ALL',
    sortField: 'partno' as SortField,
    sortDir: 'asc' as SortDir,
    quickFilter: 'all' as QuickFilter,
  });
  const searchText = urlSearch || pf.searchText;
  const releaseLinkedSearch = useCallback(() => {
    if (urlSearch === null) return;
    // Let the first edit control the input while the router replaces this history entry.
    setReleasedSearchKey(location.key);
    const next = new URLSearchParams(location.search);
    next.delete('search');
    void navigate(
      { pathname: location.pathname, search: next.toString(), hash: location.hash },
      { replace: true, state: location.state },
    );
  }, [location, navigate, urlSearch]);
  const setSearchText = useCallback(
    (value: string) => {
      setPf('searchText', value);
      releaseLinkedSearch();
    },
    [releaseLinkedSearch, setPf],
  );
  const [debouncedSearch, setDebouncedSearch] = useState(searchText);
  const typeFilter = pf.typeFilter;
  const setTypeFilter = useCallback((v: string) => setPf('typeFilter', v), [setPf]);
  const sortField = pf.sortField;
  const setSortField = useCallback((v: SortField) => setPf('sortField', v), [setPf]);
  const sortDir = pf.sortDir;
  const setSortDir = useCallback((v: SortDir) => setPf('sortDir', v), [setPf]);
  const [columnFilters, setColumnFilters] = useState<Record<string, ColumnFilter>>(() => {
    try {
      const raw = localStorage.getItem('inv-col-filters');
      if (raw) {
        const obj = JSON.parse(raw) as Record<
          string,
          { type: string; values?: string[]; min?: number; max?: number; nonZero?: boolean }
        >;
        const result: Record<string, ColumnFilter> = {};
        for (const [field, sf] of Object.entries(obj)) {
          if (sf.type === 'set') {
            result[field] = new Set(sf.values ?? []);
          } else {
            const nf: { min?: number; max?: number; nonZero?: boolean } = {};
            if (sf.min !== undefined) nf.min = sf.min;
            if (sf.max !== undefined) nf.max = sf.max;
            if (sf.nonZero !== undefined) nf.nonZero = sf.nonZero;
            result[field] = nf;
          }
        }
        return result;
      }
    } catch {
      /* fall through */
    }
    return {};
  });
  // Persist column filters to localStorage
  useEffect(() => {
    try {
      if (Object.keys(columnFilters).length === 0) {
        localStorage.removeItem('inv-col-filters');
      } else {
        const obj: Record<string, unknown> = {};
        for (const [field, filter] of Object.entries(columnFilters)) {
          if (filter instanceof Set) {
            obj[field] = { type: 'set', values: Array.from(filter) };
          } else {
            obj[field] = { type: 'numeric', ...filter };
          }
        }
        localStorage.setItem('inv-col-filters', JSON.stringify(obj));
      }
    } catch {
      /* silently fail if storage full */
    }
  }, [columnFilters]);

  const [openFilter, setOpenFilter] = useState<SortField | null>(null);
  const [selectedPart, setSelectedPart] = useState<InventoryPart | null>(null);
  const [checkedParts, setCheckedParts] = useState<Set<string>>(new Set());
  const [bulkType, setBulkType] = useState('');
  const quickFilter = pf.quickFilter;
  const setQuickFilter = useCallback((v: QuickFilter) => setPf('quickFilter', v), [setPf]);
  const lastCheckedPart = useRef<string | null>(null);

  const parentRef = useRef<HTMLDivElement>(null);

  // ---- Debounced search (local UX — controls input feel) ----
  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(searchText), 150);
    return () => clearTimeout(id);
  }, [searchText]);

  // ---- Build server query params from filter state ----
  const queryParams = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (debouncedSearch) p.search = debouncedSearch;
    if (typeFilter !== 'ALL') p.type_filter = typeFilter;
    if (quickFilter !== 'all') p.quick_filter = quickFilter;
    if (sortField) p.sort_field = sortField;
    if (sortDir) p.sort_dir = sortDir;
    if (Object.keys(columnFilters).length > 0) {
      p.column_filters = serializeColumnFilters(columnFilters);
    }
    return p;
  }, [debouncedSearch, typeFilter, quickFilter, sortField, sortDir, columnFilters]);

  // ---- Server query hook ----
  const {
    items,
    total,
    aggregates,
    loading,
    loadingMore,
    error,
    moreFailed,
    confirmed,
    loadMore,
    refetch,
  } = useServerQuery<InventoryPart>('query_inventory', queryParams);
  const hasQueryFilters = Boolean(
    queryParams.search ||
    queryParams.type_filter ||
    queryParams.quick_filter ||
    queryParams.column_filters,
  );

  // Diff highlighting on refresh (operates on current page items)
  const diffs = useDiffHighlight(items, 'partno', INV_DIFF_FIELDS);

  // ---- Unique types for filter dropdown (fetched from server) ----
  const [uniqueTypes, setUniqueTypes] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    sidecarCall<string[]>('get_filter_values', { column: 'parttype' })
      .then((values) => {
        if (!cancelled) setUniqueTypes(values);
      })
      .catch(() => {
        /* keep empty */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ---- Open filter values (cross-filtered, fetched from server) ----
  const [openFilterValues, setOpenFilterValues] = useState<string[]>([]);
  useEffect(() => {
    if (!openFilter) {
      setOpenFilterValues([]);
      return;
    }
    const openCol = COLUMNS.find((c) => c.key === openFilter);
    if (openCol?.numeric) {
      setOpenFilterValues([]);
      return;
    }
    let cancelled = false;
    // Build params excluding the currently open filter column
    const filterParams: Record<string, unknown> = { column: openFilter };
    if (debouncedSearch) filterParams.search = debouncedSearch;
    if (typeFilter !== 'ALL') filterParams.type_filter = typeFilter;
    if (quickFilter !== 'all') filterParams.quick_filter = quickFilter;
    // Serialize column filters excluding the open one
    const otherFilters: Record<string, ColumnFilter> = {};
    for (const [f, filter] of Object.entries(columnFilters)) {
      if (f !== openFilter) otherFilters[f] = filter;
    }
    if (Object.keys(otherFilters).length > 0) {
      filterParams.column_filters = serializeColumnFilters(otherFilters);
    }
    sidecarCall<string[]>('get_filter_values', filterParams)
      .then((values) => {
        if (!cancelled) setOpenFilterValues(values);
      })
      .catch(() => {
        if (!cancelled) setOpenFilterValues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [openFilter, debouncedSearch, typeFilter, quickFilter, columnFilters]);

  // ---- Totals from server aggregates ----
  const totals = useMemo(
    () => ({
      onhand: aggregates.onhand ?? 0,
      area2qty: aggregates.area2qty ?? 0,
      onorder: aggregates.onorder ?? 0,
      avail: aggregates.avail ?? 0,
      to_make: aggregates.to_make ?? 0,
    }),
    [aggregates],
  );

  // Column resizing (persisted)
  const INV_RESIZE_COLUMNS = useMemo(
    () => [
      { key: 'partno', initialWidth: 160, minWidth: 100 },
      { key: 'descript', initialWidth: 260, minWidth: 120 },
      { key: 'parttype', initialWidth: 100, minWidth: 60 },
      { key: 'onhand', initialWidth: 80, minWidth: 50 },
      { key: 'area2qty', initialWidth: 80, minWidth: 50 },
      { key: 'onorder', initialWidth: 80, minWidth: 50 },
      { key: 'avail', initialWidth: 80, minWidth: 50 },
      { key: 'to_make', initialWidth: 80, minWidth: 50 },
      { key: 'locate', initialWidth: 100, minWidth: 60 },
      { key: 'lead_days', initialWidth: 70, minWidth: 50 },
    ],
    [],
  );
  const { widths: colWidths, getResizeHandleProps } = useColumnResize({
    storageKey: 'inv-col-widths',
    columns: INV_RESIZE_COLUMNS,
  });
  const dynamicGridTemplate = `36px ${INV_RESIZE_COLUMNS.map((c) => `${colWidths[c.key]}fr`).join(' ')}`;

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    part: InventoryPart;
  } | null>(null);

  // Shortcut listener for Ctrl+F
  useShortcutListeners();

  // ---- Virtualizer ----
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  // ---- Infinite scroll: load more when near bottom ----
  useEffect(() => {
    const el = parentRef.current;
    if (!el || !confirmed || loadingMore || error) return;
    const handleScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = el;
      if (
        clientHeight > 0 &&
        scrollHeight - scrollTop - clientHeight < 200 &&
        items.length < total
      ) {
        loadMore();
      }
    };
    // Scrolling could have reached the bottom while a cached page was being checked.
    handleScroll();
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [items.length, total, confirmed, loadingMore, loadMore, error]);

  // Keyboard navigation for table rows
  const handleKeyEnter = useCallback(
    (index: number) => {
      const part = items[index];
      if (part) {
        lastCheckedPart.current = part.partno;
        setSelectedPart(selectedPart?.partno === part.partno ? null : part);
        setCheckedParts(new Set([part.partno]));
      }
    },
    [items, selectedPart],
  );

  const handleKeySpace = useCallback(
    (index: number) => {
      const pn = items[index]?.partno;
      if (pn) {
        lastCheckedPart.current = pn;
        // Space changes the checks. Enter opens the editable details.
        setSelectedPart(null);
        setCheckedParts((prev) => {
          const next = new Set(prev);
          if (next.has(pn)) next.delete(pn);
          else next.add(pn);
          return next;
        });
      }
    },
    [items],
  );

  const handleKeySelectAll = useCallback(() => {
    lastCheckedPart.current = null;
    setCheckedParts(new Set(items.map((p) => p.partno)));
    setSelectedPart(null);
  }, [items]);

  const handleKeyDeselectAll = useCallback(() => {
    lastCheckedPart.current = null;
    setCheckedParts(new Set());
    setSelectedPart(null);
  }, []);

  const handleKeyContextMenu = useCallback(
    (index: number) => {
      const part = items[index];
      if (!part) return;
      const el = parentRef.current;
      const rect = el?.getBoundingClientRect();
      const x = (rect?.left ?? 100) + 100;
      const y = (rect?.top ?? 100) + index * ROW_HEIGHT - (el?.scrollTop ?? 0) + ROW_HEIGHT / 2;
      setContextMenu({ x, y, part });
    },
    [items],
  );

  const {
    focusedIndex: keyFocusedIndex,
    setFocusedIndex: setKeyFocusedIndex,
    handleKeyDown,
  } = useTableKeyNav({
    rowCount: items.length,
    onEnter: handleKeyEnter,
    onSpace: handleKeySpace,
    onSelectAll: handleKeySelectAll,
    onDeselectAll: handleKeyDeselectAll,
    onContextMenu: handleKeyContextMenu,
    scrollRef: parentRef,
    rowHeight: ROW_HEIGHT,
  });

  // The shared hook clamps indices. Resolve the previously focused part before paint.
  const keyboardRow = useRef({ items, index: keyFocusedIndex });
  useLayoutEffect(() => {
    const previous = keyboardRow.current;
    keyboardRow.current = { items, index: keyFocusedIndex };
    if (previous.items === items || previous.index === null) return;
    const partno = previous.items[previous.index]?.partno;
    if (items[previous.index]?.partno === partno) return;

    const next = items.findIndex((row) => row.partno === partno);
    setKeyFocusedIndex(next < 0 ? null : next);
    const grid = parentRef.current;
    if (next >= 0 && grid && grid.ownerDocument.activeElement === grid) {
      virtualizer.scrollToIndex(next);
    }
  }, [items, keyFocusedIndex, setKeyFocusedIndex, virtualizer]);

  // ---- Sync detail panel with latest data from items ----
  useEffect(() => {
    if (!selectedPart) return;
    const fresh = items.find((p) => p.partno === selectedPart.partno);
    if (!fresh) {
      setSelectedPart(null);
    } else if (fresh !== selectedPart) {
      setSelectedPart(fresh);
    }
  }, [items, selectedPart]);

  // ---- Clear checkbox selection when filters change ----
  useEffect(() => {
    setCheckedParts(new Set());
    lastCheckedPart.current = null;
    setBulkType('');
    setKeyFocusedIndex(null);
  }, [debouncedSearch, typeFilter, quickFilter, columnFilters, setKeyFocusedIndex]);

  // A refresh can bring back just the first page. A range follows its part,
  // not an old row number, and a bulk edit can only include loaded rows.
  useEffect(() => {
    if (
      lastCheckedPart.current !== null &&
      !items.some((row) => row.partno === lastCheckedPart.current)
    )
      lastCheckedPart.current = null;
    setCheckedParts((previous) => {
      if (!previous.size) return previous;
      const retained = new Set(
        items.filter((row) => previous.has(row.partno)).map((row) => row.partno),
      );
      return retained.size === previous.size ? previous : retained;
    });
  }, [items]);

  // ---- Sort handler ----
  const handleSort = useCallback(
    (field: SortField, dir: SortDir) => {
      setSortField(field);
      setSortDir(dir);
    },
    [setSortField, setSortDir],
  );

  // ---- Column filter handler ----
  const handleColumnFilter = useCallback((field: string, filter: ColumnFilter | null) => {
    setColumnFilters((prev) => {
      const next = { ...prev };
      if (filter === null) {
        delete next[field];
      } else {
        next[field] = filter;
      }
      return next;
    });
  }, []);

  // ---- Row click (plain / ctrl / shift) ----
  const handleRowClick = useCallback(
    (part: InventoryPart, index: number, e: React.MouseEvent) => {
      if (items[index]?.partno !== part.partno) return;
      const anchor = lastCheckedPart.current;
      const from =
        e.shiftKey && anchor !== null ? items.findIndex((row) => row.partno === anchor) : -1;
      if (from >= 0) {
        // Shift+click: range select
        e.preventDefault();
        setCheckedParts((prev) => {
          const next = new Set(prev);
          const lo = Math.min(from, index);
          const hi = Math.max(from, index);
          for (let i = lo; i <= hi; i++) {
            next.add(items[i].partno);
          }
          return next;
        });
        setSelectedPart(null);
      } else if (e.ctrlKey || e.metaKey) {
        // Ctrl+click: toggle in multi-selection
        setCheckedParts((prev) => {
          const next = new Set(prev);
          if (next.has(part.partno)) next.delete(part.partno);
          else next.add(part.partno);
          // Show detail panel only if exactly 1 remains
          if (next.size === 1) {
            const solo = items.find((p) => next.has(p.partno));
            setSelectedPart(solo ?? null);
          } else {
            setSelectedPart(null);
          }
          return next;
        });
        lastCheckedPart.current = part.partno;
      } else {
        // Plain click: single select
        setCheckedParts(new Set([part.partno]));
        setSelectedPart(part);
        lastCheckedPart.current = part.partno;
      }
    },
    [items],
  );

  // ---- Select all visible ----
  const handleSelectAll = useCallback(() => {
    lastCheckedPart.current = null;
    setCheckedParts((prev) => {
      if (prev.size === items.length && items.every((p) => prev.has(p.partno))) {
        return new Set();
      }
      return new Set(items.map((p) => p.partno));
    });
  }, [items]);

  // ---- Bulk type change ----
  const canApply = confirmed && searchText === debouncedSearch;
  const handleBulkTypeChange = useCallback(async () => {
    if (!bulkType || checkedParts.size < 2 || !canApply) return;
    const parts = items.filter((row) => checkedParts.has(row.partno)).map((row) => row.partno);
    if (parts.length !== checkedParts.size) return;
    logAction('bulk_override', { part_count: parts.length, new_type: bulkType });
    setCheckedParts(new Set());
    setBulkType('');
    lastCheckedPart.current = null;
    try {
      const result = await sidecarCall<{
        ok: boolean;
        count: number;
        failed: { part_number: string; error: string }[];
      }>('set_overrides_batch', {
        overrides: parts.map((partno) => ({ part_number: partno, ticket_type: bulkType })),
        user_id: currentUser?.id,
      });
      if (result.failed.length > 0) {
        addToast(`Failed to save ${result.failed.length} of ${parts.length} overrides`, 'error');
      } else {
        addToast(`Changed type to ${bulkType} for ${parts.length} parts`, 'success');
      }
      refetch();
    } catch {
      addToast(`Failed to save overrides`, 'error');
    }
  }, [bulkType, checkedParts, items, canApply, addToast, logAction, currentUser, refetch]);

  // Both badges read the confirmed row after the save. The editor shows refusals.
  const handleTypeOverride = useCallback(
    async (partno: string, newType: string) => {
      await sidecarCall('set_override', {
        part_number: partno,
        ticket_type: newType,
        user_id: currentUser?.id,
      });
      refetch();
    },
    [currentUser, refetch],
  );

  // ---- Lead time override ----
  const handleLeadTimeOverride = useCallback(
    async (partNumber: string, days: number) => {
      try {
        await sidecarCall('set_part_lead_override', {
          part_number: partNumber.toUpperCase(),
          lead_days: days,
        });
        addToast(`Lead time set to ${days}d for ${partNumber}`, 'success');
        refetch();
      } catch (err) {
        addToast(`Failed to set lead time: ${err}`, 'error');
      }
    },
    [addToast, refetch],
  );

  // ---- Lead time reset ----
  const handleLeadTimeReset = useCallback(
    async (partNumber: string) => {
      try {
        await sidecarCall('delete_part_lead_override', { part_number: partNumber.toUpperCase() });
        addToast(`Lead time reset for ${partNumber}`, 'success');
        refetch();
      } catch (err) {
        addToast(`Failed to reset lead time: ${err}`, 'error');
      }
    },
    [addToast, refetch],
  );

  // ---- Refresh ----
  const handleRefresh = useCallback(async () => {
    try {
      const result = await refreshData();
      const warning = observationWarning(result);
      if (warning) addToast(warning, 'info');
      refetch();
      // Also refresh unique types
      sidecarCall<string[]>('get_filter_values', { column: 'parttype' })
        .then((values) => setUniqueTypes(values))
        .catch(() => {});
    } catch (err) {
      addToast('Failed to refresh inventory: ' + String(err), 'error');
    }
  }, [addToast, refetch]);

  // ---- Context menu ----
  const handleContextMenu = useCallback((e: React.MouseEvent, part: InventoryPart) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, part });
  }, []);

  const contextMenuItems: ContextMenuItem[] = useMemo(() => {
    if (!contextMenu) return [];
    const partno = contextMenu.part.partno;
    return [
      {
        label: 'Copy Part Number',
        icon: Copy,
        onClick: () => {
          navigator.clipboard.writeText(partno);
        },
      },
      {
        label: 'View in Inventory',
        icon: Eye,
        onClick: () => {
          lastCheckedPart.current = partno;
          setSelectedPart(contextMenu.part);
          setCheckedParts(new Set([partno]));
        },
      },
      {
        label: 'Override Type',
        icon: FileEdit,
        onClick: () => {
          lastCheckedPart.current = partno;
          setSelectedPart(contextMenu.part);
          setCheckedParts(new Set([partno]));
        },
      },
      {
        label: 'Open Drawing',
        icon: FileText,
        onClick: () => {
          navigate(`/engineering/drawings?search=${encodeURIComponent(partno)}`);
        },
      },
    ];
  }, [contextMenu, navigate]);

  // ---- Clear all filters ----
  const handleClearAll = useCallback(() => {
    resetPf();
    setColumnFilters({});
    releaseLinkedSearch();
  }, [releaseLinkedSearch, resetPf]);

  // ---- Clear selection ----
  const handleClearSelection = useCallback(() => {
    setCheckedParts(new Set());
    lastCheckedPart.current = null;
  }, []);

  /* ---------------------------------------------------------------- */
  /*  Render                                                           */
  /* ---------------------------------------------------------------- */

  return (
    <div className="flex h-full">
      {/* Main table area */}
      <div
        className={`flex flex-col min-h-0 ${selectedPart && checkedParts.size <= 1 ? 'flex-1 min-w-0' : 'w-full'}`}
      >
        <PageHeader
          icon={Package}
          title="Inventory Browser"
          actions={
            <>
              <button
                onClick={handleRefresh}
                disabled={loading}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded text-sm text-steel
                         border border-surface-3 hover:text-lift hover:border-surface-4
                         cursor-pointer transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]
                         disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {loading ? <Loading size="sm" icon={RefreshCw} /> : <RefreshCw size={14} />}
                Refresh
              </button>
            </>
          }
        />

        <InventoryFilters
          searchText={searchText}
          onSearchChange={setSearchText}
          typeFilter={typeFilter}
          onTypeFilterChange={setTypeFilter}
          quickFilter={quickFilter}
          onQuickFilterChange={setQuickFilter}
          columnFilters={columnFilters}
          onColumnFilterClear={(field) => handleColumnFilter(field, null)}
          debouncedSearch={debouncedSearch}
          uniqueTypes={uniqueTypes}
          onClearAll={handleClearAll}
        />

        {error && (
          <div
            className="mx-4 mb-3 flex flex-wrap items-center gap-3 rounded border border-error/40 bg-error/10 px-3 py-2 text-sm text-error"
            role="alert"
          >
            <span>
              {moreFailed
                ? `Only ${items.length.toLocaleString()} of ${total.toLocaleString()} parts loaded. Your place is saved.`
                : 'Could not load the latest inventory. Check your connection and try again.'}
            </span>
            <button
              type="button"
              className="rounded border border-current px-2 py-1 font-semibold hover:underline"
              onClick={moreFailed ? loadMore : refetch}
            >
              {moreFailed ? 'Retry loading more' : 'Retry inventory'}
            </button>
          </div>
        )}

        <InventoryBatchActions
          checkedCount={loading ? 0 : checkedParts.size}
          holdMessage={
            canApply
              ? undefined
              : error
                ? 'Retry inventory before applying changes.'
                : 'Checking the current parts…'
          }
          bulkType={bulkType}
          onBulkTypeChange={setBulkType}
          partTypes={partTypes}
          onApply={handleBulkTypeChange}
          onClearSelection={handleClearSelection}
        />

        <InventoryTable
          loading={loading}
          emptyResult={
            error || !confirmed ? 'unconfirmed' : hasQueryFilters ? 'filtered' : 'unfiltered'
          }
          filteredParts={items}
          totalFiltered={total}
          sortField={sortField}
          sortDir={sortDir}
          onSort={handleSort}
          columnFilters={columnFilters}
          onColumnFilter={handleColumnFilter}
          openFilter={openFilter}
          onOpenFilterChange={setOpenFilter}
          openFilterValues={openFilterValues}
          checkedParts={checkedParts}
          selectedPart={selectedPart}
          onRowClick={handleRowClick}
          onSelectAll={handleSelectAll}
          onContextMenu={handleContextMenu}
          debouncedSearch={debouncedSearch}
          diffs={diffs}
          partTypes={partTypes}
          onTypeOverride={handleTypeOverride}
          parentRef={parentRef}
          virtualRows={virtualizer.getVirtualItems()}
          virtualHeight={virtualizer.getTotalSize()}
          keyFocusedIndex={keyFocusedIndex}
          setKeyFocusedIndex={setKeyFocusedIndex}
          handleKeyDown={handleKeyDown}
          totals={totals}
          quickFilter={quickFilter}
          typeFilter={typeFilter}
          onClearFilters={handleClearAll}
          loadingMore={loadingMore}
          gridTemplate={dynamicGridTemplate}
          getResizeHandleProps={getResizeHandleProps}
          onDrawingClick={(partno) =>
            navigate(`/engineering/drawings?search=${encodeURIComponent(partno)}`)
          }
          onLeadTimeOverride={handleLeadTimeOverride}
        />
      </div>

      {/* Detail panel (hidden when multi-selecting) */}
      {selectedPart && checkedParts.size <= 1 && (
        <div className="w-[400px] shrink-0 border-l border-surface-3">
          <InventoryDetailPanel
            key={selectedPart.partno}
            partNumber={selectedPart.partno}
            description={selectedPart.descript}
            currentType={selectedPart.parttype}
            onHand={selectedPart.onhand}
            area2qty={selectedPart.area2qty}
            onOrder={selectedPart.onorder}
            partTypes={partTypes}
            onOverride={handleTypeOverride}
            onClose={() => setSelectedPart(null)}
            leadDays={selectedPart.lead_days}
            leadSource={selectedPart.lead_source}
            onLeadTimeChange={handleLeadTimeOverride}
            onLeadTimeReset={handleLeadTimeReset}
          />
        </div>
      )}

      {/* Context menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenuItems}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
