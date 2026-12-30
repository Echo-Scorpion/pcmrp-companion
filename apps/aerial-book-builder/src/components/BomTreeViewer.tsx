import React, { useState, useCallback, useMemo, useEffect, useRef, memo } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Eye,
  FileEdit,
  MessageSquareWarning,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { BomNode, PartType } from '../types';
import { TicketType } from '../types';
import { usePartTypes } from '../hooks/usePartTypes';
import { TypeBadgeEditor } from './TypeBadgeEditor';
import { CopyableText } from './CopyableText';
import { PartTooltip } from './PartTooltip';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { LeadTimeCell } from './LeadTimeCell';

/** Default colors when registry hasn't loaded yet */
const FALLBACK_COLORS: Record<string, string> = {
  WELD: '#ED1C23',
  FAB: '#17AEEB',
  ASSEMBLY: '#22C55E',
  SUB_ASSEMBLY: '#F59E0B',
  PURCHASED: '#9CA3AF',
  RAW_MATERIAL: '#F97316',
  SHIPOUT: '#8B5CF6',
};

function getTypeColor(typeName: string, partTypes: PartType[]): string {
  const found = partTypes.find((pt) => pt.name.toUpperCase() === typeName.toUpperCase());
  if (found) return found.color;
  return FALLBACK_COLORS[typeName] ?? '#9EA7AD';
}

const EMPTY_FORCED_WORK_ORDER_SET = new Set<string>();

function normalizePartNumber(partNumber: string): string {
  return partNumber.trim().toUpperCase();
}

function isGeneratedWorkOrderNode(node: BomNode, forcedWorkOrderPartNumbers: Set<string>): boolean {
  const typeName = String(node.ticket_type || '').toUpperCase();
  if (node.part_assy !== 'A') return false;
  if (typeName === TicketType.SUB_ASSEMBLY || typeName === TicketType.PURCHASED) return false;
  return (
    node.net_needed > 0 || forcedWorkOrderPartNumbers.has(normalizePartNumber(node.part_number))
  );
}

function isWorkOrderOverrideEligible(node: BomNode, partTypes: PartType[]): boolean {
  const typeName = String(node.ticket_type || '').toUpperCase();
  if (node.part_assy !== 'A') return false;
  if (typeName === TicketType.SUB_ASSEMBLY || typeName === TicketType.PURCHASED) return false;
  const partType = partTypes.find((pt) => pt.name.toUpperCase() === typeName);
  return Boolean(partType?.is_work_order);
}

/** Recursively count stats across the tree. */
function computeStats(nodes: BomNode[], forcedWorkOrderPartNumbers: Set<string>) {
  let totalNodes = 0;
  let shortages = 0;
  let workOrders = 0;
  let comments = 0;

  function walk(list: BomNode[]) {
    for (const node of list) {
      totalNodes++;
      if (node.net_needed > 0) shortages++;
      if (isGeneratedWorkOrderNode(node, forcedWorkOrderPartNumbers)) workOrders++;
      if (node.comment) comments++;
      walk(node.children);
    }
  }

  walk(nodes);
  return { totalNodes, shortages, workOrders, comments };
}

/** Flatten tree into rows with metadata for table rendering */
interface FlatRow {
  node: BomNode;
  depth: number;
  parentNumber?: string;
  hasChildren: boolean;
  /** Unique key for this row */
  key: string;
  /** Global index for alternating colors */
  index: number;
}

function flattenTree(
  nodes: BomNode[],
  expandedSet: Set<string>,
  depth: number = 0,
  parentKey: string = '',
  parentNumber?: string,
): FlatRow[] {
  const rows: FlatRow[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const key = parentKey ? `${parentKey}/${node.part_number}-${i}` : `${node.part_number}-${i}`;
    const hasChildren = node.children.length > 0;
    rows.push({ node, depth, parentNumber, hasChildren, key, index: 0 });
    if (hasChildren && expandedSet.has(key)) {
      rows.push(...flattenTree(node.children, expandedSet, depth + 1, key, node.part_number));
    }
  }
  // Assign global indices for alternating row colors
  for (let i = 0; i < rows.length; i++) {
    rows[i].index = i;
  }
  return rows;
}

/** Collect all keys in the tree for expand-all */
function collectAllKeys(nodes: BomNode[], parentKey: string = ''): string[] {
  const keys: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const key = parentKey ? `${parentKey}/${node.part_number}-${i}` : `${node.part_number}-${i}`;
    if (node.children.length > 0) {
      keys.push(key);
      keys.push(...collectAllKeys(node.children, key));
    }
  }
  return keys;
}

/** Collect top-level keys for default expansion */
function collectTopLevelKeys(nodes: BomNode[]): string[] {
  const keys: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const key = `${node.part_number}-${i}`;
    if (node.children.length > 0) {
      keys.push(key);
    }
  }
  return keys;
}

interface TypeBadgeProps {
  typeName: string;
  color: string;
  onClick?: () => void;
}

function TypeBadge({ typeName, color, onClick }: TypeBadgeProps) {
  const badgeStyle = {
    backgroundColor: `${color}33`,
    color: color,
  };
  const baseClass =
    'inline-block rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide select-none';

  if (onClick) {
    return (
      <button
        type="button"
        className={`${baseClass} cursor-pointer hover:brightness-125 border-0`}
        style={badgeStyle}
        title="Click to change type"
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        {typeName}
      </button>
    );
  }

  return (
    <span className={baseClass} style={badgeStyle}>
      {typeName}
    </span>
  );
}

/* ── Memoized BOM tree row ──────────────────────────────────────── */
// The pinned column can be just 11rem wide. Keep the first two steps at
// 24px each, then spend that same space on the actual level of the branch.
const INDENT_PX = 24;
const MAX_INDENT_LEVELS = 2;

interface BomTreeRowProps {
  row: FlatRow;
  isSelected: boolean;
  showDetails: boolean;
  partTypes: PartType[];
  expandedSet: Set<string>;
  onToggleExpand: (key: string) => void;
  onSelectRow?: (partNumber: string) => void;
  onOverride?: (partNumber: string, newType: string) => void;
  onWorkOrderForceToggle?: (partNumber: string, nextForced: boolean) => void;
  forcedWorkOrderPartNumbers: Set<string>;
  showWorkOrderOverrideColumn: boolean;
  onLeadTimeOverride?: (partNumber: string, days: number) => void;
  onContextMenu: (e: React.MouseEvent, node: BomNode) => void;
  navigate: (to: string) => void;
}

const BomTreeRow = memo(function BomTreeRow({
  row,
  isSelected,
  showDetails,
  partTypes,
  expandedSet,
  onToggleExpand,
  onSelectRow,
  onOverride,
  onWorkOrderForceToggle,
  forcedWorkOrderPartNumbers,
  showWorkOrderOverrideColumn,
  onLeadTimeOverride,
  onContextMenu,
  navigate,
}: BomTreeRowProps) {
  const isEven = row.index % 2 === 0;
  const typeColor = getTypeColor(row.node.ticket_type, partTypes);
  const normalizedPartNumber = normalizePartNumber(row.node.part_number);
  const canToggleWorkOrder =
    showWorkOrderOverrideColumn && isWorkOrderOverrideEligible(row.node, partTypes);
  const isForcedWorkOrder = forcedWorkOrderPartNumbers.has(normalizedPartNumber);
  const hierarchy = row.parentNumber
    ? `Level ${row.depth} · Parent ${row.parentNumber}`
    : 'Top level';

  return (
    <tr
      aria-selected={isSelected}
      className={`cursor-pointer transition-colors duration-150 ${isSelected ? '' : isEven ? 'bg-graphite hover:bg-surface-3' : 'bg-surface-1 hover:bg-surface-3'}`}
      style={isSelected ? { backgroundColor: 'rgba(23, 174, 235, 0.12)' } : undefined}
      onClick={() => onSelectRow?.(row.node.part_number)}
      onContextMenu={(e) => onContextMenu(e, row.node)}
    >
      {/* Only the identifier can shrink. Keep the arrow, Copy and override marker in the cell. */}
      <td
        className={`sticky left-0 z-[1] overflow-hidden bg-inherit border-l-2 px-2 py-1.5 whitespace-nowrap ${isSelected ? 'border-l-sky' : 'border-l-transparent'}`}
        style={
          isSelected
            ? { backgroundColor: 'color-mix(in srgb, #17aeeb 12%, var(--color-graphite))' }
            : undefined
        }
      >
        <div className="flex w-full min-w-0 items-center">
          {row.depth > 0 && (
            <span
              aria-hidden="true"
              title={hierarchy}
              className="shrink-0 truncate pr-1 text-right text-[11px] font-medium tabular-nums text-steel"
              style={{ width: Math.min(row.depth, MAX_INDENT_LEVELS) * INDENT_PX }}
            >
              {row.depth >= MAX_INDENT_LEVELS && `L${row.depth}`}
            </span>
          )}
          {row.hasChildren ? (
            <button
              type="button"
              aria-expanded={expandedSet.has(row.key)}
              aria-label={
                (expandedSet.has(row.key) ? 'Collapse ' : 'Expand ') + row.node.part_number
              }
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpand(row.key);
              }}
              className="flex-shrink-0 w-6 h-6 flex items-center justify-center rounded text-steel hover:text-lift hover:bg-surface-3 cursor-pointer bg-transparent border-none p-0 focus-visible:outline-2 focus-visible:outline-sky"
            >
              {expandedSet.has(row.key) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          ) : (
            <span aria-hidden="true" className="w-6 shrink-0" />
          )}
          <PartTooltip partNumber={row.node.part_number} partContext={hierarchy}>
            <CopyableText
              text={row.node.part_number}
              compact
              className={`w-full min-w-0 font-mono text-sm ${row.depth === 0 ? 'font-semibold' : ''}`}
            >
              <span
                aria-description={hierarchy}
                className="block min-w-0 truncate rounded-sm text-sky hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-sky"
                role="link"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(`/inventory?search=${encodeURIComponent(row.node.part_number)}`);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    navigate(`/inventory?search=${encodeURIComponent(row.node.part_number)}`);
                  }
                }}
              >
                {row.node.part_number}
              </span>
            </CopyableText>
          </PartTooltip>
          {row.node.is_override && (
            <span className="ml-1 shrink-0 text-xs text-sky" title="Type manually overridden">
              *
            </span>
          )}
        </div>
      </td>

      {/* Description */}
      <td className="py-1.5 px-3 text-steel truncate overflow-hidden">{row.node.description}</td>

      {/* Type Badge */}
      <td className="py-1.5 px-3">
        {onOverride ? (
          <TypeBadgeEditor
            partNumber={row.node.part_number}
            currentType={row.node.ticket_type}
            partTypes={partTypes}
            onOverride={onOverride}
          />
        ) : (
          <TypeBadge typeName={row.node.ticket_type} color={typeColor} />
        )}
      </td>

      {showWorkOrderOverrideColumn && (
        <td className="py-1.5 px-3 text-center">
          {canToggleWorkOrder && onWorkOrderForceToggle ? (
            <input
              type="checkbox"
              checked={isForcedWorkOrder}
              aria-label={`Force work order for ${row.node.part_number}`}
              title={`Include ${row.node.part_number} in this book even when net need is zero`}
              className="h-4 w-4 cursor-pointer accent-sky"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                e.stopPropagation();
                onWorkOrderForceToggle(row.node.part_number, e.currentTarget.checked);
              }}
            />
          ) : null}
        </td>
      )}

      {/* Lead Time */}
      <td className="py-1.5 px-3">
        {onLeadTimeOverride ? (
          <LeadTimeCell
            value={row.node.lead_days ?? 5}
            defaultValue={5}
            source={
              row.node.lead_source === 'override'
                ? 'manual'
                : row.node.lead_source === 'pcmrp'
                  ? 'pcmrp'
                  : row.node.lead_source === 'type_default'
                    ? 'category_default'
                    : null
            }
            onSave={(days) => onLeadTimeOverride(row.node.part_number, days)}
          />
        ) : (
          <span className="text-xs text-steel tabular-nums">{row.node.lead_days ?? 5}d</span>
        )}
      </td>

      {/* Qty Per (detail) */}
      {showDetails && (
        <td className="py-1.5 px-3 text-right text-steel tabular-nums">{row.node.qty_per}</td>
      )}

      {/* Qty Required (detail) */}
      {showDetails && (
        <td className="py-1.5 px-3 text-right tabular-nums">{row.node.qty_required}</td>
      )}

      {/* On Hand (detail) */}
      {showDetails && (
        <td className="py-1.5 px-3 text-right text-steel tabular-nums">{row.node.on_hand}</td>
      )}

      {/* Net Needed (detail) */}
      {showDetails && (
        <td
          className={`py-1.5 px-3 text-right font-semibold tabular-nums ${
            row.node.net_needed > 0 ? 'text-error' : 'text-off'
          }`}
        >
          {row.node.net_needed}
        </td>
      )}
    </tr>
  );
});

interface Props {
  tree: BomNode[];
  onOverride?: (partNumber: string, newType: string) => void;
  onWorkOrderForceToggle?: (partNumber: string, nextForced: boolean) => void;
  forcedWorkOrderPartNumbers?: Set<string>;
  onLeadTimeOverride?: (partNumber: string, days: number) => void;
  selectedPartNumber?: string | null;
  onSelectRow?: (partNumber: string) => void;
  /** Optional breadcrumb segments displayed above the header, e.g. ["Production Orders", "UTLN34071"] */
  breadcrumb?: string[];
  /** Start with detail columns visible (default false — shows 3-column essentials view) */
  defaultShowDetails?: boolean;
}

const BOM_ROW_HEIGHT = 36;
const VIRTUALIZE_THRESHOLD = 100;

export function BomTreeViewer({
  tree,
  onOverride,
  onWorkOrderForceToggle,
  forcedWorkOrderPartNumbers,
  onLeadTimeOverride,
  selectedPartNumber,
  onSelectRow,
  breadcrumb,
  defaultShowDetails = false,
}: Props) {
  const navigate = useNavigate();
  // Intentional "initial value only" — defaultShowDetails seeds the toggle;
  // subsequent changes are driven by user interaction, not prop updates.
  const [showDetails, setShowDetails] = useState(defaultShowDetails);
  // Reset showDetails when the tree identity changes (new part selected)
  const treeKey = tree[0]?.part_number ?? '';
  const [prevTreeKey, setPrevTreeKey] = useState(treeKey);
  if (treeKey !== prevTreeKey) {
    setPrevTreeKey(treeKey);
    setShowDetails(defaultShowDetails);
  }
  const [expandedSet, setExpandedSet] = useState<Set<string>>(() => {
    return new Set(collectTopLevelKeys(tree));
  });

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Part types from shared context
  const { partTypes } = usePartTypes();

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: BomNode;
    typeButton: HTMLButtonElement | null;
  } | null>(null);

  const handleContextMenu = useCallback((e: React.MouseEvent, node: BomNode) => {
    e.preventDefault();
    const typeButton = e.currentTarget.querySelector<HTMLButtonElement>(
      'button[data-type-trigger]',
    );
    setContextMenu({ x: e.clientX, y: e.clientY, node, typeButton });
  }, []);

  const contextMenuItems: ContextMenuItem[] = useMemo(() => {
    if (!contextMenu) return [];
    const partNumber = contextMenu.node.part_number;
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
        disabled: !onOverride || !contextMenu.typeButton || contextMenu.typeButton.disabled,
        onClick: () => {
          // Target the clicked occurrence. A part can appear in two branches.
          const button = contextMenu.typeButton;
          if (
            button?.isConnected &&
            button.dataset.typeTrigger === partNumber &&
            !button.disabled
          ) {
            button.focus({ preventScroll: true });
            button.click();
          }
        },
      },
    ];
  }, [contextMenu, navigate, onOverride]);

  // Only reset expansion when tree STRUCTURE changes (new aerials),
  // not on data refreshes (type overrides). Detect structural change
  // by comparing top-level part number fingerprint.
  const treeFingerprint = useMemo(() => tree.map((n) => n.part_number).join(','), [tree]);
  const prevFingerprintRef = useRef(treeFingerprint);
  useEffect(() => {
    if (treeFingerprint !== prevFingerprintRef.current) {
      prevFingerprintRef.current = treeFingerprint;
      // Schedule via microtask to avoid synchronous setState in effect
      queueMicrotask(() => setExpandedSet(new Set(collectTopLevelKeys(tree))));
    }
  }, [treeFingerprint, tree]);

  const forcedWorkOrderSet = forcedWorkOrderPartNumbers ?? EMPTY_FORCED_WORK_ORDER_SET;
  const stats = useMemo(() => computeStats(tree, forcedWorkOrderSet), [tree, forcedWorkOrderSet]);

  const rows = useMemo(() => flattenTree(tree, expandedSet), [tree, expandedSet]);
  const showWorkOrderOverrideColumn = Boolean(onWorkOrderForceToggle);
  const columnCount = 4 + (showWorkOrderOverrideColumn ? 1 : 0) + (showDetails ? 4 : 0);

  const useVirtual = rows.length > VIRTUALIZE_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => BOM_ROW_HEIGHT,
    overscan: 20,
    enabled: useVirtual,
  });

  // Padding-row approach: spacer rows replace absolute positioning so
  // <td> cells stay in normal table flow and respect <colgroup> widths.
  const virtualRows = useVirtual ? virtualizer.getVirtualItems() : [];
  const virtualPadding: [number, number] =
    !useVirtual || virtualRows.length === 0
      ? [0, 0]
      : [
          Math.max(0, virtualRows[0].start),
          Math.max(0, virtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end),
        ];

  const toggleExpand = useCallback((key: string) => {
    setExpandedSet((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    setExpandedSet(new Set(collectAllKeys(tree)));
  }, [tree]);

  const collapseAll = useCallback(() => {
    setExpandedSet(new Set());
  }, []);

  if (tree.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-steel">
        <p className="text-lg mb-2">No BOM data</p>
        <p className="text-sm">Select aerials to view the BOM tree.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      {/* Breadcrumb context */}
      {breadcrumb && breadcrumb.length > 0 && (
        <nav
          className="flex items-center gap-1 text-xs text-steel"
          aria-label="BOM panel breadcrumb"
        >
          {breadcrumb.map((segment, i) => (
            <span key={`bc-${i}-${segment}`} className="flex items-center gap-1">
              {i > 0 && <span className="text-off">&gt;</span>}
              <span>{segment}</span>
            </span>
          ))}
          <span className="text-off">&gt;</span>
          <span className="text-lift font-medium">BOM</span>
        </nav>
      )}

      {/* Header row: title + stats + controls */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className="text-xl font-semibold">BOM Tree</h2>

        <div className="flex items-center gap-3 flex-wrap">
          {/* Summary stats */}
          <div className="flex gap-3">
            <span
              className="px-2.5 py-1 bg-surface-2 rounded text-xs"
              title="Total number of parts in the BOM tree"
            >
              <span className="text-steel">Nodes:</span>{' '}
              <span className="font-semibold">{stats.totalNodes}</span>
            </span>
            <span
              className="px-2.5 py-1 bg-surface-2 rounded text-xs"
              title="Number of parts with a shortage (net need > 0)"
            >
              <span className="text-steel">Short:</span>{' '}
              <span
                className={`font-semibold ${stats.shortages > 0 ? 'text-error' : 'text-success'}`}
              >
                {stats.shortages}
              </span>
            </span>
            <span
              className="px-2.5 py-1 bg-surface-2 rounded text-xs"
              title="Number of assemblies that need to be built (excludes sub-assemblies)"
            >
              <span className="text-steel">Work Orders:</span>{' '}
              <span className="font-semibold">{stats.workOrders}</span>
            </span>
            {stats.comments > 0 && (
              <span
                className="flex items-center gap-1 px-2.5 py-1 bg-warning/15 rounded text-xs text-warning"
                title={`${stats.comments} part${stats.comments !== 1 ? 's' : ''} have comments in PCMRP`}
              >
                <MessageSquareWarning size={12} />
                <span className="font-semibold">{stats.comments}</span>
                <span>with comments</span>
              </span>
            )}
          </div>

          {/* Toggle + Expand/Collapse controls */}
          <div className="flex gap-1.5">
            <button
              onClick={() => setShowDetails((v) => !v)}
              className={`flex items-center gap-1 px-2.5 py-1 text-xs border rounded cursor-pointer transition-colors ${
                showDetails
                  ? 'border-sky bg-sky/10 text-sky'
                  : 'border-surface-3 hover:bg-surface-3'
              }`}
              title={
                showDetails
                  ? 'Hide detail columns (Qty Per, Qty Req, On Hand, Net Need)'
                  : 'Show detail columns (Qty Per, Qty Req, On Hand, Net Need)'
              }
              aria-label={showDetails ? 'Hide details' : 'Show details'}
              aria-pressed={showDetails}
            >
              <Eye size={12} /> {showDetails ? 'Hide Details' : 'Show Details'}
            </button>
            <button
              onClick={expandAll}
              className="flex items-center gap-1 px-2.5 py-1 text-xs border border-surface-3 rounded hover:bg-surface-3 cursor-pointer transition-colors"
              title="Expand all BOM tree nodes to show full hierarchy"
              aria-label="Expand all"
            >
              <ChevronsDown size={12} /> Expand
            </button>
            <button
              onClick={collapseAll}
              className="flex items-center gap-1 px-2.5 py-1 text-xs border border-surface-3 rounded hover:bg-surface-3 cursor-pointer transition-colors"
              title="Collapse all BOM tree nodes to top level only"
              aria-label="Collapse all"
            >
              <ChevronsUp size={12} /> Collapse
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div
        ref={scrollContainerRef}
        className="overflow-auto rounded border border-surface-3 flex-1 min-h-0 scroll-shadow scroll-pt-10 [scroll-padding-inline-start:clamp(11rem,21%,26rem)]"
      >
        <table
          className={`w-full border-separate border-spacing-0 table-fixed text-sm ${showDetails ? 'min-w-[68rem]' : 'min-w-[44rem]'}`}
          aria-label="BOM components"
        >
          <colgroup>
            <col style={{ width: 'clamp(11rem, 21%, 26rem)' }} />
            <col />
            <col style={{ width: 'clamp(10rem, 16%, 17rem)' }} />
            {showWorkOrderOverrideColumn && <col style={{ width: '6.5rem' }} />}
            <col style={{ width: '4.75rem' }} />
            {showDetails && <col span={4} style={{ width: '5.75rem' }} />}
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="bg-surface-1 text-steel text-xs uppercase tracking-wider">
              <th
                className="sticky left-0 z-10 bg-surface-1 text-left py-2 px-2 font-semibold whitespace-nowrap"
                title="Unique identifier for the BOM component"
              >
                Part Number
              </th>
              <th
                className="text-left py-2 px-3 font-semibold whitespace-nowrap"
                title="Part description from PCMRP"
              >
                Description
              </th>
              <th
                className="text-left py-2 px-3 font-semibold whitespace-nowrap"
                title="Part classification (Weld, Fab, Assembly, etc.)"
              >
                Type
              </th>
              {showWorkOrderOverrideColumn && (
                <th
                  className="text-left py-2 px-3 font-semibold whitespace-nowrap"
                  title="Force a specific work order to generate even when net need is zero"
                >
                  Force WO
                </th>
              )}
              <th
                className="text-left py-2 px-3 font-semibold whitespace-nowrap"
                title="Manufacturing lead time in days"
              >
                Lead
              </th>
              {showDetails && (
                <th
                  className="text-right py-2 px-3 font-semibold whitespace-nowrap tabular-nums"
                  title="Quantity needed per single parent assembly"
                >
                  Qty Per
                </th>
              )}
              {showDetails && (
                <th
                  className="text-right py-2 px-3 font-semibold whitespace-nowrap tabular-nums"
                  title="Total quantity required across all selected aerials"
                >
                  Qty Req
                </th>
              )}
              {showDetails && (
                <th
                  className="text-right py-2 px-3 font-semibold whitespace-nowrap tabular-nums"
                  title="Current inventory quantity in stock"
                >
                  On Hand
                </th>
              )}
              {showDetails && (
                <th
                  className="text-right py-2 px-3 font-semibold whitespace-nowrap tabular-nums"
                  title="Shortage quantity (required minus on-hand)"
                >
                  Net Need
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {useVirtual && virtualPadding[0] > 0 && (
              <tr>
                <td colSpan={columnCount} style={{ height: virtualPadding[0] }} />
              </tr>
            )}
            {(useVirtual ? virtualizer.getVirtualItems().map((vi) => rows[vi.index]) : rows).map(
              (row) => (
                <BomTreeRow
                  key={row.key}
                  row={row}
                  isSelected={selectedPartNumber === row.node.part_number}
                  showDetails={showDetails}
                  partTypes={partTypes}
                  expandedSet={expandedSet}
                  onToggleExpand={toggleExpand}
                  onSelectRow={onSelectRow}
                  onOverride={onOverride}
                  onWorkOrderForceToggle={onWorkOrderForceToggle}
                  forcedWorkOrderPartNumbers={forcedWorkOrderSet}
                  showWorkOrderOverrideColumn={showWorkOrderOverrideColumn}
                  onLeadTimeOverride={onLeadTimeOverride}
                  onContextMenu={handleContextMenu}
                  navigate={navigate}
                />
              ),
            )}
            {useVirtual && virtualPadding[1] > 0 && (
              <tr>
                <td colSpan={columnCount} style={{ height: virtualPadding[1] }} />
              </tr>
            )}
          </tbody>
        </table>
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
