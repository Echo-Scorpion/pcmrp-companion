import { describe, expect, it } from 'vitest';
import { flyoutSide } from './workspaceMenu';
import {
  departmentIndex,
  libraryIndex,
  menuIndex,
  menuKey,
  navigationCommand,
  outsideMenu,
  searchKey,
} from './workspaceMenuKeys';

const flags = [false, true];
function event(key: string, mask = 0) {
  return {
    key,
    ctrlKey: !!(mask & 1),
    metaKey: !!(mask & 2),
    shiftKey: !!(mask & 4),
    altKey: !!(mask & 8),
    isComposing: !!(mask & 16),
    defaultPrevented: !!(mask & 32),
  };
}

describe('Keyboard access to workspaces', () => {
  it('routes only eligible search chords to the active layout and respects modal ownership', () => {
    // Independent list of the accepted modifier masks: Control, Command,
    // either together and the same three with Shift. All other combinations
    // include Alt, composition, a consumed event, or no search modifier.
    const standard = new Set([1, 2, 3]);
    const extended = new Set([5, 6, 7]);
    for (const side of flags)
      for (const quick of flags)
        for (const drawer of flags)
          for (const modal of flags) {
            const state = { side, quick, drawer, modal };
            for (const key of ['k', 'K', 'Escape', 'Enter', 'ArrowDown', 'Tab', 'j', 'Process']) {
              for (let mask = 0; mask < 64; mask++) {
                const press = event(key, mask);
                const command = navigationCommand(press, state);
                let wanted: string | undefined;
                if (!modal) {
                  if (key === 'Escape' && !mask && drawer) wanted = 'dismiss';
                  if (key === 'K' || key === 'k') {
                    if (standard.has(mask)) wanted = side ? 'sidebar' : quick ? 'quick' : undefined;
                    if (extended.has(mask) && quick) wanted = 'quick';
                  }
                }
                if (command !== wanted)
                  expect(command, JSON.stringify({ state, press })).toBe(wanted);
              }
            }
          }
  });

  it('dismisses Quick access in one Escape while preserving the side search clear step', () => {
    for (const query of ['', ' ', 'B', 'PO 42', 'Where is a part used?', '文'.repeat(256)]) {
      const escape = event('Escape');
      expect(searchKey(escape, 'quick', query)).toBe('dismiss');
      expect(searchKey(escape, 'sidebar', query)).toBe(query ? 'clear' : 'dismiss');
      if (query) expect(searchKey(escape, 'sidebar', '')).toBe('dismiss');
      for (const key of [
        'ArrowDown',
        'ArrowUp',
        'Escape',
        'Enter',
        'Home',
        'End',
        'ArrowLeft',
        'ArrowRight',
      ]) {
        for (let mask = 1; mask < 64; mask++) {
          const press = event(key, mask);
          expect(menuKey(press)).toBeUndefined();
          expect(searchKey(press, 'sidebar', query)).toBeUndefined();
          expect(searchKey(press, 'quick', query)).toBeUndefined();
        }
      }
    }
  });

  it('walks each department and submenu once per keyboard cycle without crossing groups', () => {
    for (let count = 0; count <= 26; count++) {
      const order = Array.from({ length: count }, (_, i) => i);
      const backwards = [...order].reverse();
      for (const [key, cycle] of [
        ['ArrowDown', order],
        ['ArrowUp', backwards],
      ] as const) {
        let index = -1;
        if (!count) expect(menuIndex(key, index, count)).toBeUndefined();
        for (const target of [...cycle, ...cycle]) {
          index = menuIndex(key, index, count)!;
          expect(index).toBe(target);
          expect(menuIndex('Home', index, count)).toBe(order.at(0));
          expect(menuIndex('End', index, count)).toBe(order.at(-1));
          for (const reserved of ['Tab', 'Enter', 'Escape', 'ArrowLeft', 'ArrowRight'])
            expect(menuIndex(reserved, index, count)).toBeUndefined();
        }
      }
      for (const key of ['Home', 'End']) expect(menuIndex(key, -1, count)).toBeUndefined();
    }
  });

  it('mirrors horizontal department selection and keeps vertical arrows for the open list', () => {
    for (let count = 1; count <= 6; count++) {
      const order = Array.from({ length: count }, (_, i) => i);
      for (const rtl of flags) {
        const visual = rtl ? [...order].reverse() : order;
        for (const index of order) {
          const at = visual.indexOf(index) + count;
          const cycle = [...visual, ...visual, ...visual];
          expect(departmentIndex('ArrowLeft', index, count, rtl)).toBe(cycle[at - 1]);
          expect(departmentIndex('ArrowRight', index, count, rtl)).toBe(cycle[at + 1]);
          expect(departmentIndex('Home', index, count, rtl)).toBe(order.at(0));
          expect(departmentIndex('End', index, count, rtl)).toBe(order.at(-1));
          for (const key of ['Tab', 'Enter', 'Escape', 'ArrowUp', 'ArrowDown'])
            expect(departmentIndex(key, index, count, rtl)).toBeUndefined();
        }
      }
    }
  });

  it('keeps the drawer and department open across transient focus transfers only', () => {
    // Opaque node identities suffice: the browser provides membership and
    // the owner document. No dispatch or user interface is simulated here.
    const body = {} as HTMLElement;
    const documentElement = {} as HTMLElement;
    const item = {} as HTMLElement;
    const outside = {} as HTMLElement;
    const region = {
      ownerDocument: { body, documentElement } as Document,
      contains: (node: Node | null) => node === item,
    };
    for (const first of [body, documentElement, null])
      for (const second of [body, documentElement, item, null]) {
        for (const release of [[], [first], [first, second]]) {
          for (const target of [item, ...release, item]) {
            expect(outsideMenu(region, target, 'focusin')).toBe(false);
            expect(outsideMenu(region, target, 'blur')).toBe(false);
          }
          expect(outsideMenu(region, outside, 'focusin')).toBe(true);
          for (const target of [body, documentElement, item, outside])
            expect(outsideMenu(region, target, 'pointerdown')).toBe(target !== item);
        }
      }
  });

  it('keeps BOM choices reachable at every tested flyout fit boundary and reading direction', () => {
    // Construct rectangles independently for each proposed side, then
    // discard any that would extend beyond the usable desktop.
    const deltas = [-1, -0.25, 0, 0.25, 1];
    for (const width of [320, 519, 520, 521, 860, 1099, 1100, 1366, 1600]) {
      const viewport = { width, height: 540 };
      for (const menuWidth of [176, 201.25, 320]) {
        const flyout = { width: menuWidth, height: 92.5 };
        const leftEdges = [
          0,
          width - 170,
          ...deltas.flatMap((d) => [menuWidth + d, width - 170 - menuWidth + d]),
        ];
        for (const left of leftEdges.filter((x) => x >= 0 && x + 170 <= width)) {
          for (const bottom of [531.75, 532, 532.25])
            for (const scrolling of flags)
              for (const rtl of flags) {
                const anchor = { left, right: left + 170, top: bottom - flyout.height };
                const choices = [
                  { name: 'right', start: anchor.right, end: anchor.right + flyout.width },
                  { name: 'left', start: anchor.left - flyout.width, end: anchor.left },
                ];
                if (rtl) choices.reverse();
                const fit = choices.find(
                  (rect) =>
                    width > 520 &&
                    !scrolling &&
                    bottom <= 532 &&
                    rect.start >= 0 &&
                    rect.end <= width,
                );
                const side = flyoutSide(viewport, anchor, flyout, rtl, scrolling);
                if (side !== (fit?.name ?? 'inline'))
                  expect(side, JSON.stringify({ viewport, anchor, flyout, rtl, scrolling })).toBe(
                    fit?.name ?? 'inline',
                  );
              }
        }
      }
    }
  });
});

it('moves catalog focus over each row in reading order without consuming other shortcuts', () => {
  for (let count = 1; count <= 30; count++) {
    for (let columns = 1; columns <= Math.min(count, 6); columns++) {
      const order = Array.from({ length: count }, (_, i) => i);
      const rows = Array.from({ length: Math.ceil(count / columns) }, (_, i) =>
        order.slice(i * columns, i * columns + columns),
      );
      for (const rtl of flags) {
        for (const [r, row] of rows.entries()) {
          const visual = rtl ? [...row].reverse() : row;
          for (const index of row) {
            const at = visual.indexOf(index);
            const prev = rows[r - 1]?.at(-1) ?? 0;
            const next = rows[r + 1]?.[0] ?? count - 1;
            const column = row.indexOf(index);
            expect(libraryIndex('ArrowLeft', index, count, columns, rtl)).toBe(
              visual[at - 1] ?? (rtl ? next : prev),
            );
            expect(libraryIndex('ArrowRight', index, count, columns, rtl)).toBe(
              visual[at + 1] ?? (rtl ? prev : next),
            );
            expect(libraryIndex('ArrowUp', index, count, columns, rtl)).toBe(
              rows[r - 1]?.[column] ?? 0,
            );
            expect(libraryIndex('ArrowDown', index, count, columns, rtl)).toBe(
              rows[r + 1]?.[column] ?? count - 1,
            );
            expect(libraryIndex('Home', index, count, columns, rtl)).toBe(0);
            expect(libraryIndex('End', index, count, columns, rtl)).toBe(count - 1);
          }
        }
      }
    }
  }
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
    for (let mask = 1; mask < 64; mask++)
      expect(libraryIndex(menuKey(event(key, mask)), 1, 3, 3, false)).toBeUndefined();
    expect(libraryIndex(key, -1, 3, 3, false)).toBeUndefined();
    expect(libraryIndex(key, 0, 0, 1, false)).toBeUndefined();
  }
});
