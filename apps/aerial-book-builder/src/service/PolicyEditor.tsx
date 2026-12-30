import { UserAccessContext, hasPermission } from './userAccess';
import { useSessionWork } from './sessionWork';
import { PolicyScope } from './ActionScopeNote';
import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { PartNumberLink } from './PartNumberLink';
import { PolicyPreviewPanel } from './PolicyPreviewPanel';
import { usePolicyRead } from './usePolicyRead';
import { useCurrentPartDetails } from './workflowPartDraft';
import type { InventorySession } from './inventorySession';
import { sameContext } from '../lib/remoteProtocol';
import {
  validIntent,
  canApplyPolicyEdit,
  type BookPolicyOrigin,
  type PolicyCommands,
  type PolicyEdit,
} from './policyCommands';
import type { InventoryResponse, InventoryRow } from './generated/types.gen';

export type PolicyDraft = {
  id: string;
  part: Pick<InventoryRow, 'partno'> & Partial<Pick<InventoryRow, 'parttype' | 'lead_days'>>;
  view: InventoryResponse;
  policyRevision?: string;
  book?: BookPolicyOrigin;
  returnFocus?: HTMLElement;
};

export function PolicyEditor({
  draft,
  session,
  current,
  online,
  commands,
  onClose,
  onApplied,
}: {
  draft: PolicyDraft;
  session: InventorySession;
  current: InventoryResponse;
  online: boolean;
  commands: PolicyCommands;
  onClose: () => void;
  onApplied?: () => void;
}) {
  const state = useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const access = useContext(UserAccessContext);
  // Assignment receipts can cover the next draft's data, never the operator's
  // permission. The small access read runs in parallel with opening the form.
  const [checkedDraft, setCheckedDraft] = useState<string | null>(null);
  useEffect(() => {
    if (!online) return;
    let active = true;
    void session.refreshAccess().then(() => {
      if (active) setCheckedDraft(draft.id);
    });
    return () => {
      active = false;
    };
  }, [session, draft.id, online]);
  const [requestedKind, setKind] = useState<'classification' | 'part-lead' | 'type-default'>(
    'classification',
  );
  const [chosenClassification, setClassification] = useState<string>();
  const [typedLead, setLead] = useState<string>();
  const [inheritedLead, setInheritedLead] = useState(false);
  const [chosenDefault, setDefaultType] = useState<string>();
  const [defaultDays, setDefaultDays] = useState<string | null>(null);
  // A workflow may already have receipts newer than its still-calculating Inventory view.
  // Bind a new draft to the policy actually shown when the operator starts editing.
  const context = draft.view.context;
  const latestReceipt = state.lastApplied;
  const openedAt = draft.policyRevision ?? draft.view.policy_revision;
  const floor =
    latestReceipt &&
    sameContext(latestReceipt.intent.expected_context, context) &&
    BigInt(latestReceipt.revision) > BigInt(openedAt)
      ? latestReceipt.revision
      : openedAt;
  const [editedRevision, setRevision] = useState<string | null>(
    draft.policyRevision ? null : floor,
  );
  const { editor: policy, error } = usePolicyRead(current, context, online, floor, latestReceipt);
  const accessMatches =
    !!access && sameContext(access.context, context) && access.role === current.role;
  const admin =
    accessMatches && current.role === 'Administrator' && policy?.role === 'Administrator';
  const canAssign =
    accessMatches &&
    hasPermission(current, access, 'assign_part_types') &&
    hasPermission(policy, access, 'assign_part_types');
  const kind = admin ? requestedKind : 'classification';
  const revision = editedRevision ?? policy?.policy_revision ?? floor ?? current.policy_revision;
  const types = policy?.values.part_types ?? [];
  const savedType = policy?.values.overrides.find(
    (row) => row.part_number === draft.part.partno,
  )?.ticket_type;
  const classification = chosenClassification ?? savedType ?? '';
  const catalogChanged = !!draft.book && current.generation_id !== draft.view.generation_id;
  const details = useCurrentPartDetails(
    draft,
    current,
    session,
    policy?.policy_revision,
    online &&
      !catalogChanged &&
      admin &&
      ((kind === 'part-lead' && typedLead === undefined) ||
        (kind === 'type-default' && !chosenDefault && !savedType)),
  );
  const defaultType = chosenDefault ?? savedType ?? details.part?.parttype ?? '';
  const lead = typedLead ?? String(details.part?.lead_days ?? '');
  const awaitingDetails = details.waiting || details.failed;
  const currentDefault = types.find((row) => row.name === defaultType)?.default_lead_time_days ?? 0;
  const enteredDefault = defaultDays ?? String(currentDefault);
  const edit: PolicyEdit =
    kind === 'classification'
      ? { kind, part_number: draft.part.partno, ticket_type: classification || null }
      : kind === 'part-lead'
        ? {
            kind,
            part_number: draft.part.partno,
            days: inheritedLead ? null : lead.trim() ? Number(lead) : NaN,
          }
        : { kind, name: defaultType, days: enteredDefault.trim() ? Number(enteredDefault) : NaN };
  const allowed =
    online &&
    checkedDraft === draft.id &&
    !catalogChanged &&
    canAssign &&
    (admin || (kind === 'classification' && !!classification)) &&
    sameContext(current.context, context) &&
    !error &&
    !state.busy &&
    !state.storageError &&
    !state.pending.length;
  const valid = validIntent({ edit, expected_revision: revision, expected_context: context });
  const canApply =
    allowed &&
    valid &&
    !awaitingDetails &&
    (!draft.policyRevision || revision === policy?.policy_revision) &&
    (kind !== 'classification' || classification !== (savedType ?? ''));
  const changed = !!policy && policy.policy_revision !== revision;
  const savedLead = policy?.values.lead_overrides.find(
    (row) => row.part_number === draft.part.partno,
  );
  const draftChanged =
    kind === 'classification'
      ? chosenClassification !== undefined && classification !== (savedType ?? '')
      : kind === 'part-lead'
        ? inheritedLead || typedLead !== undefined
        : defaultDays !== null;
  useSessionWork(
    draft.book ? 'books' : 'inventory',
    draftChanged && !state.pending.length ? 'draft' : null,
  );
  const inputStyle =
    'w-full rounded border border-surface-3 bg-rivet p-2 text-sm text-lift disabled:opacity-50';
  return (
    <aside
      aria-label="Policy editor"
      className="w-96 max-w-[48vw] shrink-0 overflow-y-auto border-l border-surface-3 bg-surface-1 p-4"
    >
      <div className="flex justify-between gap-2">
        <h2 className="font-semibold">
          Part settings · <PartNumberLink partNumber={draft.part.partno} />
        </h2>
        <button
          aria-label="Close policy editor"
          onClick={onClose}
          className="flex items-center gap-1 text-sm"
        >
          <X size={18} />
        </button>
      </div>
      <p className="mt-2 text-xs text-steel">Edit based on shared revision {revision}.</p>
      {!online && (
        <p className="mt-3 text-sm text-warning">Reconnect before changing shared policy.</p>
      )}
      {catalogChanged && (
        <p role="alert" className="mt-3 text-sm text-warning">
          Inventory refreshed while this part was open. Reopen the part to use its current settings.
        </p>
      )}
      {policy && online && checkedDraft === draft.id && !access && (
        <p role="alert" className="mt-3 text-sm text-warning">
          Could not confirm edit access.{' '}
          <button className="text-sky" onClick={() => void session.refreshAccess()}>
            Check again
          </button>
        </p>
      )}
      {policy && checkedDraft === draft.id && access && !canAssign && (
        <p className="mt-3 text-sm text-warning">
          Your current role can view policy but cannot change it.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-warning">
          {error}
        </p>
      )}
      {!policy && !error && <p className="mt-3 text-steel">Loading shared policy…</p>}
      {policy && (
        <>
          <div className="my-3 rounded bg-surface-2 p-3 text-xs text-steel">
            <p>Current shared revision: {policy.policy_revision}</p>
            <p>Part classification override: {savedType ?? 'Use PCMRP classification'}</p>
            <p>
              Part lead override:{' '}
              {savedLead ? `${savedLead.lead_days} days` : 'Use calculated lead time'}
            </p>
            {defaultType && (
              <p>
                {defaultType} default: {currentDefault} days
              </p>
            )}
          </div>
          {changed && (
            <div className="mb-3 text-sm text-warning">
              <p>The shared policy changed. Your draft is preserved.</p>
              <button
                className="mt-2 text-sky disabled:opacity-50"
                disabled={!allowed}
                onClick={() => setRevision(policy.policy_revision)}
              >
                Use current revision with my draft
              </button>
            </div>
          )}
          <form
            className="space-y-4"
            onChange={() => {
              if (editedRevision === null) setRevision(revision);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (canApply)
                void commands
                  .submit(edit, revision, context, { book: draft.book })
                  .then((result) => {
                    if (result === 'applied') {
                      if (kind === 'classification') {
                        setRevision(commands.getSnapshot().lastApplied?.revision ?? revision);
                        setLead(undefined);
                        setInheritedLead(false);
                        setDefaultType(undefined);
                        setDefaultDays(null);
                      }
                      onApplied?.();
                    }
                  });
            }}
          >
            {admin && (
              <label className="block space-y-1 text-sm">
                Change
                <select
                  aria-label="Policy change"
                  className={inputStyle}
                  value={kind}
                  onChange={(event) => setKind(event.target.value as typeof kind)}
                >
                  <option value="classification">Part classification</option>
                  <option value="part-lead">Part lead time</option>
                  <option value="type-default">Part Type default lead time</option>
                </select>
              </label>
            )}
            {details.waiting && <p role="status">Updating lead time…</p>}
            {details.failed && (
              <p role="alert">
                The current lead time could not be loaded.{' '}
                <button type="button" onClick={details.retry}>
                  Try again
                </button>
              </p>
            )}
            {kind === 'classification' && (
              <label className="block space-y-1 text-sm">
                Part Type
                <select
                  aria-label="Part classification"
                  autoFocus
                  className={inputStyle}
                  value={classification}
                  onChange={(event) => setClassification(event.target.value)}
                >
                  <option value="" disabled={!admin}>
                    {admin ? 'Use PCMRP classification' : 'Choose part type'}
                  </option>
                  {types.map((row) => (
                    <option key={row.name} value={row.name}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {kind === 'part-lead' && !awaitingDetails && (
              <>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={inheritedLead}
                    onChange={(event) => setInheritedLead(event.target.checked)}
                  />
                  Use calculated lead time
                </label>
                <label className="block space-y-1 text-sm">
                  Lead time in days
                  <input
                    aria-label="Part lead days"
                    className={inputStyle}
                    type="number"
                    min="0"
                    max="3650"
                    step="any"
                    disabled={inheritedLead}
                    value={lead}
                    onChange={(event) => setLead(event.target.value)}
                  />
                </label>
                <p className="text-xs text-steel">
                  A positive part override takes priority, followed by PCMRP, the Part Type default,
                  then five days. Zero uses the calculated value.
                </p>
              </>
            )}
            {kind === 'type-default' && !awaitingDetails && (
              <>
                <label className="block space-y-1 text-sm">
                  Part Type
                  <select
                    aria-label="Default Part Type"
                    className={inputStyle}
                    value={defaultType}
                    onChange={(event) => {
                      setDefaultType(event.target.value);
                      setDefaultDays(null);
                    }}
                  >
                    {types.map((row) => (
                      <option key={row.name} value={row.name}>
                        {row.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-sm">
                  Default lead time in days
                  <input
                    aria-label="Part Type default days"
                    className={inputStyle}
                    type="number"
                    min="0"
                    max="3650"
                    step="1"
                    value={enteredDefault}
                    onChange={(event) => {
                      setDefaultType(defaultType);
                      setDefaultDays(event.target.value);
                    }}
                  />
                </label>
                <p className="text-xs text-steel">
                  This default applies to all parts of this type that have no positive part or PCMRP
                  lead time.
                </p>
              </>
            )}
            {canApply && !changed && (
              <PolicyPreviewPanel view={current} edit={edit} revision={revision} />
            )}
            {allowed && <PolicyScope context={context} kind={kind} />}
            <button
              type="submit"
              disabled={!canApply}
              className="rounded bg-sky px-3 py-2 text-sm font-semibold text-graphite disabled:opacity-40"
            >
              Apply change
            </button>
          </form>
        </>
      )}
    </aside>
  );
}

function RetainedPolicyChange({ edit }: { edit: PolicyEdit }) {
  if (edit.kind !== 'classification' && edit.kind !== 'classify-selection') {
    const name =
      'value' in edit ? edit.value.name : 'part_number' in edit ? edit.part_number : edit.name;
    return <p>Unconfirmed change for {name}.</p>;
  }
  const parts = edit.kind === 'classification' ? [edit.part_number] : edit.part_numbers;
  const target = parts.length === 1 ? parts[0] : `${parts.length} parts`;
  return (
    <>
      <p>
        Unconfirmed assignment.{' '}
        {edit.ticket_type === null
          ? `Use PCMRP classification for ${target}.`
          : `Assign ${edit.ticket_type} to ${target}.`}
      </p>
      {parts.length > 1 && (
        <details className="my-1">
          <summary className="cursor-pointer text-sky">
            Show {parts.length} affected part numbers
          </summary>
          <ul
            aria-label="Affected part numbers"
            tabIndex={0}
            className="mt-1 max-h-32 list-disc overflow-y-auto pl-6 font-mono"
          >
            {parts.map((part) => (
              <li key={part}>{part}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

export function PolicyRecovery({
  commands,
  view,
  online,
  recoveryOnly = false,
}: {
  commands: PolicyCommands;
  view: InventoryResponse | null;
  online: boolean;
  recoveryOnly?: boolean;
}) {
  const state = useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const access = useContext(UserAccessContext);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const rejected = state.outcome !== null && state.outcome !== 'applied';
  const unresolved = state.pending.length > 0 && !state.busy;
  if (
    recoveryOnly &&
    !state.storageError &&
    !unresolved &&
    (!rejected || dismissed === state.confirmedCommandId)
  )
    return null;
  return (
    <div
      className={recoveryOnly ? 'workspace-policy-recovery text-sm' : 'px-6 text-sm'}
      aria-label="Policy change status"
    >
      {recoveryOnly && rejected && !state.storageError && !state.pending.length && (
        <button
          type="button"
          className="float-right p-1"
          aria-label="Dismiss change message"
          onClick={() => setDismissed(state.confirmedCommandId)}
        >
          <X size={16} />
        </button>
      )}
      {state.message && (
        <p
          className={`py-2 ${state.outcome === 'applied' && !state.storageError ? 'text-success' : 'text-warning'}`}
          role="status"
        >
          {state.message}
        </p>
      )}
      {view &&
        state.pending.map((command) =>
          sameContext(command.body.expected_context, view.context) ? (
            <div
              key={command.id}
              className="mb-2 flex items-center gap-3 rounded border border-warning/50 p-2"
            >
              <div className="min-w-0 break-words">
                <RetainedPolicyChange edit={command.body.edit} />
                <p>
                  Retry checks the saved request. It may apply the change if the server has not
                  received it.
                </p>
              </div>
              <button
                className="shrink-0 text-sky disabled:opacity-40"
                disabled={
                  !online ||
                  !canApplyPolicyEdit(view, access, command.body.edit) ||
                  state.busy ||
                  state.storageError
                }
                onClick={() => void commands.retry(command.id)}
              >
                Retry same change
              </button>
            </div>
          ) : (
            <p key={command.id} className="mb-2 text-warning">
              A retained change belongs to another Windows account. It has not been replayed.
            </p>
          ),
        )}
    </div>
  );
}
