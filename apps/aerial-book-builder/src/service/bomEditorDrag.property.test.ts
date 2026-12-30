import { afterEach, expect, test, vi } from 'vitest';
import { moveOccurrenceTo, type EditableLine } from './engineeringBomLines';
import { trackBomRowDrag } from './useBomRowDrag';

afterEach(() => vi.unstubAllGlobals());

function gridFor(count: number) {
  const rows: EditableLine[] = Array.from({ length: count }, (_, i) => ({
    line_id: 'row' + i,
    part_number: 'CLIP',
    description: '',
    item_number: String(Math.floor(i / 2)),
    unit: 'EA',
    quantity: '1',
    reference: 'Keep ' + i,
    effective_from: null,
    effective_to: null,
    has_children: false,
  }));
  const draws = new Map<number, FrameRequestCallback>();
  let frame = 0;
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => {
    draws.set(++frame, draw);
    return frame;
  });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => {
    draws.delete(key);
  });
  const host = Object.assign(new EventTarget(), { innerHeight: 320 });
  vi.stubGlobal('window', host);
  let capture = 0;
  const grid = Object.assign(new EventTarget(), {
    setPointerCapture: (id: number) => {
      capture = id;
    },
    scrollTop: 0,
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 320, right: 480 }),
    querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 40 }) }),
    contains: (element: { inside: boolean }) => element.inside,
  });
  // Each hit returns a fresh node like a virtualized row. The original
  // element never has to survive until pointerup.
  vi.stubGlobal('document', {
    elementFromPoint: (x: number, y: number) => {
      const i = Math.floor((y + grid.scrollTop - 40) / 40);
      if (!rows[i]) return null;
      return {
        closest: () => ({
          inside: x >= 0 && x <= 480,
          dataset: { moveId: rows[i].line_id },
          getBoundingClientRect: () => ({ top: 40 + i * 40 - grid.scrollTop, height: 40 }),
        }),
      };
    },
  });
  function pointer(type: string, x: number, y: number, pointerId = 7) {
    grid.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX: x, clientY: y }));
  }
  function start(index: number) {
    const state = { edges: [] as (string | undefined)[], done: 0, moves: [] as string[][] };
    const end = trackBomRowDrag(
      grid as unknown as HTMLElement,
      rows[index].line_id,
      rows,
      { pointerId: 7, clientX: 120, clientY: 60 + index * 40 },
      {
        onFinish: () => state.done++,
        onEdge: (edge) => state.edges.push(edge ? edge.id + (edge.after ? '+' : '-') : undefined),
        onMoveTo: (id, to) => {
          const moved = moveOccurrenceTo(
            rows,
            rows.findIndex((row) => row.line_id === id),
            to,
          );
          state.moves.push(moved.map((r) => r.line_id));
        },
      },
    );
    expect(capture).toBe(7);
    capture = 0;
    return { state, end };
  }
  return { start, pointer, rows, host, grid, draws, tick: () => draws.get(frame)?.(frame) };
}

test('captured row drops resolve by occurrence and edge even when DOM nodes are recycled', () => {
  let cases = 0;
  for (let count = 1; count <= 6; count++) {
    const { start, pointer, rows, draws } = gridFor(count);
    const before = rows.map((row) => row.line_id);
    for (let from = 0; from < count; from++)
      for (let target = 0; target < count; target++)
        for (const offset of [0, 19, 20, 39]) {
          const { state } = start(from);
          const y = 40 + 40 * target + offset;
          pointer('pointermove', 127, y);
          expect(state.moves).toEqual([]);
          const expected = from === target ? undefined : before[target] + (offset < 20 ? '-' : '+');
          expect(state.edges.at(-1)).toBe(expected);
          pointer('pointerup', 127, y);
          const order =
            from === target
              ? before
              : before
                  .filter((id) => id !== before[from])
                  .flatMap((id) =>
                    id !== before[target]
                      ? [id]
                      : offset < 20
                        ? [before[from], id]
                        : [id, before[from]],
                  );
          expect(state.moves).toEqual(order.join() === before.join() ? [] : [order]);
          expect(state.done).toBe(1);
          expect(state.edges.at(-1)).toBeUndefined();
          expect(draws.size).toBe(0);
          cases++;
        }
  }
  expect(cases).toBe(364);
});

test('only one primary release can commit and a cancelled drag cannot fire later', () => {
  const { start, pointer, host, draws } = gridFor(7);
  for (const terminal of [
    'pointercancel',
    'lostpointercapture',
    'blur',
    'Escape',
    'unmount',
    'outside',
    'header',
    'pointerup',
  ]) {
    const { state, end } = start(0);
    pointer('pointermove', 121, 62);
    expect(state.edges).toEqual([]);
    pointer('pointermove', 100, 300);
    expect(draws.size).toBe(1);
    expect(state.edges).toEqual(['row6+']);
    for (const type of ['pointerup', 'pointermove', 'pointercancel', 'lostpointercapture'])
      pointer(type, 128, 140, 8);
    host.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
    expect(state).toEqual({ done: 0, edges: ['row6+'], moves: [] });
    if (terminal === 'Escape') {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
      host.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    } else if (terminal === 'unmount') end();
    else if (terminal === 'blur') host.dispatchEvent(new Event('blur'));
    else if (terminal === 'outside') pointer('pointerup', 500, 180);
    else if (terminal === 'header') pointer('pointerup', 80, 30);
    else pointer(terminal, 100, 300);
    const first = { ...state, edges: [...state.edges], moves: [...state.moves] };
    expect(first).toEqual({
      done: 1,
      edges: ['row6+', undefined],
      moves:
        terminal === 'pointerup' ? [['row1', 'row2', 'row3', 'row4', 'row5', 'row6', 'row0']] : [],
    });
    pointer('pointermove', 101, 180);
    pointer('pointerup', 100, 180);
    host.dispatchEvent(new Event('blur'));
    end();
    expect(state).toEqual(first);
    expect(draws.size).toBe(0);
  }
});

test('scrolling changes the targeted row and release uses the last pointer position', () => {
  const { start, pointer, draws, grid, tick } = gridFor(10);
  const { state } = start(2);
  pointer('pointermove', 100, 315);
  expect(state.edges.at(-1)).toBe('row6+');
  tick();
  expect(grid.scrollTop).toBe(12);
  expect(state.edges.at(-1)).toBe('row7-');
  tick();
  expect(grid.scrollTop).toBe(24);
  pointer('pointerup', 100, 236);
  expect(state.moves).toEqual([
    ['row0', 'row1', 'row3', 'row4', 'row5', 'row2', 'row6', 'row7', 'row8', 'row9'],
  ]);
  expect(draws.size).toBe(0);
});
