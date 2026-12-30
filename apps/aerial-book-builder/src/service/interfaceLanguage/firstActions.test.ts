import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { localeCodes } from '../../localization/locales';
import { InventoryFilters } from '../../components/InventoryFilters';
import { BookSelectedNumbers, BookSelectionGuide } from '../BookSelectionPanel';
import { UiLanguageContext, uiText, type UiKey } from './index';

const messages = [
  'Discard unsaved order edits?',
  'Keep these edits',
  'Your last saved draft will remain available.',
  'Discard unsaved edits',
  'No parts match your filters',
  'Try a shorter part number or search term, or clear all filters.',
  'Edit search and filters',
  'Check an order to preview all its units. Search by customer, part or order number.',
  'Search for an aerial by number or description. Check the units you need, then choose Done.',
  'Find an order',
  'Find an aerial',
  'Paste numbers',
  'Shift-click to select a range. Review the parts and warnings before you build a PDF or print.',
  'Find a selected order',
  'Find a selected aerial',
  'No match in this selection.',
  'Orders in this Book',
  'Aerials in this Book',
  'Remove {number} from this Book',
  '{count} selected',
  'No matching pages. Try fewer words or look for instructions in Help.',
  'Uncheck the supplier for this part to split it.',
  'Split between suppliers',
  'Split award for {part}',
  'Clear selection',
  'Clear filters',
  'Keep editing',
] as const satisfies readonly UiKey[];

it('covers whole recovery messages for each language without losing placeholders', () => {
  const markers = (value: string) => (value.match(/\{\w+\}|\bPDF\b/g) ?? []).sort();
  expect(localeCodes).toHaveLength(21);
  for (const code of localeCodes) {
    const t = uiText(code);
    const missing = messages.filter((key) => code !== 'en' && t(key) === key);
    expect(missing, code).toEqual([]);
    for (const key of messages) {
      expect(t(key).trim().length).toBeGreaterThan(0);
      expect(markers(t(key)), code + ' ' + key).toEqual(markers(key));
    }
    expect(t('Keep editing')).not.toBe(t('Discard unsaved edits'));
    expect(t('Clear filters')).not.toBe(t('Clear selection'));
  }
});

it('keeps the correct Book actions, disabled state and count in every interface language', () => {
  const noop = () => {};
  for (const code of localeCodes) {
    const t = uiText(code);
    for (const sales of [true, false]) {
      const numbers = ['001-02', 'B-31'];
      const html = renderToStaticMarkup(
        createElement(
          UiLanguageContext.Provider,
          { value: code },
          createElement(BookSelectionGuide, { sales, disabled: true, find: noop, enter: noop }),
          createElement(BookSelectedNumbers, {
            numbers,
            sales,
            disabled: false,
            clearDisabled: false,
            clear: noop,
            remove: noop,
          }),
        ),
      );
      const text = html
        .replaceAll('&#x27;', "'")
        .replaceAll('&amp;', '&')
        .replaceAll('&quot;', '"');
      for (const label of [
        t(sales ? 'Find an order' : 'Find an aerial'),
        t(sales ? 'Find a selected order' : 'Find a selected aerial'),
        t('Paste numbers'),
        t('{count} selected').replace('{count}', '2'),
        t('Clear selection'),
      ])
        expect(text, code).toContain(label);
      expect(html.match(/<button[^>]*disabled/g) ?? []).toHaveLength(2);
      expect(numbers).toEqual(['001-02', 'B-31']);
    }
  }
});

it('keeps filter values literal and gives each visible Inventory action the right language', () => {
  const noop = () => {};
  const literal = 'S/O 123 {field}';
  for (const code of localeCodes) {
    const t = uiText(code);
    for (const advanced of [true, false]) {
      const fields = new Set(['B', 'C']);
      const raw = renderToStaticMarkup(
        createElement(
          UiLanguageContext.Provider,
          { value: code },
          createElement(InventoryFilters, {
            searchText: literal,
            debouncedSearch: literal,
            typeFilter: 'CNC PLASMA',
            uniqueTypes: ['CNC PLASMA', 'In Stock'],
            onSearchChange: noop,
            onTypeFilterChange: noop,
            quickFilter: 'in_stock',
            onQuickFilterChange: noop,
            columnFilters: { partno: fields },
            onColumnFilterClear: noop,
            onClearAll: noop,
            onAdvancedSearch: advanced ? noop : undefined,
          }),
        ),
      );
      const text = raw.replaceAll('&#x27;', "'").replaceAll('&amp;', '&').replaceAll('&quot;', '"');
      for (const key of [
        'Search inventory',
        'Clear inventory search',
        'Clear stock filter',
        'Clear part type filter',
        'Out of Stock',
        'In Stock',
        'Obsolete',
        'Stock filter',
        'Clear all',
      ] as const) {
        expect(text, code + ' ' + key).toContain(t(key));
      }
      const placeholder = t(
        advanced
          ? 'Part number or description, like bracket'
          : 'Part number, description, or *UPR* & *CIS*',
      );
      expect(text).toContain(placeholder);
      if (advanced) expect(text).toContain(t('Advanced search'));
      else expect(placeholder).toContain('*UPR* & *CIS*');
      expect(text).toContain(t('{count} values').replace('{count}', '2'));
      expect(text).toContain('value="In Stock">In Stock</option>');
      expect(text).toContain('CNC PLASMA');
      expect(text).toContain(literal);
      expect(fields.size).toBe(2);
      if (code !== 'en') expect(t('Search inventory'), code).not.toBe('Search inventory');
    }
  }
});

it('keeps retrying a screen distinct from resending work in every interface language', () => {
  const labels = [
    'This screen couldn’t load',
    'Try opening it again or use the menu to switch screens. You may need to re-enter unsaved changes.',
    'If you just sent an update, check its status before sending it again.',
  ] as const satisfies readonly UiKey[];
  for (const code of localeCodes) {
    const t = uiText(code);
    const messages = labels.map((label) => t(label).trim());
    expect(new Set([...messages, t('Try again')]).size, code).toBe(4);
    for (const [index, value] of messages.entries()) {
      expect(value, code).toBeTruthy();
      if (code !== 'en') expect(value, code).not.toBe(labels[index]);
    }
  }
});

it('keeps the employee ID, image limits and review steps in all photo import languages', () => {
  const labels = [
    'Describe the photo for {id} in 1 to 96 characters.',
    'File {number} must be a PNG or JPEG named with an employee ID, like E-18.jpg.',
    'Choose a nonempty PNG or JPEG up to 10 MB for {id}. Check the file type and extension.',
    'Cannot read the photo for {id}. Choose a smaller, single PNG or JPEG up to 25 megapixels and 16,384 pixels per side.',
    'Choose up to 100 employee photos at a time.',
    'No matching employee ID {id}. Rename the file to match an ID in the preview.',
    'Choose only one photo for {id}. Remove the duplicate and try again.',
    'Remove the current photo for {id} before choosing a replacement.',
    'Photos are optional. Match each file to an employee ID. For {id}, choose {file}. Keep any leading zeros.',
    'Choose PNG or JPEG files up to 10 MB each. The list and resized photos must fit in 256 KB together. Editing the list clears every photo match.',
    'Choose employee photos',
    'Remove all photos',
    'Rows with photos · {matched} of {total}',
    'No photos from this selection were added.',
    'Discard rejected files',
    'Skip {id} in this import',
    'Describe photo for {id}',
    'Remove photo for {id}',
    'No photo',
    'Save 1 record',
    '1 training record added. Link a sign-in to assign courses.',
  ] as const satisfies readonly UiKey[];
  const parts = (text: string) =>
    (
      text.replaceAll('16,384', '16384').match(/\{\w+\}|\d+|PNG|JPEG|KB|MB|E-18\.jpg/g) ?? []
    ).sort();
  for (const code of localeCodes) {
    const t = uiText(code);
    for (const label of labels) {
      const value = t(label);
      if (code !== 'en') expect(value, code).not.toBe(label);
      expect(parts(value), code + ' ' + label).toEqual(parts(label));
    }
    expect(t('Remove all photos'), code).not.toEqual(t('Discard rejected files'));
  }
});

it('keeps password limits, access scope and separate actions clear in every visitor dialog', () => {
  const limits = 'Visitor password · 15 to 128 characters';
  const permissions = [
    'I approve sharing the list of posted guides in this folder and its subfolders without employee sign-in.',
    'I approve visitor access to the current and future approved steps, pictures, clips and available PDFs without employee sign-in.',
    'Anyone who gets the link and can reach the site will have access.',
    'Block these links and any printed visitor codes now.',
    'Confirm sharing',
    'Revoke links now',
  ] as const satisfies readonly UiKey[];
  for (const code of localeCodes) {
    const t = uiText(code);
    expect(t(limits).match(/\d+/g), code).toEqual(['15', '128']);
    const controls = permissions.map((label) => t(label).trim());
    expect(new Set(controls).size, code).toBe(controls.length);
    for (const [index, label] of permissions.entries()) {
      expect(controls[index], code).toBeTruthy();
      if (code !== 'en') expect(controls[index], code).not.toBe(label);
    }
    expect(t('Password required'), code).not.toBe(t('Anyone with this link'));
    expect(t('Step by step'), code).not.toBe(t('Live PDF'));
    expect(t('Live PDF'), code).toContain('PDF');
    expect(t('QR code'), code).toContain('QR');
  }
});
