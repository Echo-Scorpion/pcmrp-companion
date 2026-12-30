import { useState, useCallback, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { sidecarCall } from '../hooks/useSidecar';
import type { InventoryPlanningResponse } from '../types';
import { PurchaseTimingNotice } from './PurchaseTimingNotice';

/** In-memory cache with 5-second TTL */
const cache = new Map<string, { data: InventoryPlanningResponse; ts: number }>();
const CACHE_TTL_MS = 5000;
const HOVER_DELAY_MS = 300;

function getCached(cacheKey: string): InventoryPlanningResponse | null {
  const entry = cache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    cache.delete(cacheKey);
    return null;
  }
  return entry.data;
}

/**
 * Wraps children with hover-triggered tooltip showing part inventory data.
 *
 * Data is fetched lazily and cached for 5 seconds. Every caller uses canonical
 * Production Planning so hover details cannot disagree with migrated workflows.
 *
 * Usage:
 * ```tsx
 * <PartTooltip partNumber="ABC123">
 *   <span>ABC123</span>
 * </PartTooltip>
 * ```
 */
export function PartTooltip({
  partNumber,
  partContext,
  children,
}: {
  partNumber: string;
  /** In a clipped tree cell, show the full identifier and its place in the branch. */
  partContext?: string;
  children: React.ReactNode;
}) {
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const [data, setData] = useState<InventoryPlanningResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [position, setPosition] = useState<'above' | 'below'>('above');
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const fetchData = useCallback(async () => {
    const cacheKey = `get_inventory_part_planning:${partNumber}`;
    const cached = getCached(cacheKey);
    if (cached) {
      setError(false);
      setData(cached);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(false);
    try {
      const result = await sidecarCall<InventoryPlanningResponse>('get_inventory_part_planning', {
        part_number: partNumber,
      });
      cache.set(cacheKey, { data: result, ts: Date.now() });
      setData(result);
    } catch {
      setError(true);
    }
    setLoading(false);
  }, [partNumber]);

  const handleMouseEnter = useCallback(() => {
    hoverTimerRef.current = setTimeout(() => {
      // Determine position based on viewport space
      if (!partContext && wrapperRef.current) {
        const rect = wrapperRef.current.getBoundingClientRect();
        setPosition(rect.top < 160 ? 'below' : 'above');
      }
      setVisible(true);
      fetchData();
    }, HOVER_DELAY_MS);
  }, [fetchData, partContext]);

  const handleMouseLeave = useCallback(() => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    setVisible(false);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const planning = visible && (
    <>
      {loading && (
        <div className="space-y-1.5">
          <div className="h-3 w-24 bg-surface-4 rounded animate-pulse" />
          <div className="h-3 w-32 bg-surface-4 rounded animate-pulse" />
          <div className="h-3 w-20 bg-surface-4 rounded animate-pulse" />
        </div>
      )}
      {error && <span className="text-error text-xs">Failed to load data</span>}
      {!loading && !error && data && (
        <div className="space-y-1">
          <div className="text-xs text-off font-semibold uppercase tracking-wide mb-1">
            Inventory
          </div>
          <Row label="Planning On Hand" value={data.on_hand} />
          <Row label="Open PO Supply" value={data.open_purchase_supply} />
          <Row label="Demand" value={data.system_demand} />
          <Row label="Allocated" value={data.allocated_supply} />
          <Row
            label="Planning Available"
            value={data.effective_available}
            color={data.effective_available > 0 ? 'text-success' : 'text-error'}
          />
          {data.net_needed > 0 && (
            <Row label="Shortage" value={data.net_needed} color="text-error" />
          )}
          <PurchaseTimingNotice supply={data.evidence.supply} />
        </div>
      )}
    </>
  );

  return (
    <span
      ref={wrapperRef}
      className={partContext ? 'inline-flex min-w-0 flex-1' : 'relative inline-flex'}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={partContext ? () => setFocused(true) : undefined}
      onBlur={
        partContext
          ? (event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
            }
          : undefined
      }
      onKeyDown={
        partContext
          ? (event) => {
              if (event.key !== 'Escape' || (!focused && !visible)) return;
              event.preventDefault();
              event.stopPropagation();
              setFocused(false);
              handleMouseLeave();
            }
          : undefined
      }
    >
      {children}
      {partContext
        ? (focused || visible) && (
            <PartPreview anchor={wrapperRef} partNumber={partNumber} context={partContext}>
              {planning}
            </PartPreview>
          )
        : visible && (
            <div
              className={`absolute z-50 min-w-[200px] px-3 py-2 rounded-md shadow-lg
              bg-surface-3 border border-surface-4 text-sm pointer-events-none
              ${position === 'above' ? 'bottom-full mb-2' : 'top-full mt-2'}
              left-0`}
            >
              {planning}
            </div>
          )}
    </span>
  );
}

// The pinned cell clips its own text. Put the preview outside that clip,
// above or below the trigger, so it cannot widen the table or mask this row.
function PartPreview({
  anchor,
  partNumber,
  context,
  children,
}: {
  anchor: React.RefObject<HTMLSpanElement | null>;
  partNumber: string;
  context: string;
  children: React.ReactNode;
}) {
  const preview = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const trigger = anchor.current;
    const card = preview.current;
    if (!trigger || !card) return;
    const pane = trigger.closest('table')?.parentElement;
    const position = () => {
      const box = trigger.getBoundingClientRect();
      const windowBox = pane?.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      const top = Math.max(0, windowBox?.top ?? 0);
      const bottom = Math.min(height, windowBox?.bottom ?? height);
      const offscreen = !box.width || box.bottom <= top || box.top >= bottom;
      card.style.visibility = offscreen ? 'hidden' : 'visible';
      if (offscreen) return;
      const above = box.top > height - box.bottom;
      const room = above ? box.top : height - box.bottom;
      card.style.maxHeight = Math.max(0, room - 16) + 'px';
      card.style.left = Math.max(8, Math.min(box.left, width - card.offsetWidth - 8)) + 'px';
      card.style.top = (above ? box.top - card.offsetHeight - 8 : box.bottom + 8) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(card);
    observer.observe(trigger);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={preview}
      role="tooltip"
      aria-label={partNumber}
      className="fixed z-50 w-80 max-w-[calc(100vw-1rem)] overflow-hidden rounded-md border border-surface-4 bg-surface-3 px-3 py-2 text-sm text-lift shadow-lg pointer-events-none"
    >
      <div className="font-mono font-semibold whitespace-pre-wrap [overflow-wrap:anywhere]">
        {partNumber}
      </div>
      <div className="text-xs text-steel [overflow-wrap:anywhere]">{context}</div>
      {children && <div className="mt-2 border-t border-surface-4 pt-2">{children}</div>}
    </div>,
    document.body,
  );
}

function Row({
  label,
  value,
  color = 'text-lift',
}: {
  label: string;
  value: number;
  color?: string;
}) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-steel text-xs">{label}</span>
      <span className={`text-xs font-medium tabular-nums ${color}`}>{value.toLocaleString()}</span>
    </div>
  );
}
