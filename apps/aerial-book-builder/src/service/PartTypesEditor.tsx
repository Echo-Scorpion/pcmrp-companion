import {
  canPreparePurchases,
  canViewPurchasing,
  hasPermission,
  UserAccessContext,
} from './userAccess';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ArrowLeft, Check, ChevronRight, Plus, Tags } from 'lucide-react';
import type {
  InventoryResponse,
  PartType,
  PolicyResponse,
  TypeDefinition,
  TypePatch,
} from './generated/types.gen';
import { PolicyCommands, canApplyPolicyEdit, validIntent, type PolicyEdit } from './policyCommands';
import { usePolicyRead } from './usePolicyRead';
import PartTypeBadge from './PartTypeBadge';
import { shortageDestinationLabels } from './shortageRouting';
import { PartTypePreview } from './PartTypePreview';
import { useSessionWork } from './sessionWork';

const inputStyle =
  'w-full rounded border border-surface-3 bg-rivet p-2 text-sm text-lift disabled:opacity-50';
const sourcingLabels = { auto: 'Automatic', make: 'Make in-house', buy: 'Buy from supplier' };
const defaults: TypeDefinition = {
  name: '',
  color: '#17AEEB',
  description: '',
  sort_order: 0,
  is_work_order: false,
  show_in_production_orders: true,
  show_in_shipout: false,
  default_lead_time_days: 0,
};

type RegistryDraft = { original: PartType | null; revision: string };

export function PartTypesEditor({
  current,
  online,
  commands,
}: {
  current: InventoryResponse;
  online: boolean;
  commands: PolicyCommands | null;
}) {
  const { policy, error } = usePolicyRead(current, current.context, online);
  const [draft, setDraft] = useState<RegistryDraft | null>(null);
  const admin = current.role === 'Administrator' && policy?.role === 'Administrator';
  const access = useContext(UserAccessContext);
  const canManageCatalog =
    hasPermission(current, access, 'manage_part_types') &&
    hasPermission(policy, access, 'manage_part_types');
  const writable = !!commands && online && canManageCatalog && !error;
  const editor = useRef<HTMLElement>(null);
  const returnTo = useRef<RegistryDraft | null>(null);
  useLayoutEffect(() => {
    const origin = returnTo.current;
    const root = editor.current;
    if (draft || !origin || !root) return;
    returnTo.current = null;
    // The table remounts. A colleague may also have moved or renamed the type.
    const actions = Array.from(
      root.querySelectorAll<HTMLButtonElement>('button[data-type-name]:enabled'),
    );
    const name = origin.original?.name ?? '';
    const target = actions.find((button) => button.dataset.typeName === name) ?? actions[0] ?? root;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [draft]);

  return (
    <section ref={editor} tabIndex={-1} aria-label="Part Types editor" className="settings-types">
      {!online && (
        <p role="status" className="settings-notice">
          Reconnect before changing shared part types.
        </p>
      )}
      {error && (
        <p role="alert" className="settings-notice">
          {error}
        </p>
      )}
      {!policy && online && !error && <p role="status">Loading shared part types…</p>}
      {(policy || (draft && commands)) && (
        <>
          {policy && !canManageCatalog && (
            <p className="settings-notice">You have view-only access to shared part types.</p>
          )}
          {draft && commands ? (
            <TypeForm
              draft={draft}
              current={current}
              policy={policy}
              writable={writable}
              canEditExisting={admin}
              commands={commands}
              onClose={() => setDraft(null)}
              onCancel={() => {
                returnTo.current = draft;
                setDraft(null);
              }}
            />
          ) : (
            policy && (
              <>
                <div className="settings-title">
                  <div>
                    <h2>Part types</h2>
                    <p>Shared classifications for Inventory, Production and Purchasing.</p>
                  </div>
                  {canManageCatalog && (
                    <button
                      className="workspace-primary settings-button"
                      data-type-name=""
                      disabled={!writable}
                      onClick={() => setDraft({ original: null, revision: policy.policy_revision })}
                    >
                      <Plus size={16} /> Add part type
                    </button>
                  )}
                </div>
                <div className="settings-table-wrap">
                  <table className="workspace-data settings-table">
                    <thead>
                      <tr>
                        <th scope="col">Part type</th>
                        <th scope="col">Make or buy</th>
                        <th scope="col">Work orders</th>
                        <th scope="col">Production orders</th>
                        <th scope="col">Shipout</th>
                        <th scope="col">Purchasing MRP</th>
                        <th scope="col">Shortages</th>
                        <th scope="col">Shortages action</th>
                        <th scope="col">Lead days</th>
                        <th scope="col">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {policy.values.part_types.map((type) => (
                        <tr key={type.name}>
                          <th scope="row">
                            <PartTypeBadge typeName={type.name} color={type.color} />
                            {type.description && <small>{type.description}</small>}
                          </th>
                          <td>{sourcingLabels[type.sourcing ?? 'auto']}</td>
                          {[
                            type.is_work_order,
                            type.show_in_production_orders,
                            type.show_in_shipout,
                            type.show_in_mrp ?? true,
                            type.show_in_shortages ?? true,
                          ].map((enabled, index) => (
                            <td key={index}>
                              {enabled ? (
                                <>
                                  <Check size={15} aria-hidden="true" />
                                  <span className="sr-only">Yes</span>
                                </>
                              ) : (
                                <>
                                  <span aria-hidden="true">—</span>
                                  <span className="sr-only">No</span>
                                </>
                              )}
                            </td>
                          ))}
                          <td>
                            {type.shortage_destination && type.shortage_destination !== 'auto'
                              ? shortageDestinationLabels[type.shortage_destination]
                              : 'Automatic'}
                          </td>
                          <td>{type.default_lead_time_days ?? 0}</td>
                          <td>
                            {commands && (
                              <button
                                className="settings-edit"
                                data-type-name={type.name}
                                aria-label={`${writable && (admin || policy.workflow_settings) ? 'Edit' : 'View'} ${type.name}`}
                                onClick={() =>
                                  setDraft({ original: type, revision: policy.policy_revision })
                                }
                              >
                                {writable && (admin || policy.workflow_settings) ? 'Edit' : 'View'}
                                <ChevronRight size={14} aria-hidden="true" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!policy.values.part_types.length && (
                    <p className="p-4">No shared part types are defined.</p>
                  )}
                </div>
              </>
            )
          )}
          {policy && (
            <p className="settings-revision">Current shared revision: {policy.policy_revision}</p>
          )}
        </>
      )}
    </section>
  );
}

function TypeForm({
  draft,
  current,
  policy,
  writable,
  canEditExisting,
  commands,
  onClose,
  onCancel,
}: {
  draft: RegistryDraft;
  current: InventoryResponse;
  policy: PolicyResponse | null;
  writable: boolean;
  canEditExisting: boolean;
  commands: PolicyCommands;
  onClose: () => void;
  onCancel: () => void;
}) {
  const state = useSyncExternalStore(commands.subscribe, commands.getSnapshot);
  const access = useContext(UserAccessContext);
  const { original } = draft;
  const [changes, setChanges] = useState<TypePatch>({});
  const [revision, setRevision] = useState(draft.revision);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  useSessionWork(
    'types',
    Object.keys(changes).length && !state.pending.some((item) => item.id === submittedId)
      ? 'draft'
      : null,
  );
  useEffect(() => {
    if (submittedId && state.outcome === 'applied' && state.confirmedCommandId === submittedId) {
      onClose();
    }
  }, [submittedId, state.outcome, state.confirmedCommandId, onClose]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const saved = original && policy?.values.part_types.find((row) => row.name === original.name);
  const row = saved ?? original ?? defaults;
  const name = changes.new_name ?? row.name;
  const protectedType =
    !!saved?.is_builtin ||
    ['PURCHASED', 'SUB ASSEMBLY', 'WELD', 'FAB', 'ASSEMBLY', 'RAW_MATERIAL', 'SHIPOUT'].includes(
      saved?.name.trim().toUpperCase() ?? '',
    );
  const allowed = writable && !state.busy && !state.pending.length && !state.storageError;
  const canEditDetails = allowed && (!original || canEditExisting);
  const { new_name, ...fields } = changes;
  const edit: PolicyEdit = original
    ? { kind: 'type-update', name: original.name, changes }
    : {
        kind: 'type-create',
        value: { ...defaults, ...fields, name: new_name ?? '' } as TypeDefinition,
      };
  const valid =
    validIntent({ edit, expected_revision: revision, expected_context: current.context }) &&
    canApplyPolicyEdit(current, access, edit) &&
    canApplyPolicyEdit(policy, access, edit) &&
    (policy?.workflow_settings ||
      !(
        'show_in_mrp' in fields ||
        'show_in_shortages' in fields ||
        'shortage_destination' in fields
      )) &&
    (!original || !!saved);
  function set(change: TypePatch) {
    setChanges((previous) => ({ ...previous, ...change }));
    setConfirmDelete(false);
  }
  function save(change: PolicyEdit) {
    if (allowed)
      void commands.submit(change, revision, current.context, { onRetained: setSubmittedId });
  }
  return (
    <div className="settings-type-detail">
      <button
        type="button"
        className="settings-back"
        autoFocus={!canEditDetails}
        disabled={state.busy}
        onClick={onCancel}
      >
        <ArrowLeft size={15} /> All part types
      </button>
      <div className="settings-title">
        <h2>
          {original ? (
            <>
              <Tags size={21} aria-hidden="true" /> {original.name}
            </>
          ) : (
            'New part type'
          )}
        </h2>
      </div>
      {policy && original && !saved && (
        <p className="settings-notice">This part type was removed from shared settings.</p>
      )}
      {policy && policy.policy_revision !== revision && (
        <div className="settings-notice">
          <p>The shared policy changed. Your draft is preserved.</p>
          <button
            className="settings-back"
            disabled={!allowed}
            onClick={() => {
              setRevision(policy.policy_revision);
              setConfirmDelete(false);
            }}
          >
            Use current revision with my draft
          </button>
        </div>
      )}
      <form
        className="settings-type-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (allowed && valid) void save(edit);
        }}
      >
        <fieldset disabled={!canEditDetails} className="settings-form-fields">
          <label className="block space-y-1 text-sm">
            Name
            <input
              aria-label="Part Type name"
              autoFocus={canEditDetails && !protectedType}
              className={inputStyle}
              value={name}
              disabled={protectedType}
              maxLength={256}
              onChange={(event) => set({ new_name: event.target.value })}
            />
          </label>
          <label className="block space-y-1 text-sm">
            Color
            <input
              aria-label="Part Type color"
              className={inputStyle}
              type="color"
              value={changes.color ?? row.color ?? defaults.color}
              onChange={(event) => set({ color: event.target.value })}
            />
          </label>
          <label className="block space-y-1 text-sm">
            Description
            <textarea
              aria-label="Part Type description"
              autoFocus={canEditDetails && protectedType}
              className={inputStyle}
              value={changes.description ?? row.description ?? ''}
              maxLength={16384}
              onChange={(event) => set({ description: event.target.value })}
            />
          </label>
          <label className="block space-y-1 text-sm">
            Sort order
            <input
              aria-label="Part Type sort order"
              className={inputStyle}
              type="number"
              min={-1000000}
              max={1000000}
              step={1}
              value={changes.sort_order ?? row.sort_order ?? 0}
              onChange={(event) =>
                set({ sort_order: event.target.value ? Number(event.target.value) : NaN })
              }
            />
          </label>
          <label className="block space-y-1 text-sm">
            Make or buy
            <select
              className={inputStyle}
              value={changes.sourcing ?? row.sourcing ?? 'auto'}
              onChange={(event) =>
                set({ sourcing: event.target.value as keyof typeof sourcingLabels })
              }
            >
              {Object.entries(sourcingLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            Default lead days
            <input
              aria-label="Registry default lead days"
              className={inputStyle}
              type="number"
              min={0}
              max={3650}
              step={1}
              value={changes.default_lead_time_days ?? row.default_lead_time_days ?? 0}
              onChange={(event) =>
                set({
                  default_lead_time_days: event.target.value ? Number(event.target.value) : NaN,
                })
              }
            />
          </label>
          {(
            [
              ['is_work_order', 'Creates work orders'],
              ['show_in_production_orders', 'Show in production orders'],
              ['show_in_shipout', 'Show in shipout'],
            ] as const
          ).map(([field, label]) => (
            <label className="flex items-center gap-2 text-sm" key={field}>
              <input
                type="checkbox"
                checked={changes[field] ?? row[field] ?? false}
                onChange={(event) => set({ [field]: event.target.checked })}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset
          disabled={!allowed || !policy?.workflow_settings}
          className="settings-form-fields settings-planning-screens"
        >
          <legend>Planning screens</legend>
          {policy && !policy.workflow_settings && (
            <p className="settings-notice">
              Update the shared Companion service to edit these settings.
            </p>
          )}
          {(
            [
              ['show_in_mrp', 'Show on Purchasing MRP'],
              ['show_in_shortages', 'Show on Production Shortages'],
            ] as const
          ).map(([field, label]) => (
            <label key={field} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={changes[field] ?? row[field] ?? true}
                onChange={(event) => set({ [field]: event.target.checked })}
              />
              {label}
            </label>
          ))}
          <label className="block space-y-1 text-sm">
            Shortages action destination
            <select
              className={inputStyle}
              value={changes.shortage_destination ?? row.shortage_destination ?? 'auto'}
              onChange={(event) =>
                set({
                  shortage_destination: event.target.value as NonNullable<
                    TypePatch['shortage_destination']
                  >,
                })
              }
            >
              <option value="auto">Automatic</option>
              {Object.entries(shortageDestinationLabels)
                .filter(
                  ([value]) =>
                    (value !== 'quotes' || Array.isArray(policy?.quote_destinations)) &&
                    (value !== 'bom-editor' || Array.isArray(policy?.bom_destinations)),
                )
                .map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
          <p className="text-sm text-steel">
            Automatic opens Work Orders for make items, Purchasing MRP for buy items, and Inventory
            when sourcing needs review. The part number always opens Inventory.
          </p>
        </fieldset>
        {writable && (
          <PartTypePreview
            rule={{ ...row, ...changes }}
            rows={current.result.items}
            access={{
              viewPurchasing: canViewPurchasing(current, access),
              preparePurchases: canPreparePurchases(current, access),
              editBom: hasPermission(current, access, 'edit_bom_drafts'),
              manageTypes: hasPermission(current, access, 'manage_part_types'),
            }}
          />
        )}
        <div className="settings-form-actions">
          <button
            type="button"
            className="settings-button"
            disabled={state.busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!allowed || !valid}
            className="rounded bg-sky px-3 py-2 text-sm font-semibold text-graphite disabled:opacity-40"
          >
            {original ? 'Save Part Type' : 'Create Part Type'}
          </button>
        </div>
      </form>
      {saved && !protectedType && writable && (
        <div className="mt-5 border-t border-surface-3 pt-3 text-sm">
          <p className="text-steel">
            Deletion is allowed only when no saved classification or captured PCMRP part uses this
            type.
          </p>
          {confirmDelete ? (
            <div className="mt-2">
              <p>Delete {saved.name} from shared policy?</p>
              <button
                className="mt-2 text-warning disabled:opacity-40"
                disabled={!allowed}
                onClick={() => {
                  void save({ kind: 'type-delete', name: saved.name });
                  setConfirmDelete(false);
                }}
              >
                Confirm delete Part Type
              </button>
              <button className="ml-3 text-steel" onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button
              className="mt-2 text-warning disabled:opacity-40"
              disabled={!allowed}
              onClick={() => setConfirmDelete(true)}
            >
              Delete Part Type
            </button>
          )}
        </div>
      )}
    </div>
  );
}
