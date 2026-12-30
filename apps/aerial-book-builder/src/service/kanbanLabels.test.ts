import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Card, ReleasedCard } from './kanbanClient';
import { headings, patchCard, cardProblem, bulkCards } from './kanbanCards';
import { kanbanWorkbook } from './kanbanExcel';
import { localeCodes } from '../localization/locales';
import { uiText, UiLanguageContext } from './interfaceLanguage';
import { cardDifferences } from './kanbanFields';
import { changeCaption, placementReady, purchaseUnitNeeded } from './kanbanLabels';
import { KanbanSheets } from './KanbanSheets';

const card: Card = {
  card_id: 'BIN-1',
  part_number: '007',
  area: 'Stores',
  bin: 'A',
  second_bin: 'B',
  source_kind: 'buy',
  source: 'North',
  stock_unit: 'EA',
  trigger: '2',
  refill: '12',
  description: 'Nut',
  lead_days: 0,
  order_quantity: '2',
  order_unit: 'BOX',
  design: {
    item_code: 'N-7',
    template: 'write_on',
    headings: {
      ...headings,
      part: 'Stock no.',
      description: 'Component',
      location: 'Shelf',
      lead: 'Days to supply',
      item: 'Vendor part',
      price: 'Unit price',
      freight: 'Carriage',
      ordered: 'Ordered',
      order_number: 'Order ref.',
      delivery: 'Due by',
    },
  },
  supplier: { price: '1.25', currency: 'USD', carriage: '2.75', email: 'buyer@example.invalid' },
};
const row: ReleasedCard = {
  card,
  version: '3',
  changed_at: '2026-11-02',
  event_at: null,
  needs_label: true,
  grid: ['1'],
  refill: null,
  first_bin_status: 'placed',
  second_bin_status: 'printed',
  print_status: 'printed',
};

it('keeps the same released Kanban ticket under every combination of print and workstation languages', () => {
  for (const print_language of localeCodes) {
    const ticket = createElement(KanbanSheets, {
      rows: [{ ...row, card: { ...card, design: { ...card.design, print_language } } }],
      size: 'a4',
      template: 'both',
    });
    const reference = renderToStaticMarkup(ticket);
    expect(reference).toContain('KB/BIN-1/3');
    expect(reference).toContain('class="lean-qr"');
    for (const value of localeCodes) {
      const view = createElement(UiLanguageContext.Provider, { value }, ticket);
      expect(renderToStaticMarkup(view), print_language + ' in ' + value).toEqual(reference);
    }
  }
});

it('binds translated paper to each saved card while preserving typed labels, leading zeros and scan targets', () => {
  for (const language of localeCodes) {
    const edited: Card = {
      ...card,
      design: {
        ...card.design,
        print_language: language,
        custom_field_1: 'JIG-193',
        custom_field_2: '0012',
        header_color: '#CDEFBC',
        header_text_color: 'black',
        headings: { ...card.design!.headings!, custom_1: 'Fixture', custom_2: 'Lot' },
      },
    };
    expect(cardProblem(edited)).toBeNull();
    const result = renderToStaticMarkup(
      createElement(KanbanSheets, {
        rows: [{ ...row, card: edited }],
        size: 'a4',
        template: 'both',
      }),
    );
    for (const token of [
      'JIG-193',
      '0012',
      'Fixture',
      'Lot',
      'Stock no.',
      'KB/BIN-1/3',
      'background-color:#CDEFBC',
      'color:black',
      uiText(language)('Pull card'),
      uiText(language)('When this many remain'),
      uiText(language)('Refill'),
    ])
      expect(result, language).toContain(token);
    expect(result).toContain('lang="' + language + '"');
    expect(result).toContain('dir="' + (language === 'ar' ? 'rtl' : 'ltr') + '"');
    const sheet = kanbanWorkbook([{ ...row, card: edited }]).sheets[0];
    expect(bulkCards(sheet.rows[0].join('\t')).rows[0].card.design).toMatchObject({
      custom_field_1: 'JIG-193',
      custom_field_2: '0012',
      print_language: language,
      header_color: '#CDEFBC',
      header_text_color: 'black',
    });
    expect(cardDifferences(card, edited).fields).toEqual(
      expect.arrayContaining([
        'Print language',
        'Header color',
        'Header text color',
        'Custom field 1',
        'Custom field 2',
        'Custom field 1 label',
        'Custom field 2 label',
      ]),
    );
  }
});

it('prevents low contrast, malformed colors and overflow and picks contrasting automatic ink', () => {
  for (const design of [
    { header_color: '#777777', header_text_color: 'white' as const },
    { header_color: '#000', header_text_color: 'black' as const },
    { header_text_color: 'white' as const },
    { custom_field_1: 'x'.repeat(26) },
    { custom_field_2: 'A\nB' },
  ]) {
    expect(cardProblem({ ...card, design })).toBeTruthy();
  }
  for (const [color, ink] of [
    ['#767676', 'black'],
    ['#777777', 'black'],
    ['#004840', 'white'],
  ]) {
    const edited = { ...card, design: { header_color: color } };
    const proof = renderToStaticMarkup(
      createElement(KanbanSheets, {
        rows: [{ ...row, card: edited }],
        size: 'a4',
        template: 'pull',
      }),
    );
    expect(proof).toContain('color:' + ink);
  }
});

it('prints the actual user headings and leaves buyer details off bin labels and addresses off paper', () => {
  function print(template: 'pull' | 'bin' | 'back') {
    return renderToStaticMarkup(createElement(KanbanSheets, { rows: [row], size: 'a4', template }));
  }
  const pull = print('pull');
  for (const text of [
    'Stock no.',
    'Component',
    'Shelf',
    'Days to supply',
    'Vendor part',
    'Unit price',
    'Carriage',
    'Ordered',
    'Order ref.',
    'Due by',
    '007',
    '1.25',
    '2.75',
  ])
    expect(pull).toContain(text);
  expect(pull).not.toContain('example.invalid');
  expect(print('bin')).not.toMatch(/Unit price|Carriage|Order ref\.|example.invalid/);
  expect(print('back')).toContain('Order ref.');
  const custom = changeCaption(headings, 'description', 'Component');
  expect(changeCaption(custom, 'description', '')).toEqual(headings);
  expect(cardDifferences(card, patchCard(card, { headings })).fields).toContain(
    'Description label',
  );
});

it('limits placement to the printed bin and never treats a pull card or back as a bin', () => {
  expect(placementReady([row], 'second')).toBe(true);
  expect(placementReady([row], 'first')).toBe(false);
  expect(placementReady([row], 'pull')).toBe(false);
  expect(placementReady([row], 'back')).toBe(false);
  expect(placementReady([row], 'both')).toBe(true);
  const due: ReleasedCard = { ...row, second_bin_status: 'due' };
  expect(placementReady([row, due], 'second')).toBe(false);
  expect(placementReady([due], 'both')).toBe(false);
  expect(
    placementReady(
      [{ ...row, first_bin_status: undefined, second_bin_status: undefined }],
      'second',
    ),
  ).toBe(false);
  expect(
    placementReady([{ ...row, first_bin_status: undefined, second_bin_status: undefined }], 'both'),
  ).toBe(true);
  expect(placementReady([], 'first')).toBe(false);
});

it('requires an explicit shared purchase unit for mixed quantities and allows deliberate unpairing', () => {
  const pair = { ...row, card: { ...card, order_unit: 'PAIR' } };
  expect(purchaseUnitNeeded([row, pair], { order_quantity: '3' })).toBe(true);
  expect(purchaseUnitNeeded([row, pair], { order_quantity: '3', order_unit: 'CASE' })).toBe(false);
  expect(purchaseUnitNeeded([row, pair], { source: 'Supplier' })).toBe(false);
  expect(patchCard(card, { clear_second_bin: true })).toMatchObject({ bin: 'A', second_bin: null });
  expect(patchCard(card, { clear_second_bin: true })).not.toHaveProperty('clear_second_bin');
  expect(patchCard(card, { bin: 'X', second_bin: 'Y' })).toMatchObject({
    bin: 'X',
    second_bin: 'Y',
  });
});
