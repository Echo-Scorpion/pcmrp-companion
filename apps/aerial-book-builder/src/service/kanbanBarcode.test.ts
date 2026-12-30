import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { bulkCards, cardProblem } from './kanbanCards';
import { kanbanWorkbook } from './kanbanExcel';
import type { Card, KanbanDesign, ReleasedCard } from './kanbanClient';
import { cardDifferences } from './kanbanFields';
import { printProblem, type SheetOptions } from './kanbanPaper';
import { KanbanSheets } from './KanbanSheets';

const base: Card = {
  card_id: 'DEMO-02',
  part_number: '001',
  area: 'Shop',
  bin: '1',
  second_bin: '2',
  stock_unit: 'EA',
  trigger: '1',
  refill: '2',
  source_kind: 'make',
  source: 'Assembly',
};
const pattern = 'BaAbAdAaAcBcAcAaBcBcCaAaB';
const grid = ['111', '101', '111'];
function page(design: KanbanDesign, barcode: string | null = pattern): SheetOptions {
  const row: ReleasedCard = {
    card: { ...base, design },
    version: '3',
    grid,
    barcode_pattern: barcode,
    changed_at: '2026-12-25',
    refill: null,
    event_at: null,
    needs_label: true,
  };
  return { rows: [row], template: 'bin', size: 'standard' };
}
const html = (options: SheetOptions) => renderToStaticMarkup(createElement(KanbanSheets, options));

it('draws code 128 with correct module widths and quiet zones on both opted-in bins, preserving the refill QR', () => {
  const options = page({ code128: 'A', barcode_on_bins: true });
  expect(printProblem(options)).toBe('');
  const out = html(options);
  expect(out.match(/aria-label="Code 128 A"/g)).toHaveLength(2);
  expect(out.match(/viewBox="0 0 70 25"/g)).toHaveLength(2);
  expect(out).toContain('M12 0h2v25h-2zM15 0h1v25h-1z');
  expect(out.match(/class="lean-qr"/g)).toHaveLength(2);
  expect(out).not.toContain('Code 39');
  expect(html({ ...options, template: 'first', size: 'credit' })).toContain('Code 128 A');
  expect(html({ ...options, template: 'back' })).toContain('Code 128 A');
  expect(html(page({ code128: 'A' }))).not.toContain('Code 128 A');
  expect(html(page({ barcode: 'W25' }, 'bSb'))).not.toContain('Code 39 W25');
  expect(html(page({ barcode: 'W25', barcode_on_bins: true }, 'bSb'))).toContain('Code 39 W25');
});

it('requires an intact released pattern before printing a code 128 barcode', () => {
  for (const missing of [null, 'bSb', 'BaAbAdAaA']) {
    expect(printProblem(page({ code128: 'A', barcode_on_bins: true }, missing))).toContain(
      'DEMO-02',
    );
  }
});

it('round-trips mixed case Code 128 and its bin placement without breaking short Code 39 sheets', () => {
  const { rows } = page({ code128: ' Brkt#05 ', barcode_on_bins: true });
  const sheet = kanbanWorkbook(rows).sheets[0];
  const text = [sheet.columns, sheet.rows[0]].map((row) => row.join('\t')).join('\n');
  const parsed = bulkCards(text);
  expect(parsed.issues).toEqual([]);
  expect(parsed.rows[0].card.design).toMatchObject({ code128: ' Brkt#05 ', barcode_on_bins: true });
  expect(bulkCards(text.replace('Yes', 'sometimes')).issues).toHaveLength(1);
  const legacy = [...sheet.rows[0].slice(0, 19), 'LEG-45'].join('\t');
  expect(bulkCards(legacy).rows[0].card.design?.barcode).toBe('LEG-45');
});

it('records the change of format, value and bin placement and validates code 128 separately from legacy codes', () => {
  const old = { ...base, design: { barcode: 'ABC' } };
  const next = { ...base, design: { code128: 'aBc#01', barcode_on_bins: true } };
  expect(cardProblem(next)).toBeNull();
  expect(cardDifferences(old, next).fields).toEqual(
    expect.arrayContaining(['Code 39', 'Code 128', 'Print barcode on bin labels']),
  );
  for (const design of [
    { code128: 'A', barcode: 'B' },
    { code128: 'a\tb' },
    { code128: 'AB\n' },
    { code128: '🌤' },
    { code128: '  ' },
    { code128: 'x'.repeat(21) },
    { barcode_on_bins: true },
  ]) {
    expect(cardProblem({ ...base, design })).toBeTruthy();
  }
});
