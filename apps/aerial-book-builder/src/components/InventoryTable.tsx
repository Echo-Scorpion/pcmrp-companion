import { quantityAttributes } from '../lib/quantityAttributes';
import { isRowControl, isRowSelectionClick, prepareRowRange } from '../lib/rowSelection';
import { memo, type ReactNode, type RefObject } from 'react';
import type { VirtualItem } from '@tanstack/react-virtual';
import { Package, FileText } from 'lucide-react';
import { PartTypeAssignmentBadge } from '../service/PartTypeBadge';
import { TypeBadgeEditor } from './TypeBadgeEditor';
import { LeadTimeCell } from './LeadTimeCell';
import { QuantityCell } from './QuantityCell';
import { CopyableText } from './CopyableText';
import { PartTooltip } from './PartTooltip';
import { ColumnFilter as ColumnFilterControl } from './ColumnFilter';
import { diffCellClass, type DiffStatus } from '../hooks/useDiffHighlight';
import type { PartType } from '../types';
import {
  type InventoryPart,
  type SortField,
  type SortDir,
  type ColumnFilter,
  COLUMNS,
  GRID_TEMPLATE,
  ROW_HEIGHT,
  getLocationLabel,
} from '../pages/inventoryTypes';

/* ------------------------------------------------------------------ */
/*  SkeletonRows                                                       */
/* ------------------------------------------------------------------ */

function SkeletonRows() {
  return (
    <div className="flex flex-col">
      {Array.from({ length: 20 }).map((_, i) => (
        <div
          key={i}
          className={`grid items-center px-4 ${i % 2 === 0 ? 'bg-graphite' : 'bg-surface-1'}`}
          style={{
            gridTemplateColumns: `${GRID_TEMPLATE} 32px`,
            height: ROW_HEIGHT,
          }}
        >
          <div className="h-3 bg-surface-3 rounded w-4 animate-pulse" />
          <div className="h-3 bg-surface-3 rounded w-28 animate-pulse" />
          <div className="h-3 bg-surface-3 rounded w-40 animate-pulse" />
          <div className="h-3 bg-surface-3 rounded w-16 animate-pulse" />
          <div className="h-3 bg-surface-3 rounded w-10 animate-pulse ml-auto" />
          <div className="h-3 bg-surface-3 rounded w-10 animate-pulse ml-auto" />
          <div className="h-3 bg-surface-3 rounded w-10 animate-pulse ml-auto" />
          <div className="h-3 bg-surface-3 rounded w-10 animate-pulse ml-auto" />
          <div className="h-3 bg-surface-3 rounded w-10 animate-pulse ml-auto" />
          <div className="h-3 bg-surface-3 rounded w-14 animate-pulse" />
          <div className="h-3 bg-surface-3 rounded w-10 animate-pulse" />
          <div />
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  InventoryRow (memoized)                                            */
/* ------------------------------------------------------------------ */

interface InventoryRowProps {
  editable?: boolean;
  onEditPartType?: (partNumber: string) => void;
  onToggleChecked?: (partNumber: string, index: number, shift: boolean) => void;
  renderPartNumber?: (part: InventoryPart) => ReactNode;
  part: InventoryPart;
  vRowIndex: number;
  vRowStart: number;
  isChecked: boolean;
  isFocused: boolean;
  isKeyFocused: boolean;
  resolvedGrid: string;
  diffs: Map<string, Record<string, DiffStatus>>;
  partTypes: PartType[];
  onRowClick: (part: InventoryPart, index: number, e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent, part: InventoryPart) => void;
  setKeyFocusedIndex: (index: number) => void;
  onTypeOverride: (partno: string, newType: string) => void;
  onDrawingClick?: (partno: string) => void;
  onLeadTimeOverride: (partNumber: string, days: number) => void;
}

const InventoryRow = memo(function InventoryRow({
  editable = true,
  onEditPartType,
  onToggleChecked,
  renderPartNumber,
  part,
  vRowIndex,
  vRowStart,
  isChecked,
  isFocused,
  isKeyFocused,
  resolvedGrid,
  diffs,
  partTypes,
  onRowClick,
  onContextMenu,
  setKeyFocusedIndex,
  onTypeOverride,
  onDrawingClick,
  onLeadTimeOverride,
}: InventoryRowProps) {
  const isEven = vRowIndex % 2 === 0;

  return (
    <div
      key={part.partno}
      role="row"
      aria-rowindex={vRowIndex + 2}
      aria-selected={onToggleChecked ? isChecked : undefined}
      data-detail-open={isFocused || undefined}
      data-key-focused={(onToggleChecked && isKeyFocused) || undefined}
      data-row-stripe={isEven ? 'odd' : 'even'}
      data-index={vRowIndex}
      onMouseDown={onToggleChecked ? prepareRowRange : undefined}
      onClick={(e) => {
        if (onToggleChecked && !isRowSelectionClick(e)) return;
        onRowClick(part, vRowIndex, e);
        setKeyFocusedIndex(vRowIndex);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !isRowControl(e.target)) {
          e.preventDefault();
          onRowClick(part, vRowIndex, e as unknown as React.MouseEvent);
          setKeyFocusedIndex(vRowIndex);
        }
      }}
      onContextMenu={(e) => onContextMenu(e, part)}
      className={`grid items-center px-4 cursor-pointer overflow-hidden border-b border-surface-3 ${
        onToggleChecked
          ? 'inventory-row'
          : isFocused
            ? '!bg-surface-4 border-l-2 border-l-sky'
            : isChecked
              ? '!bg-surface-3'
              : 'hover:!bg-surface-3'
      } ${onToggleChecked ? '' : 'transition-colors'} ${!onToggleChecked && isKeyFocused ? 'ring-1 ring-sky ring-inset' : ''}`}
      style={{
        gridTemplateColumns: resolvedGrid,
        height: ROW_HEIGHT,
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        transform: `translateY(${vRowStart}px)`,
        ...(onToggleChecked || isFocused || isChecked
          ? {}
          : { backgroundColor: isEven ? 'var(--color-graphite)' : '#181818' }),
      }}
    >
      {/* Row checkbox */}
      <div role="gridcell" className="flex items-center justify-center">
        <input
          type="checkbox"
          checked={isChecked}
          readOnly={!onToggleChecked}
          tabIndex={onToggleChecked ? 0 : -1}
          onClick={onToggleChecked ? (event) => event.stopPropagation() : undefined}
          onChange={
            onToggleChecked
              ? ({ nativeEvent }) =>
                  onToggleChecked(
                    part.partno,
                    vRowIndex,
                    nativeEvent instanceof MouseEvent && nativeEvent.shiftKey,
                  )
              : undefined
          }
          className={`accent-sky w-4 h-4 ${onToggleChecked ? 'cursor-pointer' : 'pointer-events-none'}`}
          aria-label={`Select ${part.partno}`}
        />
      </div>

      {/* Part Number */}
      <span role="gridcell" className="text-sm text-lift truncate pr-2">
        {renderPartNumber ? (
          renderPartNumber(part)
        ) : (
          <PartTooltip partNumber={part.partno}>
            <CopyableText text={part.partno}>
              <span className="text-sky hover:underline cursor-pointer">{part.partno}</span>
            </CopyableText>
          </PartTooltip>
        )}
      </span>

      {/* Description */}
      <span role="gridcell" className="text-sm text-steel truncate pr-2" title={part.descript}>
        {part.descript}
      </span>

      {/* Type badge */}
      <div
        role="gridcell"
        className="overflow-hidden"
        onClick={editable || onEditPartType ? (e) => e.stopPropagation() : undefined}
      >
        {editable ? (
          <TypeBadgeEditor
            partNumber={part.partno}
            currentType={part.parttype}
            partTypes={partTypes}
            onOverride={onTypeOverride}
          />
        ) : (
          <PartTypeAssignmentBadge
            partNumber={part.partno}
            typeName={part.parttype}
            onEdit={onEditPartType ? () => onEditPartType(part.partno) : undefined}
          />
        )}
      </div>

      {/* Stores (with effective delta) */}
      <div
        role="gridcell"
        className="overflow-visible"
        onClick={editable ? (e) => e.stopPropagation() : undefined}
      >
        <QuantityCell
          value={part.onhand}
          label="Stores"
          diffClass={diffCellClass(diffs, part.partno, 'onhand')}
          effectiveValue={part.effective_onhand}
        />
      </div>

      {/* Paint */}
      <div
        role="gridcell"
        className="overflow-visible"
        onClick={editable ? (e) => e.stopPropagation() : undefined}
      >
        <QuantityCell
          value={part.area2qty}
          label="Paint"
          diffClass={diffCellClass(diffs, part.partno, 'area2qty')}
        />
      </div>

      {/* On Order */}
      <div
        role="gridcell"
        className="overflow-visible"
        onClick={editable ? (e) => e.stopPropagation() : undefined}
      >
        <QuantityCell
          value={part.onorder}
          label="On Order"
          diffClass={diffCellClass(diffs, part.partno, 'onorder')}
        />
      </div>

      {/* Available */}
      <span
        role="gridcell"
        {...quantityAttributes(part.avail)}
        className={`text-sm text-right pr-2 tabular-nums whitespace-nowrap ${diffCellClass(diffs, part.partno, 'avail')}`}
      >
        {part.avail}
      </span>

      {/* To Make */}
      <span
        role="gridcell"
        {...quantityAttributes(part.to_make, 'needed')}
        className={`text-sm text-right pr-2 tabular-nums whitespace-nowrap ${diffCellClass(diffs, part.partno, 'to_make')} ${part.to_make > 0 ? 'text-warning' : ''}`}
      >
        {part.to_make}
      </span>

      {/* Location */}
      <span
        role="gridcell"
        className="text-sm text-steel truncate pl-3"
        title={getLocationLabel(part.locate) ?? undefined}
      >
        {part.locate || '--'}
        {getLocationLabel(part.locate) && (
          <span className="text-off text-[10px] ml-1">({getLocationLabel(part.locate)})</span>
        )}
      </span>

      {/* Lead time */}
      <div
        role="gridcell"
        className="overflow-hidden"
        onClick={editable ? (e) => e.stopPropagation() : undefined}
      >
        {editable ? (
          <LeadTimeCell
            value={part.lead_days ?? 5}
            defaultValue={5}
            source={
              part.lead_source === 'override'
                ? 'manual'
                : part.lead_source === 'pcmrp'
                  ? 'pcmrp'
                  : part.lead_source === 'type_default'
                    ? 'category_default'
                    : null
            }
            onSave={(days) => onLeadTimeOverride(part.partno, days)}
          />
        ) : (
          <span className="inventory-lead text-sm text-steel" title={part.lead_source}>
            {part.lead_days ?? 5}d
          </span>
        )}
      </div>

      {/* Drawing link */}
      <div role="gridcell" className="flex items-center justify-center">
        {part.has_drawing && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDrawingClick?.(part.partno);
            }}
            className="text-steel hover:text-sky transition-colors cursor-pointer"
            title={`Open drawing for ${part.partno}`}
            aria-label={`Open drawing for ${part.partno}`}
          >
            <FileText size={14} />
          </button>
        )}
      </div>
    </div>
  );
});

/* ------------------------------------------------------------------ */
/*  InventoryTable                                                     */
/* ------------------------------------------------------------------ */

interface InventoryTableProps {
  missingExactPart?: string;
  emptyResult?: 'unconfirmed' | 'filtered' | 'unfiltered';
  windowStart?: number;
  editable?: boolean;
  onEditPartType?: (partNumber: string) => void;
  onToggleChecked?: (partNumber: string, index: number, shift: boolean) => void;
  loadingPresentation?: 'skeleton' | 'status';
  renderPartNumber?: (part: InventoryPart) => ReactNode;
  loading: boolean;
  filteredParts: InventoryPart[];
  selectAllParts?: InventoryPart[];
  totalFiltered: number;
  sortField: SortField;
  sortDir: SortDir;
  onSort: (field: SortField, dir: SortDir) => void;
  columnFilters: Record<string, ColumnFilter>;
  onColumnFilter: (field: string, filter: ColumnFilter | null) => void;
  openFilter: SortField | null;
  onOpenFilterChange: (field: SortField | null) => void;
  openFilterValues: string[];
  filterValuesComplete?: boolean;
  checkedParts: Set<string>;
  selectedPart: InventoryPart | null;
  onRowClick: (part: InventoryPart, index: number, e: React.MouseEvent) => void;
  onSelectAll: () => void;
  onContextMenu: (e: React.MouseEvent, part: InventoryPart) => void;
  debouncedSearch: string;
  diffs: Map<string, Record<string, DiffStatus>>;
  partTypes: PartType[];
  onTypeOverride: (partno: string, newType: string) => void;
  parentRef: RefObject<HTMLDivElement | null>;
  // Read these in the hook owner. A virtualizer keeps its identity while the range changes.
  virtualRows: readonly VirtualItem[];
  virtualHeight: number;
  keyFocusedIndex: number | null;
  setKeyFocusedIndex: (index: number) => void;
  handleKeyDown: (e: React.KeyboardEvent) => void;
  totals: { onhand: number; area2qty: number; onorder: number; avail: number; to_make: number };
  quickFilter: string;
  typeFilter: string;
  onClearFilters: () => void;
  /** True while background chunks are still loading */
  loadingMore?: boolean;
  /** Dynamic grid template from useColumnResize (overrides GRID_TEMPLATE) */
  gridTemplate?: string;
  /** Resize handle props factory from useColumnResize */
  getResizeHandleProps?: (columnKey: string) => {
    onMouseDown: (e: React.MouseEvent) => void;
    onDoubleClick: () => void;
    style: React.CSSProperties;
    className: string;
    role: string;
    'aria-label': string;
  };
  /** Called when the drawing icon is clicked for a part */
  onDrawingClick?: (partno: string) => void;
  /** Called when a lead time is edited inline */
  onLeadTimeOverride: (partNumber: string, days: number) => void;
}

export function InventoryTable({
  windowStart = 0,
  editable = true,
  onEditPartType,
  onToggleChecked,
  loadingPresentation = 'skeleton',
  renderPartNumber,
  loading,
  filteredParts,
  selectAllParts = filteredParts,
  totalFiltered,
  sortField,
  sortDir,
  onSort,
  columnFilters,
  onColumnFilter,
  openFilter,
  onOpenFilterChange,
  openFilterValues,
  filterValuesComplete = true,
  checkedParts,
  selectedPart,
  onRowClick,
  onSelectAll,
  onContextMenu,
  debouncedSearch,
  diffs,
  partTypes,
  onTypeOverride,
  parentRef,
  virtualRows,
  virtualHeight,
  keyFocusedIndex,
  setKeyFocusedIndex,
  handleKeyDown,
  totals,
  quickFilter,
  typeFilter,
  onClearFilters,
  loadingMore,
  gridTemplate,
  getResizeHandleProps,
  onDrawingClick,
  onLeadTimeOverride,
  missingExactPart,
  emptyResult,
}: InventoryTableProps) {
  const resolvedGrid = gridTemplate ? `${gridTemplate} 32px` : `${GRID_TEMPLATE} 32px`;

  /* Loading state */
  if (loading && loadingPresentation === 'skeleton') return <SkeletonRows />;

  /* Empty state */
  if (!loading && filteredParts.length === 0) {
    if (emptyResult === 'unconfirmed') return null;
    // Service Inventory handles filtered results separately and keeps its exact-part message.
    const noMatches = emptyResult === undefined ? totalFiltered > 0 : emptyResult === 'filtered';
    const canClear =
      emptyResult === 'filtered' ||
      (noMatches && (debouncedSearch || quickFilter !== 'all' || typeFilter !== 'ALL'));
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <Package size={64} className="text-off mb-4" />
        <h2 className="text-lg font-semibold text-lift mb-2" aria-live="polite">
          {missingExactPart
            ? `${missingExactPart} was not found in Inventory.`
            : noMatches
              ? 'No parts match your filters'
              : 'No parts loaded'}
        </h2>
        <p className="text-sm text-steel mb-4">
          {missingExactPart
            ? 'Use Back to return or clear the part filter to continue browsing.'
            : noMatches
              ? 'Try adjusting your search or filter criteria.'
              : 'Load data using the Refresh button or check your connection.'}
        </p>
        {canClear && (
          <button
            onClick={onClearFilters}
            className="text-sm text-sky hover:underline cursor-pointer"
          >
            Clear all filters
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role="grid"
      aria-label="Inventory parts"
      aria-rowcount={loading ? 0 : totalFiltered + 1}
      aria-busy={loading}
      className="inventory-grid flex flex-col min-h-0 flex-1"
    >
      {/* Fixed column headers */}
      <div
        role="row"
        className="inventory-columns grid items-center px-4 h-9 bg-surface-2 border-b-2 border-surface-4 text-xs font-bold uppercase tracking-wide text-steel select-none"
        style={{ gridTemplateColumns: resolvedGrid }}
      >
        {/* Select-all checkbox */}
        <div role="columnheader" className="flex items-center justify-center">
          <label className="cursor-pointer">
            <input
              type="checkbox"
              disabled={loading || !selectAllParts.length}
              checked={
                selectAllParts.length > 0 &&
                checkedParts.size >= selectAllParts.length &&
                selectAllParts.every((part) => checkedParts.has(part.partno))
              }
              onChange={onSelectAll}
              className="accent-sky w-4 h-4 cursor-pointer"
              aria-label="Select all visible parts"
              title={`Select all ${selectAllParts.length} visible parts`}
            />
          </label>
        </div>
        {COLUMNS.map((col) => (
          <div
            key={col.key}
            role="columnheader"
            aria-sort={
              sortField === col.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined
            }
            data-column={col.key}
            data-numeric={col.numeric}
            className="relative self-stretch flex items-center"
          >
            <ColumnFilterControl
              field={col.key}
              label={col.label}
              numeric={col.numeric}
              sortField={sortField}
              sortDir={sortDir}
              onSort={onSort}
              uniqueValues={openFilter === col.key ? openFilterValues : []}
              valuesComplete={filterValuesComplete}
              activeFilter={columnFilters[col.key] ?? null}
              onFilterChange={(filter) => onColumnFilter(col.key, filter)}
              isOpen={openFilter === col.key}
              onToggle={(open) => onOpenFilterChange(open ? col.key : null)}
              title={col.tooltip}
            />
            {getResizeHandleProps && <div {...getResizeHandleProps(col.key)} />}
          </div>
        ))}
        {/* Drawing column header */}
        <div
          role="columnheader"
          className="flex items-center justify-center"
          title="Part has a linked drawing"
        >
          <FileText size={12} className="text-steel" />
        </div>
      </div>

      {/* Virtualized rows */}
      <div
        ref={parentRef}
        role="grid"
        aria-label="Inventory parts"
        className={`flex-1 overflow-auto outline-none scroll-shadow ${onToggleChecked ? 'select-text' : 'select-none'}`}
        tabIndex={0}
        onKeyDown={
          loading
            ? undefined
            : (event) => {
                // Child controls own their editing keys. Leave workspace shortcuts available.
                if (!isRowControl(event.target)) handleKeyDown(event);
              }
        }
      >
        <div
          style={{
            height: loading ? ROW_HEIGHT : virtualHeight,
            width: '100%',
            position: 'relative',
          }}
        >
          {loading ? (
            <div
              role="progressbar"
              aria-label="Loading inventory"
              className="px-6 py-2 text-sm text-steel"
            >
              Searching…
            </div>
          ) : (
            virtualRows.map((vRow) => {
              const part = filteredParts[vRow.index - windowStart];
              if (!part)
                return (
                  <div
                    key={vRow.index}
                    aria-hidden="true"
                    className="absolute inset-x-0 border-b border-surface-2"
                    style={{ height: vRow.size, transform: `translateY(${vRow.start}px)` }}
                  />
                );
              return (
                <InventoryRow
                  editable={editable}
                  onEditPartType={onEditPartType}
                  onToggleChecked={onToggleChecked}
                  renderPartNumber={renderPartNumber}
                  key={part.partno}
                  part={part}
                  vRowIndex={vRow.index}
                  vRowStart={vRow.start}
                  isChecked={checkedParts.has(part.partno)}
                  isFocused={selectedPart?.partno === part.partno}
                  isKeyFocused={keyFocusedIndex === vRow.index}
                  resolvedGrid={resolvedGrid}
                  diffs={diffs}
                  partTypes={partTypes}
                  onRowClick={onRowClick}
                  onContextMenu={onContextMenu}
                  setKeyFocusedIndex={setKeyFocusedIndex}
                  onTypeOverride={onTypeOverride}
                  onDrawingClick={onDrawingClick}
                  onLeadTimeOverride={onLeadTimeOverride}
                />
              );
            })
          )}
        </div>
      </div>

      {/* Totals row */}
      <div
        aria-hidden={loading}
        className="inventory-totals grid items-center px-4 h-9 bg-surface-2 border-t-2 border-surface-4 text-xs font-bold text-lift select-none sticky bottom-0"
        style={{ gridTemplateColumns: resolvedGrid, visibility: loading ? 'hidden' : undefined }}
      >
        <div />
        <div
          className="px-3"
          title={`Sum across all ${totalFiltered.toLocaleString()} matching parts`}
        >
          Totals ({totalFiltered.toLocaleString()} part
          {totalFiltered !== 1 ? 's' : ''})
        </div>
        <div className="px-3" />
        <div className="px-3" />
        {(['onhand', 'area2qty', 'onorder', 'avail', 'to_make'] as const).map((field) => (
          <div
            key={field}
            className="text-right pr-2 tabular-nums"
            {...quantityAttributes(totals[field], field === 'to_make' ? 'needed' : 'balance')}
          >
            {totals[field].toLocaleString()}
          </div>
        ))}
        <div />
        <div />
        <div />
      </div>

      {/* Footer */}
      <div className="inventory-footer flex items-center justify-between px-6 py-2 border-t border-surface-3 text-xs text-steel">
        <span>
          {loading
            ? 'Loading inventory…'
            : `Showing ${filteredParts.length.toLocaleString()} of ${totalFiltered.toLocaleString()} parts`}
          {!loading && loadingMore && (
            <span className="ml-2 text-info animate-pulse">Loading remaining parts...</span>
          )}
        </span>
        {debouncedSearch && <span>Filtered by: &quot;{debouncedSearch}&quot;</span>}
      </div>
    </div>
  );
}
