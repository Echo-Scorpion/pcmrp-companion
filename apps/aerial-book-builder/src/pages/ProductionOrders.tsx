import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Search, X, ChevronDown, ClipboardList, Filter, Copy, Eye, FileEdit } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { useNavigate } from 'react-router-dom';
import { SalesOrderSelector } from '../components/SalesOrderSelector';
import { BomTreeViewer } from '../components/BomTreeViewer';
import { PrintActions } from '../components/PrintActions';
import { PreflightWarning } from '../components/PreflightWarning';
import { useDrawingPreflight, type DocumentAction } from '../hooks/useDrawingPreflight';
import { PrintSettingsPopover } from '../components/PrintSettingsPopover';
import { TableSkeleton } from '../components/TableSkeleton';
import { TypeBadgeEditor } from '../components/TypeBadgeEditor';
import { LeadTimeCell } from '../components/LeadTimeCell';
import { CopyableText } from '../components/CopyableText';
import { PartTooltip } from '../components/PartTooltip';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import {
  useSortState,
  sortItems,
  useFilterState,
  filterItems,
  getUniqueValues,
  type FilterableColumn,
} from '../components/SortableTable';
import { ColumnFilter } from '../components/ColumnFilter';
import { sidecarCall } from '../hooks/useSidecar';
import { useToast } from '../hooks/useToast';
import { useReactiveData } from '../hooks/useReactiveData';
import { usePrintActions } from '../hooks/usePrintActions';
import { usePrintSettings } from '../hooks/usePrintSettings';
import { compileSearch } from '../lib/search';
import { useShortcutListeners } from '../hooks/useShortcutListeners';
import { useClickOutside } from '../hooks/useClickOutside';
import { usePartTypes } from '../hooks/usePartTypes';
import { useAerialContext } from '../hooks/useAerialContext';
import { useSalesOrderContext } from '../context/SalesOrderContext';
import { useCurrentUser } from '../hooks/useCurrentUser';
import type {
  BomNode,
  ProductionOrderItem,
  ProductionOrdersDataResponse,
  PartType,
  PreflightResult,
} from '../types';
import { useTableKeyNav } from '../hooks/useTableKeyNav';
import { useColumnResize } from '../hooks/useColumnResize';
import { useDiffHighlight, diffCellClass } from '../hooks/useDiffHighlight';
import { compressSerial } from '../utils/compressSerial';

const ROW_HEIGHT = 36;
const PO_GRID_TEMPLATE =
  'minmax(120px,1fr) minmax(180px,2fr) minmax(100px,0.8fr) 90px 80px 90px 70px';
const PO_DIFF_FIELDS: (keyof ProductionOrderItem)[] = ['qty_required', 'on_hand', 'net_needed'];

const PO_FILTER_COLUMNS: FilterableColumn[] = [
  {
    key: 'part_number',
    label: 'Part Number',
    tooltip: 'Unique identifier for the manufactured part',
  },
  { key: 'description', label: 'Description', tooltip: 'Part description from PCMRP' },
  { key: 'ticket_type', label: 'Type', tooltip: 'Part classification (Weld, Fab, Assembly, etc.)' },
  {
    key: 'qty_required',
    label: 'Qty Required',
    numeric: true,
    tooltip: 'Total quantity needed across all selected aerials',
  },
  {
    key: 'on_hand',
    label: 'On Hand',
    numeric: true,
    tooltip: 'Current inventory quantity in stock',
  },
  {
    key: 'net_needed',
    label: 'To Make',
    numeric: true,
    tooltip: 'Quantity that needs to be manufactured (required minus on-hand)',
  },
  { key: 'lead_days' as keyof ProductionOrderItem, label: 'Lead', numeric: true },
];

/** Map part type name to color from the registry. Falls back to off/gray. */
function typeColor(typeName: string, typeMap: Map<string, PartType>): string {
  const pt = typeMap.get(typeName.toUpperCase());
  return pt?.color ?? '#9EA7AD';
}

/** Individual table row with CSS slide-in animation. */
const OrderRow = React.memo(function OrderRow({
  item,
  index,
  isNew,
  isSelected,
  isFocused,
  partTypes,
  gridTemplate,
  diffs,
  onOverride,
  onLeadTimeOverride,
  onClick,
  onContextMenu,
  onNavigatePart,
  style,
}: {
  item: ProductionOrderItem;
  index: number;
  isNew: boolean;
  isSelected: boolean;
  isFocused: boolean;
  partTypes: PartType[];
  gridTemplate: string;
  diffs: Map<string, Record<string, import('../hooks/useDiffHighlight').DiffStatus>>;
  onOverride: (partNumber: string, newType: string) => void;
  onLeadTimeOverride: (partNumber: string, days: number) => void;
  onClick: (item: ProductionOrderItem, index: number, e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent, item: ProductionOrderItem) => void;
  onNavigatePart: (partNumber: string) => void;
  style: React.CSSProperties;
}) {
  const isNeeded = item.net_needed > 0;

  const handleClick = useCallback(
    (e: React.MouseEvent) => onClick(item, index, e),
    [onClick, item, index],
  );
  const handleContext = useCallback(
    (e: React.MouseEvent) => onContextMenu(e, item),
    [onContextMenu, item],
  );

  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={isSelected}
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          // Nested controls own their activation. A row event also shouldn't
          // reach the scrolling region and toggle a second selection.
          e.stopPropagation();
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          handleClick(e as unknown as React.MouseEvent);
        }
      }}
      onContextMenu={handleContext}
      className={`grid items-center px-4 cursor-pointer overflow-hidden ${isNew ? 'row-enter' : ''} ${
        isSelected
          ? '!bg-surface-4 border-l-2 border-l-sky'
          : index % 2 === 0
            ? 'bg-graphite'
            : 'bg-surface-1'
      } hover:bg-surface-3 transition-colors duration-150 border-b border-surface-3 ${
        isFocused ? 'ring-1 ring-sky ring-inset' : ''
      }`}
      style={{
        ...style,
        gridTemplateColumns: gridTemplate,
      }}
    >
      <div
        role="gridcell"
        className="px-3 py-2 text-sm text-lift font-medium whitespace-nowrap truncate"
      >
        <PartTooltip partNumber={item.part_number}>
          <CopyableText text={item.part_number}>
            <button
              type="button"
              className="text-sky hover:underline cursor-pointer bg-transparent border-none p-0 font-inherit text-inherit text-left"
              onClick={(e) => {
                e.stopPropagation();
                onNavigatePart(item.part_number);
              }}
            >
              {item.part_number}
            </button>
          </CopyableText>
        </PartTooltip>
      </div>
      <div
        role="gridcell"
        className="px-3 py-2 text-sm text-steel truncate"
        title={item.description}
      >
        {item.description}
      </div>
      {/* Type badge (editable) */}
      <div role="gridcell" className="px-3 py-2 overflow-hidden">
        <TypeBadgeEditor
          partNumber={item.part_number}
          currentType={item.ticket_type}
          partTypes={partTypes}
          onOverride={onOverride}
        />
      </div>
      <div
        role="gridcell"
        className={`px-3 py-2 text-sm text-lift text-right tabular-nums whitespace-nowrap ${diffCellClass(diffs, item.part_number, 'qty_required')}`}
      >
        {item.qty_required}
      </div>
      <div
        role="gridcell"
        className={`px-3 py-2 text-sm text-lift text-right tabular-nums whitespace-nowrap ${diffCellClass(diffs, item.part_number, 'on_hand')}`}
      >
        {item.on_hand}
      </div>
      {/* Hero column: To Make */}
      <div
        role="gridcell"
        className={`px-3 py-2 text-[15px] font-semibold text-right tabular-nums whitespace-nowrap ${
          isNeeded ? 'text-lift' : 'text-off'
        } bg-sky/10 ${diffCellClass(diffs, item.part_number, 'net_needed')}`}
        title={`To Make: ${item.net_needed} after inventory and dated purchase-supply allocation, including competing demand.`}
      >
        {item.net_needed}
      </div>
      {/* Lead time */}
      <div
        role="gridcell"
        tabIndex={-1}
        className="px-3 py-2 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <LeadTimeCell
          value={item.lead_days ?? 5}
          defaultValue={5}
          source={
            item.lead_source === 'override'
              ? 'manual'
              : item.lead_source === 'pcmrp'
                ? 'pcmrp'
                : item.lead_source === 'type_default'
                  ? 'category_default'
                  : null
          }
          onSave={(days) => onLeadTimeOverride(item.part_number, days)}
        />
      </div>
    </div>
  );
});

// A cached empty list is a real answer. Keep failures retryable, and bind
// every answer to the table that supplied the row, even for the same part.
function useOrderBom(table: ProductionOrdersDataResponse | null, partNumber?: string) {
  const [cache, setCache] = useState<{
    source: ProductionOrdersDataResponse;
    rows: ReadonlyMap<string, BomNode[]>;
  }>();
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ table, partNumber, attempt }), [table, partNumber, attempt]);
  const [failure, setFailure] = useState<typeof request>();
  const tree =
    partNumber && table && cache?.source === table ? cache.rows.get(partNumber) : undefined;

  useEffect(() => {
    const { table: source, partNumber: part } = request;
    if (!source || !part || tree) return;
    let cancelled = false;
    sidecarCall<BomNode[][]>('explode_bom', { aerials: [part] })
      .then((result) => {
        if (cancelled) return;
        const flat = result.flat();
        setCache((previous) => {
          const rows = new Map(previous?.source === source ? previous.rows : undefined);
          if (rows.size >= 10) rows.delete(rows.keys().next().value!);
          rows.set(part, flat);
          return { source, rows };
        });
      })
      .catch(() => {
        if (!cancelled) setFailure(request);
      });
    return () => {
      cancelled = true;
    };
  }, [request, tree]);

  return { tree, failed: failure === request, retry: () => setAttempt((n) => n + 1) };
}

export function ProductionOrders() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { selectedAerials, setSelectedAerials } = useAerialContext();
  const { selectedSalesOrders, setSelectedSalesOrders, setSelectedLineItems } =
    useSalesOrderContext();
  const { currentUser } = useCurrentUser();

  // SO-first: when SOs are selected, pass sales_order to backend; otherwise use aerials
  const hasSoSelection = selectedSalesOrders.length > 0;
  const selectionTrigger = hasSoSelection ? selectedSalesOrders : selectedAerials;
  const hasSelection = selectionTrigger.length > 0;

  const [needsOnly, setNeedsOnly] = useState(true);
  const [typeFilters, setTypeFilters] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('production-orders-types');
      if (saved) return new Set(JSON.parse(saved));
    } catch {
      /* fall through */
    }
    return new Set();
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [typeDropdownOpen, setTypeDropdownOpen] = useState(false);
  const [openPart, setOpenPart] = useState<string | null>(null);
  const [selectedParts, setSelectedParts] = useState<Set<string>>(new Set());
  const rangeAnchor = useRef<string | null>(null);
  const prevKeysRef = useRef<Set<string>>(new Set());
  const typeDropdownRef = useRef<HTMLDivElement>(null);
  const parentRef = useRef<HTMLDivElement>(null);

  // Sort state (persisted)
  const [sortState, handleSort] = useSortState('production-orders-sort');

  // Column filter state
  const {
    filters: columnFilters,
    setFilter: setColumnFilter,
    clearFilters: clearColumnFilters,
  } = useFilterState('po-col-filters');
  const [openFilter, setOpenFilter] = useState<string | null>(null);

  // Column resize (persisted)
  const PO_COLUMNS = useMemo(
    () => [
      { key: 'part_number', initialWidth: 140, minWidth: 80 },
      { key: 'description', initialWidth: 220, minWidth: 120 },
      { key: 'ticket_type', initialWidth: 110, minWidth: 60 },
      { key: 'qty_required', initialWidth: 90, minWidth: 60 },
      { key: 'on_hand', initialWidth: 80, minWidth: 50 },
      { key: 'net_needed', initialWidth: 90, minWidth: 60 },
      { key: 'lead_days', initialWidth: 70, minWidth: 50 },
    ],
    [],
  );
  const { widths: colWidths, getResizeHandleProps } = useColumnResize({
    storageKey: 'po-col-widths',
    columns: PO_COLUMNS,
  });
  const dynamicGridTemplate = useMemo(
    () =>
      PO_COLUMNS.map((c) =>
        c.key === 'description' ? `minmax(${colWidths[c.key]}px, 1fr)` : `${colWidths[c.key]}px`,
      ).join(' '),
    [colWidths, PO_COLUMNS],
  );

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: ProductionOrderItem;
  } | null>(null);

  // Part types from shared context
  const { partTypes } = usePartTypes();

  // Build a lookup map for part type colors
  const typeMap = useMemo(() => {
    const map = new Map<string, PartType>();
    for (const pt of partTypes) {
      map.set(pt.name.toUpperCase(), pt);
    }
    return map;
  }, [partTypes]);

  // Persist type filters to localStorage
  useEffect(() => {
    localStorage.setItem('production-orders-types', JSON.stringify([...typeFilters]));
  }, [typeFilters]);

  // Close dropdown when clicking outside
  const closeTypeDropdown = useCallback(() => setTypeDropdownOpen(false), []);
  useClickOutside(typeDropdownRef, closeTypeDropdown);

  // Reactive data loading via shared hook
  const buildParams = useCallback(
    (selection: string[]) => ({
      ...(hasSoSelection ? { sales_order: selection } : { aerials: selection }),
      filter_status: 'all',
    }),
    [hasSoSelection],
  );

  const {
    data,
    loading,
    ready: tableReady,
    error: fetchError,
    refetch,
  } = useReactiveData<ProductionOrdersDataResponse>(
    'get_production_orders_data',
    selectionTrigger,
    buildParams,
  );

  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const selectedPart = useMemo(
    () => (openPart ? items.find((item) => item.part_number === openPart) : undefined),
    [items, openPart],
  );
  const {
    tree: bomTree,
    failed: bomFailed,
    retry: retryBom,
  } = useOrderBom(data, selectedPart?.part_number);
  const aerialCount = data?.aerial_count ?? 0;

  // Diff highlighting: flash changed numeric cells green/red on refresh
  const diffs = useDiffHighlight(items, 'part_number', PO_DIFF_FIELDS);

  // Track previous keys for row animation
  useEffect(() => {
    if (items.length > 0) {
      prevKeysRef.current = new Set(items.map((i) => i.part_number));
    }
  }, [items]);

  // Handle type override from TypeBadgeEditor
  const handleTypeOverride = useCallback(
    async (partNumber: string, newType: string) => {
      await sidecarCall('set_override', {
        part_number: partNumber,
        ticket_type: newType,
        user_id: currentUser?.id,
      });
      refetch();
    },
    [refetch, currentUser],
  );

  // Handle lead time override from BOM side panel
  const handleLeadTimeOverride = useCallback(
    async (partNumber: string, days: number) => {
      try {
        await sidecarCall('set_part_lead_override', {
          part_number: partNumber.toUpperCase(),
          lead_days: days,
        });
        addToast({ type: 'success', message: `Lead time set to ${days}d for ${partNumber}` });
        refetch();
      } catch (err) {
        addToast({
          type: 'error',
          message: `Failed to set lead time: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [addToast, refetch],
  );

  // Use all part types from registry for the filter dropdown (not just types in data)
  const allTypeNames = useMemo(() => {
    return partTypes.map((pt) => pt.name.toUpperCase()).sort();
  }, [partTypes]);

  // Filter items
  const filteredItems = useMemo(() => {
    let result = items;

    // Needs only filter (default ON)
    if (needsOnly) {
      result = result.filter((i) => i.net_needed > 0);
    }

    // Type filter (multi-select)
    if (typeFilters.size > 0) {
      result = result.filter((i) => typeFilters.has(i.ticket_type.toUpperCase()));
    }

    // Search filter
    if (searchQuery.trim()) {
      const matches = compileSearch(searchQuery);
      result = result.filter((item) => matches(item.part_number, item.description));
    }

    // Column filters (from ColumnFilter dropdowns)
    result = filterItems(result, columnFilters);

    // Apply sort
    result = sortItems(result, sortState);

    return result;
  }, [items, needsOnly, typeFilters, searchQuery, columnFilters, sortState]);

  // Membership comes from the visible table; quantities remain backend-owned.
  const reportRequest = useMemo(
    () => ({
      document_type: 'production_orders_report',
      ...(hasSoSelection ? { sales_order: selectedSalesOrders } : { aerials: selectedAerials }),
      filter_needs_only: needsOnly,
      filter_types: [...typeFilters],
      visible_parts: filteredItems.map((item) => item.part_number),
      table_id: data?.table_id,
    }),
    [
      hasSoSelection,
      selectedSalesOrders,
      selectedAerials,
      needsOnly,
      typeFilters,
      filteredItems,
      data?.table_id,
    ],
  );
  const buildPrintParams = useCallback(() => reportRequest, [reportRequest]);
  const buildFilename = useCallback(() => {
    const label = hasSoSelection ? selectedSalesOrders.join(', ') : compressSerial(selectedAerials);
    return `Production Orders - ${label}.pdf`;
  }, [hasSoSelection, selectedSalesOrders, selectedAerials]);
  const { handlePreview, handleSavePdf, handlePrint } = usePrintActions({
    generateMethod: 'generate_make_report',
    buildParams: buildPrintParams,
    buildFilename,
    reportType: 'make',
  });
  const printSettings = usePrintSettings('make');
  const executePendingAction = useCallback(
    (action: DocumentAction, reviewed: PreflightResult) => {
      const confirmation = {
        preparation_id: reviewed.preparation_id,
        accepted_warning_ids: reviewed.warning_ids,
      };
      if (action === 'print') void handlePrint(printSettings, confirmation);
      else if (action === 'save') void handleSavePdf(confirmation);
      else void handlePreview(confirmation);
    },
    [handlePrint, handleSavePdf, handlePreview, printSettings],
  );
  const reportReady = tableReady && Boolean(data?.table_id);
  const preflight = useDrawingPreflight(reportRequest, executePendingAction, reportReady);
  const { run: runPreflight, checking } = preflight;
  const handlePrintWithSettings = useCallback(() => {
    if (reportReady && !checking) void runPreflight('print');
  }, [reportReady, checking, runPreflight]);
  useShortcutListeners(handlePrintWithSettings);

  // Unique values for the currently open column filter (cross-filtered)
  const openFilterValues = useMemo(() => {
    if (!openFilter) return [];
    const col = PO_FILTER_COLUMNS.find((c) => c.key === openFilter);
    if (col?.numeric) return [];
    return getUniqueValues(items, openFilter, columnFilters);
  }, [openFilter, items, columnFilters]);

  // Virtualizer
  const virtualizer = useVirtualizer({
    count: filteredItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  // Keyboard navigation for table rows
  const handleKeyEnter = useCallback(
    (index: number) => {
      const item = filteredItems[index];
      if (item) {
        rangeAnchor.current = item.part_number;
        setOpenPart(selectedPart?.part_number === item.part_number ? null : item.part_number);
        setSelectedParts(new Set([item.part_number]));
      }
    },
    [filteredItems, selectedPart],
  );

  const handleKeySpace = useCallback(
    (index: number) => {
      const pn = filteredItems[index]?.part_number;
      if (pn) {
        rangeAnchor.current = pn;
        setSelectedParts((prev) => {
          const next = new Set(prev);
          if (next.has(pn)) next.delete(pn);
          else next.add(pn);
          return next;
        });
      }
    },
    [filteredItems],
  );

  const handleSelectAll = useCallback(() => {
    rangeAnchor.current = null;
    setSelectedParts(new Set(filteredItems.map((i) => i.part_number)));
    setOpenPart(null);
  }, [filteredItems]);

  const handleDeselectAll = useCallback(() => {
    rangeAnchor.current = null;
    setSelectedParts(new Set());
    setOpenPart(null);
  }, []);

  const handleKeyContextMenu = useCallback(
    (index: number) => {
      const item = filteredItems[index];
      if (!item) return;
      // Position near the row using the scroll container
      const el = parentRef.current;
      const rect = el?.getBoundingClientRect();
      const x = (rect?.left ?? 100) + 100;
      const y = (rect?.top ?? 100) + index * ROW_HEIGHT - (el?.scrollTop ?? 0) + ROW_HEIGHT / 2;
      setContextMenu({ x, y, item });
    },
    [filteredItems],
  );

  const { focusedIndex, setFocusedIndex, handleKeyDown } = useTableKeyNav({
    rowCount: filteredItems.length,
    onEnter: handleKeyEnter,
    onSpace: handleKeySpace,
    onSelectAll: handleSelectAll,
    onDeselectAll: handleDeselectAll,
    onContextMenu: handleKeyContextMenu,
    scrollRef: parentRef,
    rowHeight: ROW_HEIGHT,
  });

  // Row click: plain = single-select for BOM panel, Shift = range, Ctrl = toggle
  // Signature matches OrderRow's onClick: (item, index, e)
  const handleRowClick = useCallback(
    (item: ProductionOrderItem, index: number, e: React.MouseEvent) => {
      setFocusedIndex(index);
      const anchor =
        e.shiftKey && rangeAnchor.current !== null
          ? filteredItems.findIndex((row) => row.part_number === rangeAnchor.current)
          : -1;
      if (anchor >= 0) {
        e.preventDefault();
        const lo = Math.min(anchor, index);
        const hi = Math.max(anchor, index);
        setSelectedParts((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) {
            next.add(filteredItems[i].part_number);
          }
          return next;
        });
        setOpenPart(null);
      } else if (e.ctrlKey || e.metaKey) {
        setSelectedParts((prev) => {
          const next = new Set(prev);
          if (next.has(item.part_number)) next.delete(item.part_number);
          else next.add(item.part_number);
          return next;
        });
        rangeAnchor.current = item.part_number;
        setOpenPart(null);
      } else {
        // Plain click: single select for BOM panel
        setSelectedParts(new Set([item.part_number]));
        setOpenPart(selectedPart?.part_number === item.part_number ? null : item.part_number);
        rangeAnchor.current = item.part_number;
      }
    },
    [filteredItems, selectedPart, setFocusedIndex],
  );

  // Cross-module link: navigate to Inventory with part pre-filtered (Story 16.3)
  const handleNavigatePart = useCallback(
    (partNumber: string) => {
      navigate(`/inventory?search=${encodeURIComponent(partNumber)}`);
    },
    [navigate],
  );

  // Context menu handler
  const handleContextMenu = useCallback((e: React.MouseEvent, item: ProductionOrderItem) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, item });
  }, []);

  const contextMenuItems: ContextMenuItem[] = useMemo(() => {
    if (!contextMenu) return [];
    const partNumber = contextMenu.item.part_number;
    return [
      {
        label: 'Copy Part Number',
        icon: Copy,
        onClick: () => {
          navigator.clipboard.writeText(partNumber);
        },
      },
      {
        label: 'View in Inventory',
        icon: Eye,
        onClick: () => {
          navigate(`/inventory?search=${encodeURIComponent(partNumber)}`);
        },
      },
      {
        label: 'Override Type',
        icon: FileEdit,
        onClick: () => {
          setOpenPart(contextMenu.item.part_number);
        },
      },
    ];
  }, [contextMenu, navigate]);

  const totals = useMemo(
    () => ({
      qty_required: filteredItems.reduce((sum, i) => sum + i.qty_required, 0),
      on_hand: filteredItems.reduce((sum, i) => sum + i.on_hand, 0),
      net_needed: filteredItems.reduce((sum, i) => sum + i.net_needed, 0),
    }),
    [filteredItems],
  );

  const activeTypeLabel =
    typeFilters.size === 0
      ? 'All'
      : typeFilters.size === 1
        ? [...typeFilters][0]
        : `${typeFilters.size} selected`;

  const toggleTypeFilter = useCallback((typeName: string) => {
    setTypeFilters((prev) => {
      const next = new Set(prev);
      if (next.has(typeName)) {
        next.delete(typeName);
      } else {
        next.add(typeName);
      }
      return next;
    });
  }, []);

  return (
    <div className="flex h-full min-h-0">
      {/* Left sidebar: Sales Order Selector */}
      <div className="w-72 shrink-0 border-r border-surface-3 overflow-hidden flex flex-col">
        <SalesOrderSelector />
      </div>

      {/* Right main area (with optional BOM panel) */}
      <div className={`flex-1 flex min-w-0 overflow-hidden ${selectedPart ? '' : 'flex-col'}`}>
        <div
          className={`flex flex-col min-w-0 overflow-hidden ${selectedPart ? 'flex-1' : 'flex-1'}`}
        >
          <PageHeader
            icon={ClipboardList}
            title="Production Orders"
            badge={
              tableReady ? (
                <span className="text-xs text-steel bg-surface-3 px-2 py-0.5 rounded">
                  {filteredItems.length} items
                </span>
              ) : undefined
            }
            actions={
              <>
                <PrintActions
                  printLabel="Print"
                  onPrint={handlePrintWithSettings}
                  onSave={() => runPreflight('save')}
                  onPreview={() => runPreflight('preview')}
                  disabled={!reportReady || preflight.checking}
                />
                <PrintSettingsPopover reportType="make" />
              </>
            }
          />

          {preflight.pending && (
            <PreflightWarning
              result={preflight.pending.result}
              onProceed={preflight.proceed}
              onCancel={preflight.cancel}
              actionLabel={
                preflight.pending.action === 'print'
                  ? 'Continue to Print'
                  : preflight.pending.action === 'save'
                    ? 'Continue to Save'
                    : 'Continue to Preview'
              }
            />
          )}

          {/* Empty state: no aerials selected */}
          {hasSelection && (
            <p className="px-6 py-2 text-xs text-steel border-b border-surface-3">
              {!tableReady ? (
                <span role="status">
                  {fetchError ? 'Could not update these orders.' : 'Updating selected orders…'}
                </span>
              ) : hasSoSelection ? (
                'Full remaining quantity of selected sales orders.'
              ) : (
                'One unit per selected aerial, from its earliest-due open line.'
              )}
            </p>
          )}
          {!hasSelection && !loading && (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
              <ClipboardList size={48} className="text-surface-3 mb-4" />
              <h2 className="text-lg font-semibold text-lift mb-2">No aerials selected</h2>
              <p className="text-sm text-steel max-w-md mb-4">
                Select aerials from the sidebar to generate production orders showing all parts that
                need to be made.
              </p>
              <button
                onClick={() => {
                  const sidebarInput =
                    document.querySelector<HTMLInputElement>('[data-aerial-search]');
                  sidebarInput?.focus();
                }}
                className="px-4 py-2 bg-sky text-lift rounded text-sm font-medium cursor-pointer hover:opacity-90 transition-opacity"
              >
                Select an aerial
              </button>
            </div>
          )}

          {/* Error state */}
          {fetchError && (
            <div role="alert" className="flex items-center gap-3 px-6 py-4">
              <p className="text-sm text-error">{fetchError}</p>
              <button
                type="button"
                onClick={refetch}
                className="rounded border border-sky px-3 py-1.5 font-medium text-sky hover:bg-sky/10 focus-visible:outline-2"
              >
                Retry selection
              </button>
            </div>
          )}

          {/* Data table area */}
          {hasSelection && (
            <div className="flex-1 flex flex-col min-h-0">
              {/* Filter bar */}
              <div className="flex items-center gap-3 px-6 py-3 border-b border-surface-3">
                {/* Needs Only toggle */}
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={needsOnly}
                    onChange={(e) => setNeedsOnly(e.target.checked)}
                    className="accent-sky"
                  />
                  <span className="text-sm text-lift">Needs Only</span>
                </label>

                {/* Separator */}
                <div className="w-px h-5 bg-surface-3" />

                {/* Type dropdown */}
                <div className="relative" ref={typeDropdownRef}>
                  <button
                    onClick={() => setTypeDropdownOpen(!typeDropdownOpen)}
                    className="flex items-center gap-2 px-3 py-1.5 bg-rivet border border-surface-3 rounded text-sm text-lift cursor-pointer hover:border-surface-4 transition-colors"
                  >
                    <Filter size={14} className="text-steel" />
                    Type: {activeTypeLabel}
                    <ChevronDown size={14} className="text-steel" />
                  </button>
                  {typeDropdownOpen && (
                    <div className="absolute top-full left-0 mt-1 bg-surface-2 border border-surface-3 rounded shadow-lg z-10 min-w-[180px] max-h-[280px] overflow-y-auto">
                      <button
                        onClick={() => {
                          setTypeFilters(new Set());
                          setTypeDropdownOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 text-sm cursor-pointer hover:bg-surface-3 transition-colors ${
                          typeFilters.size === 0 ? 'text-sky font-medium' : 'text-lift'
                        }`}
                      >
                        All Types
                      </button>
                      <div className="border-t border-surface-3" />
                      {allTypeNames.map((typeName) => {
                        const color = typeColor(typeName, typeMap);
                        const isChecked = typeFilters.has(typeName);
                        return (
                          <label
                            key={typeName}
                            className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-surface-3 transition-colors"
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleTypeFilter(typeName)}
                              className="accent-sky shrink-0"
                            />
                            <span
                              className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                              style={{ backgroundColor: color }}
                            />
                            <span
                              style={{ color: isChecked ? color : undefined }}
                              className={!isChecked ? 'text-lift' : ''}
                            >
                              {typeName}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Search by part number */}
                <div className="relative w-56">
                  <Search
                    size={14}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-steel"
                  />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search part number..."
                    aria-label="Search production orders"
                    data-search
                    className="w-full pl-8 pr-8 py-1.5 bg-rivet border border-surface-3 text-lift placeholder:text-off rounded text-sm focus:outline-none focus:border-sky"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-steel hover:text-lift cursor-pointer"
                      aria-label="Clear search"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {/* Active filter pills */}
                {[...typeFilters].map((tf) => (
                  <button
                    key={tf}
                    onClick={() => toggleTypeFilter(tf)}
                    className="flex items-center gap-1 px-2 py-1 text-xs rounded cursor-pointer transition-colors"
                    style={{
                      backgroundColor: `${typeColor(tf, typeMap)}25`,
                      color: typeColor(tf, typeMap),
                    }}
                  >
                    {tf}
                    <X size={10} />
                  </button>
                ))}
                {!needsOnly && (
                  <button
                    onClick={() => setNeedsOnly(true)}
                    className="flex items-center gap-1 px-2 py-1 bg-sky/15 text-sky text-xs rounded cursor-pointer hover:bg-sky/25 transition-colors"
                  >
                    Showing All
                    <X size={10} />
                  </button>
                )}
                <div className="flex-1" />
                <button
                  onClick={() => {
                    setSelectedAerials([]);
                    setSelectedSalesOrders([]);
                    setSelectedLineItems([]);
                  }}
                  className="px-2 py-1 text-xs text-steel hover:text-lift bg-surface-3 rounded cursor-pointer transition-colors"
                  title="Remove all selected aerials and reset to empty selection"
                >
                  Clear Selection
                </button>
                <button
                  onClick={() => {
                    setNeedsOnly(true);
                    setTypeFilters(new Set());
                    setSearchQuery('');
                    clearColumnFilters();
                    localStorage.removeItem('production-orders-types');
                  }}
                  className="px-2 py-1 text-xs text-steel hover:text-lift bg-surface-3 rounded cursor-pointer transition-colors"
                  title="Clear all filters and return to default view"
                >
                  Reset Filters
                </button>
              </div>

              {/* Loading skeleton — only on initial load, not background refresh */}
              {loading && items.length === 0 && (
                <TableSkeleton columnCount={7} gridTemplate={PO_GRID_TEMPLATE} />
              )}

              {/* Table header + virtualized body */}
              {filteredItems.length > 0 && (
                <div
                  role="grid"
                  aria-label="Production orders"
                  aria-multiselectable="true"
                  aria-rowcount={filteredItems.length + 1}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  {/* Fixed column headers */}
                  <div
                    role="row"
                    aria-rowindex={1}
                    className="grid shrink-0 items-center px-4 h-9 bg-surface-2 border-b-2 border-surface-4 text-xs font-bold uppercase tracking-wide text-steel select-none"
                    style={{ gridTemplateColumns: dynamicGridTemplate }}
                  >
                    {PO_FILTER_COLUMNS.map((col) => (
                      <div
                        key={col.key}
                        role="columnheader"
                        className={`px-3 relative ${col.numeric ? 'text-right' : ''} ${col.key === 'net_needed' ? 'text-lift bg-sky/10' : ''}`}
                      >
                        <ColumnFilter
                          field={col.key}
                          label={col.label}
                          numeric={col.numeric}
                          sortField={sortState?.field ?? null}
                          sortDir={sortState?.dir ?? 'asc'}
                          onSort={handleSort}
                          uniqueValues={openFilter === col.key ? openFilterValues : []}
                          activeFilter={columnFilters[col.key] ?? null}
                          onFilterChange={(filter) => setColumnFilter(col.key, filter)}
                          isOpen={openFilter === col.key}
                          onToggle={(open) => setOpenFilter(open ? col.key : null)}
                          title={col.tooltip}
                          className={col.numeric ? 'justify-end' : undefined}
                        />
                        <div {...getResizeHandleProps(col.key)} />
                      </div>
                    ))}
                  </div>

                  {/* Virtualized rows */}
                  <div
                    ref={parentRef}
                    role="rowgroup"
                    className="flex-1 overflow-auto outline-none scroll-shadow"
                    tabIndex={0}
                    onKeyDown={handleKeyDown}
                  >
                    <div
                      style={{
                        height: virtualizer.getTotalSize(),
                        width: '100%',
                        position: 'relative',
                      }}
                    >
                      {virtualizer.getVirtualItems().map((vRow) => {
                        const item = filteredItems[vRow.index];
                        return (
                          <OrderRow
                            key={item.part_number}
                            item={item}
                            index={vRow.index}
                            isNew={!prevKeysRef.current.has(item.part_number)}
                            isSelected={selectedParts.has(item.part_number)}
                            isFocused={focusedIndex === vRow.index}
                            partTypes={partTypes}
                            gridTemplate={dynamicGridTemplate}
                            diffs={diffs}
                            onOverride={handleTypeOverride}
                            onLeadTimeOverride={handleLeadTimeOverride}
                            onClick={handleRowClick}
                            onContextMenu={handleContextMenu}
                            onNavigatePart={handleNavigatePart}
                            style={{
                              height: ROW_HEIGHT,
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              width: '100%',
                              transform: `translateY(${vRow.start}px)`,
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Empty filtered results */}
              {!loading && filteredItems.length === 0 && items.length > 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <Search size={32} className="text-surface-3 mb-3" />
                  <p className="text-sm text-steel">No items match the current filters.</p>
                  <button
                    onClick={() => {
                      setNeedsOnly(true);
                      setTypeFilters(new Set());
                      setSearchQuery('');
                      clearColumnFilters();
                    }}
                    className="mt-2 text-xs text-sky hover:underline cursor-pointer"
                  >
                    Reset filters
                  </button>
                </div>
              )}

              {/* Empty state: no items at all */}
              {tableReady && items.length === 0 && (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <ClipboardList size={32} className="text-surface-3 mb-3" />
                  <p className="text-sm text-steel mb-1">
                    No production orders found for the selected aerials.
                  </p>
                  <p className="text-xs text-off">
                    All parts may already be in stock, or the BOM may not contain any manufactured
                    components.
                  </p>
                </div>
              )}

              {/* Totals row + Footer */}
              {!loading && filteredItems.length > 0 && (
                <>
                  <div
                    className="grid items-center px-4 h-9 bg-surface-2 border-t-2 border-surface-4 text-xs font-bold text-lift select-none sticky bottom-0"
                    style={{ gridTemplateColumns: dynamicGridTemplate }}
                  >
                    <div className="px-3">Totals</div>
                    <div className="px-3" />
                    <div className="px-3" />
                    <div className="px-3 text-right tabular-nums">
                      {totals.qty_required.toLocaleString()}
                    </div>
                    <div className="px-3 text-right tabular-nums">
                      {totals.on_hand.toLocaleString()}
                    </div>
                    <div className="px-3 text-right tabular-nums bg-sky/10">
                      {totals.net_needed.toLocaleString()}
                    </div>
                    <div className="px-3" />
                  </div>
                  <div className="flex items-center justify-between px-6 py-2 border-t border-surface-3 text-xs text-steel">
                    <span>
                      Showing {filteredItems.length}{' '}
                      {filteredItems.length !== items.length && `of ${items.length} `}
                      items
                      {aerialCount > 0 &&
                        ` across ${aerialCount} aerial${aerialCount !== 1 ? 's' : ''}`}
                    </span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* BOM side panel */}
        {selectedPart && (
          <div className="w-[380px] shrink-0 border-l border-surface-3 flex flex-col bg-surface-1 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-surface-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-lift truncate">
                  {selectedPart.part_number}
                </h3>
                <p className="text-xs text-steel truncate">{selectedPart.description}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() =>
                    navigate(`/inventory?search=${encodeURIComponent(selectedPart.part_number)}`)
                  }
                  className="px-2 py-1 text-xs text-sky bg-sky/10 rounded cursor-pointer hover:bg-sky/20 transition-colors"
                  title="Open this part in the Inventory Browser for detailed info"
                >
                  View in Inventory
                </button>
                <button
                  onClick={() => setOpenPart(null)}
                  className="p-1 text-steel hover:text-lift cursor-pointer"
                  aria-label="Close BOM panel"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {bomFailed ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-lift">
                  <span>Couldn’t load the BOM for {selectedPart.part_number}.</span>
                  <button
                    type="button"
                    className="rounded border border-sky px-3 py-1.5 font-medium text-sky hover:bg-sky/10 focus-visible:outline-2"
                    onClick={retryBom}
                  >
                    Retry BOM
                  </button>
                </div>
              ) : !bomTree ? (
                <div role="status" className="text-sm text-steel">
                  Loading BOM...
                </div>
              ) : bomTree.length === 0 ? (
                <div className="text-sm text-steel/60">No BOM data available for this part.</div>
              ) : (
                <BomTreeViewer
                  tree={bomTree}
                  onOverride={handleTypeOverride}
                  onLeadTimeOverride={handleLeadTimeOverride}
                  breadcrumb={['Production Orders', selectedPart.part_number]}
                />
              )}
            </div>
          </div>
        )}
      </div>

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
