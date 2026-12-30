import { expect, it } from 'vitest';
import { sections } from './vaultDetail';
import { vaultRowTarget, vaultTabTarget } from './vaultKeys';

it('traverses every loaded Vault row and returns to search without wrapping or stealing text navigation', () => {
  for (const count of [...Array.from({ length: 33 }, (_, i) => i), 99, 100, 101, 250]) {
    const indices = Array.from({ length: count }, (_, index) => index);
    const path: (number | 'search')[] = ['search'];
    for (const i of indices) {
      const next = vaultRowTarget('ArrowDown', path[i], count);
      expect(next).toBe(i);
      path.push(next!);
      expect(vaultRowTarget('ArrowUp', i, count)).toBe(path[i]);
      expect(vaultRowTarget('Home', i, count)).toBe(indices[0]);
      expect(vaultRowTarget('End', i, count)).toBe(indices.at(-1));
      expect(vaultRowTarget('Escape', i, count)).toBe('search');
    }
    if (count) expect(vaultRowTarget('ArrowDown', count - 1, count)).toBe(count - 1);
    else expect(vaultRowTarget('ArrowDown', 'search', count)).toBeUndefined();
    for (const key of ['Home', 'End', 'ArrowUp', 'ArrowRight', 'Escape', 'Enter', 'Tab']) {
      expect(vaultRowTarget(key, 'search', count)).toBeUndefined();
      expect(vaultRowTarget(key, count, count)).toBeUndefined();
    }
  }
});

it('visits every Vault inspector tab once per keyboard cycle and reverses each move', () => {
  for (const tabs of [sections.file, sections.item, ['versions']]) {
    for (let start = 0; start < tabs.length; start++) {
      let current = start;
      const visited = new Set();
      for (let turn = 0; turn < tabs.length; turn++) {
        visited.add(tabs[current]);
        const next = vaultTabTarget('ArrowRight', current, tabs.length)!;
        expect(vaultTabTarget('ArrowLeft', next, tabs.length)).toBe(current);
        current = next;
      }
      expect(current).toBe(start);
      expect(visited).toEqual(new Set(tabs));
      expect(vaultTabTarget('Home', start, tabs.length)).toBe(0);
      expect(vaultTabTarget('End', start, tabs.length)).toBe(tabs.length - 1);
      for (const key of ['Tab', 'Escape', 'Enter', 'ArrowUp']) {
        expect(vaultTabTarget(key, start, tabs.length)).toBeUndefined();
      }
    }
  }
});

it('uses the visible neighbor for both directions without leaving a permission-limited tab list', () => {
  for (const tabs of [sections.file, sections.item, ['versions']]) {
    const logical = tabs.map((_, index) => index);
    for (const rtl of [false, true]) {
      const displayed = rtl ? [...logical].reverse() : logical;
      const size = displayed.length;
      for (const [position, index] of displayed.entries()) {
        expect(vaultTabTarget('ArrowRight', index, size, rtl)).toBe(
          displayed[(position + 1) % size],
        );
        expect(vaultTabTarget('ArrowLeft', index, size, rtl)).toBe(displayed.at(position - 1));
        expect(vaultTabTarget('Home', index, size, rtl)).toBe(0);
        expect(vaultTabTarget('End', index, size, rtl)).toBe(size - 1);
      }
      for (const invalid of [-1, size])
        expect(vaultTabTarget('ArrowRight', invalid, size, rtl)).toBeUndefined();
    }
  }
});
