import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { sidecarCall } from './useSidecar';
import type { PrintSettings, PrintSettingsStore, StaplePosition, ReportType } from '../types';

const STORAGE_KEY = 'print-settings';

/** All localStorage keys managed by this module, for clearStorage integration. */
export const PRINT_SETTINGS_STORAGE_KEYS = [STORAGE_KEY];

const DEFAULT_SETTINGS: PrintSettings = {
  printerName: '',
  staplePosition: 'StapleTopLeft',
  copies: 1,
  staple: true,
};

const DEFAULT_STORE: PrintSettingsStore = {
  default: DEFAULT_SETTINGS,
  overrides: {
    book: { staplePosition: 'StapleTopLeft' },
  },
};

export const STAPLE_OPTIONS: { value: StaplePosition; label: string }[] = [
  { value: 'None', label: 'None' },
  { value: 'StapleTopLeft', label: 'Top Left' },
  { value: 'StapleTopRight', label: 'Top Right' },
  { value: 'StapleDualLeft', label: 'Dual Left' },
  { value: 'StapleDualTop', label: 'Dual Top' },
];

/**
 * Detect and return the storage format.
 * Returns "v2" if we find a PrintSettingsStore (has `default` key),
 * "v1" if we find a flat PrintSettings (has `printerName` key),
 * or null if the key is absent/invalid.
 */
function detectFormat(raw: string): 'v1' | 'v2' | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      if ('default' in parsed && typeof parsed.default === 'object') return 'v2';
      if ('printerName' in parsed) return 'v1';
    }
  } catch {
    /* invalid JSON */
  }
  return null;
}

/**
 * Migrate from legacy formats to the v2 PrintSettingsStore format.
 * - v1 (flat PrintSettings in STORAGE_KEY): wrap in { default: {...}, overrides: {...} }
 * - legacy per-report keys (print-settings-book, etc.): merge into overrides
 * Idempotent: if already v2, does nothing.
 */
function migrateToV2(): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);

    // Already v2 — nothing to do
    if (raw && detectFormat(raw) === 'v2') return;

    // Start with default store
    const store: PrintSettingsStore = {
      ...DEFAULT_STORE,
      overrides: { ...DEFAULT_STORE.overrides },
    };

    // Migrate v1 flat settings as the new default
    if (raw && detectFormat(raw) === 'v1') {
      const flat = JSON.parse(raw) as PrintSettings;
      store.default = { ...DEFAULT_SETTINGS, ...flat };
    }

    // Also check for ancient per-report keys (from very old migration path)
    const reportTypes: ReportType[] = ['book', 'make', 'work_order'];
    for (const rt of reportTypes) {
      const legacy = localStorage.getItem(`print-settings-${rt}`);
      if (legacy) {
        try {
          const parsed = JSON.parse(legacy) as PrintSettings;
          // If we don't have a default printerName yet, take the first found
          if (!store.default.printerName && parsed.printerName) {
            store.default.printerName = parsed.printerName;
          }
          // Store report-specific overrides (only fields that differ from default)
          const overrides: Partial<PrintSettings> = {};
          if (parsed.staplePosition && parsed.staplePosition !== store.default.staplePosition) {
            overrides.staplePosition = parsed.staplePosition;
          }
          if (parsed.copies && parsed.copies !== store.default.copies) {
            overrides.copies = parsed.copies;
          }
          if (Object.keys(overrides).length > 0) {
            store.overrides[rt] = overrides;
          }
        } catch {
          /* skip invalid */
        }
        localStorage.removeItem(`print-settings-${rt}`);
      }
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    window.dispatchEvent(new Event('print-settings-changed'));
  } catch {
    // Migration best-effort
  }
}

// Run migration once on module load
migrateToV2();

/** Load the store from localStorage, falling back to DEFAULT_STORE. */
function loadStore(): PrintSettingsStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && 'default' in parsed) {
        return parsed as PrintSettingsStore;
      }
    }
  } catch {
    /* fall through */
  }
  return DEFAULT_STORE;
}

/** Resolve effective PrintSettings for a given report type. */
export function resolveSettings(store: PrintSettingsStore, reportType?: ReportType): PrintSettings {
  if (!reportType) return store.default;
  const overrides = store.overrides[reportType];
  if (!overrides) return store.default;
  return { ...store.default, ...overrides };
}

/** Save the entire store. */
export function savePrintSettingsStore(store: PrintSettingsStore): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  window.dispatchEvent(new Event('print-settings-changed'));
}

/** Save print settings for a specific report type (sets overrides for that type). */
export function savePrintSettings(settings: PrintSettings, reportType?: ReportType): void {
  const store = loadStore();
  if (!reportType) {
    store.default = settings;
  } else {
    // Only store fields that differ from default
    const overrides: Partial<PrintSettings> = {};
    if (settings.printerName !== store.default.printerName) {
      overrides.printerName = settings.printerName;
    }
    if (settings.staplePosition !== store.default.staplePosition) {
      overrides.staplePosition = settings.staplePosition;
    }
    if (settings.copies !== store.default.copies) {
      overrides.copies = settings.copies;
    }
    if (settings.staple !== store.default.staple) {
      overrides.staple = settings.staple;
    }
    if (Object.keys(overrides).length > 0) {
      store.overrides[reportType] = overrides;
    } else {
      delete store.overrides[reportType];
    }
  }
  savePrintSettingsStore(store);
}

/**
 * Read-only hook for print settings. Settings are configured in Admin > Printing.
 * Automatically picks up changes when settings are saved from Admin Panel.
 * On first launch (no saved settings), auto-detects the Windows default printer.
 *
 * @param reportType - Optional report type for per-report overrides
 */
export function usePrintSettings(reportType?: ReportType): PrintSettings {
  const [store, setStore] = useState<PrintSettingsStore>(loadStore);

  const autoDetectRan = useRef(false);

  // Auto-detect default printer on first launch (no saved settings)
  useEffect(() => {
    if (autoDetectRan.current) return;
    if (store.default.printerName) return;
    autoDetectRan.current = true;

    sidecarCall<{ printer_name: string; output_path: string }>('get_default_printer', {})
      .then((result) => {
        const updated: PrintSettingsStore = {
          ...store,
          default: {
            ...store.default,
            printerName: result.printer_name || '',
          },
        };
        savePrintSettingsStore(updated);
        setStore(updated);
      })
      .catch(() => {
        // Auto-detection failure must not block app launch
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handler = () => {
      setStore(loadStore());
    };
    window.addEventListener('print-settings-changed', handler);
    return () => window.removeEventListener('print-settings-changed', handler);
  }, []);

  return useMemo(() => resolveSettings(store, reportType), [store, reportType]);
}

/**
 * Hook that returns the full store and update functions for the Admin Panel.
 */
export function usePrintSettingsStore() {
  const [store, setStore] = useState<PrintSettingsStore>(loadStore);

  useEffect(() => {
    const handler = () => {
      setStore(loadStore());
    };
    window.addEventListener('print-settings-changed', handler);
    return () => window.removeEventListener('print-settings-changed', handler);
  }, []);

  const updateDefault = useCallback((partial: Partial<PrintSettings>) => {
    const current = loadStore();
    const updated: PrintSettingsStore = {
      ...current,
      default: { ...current.default, ...partial },
    };
    savePrintSettingsStore(updated);
    setStore(updated);
  }, []);

  const updateOverride = useCallback((reportType: ReportType, partial: Partial<PrintSettings>) => {
    const current = loadStore();
    const existing = current.overrides[reportType] ?? {};
    const updated: PrintSettingsStore = {
      ...current,
      overrides: {
        ...current.overrides,
        [reportType]: { ...existing, ...partial },
      },
    };
    savePrintSettingsStore(updated);
    setStore(updated);
  }, []);

  const clearOverride = useCallback((reportType: ReportType) => {
    const current = loadStore();
    const { [reportType]: _removed, ...rest } = current.overrides;
    const updated: PrintSettingsStore = {
      ...current,
      overrides: rest,
    };
    savePrintSettingsStore(updated);
    setStore(updated);
  }, []);

  return { store, updateDefault, updateOverride, clearOverride, resolveSettings };
}

// ─── E11-S4: Per-user print settings ─────────────────────────────────────────

const MIGRATED_KEY_PREFIX = 'pcmrp-print-migrated-';

/**
 * Load print settings for a user from the server.
 * Falls back to localStorage if the server returns empty.
 */
export async function loadUserPrintSettings(userId: string): Promise<PrintSettingsStore> {
  try {
    const serverSettings = await sidecarCall<PrintSettingsStore | Record<string, never>>(
      'get_user_print_settings',
      { user_id: userId },
    );
    // If server has valid settings, use them
    if (serverSettings && 'default' in serverSettings && serverSettings.default) {
      // Also update localStorage for offline use
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serverSettings));
      window.dispatchEvent(new Event('print-settings-changed'));
      return serverSettings as PrintSettingsStore;
    }
  } catch {
    // Server unavailable — fall back to localStorage
  }
  return loadStore();
}

/**
 * Save print settings for a user to both localStorage and the server.
 */
export async function saveUserPrintSettings(
  userId: string,
  store: PrintSettingsStore,
): Promise<void> {
  // Always save locally first (immediate)
  savePrintSettingsStore(store);
  // Then persist to server (best-effort)
  try {
    await sidecarCall('update_user_print_settings', {
      user_id: userId,
      print_settings: store,
    });
  } catch {
    // Server save failure is non-fatal — localStorage is the fallback
  }
}

/**
 * Migrate localStorage print settings to the user's server profile.
 * Only runs once per user (tracked by a localStorage flag).
 */
export async function migrateLocalPrintSettingsToUser(userId: string): Promise<void> {
  const migratedKey = MIGRATED_KEY_PREFIX + userId;
  if (localStorage.getItem(migratedKey) === 'true') return;

  const localStore = loadStore();
  // Only migrate if there are meaningful local settings
  if (!localStore.default.printerName) {
    localStorage.setItem(migratedKey, 'true');
    return;
  }

  try {
    const serverSettings = await sidecarCall<PrintSettingsStore | Record<string, never>>(
      'get_user_print_settings',
      { user_id: userId },
    );
    // Only migrate if server is empty
    if (!serverSettings || !('default' in serverSettings) || !serverSettings.default) {
      await sidecarCall('update_user_print_settings', {
        user_id: userId,
        print_settings: localStore,
      });
    }
  } catch {
    // Migration failure is non-fatal — will retry on next login
    return;
  }
  localStorage.setItem(migratedKey, 'true');
}
