import { useEffect, useRef, useState } from 'react';
import { sameContext } from '../../lib/remoteProtocol';
import { configureCompanyCatalog } from '../client';
import { useUiText } from '../interfaceLanguage';
import type { ServiceContext, TagSettings } from '../generated/types.gen';
import { useSessionWork } from '../sessionWork';
import { tagKey, validSharedLabel } from './selection';
import './sharedTags.css';

export function CompanyTags({
  context,
  current,
  refresh,
}: {
  context: ServiceContext;
  current: TagSettings;
  refresh: () => Promise<void>;
}) {
  const t = useUiText();
  const [draft, setDraft] = useState<TagSettings>();
  const [proposed, setProposed] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const pending = useRef<{ id: string; key: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const value = draft ?? current;
  const stale = conflict || value.revision !== current.revision;
  const candidate = proposed.trim().normalize('NFC');
  const invalid = !candidate
    ? ''
    : value.choices.some((item) => tagKey(item) === tagKey(candidate))
      ? t('This tag is already listed.')
      : !validSharedLabel(candidate)
        ? t(
            'Use up to 28 characters. Leave out commas, slashes, vertical bars, links and credentials.',
          )
        : value.choices.length >= 500
          ? t('The shared list holds up to 500 tags.')
          : '';
  const dirty = !!draft || !!proposed;
  useSessionWork('tags', busy ? 'pending' : dirty ? 'draft' : null);
  function update(next: TagSettings) {
    setDraft(next);
    setMessage('');
    setError('');
  }
  function add() {
    if (!candidate || invalid || busy || stale) return;
    update({ ...value, choices: [...value.choices, candidate] });
    setProposed('');
    setFilter('');
  }
  async function save() {
    if (!draft || stale || busy || candidate || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setMessage('');
    const body = {
      catalog: 'tags' as const,
      expected_context: context,
      expected_revision: draft.revision,
      choices: draft.choices,
      allow_new: draft.allow_new,
    };
    const key = JSON.stringify(body);
    const id = key === pending.current?.key ? pending.current.id : crypto.randomUUID();
    pending.current = { id, key };
    try {
      const result = await configureCompanyCatalog({
        body,
        headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': id },
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      if (result.response?.status === 409) {
        setConflict(true);
        return;
      }
      const data = result.data;
      if (
        !data ||
        data.contract !== 'companion-v1' ||
        !sameContext(data.context, context) ||
        BigInt(data.revision) !== BigInt(draft.revision) + 1n
      )
        throw new Error();
      pending.current = null;
      await refresh();
      controller.signal.throwIfAborted();
      setDraft(undefined);
      setMessage(t('Tag settings saved.'));
    } catch {
      if (!controller.signal.aborted)
        setError(t('Could not confirm the saved list. Refresh or retry this change.'));
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  const visible = value.choices.filter((c) => tagKey(c).includes(tagKey(filter)));
  return (
    <section className="shared-tag-settings" aria-label={t('Shared tags')}>
      <div>
        <h2>{t('Shared tags')}</h2>
        <p>
          {t(
            'These tags are visible to everyone. Use general labels and keep sensitive details out of this list.',
          )}
        </p>
      </div>
      <fieldset disabled={busy || stale}>
        <div>
          <label className="shared-tag-toggle">
            <input
              type="checkbox"
              checked={value.allow_new}
              onChange={(e) => update({ ...value, allow_new: e.target.checked })}
            />
            {t('Allow new tags')}
          </label>
          <p>
            {t(
              'When enabled, employees can type other tags on individual records. Otherwise, they choose existing tags.',
            )}
          </p>
        </div>
        <div className="shared-tag-tools">
          <label>
            {t('New tag')}
            <input
              value={proposed}
              onChange={(e) => {
                setProposed(e.target.value);
                setMessage('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  add();
                }
              }}
              aria-invalid={!!invalid}
            />
          </label>
          <button
            type="button"
            className="settings-button"
            onClick={add}
            disabled={!!invalid || !candidate}
          >
            {t('Add tag')}
          </button>
        </div>
        {invalid && <p role="alert">{invalid}</p>}
        {value.choices.length > 8 && (
          <div className="shared-tag-tools">
            <label>
              {t('Search tags')}
              <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </label>
          </div>
        )}
        <div className="shared-tag-chips">
          {visible.map((name) => (
            <button
              type="button"
              key={name}
              aria-label={t('Remove tag') + ' ' + name}
              onClick={() => {
                setFilter('');
                update({ ...value, choices: value.choices.filter((item) => item !== name) });
              }}
            >
              {name} ×
            </button>
          ))}
          {!visible.length && (
            <p>{value.choices.length ? t('No matches') : t('No shared tags yet.')}</p>
          )}
        </div>
        <p>
          {t(
            'Removing a tag leaves it on existing records. Reading groups and supervisor-only tags keep their own access rules.',
          )}
        </p>
      </fieldset>
      {stale && (
        <p role="alert">
          {t('Someone updated this list. Reload the latest settings before editing again.')}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {draft && candidate && !invalid && (
        <p>{t('Add the new tag or clear the field before saving.')}</p>
      )}
      <div className="shared-tag-tools">
        <button
          className="workspace-primary"
          type="button"
          disabled={busy || !draft || !!candidate || stale}
          onClick={() => void save()}
        >
          {t('Save tag settings')}
        </button>
        <button
          className="settings-button"
          type="button"
          disabled={busy || (!dirty && !stale)}
          onClick={() => {
            setDraft(undefined);
            setProposed('');
            setFilter('');
            setError('');
            setMessage('');
            setConflict(false);
            if (stale) void refresh();
          }}
        >
          {stale ? t('Reload settings') : t('Discard changes')}
        </button>
      </div>
    </section>
  );
}
