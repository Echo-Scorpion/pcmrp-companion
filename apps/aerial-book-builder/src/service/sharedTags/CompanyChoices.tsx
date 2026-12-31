import { useState } from 'react';
import { useCatalogSave } from './useCatalogSave';
import { useUiText } from '../interfaceLanguage';
import type { ServiceContext, TagSettings, WorkstationSettings } from '../generated/types.gen';
import { useSessionWork } from '../sessionWork';
import { tagKey, validSharedLabel } from './selection';
import './sharedTags.css';

type Choices = TagSettings | WorkstationSettings;
export function CompanyChoices({
  context,
  current,
  refresh,
}: {
  context: ServiceContext;
  current: Choices;
  refresh: () => Promise<void>;
}) {
  const t = useUiText();
  const [draft, setDraft] = useState<Choices>();
  const [proposed, setProposed] = useState('');
  const [filter, setFilter] = useState('');
  const [message, setMessage] = useState('');
  const { busy, error, setError, conflict, setConflict, save: persist } = useCatalogSave(refresh);
  const value = draft ?? current;
  const tags = 'allow_new' in value;
  const title = tags ? t('Shared tags') : t('Workstations');
  const stale = conflict || value.revision !== current.revision;
  const candidate = proposed.trim().normalize('NFC');
  const invalid = !candidate
    ? ''
    : value.choices.some((item) => tagKey(item) === tagKey(candidate))
      ? tags
        ? t('This tag is already listed.')
        : t('This workstation is already listed.')
      : !tags && (Array.from(candidate).length > 96 || /\p{C}/u.test(candidate))
        ? t('Use up to 96 printable characters.')
        : tags && !validSharedLabel(candidate)
          ? t(
              'Use up to 28 characters. Leave out commas, slashes, vertical bars, links and credentials.',
            )
          : value.choices.length >= 500
            ? tags
              ? t('The shared list holds up to 500 tags.')
              : t('The shared list holds up to 500 workstations.')
            : '';
  const dirty = !!draft || !!proposed;
  useSessionWork(tags ? 'tags' : 'workstations', busy ? 'pending' : dirty ? 'draft' : null);
  function update(next: Choices) {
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
    if (!draft || stale || busy || candidate) return;
    setMessage('');
    if (
      await persist({
        ...('allow_new' in draft
          ? { catalog: 'tags' as const, allow_new: draft.allow_new }
          : { catalog: 'workstations' as const }),
        expected_context: context,
        expected_revision: draft.revision,
        choices: draft.choices,
      })
    ) {
      setDraft(undefined);
      setMessage(tags ? t('Tag settings saved.') : t('Workstations saved.'));
    }
  }
  const visible = value.choices.filter((c) => tagKey(c).includes(tagKey(filter)));
  return (
    <section className="shared-tag-settings" aria-label={title}>
      <div>
        <h2>{title}</h2>
        <p>
          {tags
            ? t(
                'These tags are visible to everyone. Use general labels and keep sensitive details out of this list.',
              )
            : t(
                'Choose the workstation names everyone can search in Procedures. Authors can still enter a custom name.',
              )}
        </p>
      </div>
      <fieldset disabled={busy || stale}>
        {tags && (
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
        )}
        <div className="shared-tag-tools">
          <label>
            {tags ? t('New tag') : t('New workstation')}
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
            {tags ? t('Add tag') : t('Add workstation')}
          </button>
        </div>
        {invalid && <p role="alert">{invalid}</p>}
        {value.choices.length > 8 && (
          <div className="shared-tag-tools">
            <label>
              {tags ? t('Search tags') : t('Search workstations')}
              <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </label>
          </div>
        )}
        <div className="shared-tag-chips">
          {visible.map((name) => (
            <button
              type="button"
              key={name}
              aria-label={(tags ? t('Remove tag') : t('Remove workstation')) + ' ' + name}
              onClick={() => {
                setFilter('');
                update({ ...value, choices: value.choices.filter((item) => item !== name) });
              }}
            >
              {name} ×
            </button>
          ))}
          {!visible.length && (
            <p>
              {value.choices.length
                ? t('No matches')
                : tags
                  ? t('No shared tags yet.')
                  : t('No workstations yet.')}
            </p>
          )}
        </div>
        <p>
          {tags
            ? t(
                'Removing a tag leaves it on existing records. Reading groups and supervisor-only tags keep their own access rules.',
              )
            : t(
                'Removing a workstation from this list keeps its name on existing procedures. Site access stays the same.',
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
        <p>
          {tags
            ? t('Add the new tag or clear the field before saving.')
            : t('Add the new workstation or clear the field before saving.')}
        </p>
      )}
      <div className="shared-tag-tools">
        <button
          className="workspace-primary"
          type="button"
          disabled={busy || !draft || !!candidate || stale}
          onClick={() => void save()}
        >
          {tags ? t('Save tag settings') : t('Save workstations')}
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
