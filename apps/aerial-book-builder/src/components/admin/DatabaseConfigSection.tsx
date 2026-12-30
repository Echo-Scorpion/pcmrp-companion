import { useState, useEffect, useId } from 'react';
import { Database, Wifi, WifiOff } from 'lucide-react';
import { Loading } from '../Loading';
import { sidecarCall } from '../../hooks/useSidecar';
import { useToast } from '../../hooks/useToast';
import type { DatabaseConfig, DatabaseConnectionStatus, PgConnectionResult } from '../../types';

const DB_CONFIG_KEYS = ['db_host', 'db_port', 'db_name', 'db_user', 'db_password'] as const;

export function DatabaseConfigSection() {
  const { addToast } = useToast();
  const dbId = useId();
  const [config, setConfig] = useState<DatabaseConfig>({
    host: '',
    port: '5432',
    dbname: 'pcmrp',
    username: 'pcmrp',
    password: '',
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [connectionStatus, setConnectionStatus] =
    useState<DatabaseConnectionStatus>('disconnected');
  const [lastTestResult, setLastTestResult] = useState<PgConnectionResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [migrationMessage, setMigrationMessage] = useState('');

  // Load existing config
  useEffect(() => {
    let cancelled = false;
    async function loadDbConfig() {
      try {
        const results = await Promise.all(
          DB_CONFIG_KEYS.map((key) =>
            sidecarCall<string | null>('get_config', { key }).then((val) => [key, val] as const),
          ),
        );
        if (!cancelled) {
          const loaded: Partial<DatabaseConfig> = {};
          for (const [key, val] of results) {
            if (val == null) continue;
            if (key === 'db_host') loaded.host = val;
            else if (key === 'db_port') loaded.port = val;
            else if (key === 'db_name') loaded.dbname = val;
            else if (key === 'db_user') loaded.username = val;
            else if (key === 'db_password') loaded.password = val;
          }
          setConfig((prev) => ({ ...prev, ...loaded }));
        }
      } catch {
        // Silent — fields stay at defaults
      }
      if (!cancelled) setLoading(false);
    }
    loadDbConfig();
    return () => {
      cancelled = true;
    };
  }, []);

  function buildConnectionString(): string {
    const parts = [
      `host=${config.host}`,
      `port=${config.port}`,
      `dbname=${config.dbname}`,
      `user=${config.username}`,
    ];
    if (config.password) parts.push(`password=${config.password}`);
    return parts.join(' ');
  }

  async function handleTest() {
    if (!config.host.trim()) {
      addToast('Host is required to test connection', 'error');
      return;
    }
    setTesting(true);
    setConnectionStatus('testing');
    const startTime = performance.now();
    try {
      const result = await sidecarCall<PgConnectionResult>('validate_pg_connection', {
        connection_string: buildConnectionString(),
      });
      const latency = Math.round(performance.now() - startTime);
      const enriched = { ...result, latency_ms: latency };
      setLastTestResult(enriched);
      setConnectionStatus(result.connected ? 'connected' : 'error');
      setMigrationRequired(false);
      setMigrationMessage('');
      if (result.connected) {
        addToast(`Connected (${latency}ms)`, 'success');
      } else {
        addToast(result.error ?? 'Connection failed', 'error');
      }
    } catch (e) {
      setConnectionStatus('error');
      setLastTestResult({ connected: false, schema_ready: false, version: '', error: String(e) });
      setMigrationRequired(false);
      setMigrationMessage('');
      addToast(`Connection test failed: ${String(e)}`, 'error');
    }
    setTesting(false);
  }

  async function handleSave() {
    if (!config.host.trim()) {
      addToast('Host is required', 'error');
      return;
    }
    setSaving(true);
    setSaved(false);
    try {
      await Promise.all([
        sidecarCall('set_config', { key: 'db_host', value: config.host.trim() }),
        sidecarCall('set_config', { key: 'db_port', value: config.port.trim() || '5432' }),
        sidecarCall('set_config', { key: 'db_name', value: config.dbname.trim() || 'pcmrp' }),
        sidecarCall('set_config', { key: 'db_user', value: config.username.trim() || 'pcmrp' }),
        sidecarCall('set_config', { key: 'db_password', value: config.password }),
      ]);
      setSaved(true);
      // Reconnect the sidecar to the new database after saving config
      try {
        const reconnect = await sidecarCall<{
          connected: boolean;
          error?: string;
          migration_required?: boolean;
        }>('reconnect_database', {});
        if (reconnect.connected) {
          setConnectionStatus('connected');
          setMigrationRequired(false);
          setMigrationMessage('');
          addToast('Database settings saved and connected', 'success');
        } else if (reconnect.migration_required) {
          setConnectionStatus('disconnected');
          setMigrationRequired(true);
          setMigrationMessage(
            reconnect.error ?? 'Local data must be migrated before switching to PostgreSQL.',
          );
          addToast(
            reconnect.error ??
              'Database settings saved. Run migration before switching to PostgreSQL.',
            'error',
          );
        } else {
          setConnectionStatus('error');
          setMigrationRequired(false);
          setMigrationMessage('');
          addToast(
            `Settings saved but connection failed: ${reconnect.error ?? 'unknown error'}`,
            'error',
          );
        }
      } catch (reconnectErr) {
        addToast(`Settings saved but reconnect failed: ${String(reconnectErr)}`, 'error');
      }
    } catch (e) {
      addToast(`Failed to save: ${String(e)}`, 'error');
    }
    setSaving(false);
  }

  function handleChange(field: keyof DatabaseConfig, value: string) {
    setConfig((prev) => ({ ...prev, [field]: value }));
    setSaved(false);
    setMigrationRequired(false);
    setMigrationMessage('');
    // Reset status when config changes
    if (connectionStatus === 'connected' || connectionStatus === 'error') {
      setConnectionStatus('disconnected');
      setLastTestResult(null);
    }
  }

  async function handleMigrate() {
    if (!config.host.trim()) {
      addToast('Host is required before running migration', 'error');
      return;
    }
    setMigrating(true);
    try {
      const result = await sidecarCall<{
        status: string;
        error?: string;
        connected?: boolean;
        migration_required?: boolean;
      }>('run_migration', {
        connection_string: buildConnectionString(),
      });
      if (result.status !== 'success') {
        addToast(`Migration failed: ${result.error ?? 'unknown error'}`, 'error');
        return;
      }

      const reconnect = result;

      if (reconnect.connected) {
        setConnectionStatus('connected');
        setMigrationRequired(false);
        setMigrationMessage('');
        addToast('Migration complete. Connected to PostgreSQL.', 'success');
      } else {
        setConnectionStatus('error');
        setMigrationRequired(Boolean(reconnect.migration_required));
        setMigrationMessage(reconnect.error ?? '');
        addToast(
          reconnect.error ?? 'Migration finished but reconnect to PostgreSQL failed.',
          'error',
        );
      }
    } catch (e) {
      addToast(`Migration failed: ${String(e)}`, 'error');
    } finally {
      setMigrating(false);
    }
  }

  if (loading) {
    return (
      <div className="mt-6 pt-4 border-t border-surface-3">
        <h4 className="text-sm font-semibold text-lift uppercase tracking-wide mb-2">Database</h4>
        <p className="text-sm text-steel">Loading database settings...</p>
      </div>
    );
  }

  return (
    <div className="mt-6 pt-4 border-t border-surface-3">
      <div className="flex items-center gap-2 mb-3">
        <Database size={16} className="text-sky" />
        <h4 className="text-sm font-semibold text-lift uppercase tracking-wide">Database</h4>
        {/* Connection status indicator */}
        <div className="ml-auto flex items-center gap-1.5">
          {connectionStatus === 'connected' && (
            <>
              <Wifi size={12} className="text-success" />
              <span className="text-xs text-success font-medium">
                Connected
                {lastTestResult?.latency_ms != null ? ` (${lastTestResult.latency_ms}ms)` : ''}
              </span>
            </>
          )}
          {connectionStatus === 'error' && (
            <>
              <WifiOff size={12} className="text-error" />
              <span className="text-xs text-error font-medium">Error</span>
            </>
          )}
          {connectionStatus === 'testing' && (
            <>
              <Loading size="sm" iconClassName="text-sky" />
              <span className="text-xs text-sky font-medium">Testing...</span>
            </>
          )}
          {connectionStatus === 'disconnected' && (
            <>
              <WifiOff size={12} className="text-steel" />
              <span className="text-xs text-steel">Disconnected</span>
            </>
          )}
        </div>
      </div>

      <p className="text-xs text-steel mb-3">
        Configure the PostgreSQL server connection shared by all users on the LAN.
      </p>

      {/* Host */}
      <div className="mb-2">
        <label htmlFor={`${dbId}-host`} className="block text-xs font-medium text-steel mb-1">
          Host <span className="text-error">*</span>
        </label>
        <input
          id={`${dbId}-host`}
          type="text"
          value={config.host}
          onChange={(e) => handleChange('host', e.target.value)}
          placeholder="192.0.2.42"
          className="w-full px-3 py-2 bg-rivet border border-surface-3 text-lift
                     placeholder:text-off rounded text-sm"
        />
      </div>

      {/* Port + Database in a row */}
      <div className="flex gap-2 mb-2">
        <div className="w-24">
          <label htmlFor={`${dbId}-port`} className="block text-xs font-medium text-steel mb-1">
            Port
          </label>
          <input
            id={`${dbId}-port`}
            type="text"
            value={config.port}
            onChange={(e) => handleChange('port', e.target.value)}
            placeholder="5432"
            className="w-full px-3 py-2 bg-rivet border border-surface-3 text-lift
                       placeholder:text-off rounded text-sm tabular-nums"
          />
        </div>
        <div className="flex-1">
          <label htmlFor={`${dbId}-dbname`} className="block text-xs font-medium text-steel mb-1">
            Database
          </label>
          <input
            id={`${dbId}-dbname`}
            type="text"
            value={config.dbname}
            onChange={(e) => handleChange('dbname', e.target.value)}
            placeholder="pcmrp"
            className="w-full px-3 py-2 bg-rivet border border-surface-3 text-lift
                       placeholder:text-off rounded text-sm"
          />
        </div>
      </div>

      {/* Username */}
      <div className="mb-2">
        <label htmlFor={`${dbId}-user`} className="block text-xs font-medium text-steel mb-1">
          Username
        </label>
        <input
          id={`${dbId}-user`}
          type="text"
          value={config.username}
          onChange={(e) => handleChange('username', e.target.value)}
          placeholder="pcmrp"
          className="w-full px-3 py-2 bg-rivet border border-surface-3 text-lift
                     placeholder:text-off rounded text-sm"
        />
      </div>

      {/* Password */}
      <div className="mb-3">
        <label htmlFor={`${dbId}-pass`} className="block text-xs font-medium text-steel mb-1">
          Password
        </label>
        <input
          id={`${dbId}-pass`}
          type="password"
          value={config.password}
          onChange={(e) => handleChange('password', e.target.value)}
          placeholder="Service account password"
          className="w-full px-3 py-2 bg-rivet border border-surface-3 text-lift
                     placeholder:text-off rounded text-sm"
          autoComplete="off"
        />
      </div>

      {/* Error details */}
      {lastTestResult && !lastTestResult.connected && lastTestResult.error && (
        <div className="mb-3 px-3 py-2 rounded bg-error/10 border border-error/20">
          <p className="text-xs text-error">{lastTestResult.error}</p>
        </div>
      )}

      {/* Schema status after successful connection */}
      {lastTestResult?.connected && (
        <div className="mb-3 px-3 py-2 rounded bg-success/10 border border-success/20">
          <div className="flex items-center justify-between">
            <span className="text-xs text-success font-medium">
              {lastTestResult.schema_ready ? 'Schema ready' : 'Schema needs migration'}
            </span>
            {lastTestResult.version && (
              <span className="text-xs text-steel">PostgreSQL {lastTestResult.version}</span>
            )}
          </div>
        </div>
      )}

      {migrationRequired && (
        <div className="mb-3 px-3 py-2 rounded bg-warning/10 border border-warning/20">
          <p className="text-xs text-warning mb-2">
            {migrationMessage ||
              'Local profile data must be migrated before switching to PostgreSQL.'}
          </p>
          <button
            type="button"
            onClick={handleMigrate}
            disabled={migrating}
            className="px-3 py-1.5 text-xs font-medium rounded bg-warning text-rivet
                       cursor-pointer hover:brightness-110 transition-colors duration-150
                       disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {migrating ? 'Migrating...' : 'Migrate Local Data'}
          </button>
        </div>
      )}

      {saved && <p className="text-xs text-success mb-2">Database settings saved.</p>}

      {/* Actions */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleTest}
          disabled={testing || !config.host.trim()}
          className="px-4 py-2 text-sm font-medium rounded border border-surface-3
                     text-steel hover:text-lift hover:bg-surface-3
                     cursor-pointer transition-colors duration-150
                     disabled:opacity-40 disabled:cursor-not-allowed
                     flex items-center gap-1.5"
        >
          {testing ? <Loading size="sm" /> : <Wifi size={14} />}
          Test Connection
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !config.host.trim()}
          className="px-4 py-2 text-sm font-medium bg-bucket text-lift rounded
                     cursor-pointer hover:brightness-110 transition-colors duration-150
                     disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </div>
  );
}
