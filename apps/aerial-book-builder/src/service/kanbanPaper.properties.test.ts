import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { cardCode, parseCardScan } from './kanbanCards';
import type { KanbanLayout, KanbanTarget, ReleasedCard } from './kanbanClient';
import { placementReady } from './kanbanLabels';
import { capacity, printLabels, printProblem, type SheetOptions } from './kanbanPaper';
import { KanbanSheets } from './KanbanSheets';

const grid = ['111', '101', '111'];
const base: ReleasedCard = {
  version: '2',
  card: {
    card_id: 'BIN-4',
    part_number: '007',
    area: 'Assembly',
    bin: 'L',
    second_bin: 'R',
    source: 'Shop',
    source_kind: 'buy',
    trigger: '2',
    refill: '10',
    stock_unit: 'EA',
    procedure_id: 'WI-1',
    second_procedure_id: 'WI-2',
    design: { qr_target: 'supplier' },
    supplier: {
      email: 'first@example.invalid',
      bcc: ['private@example.invalid'],
      second_email: { email: 'second@example.invalid' },
      price: '123.456',
      currency: 'USD',
    },
  },
  grid,
  procedure_grid: grid,
  second_procedure_grid: grid,
  supplier_grid: grid,
  second_supplier_grid: grid,
  refill: null,
  changed_at: '2026-12-25',
  event_at: null,
  needs_label: true,
};
const destinations = [
  ['refill', ''],
  ['procedure', '/SOP'],
  ['procedure2', '/SOP2'],
  ['supplier', '/SUPPLIER'],
  ['supplier2', '/SUPPLIER2'],
] as const;
const formats = ['credit', 'compact', 'standard', 'large', 'a6', 'a5', 'a4'] as const;
const templates: KanbanLayout[] = ['both', 'pull', 'first', 'second', 'bin', 'back'];
const html = (options: SheetOptions) => renderToStaticMarkup(createElement(KanbanSheets, options));

it('keeps scan destinations distinct across the legal ID alphabet and both revision boundaries', () => {
  for (const character of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-') {
    for (const id of ['A' + character, '1' + character.repeat(30)]) {
      for (const version of ['1', '9007199254740993', '9223372036854775807']) {
        for (const [target, suffix] of destinations) {
          const key = 'KB/' + id + '/' + version + suffix;
          expect(cardCode(id, version, target)).toBe(key);
          expect(parseCardScan(' ' + key.toLowerCase() + '\r')).toEqual({
            cardId: id,
            cardVersion: version,
            ...(suffix && { target }),
          });
          expect(parseCardScan(key + '/')).toBeNull();
          expect(parseCardScan(key.replace('/' + version, '/0' + version))).toBeNull();
        }
      }
    }
  }
});

it('does not turn a non-ASCII scan into a different existing card or action', () => {
  for (const value of ['ß', 'ı', 'ſ', 'ﬀ']) {
    for (const key of [value, 'KB/' + value + '/1', 'KB/BIN-4/1/' + value + 'OP'])
      expect(parseCardScan(key), key).toBeNull();
  }
});

it('prints each selected card and bin once per copy and never exposes recipients on any back', () => {
  const options: SheetOptions = { rows: [base], template: 'back', size: 'a6' };
  for (const [target, first] of destinations) {
    for (const [secondary, second] of destinations) {
      const run = { ...options, target, secondary };
      if (target === secondary) {
        expect(printProblem(run)).toContain('different');
        continue;
      }
      expect(printProblem(run)).toBe('');
      const page = html(run);
      expect(page).not.toMatch(/example\.invalid|123\.456|WI-[12]/);
      const keys = [first, second].map((suffix) => 'KB/BIN-4/2' + suffix);
      expect(Array.from(page.matchAll(/aria-label="(KB\/[^"]+)"/g), (m) => m[1])).toEqual(keys);
      expect(Array.from(page.matchAll(/>(KB\/[^<]+)</g), (m) => m[1])).toEqual(keys);
    }
  }
  for (const size of formats)
    for (const template of templates) {
      const labels: Record<KanbanLayout, (string | undefined)[]> = {
        both: [undefined, 'L', 'R'],
        bin: ['L', 'R'],
        first: ['L'],
        second: ['R'],
        pull: [undefined],
        back: [undefined],
      };
      const copies = capacity[size] + 1;
      const run = { ...options, size, template, copies };
      expect(printProblem(run)).toBe('');
      const pieces = printLabels(run);
      expect(pieces.map((p) => p.bin)).toEqual(Array(copies).fill(labels[template]).flat());
      expect(pieces.every(({ bin, target }) => target === (bin ? 'refill' : 'supplier'))).toBe(
        true,
      );
      const page = html(run);
      expect(page).not.toContain('example.invalid');
      expect(page.match(/class="kb-sheet"/g)).toHaveLength(
        Math.ceil(pieces.length / capacity[size]),
      );
      expect(page.match(/class="kb-ticket"/g)).toHaveLength(pieces.length);
    }
});

it('requires an intact released barcode exactly where the selected label actually draws it', () => {
  // Smallest valid card value in each symbology, from the service encoder.
  const codes = [
    [{ barcode: 'A' }, 'bSbsBsBsbiBsbsbSbsBibSbsBsBsb'],
    [{ code128: 'A' }, 'BaAbAdAaAcBcAcAaBcBcCaAaB'],
  ] as const;
  for (const [design, pattern] of codes) {
    for (const size of formats)
      for (const template of templates)
        for (const bins of [false, true]) {
          const row = {
            ...base,
            card: { ...base.card, design: { ...design, barcode_on_bins: bins } },
            barcode_pattern: pattern,
          };
          const options = { rows: [row], size, template };
          const visible = html(options).includes('class="kb-bars"');
          expect(printProblem(options)).toBe('');
          for (const broken of [
            null,
            'bSb',
            pattern.slice(1),
            pattern.slice(0, -1),
            pattern.replace('B', 'b'),
          ]) {
            const result = printProblem({
              ...options,
              rows: [{ ...row, barcode_pattern: broken }],
            });
            expect(!!result, [size, template, bins, broken].join('/')).toBe(visible);
          }
        }
  }
});

it('blocks a missing grid on any piece while ignoring unprinted actions', () => {
  const fields: Record<KanbanTarget, keyof ReleasedCard> = {
    refill: 'grid',
    procedure: 'procedure_grid',
    procedure2: 'second_procedure_grid',
    supplier: 'supplier_grid',
    supplier2: 'second_supplier_grid',
  };
  for (const [target] of destinations)
    for (const [absent] of destinations) {
      const missing = { ...base, card: { ...base.card, card_id: 'LAST' }, [fields[absent]]: [] };
      const run: SheetOptions = {
        rows: [base, missing],
        template: 'both',
        size: 'standard',
        target,
      };
      expect(printProblem(run).includes('LAST')).toBe(target === absent);
      expect(
        printProblem({
          ...run,
          template: 'back',
          secondary: target === 'refill' ? 'procedure' : 'refill',
        }).includes('LAST'),
      ).toBe(absent === target || absent === (target === 'refill' ? 'procedure' : 'refill'));
    }
});

it('offers placement only for printed obligations across every pair of two-bin cards', () => {
  const states = ['due', 'printed', 'placed'] as const;
  const pairs = states.flatMap((first) => states.map((second) => [first, second] as const));
  for (const left of pairs)
    for (const right of pairs)
      for (const template of templates) {
        const rows = [left, right].map(([first, second], i) => ({
          ...base,
          card: { ...base.card, card_id: 'B' + i },
          first_bin_status: first,
          second_bin_status: second,
        }));
        const positions: Record<KanbanLayout, number[]> = {
          both: [0, 1],
          bin: [0, 1],
          first: [0],
          second: [1],
          pull: [],
          back: [],
        };
        const scope = [left, right].flatMap((pair) =>
          positions[template].map((position) => pair[position]),
        );
        expect(placementReady(rows, template)).toBe(
          scope.includes('printed') && !scope.includes('due'),
        );
      }
});
