import { beforeEach, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ call: vi.fn(), toast: vi.fn(), save: vi.fn() }));
vi.mock('react', () => ({ useCallback: (callback: unknown) => callback }));
vi.mock('./useSidecar.ts', () => ({ sidecarCall: io.call }));
vi.mock('./useToast.ts', () => ({ useToast: () => ({ addToast: io.toast }) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: io.save }));
import { usePrintActions } from './usePrintActions';
import { savePrintSettings, savePrintSettingsStore } from './usePrintSettings';
import type { ReportType } from '../types';

function actions(reportType?: ReportType) {
  // This hook only wraps callbacks; native acceptance also exercises real React.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return usePrintActions({
    generateMethod: 'deliver_production_book',
    buildParams: () => ({ aerials: ['UTLN1000'], sections: { checklist: true } }),
    buildFilename: () => 'Production Book.pdf',
    reportType,
  });
}

beforeEach(() => {
  io.call.mockReset();
  io.toast.mockReset();
  io.save.mockReset();
});

it.each(['handlePreview', 'handleSavePdf'] as const)(
  '%s reports failure when a requested template disappears after preflight',
  async (action) => {
    const message =
      'Missing Production Checklist template. Fix the template or deselect Production Checklist.';
    io.call.mockResolvedValueOnce({ status: 'failed', message });
    expect(await actions()[action]()).toBe(false);
    expect(io.call).toHaveBeenCalledTimes(1);
    expect(io.save).not.toHaveBeenCalled();
    expect(io.toast).toHaveBeenCalledExactlyOnceWith({
      type: 'error',
      message: `Generation failed: ${message}`,
    });
  },
);

it('reports preview success only after opening the generated file', async () => {
  io.call.mockResolvedValueOnce({ output_path: 'synthetic-book.pdf' }).mockResolvedValueOnce({});
  expect(await actions().handlePreview()).toBe(true);
  expect(io.call).toHaveBeenLastCalledWith('open_file', { path: 'synthetic-book.pdf' });
});

it('prints only the reviewed Report with the selected printer settings', async () => {
  io.call
    .mockResolvedValueOnce({ output_path: 'reviewed-report.pdf' })
    .mockResolvedValueOnce({ success: false, message: 'Synthetic printer unavailable' });
  const confirmation = {
    preparation_id: 'report-review',
    accepted_warning_ids: ['report-review:source'],
  };
  await actions().handlePrint(
    { printerName: 'SYNTHETIC', copies: 2, staple: false, staplePosition: 'None' },
    confirmation,
  );
  expect(io.call.mock.calls[0][1]).toMatchObject(confirmation);
  expect(io.call).toHaveBeenLastCalledWith('print_document', {
    pdf_path: 'reviewed-report.pdf',
    printer_name: 'SYNTHETIC',
    copies: 2,
    staple: false,
    staple_position: 'None',
  });
  expect(io.toast).toHaveBeenCalledExactlyOnceWith({
    type: 'error',
    message: 'Print failed: Synthetic printer unavailable',
  });
});

it.each(['handlePreview', 'handleSavePdf'] as const)(
  '%s generates from the reviewed preparation and its exact acknowledgements',
  async (action) => {
    io.call.mockResolvedValueOnce({ output_path: 'reviewed-book.pdf' }).mockResolvedValueOnce({});
    io.save.mockResolvedValueOnce(null);
    const confirmation = {
      preparation_id: 'reviewed',
      accepted_warning_ids: ['reviewed:drawings'],
    };
    await actions()[action](confirmation);
    expect(io.call).toHaveBeenNthCalledWith(1, 'deliver_production_book', {
      aerials: ['UTLN1000'],
      sections: { checklist: true },
      ...confirmation,
    });
  },
);

it.each([null, 'saved-book.pdf'])(
  'reports whether Save PDF completed for %s',
  async (destination) => {
    io.call.mockResolvedValueOnce({ output_path: 'synthetic-book.pdf' }).mockResolvedValueOnce({});
    io.save.mockResolvedValueOnce(destination);
    expect(await actions().handleSavePdf()).toBe(destination !== null);
    expect(io.call).toHaveBeenCalledTimes(destination ? 2 : 1);
    if (destination) {
      expect(io.call).toHaveBeenLastCalledWith('copy_file', {
        source: 'synthetic-book.pdf',
        destination,
      });
    } else expect(io.toast).not.toHaveBeenCalled();
  },
);

it.each(['handlePreview', 'handleSavePdf'] as const)(
  '%s reports a viewer or copy failure',
  async (action) => {
    io.call
      .mockResolvedValueOnce({ output_path: 'reviewed.pdf' })
      .mockRejectedValueOnce(new Error('Synthetic access denied'));
    io.save.mockResolvedValueOnce('destination.pdf');
    expect(await actions()[action]()).toBe(false);
    expect(io.toast).toHaveBeenCalledExactlyOnceWith({
      type: 'error',
      message: `${action === 'handlePreview' ? 'Preview' : 'Save PDF'} failed: Synthetic access denied`,
    });
  },
);

it('resolves the whole printer request from the selected report and never invents a printer', async () => {
  const defaults = {
    printerName: 'Office',
    copies: 1,
    staple: false,
    staplePosition: 'None',
  } as const;
  const explicit = {
    printerName: 'Counter',
    copies: 3,
    staple: false,
    staplePosition: 'None',
  } as const;
  const current = {
    default: defaults,
    overrides: {
      book: { printerName: 'Bench', copies: 2, staple: true, staplePosition: 'StapleTopLeft' },
      make: { copies: 4 },
    },
  };
  const versions = [
    null,
    '{',
    JSON.stringify({ printerName: '' }),
    JSON.stringify(defaults),
    JSON.stringify(current),
  ];
  const legacy = ['Office', 1, false, 'None'];
  const getItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem });
  try {
    for (const report of ['book', 'make', 'work_order'] as const) {
      const reportExpected =
        report === 'book'
          ? ['Bench', 2, true, 'StapleTopLeft']
          : report === 'make'
            ? ['Office', 4, false, 'None']
            : legacy;
      for (const [index, stored] of versions.entries())
        for (const specified of [true, false]) {
          getItem.mockReset().mockReturnValue(stored);
          io.call
            .mockReset()
            .mockResolvedValueOnce({ output_path: 'only-reviewed.pdf' })
            .mockResolvedValueOnce({ success: true });
          io.toast.mockReset();
          await actions(report).handlePrint(specified ? explicit : undefined);
          if (specified) expect(getItem).not.toHaveBeenCalled();
          else expect(getItem).toHaveBeenCalledExactlyOnceWith('print-settings');
          const expected = specified
            ? ['Counter', 3, false, 'None']
            : index === 4
              ? reportExpected
              : index === 3
                ? legacy
                : null;
          const requests = io.call.mock.calls.filter(([method]) => method === 'print_document');
          if (!expected) {
            expect(requests).toEqual([]);
            expect(io.toast).toHaveBeenCalledExactlyOnceWith({
              type: 'info',
              message: 'Select a printer first in Admin > Printing.',
            });
            continue;
          }
          const [printer_name, copies, staple, staple_position] = expected;
          expect(requests).toEqual([
            [
              'print_document',
              { pdf_path: 'only-reviewed.pdf', printer_name, copies, staple, staple_position },
            ],
          ]);
          expect(io.toast).toHaveBeenCalledExactlyOnceWith({
            type: 'success',
            message: 'Sent to printer',
          });
        }
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it('reads the printer saved by Admin again for each report on the same print action', async () => {
  const defaults = {
    printerName: 'Office',
    copies: 1,
    staple: false,
    staplePosition: 'None',
  } as const;
  const old = JSON.stringify({ ...defaults, printerName: 'Retired' });
  const values = new Map([['print-settings-make', old]]);
  const getItem = vi.fn((key: string) => values.get(key) ?? null);
  vi.stubGlobal('localStorage', {
    getItem,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  });
  vi.stubGlobal('window', { dispatchEvent: vi.fn() });
  try {
    savePrintSettingsStore({ default: defaults, overrides: {} });
    const print = actions('make').handlePrint;
    for (const [name, copies] of [
      ['Bench', 2],
      ['Line', 3],
    ] as const) {
      savePrintSettings({ ...defaults, printerName: name, copies }, 'make');
      getItem.mockClear();
      io.call
        .mockReset()
        .mockResolvedValueOnce({ output_path: 'reviewed.pdf' })
        .mockResolvedValueOnce({ success: true });
      await print();
      expect(getItem).toHaveBeenCalledExactlyOnceWith('print-settings');
      expect(io.call).toHaveBeenCalledTimes(2);
      expect(io.call).toHaveBeenLastCalledWith('print_document', {
        pdf_path: 'reviewed.pdf',
        printer_name: name,
        copies,
        staple: false,
        staple_position: 'None',
      });
    }
    values.delete('print-settings');
    io.call.mockReset().mockResolvedValueOnce({ output_path: 'reviewed.pdf' });
    io.toast.mockClear();
    await print();
    expect(io.call).toHaveBeenCalledTimes(1);
    expect(io.call.mock.calls[0][0]).toBe('deliver_production_book');
    expect(io.toast).toHaveBeenCalledExactlyOnceWith({
      type: 'info',
      message: 'Select a printer first in Admin > Printing.',
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
