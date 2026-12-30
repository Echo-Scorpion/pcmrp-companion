import { useCallback } from 'react';
import { sidecarCall } from './useSidecar.ts';
import { useToast } from './useToast.ts';
import { save } from '@tauri-apps/plugin-dialog';
import { resolveSettings } from './usePrintSettings.ts';
import { submitPrintDocument } from '../lib/productionPrint';
import type { PrintSettings, PrintSettingsStore, ReportType } from '../types';

interface UsePrintActionsOptions {
  generateMethod: string;
  buildParams: () => Record<string, unknown>;
  buildFilename: () => string;
  /** Report type for per-report print settings resolution */
  reportType?: ReportType;
}

interface DocumentConfirmation {
  preparation_id?: string;
  accepted_warning_ids?: string[];
}

/**
 * Load effective print settings from localStorage store, optionally for a report type.
 */
function loadEffectiveSettings(reportType?: ReportType): PrintSettings | null {
  try {
    const raw = localStorage.getItem('print-settings');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // v2 format (PrintSettingsStore)
    if (parsed && typeof parsed === 'object' && 'default' in parsed) {
      return resolveSettings(parsed as PrintSettingsStore, reportType);
    }
    // v1 format (flat PrintSettings) — fallback
    if (parsed && typeof parsed === 'object' && 'printerName' in parsed) {
      return parsed as PrintSettings;
    }
  } catch {
    /* fall through */
  }
  return null;
}

export function usePrintActions(options: UsePrintActionsOptions) {
  const { generateMethod, buildParams, buildFilename, reportType } = options;
  const { addToast } = useToast();

  const generate = useCallback(
    async (confirmation?: DocumentConfirmation): Promise<string | null> => {
      try {
        const result = await sidecarCall<{ output_path?: string; message?: string }>(
          generateMethod,
          {
            ...buildParams(),
            ...(confirmation?.preparation_id
              ? {
                  preparation_id: confirmation.preparation_id,
                  accepted_warning_ids: confirmation.accepted_warning_ids,
                }
              : {}),
          },
        );
        if (!result.output_path) {
          throw new Error(result.message || 'No document was generated.');
        }
        return result.output_path;
      } catch (err) {
        addToast({
          type: 'error',
          message: `Generation failed: ${err instanceof Error ? err.message : String(err)}`,
        });
        return null;
      }
    },
    [generateMethod, buildParams, addToast],
  );

  const handlePreview = useCallback(
    async (confirmation?: DocumentConfirmation) => {
      const path = await generate(confirmation);
      if (path) {
        try {
          await sidecarCall('open_file', { path });
          addToast({ type: 'info', message: 'Opening preview...' });
          return true;
        } catch (err) {
          addToast({
            type: 'error',
            message: `Preview failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
      return false;
    },
    [generate, addToast],
  );

  const handleSavePdf = useCallback(
    async (confirmation?: DocumentConfirmation) => {
      const path = await generate(confirmation);
      if (!path) return false;

      try {
        const savePath = await save({
          defaultPath: buildFilename(),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });

        if (savePath) {
          await sidecarCall('copy_file', { source: path, destination: savePath });
          addToast({
            type: 'success',
            message: `Saved to ${savePath}`,
            action: {
              label: 'Open',
              onClick: () => {
                void sidecarCall('open_file', { path: savePath });
              },
            },
          });
          return true;
        }
      } catch (err) {
        addToast({
          type: 'error',
          message: `Save PDF failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      return false;
    },
    [generate, buildFilename, addToast],
  );

  const handlePrint = useCallback(
    async (printSettings?: PrintSettings, confirmation?: DocumentConfirmation) => {
      const path = await generate(confirmation);
      if (!path) return;

      // Resolve printer: explicit settings > store-based settings
      const settings = printSettings ?? loadEffectiveSettings(reportType);

      if (!settings?.printerName) {
        addToast({
          type: 'info',
          message: 'Select a printer first in Admin > Printing.',
        });
        return;
      }

      try {
        await submitPrintDocument(path, settings);
        addToast({ type: 'success', message: 'Sent to printer' });
      } catch (err) {
        addToast({
          type: 'error',
          message: `Print failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [generate, addToast, reportType],
  );

  return { handlePreview, handleSavePdf, handlePrint };
}
