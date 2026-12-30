import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { compileSearch } from '../lib/search';
import { Search, X, CheckSquare, Square, ChevronRight, ChevronDown } from 'lucide-react';
import { sidecarCall } from '../hooks/useSidecar';
import { useSalesOrderContext } from '../context/SalesOrderContext';
import type { SoSelectorOrder, SoOrderType, SoShipStatus } from '../types';

type StatusFilter = 'all' | 'OVERDUE' | 'AT RISK' | 'ON TRACK' | 'NO DATE';

/** Badge color mapping for order types */
const ORDER_TYPE_COLORS: Record<SoOrderType, { bg: string; text: string }> = {
  A: { bg: 'bg-success/20', text: 'text-success' },
  'A+K': { bg: 'bg-sky/20', text: 'text-sky' },
  K: { bg: 'bg-info/20', text: 'text-info' },
  P: { bg: 'bg-warning/20', text: 'text-warning' },
  D: { bg: 'bg-error/20', text: 'text-error' },
};

/** Status badge color mapping */
const STATUS_COLORS: Record<SoShipStatus, { bg: string; text: string }> = {
  OVERDUE: { bg: 'bg-error/20', text: 'text-error' },
  'AT RISK': { bg: 'bg-warning/20', text: 'text-warning' },
  'ON TRACK': { bg: 'bg-success/20', text: 'text-success' },
  'NO DATE': { bg: 'bg-surface-3', text: 'text-steel' },
};

/** Trim customer name: take before first comma or newline. */
function trimCustomer(name: string): string {
  if (!name) return '';
  const trimmed = name.split(',')[0].split('\n')[0].trim();
  return trimmed || name.trim();
}

/** Format ship date as "Feb 28". */
function formatShipDate(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const d = new Date(raw);
    if (isNaN(d.getTime())) return null;
    const month = d.toLocaleString('en-US', { month: 'short' });
    return `${month} ${d.getDate()}`;
  } catch {
    return null;
  }
}

export function SalesOrderSelector() {
  const { selectedSalesOrders, setSelectedSalesOrders, setSelectedLineItems } =
    useSalesOrderContext();
  const [orders, setOrders] = useState<SoSelectorOrder[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(selectedSalesOrders));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const lastClickedOrderRef = useRef<string | null>(null);

  // Sync internal selection when context changes externally (e.g. Start Fresh)
  useEffect(() => {
    let cancelled = false;
    const nextSelected = new Set(selectedSalesOrders);
    queueMicrotask(() => {
      if (!cancelled) {
        setSelected(nextSelected);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSalesOrders]);

  // Keep a mounted list current after source refresh or shared-data changes.
  useEffect(() => {
    let active = true;
    let requestId = 0;
    const loadOrders = async () => {
      const currentRequest = ++requestId;
      try {
        const result = await sidecarCall<{ orders: SoSelectorOrder[] }>('get_so_selector_data');
        if (active && currentRequest === requestId) {
          lastClickedOrderRef.current = null;
          setOrders(result.orders);
          setError('');
        }
      } catch (err) {
        if (active && currentRequest === requestId) setError(String(err));
      } finally {
        if (active && currentRequest === requestId) setLoading(false);
      }
    };
    void loadOrders();
    window.addEventListener('data-changed', loadOrders);
    return () => {
      active = false;
      window.removeEventListener('data-changed', loadOrders);
    };
  }, []);

  // Filter orders by status and search query
  const filteredOrders = useMemo(() => {
    let items = orders;
    if (statusFilter !== 'all') {
      items = items.filter((o) => o.status === statusFilter);
    }
    if (!searchQuery.trim()) return items;
    const matches = compileSearch(searchQuery);
    return items.filter((order) =>
      matches(
        order.sales_order,
        order.customer,
        order.description,
        ...order.line_items.map((line) => line.partno),
      ),
    );
  }, [orders, statusFilter, searchQuery]);

  const allFilteredSelected = useMemo(() => {
    if (filteredOrders.length === 0) return false;
    return filteredOrders.every((o) => selected.has(o.sales_order));
  }, [filteredOrders, selected]);

  // Sync selection to context
  const syncSelection = useCallback(
    (next: Set<string>) => {
      const soList = Array.from(next);
      setSelectedSalesOrders(soList);
      // Resolve line items from selected orders
      const lineItems = orders
        .filter((o) => next.has(o.sales_order))
        .flatMap((o) => o.line_items.map((li) => li.partno));
      setSelectedLineItems(lineItems);
    },
    [orders, setSelectedSalesOrders, setSelectedLineItems],
  );

  const toggleOrder = useCallback(
    (soNo: string, index: number, shiftKey: boolean) => {
      setSelected((prev) => {
        const next = new Set(prev);
        const anchorIndex = filteredOrders.findIndex(
          (order) => order.sales_order === lastClickedOrderRef.current,
        );
        if (shiftKey && anchorIndex >= 0) {
          const lo = Math.min(anchorIndex, index);
          const hi = Math.max(anchorIndex, index);
          for (let i = lo; i <= hi; i++) {
            next.add(filteredOrders[i].sales_order);
          }
        } else {
          if (next.has(soNo)) {
            next.delete(soNo);
          } else {
            next.add(soNo);
          }
        }
        syncSelection(next);
        return next;
      });
      lastClickedOrderRef.current = soNo;
    },
    [syncSelection, filteredOrders],
  );

  const clearAllSoSelection = useCallback(() => {
    setSelected(new Set());
    setSelectedSalesOrders([]);
    setSelectedLineItems([]);
  }, [setSelectedSalesOrders, setSelectedLineItems]);

  const toggleAll = useCallback(() => {
    if (allFilteredSelected) {
      clearAllSoSelection();
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const o of filteredOrders) next.add(o.sales_order);
        syncSelection(next);
        return next;
      });
    }
  }, [allFilteredSelected, filteredOrders, syncSelection, clearAllSoSelection]);

  const toggleExpanded = useCallback((soNo: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(soNo)) {
        next.delete(soNo);
      } else {
        next.add(soNo);
      }
      return next;
    });
  }, []);

  return (
    <div className="flex flex-col h-full bg-graphite">
      {/* Header */}
      <div className="px-4 pt-4 pb-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-steel mb-3">
          Sales Orders
        </div>

        {/* Search input */}
        <div className="relative mb-3">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-steel" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by SO#, customer, part..."
            className="w-full pl-8 pr-8 py-1.5 bg-rivet border border-surface-3 text-lift placeholder:text-off rounded text-sm focus:outline-none focus:border-sky"
            aria-label="Search sales orders"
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

        {/* Status filter chips */}
        <div className="flex gap-1 mb-2 flex-wrap">
          {(['all', 'OVERDUE', 'AT RISK', 'ON TRACK', 'NO DATE'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setStatusFilter(f)}
              className={`px-2 py-0.5 text-xs rounded cursor-pointer transition-colors ${
                statusFilter === f
                  ? 'bg-sky/20 text-sky font-medium'
                  : 'bg-surface-3 text-steel hover:text-lift'
              }`}
            >
              {f === 'all' ? 'All' : f}
            </button>
          ))}
        </div>

        {/* Select All / count */}
        <div className="flex items-center justify-between text-xs mb-1">
          <button
            onClick={toggleAll}
            className="flex items-center gap-1.5 text-sky hover:text-lift cursor-pointer"
          >
            {allFilteredSelected ? <CheckSquare size={14} /> : <Square size={14} />}
            {allFilteredSelected ? 'Deselect All' : 'Select All'}
          </button>
          <span className="text-steel">
            {selected.size > 0 ? (
              <>
                {selected.size} selected
                <button
                  type="button"
                  onClick={clearAllSoSelection}
                  className="ml-1.5 text-sky hover:text-lift cursor-pointer inline-flex items-center gap-0.5"
                  aria-label="Clear selection"
                >
                  <X size={10} className="inline" />
                  <span className="text-[10px]">Clear</span>
                </button>
              </>
            ) : (
              '0 selected'
            )}
          </span>
        </div>
      </div>

      {/* Orders list */}
      <div className="flex-1 overflow-y-auto min-h-0 scroll-shadow">
        {loading && (
          <div className="px-4 py-6">
            {[1, 2, 3, 4, 5].map((n) => (
              <div key={`skeleton-${n}`} className="flex items-center gap-3 px-2 py-2.5 mb-1">
                <div className="w-4 h-4 bg-surface-3 rounded animate-pulse" />
                <div className="flex-1">
                  <div className="h-3.5 bg-surface-3 rounded w-3/4 mb-1.5 animate-pulse" />
                  <div className="h-3 bg-surface-3 rounded w-1/2 animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        )}

        {error && <p className="px-4 py-4 text-sm text-error">{error}</p>}

        {!loading && !error && filteredOrders.length === 0 && (
          <p className="px-4 py-6 text-sm text-steel text-center">
            {searchQuery ? 'No orders match your search.' : 'No open sales orders found.'}
          </p>
        )}

        {filteredOrders.map((o, idx) => {
          const isSelected = selected.has(o.sales_order);
          const isExpanded = expanded.has(o.sales_order);
          const typeColors = ORDER_TYPE_COLORS[o.order_type];
          const statusColors = STATUS_COLORS[o.status];
          const shipDateLabel = formatShipDate(o.ship_date);

          return (
            <div key={o.sales_order}>
              <div
                className={`flex items-start gap-2 px-4 py-2.5 cursor-pointer transition-colors duration-150 border-b border-surface-3 ${
                  isSelected ? 'bg-surface-3' : 'bg-surface-1 hover:bg-surface-3'
                }`}
                onClick={(e) => {
                  if (e.shiftKey) {
                    e.preventDefault();
                    toggleOrder(o.sales_order, idx, true);
                  }
                }}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={(e) => {
                    if (
                      !e.nativeEvent ||
                      !(e.nativeEvent instanceof MouseEvent) ||
                      !e.nativeEvent.shiftKey
                    ) {
                      toggleOrder(o.sales_order, idx, false);
                    }
                  }}
                  className="mt-1 accent-sky shrink-0"
                />

                {/* Expand/collapse toggle */}
                {o.line_items.length > 0 && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleExpanded(o.sales_order);
                    }}
                    className="mt-0.5 text-steel hover:text-lift cursor-pointer shrink-0"
                    aria-label={isExpanded ? 'Collapse line items' : 'Expand line items'}
                  >
                    {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                )}

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm text-lift">SO {o.sales_order}</span>
                    <span
                      className={`shrink-0 px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded leading-none ${typeColors.bg} ${typeColors.text}`}
                    >
                      {o.order_type}
                    </span>
                    <span
                      className={`shrink-0 px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded leading-none ${statusColors.bg} ${statusColors.text}`}
                    >
                      {o.status}
                    </span>
                  </div>
                  <div className="text-xs text-steel mt-0.5 truncate">
                    {trimCustomer(o.customer)}
                    {shipDateLabel && ` \u00b7 ${shipDateLabel}`}
                  </div>
                  {o.description && (
                    <div className="text-[10px] text-off mt-0.5 truncate">{o.description}</div>
                  )}
                </div>
              </div>

              {/* Expandable line items */}
              {isExpanded &&
                o.line_items.map((li) => (
                  <div
                    key={`${o.sales_order}-${li.partno}`}
                    className="flex items-center gap-2 pl-12 pr-4 py-1.5 bg-surface-2 border-b border-surface-3/50 text-xs"
                  >
                    <span className="text-off shrink-0 uppercase">{li.type}</span>
                    <span className="text-lift font-medium truncate">{li.partno}</span>
                    <span className="text-steel truncate">{li.description}</span>
                  </div>
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
