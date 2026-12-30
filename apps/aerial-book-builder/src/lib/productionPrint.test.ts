import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { submitBatchBook, submitPrintDocument } from './productionPrint';
import type { PrintSettings } from '../types';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const settings: PrintSettings = {
  printerName: 'Acceptance printer',
  copies: 2,
  staplePosition: 'StapleTopLeft',
  staple: true,
};

beforeEach(() => vi.clearAllMocks());

describe('printer outcomes', () => {
  it('rejects a printer error returned in a successful IPC response', async () => {
    call.mockResolvedValue({ success: false, message: 'Printer offline' });
    await expect(submitPrintDocument('test.pdf', settings)).rejects.toThrow('Printer offline');
  });

  it('accepts confirmed spool submission and passes the selected print settings', async () => {
    call.mockResolvedValue({ success: true });
    await submitPrintDocument('test.pdf', settings);
    expect(call).toHaveBeenCalledWith('print_document', {
      pdf_path: 'test.pdf',
      printer_name: settings.printerName,
      copies: 2,
      staple_position: 'StapleTopLeft',
      staple: true,
    });
  });

  it('queues a book once without generating twice or changing the order status', async () => {
    call.mockResolvedValue({ status: 'submitted' });
    await submitBatchBook('UTLN0001', 'request-1', settings);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(
      'deliver_production_book',
      expect.objectContaining({
        aerials: ['UTLN0001'],
        idempotency_key: 'request-1',
        delivery_mode: 'print',
      }),
    );
  });

  it.each(['failed', 'partial', 'pending', 'running', 'cancelled'])(
    'does not report %s as success',
    async (status) => {
      call.mockResolvedValue({ status, message: 'Check Print History' });
      await expect(submitBatchBook('UTLN0001', 'request-1', settings)).rejects.toThrow(
        'Check Print History',
      );
      expect(call).toHaveBeenCalledTimes(1);
    },
  );

  it('does not generate a book without a printer selection', async () => {
    await expect(
      submitBatchBook('UTLN0001', 'request-1', { ...settings, printerName: '' }),
    ).rejects.toThrow('Select a printer');
    expect(call).not.toHaveBeenCalled();
  });
});
