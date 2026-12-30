import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { ReleasedCard, Signal } from './kanbanClient';
import { uiText, UiLanguageContext } from './interfaceLanguage';
import { orderGap, placementPreview, refillProgress } from './kanbanProgress';
import { KanbanPlacement, PlacementBalance } from './KanbanPlacement';
import { supplierDraft } from './kanbanCards';
import { kanbanWorkbook } from './kanbanExcel';
import { LineFacts } from './KanbanSupply';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const request: Signal = {
  event: '2',
  request: '1',
  state: 'reordered',
  reference: 'PO 27',
  expected_date: null,
  reason: null,
};
const placed: Signal = {
  ...request,
  event: '3',
  requested_quantity: '20',
  stock_unit: 'EA',
  placed_quantity: '12',
  placed_total: '12',
  remaining_quantity: '8',
};
const row: ReleasedCard = {
  version: '3',
  changed_at: '2026-12-25',
  event_at: null,
  grid: [],
  needs_label: false,
  refill: placed,
  card: {
    card_id: 'PAIR-7',
    part_number: 'CLIP-25',
    area: 'Stores',
    bin: 'B3',
    second_bin: 'B4',
    stock_unit: 'EA',
    trigger: '5',
    refill: '20',
    source_kind: 'buy',
    source: 'Sample',
    order_quantity: '2',
    order_unit: 'BOX',
  },
};

it('reads previous open requests, then uses only the placement ledger for the bin balance', () => {
  expect(refillProgress(row.card, request)).toMatchObject({
    placed: '0',
    remaining: '20',
    partial: false,
  });
  expect(refillProgress(row.card, placed)).toMatchObject({
    placed: '12',
    remaining: '8',
    partial: true,
  });
  for (const change of [
    { stock_unit: 'BOX' },
    { requested_quantity: '19' },
    { placed_total: null },
    { placed_quantity: '15' },
    { remaining_quantity: '7' },
    { remaining_quantity: '0' },
  ])
    expect(refillProgress(row.card, { ...placed, ...change })).toBeNull();
});

it('compares quantities exactly, even with small decimal differences on a purchase line', () => {
  const progress = refillProgress(row.card, placed)!;
  for (const input of [
    '',
    '  ',
    '0',
    '0.000',
    '-1',
    '+1',
    '1e1',
    '.1',
    '8.001',
    '0.0001',
    '08',
    '2 EA',
  ])
    expect(placementPreview(progress, input).ok).toBe(false);
  expect(placementPreview(progress, ' 7.999 ')).toMatchObject({
    ok: true,
    quantity: '7.999',
    remaining: '0.001',
  });
  expect(placementPreview(progress, '8.000')).toMatchObject({ ok: true, remaining: '0' });
  expect(orderGap('8', '7.999999')).toBe('0.000001');
  expect(orderGap('8', '10')).toBe('0');
  expect(orderGap('8', 'not known')).toBeNull();
  expect(orderGap('999999999.999', '0.000001')).toBe('999999999.998999');
});

it('localizes placement guidance and validation without changing the exact stock balance', () => {
  const progress = refillProgress(row.card, placed)!;
  const t = uiText('es');
  expect(placementPreview(progress, '0', t)).toEqual({
    ok: false,
    message: 'Escriba una cantidad positiva con hasta 3 decimales.',
  });
  expect(placementPreview(progress, '8.001', t)).toEqual({
    ok: false,
    message: 'Solo faltan 8 EA. Verifique la cantidad.',
  });
  expect(placementPreview(progress, '7.999', t)).toEqual(placementPreview(progress, '7.999'));
  const html = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(PlacementBalance, { progress }),
    ),
  );
  expect(html).toContain('Faltan 8 EA');
  expect(html).toContain('Colocación de 12 de 20 EA');
});

it('shows the operator the amount left and an explicit all-placed shortcut without opening another menu', () => {
  const progress = refillProgress(row.card, placed)!;
  const html = renderToStaticMarkup(createElement(PlacementBalance, { progress }));
  expect(html).toContain('12 of 20 EA placed');
  expect(html).toContain('8 EA still needed');
  const controls = renderToStaticMarkup(
    createElement(KanbanPlacement, { progress, blocked: false, place: vi.fn() }),
  );
  expect(controls).toContain('Amount placed now (EA)');
  expect(controls).toContain('Record placement');
  expect(controls).toContain('Confirm bin refilled');
  expect(controls).not.toContain('<details');
});

it('distinguishes the balance saved at link time from a live line and skips a comparison when the units differ', () => {
  const line = {
    order_id: '1',
    line_id: '1',
    revision: '3',
    po_number: 'PO-27',
    line_number: 1,
    supplier: 'Vendor',
    stock_unit: 'EA',
    open_quantity: '6',
    expected_date: null,
    split: false,
  };
  const facts = (unit: string, saved = false) =>
    renderToStaticMarkup(createElement(LineFacts, { line, unit, quantity: '8', saved }));
  expect(facts('EA')).toContain('8 EA needed · 2 EA short on this line');
  expect(facts('EA', true)).toContain('open at link time');
  expect(facts('EA', true)).not.toContain('short on this line');
  expect(
    renderToStaticMarkup(
      createElement(LineFacts, {
        line: { ...line, open_quantity: '20' },
        unit: 'EA',
        quantity: '8',
        saved: true,
      }),
    ),
  ).not.toContain('Enough');
  expect(facts('BOX')).not.toContain('short on this line');
});

it('keeps the approved pack size and the current stock shortfall separate in inquiries and Excel', () => {
  expect(supplierDraft(row)).toContain('8 EA of CLIP-25');
  expect(supplierDraft(row)).not.toContain('2 BOX');
  const cancelled = {
    ...row,
    refill: {
      ...placed,
      state: 'cancelled' as const,
      placed_quantity: null,
      reason: 'No longer needed',
    },
  };
  const [cards, status] = kanbanWorkbook([row, cancelled]).sheets;
  expect(cards.rows[0][cards.columns.indexOf('Refill')]).toBe(20);
  expect(status.rows[0].slice(-4)).toEqual([20, 12, 8, 12]);
  expect(status.rows[1].slice(-4)).toEqual([20, 12, null, null]);
});
