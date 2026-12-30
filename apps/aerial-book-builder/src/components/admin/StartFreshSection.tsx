import { useState, useCallback } from 'react';
import { Sparkles } from 'lucide-react';
import { useToast } from '../../hooks/useToast';
import { PRINT_SETTINGS_STORAGE_KEYS } from '../../hooks/usePrintSettings';
import { useSession } from '../../hooks/useSessionPersistence';

interface FreshCategory {
  id: string;
  label: string;
  description: string;
  keys: string[];
}

const FRESH_CATEGORIES: FreshCategory[] = [
  {
    id: 'filters',
    label: 'Filter State',
    description: 'Production order filters and BOM expanded nodes',
    keys: ['prodOrdersFilter', 'bomExpandedKeys'],
  },
  {
    id: 'aerials',
    label: 'Recent Aerials',
    description: 'Selected aerials',
    keys: ['selectedAerials'],
  },
  {
    id: 'print',
    label: 'Print Settings',
    description: 'Printer, staple position, copies, per-report overrides',
    keys: ['printSettings'],
  },
  {
    id: 'window',
    label: 'Window State',
    description: 'Section checkboxes, admin tab, work order toggles',
    keys: ['sectionCheckboxes', 'workOrderCheckboxes', 'adminActiveTab'],
  },
];

export function StartFreshSection() {
  const { addToast } = useToast();
  const { merge } = useSession();
  const [showDialog, setShowDialog] = useState(false);
  const [checked, setChecked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(FRESH_CATEGORIES.map((c) => [c.id, true])),
  );

  const toggle = useCallback((id: string) => {
    setChecked((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const selectedCount = Object.values(checked).filter(Boolean).length;

  const handleClear = useCallback(() => {
    const defaults: Record<string, unknown> = {
      selectedAerials: [],
      sectionCheckboxes: {
        cover: true,
        checklist: true,
        top_level_bom: true,
        expanded_boms: true,
        shipout: true,
        shortage: true,
        bom_comments: false,
      },
      workOrderCheckboxes: {},
      prodOrdersFilter: { needsOnly: true, typeFilter: 'all' },
      bomExpandedKeys: [],
      printSettings: { printerName: '', staplePosition: 'StapleTopLeft', copies: 1 },
      adminActiveTab: 'part-types',
    };

    const partial: Record<string, unknown> = {};
    for (const cat of FRESH_CATEGORIES) {
      if (!checked[cat.id]) continue;
      for (const key of cat.keys) {
        partial[key] = defaults[key];
      }
    }

    // Clear print settings localStorage if print category selected
    if (checked.print) {
      for (const key of PRINT_SETTINGS_STORAGE_KEYS) {
        localStorage.removeItem(key);
      }
    }

    merge(partial as Parameters<typeof merge>[0]);

    const clearedNames = FRESH_CATEGORIES.filter((c) => checked[c.id]).map((c) => c.label);
    addToast(`Cleared: ${clearedNames.join(', ')}`, 'success');
    setShowDialog(false);
  }, [checked, merge, addToast]);

  return (
    <div className="mt-6 pt-4 border-t border-surface-3">
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-sm font-semibold text-lift uppercase tracking-wide">Start Fresh</h4>
        <button
          onClick={() => setShowDialog(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium
                     text-steel hover:text-lift rounded border border-surface-3
                     hover:bg-surface-3 cursor-pointer transition-colors"
          title="Selectively clear session state"
          aria-label="Open selective start fresh dialog"
        >
          <Sparkles size={14} />
          Choose what to clear
        </button>
      </div>
      <p className="text-xs text-steel mb-2">
        Clear specific categories of session data without losing everything.
      </p>

      {showDialog && (
        <div className="mt-3 p-3 bg-surface-3 rounded-lg space-y-2">
          {FRESH_CATEGORIES.map((cat) => (
            <label
              key={cat.id}
              aria-label={cat.label}
              className="flex items-start gap-3 px-2 py-2 rounded hover:bg-surface-4 cursor-pointer transition-colors"
            >
              <input
                type="checkbox"
                checked={checked[cat.id] ?? false}
                onChange={() => toggle(cat.id)}
                className="accent-sky h-4 w-4 mt-0.5 shrink-0"
              />
              <div>
                <span className="text-sm text-lift font-medium">{cat.label}</span>
                <p className="text-xs text-steel mt-0.5">{cat.description}</p>
              </div>
            </label>
          ))}

          <div className="flex items-center gap-2 pt-2 border-t border-surface-4">
            <button
              onClick={handleClear}
              disabled={selectedCount === 0}
              className="px-4 py-2 text-sm font-medium bg-bucket text-lift rounded
                         cursor-pointer hover:brightness-110 transition-colors
                         disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Clear {selectedCount} categor{selectedCount === 1 ? 'y' : 'ies'}
            </button>
            <button
              onClick={() => setShowDialog(false)}
              className="px-4 py-2 text-sm text-steel bg-transparent border border-surface-4
                         rounded cursor-pointer hover:text-lift hover:border-surface-3 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
