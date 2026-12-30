import { useState, useEffect, useId, useRef } from 'react';
import { FolderOpen, RefreshCw } from 'lucide-react';
import { Loading } from '../Loading';
import { open } from '@tauri-apps/plugin-dialog';
import { sidecarCall } from '../../hooks/useSidecar';
import { DatabaseConfigSection } from './DatabaseConfigSection';
import { StartFreshSection } from './StartFreshSection';

interface ConfigField {
  key: string;
  label: string;
  placeholder: string;
  required: boolean;
}

const CONFIG_FIELDS: readonly ConfigField[] = [
  { key: 'pcmrp_path', label: 'PCMRP Data Path', placeholder: 'C:\\PCMRP\\Data', required: true },
  {
    key: 'templates_path',
    label: 'Templates Path',
    placeholder: 'C:\\Workbook Assembly\\Production Checklists',
    required: true,
  },
  {
    key: 'drawings_path',
    label: 'Engineering Drawings Path',
    placeholder: 'C:\\Engineering\\Drawings',
    required: false,
  },
  {
    key: 'output_path',
    label: 'Output Path',
    placeholder: 'Leave blank to default to Desktop',
    required: false,
  },
];

export function SettingsTab() {
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const settingsId = useId();
  const savedFolder = useRef('');

  useEffect(() => {
    let cancelled = false;
    async function loadConfig() {
      try {
        const results = await Promise.all(
          CONFIG_FIELDS.map((field) =>
            sidecarCall<string | null>('get_config', { key: field.key }).then(
              (val) => [field.key, val] as const,
            ),
          ),
        );
        if (!cancelled) {
          const loaded: Record<string, string> = {};
          for (const [key, val] of results) {
            if (val != null) loaded[key] = val;
          }
          savedFolder.current = loaded.drawings_path?.trim() ?? '';
          setValues(loaded);
          setLoading(false);
        }
      } catch (e) {
        if (!cancelled) {
          setError(String(e));
          setLoading(false);
        }
      }
    }
    loadConfig();
    return () => {
      cancelled = true;
    };
  }, []);

  function handleChange(key: string, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
  }

  async function browseFolder(key: string) {
    const selected = await open({
      title: `Select ${CONFIG_FIELDS.find((f) => f.key === key)?.label ?? 'folder'}`,
      directory: true,
      defaultPath: values[key] || undefined,
    });
    if (selected) handleChange(key, selected);
  }

  async function detectPcmrpPath() {
    setDetecting(true);
    try {
      const result = await sidecarCall<{ path: string | null; scanned: string[] }>(
        'detect_pcmrp_path',
        {},
      );
      if (result.path) {
        handleChange('pcmrp_path', result.path);
        setError('');
      } else {
        setError(`No PCMRP data found. Scanned: ${result.scanned.join(', ')}`);
      }
    } catch (e) {
      setError(`Detection failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    setDetecting(false);
  }

  async function handleSave() {
    setError('');
    for (const field of CONFIG_FIELDS) {
      if (field.required && !values[field.key]?.trim()) {
        setError(`${field.label} is required.`);
        return;
      }
    }
    setSaving(true);
    try {
      for (const field of CONFIG_FIELDS) {
        const val = values[field.key]?.trim() ?? '';
        if (!val) continue;
        await sidecarCall('set_config', { key: field.key, value: val });
        if (field.key === 'drawings_path' && val !== savedFolder.current) {
          savedFolder.current = val;
          window.dispatchEvent(new Event('drawings-path-changed'));
        }
      }
      setSaved(true);
    } catch (e) {
      setError(String(e));
    }
    setSaving(false);
  }

  if (loading) {
    return <p className="text-sm text-steel">Loading settings...</p>;
  }

  return (
    <div>
      <h3 className="text-sm font-semibold text-lift mb-4 uppercase tracking-wide">Settings</h3>

      {CONFIG_FIELDS.map((field) => (
        <div key={field.key} className="mb-3">
          <label
            htmlFor={`${settingsId}-${field.key}`}
            className="block text-xs font-medium text-steel mb-1"
          >
            {field.label}
            {field.required && <span className="text-error"> *</span>}
          </label>
          <div className="flex gap-2">
            <input
              id={`${settingsId}-${field.key}`}
              type="text"
              value={values[field.key] ?? ''}
              onChange={(e) => handleChange(field.key, e.target.value)}
              placeholder={field.placeholder}
              className="flex-1 px-3 py-2 bg-rivet border border-surface-3 text-lift
                         placeholder:text-off rounded text-sm"
            />
            <button
              type="button"
              onClick={() => browseFolder(field.key)}
              title="Browse for folder location"
              aria-label="Browse for folder"
              className="px-3 py-2 bg-rivet border border-surface-3 rounded
                         hover:bg-surface-3 cursor-pointer
                         transition-colors duration-150"
            >
              <FolderOpen size={16} className="text-steel" />
            </button>
            {field.key === 'pcmrp_path' && (
              <button
                type="button"
                onClick={detectPcmrpPath}
                disabled={detecting}
                title="Auto-detect PCMRP data path by scanning common locations"
                aria-label="Auto-detect PCMRP data path"
                className="px-3 py-2 text-xs bg-rivet border border-surface-3 rounded
                           hover:bg-surface-3 cursor-pointer
                           transition-colors duration-150
                           disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {detecting ? (
                  <Loading size="sm" icon={RefreshCw} iconClassName="text-steel" />
                ) : (
                  'Detect'
                )}
              </button>
            )}
          </div>
        </div>
      ))}

      {error && <p className="text-xs text-error mb-2">{error}</p>}
      {saved && <p className="text-xs text-success mb-2">Settings saved.</p>}

      <button
        onClick={handleSave}
        disabled={saving}
        className="mt-1 px-4 py-2 text-sm bg-bucket text-lift rounded font-medium
                   cursor-pointer hover:brightness-110
                   transition-colors duration-150
                   disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {saving ? 'Saving...' : 'Save Settings'}
      </button>

      {/* Database Connection (E10-S3) */}
      <DatabaseConfigSection />

      {/* Selective Start Fresh */}
      <StartFreshSection />
    </div>
  );
}
