import { sidecarCall } from '../hooks/useSidecar';
import type { PrintSettings } from '../types';

export async function submitPrintDocument(path: string, settings: PrintSettings): Promise<void> {
  const result = await sidecarCall<{ success: boolean; message?: string }>('print_document', {
    pdf_path: path,
    printer_name: settings.printerName,
    copies: settings.copies,
    staple_position: settings.staplePosition,
    staple: settings.staple,
  });
  if (!result.success) throw new Error(result.message || 'Printer submission failed.');
}

/** Delivery owns generation, queueing, and completion; submission is not a printed order. */
export async function submitBatchBook(
  aerial: string,
  idempotencyKey: string,
  settings: PrintSettings,
): Promise<void> {
  if (!settings.printerName) throw new Error('Select a printer in Admin > Printing.');
  const result = await sidecarCall<{ status: string; message?: string }>(
    'deliver_production_book',
    {
      aerials: [aerial],
      idempotency_key: idempotencyKey,
      delivery_mode: 'print',
      printer_name: settings.printerName,
      copies: settings.copies,
      staple_position: settings.staplePosition,
      staple: settings.staple,
    },
  );
  if (result.status !== 'submitted' && result.status !== 'completed') {
    throw new Error(
      result.message || 'Delivery is not confirmed. Check Print History before retrying.',
    );
  }
}
