import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useUiText } from '../interfaceLanguage';
import type { DocumentType, DocumentTypeSettings, ServiceContext } from '../generated/types.gen';
import { useSessionWork } from '../sessionWork';
import { tagKey } from '../sharedTags/selection';
import { useCatalogSave } from '../sharedTags/useCatalogSave';
import { unsafeDocumentText } from '../controlledModel';
import '../sharedTags/sharedTags.css';
import './filing.css';

const kinds = {
  drawing: 'General file',
  sop: 'SOP or Word manual',
  checklist: 'Checklist file',
} as const;

function invalid(name: string, choices: DocumentType[], at = -1) {
  const label = name.trim();
  return (
    !label ||
    Array.from(label).length > 60 ||
    unsafeDocumentText(label) ||
    /\p{C}/u.test(label) ||
    choices.some((other, i) => i !== at && tagKey(other.name) === tagKey(label))
  );
}

export function CompanyDocumentTypes({
  context,
  current,
  refresh,
}: {
  context: ServiceContext;
  current: DocumentTypeSettings;
  refresh: () => Promise<void>;
}) {
  const t = useUiText();
  const [draft, edit] = useState<DocumentTypeSettings>();
  const [name, propose] = useState('');
  const [kind, category] = useState<DocumentType['kind']>('drawing');
  const [saved, confirm] = useState(false);
  const { busy, error, setError, conflict, setConflict, save } = useCatalogSave(refresh);
  const value = draft ?? current;
  const choices = value.choices;
  const stale = conflict || value.revision !== current.revision;
  const dirty = !!draft || !!name;
  const full = choices.length >= 100;
  const invalidName = invalid(name, choices);
  const invalidRows = choices.map((item, i) => invalid(item.name, choices, i));
  const blocked = invalidRows.some(Boolean) || busy || stale;
  useSessionWork('document-types', busy ? 'pending' : dirty ? 'draft' : null);
  function update(next: DocumentType[]) {
    edit({ ...value, choices: next });
    confirm(false);
    setError('');
  }
  function add() {
    if (full || blocked || invalidName) return;
    update([...choices, { id: crypto.randomUUID(), name: name.trim().normalize('NFC'), kind }]);
    propose('');
    category('drawing');
  }
  async function submit() {
    if (!draft || blocked || name.trim()) return;
    if (
      await save({
        catalog: 'document_types',
        expected_context: context,
        expected_revision: draft.revision,
        choices: choices.map((item) => ({ ...item, name: item.name.trim().normalize('NFC') })),
      })
    ) {
      edit(undefined);
      propose('');
      confirm(true);
    }
  }
  return (
    <section aria-label={t('Document types')} className="shared-tag-settings cd-type-settings">
      <div>
        <h2>{t('Document types')}</h2>
        <p>
          {t(
            'Name the types people can select when approving a document. Earlier approvals keep the name used at the time.',
          )}
        </p>
      </div>
      <fieldset disabled={busy || stale}>
        {choices.map((item, i) => (
          <div key={item.id} className="cd-type-row">
            <label>
              {t('Type name')} {i + 1}
              <input
                aria-invalid={invalidRows[i]}
                value={item.name}
                onChange={(e) =>
                  update(
                    choices.map((row) =>
                      row.id === item.id ? { ...row, name: e.target.value } : row,
                    ),
                  )
                }
              />
            </label>
            <span>{t(kinds[item.kind])}</span>
            {i >= current.choices.length && (
              <button
                className="settings-button"
                type="button"
                aria-label={t('Remove') + ' ' + item.name}
                onClick={() => update(choices.filter((row) => row.id !== item.id))}
              >
                <X size={16} />
              </button>
            )}
          </div>
        ))}
        {full ? (
          <p>{t('The list holds up to 100 document types.')}</p>
        ) : (
          <div className="cd-type-row">
            <label>
              {t('New type name')}
              <input
                value={name}
                aria-invalid={!!name && invalidName}
                onChange={(e) => {
                  propose(e.target.value);
                  confirm(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    add();
                  }
                }}
              />
            </label>
            <label>
              {t('File rules')}
              <select
                value={kind}
                onChange={(e) => category(e.target.value as DocumentType['kind'])}
              >
                {(Object.keys(kinds) as DocumentType['kind'][]).map((key) => (
                  <option key={key} value={key}>
                    {t(kinds[key])}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="settings-button"
              disabled={invalidName || blocked}
              onClick={add}
            >
              <Plus size={15} />
              {t('Add type')}
            </button>
          </div>
        )}
        <p>{t('File rules stay fixed after saving. Choose SOP for Word manuals.')}</p>
      </fieldset>
      {(invalidRows.some(Boolean) || (!!name && invalidName)) && (
        <p role="alert">
          {t('Choose a unique name of up to 60 characters without paths, links or credentials.')}
        </p>
      )}
      {draft && !!name.trim() && !invalidName && (
        <p>{t('Add the new type or clear the name before saving.')}</p>
      )}
      {stale && (
        <p role="alert">
          {t('Someone updated this list. Reload the latest settings before editing again.')}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{t('Document types saved.')}</p>}
      <div className="shared-tag-tools">
        <button
          type="button"
          className="workspace-primary"
          disabled={!draft || blocked || !!name.trim()}
          onClick={() => void submit()}
        >
          {t('Save document types')}
        </button>
        <button
          type="button"
          className="settings-button"
          disabled={busy || (!dirty && !stale)}
          onClick={() => {
            edit(undefined);
            propose('');
            category('drawing');
            setConflict(false);
            confirm(false);
            setError('');
            if (stale) void refresh();
          }}
        >
          {stale ? t('Reload settings') : t('Discard changes')}
        </button>
      </div>
    </section>
  );
}
