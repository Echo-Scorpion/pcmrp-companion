import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryStorage } from '../pilot/testFixtures';
import { readPrintPreferences, savePrintPreferences } from './workstationPrintPreferences';

const first = 'demo-service';
beforeEach(() => {
  vi.stubGlobal('localStorage', new MemoryStorage());
  vi.stubGlobal('navigator', {
    locks: { request: (_key: string, callback: () => unknown) => callback() },
  });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps paper checks and finishing options independent, clearing only the deliberate alternative', async () => {
  const firstDraft = readPrintPreferences(first);
  await savePrintPreferences(first, firstDraft, {
    ...firstDraft,
    book: { printerName: 'Book queue', copies: 2, paper: 'Letter', staple: 'StapleTopLeft' },
    make: { printerName: 'Report queue', copies: 3, paper: 'A4', staple: 'StapleDualTop' },
  });
  const saved = readPrintPreferences(first);
  expect(saved.book.staple).toBe('StapleTopLeft');
  expect(saved.make.paper).toBe('A4');
  await savePrintPreferences(first, saved, {
    ...saved,
    book: { ...saved.book, staple: undefined },
  });
  const next = readPrintPreferences(first);
  expect(next.book).toEqual({ printerName: 'Book queue', copies: 2, paper: 'Letter' });
  expect(next.make).toEqual(saved.make);
  expect(next.work_order).toEqual(firstDraft.work_order);
  expect(readPrintPreferences('another')).toEqual(firstDraft);
});

it('ignores untrusted paper and staple fields and never adopts a legacy staple directive', () => {
  localStorage.setItem('print-settings', JSON.stringify({ staple: 'StapleTopLeft' }));
  localStorage.setItem(
    'pcmrp-service:v1:demo-service:print-preferences',
    JSON.stringify({
      book: { staple: 'StapleDualTop', paper: 'Private form' },
      make: { staple: 'unknown', paper: 1 },
    }),
  );
  for (const value of Object.values(readPrintPreferences(first)))
    expect(value).toEqual({ printerName: '', copies: 1 });
});

it('leaves fresh forms at one copy with no printer and no storage side effects', () => {
  const blank = { printerName: '', copies: 1 };
  expect(readPrintPreferences(first)).toEqual({ book: blank, make: blank, work_order: blank });
  expect(localStorage.length).toBe(0);
});

it('inherits legacy defaults and workflow overrides, including an explicit blank printer', () => {
  const previous = JSON.stringify({
    default: { printerName: 'Office', copies: 2, staple: true },
    overrides: { book: { copies: 4 }, work_order: { printerName: '' } },
  });
  localStorage.setItem('print-settings', previous);
  localStorage.setItem(
    'print-settings-make',
    JSON.stringify({ printerName: 'Discarded legacy queue' }),
  );
  expect(readPrintPreferences(first)).toEqual({
    book: { printerName: 'Office', copies: 4 },
    make: { printerName: 'Office', copies: 2 },
    work_order: { printerName: '', copies: 2 },
  });
  expect(localStorage.getItem('print-settings')).toBe(previous);
});

it('reads earlier flat and per-workflow formats with supported values only', () => {
  localStorage.setItem(
    'print-settings',
    JSON.stringify({ printerName: 'Shop', copies: 99, staple: true }),
  );
  localStorage.setItem('print-settings-book', JSON.stringify({ copies: 100, printerName: 7 }));
  localStorage.setItem('print-settings-make', JSON.stringify({ copies: 1, printerName: 'Office' }));
  localStorage.setItem('print-settings-work_order', '{');
  const prefs = readPrintPreferences(first);
  expect(prefs.book).toEqual({ printerName: 'Shop', copies: 99 });
  expect(prefs.make).toEqual({ printerName: 'Office', copies: 1 });
  expect(prefs.work_order).toEqual(prefs.book);
});

it('merges only edited fields between workstation windows and isolates service profiles', async () => {
  const initial = readPrintPreferences(first);
  await savePrintPreferences(first, initial, {
    ...initial,
    book: { printerName: 'Book queue', copies: 1 },
  });
  await savePrintPreferences(first, initial, {
    ...initial,
    book: { printerName: '', copies: 5 },
    make: { printerName: 'Report queue', copies: 2 },
  });
  expect(readPrintPreferences(first)).toEqual({
    book: { printerName: 'Book queue', copies: 5 },
    make: { printerName: 'Report queue', copies: 2 },
    work_order: { printerName: '', copies: 1 },
  });
  expect(readPrintPreferences('another')).toEqual(initial);
});

it('does not modify old platform settings, retained print intents or confirmations', async () => {
  const legacy = JSON.stringify({ default: { printerName: 'Old', staple: true }, overrides: {} });
  const retained = '{"copies":3,"direct_pdf_confirmed":true,"printer_name":"Original"}';
  localStorage.setItem('print-settings', legacy);
  localStorage.setItem('pcmrp-service:v1:demo-service:retained-job:book-print', retained);
  const before = readPrintPreferences(first);
  await savePrintPreferences(first, before, { ...before, book: { copies: 2, printerName: '' } });
  expect(localStorage.getItem('print-settings')).toBe(legacy);
  expect(localStorage.getItem('pcmrp-service:v1:demo-service:retained-job:book-print')).toBe(
    retained,
  );
  expect(localStorage.getItem('pcmrp-service:v1:demo-service:print-preferences')).not.toMatch(
    /direct_pdf_confirmed|staple/,
  );
});

it.each([0, -1, 2.5, 100, NaN])(
  'refuses invalid copy count %s without partially saving',
  async (copies) => {
    const before = readPrintPreferences(first);
    await expect(
      Promise.resolve().then(() =>
        savePrintPreferences(first, before, {
          ...before,
          make: { printerName: 'Office', copies },
        }),
      ),
    ).rejects.toThrow('Copies');
    expect(readPrintPreferences(first)).toEqual(before);
  },
);
