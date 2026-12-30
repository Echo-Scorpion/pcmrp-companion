import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { EditableLine } from './engineeringBomLines';

type DropEdge = { id: string; after: boolean };

function edgeAt(grid: HTMLElement, x: number, y: number, source: string): DropEdge | undefined {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('tr[data-move-id]');
  const id = row?.dataset.moveId;
  if (!row || !grid.contains(row) || !id || id === source) return;
  const bounds = row.getBoundingClientRect();
  return { id, after: y >= bounds.top + bounds.height / 2 };
}

export function useBomRowDrag(
  rows: EditableLine[],
  enabled: boolean,
  onMoveTo: (id: string, index: number) => void,
) {
  const [edge, setEdge] = useState<DropEdge>();
  const cancel = useRef<() => void>(undefined);
  useLayoutEffect(() => () => cancel.current?.(), [rows, enabled]);

  function start(
    event: ReactPointerEvent<HTMLButtonElement>,
    id: string,
    grid: HTMLElement | null,
  ) {
    if (!enabled || !grid || !event.isPrimary || event.button !== 0) return;
    cancel.current?.();
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    cancel.current = trackBomRowDrag(grid, id, rows, event, {
      onMoveTo,
      onEdge: (hit) =>
        setEdge((old) => (old?.id === hit?.id && old?.after === hit?.after ? old : hit)),
      onFinish: () => {
        cancel.current = undefined;
      },
    });
  }
  return { edge, start };
}

// Pointer capture belongs to the viewport even if the virtualizer recycles
// the originating row. Every terminal event must detach the entire gesture.
export function trackBomRowDrag(
  grid: HTMLElement,
  id: string,
  rows: EditableLine[],
  event: Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>,
  {
    onEdge,
    onMoveTo,
    onFinish,
  }: {
    onEdge: (hit?: DropEdge) => void;
    onMoveTo: (id: string, index: number) => void;
    onFinish: () => void;
  },
) {
  const { pointerId, clientX: startX, clientY: startY } = event;
  // Rows can leave the DOM while scrolling. The grid owns the whole gesture.
  grid.setPointerCapture(pointerId);
  const viewport = grid;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let x = startX,
    y = startY,
    dragging = false,
    frame = 0;

  function finish() {
    if (listeners.signal.aborted) return;
    listeners.abort();
    cancelAnimationFrame(frame);
    onFinish();
    onEdge(undefined);
    // The browser releases capture on pointerup/cancel. Keeping capture after
    // Escape prevents the subsequent release from clicking the row underneath.
  }
  function preview() {
    cancelAnimationFrame(frame);
    const hit = edgeAt(viewport, x, y, id);
    onEdge(hit);
    const rect = viewport.getBoundingClientRect();
    const top = viewport.querySelector('thead th')?.getBoundingClientRect().bottom ?? rect.top;
    const bottom = Math.min(rect.bottom, window.innerHeight);
    if (x < rect.left || x > rect.right || y < rect.top || y > bottom) return;
    const step = y < top + 32 ? -12 : y > bottom - 32 ? 12 : 0;
    if (step) {
      frame = requestAnimationFrame(() => {
        const before = viewport.scrollTop;
        viewport.scrollTop += step;
        if (viewport.scrollTop !== before) preview();
      });
    }
  }
  function updatePosition(e: PointerEvent) {
    x = e.clientX;
    y = e.clientY;
    dragging ||= Math.hypot(x - startX, y - startY) >= 4;
  }
  viewport.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerId !== pointerId) return;
      updatePosition(e);
      if (dragging) preview();
    },
    options,
  );
  viewport.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerId !== pointerId) return;
      updatePosition(e);
      const hit = dragging && edgeAt(viewport, x, y, id);
      finish();
      if (!hit) return;
      const from = rows.findIndex((r) => r.line_id === id);
      const target = rows.findIndex((r) => r.line_id === hit.id);
      const to = target + Number(hit.after) - Number(from < target);
      if (from >= 0 && target >= 0 && from !== to) onMoveTo(id, to);
    },
    options,
  );
  const cancelPointer = (e: PointerEvent) => {
    if (e.pointerId === pointerId) finish();
  };
  viewport.addEventListener('pointercancel', cancelPointer, options);
  viewport.addEventListener(
    'lostpointercapture',
    (e) => {
      if (e.target === viewport) cancelPointer(e);
    },
    options,
  );
  window.addEventListener('blur', finish, options);
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish();
      }
    },
    { ...options, capture: true },
  );
  return finish;
}
