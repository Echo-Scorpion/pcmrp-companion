import { SharedTagField } from '../sharedTags/SharedTagField';
import { useState } from 'react';
import { ScopeInputs } from '../ControlledFacts';
import { typeForApproval } from '../documentFiling/filing';
import { FolderField } from '../documentFiling/FolderField';
import { useDocumentTypes } from '../documentFiling/useDocumentTypes';
import type { ControlledClient } from '../controlledClient';
import type { LibrarySummary } from '../controlledLibrary';
import { needsSourceVersion, scopeText } from '../controlledModel';
import { type Draft, type Shared } from './draft';

type Filing = { client: ControlledClient; library?: LibrarySummary | null };

function FilingFields({
  filing,
  value,
  change,
  fixedKind = false,
  shared = false,
}: {
  filing: Filing;
  value: Shared;
  change: (next: Shared) => void;
  fixedKind?: boolean;
  shared?: boolean;
}) {
  const types = useDocumentTypes();
  const needsReason = !shared && !filing.library?.allow_blank_reason;
  return (
    <>
      <label>
        {shared ? 'Shared document type' : 'Document type'}
        <select
          disabled={fixedKind}
          value={value.documentType?.id ?? value.kind ?? ''}
          onChange={(e) => {
            const choice = types.find((item) => item.id === e.target.value);
            change({ kind: choice?.kind, documentType: choice && typeForApproval(choice) });
          }}
        >
          {shared && <option value="">Keep each type</option>}
          {types.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {shared ? 'Shared source' : 'Source'}
        <select
          value={value.source ?? ''}
          onChange={(e) => change({ source: (e.target.value || undefined) as Shared['source'] })}
        >
          {shared && <option value="">Keep each source</option>}
          {['Engineering', 'Supplier', 'SharePoint', 'Vault', 'Other'].map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <FolderField
        {...filing}
        label={shared ? 'Shared folder' : 'Folder'}
        value={value.folder ?? ''}
        change={(folder) => change({ folder })}
      />
      <SharedTagField
        label={(shared ? 'Shared tags' : 'Tags') + ' (comma-separated)'}
        limit={12}
        value={value.tags ?? ''}
        change={(tags) => change({ tags })}
      />
      <label>
        {shared ? 'Shared review date' : 'Review date'}
        <input
          type="date"
          value={value.reviewOn ?? ''}
          onChange={(e) => change({ reviewOn: e.target.value })}
        />
      </label>
      <label className="cd-span">
        {shared
          ? 'Shared reason for approval'
          : needsReason
            ? 'Reason for approval *'
            : 'Reason for approval (optional)'}
        <textarea
          maxLength={1000}
          required={needsReason}
          rows={2}
          placeholder="What changed and why is it ready to use?"
          value={value.reason ?? ''}
          onChange={(e) => change({ reason: e.target.value })}
        />
      </label>
    </>
  );
}

export function SharedFields({
  filing,
  count,
  disabled,
  apply,
}: {
  filing: Filing;
  count: number;
  disabled: boolean;
  apply: (value: Shared) => void;
}) {
  const [fields, setFields] = useState<Shared>({});
  return (
    <details className="cd-surface">
      <summary>Shared details · {count} selected</summary>
      <p className="cd-muted">
        Filled fields replace values on selected files and clear their confirmations. Existing
        numbers keep their type. Changing the source clears its reference and version.
      </p>
      <fieldset disabled={disabled} className="cd-grid">
        <FilingFields
          filing={filing}
          shared
          value={fields}
          change={(next) => setFields({ ...fields, ...next })}
        />
        <div className="cd-actions cd-span">
          <button
            type="button"
            className="workspace-button"
            disabled={
              !count ||
              !Object.values(fields).some((value) => typeof value === 'string' && value.trim())
            }
            onClick={() => {
              apply(fields);
              setFields({});
            }}
          >
            Apply to selected
          </button>
        </div>
      </fieldset>
    </details>
  );
}

export function RevisionFields({
  filing,
  draft,
  change,
  replacing,
}: {
  filing: Filing;
  draft: Draft;
  change: (next: Partial<Draft>) => void;
  replacing: boolean;
}) {
  const versioned = needsSourceVersion(draft.source);
  return (
    <div className="cd-grid">
      <label>
        Document number *
        <input
          required
          maxLength={40}
          value={draft.code}
          onChange={(e) => change({ code: e.target.value })}
        />
      </label>
      <label>
        Revision label *
        <input
          required
          maxLength={20}
          value={draft.label}
          onChange={(e) => change({ label: e.target.value })}
        />
      </label>
      <label className="cd-span">
        Title *
        <input
          required
          maxLength={120}
          value={draft.title}
          onChange={(e) => change({ title: e.target.value })}
        />
      </label>
      <FilingFields
        filing={filing}
        value={draft}
        fixedKind={replacing}
        change={(next) =>
          change({ ...next, ...(next.source && { reference: '', sourceVersion: '' }) })
        }
      />
      <label>
        Source reference{versioned ? ' *' : ''}
        <input
          required={versioned}
          aria-invalid={Array.from(draft.reference.trim()).length > 120 || undefined}
          placeholder="Item ID, for example DW-012"
          value={draft.reference}
          onChange={(e) => change({ reference: e.target.value })}
        />
      </label>
      <label>
        Source version{versioned ? ' *' : ''}
        <input
          required={versioned}
          aria-invalid={Array.from(draft.sourceVersion.trim()).length > 120 || undefined}
          placeholder="For example 004.20"
          value={draft.sourceVersion}
          onChange={(e) => change({ sourceVersion: e.target.value })}
        />
      </label>
      {versioned && (
        <p className="cd-muted cd-span">
          Enter the exact {draft.source} item ID and version you may keep. Use up to 120 characters
          each. Leave out links, paths and passwords.
        </p>
      )}
      <details className="cd-span cd-surface">
        <summary>
          Work references and instructions
          {(scopeText(draft.scope) || draft.instructions) && ' · Included'}
        </summary>
        <p className="cd-muted">
          Each reference limits this revision to matching work. Leave blank for reuse. Pin it
          separately after approval.
        </p>
        <ScopeInputs scope={draft.scope} change={(scope) => change({ scope })} />
        <label>
          Instructions
          <textarea
            maxLength={4000}
            rows={3}
            value={draft.instructions}
            onChange={(e) => change({ instructions: e.target.value })}
          />
        </label>
      </details>
    </div>
  );
}
